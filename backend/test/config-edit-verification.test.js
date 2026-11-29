import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const root = await mkdtemp(path.join(os.tmpdir(), 'agent-config-verification-'));
process.env.DB_PATH = path.join(root, 'state.db');
const cli = path.join(root, 'compose.mjs');
await writeFile(cli, `import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
const args=process.argv.slice(2), files=args.flatMap((arg,index)=>arg==='-f'?[args[index+1]]:[]), folder=path.dirname(files[0]);
appendFileSync(path.join(folder,'calls.jsonl'), JSON.stringify({files,args})+'\\n');
if(files.some(file=>readFileSync(file,'utf8').includes('INVALID_FIXTURE'))) { process.stderr.write('merged model invalid'); process.exit(1); }
if(files.every(file=>!path.basename(file).startsWith('.composeops-')) && existsSync(path.join(folder,'late-edit'))) {
 writeFileSync(files[1],readFileSync(path.join(folder,'late-edit')));
}
`);
process.env.COMPOSE_BIN = `${process.execPath} ${cli}`;
const { OperationsAgent } = await import('../src/services/agent/engine.js');
const { PostconditionValidator } = await import('../src/services/agent-tool-categories.js');
const { verifyConfigEdit, composeContentHash } = await import('../src/services/agent/config-edit-verification.js');
const { getDockerForHost } = await import('../src/services/docker-hosts.js');
const { scanProjects, invalidateScanCache } = await import('../src/services/scanner.js');
const { setProjectPreference, listComposeBackups, createAiSession } = await import('../src/lib/db.js');
const { createRun, patchRun } = await import('../src/services/agent/run-store.js');
const base = 'services:\n  api:\n    image: fixture:old\n  db:\n    image: fixture-db\n';
const override = 'services:\n  api:\n    depends_on: [db]\n    environment:\n      MODE: old\n';
test.after(async () => { (await import('../src/lib/db.js')).default.close(); await rm(root, { recursive: true, force: true }); });

async function fixture(t) {
  const folder = await mkdtemp(path.join(root, 'project-')), baseFile = path.join(folder, 'compose.yaml'), overrideFile = path.join(folder, 'override.yaml');
  await writeFile(baseFile, base); await writeFile(overrideFile, override);
  const docker = getDockerForHost('local');
  t.mock.method(docker, 'listContainers', async () => [{ Id: 'config-fixture-api', Names: ['/config-fixture-api'], State: 'running', Labels: {
    'com.docker.compose.project': path.basename(folder), 'com.docker.compose.project.working_dir': folder,
    'com.docker.compose.project.config_files': `${baseFile},${overrideFile}`,
  } }]);
  invalidateScanCache(); t.after(invalidateScanCache);
  const [found] = await scanProjects(); setProjectPreference(found.id, { managed: true, mountEnabled: true });
  const [project] = await scanProjects(), agent = new OperationsAgent();
  const params = { projectId: project.id, fileIndex: 1, path: 'services.api.environment.MODE', value: 'new', action: 'set' };
  return { folder, baseFile, overrideFile, project, agent, params };
}

