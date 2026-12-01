import {
  discoverServices,
  inspectService,
  serviceLogs,
  operateService,
  listServiceOperations,
  setServicePreferences,
  registerServiceDefinition,
  enrollHostService,
  reconcileServiceOperation,
} from '../services/service-platform/platform.js';
import { getActiveHostId } from '../services/docker-hosts.js';
import { SERVICE_ACTIONS } from '../services/service-platform/domain.js';
const id = {
  type: 'string',
  minLength: 1,
  maxLength: 1000,
  pattern: '^(docker|systemd|process|pm2|supervisor|openvpn3):[A-Za-z0-9_-]+$',
};
const hostId = { type: 'string', minLength: 1, maxLength: 128 };
const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const operation = {
  id,
  hostId,
  action: { type: 'string', enum: SERVICE_ACTIONS },
  requestId: { type: 'string', format: 'uuid' },
  expectedFingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  confirmed: { type: 'boolean', const: true },
};
export default async function servicePlatformRoutes(app) {
  const host = (r) => r.query.hostId || getActiveHostId();
  app.get(
    '/',
    { schema: { querystring: object({ hostId, fresh: { type: 'string', enum: ['1', '0'] } }) } },
    async (r) => discoverServices(host(r), r.query.fresh === '1'),
  );
  const detail = { schema: { querystring: object({ id, hostId }, ['id']) } };
  app.get('/detail', detail, async (r) => inspectService(r.query.id, host(r)));
  app.get('/logs', detail, async (r) => serviceLogs(r.query.id, host(r)));
  app.get('/operations', { schema: { querystring: object({ id }) } }, async (r) => ({
    operations: listServiceOperations(r.query.id),
  }));
  app.post('/operations', { schema: { body: object(operation, Object.keys(operation)) } }, async (r) =>
    operateService(r.body, r.principal?.id || 'admin'),
  );
  app.post(
    '/operations/reconcile',
    {
      schema: {
        body: object(
          {
            ...operation,
            confirmation: { const: '已人工核对，不重放' },
            reason: { type: 'string', minLength: 8, maxLength: 500 },
          },
          [...Object.keys(operation), 'confirmation', 'reason'],
        ),
      },
    },
    async (r) => reconcileServiceOperation(r.body, r.principal?.id || 'admin'),
  );
  app.put(
    '/preferences',
    {
      schema: {
        body: object(
          {
            id,
            hostId,
            group: { type: 'string', maxLength: 100 },
            displayName: { type: 'string', maxLength: 100 },
            managed: { type: 'boolean' },
            favorite: { type: 'boolean' },
            confirmed: { type: 'boolean' },
            healthCheck: {
              anyOf: [
                { type: 'null' },
                object(
                  {
                    type: { enum: ['http', 'tcp'] },
                    port: { type: 'integer', minimum: 1, maximum: 65535 },
                    path: { type: 'string', maxLength: 500 },
                  },
                  ['type', 'port'],
                ),
              ],
            },
          },
          ['id', 'hostId'],
        ),
      },
    },
    async (r) => setServicePreferences(r.body.id, r.body.hostId, r.body),
  );
  app.post(
    '/definitions',
    {
      schema: {
        body: object(
          {
            hostId: { const: 'local' },
            name: { type: 'string', minLength: 1, maxLength: 100 },
            argv: { type: 'array', minItems: 1, maxItems: 80, items: { type: 'string', maxLength: 4096 } },
            cwd: { type: 'string', maxLength: 4096 },
            environment: {
              type: 'object',
              maxProperties: 80,
              additionalProperties: { type: 'string', maxLength: 4096 },
            },
            restart: { type: 'boolean' },
            observedId: { type: 'string', maxLength: 1000 },
            confirmed: { const: true },
          },
          ['hostId', 'name', 'argv', 'cwd', 'confirmed'],
        ),
      },
    },
    async (r) => registerServiceDefinition(r.body),
  );
  app.post(
    '/enroll',
    {
      schema: {
        body: object({ id, hostId: { const: 'local' }, confirmed: { const: true } }, ['id', 'hostId', 'confirmed']),
      },
    },
    async (r) => enrollHostService(r.body.id, r.body.confirmed, r.body.hostId),
  );
}
