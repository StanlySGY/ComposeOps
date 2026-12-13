/**
 * Rollback Manager Tests — Phase 3.3 验证
 *
 * 验证 checkpoint → failure → rollback restores state。
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

describe('rollback-manager', () => {
  let _mod;

  describe('module loading', () => {
    it('should export all required functions', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      assert.equal(typeof m.createCheckpoint, 'function');
      assert.equal(typeof m.rollbackToCheckpoint, 'function');
      assert.equal(typeof m.discardCheckpoint, 'function');
      assert.equal(typeof m.hasCheckpoint, 'function');
      assert.equal(typeof m.getCheckpointInfo, 'function');
      assert.equal(typeof m.clearAllCheckpoints, 'function');
    });
  });

  describe('checkpoint lifecycle', () => {
    beforeEach(async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.clearAllCheckpoints();
    });

    it('createCheckpoint stores containers and hasCheckpoint returns true', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-1', [
        { containerId: 'c1', name: 'svc-a', state: 'running', image: 'img:latest' },
        { containerId: 'c2', name: 'svc-b', state: 'running', image: 'img:v2' },
      ]);

      assert.equal(m.hasCheckpoint('plan-1'), true);
      const info = m.getCheckpointInfo('plan-1');
      assert.equal(info.containerCount, 2);
      assert.ok(info.ageMs >= 0);
    });

    it('discardCheckpoint removes the checkpoint', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-2', [{ containerId: 'x1', state: 'running' }]);
      assert.equal(m.hasCheckpoint('plan-2'), true);

      m.discardCheckpoint('plan-2');
      assert.equal(m.hasCheckpoint('plan-2'), false);
    });

    it('hasCheckpoint returns false for unknown planId', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      assert.equal(m.hasCheckpoint('nonexistent'), false);
    });

    it('getCheckpointInfo returns null for unknown planId', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      assert.equal(m.getCheckpointInfo('nonexistent'), null);
    });

    it('createCheckpoint with empty containers list works', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-empty', []);
      assert.equal(m.hasCheckpoint('plan-empty'), true);
      const info = m.getCheckpointInfo('plan-empty');
      assert.equal(info.containerCount, 0);
    });

    it('createCheckpoint skips entries without containerId', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-skip', [
        { containerId: 'valid', state: 'running' },
        { name: 'no-id', state: 'running' }, // missing containerId
        null,
      ]);
      const info = m.getCheckpointInfo('plan-skip');
      assert.equal(info.containerCount, 1);
    });
  });

  describe('rollback execution', () => {
    beforeEach(async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.clearAllCheckpoints();
    });

    it('rollbackToCheckpoint restores changed containers', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-rb', [
        { containerId: 'c1', state: 'running', image: 'img:v1' },
        { containerId: 'c2', state: 'running', image: 'img:v1' },
      ]);

      const restoredIds = [];
      const result = await m.rollbackToCheckpoint('plan-rb', {
        getCurrentState: async (id) => {
          if (id === 'c1') return { state: 'exited', image: 'img:v2' }; // changed
          return { state: 'running', image: 'img:v1' }; // unchanged
        },
        restoreAction: async (id, _snapshot) => {
          restoredIds.push(id);
        },
      });

      assert.deepEqual(result.restored, ['c1']);
      assert.deepEqual(result.skipped, ['c2']);
      assert.equal(result.errors.length, 0);
      assert.deepEqual(restoredIds, ['c1']);

      // Checkpoint should be cleaned up after rollback
      assert.equal(m.hasCheckpoint('plan-rb'), false);
    });

    it('rollbackToCheckpoint handles missing checkpoint gracefully', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      const result = await m.rollbackToCheckpoint('nonexistent');
      assert.deepEqual(result.restored, []);
      assert.deepEqual(result.skipped, []);
      assert.deepEqual(result.errors, []);
    });

    it('rollbackToCheckpoint captures errors per container', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-err', [
        { containerId: 'fail-c', state: 'running', image: 'img:v1' },
      ]);

      const result = await m.rollbackToCheckpoint('plan-err', {
        getCurrentState: async () => ({ state: 'exited', image: 'img:v2' }),
        restoreAction: async () => { throw new Error('restore failed'); },
      });

      assert.equal(result.restored.length, 0);
      assert.equal(result.errors.length, 1);
      assert.equal(result.errors[0].containerId, 'fail-c');
      assert.ok(result.errors[0].error.includes('restore failed'));
    });

    it('rollbackToCheckpoint works without getCurrentState (always restores)', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-noqs', [
        { containerId: 'c1', state: 'running' },
      ]);

      const result = await m.rollbackToCheckpoint('plan-noqs', {
        restoreAction: async () => { /* noop */ },
      });

      assert.deepEqual(result.restored, ['c1']);
    });

    it('rollbackToCheckpoint skips when no restoreAction provided', async () => {
      const m = await import('../src/services/agent/rollback-manager.js');
      m.createCheckpoint('plan-nora', [
        { containerId: 'c1', state: 'running' },
      ]);

      const result = await m.rollbackToCheckpoint('plan-nora', {
        getCurrentState: async () => ({ state: 'exited' }),
      });

      assert.deepEqual(result.skipped, ['c1']);
      assert.equal(result.restored.length, 0);
    });
  });
});