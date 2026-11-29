import './helpers/isolated-db.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeSourceDeployment, runRecordedSourceDeployment, sourceGitUser } from '../src/services/source-deploy.js';

const project = {
  id: 'source-deploy-test',
  projectName: 'demo-stack',
  workingDir: '/srv/demo-stack',
  composeFiles: ['/srv/demo-stack/compose.yaml', '/srv/demo-stack/compose.prod.yaml'],
};
const beforeCommit = '1'.repeat(40);
const afterCommit = '2'.repeat(40);

test('source deploy: workspace Git uses the directory owner, SSH keeps its login identity', async () => {
  for (const user of ['1000:1001', '0:0']) {
    const actual = await sourceGitUser({}, project, async (_runner, args, options) => {
      assert.deepEqual(args, ['stat', '-c', '%u:%g', '--', project.workingDir]);
      assert.equal(options.timeoutMs, 15000);
      return { code: 0, stdout: user + '\n' };
    });
    assert.equal(actual, user);
  }
  assert.equal(await sourceGitUser({ __ssh: true }, project, () => assert.fail('do not override SSH identity')), undefined);
});

test('source deploy: owner lookup failure never falls back to root', async () => {
  for (const result of [{ code: 1, stdout: '0:0' }, { code: null, stdout: '1000:1000' },
    { code: 0, stdout: 'root' }, { code: 0, stdout: '0:0\n1000:1000' }, { code: 0, stdout: '4294967295:0' }]) {
    await assert.rejects(sourceGitUser({}, project, async () => result), error => {
      assert.equal(error.code, 'SOURCE_DEPLOY_OWNER_UNAVAILABLE');
      assert.equal(error.executionStarted, false); assert.equal(error.outcomeUnknown, false);
      return true;
    });
  }
  const timeout = Object.assign(new Error('stat timeout'), { statusCode: 504 });
  await assert.rejects(sourceGitUser({}, project, async () => { throw timeout; }), error => {
    assert.equal(error, timeout); assert.equal(error.executionStarted, false); assert.equal(error.outcomeUnknown, false); return true;
  });
});

function commandHarness(overrides = {}) {
  const calls = [];
  let statusChecks = 0;
  const runCommand = async (args, options) => {
    calls.push({ args, options });
    const joined = args.join(' ');
    if (joined.includes('rev-parse --show-prefix')) return { code: 0, stdout: overrides.repoPrefix ?? '', stderr: '' };
    if (joined.includes('branch --show-current')) return { code: 0, stdout: String(overrides.branch ?? 'main') + '\n', stderr: '' };
    if (joined.includes('symbolic-full-name')) return { code: overrides.upstreamCode ?? 0, stdout: String(overrides.upstream ?? 'origin/main') + '\n', stderr: '' };
    if (joined.includes('status --porcelain')) { statusChecks += 1; return { code: 0, stdout: (statusChecks > 1 ? overrides.postPullStatus : overrides.status) ?? '', stderr: '' }; }
    if (joined.includes('rev-parse HEAD')) return { code: 0, stdout: (calls.filter(call => call.args.join(' ').includes('rev-parse HEAD')).length === 1 ? beforeCommit : (overrides.afterCommit ?? afterCommit)) + '\n', stderr: '' };
    if (joined.includes('pull --ff-only')) return { code: overrides.pullCode ?? 0, stdout: 'Fast-forward\n', stderr: overrides.pullError || '' };
    if (joined.includes('compose') && joined.includes('config --quiet')) return { code: overrides.configCode ?? 0, stdout: '', stderr: overrides.configError || '' };
    if (joined.includes('compose') && joined.includes('up -d --build')) return { code: overrides.buildCode ?? 0, stdout: 'build complete\n', stderr: '' };
    throw new Error('Unexpected command: ' + joined);
  };
  return { calls, runCommand };
}

