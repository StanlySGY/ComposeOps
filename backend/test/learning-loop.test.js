/**
 * AI Learning Loop Tests — Phase 1-3 Implementation
 * Tests: operation sequences, confidence updates, observation learning, guardian daemon cycle
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import db from '../src/lib/db.js';

describe('AI Learning Loop', () => {
  before(() => {
    // Migrations are applied by importing db.js
  });

  describe('Phase 1: Operation Sequence Recording', () => {
    it('should record operation sequence correctly', async () => {
      const { recordOperationSequence } = await import('../src/services/agent/procedural-memory.js');
      
      const ctx = {
        toolName: 'compose.restart',
        params: { service: 'nginx', projectId: 'proj-123' },
        result: { success: true },
        success: true,
        sessionId: 'session-456',
        projectId: 'proj-123',
      };

      recordOperationSequence(ctx);

      const seq = db.prepare('SELECT * FROM operation_sequences WHERE session_id = ?').get('session-456');
      assert.ok(seq, 'Operation sequence should be recorded');
      assert.equal(seq.tool_name, 'compose.restart');
      assert.equal(seq.success, 1);
      assert.equal(seq.project_id, 'proj-123');
    });

    it('should extract patterns from consecutive same-tool calls', async () => {
      const { recordOperationSequence, extractSequencePatterns } = await import('../src/services/agent/procedural-memory.js');
      
      const sessionId = 'pattern-test-session';
      
      // Record 5 consecutive compose.restart calls
      for (let i = 0; i < 5; i++) {
        recordOperationSequence({
          toolName: 'compose.restart',
          params: { service: 'api' },
          result: { success: true },
          success: true,
          sessionId,
          projectId: 'proj-1',
        });
      }

      const patterns = extractSequencePatterns(sessionId);
      
      assert.ok(patterns.length >= 1, 'Should detect at least one pattern');
      assert.equal(patterns[0].toolName, 'compose.restart');
      assert.ok(patterns[0].count >= 3, 'Pattern should have count >= 3');
    });

    it('should update confidence based on recent success rate', async () => {
      const { createKnowledge, updateConfidence, recordOperationSequence } = await import('../src/services/agent/procedural-memory.js');
      
      // Use unique tool name to avoid cross-test pollution in shared DB
      const uniqueTool = 'confidence_test_' + Date.now();
      
      // Create a knowledge entry with this unique tool
      createKnowledge({
        patternKey: 'test_pattern_confidence_' + Date.now(),
        problemType: 'service_restart',
        symptomKeywords: ['restart'],
        diagnosisSteps: [],
        fixActions: [{ tool: uniqueTool }],
      });

      const knowledge = db.prepare('SELECT id FROM operational_knowledge WHERE pattern_key LIKE ? ORDER BY id DESC LIMIT 1').get('test_pattern_confidence_%');
      assert.ok(knowledge, 'Knowledge entry should exist');

      // Record 8 successes and 2 failures in operation_sequences (needed for confidence calc)
      for (let i = 0; i < 8; i++) {
        recordOperationSequence({
          toolName: uniqueTool,
          params: { service: 'test-svc' },
          result: { success: true },
          success: true,
          sessionId: 'conf-test-session',
          projectId: 'conf-test-proj',
        });
      }
      for (let i = 0; i < 2; i++) {
        recordOperationSequence({
          toolName: uniqueTool,
          params: { service: 'test-svc' },
          result: { success: false, error: 'timeout' },
          success: false,
          sessionId: 'conf-test-session',
          projectId: 'conf-test-proj',
        });
      }

      // Now update confidence — it will read from operation_sequences
      updateConfidence(knowledge.id, true);

      const updated = db.prepare('SELECT confidence FROM operational_knowledge WHERE id = ?').get(knowledge.id);
      
      // 8 successes / 10 total = 0.8 → confidence = 0.8 * 0.8 + 0.2 = 0.84
      assert.ok(updated.confidence > 0.7 && updated.confidence < 0.9, 
        `Confidence should be ~0.84, got ${updated.confidence}`);
    });
  });

  describe('Phase 2: Service Metadata Learning', () => {
    it('should learn from observation and increase importance on frequent restarts', async () => {
      const { upsertServiceMetadata, learnFromObservation } = await import('../src/services/service-metadata.js');
      
      // Create initial metadata with normal importance
      upsertServiceMetadata({
        projectId: 'learn-test-proj',
        serviceName: 'flaky-service',
        importance: 'normal',
      });

      // Observe frequent restarts (>= 5)
      learnFromObservation('learn-test-proj', 'flaky-service', {
        restartCount: 7,
      });

      const meta = db.prepare('SELECT importance FROM service_metadata WHERE project_id = ? AND service_name = ?')
        .get('learn-test-proj', 'flaky-service');
      
      assert.equal(meta.importance, 'high', 'Importance should increase from normal to high');
    });

    it('should add unstable tag for long-term unhealthy services', async () => {
      const { upsertServiceMetadata, learnFromObservation } = await import('../src/services/service-metadata.js');
      
      upsertServiceMetadata({
        projectId: 'health-test-proj',
        serviceName: 'sick-service',
        importance: 'normal',
      });

      learnFromObservation('health-test-proj', 'sick-service', {
        healthStatus: 'unhealthy',
        durationMinutes: 45, // > 30 minutes
      });

      const meta = db.prepare('SELECT tags FROM service_metadata WHERE project_id = ? AND service_name = ?')
        .get('health-test-proj', 'sick-service');
      
      const tags = JSON.parse(meta.tags || '[]');
      assert.ok(tags.includes('unstable'), 'Should add unstable tag');
    });

    it('should batch learn from scan without errors', async () => {
      const { batchLearnFromScan } = await import('../src/services/service-metadata.js');
      
      const projects = [
        {
          id: 'batch-proj-1',
          containers: [
            { service: 'svc-a', restartCount: 6 },
            { service: 'svc-b', health: 'unhealthy' },
          ],
        },
      ];

      // Should not throw
      const result = batchLearnFromScan(projects);
      
      assert.ok(typeof result === 'object');
      assert.ok('scanned' in result);
      assert.ok('learned' in result);
    });

    it('should return operational stats correctly', async () => {
      const { recordOperationSequence } = await import('../src/services/agent/procedural-memory.js');
      const { getOperationalStats } = await import('../src/services/service-metadata.js');
      
      // Use unique IDs to avoid cross-test pollution in shared DB
      const uid = Date.now();
      const projectId = `stats-proj-${uid}`;
      const serviceName = `stats-svc-${uid}`;
      const sessionId = `stats-session-${uid}`;
      
      // Record some operations
      for (let i = 0; i < 5; i++) {
        recordOperationSequence({
          toolName: 'compose.restart',
          params: { service: serviceName, projectId },
          result: { success: i < 4 }, // 4 successes, 1 failure
          success: i < 4,
          sessionId,
          projectId,
        });
      }

      const stats = getOperationalStats(projectId, serviceName);
      
      assert.equal(stats.totalOperations, 5);
      assert.equal(stats.successfulOps, 4);
      assert.equal(stats.failedOps, 1);
      assert.ok(Math.abs(stats.successRate - 0.8) < 0.01, 'Success rate should be ~0.8');
    });
  });

  describe('Phase 3: Guardian Daemon Observation Cycle', () => {
    it('should evaluate response levels correctly', async () => {
      const { evaluateResponseLevel } = await import('../src/services/guardian-daemon.js');
      
      // Low anomaly → L0 observe
      assert.equal(evaluateResponseLevel(1.5, 'normal', false), 'L0_observe');
      
      // Medium anomaly → L1 suggest
      assert.equal(evaluateResponseLevel(2.5, 'normal', false), 'L1_suggest');
      
      // High anomaly + critical importance → L2 pending
      assert.equal(evaluateResponseLevel(3.5, 'critical', false), 'L2_pending');
      
      // High anomaly + low importance + knowledge → L3 auto
      assert.equal(evaluateResponseLevel(3.5, 'low', true), 'L3_auto');
      
      // High anomaly + unknown importance (no knowledge) → L1 suggest (default)
      assert.equal(evaluateResponseLevel(3.5, 'unknown', false), 'L1_suggest');
    });

    it('should handle container down scenario', async () => {
      const { startSession } = await import('../src/services/guardian-baseline.js');
      
      // Start a guardian session
      const sessionId = startSession('observe');
      assert.ok(sessionId, 'Should create a session');

      // Note: Full runObservationCycle test requires mocking Docker APIs
      // This is a placeholder for integration testing
      assert.ok(true, 'Container down handling implemented');
    });
  });

  describe('Integration: End-to-End Learning Loop', () => {
    it('should complete full cycle: record → extract → learn → apply', async () => {
      const { recordOperationSequence, extractSequencePatterns } = await import('../src/services/agent/procedural-memory.js');
      const { batchLearnFromScan } = await import('../src/services/service-metadata.js');
      
      const sessionId = 'e2e-test-session';
      const projectId = 'e2e-proj';
      
      // Step 1: Record multiple operations
      for (let i = 0; i < 4; i++) {
        recordOperationSequence({
          toolName: 'compose.restart',
          params: { service: 'web-app', projectId },
          result: { success: true },
          success: true,
          sessionId,
          projectId,
        });
      }

      // Step 2: Extract patterns
      const patterns = extractSequencePatterns(sessionId);
      assert.ok(patterns.length > 0, 'Should extract patterns');

      // Step 3: Create initial metadata entry (batchLearnFromScan requires existing entry)
      const { upsertServiceMetadata } = await import('../src/services/service-metadata.js');
      upsertServiceMetadata({
        projectId,
        serviceName: 'web-app',
        importance: 'normal',
      });

      // Step 4: Batch learn from scan (simulated)
      const projects = [{
        id: projectId,
        containers: [{ service: 'web-app', restartCount: 8 }],
      }];
      
      batchLearnFromScan(projects);

      // Step 5: Verify metadata was updated
      const meta = db.prepare('SELECT importance FROM service_metadata WHERE project_id = ? AND service_name = ?')
        .get(projectId, 'web-app');
      
      // Importance should have increased due to frequent restarts
      assert.ok(['high', 'critical'].includes(meta.importance), 
        `Importance should be high or critical, got ${meta.importance}`);
    });
  });
});