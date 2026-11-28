import memberAgentRoutes from './member-agent.js';
import { collectDockerOutput } from '../lib/docker-streams.js';
import { listAccounts, saveAccount, grantsFor, assertProjectGrant, accountAudit } from '../lib/accounts.js';
import { getHost, getDockerForHost, hostConnectionRevision } from '../services/docker-hosts.js';
import { scanProjects, scanProjectInventory } from '../services/scanner.js';
import { withProjectOperationLock } from '../services/project-operation-lock.js';
import { redactSecrets, harvestSecretValues } from '../lib/secret-redactor.js';
import db, { getProjectPreference } from '../lib/db.js';

const fail = (message, statusCode = 403) => Object.assign(new Error(message), { statusCode });
const admin = request => { if (request.principal?.role !== 'admin') throw fail('仅管理员可管理成员'); };
export default async function teamRoutes(app) {
  await app.register(memberAgentRoutes);
  app.get('/accounts', async request => { admin(request); return { accounts: listAccounts() }; });
  app.put('/accounts', { schema: { body: { type: 'object', additionalProperties: false, required: ['username', 'role', 'grants'], properties: {
    id: { type: 'string', maxLength: 128 }, revision: { type: 'integer', minimum: 1 }, username: { type: 'string', maxLength: 40 }, displayName: { type: 'string', maxLength: 80 },
    password: { type: 'string', maxLength: 200 }, role: { type: 'string', enum: ['admin', 'operator', 'viewer'] }, enabled: { type: 'boolean' },
    grants: { type: 'array', maxItems: 200, items: { type: 'object', required: ['hostId','projectId'], additionalProperties: false, properties: { hostId: { type: 'string', minLength: 1, maxLength: 128 }, projectId: { type: 'string', minLength: 1, maxLength: 256 } } } },
  } } } }, async request => { admin(request); return { account: saveAccount(request.body, request.principal.id) }; });
  app.get('/audit', async request => { admin(request); return { events: db.prepare('SELECT id,actor,action,target,details_json,created_at FROM account_audit ORDER BY id DESC LIMIT 200').all() }; });
  app.get('/catalog', async request => {
    admin(request);
    const inventory = await scanProjectInventory();
    return inventory;
  });
  app.get('/projects', async request => {
    const grants = grantsFor(request.principal.id), projects = [], unavailable = [], revisions = new Map();
    for (const hostId of [...new Set(grants.map(g => g.hostId))]) {
      try {
        revisions.set(hostId, hostConnectionRevision(hostId));
        const rows = await scanProjects(hostId);
        for (const project of rows) {
          if (!project.managed || !grants.some(g => g.hostId === hostId && g.projectId === project.id)) continue;
          assertProjectGrant(request.principal, hostId, project.id);
          projects.push({ id: project.id, hostId, hostName: getHost(hostId)?.name || hostId, projectName: project.projectName, groupName: project.groupName || '',
            containers: project.containers.map(c => ({ id: c.id, name: c.name, service: c.service, state: c.state, status: c.statusText, image: c.image })) });
        }
      } catch { unavailable.push({ hostId, message: '节点暂不可达或授权已更新，请刷新核对' }); }
    }
    // Earlier nodes may have completed before a later await changed management,
    // grants or node configuration. Recheck the complete response without awaits.
    const currentProjects = projects.filter(project => {
      try {
        assertProjectGrant(request.principal, project.hostId, project.id);
        if (!getProjectPreference(project.id).managed) return false;
        assertHostRevision(project.hostId, revisions.get(project.hostId));
        return true;
      } catch {
        if (!unavailable.some(node => node.hostId === project.hostId)) unavailable.push({ hostId: project.hostId, message: '节点暂不可达或授权已更新，请刷新核对' });
        return false;
      }
    });
    const currentHosts = new Set(grantsFor(request.principal.id).map(grant => grant.hostId));
    return { projects: currentProjects, unavailable: unavailable.filter(node => currentHosts.has(node.hostId)) };
  });
  function assertHostRevision(hostId, revision) {
    if (!getHost(hostId) || hostConnectionRevision(hostId) !== revision) throw fail('节点连接已变化，请刷新后重试', 409);
  }
  function assertTargetCurrent(request, revision, write = false) {
    const { hostId, projectId } = request.params;
    assertHostRevision(hostId, revision);
    assertProjectGrant(request.principal, hostId, projectId, write);
    if (!getProjectPreference(projectId).managed) throw fail('项目已取消纳管，请刷新后重试', 403);
  }
  function assertContainerIdentity(inspection, containerId, projectName) {
    if (inspection?.Id !== containerId || inspection.Config?.Labels?.['com.docker.compose.project'] !== projectName) throw fail('容器身份已变化，请刷新后重试', 409);
  }
  async function target(request, write = false) {
    const { hostId, projectId, containerId } = request.params;
    assertProjectGrant(request.principal, hostId, projectId, write);
    const revision = hostConnectionRevision(hostId), docker = getDockerForHost(hostId);
    const project = (await scanProjects(hostId)).find(p => p.id === projectId && p.managed);
    if (!project || !project.containers.some(c => c.id === containerId)) throw fail('容器不属于已授权的纳管项目', 404);
    assertTargetCurrent(request, revision, write);
    const container = docker.getContainer(containerId);
    const inspection = await container.inspect();
    assertContainerIdentity(inspection, containerId, project.projectName);
    assertTargetCurrent(request, revision, write);
    return { docker, container, project, revision };
  }
  app.get('/projects/:hostId/:projectId/containers/:containerId/logs', async request => {
    const { container, revision } = await target(request);
    const buffer = await container.logs({ stdout: true, stderr: true, tail: 200, timestamps: true, follow: false });
    assertTargetCurrent(request, revision);
    const bytes = Buffer.from(buffer);
    const multiplexed = bytes.length >= 8 && [0, 1, 2].includes(bytes[0]) && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0;
    const text = (multiplexed ? await collectDockerOutput(bytes) : bytes.toString('utf8')).slice(-128000);
    harvestSecretValues(text);
    assertTargetCurrent(request, revision);
    return { logs: redactSecrets(text), truncated: bytes.length > 128000 };
  });
  app.post('/projects/:hostId/:projectId/containers/:containerId/action', { schema: { body: { type: 'object', additionalProperties: false, required: ['action', 'confirmContainerId'], properties: { action: { type: 'string', enum: ['start','stop','restart'] }, confirmContainerId: { type: 'string', maxLength: 128 } } } } }, async (request, reply) => {
    if (request.body.confirmContainerId !== request.params.containerId) throw fail('请确认操作的容器', 400);
    return withProjectOperationLock(request.params.projectId, async () => {
      const { container, revision, project } = await target(request, true);
      const action = request.body.action, identity = { ...request.params, action, hostRevision: revision, projectName: project.projectName };
      accountAudit(request.principal.id, 'container_action_started', request.params.containerId, identity);
      try {
        await container[action](action === 'start' ? {} : { t: 10 });
        assertTargetCurrent(request, revision, true);
        const inspection = await container.inspect();
        assertTargetCurrent(request, revision, true);
        assertContainerIdentity(inspection, request.params.containerId, project.projectName);
        const state = inspection.State;
        const passed = action === 'stop' ? state.Running === false : state.Running === true;
        accountAudit(request.principal.id, 'container_action_finished', request.params.containerId, { ...identity, verified: passed, status: state.Status });
        return { ok: passed, state: state.Status, verification: passed ? '容器运行状态已核对，业务健康请另行检查' : '容器状态未达到预期，请核对日志' };
      } catch (error) {
        accountAudit(request.principal.id, 'container_action_unknown', request.params.containerId, { ...identity, error: error.message });
        // Keep this handled outcome explicit; the global unexpected-error handler
        // intentionally hides internal 5xx details behind a generic message.
        return reply.code(502).send({ error: 'operation_outcome_unknown', message: '操作结果未确认，请刷新状态并检查日志，不要连续重试' });
      }
    });
  });
}