test('source deploy: clean tracked branch pulls fast-forward, validates config, then builds and starts', async () => {
  const { calls, runCommand } = commandHarness();
  const output = [];
  const result = await executeSourceDeployment(project, { runCommand, onOutput: (stream, chunk) => output.push([stream, chunk]) });
  assert.ok(calls.filter(call => call.args[0] === 'git').every(call => call.args[1] === '-c' && call.args[2] === 'safe.directory=/srv/demo-stack'));
  const commandLines = calls.map(call => call.args.join(' '));
  const pullIndex = commandLines.findIndex(command => command.includes('pull --ff-only'));
  const configIndex = commandLines.findIndex(command => command.includes('config --quiet'));
  const buildIndex = commandLines.findIndex(command => command.includes('up -d --build'));
  assert.ok(pullIndex > 0 && configIndex > pullIndex && buildIndex > configIndex);
  assert.deepEqual(result, { branch: 'main', upstream: 'origin/main', beforeCommit, afterCommit, updated: true });
  assert.ok(commandLines[configIndex].includes('--project-directory /srv/demo-stack'));
  assert.ok(commandLines[configIndex].includes('-f /srv/demo-stack/compose.yaml -f /srv/demo-stack/compose.prod.yaml'));
  assert.ok(commandLines[buildIndex].endsWith('up -d --build'));
  assert.ok(output.some(([, text]) => text.includes('请继续检查容器运行状态')));
  assert.ok(calls.some(call => call.options.timeoutMs === 15 * 60_000));
});

test('source deploy: refuses modified or untracked worktree before pulling', async () => {
  for (const status of [' M compose.yaml', '?? .env.local']) {
    const { calls, runCommand } = commandHarness({ status });
    await assert.rejects(executeSourceDeployment(project, { runCommand }), { code: 'SOURCE_DEPLOY_WORKTREE_DIRTY' });
    assert.equal(calls.some(call => call.args.includes('pull')), false);
    assert.equal(calls.some(call => call.args.includes('compose')), false);
  }
});

test('source deploy: refuses nested repository working directories before pulling', async () => {
  const nested = commandHarness({ repoPrefix: 'services/api/' });
  await assert.rejects(executeSourceDeployment(project, { runCommand: nested.runCommand }), { code: 'SOURCE_DEPLOY_REPOSITORY_ROOT_MISMATCH' });
  assert.equal(nested.calls.some(call => call.args.includes('pull')), false);
});

test('source deploy: refuses detached HEAD and missing upstream', async () => {
  const detached = commandHarness({ branch: '' });
  await assert.rejects(executeSourceDeployment(project, { runCommand: detached.runCommand }), { code: 'SOURCE_DEPLOY_DETACHED_HEAD' });
  assert.equal(detached.calls.some(call => call.args.includes('pull')), false);

  const noUpstream = commandHarness({ upstream: '', upstreamCode: 128 });
  await assert.rejects(executeSourceDeployment(project, { runCommand: noUpstream.runCommand }), { code: 'SOURCE_DEPLOY_NO_UPSTREAM', exitCode: 128 });
  assert.equal(noUpstream.calls.some(call => call.args.includes('pull')), false);
});

test('source deploy: post-pull hooks that dirty the worktree prevent Compose build', async () => {
  const { calls, runCommand } = commandHarness({ postPullStatus: ' M generated.env' });
  await assert.rejects(executeSourceDeployment(project, { runCommand }), { code: 'SOURCE_DEPLOY_POST_PULL_DIRTY' });
  assert.equal(calls.some(call => call.args.includes('compose')), false);
});

test('source deploy: pull failure never proceeds to Compose', async () => {
  const { calls, runCommand } = commandHarness({ pullCode: 1, pullError: 'Not possible to fast-forward' });
  await assert.rejects(executeSourceDeployment(project, { runCommand }), /拉取源码.*失败/);
  assert.equal(calls.some(call => call.args.includes('compose')), false);
});

test('source deploy: invalid Compose config never builds or starts containers', async () => {
  const { calls, runCommand } = commandHarness({ configCode: 1, configError: 'invalid compose file' });
  await assert.rejects(executeSourceDeployment(project, { runCommand }), /校验 Compose 配置失败/);
  assert.equal(calls.some(call => call.args.includes('up')), false);
});

test('source deploy: build failure is reported and does not retry automatically', async () => {
  const { calls, runCommand } = commandHarness({ buildCode: 17 });
  await assert.rejects(executeSourceDeployment(project, { runCommand }), error => {
    assert.match(error.message, /构建并启动服务 .*失败/);
    assert.equal(error.exitCode, 17);
    return true;
  });
  assert.equal(calls.filter(call => call.args.includes('up')).length, 1);
});


