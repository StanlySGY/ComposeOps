/**
 * lib/config-schema.js — 环境变量与设置键的集中注册和启动验证。
 *
 * 每个环境变量声明：名称、类型、默认值、是否必需、可选值范围。
 * 启动时调用 validateEnv() 输出诊断信息，不阻断启动（仅 warn）。
 */

const ENV_SCHEMA = [
  // === 核心 ===
  { name: 'DB_PATH', type: 'path', default: './data/composeops.db', desc: 'SQLite 数据库文件路径' },
  { name: 'PORT', type: 'port', default: null, desc: '监听端口(与 APP_PORT 二选一)' },
  { name: 'APP_PORT', type: 'port', default: null, desc: '监听端口(PORT 的别名)' },
  { name: 'HOST', type: 'string', default: '0.0.0.0', desc: '绑定地址' },

  // === 功能开关 ===
  { name: 'SERVE_FRONTEND', type: 'bool', default: '0', desc: '是否由后端托管前端静态文件' },
  { name: 'ENABLE_SHELL', type: 'bool', default: '0', desc: '是否启用 Web Shell' },
  { name: 'EMBED_MODE', type: 'bool', default: '0', desc: '跨域嵌入模式(iframe/Cloud Run)' },
  { name: 'DISABLE_BACKGROUND_JOBS', type: 'bool', default: '0', desc: '禁用所有后台定时任务' },
  { name: 'OPS_EFFECT_WORKER_ENABLED', type: 'bool', default: '0', desc: '启用受控副作用 Worker' },

  // === 安全 ===
  { name: 'ADMIN_PASSWORD', type: 'secret', default: null, desc: '初始管理员密码(仅首次设置)' },
  { name: 'SETUP_TOKEN', type: 'secret', default: null, desc: '首次安装令牌' },
  { name: 'TRUST_PROXY', type: 'bool', default: '0', desc: '信任反向代理的 X-Forwarded-* 头' },
  { name: 'DB_ENCRYPTION_KEY', type: 'secret', default: null, desc: '数据库静态加密密钥' },
  { name: 'DB_ENCRYPTION_KEY_FILE', type: 'path', default: null, desc: '数据库加密密钥文件路径' },

  // === Docker / Compose ===
  { name: 'COMPOSE_BIN', type: 'string', default: 'docker-compose', desc: 'docker-compose 可执行文件路径' },
  { name: 'COMPOSEOPS_RUNNER_IMAGE', type: 'string', default: null, desc: 'workspace 容器镜像' },
  { name: 'COMPOSEOPS_WORKSPACE_IDLE_MS', type: 'int', default: 3600000, desc: 'workspace 空闲回收毫秒数' },
  { name: 'COMPOSEOPS_WORKSPACE_CACHE_MAX', type: 'int', default: 10, desc: 'workspace 缓存上限' },
  { name: 'COMPOSEOPS_PROJECT_ROOTS', type: 'string', default: null, desc: '项目根目录列表(逗号分隔)' },
  { name: 'COMPOSEOPS_VOLUME_BACKUP_VOLUME', type: 'string', default: null, desc: '卷备份专用 Docker 卷名' },
  { name: 'COMPOSEOPS_SERVICE_HOST_SOCKET', type: 'path', default: null, desc: '服务宿主 Unix Socket 路径' },

  // === AI / Agent ===
  { name: 'COMPOSEOPS_PLAYWRIGHT_MCP_URL', type: 'url', default: null, desc: 'Playwright MCP 服务地址' },
  { name: 'AGENT_SKILLS_DIR', type: 'path', default: null, desc: 'Agent 技能目录' },
  { name: 'AGENT_ARCHIVE_DIR', type: 'path', default: null, desc: 'Agent 事件归档目录(仓库外)' },

  // === 监控 / 遥测 ===
  { name: 'METRICS_INTERVAL_SECONDS', type: 'int', default: 30, desc: '指标采集间隔秒数' },
  { name: 'HOST_METRICS', type: 'bool', default: null, desc: '是否采集宿主指标' },
  { name: 'HOST_METRICS_FILE', type: 'path', default: null, desc: '宿主指标缓存文件' },
  { name: 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', type: 'url', default: null, desc: 'OTLP Trace 端点' },
  { name: 'OTEL_EXPORTER_OTLP_ENDPOINT', type: 'url', default: null, desc: 'OTLP 通用端点' },
  { name: 'OTEL_EXPORTER_OTLP_HEADERS', type: 'string', default: null, desc: 'OTLP 请求头' },
  { name: 'OTEL_SERVICE_NAME', type: 'string', default: null, desc: 'OTLP 服务名' },

  // === 运维 ===
  { name: 'CRON_DATA_FILE', type: 'path', default: null, desc: 'Cron 数据文件路径' },
  { name: 'MAINTENANCE_DATA_DIR', type: 'path', default: null, desc: '维护数据存储目录' },
  { name: 'MAINTENANCE_KEY_FILE', type: 'path', default: null, desc: '维护密钥文件' },
  { name: 'SSH_AUTH_SOCK', type: 'path', default: null, desc: 'SSH Agent Socket 路径' },
  { name: 'WORKSPACE_IMAGE', type: 'string', default: null, desc: '业务恢复工作镜像' },
  { name: 'LOG_LEVEL', type: 'enum', values: ['fatal','error','warn','info','debug','trace'], default: 'info', desc: '日志级别' },
];

/**
 * 验证单个环境变量值。
 * @param {{ name: string, type: string, default: *, values?: string[] }} schema
 * @param {string|undefined} rawValue
 * @returns {{ ok: boolean, value: *, warning?: string }}
 */
function validateOne(schema, rawValue) {
  const val = rawValue ?? schema.default;

  if (val === null || val === undefined) return { ok: true, value: null };

  switch (schema.type) {
    case 'bool': {
      if (!['0', '1'].includes(String(val))) {
        return { ok: false, value: val, warning: `${schema.name}="${val}" 不是有效的布尔值(应为 0 或 1)` };
      }
      return { ok: true, value: val === '1' };
    }
    case 'port': {
      const n = parseInt(val, 10);
      if (isNaN(n) || n < 1 || n > 65535) {
        return { ok: false, value: val, warning: `${schema.name}="${val}" 不是有效端口号(1-65535)` };
      }
      return { ok: true, value: n };
    }
    case 'int': {
      const n = parseInt(val, 10);
      if (isNaN(n) || n < 0) {
        return { ok: false, value: val, warning: `${schema.name}="${val}" 不是有效的非负整数` };
      }
      return { ok: true, value: n };
    }
    case 'enum': {
      if (!schema.values.includes(String(val))) {
        return { ok: false, value: val, warning: `${schema.name}="${val}" 不在允许值 [${schema.values.join(', ')}] 中` };
      }
      return { ok: true, value: val };
    }
    case 'path': {
      if (typeof val !== 'string' || val.trim() === '') {
        return { ok: false, value: val, warning: `${schema.name} 路径为空` };
      }
      return { ok: true, value: val };
    }
    case 'url': {
      if (val && !/^https?:\/\//.test(val)) {
        return { ok: false, value: val, warning: `${schema.name}="${val}" 不是有效的 URL(应以 http:// 或 https:// 开头)` };
      }
      return { ok: true, value: val || null };
    }
    default:
      return { ok: true, value: val };
  }
}

/**
 * 启动时验证所有环境变量。返回诊断结果数组。
 * @param {NodeJS.ProcessEnv} [env] - 要验证的环境(默认 process.env)
 * @returns {{ warnings: string[], resolved: Record<string, *> }}
 */
export function validateEnv(env = process.env) {
  const warnings = [];
  const resolved = {};

  for (const schema of ENV_SCHEMA) {
    const result = validateOne(schema, env[schema.name]);
    if (!result.ok && result.warning) {
      warnings.push(result.warning);
    }
    resolved[schema.name] = result.value;
  }

  // 特殊检查：PORT 和 APP_PORT 至少有一个
  if (!env.PORT && !env.APP_PORT) {
    warnings.push('未设置 PORT 或 APP_PORT，将使用默认端口 3000');
  }

  return { warnings, resolved };
}

/**
 * 打印配置诊断信息。
 * @param {import('pino').Logger} [logger]
 */
export function logConfigDiagnostics(logger) {
  const { warnings, resolved } = validateEnv();

  if (warnings.length > 0) {
    for (const w of warnings) {
      if (logger) logger.warn(w);
      else console.warn(`[config] ⚠ ${w}`);
    }
  }

  // 打印关键配置摘要
  const summary = {
    db: resolved.DB_PATH,
    port: resolved.PORT || resolved.APP_PORT || 3000,
    host: resolved.HOST,
    shell: resolved.ENABLE_SHELL ? 'enabled' : 'disabled',
    frontend: resolved.SERVE_FRONTEND ? 'served' : 'external',
    backgroundJobs: resolved.DISABLE_BACKGROUND_JOBS ? 'disabled' : 'enabled',
    encryption: resolved.DB_ENCRYPTION_KEY || resolved.DB_ENCRYPTION_KEY_FILE ? 'encrypted' : 'plaintext',
  };

  if (logger) logger.info(summary, 'config summary');
  else console.log('[config]', JSON.stringify(summary));
}

export { ENV_SCHEMA };
