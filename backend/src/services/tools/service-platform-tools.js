import {
  discoverServices,
  inspectService,
  serviceLogs,
  operateService,
  listServiceOperations,
} from '../service-platform/platform.js';
const id = { type: 'string', minLength: 1, maxLength: 1000 },
  hostId = { type: 'string', minLength: 1, maxLength: 128 };
const schema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
export function registerServicePlatformTools(agent) {
  const register = (name, description, parameters, execute, write = false) =>
    agent.registerTool(name, {
      description,
      parameters,
      execute,
      category: 'management',
      productDomain: 'management',
      readOnly: !write,
      requiredPermission: 'admin',
      confirmationRequired: write,
      requiresProject: false,
    });
  register(
    'service.discover',
    '发现指定节点的 Docker/Compose、systemd、普通进程、PM2/Supervisor 服务。返回准确 service ID、运行时和操作能力；未纳管不等于可控制。',
    schema({ hostId }, ['hostId']),
    async (p) => {
      const data = await discoverServices(p.hostId);
      return {
        hostId: p.hostId,
        summary: data.summary,
        runtimes: data.runtimes,
        services: data.services
          .map((s) => ({
            id: s.id,
            name: s.displayName,
            runtime: s.runtime,
            status: s.status,
            project: s.projectName,
            capabilities: s.capabilities,
            ports: s.ports,
            resources: s.resources,
          }))
          .slice(0, 300),
        total: data.services.length,
      };
    },
  );
  register(
    'service.inspect',
    '检查一个统一服务的原生状态、资源、端口、声明依赖和操作能力。先通过上下文或 service.discover 获取准确 ID；普通进程不能按 PID 推测身份。',
    schema({ id, hostId }, ['id', 'hostId']),
    (p) => inspectService(p.id, p.hostId),
  );
  register(
    'service.logs',
    '读取服务有界且脱敏的日志；无来源时明确失败，不读取任意宿主文件。',
    schema({ id, hostId }, ['id', 'hostId']),
    (p) => serviceLogs(p.id, p.hostId),
  );
  register('service.operations', '查询服务操作回执；结果未知时只核对，不重放。', schema({ id }, ['id']), async (p) => ({
    operations: listServiceOperations(p.id),
  }));
  register(
    'service.operate',
    '经硬确认后通过原生运行时启动/停止/重启服务，保留幂等回执并验收状态。必须使用最新 service.inspect 的 fingerprint 和唯一 UUID requestId。无法控制关键 VPN 或未授权服务，不提供 Shell。',
    schema(
      {
        id,
        hostId,
        action: { enum: ['start', 'stop', 'restart'] },
        expectedFingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        requestId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
      },
      ['id', 'hostId', 'action', 'expectedFingerprint', 'requestId'],
    ),
    async (p, context) => {
      const r = await operateService({ ...p, confirmed: true }, context.initiator || 'agent');
      if (r.status !== 'succeeded')
        return { ...r, success: false, message: '未通过运行状态验收；请查询原请求记录，禁止自动重放' };
      return r;
    },
    true,
  );
}
