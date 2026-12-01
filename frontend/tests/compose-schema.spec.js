import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { parse } from 'yaml';
import { composeYamlOptions, composeSchemaVersion } from '../src/lib/compose-schema.js';

describe('pinned offline Compose schema', () => {
  const options = composeYamlOptions();
  const schema = options.schemas[0].schema;
  const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);
  it('has a verifiable immutable upstream identity and no remote references', () => {
    expect(composeSchemaVersion.revision).toMatch(/^[a-f0-9]{40}$/);
    const raw = readFileSync('src/schemas/compose-spec.json');
    expect(createHash('sha256').update(raw).digest('hex')).toBe(composeSchemaVersion.sha256);
    expect(options.enableSchemaRequest).toBe(false);
    const walk = v => { if (!v || typeof v !== 'object') return; if (v.$ref) expect(v.$ref).toMatch(/^#\//); Object.values(v).forEach(walk); };
    walk(schema);
  });
  it('rejects invalid YAML and illegal fields', () => {
    expect(() => parse('services: [')).toThrow();
    expect(validate(parse('services:\n  web:\n    image: nginx\n    invented_field: true'))).toBe(false);
  });
  it('rejects missing required configuration in a long device mapping', () => {
    expect(validate(parse('services:\n  web:\n    image: nginx\n    devices:\n      - target: /dev/ttyUSB0'))).toBe(false);
  });
  it('accepts extensions, long port syntax, environment interpolation and build configuration', () => {
    expect(validate(parse('x-team: ops\nservices:\n  web:\n    build: .\n    ports:\n      - target: 80\n        published: "${PORT:-8080}"\n        protocol: tcp\n    environment:\n      FLAG: "yes"'))).toBe(true);
  });
});