test('编辑第二个 Compose 文件按实际目标和完整合并模型验收，不把已保存内容误报为失败', async t => {
  const f = await fixture(t);
  const outcome = await f.agent.executeTool('config.edit', f.params);
  assert.equal(outcome.success, true, outcome.error);
  assert.equal(outcome.postconditionStatus, 'passed'); assert.match(outcome.postconditionReason, /未部署/);
  assert.match(await readFile(f.overrideFile, 'utf8'), /MODE: new/); assert.equal(await readFile(f.baseFile, 'utf8'), base);
  assert.equal(listComposeBackups(f.project.id).length, 1);
  const calls = (await readFile(path.join(f.folder, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 2); assert.deepEqual(calls[1].files, [f.baseFile, f.overrideFile]);
  assert.ok(calls.every(call => call.args.slice(-2).join(' ') === 'config --quiet'));
});

test('保存后被外部编辑时保留外部内容，验收不建议直接回滚', async t => {
  const f = await fixture(t);
  const result = await f.agent.getTool('config.edit').execute(f.params, { project: f.project });
  const external = override.replace('old', 'external'); await writeFile(f.overrideFile, external);
  const validation = await PostconditionValidator.validate('config.edit', f.params, result, { project: f.project });
  assert.equal(validation.valid, false); assert.match(validation.reason, /内容.*变化|不一致/);
  assert.equal(await readFile(f.overrideFile, 'utf8'), external);
  assert.doesNotMatch(validation.reason, /请使用 config.rollback/);
});

test('后置 Compose 检查期间发生目标文件变化不能算通过', async t => {
  const f = await fixture(t), external = override.replace('old', 'late-external');
  await writeFile(path.join(f.folder, 'late-edit'), external);
  const result = await f.agent.executeTool('config.edit', f.params);
  assert.equal(result.success, false); assert.match(result.error, /内容.*变化|不一致/);
  assert.equal(await readFile(f.overrideFile, 'utf8'), external);
});

test('合并配置校验失败时仍不写文件、不新增备份，不将失败降级为静态语法通过', async t => {
  const f = await fixture(t);
  const result = await f.agent.executeTool('config.edit', { ...f.params, value: 'INVALID_FIXTURE' });
  assert.equal(result.success, false); assert.match(result.error, /merged model invalid/);
  assert.equal(await readFile(f.overrideFile, 'utf8'), override); assert.equal(listComposeBackups(f.project.id).length, 0);
});

test('持久任务恢复保留保存指纹，重复调用只复核不重写，外部变化也不覆盖', async t => {
  const f = await fixture(t), context = { sessionId: createAiSession(), hostId: 'local', projectId: f.project.id, initiator: 'admin' };
  const run = createRun('isolated config verification', context); context.durableRunId = run.id;
  t.after(() => patchRun(run.id, { status: 'completed' }));
  const first = await f.agent.executeTool('config.edit', f.params, context);
  assert.equal(first.success, true);
  const replay = await f.agent.executeTool('config.edit', f.params, context);
  assert.equal(replay.success, true); assert.equal(replay.result.savedContentHash, first.result.savedContentHash);
  assert.equal(listComposeBackups(f.project.id).length, 1);
  const external = override.replace('old', 'changed-after-replay'); await writeFile(f.overrideFile, external);
  const changed = await f.agent.executeTool('config.edit', f.params, context);
  assert.equal(changed.success, false); assert.match(changed.error, /不一致/);
  assert.equal(await readFile(f.overrideFile, 'utf8'), external); assert.equal(listComposeBackups(f.project.id).length, 1);
  assert.equal(Object.hasOwn(replay.result, 'previous'), false, '备份正文不能进入持久工具结果');
});

test('SSH/workspace 验收指定文件并通过同一完整 Compose 命令，不读取面板本机', async () => {
  const content = override.replace('old', 'new'), calls = [];
  const project = { id: 'remote-project', mounted: false, composeFiles: ['/remote/base.yml', '/remote/override.yml'] };
  const result = { ok: true, fileIndex: 1, filePath: project.composeFiles[1], savedContentHash: composeContentHash(content) };
  const controller = new AbortController();
  const dependencies = {
    readCompose: () => { throw new Error('不得读取本机'); },
    readWorkspaceCompose: async (target, index) => { assert.equal(target, project); calls.push(index); return { path: target.composeFiles[index], content }; },
    runWorkspaceComposeArgs: async (target, args, _onOutput, options) => {
      assert.equal(target, project); assert.deepEqual(args, ['config', '--quiet']); assert.equal(options.signal, controller.signal);
      assert.equal(options.timeoutMs, 30000); calls.push('check'); return 0;
    },
  };
  const checked = await verifyConfigEdit({ projectId: project.id, fileIndex: 1 }, result, { project, signal: controller.signal }, dependencies);
  assert.equal(checked.valid, true); assert.deepEqual(calls, [1, 'check', 1]);
  const failed = await verifyConfigEdit({ fileIndex: 1 }, result, { project }, { ...dependencies,
    runWorkspaceComposeArgs: async (_project, _args, onOutput) => { onOutput('stderr', 'merged remote model failed'); return 1; },
  });
  assert.equal(failed.valid, false); assert.match(failed.reason, /merged remote model failed/);
});

test('旧结果缺少保存证据、文件身份变化或取消时不能宣称验收通过', async () => {
  const project = { id: 'legacy', mounted: true }, controller = new AbortController();
  const result = { ok: true, fileIndex: 0, filePath: '/expected/compose.yml', savedContentHash: composeContentHash(base) };
  const noEvidence = await verifyConfigEdit({}, { ok: true, fileIndex: 0 }, { project });
  assert.equal(noEvidence.valid, false); assert.match(noEvidence.reason, /缺少/);
  const wrongPath = await verifyConfigEdit({}, result, { project }, { readCompose: async () => ({ path: '/other/compose.yml', content: base }) });
  assert.equal(wrongPath.valid, false); assert.match(wrongPath.reason, /路径/);
  controller.abort(new Error('用户停止验收'));
  const cancelled = await verifyConfigEdit({}, result, { project, signal: controller.signal }, { readCompose: () => { throw new Error('不应读取'); } });
  assert.equal(cancelled.valid, false); assert.match(cancelled.reason, /用户停止/);
});
