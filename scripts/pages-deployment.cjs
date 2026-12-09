'use strict';

const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const terminalFailures = new Set(['deployment_failed', 'deployment_content_failed', 'deployment_cancelled']);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

// Use the exact upload receipt already verified by waitForPagesArtifact. A second
// name lookup can return an empty replica after the first lookup succeeded.
// API fields/statuses follow actions/deploy-pages v5.0.1's api-client/deployment.
async function deployVerifiedPages({ artifact, artifactId, artifactName, buildVersion,
  createDeployment, readDeployment, onCreated = () => {}, log = () => {},
  timeoutMs = 600000, requestTimeoutMs = 15000, pollMs = 5000 }) {
  const id = String(artifactId);
  if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))
    || String(artifact?.id) !== id || typeof artifactName !== 'string' || !artifactName.trim() || artifact?.name !== artifactName
    || !/^[a-f0-9]{40}$/.test(buildVersion || '')
    || typeof createDeployment !== 'function' || typeof readDeployment !== 'function') {
    throw new Error('Invalid Pages upload receipt or source revision; deployment was not started.');
  }
  for (const value of [timeoutMs, requestTimeoutMs, pollMs]) {
    if (!Number.isFinite(value) || value <= 0 || value > 600000) throw new Error('Invalid Pages deadline; deployment was not started.');
  }
  const deadline = performance.now() + timeoutMs;
  const bounded = async callback => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Pages observation deadline exceeded.');
    const controller = new AbortController();
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => callback(controller.signal)),
        new Promise((_, reject) => { timer = setTimeout(() => {
          controller.abort(); reject(new Error('Pages request deadline exceeded.'));
        }, Math.min(remaining, requestTimeoutMs)); }),
      ]);
      if (performance.now() >= deadline) throw new Error('Pages observation deadline exceeded.');
      return result;
    } finally { clearTimeout(timer); }
  };
  const unconfirmed = (message, cause, deploymentId = null) => Object.assign(new Error(message, { cause }), {
    code: 'PAGES_DEPLOYMENT_UNCONFIRMED', outcomeUnknown: true, deploymentId,
  });
  let deployment;
  try {
    // This is the only write. Callers must also disable HTTP client retries.
    deployment = await bounded(signal => createDeployment({ artifactId: Number(id), buildVersion, signal }));
  } catch (cause) {
    throw unconfirmed('Pages creation response was not confirmed; do not automatically submit another deployment.', cause);
  }
  const deploymentId = typeof deployment?.id === 'number' && Number.isSafeInteger(deployment.id)
    ? String(deployment.id) : deployment?.id;
  if (!validId(deploymentId)) throw unconfirmed('Pages creation response omitted a valid deployment ID; do not resubmit.');
  // Publish the receipt before observing, so a read failure does not lose it.
  try { onCreated(deploymentId); }
  catch (cause) { throw unconfirmed(`Pages deployment ${deploymentId} was created but its receipt could not be published.`, cause, deploymentId); }
  log(`Created Pages deployment ${deploymentId} for ${buildVersion} from artifact ${id}.`);
  for (;;) {
    let status;
    try { status = await bounded(signal => readDeployment({ deploymentId, signal })); }
    catch (cause) { throw unconfirmed(`Pages deployment ${deploymentId} could not be confirmed; inspect this deployment before retrying.`, cause, deploymentId); }
    if (status?.status === 'succeed') {
      let pageUrl;
      try { pageUrl = new URL(deployment.page_url); } catch { /* Reject incomplete success responses below. */ }
      if (pageUrl?.protocol !== 'https:' || pageUrl.username || pageUrl.password) {
        throw unconfirmed(`Pages deployment ${deploymentId} succeeded but its public URL was invalid.`, undefined, deploymentId);
      }
      return { deploymentId, pageUrl: pageUrl.href, status: 'succeed', artifactId: Number(id), buildVersion };
    }
    if (terminalFailures.has(status?.status)) {
      throw Object.assign(new Error(`Pages deployment ${deploymentId} ended with ${status.status}.`), {
        code: 'PAGES_DEPLOYMENT_FAILED', deploymentId, outcomeUnknown: false,
      });
    }
    if (status?.status === 'deployment_lost') {
      throw unconfirmed(`Pages deployment ${deploymentId} lost its final status; inspect this deployment before retrying.`, undefined, deploymentId);
    }
    log(`Pages deployment ${deploymentId}: ${typeof status?.status === 'string' ? status.status : 'unknown status'}.`);
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw unconfirmed(`Pages deployment ${deploymentId} is still unconfirmed at the deadline.`, undefined, deploymentId);
    await sleep(Math.min(pollMs, remaining));
  }
}

module.exports = { deployVerifiedPages };
