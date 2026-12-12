import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateResponseLevel, isDaemonRunning, startDaemon, stopDaemon } from '../src/services/guardian-daemon.js';

test('guardian-daemon: evaluateResponseLevel L0 for low anomaly', () => {
  assert.equal(evaluateResponseLevel(1, 'critical', false), 'L0_observe');
  assert.equal(evaluateResponseLevel(0, 'low', true), 'L0_observe');
});

test('guardian-daemon: evaluateResponseLevel L1 for moderate anomaly', () => {
  assert.equal(evaluateResponseLevel(2.5, 'critical', false), 'L1_suggest');
  assert.equal(evaluateResponseLevel(2, 'low', false), 'L1_suggest');
});

test('guardian-daemon: evaluateResponseLevel L2 for high anomaly + critical/high importance', () => {
  assert.equal(evaluateResponseLevel(3.5, 'critical', false), 'L2_pending');
  assert.equal(evaluateResponseLevel(4, 'high', true), 'L2_pending');
});

test('guardian-daemon: evaluateResponseLevel L3 for high anomaly + low importance + knowledge', () => {
  assert.equal(evaluateResponseLevel(3.5, 'low', true), 'L3_auto');
  assert.equal(evaluateResponseLevel(5, 'normal', true), 'L3_auto');
});

test('guardian-daemon: evaluateResponseLevel defaults to L1 for unknown importance without knowledge', () => {
  assert.equal(evaluateResponseLevel(4, 'unknown', false), 'L1_suggest');
});

test('guardian-daemon: isDaemonRunning returns boolean', () => {
  assert.equal(typeof isDaemonRunning(), 'boolean');
});

test('guardian-daemon: startDaemon and stopDaemon lifecycle', () => {
  // Ensure clean state
  stopDaemon();
  assert.equal(isDaemonRunning(), false);

  startDaemon();
  assert.equal(isDaemonRunning(), true);

  // Calling start again should be idempotent
  startDaemon();
  assert.equal(isDaemonRunning(), true);

  stopDaemon();
  assert.equal(isDaemonRunning(), false);

  // Calling stop again should be safe
  stopDaemon();
  assert.equal(isDaemonRunning(), false);
});
