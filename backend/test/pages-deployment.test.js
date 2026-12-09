import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import gate from '../../scripts/pages-artifact-visibility.cjs';
import deploy from '../../scripts/pages-deployment.cjs';

const artifact = { id: 16170118051, name: 'github-pages-48066119120-2', size: 1234 };
const receipt = { id: 'deployment-fixture', page_url: 'https://example.github.io/ComposeOps/' };
const input = { artifact, artifactId: String(artifact.id), artifactName: artifact.name,
  buildVersion: 'a'.repeat(40), timeoutMs: 1000, requestTimeoutMs: 500, pollMs: 1 };

test('Pages deploys the verified upload ID without a second eventually inconsistent name lookup', async () => {
  let lists = 0, creates = 0, reads = 0, published;
  const verified = await gate.waitForPagesArtifact({ ...input, listArtifacts: async () => ({ artifacts: ++lists === 1 ? [artifact] : [] }) });
  const result = await deploy.deployVerifiedPages({ ...input, artifact: verified,
    createDeployment: async ({ artifactId, buildVersion, signal }) => {
      creates++; assert.equal(artifactId, artifact.id); assert.equal(buildVersion, input.buildVersion);
      assert.equal(signal.aborted, false); return receipt;
    },
    onCreated: id => { published = id; },
    readDeployment: async ({ deploymentId }) => {
      assert.equal(published, receipt.id); assert.equal(deploymentId, receipt.id);
      return { status: ++reads === 1 ? 'deployment_in_progress' : 'succeed' };
    },
  });
  assert.equal(lists, 1); assert.equal(creates, 1); assert.equal(reads, 2);
  assert.equal(result.pageUrl, receipt.page_url); assert.equal(result.artifactId, artifact.id);
  assert.equal(result.buildVersion, input.buildVersion);
});

test('Pages validates upload identity, revision and limits before any deployment write', async () => {
  for (const override of [{ artifactId: '9007199254740993' }, { artifactId: '' }, { artifact: { ...artifact, id: 7 } },
    { artifactName: 'different' }, { artifactName: 7 }, { buildVersion: 'main' }, { timeoutMs: 0 }, { requestTimeoutMs: Infinity }, { pollMs: -1 }]) {
    await assert.rejects(deploy.deployVerifiedPages({ ...input, ...override,
      createDeployment: () => assert.fail('must not create'), readDeployment: () => assert.fail('must not read'),
    }), /deployment was not started/);
  }
});

test('Pages never retries a rejected creation response', async () => {
  let creates = 0;
  const failure = new Error('connection dropped after write');
  await assert.rejects(deploy.deployVerifiedPages({ ...input,
    createDeployment: async () => { creates++; throw failure; }, readDeployment: () => assert.fail('no receipt'),
  }), error => error.outcomeUnknown === true && error.cause === failure && error.deploymentId === null);
  assert.equal(creates, 1);
});

test('Pages times out a stuck creation, aborts its request and ignores a late receipt', async () => {
  let creates = 0, signal, resolve;
  const pending = new Promise(done => { resolve = done; });
  await assert.rejects(deploy.deployVerifiedPages({ ...input, requestTimeoutMs: 20,
    createDeployment: args => { creates++; signal = args.signal; return pending; },
    readDeployment: () => assert.fail('late receipt must not start observing'),
    onCreated: () => assert.fail('late receipt must not be published'),
  }), error => error.outcomeUnknown === true);
  assert.equal(signal.aborted, true); resolve(receipt); await sleep(5); assert.equal(creates, 1);
});

test('Pages preserves the created ID when a status read fails and never resubmits', async () => {
  let creates = 0, reads = 0, published;
  await assert.rejects(deploy.deployVerifiedPages({ ...input,
    createDeployment: async () => { creates++; return receipt; },
    onCreated: id => { published = id; },
    readDeployment: async () => { reads++; throw new Error('read unavailable'); },
  }), error => error.outcomeUnknown === true && error.deploymentId === receipt.id);
  assert.equal(creates, 1); assert.equal(reads, 1); assert.equal(published, receipt.id);
});

test('Pages does not overlap stuck status reads or accept a late success', async () => {
  let reads = 0, resolve, signal;
  const pending = new Promise(done => { resolve = done; });
  await assert.rejects(deploy.deployVerifiedPages({ ...input, requestTimeoutMs: 20,
    createDeployment: async () => receipt,
    readDeployment: args => { reads++; signal = args.signal; return pending; },
  }), error => error.outcomeUnknown === true && error.deploymentId === receipt.id);
  assert.equal(signal.aborted, true); resolve({ status: 'succeed' }); await sleep(5); assert.equal(reads, 1);
});

test('Pages keeps terminal failure distinct from unknown outcomes', async () => {
  for (const status of ['deployment_failed', 'deployment_content_failed', 'deployment_cancelled']) {
    let creates = 0;
    await assert.rejects(deploy.deployVerifiedPages({ ...input,
      createDeployment: async () => { creates++; return receipt; }, readDeployment: async () => ({ status }),
    }), error => error.code === 'PAGES_DEPLOYMENT_FAILED' && error.outcomeUnknown === false && error.deploymentId === receipt.id);
    assert.equal(creates, 1);
  }
});

test('Pages lost final status preserves the receipt as unknown', async () => {
  await assert.rejects(deploy.deployVerifiedPages({ ...input,
    createDeployment: async () => receipt, readDeployment: async () => ({ status: 'deployment_lost' }),
  }), error => error.outcomeUnknown === true && error.deploymentId === receipt.id);
});

test('Pages incomplete creation receipts and unsafe public URLs cannot be reported as success', async () => {
  for (const response of [{}, { ...receipt, id: '../other' }, { ...receipt, page_url: 'javascript:alert(1)' }, { ...receipt, page_url: 'https://user:pass@example.com' }]) {
    let creates = 0;
    await assert.rejects(deploy.deployVerifiedPages({ ...input,
      createDeployment: async () => { creates++; return response; }, readDeployment: async () => ({ status: 'succeed' }),
    }), error => error.outcomeUnknown === true);
    assert.equal(creates, 1);
  }
});

test('Pages pending or unrecognized status expires without cancelling or replaying the deployment', async () => {
  let creates = 0;
  await assert.rejects(deploy.deployVerifiedPages({ ...input, timeoutMs: 25,
    createDeployment: async () => { creates++; return receipt; }, readDeployment: async () => ({ status: 'new_server_status' }),
  }), error => error.outcomeUnknown === true && error.deploymentId === receipt.id);
  assert.equal(creates, 1);
});

test('Pages workflow disables write retries and uses the source CI revision and upload receipt', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /retries: 0/);
  assert.match(workflow, /PAGES_BUILD_VERSION: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(workflow, /PAGES_ARTIFACT_ID: \$\{\{ steps\.upload\.outputs\.artifact_id \}\}/);
  assert.match(workflow, /onCreated: id => core\.setOutput\('deployment_id', id\)/);
  assert.doesNotMatch(workflow, /uses: actions\/deploy-pages@/);
});
