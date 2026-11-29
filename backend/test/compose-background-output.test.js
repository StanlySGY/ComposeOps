import './helpers/isolated-db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerComposeTools } from '../src/services/tools/compose-tools.js';
import { getDockerForHost } from '../src/services/docker-hosts.js';
import { waitForTaskOutput, resetBackgroundTasks, drainTaskNotifications } from '../src/services/agent/background-tasks.js';

test.beforeEach(resetBackgroundTasks);
test.afterEach(resetBackgroundTasks);

for (const failed of [false, true]) test(`Compose 后台执行保留${failed ? 'stderr 错误' : 'stdout 进度'}正文供用户与 Agent 核对`, async t => {
  const tools = new Map();
  registerComposeTools({ registerTool(name, spec) { tools.set(name, spec); return this; } });
  const project = {
    id: 'background-output', name: '输出验收', hostId: 'local', managed: true,
    editable: false, mounted: false, mountEnabled: false,
    containers: [{ id: 'output-fixture', service: 'api', name: 'output-api', state: 'exited' }],
  };
  let starts = 0;
  t.mock.method(getDockerForHost('local'), 'getContainer', id => {
    assert.equal(id, 'output-fixture');
    return {
      inspect: async () => ({ State: { Status: 'exited' } }),
      start: async () => { starts++; if (failed) throw new Error('验收端口已占用'); },
    };
  });
  const task = await tools.get('compose.up').execute({ background: true, services: ['api'] }, { project, sessionId: 41 });
  assert.equal(task.background, true);
  const result = await waitForTaskOutput(task.taskId, 1000, { consume: false });
  assert.equal(starts, 1);
  assert.equal(result.status, failed ? 'failed' : 'completed');
  assert.match(result.output, /output-api/);
  assert.match(result.output, failed ? /启动失败 - 验收端口已占用/ : /已启动/);
  assert.notEqual(result.output, failed ? 'stderr' : 'stdout');
  const notification = drainTaskNotifications(41);
  assert.match(notification, failed ? /验收端口已占用/ : /已启动/);
});
