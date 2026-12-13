/**
 * Event Perception Tests — Phase 1.1 验证
 *
 * 验证 Docker 事件感知器的 drain + inject 机制。
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// We test the module's public API without mocking Docker —
// createEventPerception gracefully degrades when Docker is unavailable.

describe('event-perception', () => {
  let mod;

  before(async () => {
    mod = await import('../src/services/agent/event-perception.js');
  });

  describe('createEventPerception', () => {
    it('should return an object with drainEvents, cleanup, eventCount', () => {
      const perception = mod.createEventPerception({ sessionId: 'test-session' });
      assert.equal(typeof perception.drainEvents, 'function');
      assert.equal(typeof perception.cleanup, 'function');
      assert.equal(typeof perception.eventCount, 'function');
      perception.cleanup();
    });

    it('drainEvents returns empty array when no events buffered', () => {
      const perception = mod.createEventPerception({ sessionId: 'test-empty' });
      const events = perception.drainEvents();
      assert.ok(Array.isArray(events));
      assert.equal(events.length, 0);
      perception.cleanup();
    });

    it('cleanup does not throw', () => {
      const perception = mod.createEventPerception({ sessionId: 'test-cleanup' });
      // Should not throw even if subscription failed
      perception.cleanup();
      perception.cleanup(); // double cleanup should be safe
    });

    it('eventCount returns 0 initially', () => {
      const perception = mod.createEventPerception({ sessionId: 'test-count' });
      assert.equal(perception.eventCount(), 0);
      perception.cleanup();
    });
  });

  describe('formatEventsForPrompt', () => {
    it('returns empty string for null/undefined/empty input', () => {
      assert.equal(mod.formatEventsForPrompt(null), '');
      assert.equal(mod.formatEventsForPrompt(undefined), '');
      assert.equal(mod.formatEventsForPrompt([]), '');
    });

    it('formats a single die event correctly', () => {
      const events = [{
        type: 'die',
        containerId: 'abc123def456',
        containerName: 'my-service',
        exitCode: 137,
        timestamp: Date.now(),
      }];
      const result = mod.formatEventsForPrompt(events);
      assert.ok(result.includes('<docker-event-perception>'));
      assert.ok(result.includes('</docker-event-perception>'));
      assert.ok(result.includes('my-service'));
      assert.ok(result.includes('die'));
      assert.ok(result.includes('137'));
    });

    it('formats multiple events with correct structure', () => {
      const now = Date.now();
      const events = [
        { type: 'oom', containerId: 'aaa', containerName: 'svc-a', timestamp: now },
        { type: 'unhealthy', containerId: 'bbb', containerName: 'svc-b', exitCode: 1, timestamp: now + 1000 },
      ];
      const result = mod.formatEventsForPrompt(events);
      assert.ok(result.includes('svc-a'));
      assert.ok(result.includes('svc-b'));
      assert.ok(result.includes('oom'));
      assert.ok(result.includes('unhealthy'));
    });

    it('handles missing containerName by using truncated containerId', () => {
      const events = [{
        type: 'kill',
        containerId: 'abcdef1234567890',
        timestamp: Date.now(),
      }];
      const result = mod.formatEventsForPrompt(events);
      assert.ok(result.includes('abcdef123456'));
    });

    it('handles missing exitCode gracefully', () => {
      const events = [{
        type: 'stop',
        containerId: 'xyz',
        containerName: 'test-svc',
        timestamp: Date.now(),
      }];
      const result = mod.formatEventsForPrompt(events);
      assert.ok(!result.includes('exit code'));
      assert.ok(result.includes('stop'));
    });
  });
});