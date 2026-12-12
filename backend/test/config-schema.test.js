import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateEnv, logConfigDiagnostics, ENV_SCHEMA } from '../src/lib/config-schema.js';

test('config-schema: ENV_SCHEMA has entries with required fields', () => {
  assert.ok(Array.isArray(ENV_SCHEMA));
  assert.ok(ENV_SCHEMA.length >= 30, `expected >=30 env vars, got ${ENV_SCHEMA.length}`);
  for (const entry of ENV_SCHEMA) {
    assert.ok(entry.name, 'each entry must have a name');
    assert.ok(entry.type, `${entry.name} must have a type`);
    assert.ok('default' in entry, `${entry.name} must have a default key`);
    assert.ok(entry.desc, `${entry.name} must have a desc`);
  }
});

test('config-schema: validateEnv returns warnings array and resolved map', () => {
  const env = { PORT: '3001', HOST: '0.0.0.0' };
  const { warnings, resolved } = validateEnv(env);
  assert.ok(Array.isArray(warnings));
  assert.equal(typeof resolved, 'object');
  assert.equal(resolved.PORT, 3001);
  assert.equal(resolved.HOST, '0.0.0.0');
});

test('config-schema: warns when PORT and APP_PORT both missing', () => {
  const { warnings } = validateEnv({});
  assert.ok(warnings.some(w => w.includes('PORT')), 'should warn about missing PORT');
});

test('config-schema: invalid bool value produces warning', () => {
  const { warnings } = validateEnv({ PORT: '3001', SERVE_FRONTEND: 'yes' });
  assert.ok(warnings.some(w => w.includes('SERVE_FRONTEND')), 'should warn about invalid bool');
});

test('config-schema: valid bool "1" resolves to true', () => {
  const { warnings, resolved } = validateEnv({ PORT: '3001', SERVE_FRONTEND: '1' });
  assert.equal(resolved.SERVE_FRONTEND, true);
  assert.ok(!warnings.some(w => w.includes('SERVE_FRONTEND')));
});

test('config-schema: valid bool "0" resolves to false', () => {
  const { resolved } = validateEnv({ PORT: '3001', SERVE_FRONTEND: '0' });
  assert.equal(resolved.SERVE_FRONTEND, false);
});

test('config-schema: invalid port produces warning', () => {
  const { warnings } = validateEnv({ PORT: 'abc' });
  assert.ok(warnings.some(w => w.includes('PORT')));
});

test('config-schema: port out of range produces warning', () => {
  const { warnings } = validateEnv({ PORT: '99999' });
  assert.ok(warnings.some(w => w.includes('PORT')));
});

test('config-schema: valid int resolves correctly', () => {
  const { resolved } = validateEnv({ PORT: '3001', METRICS_INTERVAL_SECONDS: '60' });
  assert.equal(resolved.METRICS_INTERVAL_SECONDS, 60);
});

test('config-schema: negative int produces warning', () => {
  const { warnings } = validateEnv({ PORT: '3001', METRICS_INTERVAL_SECONDS: '-5' });
  assert.ok(warnings.some(w => w.includes('METRICS_INTERVAL_SECONDS')));
});

test('config-schema: invalid enum value produces warning', () => {
  const { warnings } = validateEnv({ PORT: '3001', LOG_LEVEL: 'verbose' });
  assert.ok(warnings.some(w => w.includes('LOG_LEVEL')));
});

test('config-schema: valid enum value resolves correctly', () => {
  const { resolved } = validateEnv({ PORT: '3001', LOG_LEVEL: 'debug' });
  assert.equal(resolved.LOG_LEVEL, 'debug');
});

test('config-schema: invalid URL produces warning', () => {
  const { warnings } = validateEnv({ PORT: '3001', COMPOSEOPS_PLAYWRIGHT_MCP_URL: 'not-a-url' });
  assert.ok(warnings.some(w => w.includes('COMPOSEOPS_PLAYWRIGHT_MCP_URL')));
});

test('config-schema: valid URL resolves correctly', () => {
  const { resolved } = validateEnv({ PORT: '3001', COMPOSEOPS_PLAYWRIGHT_MCP_URL: 'https://example.com/mcp' });
  assert.equal(resolved.COMPOSEOPS_PLAYWRIGHT_MCP_URL, 'https://example.com/mcp');
});

test('config-schema: default values applied when env var not set', () => {
  const { resolved } = validateEnv({ PORT: '3001' });
  assert.equal(resolved.HOST, '0.0.0.0');
  assert.equal(resolved.COMPOSE_BIN, 'docker-compose');
  assert.equal(resolved.LOG_LEVEL, 'info');
});

test('config-schema: logConfigDiagnostics does not throw', () => {
  const logs = [];
  const mockLogger = {
    warn: (msg) => logs.push({ level: 'warn', msg }),
    info: (obj, msg) => logs.push({ level: 'info', obj, msg }),
  };
  assert.doesNotThrow(() => logConfigDiagnostics(mockLogger));
  // Should have at least the summary log
  assert.ok(logs.length >= 1);
});

test('config-schema: secret type values pass through without validation', () => {
  const { resolved } = validateEnv({ PORT: '3001', ADMIN_PASSWORD: 'my-secret' });
  assert.equal(resolved.ADMIN_PASSWORD, 'my-secret');
});

test('config-schema: empty path value produces warning', () => {
  const { warnings } = validateEnv({ PORT: '3001', DB_PATH: '' });
  assert.ok(warnings.some(w => w.includes('DB_PATH')));
});
