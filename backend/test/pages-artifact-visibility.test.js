import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import gate from '../../scripts/pages-artifact-visibility.cjs';

const target = { id: 15305442374, name: 'github-pages-123-1', size: 1234 };
const input = { artifactId: String(target.id), artifactName: target.name, timeoutMs: 1000, pollMs: 1, requestTimeoutMs: 500 };

test('Pages visibility waits for exact uploaded ID on the Artifact SDK backend', async () => {
  let calls = 0;
  const result = await gate.waitForPagesArtifact({ ...input, listArtifacts: async (...args) => {
    assert.equal(args.length, 0, 'do not pass findBy options that switch SDK to REST');
    calls++;
    return { artifacts: calls < 3 ? [] : [{ id: 12, name: 'previous-attempt' }, target] };
  } });
  assert.deepEqual(result, target); assert.equal(calls, 3);
});

test('Pages visibility refuses duplicate names, wrong IDs and malformed metadata immediately', async () => {
  for (const result of [{ artifacts: [target, target] }, { artifacts: [{ ...target, id: 77 }] },
    { artifacts: [{ name: target.name }] }, {}, { artifacts: [null] }, { artifacts: [{ id: 2 }] }]) {
    let calls = 0;
    await assert.rejects(gate.waitForPagesArtifact({ ...input, listArtifacts: async () => { calls++; return result; } }), /deployment was not started/);
    assert.equal(calls, 1);
  }
});

test('Pages visibility has a bounded empty-list wait and stops on SDK errors', async () => {
  let calls = 0;
  await assert.rejects(gate.waitForPagesArtifact({ ...input, timeoutMs: 20, listArtifacts: async () => { calls++; return { artifacts: [] }; } }), /deadline exceeded/);
  assert.ok(calls >= 1);
  calls = 0;
  const failure = new Error('fixture API authorization failure');
  await assert.rejects(gate.waitForPagesArtifact({ ...input, listArtifacts: async () => { calls++; throw failure; } }), error => error === failure);
  assert.equal(calls, 1);
});

test('Pages visibility never overlaps stuck requests or accepts a late result', async () => {
  let calls = 0, resolve;
  const pending = new Promise(done => { resolve = done; });
  await assert.rejects(gate.waitForPagesArtifact({ ...input, requestTimeoutMs: 10,
    listArtifacts: async () => { calls++; return pending; },
  }), /deadline exceeded/);
  resolve({ artifacts: [target] });
  await sleep(15);
  assert.equal(calls, 1);
});

test('Pages visibility validates identity and deadline before contacting service', async () => {
  for (const override of [{ artifactId: '' }, { artifactId: 'not-an-id' }, { artifactId: '9007199254740993' },
    { artifactName: '' }, { timeoutMs: 0 }, { pollMs: -1 }, { requestTimeoutMs: Infinity }]) {
    await assert.rejects(gate.waitForPagesArtifact({ ...input, ...override, listArtifacts: () => assert.fail('must not query') }));
  }
});