test('source deploy: uncertain mutation completion requires reconciliation and never advances', async () => {
  for (const command of ['pull', 'up']) {
    for (const code of [124, 137, 143, null, undefined]) {
      const harness = commandHarness();
      const runCommand = async (args, options) => {
        const result = await harness.runCommand(args, options);
        return args.includes(command) ? { ...result, code } : result;
      };
      await assert.rejects(executeSourceDeployment(project, { runCommand }), error => {
        assert.equal(error.outcomeUnknown, true, command + ':' + code);
        assert.equal(error.exitCode, code ?? null);
        assert.match(error.message, /核对/);
        return true;
      });
      assert.equal(harness.calls.at(-1).args.includes(command), true);
      assert.equal(harness.calls.filter(call => call.args.includes(command)).length, 1);
    }
  }
});

test('source deploy: missing read-only command status remains null without claiming a mutation', async () => {
  const harness = commandHarness();
  await assert.rejects(executeSourceDeployment(project, {
    runCommand: async (args, options) => ({ ...await harness.runCommand(args, options), code: null }),
  }), error => {
    assert.equal(error.exitCode, null);
    assert.equal(error.outcomeUnknown, false);
    return true;
  });
  assert.equal(harness.calls.length, 1);
});

test('source deploy: transport loss distinguishes read-only preflight from mutations', async () => {
  for (const command of ['--show-prefix', 'pull', 'config', 'up']) {
    const harness = commandHarness();
    const error = Object.assign(new Error('connection lost'), { statusCode: 504 });
    const runCommand = async (args, options) => {
      const result = await harness.runCommand(args, options);
      if (args.includes(command)) throw error;
      return result;
    };
    await assert.rejects(executeSourceDeployment(project, { runCommand }), failure => {
      assert.equal(failure.outcomeUnknown, ['pull', 'up'].includes(command), command);
      assert.equal(typeof failure.stage, 'string');
      return true;
    });
    assert.equal(harness.calls.at(-1).args.includes(command), true);
  }
});


test('source deploy: supplementary history and cache failures preserve completed deployment', async () => {
  let calls = 0;
  const output = [];
  const result = await runRecordedSourceDeployment(project, { onOutput: (_, text) => output.push(text) }, {
    runSourceDeployment: async () => { calls++; return { beforeCommit, afterCommit }; },
    invalidateScanCache: () => { throw new Error('private-cache-detail'); },
    addOperation: () => { throw new Error('private-history-detail'); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.afterCommit, afterCommit);
  assert.equal(result.warnings.length, 2);
  assert.equal(calls, 1);
  assert.match(output.join(''), /操作历史/);
  assert.doesNotMatch(JSON.stringify({ result, output }), /private-(cache|history)-detail/);
});

test('source deploy: supplementary history failure cannot replace the original mutation error', async () => {
  let calls = 0, recorded;
  const failure = Object.assign(new Error('original command failure'), { outcomeUnknown: true, stage: '构建' });
  await assert.rejects(runRecordedSourceDeployment(project, { onOutput: () => { throw new Error('observer failed'); } }, {
    runSourceDeployment: async () => { calls++; throw failure; },
    invalidateScanCache: () => {},
    addOperation: operation => { recorded = operation; throw new Error('history failed'); },
  }), error => {
    assert.equal(error, failure);
    assert.equal(error.outcomeUnknown, true);
    assert.equal(error.stage, '构建');
    assert.equal(error.warnings.length, 1);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(recorded.status, 'failed');
});

test('source deploy: completed steps keep normal history without warnings', async () => {
  let recorded, invalidated = 0;
  const result = await runRecordedSourceDeployment(project, {}, {
    runSourceDeployment: async (_project, { onOutput }) => { onOutput('stdout', 'built fixture'); return { beforeCommit, afterCommit }; },
    invalidateScanCache: () => { invalidated++; },
    addOperation: operation => { recorded = operation; },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, []);
  assert.equal(invalidated, 1);
  assert.equal(recorded.status, 'success');
  assert.equal(recorded.detail, 'built fixture');
});


test('source deploy: node connection change after config prevents the next mutation command', async () => {
  const harness = commandHarness(); let changed = false;
  await assert.rejects(executeSourceDeployment(project, {
    runCommand: async (args, options) => {
      const result = await harness.runCommand(args, options);
      if (args.includes('config')) changed = true;
      return result;
    },
    beforeCommand: () => { if (changed) throw Object.assign(new Error('node changed'), { code: 'SOURCE_HOST_CHANGED', executionStarted: false }); },
  }), error => {
    assert.equal(error.code, 'SOURCE_HOST_CHANGED');
    assert.equal(error.outcomeUnknown, false);
    return true;
  });
  assert.equal(harness.calls.some(call => call.args.includes('up')), false);
  assert.equal(harness.calls.filter(call => call.args.includes('pull')).length, 1);
});
