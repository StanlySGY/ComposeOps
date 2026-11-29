'use strict';

const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

/** Read-only gate using deploy-pages' Artifact SDK backend, never REST or deployment retries. */
async function waitForPagesArtifact({ listArtifacts, artifactId, artifactName, log = () => {},
  timeoutMs = 90_000, pollMs = 3000, requestTimeoutMs = 15_000 }) {
  if (typeof listArtifacts !== 'function' || !/^[1-9][0-9]*$/.test(String(artifactId))
    || !Number.isSafeInteger(Number(artifactId)) || typeof artifactName !== 'string' || !artifactName.trim()) {
    throw new Error('Pages artifact identity is missing or invalid; deployment was not started.');
  }
  for (const duration of [timeoutMs, pollMs, requestTimeoutMs]) {
    if (!Number.isFinite(duration) || duration <= 0 || duration > 120_000) throw new Error('Invalid artifact visibility deadline.');
  }
  const expectedId = String(artifactId), deadline = performance.now() + timeoutMs;
  const expired = () => new Error('Pages artifact visibility deadline exceeded; deployment was not started.');
  let attempts = 0;
  while (performance.now() < deadline) {
    let timer;
    let result;
    try {
      // A stuck SDK call ends this gate. Do not start overlapping queries.
      result = await Promise.race([
        Promise.resolve().then(() => listArtifacts()),
        new Promise((_, reject) => { timer = setTimeout(() => reject(expired()), Math.min(requestTimeoutMs, deadline - performance.now())); }),
      ]);
    } finally { clearTimeout(timer); }
    attempts++;
    if (performance.now() >= deadline) throw expired();
    if (!Array.isArray(result?.artifacts) || result.artifacts.some(item => !item || typeof item.name !== 'string')) {
      throw new Error('Artifact service returned invalid metadata; deployment was not started.');
    }
    const matches = result.artifacts.filter(item => item.name === artifactName);
    if (matches.length > 1 || (matches.length === 1 && String(matches[0].id) !== expectedId)) {
      throw new Error('Pages artifact identity is ambiguous or differs from this upload; deployment was not started.');
    }
    if (matches.length === 1) {
      log(`Pages artifact ${expectedId} is visible after ${attempts} read-only checks.`);
      return matches[0];
    }
    log(`Pages artifact is not visible yet (check ${attempts}); waiting for this upload.`);
    await sleep(Math.min(pollMs, Math.max(0, deadline - performance.now())));
  }
  throw expired();
}

module.exports = { waitForPagesArtifact };
