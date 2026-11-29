import { readDockerLogSnapshot } from './docker-log-snapshot.js';
import { addAbortSignal } from 'node:stream';
import { collectDockerOutput } from './docker-streams.js';
import { redactLogSnapshots } from './secret-redactor.js';

/**
 * 只读容器命令执行与日志读取。
 *
 * 供 AI 排障(services/ai 调用链)与 Agent 工具(services/agent-tools)共用,
 * 避免两处各自维护一份 exec 白名单 / 日志读取实现(曾因两份实现出现严格性漂移)。
 */

/** 只读探测命令白名单:curl/wget 与可启动子进程的 env 参数模式不允许。 */
export const READONLY_EXEC = /^(?:env|printenv|ps|top|netstat|ss|cat|head|tail|ls|df|du|free|uptime|uname|hostname|date|whoami|id|ip|ping)(?:\s|$)/;
const READONLY_COMMANDS = new Set([
  'env', 'printenv', 'ps', 'top', 'netstat', 'ss', 'cat', 'head', 'tail', 'ls', 'df', 'du',
  'free', 'uptime', 'uname', 'hostname', 'date', 'whoami', 'id', 'ip', 'ping',
]);
const SHELL_CONTROL = /[;&|`$()<>\\\\\0\r\n]/;

/** 校验命令及参数，而非只检查首 token；Docker Cmd 使用 argv，但 env 可启动任意子进程。 */
export function assertReadonlyExecutable(cmdString) {
  const text = String(cmdString ?? '').trim();
  if (!text) throw new Error('命令为空');
  if (SHELL_CONTROL.test(text)) throw new Error('只读探测命令不允许 shell 控制符');
  const parts = text.split(/\s+/);
  const [command, ...args] = parts;
  if (!READONLY_COMMANDS.has(command)) {
    throw new Error('仅允许执行只读探测命令(env/ps/netstat/cat/tail/ls/df/free 等)');
  }
  // env <program> 可直接启动 shell/任意子进程，不能作为只读探测入口。
  if (command === 'env' && args.length) throw new Error('env 只允许无参数输出环境变量');
  if (command === 'top' && !(args.length === 3 && args[0] === '-b' && args[1] === '-n' && args[2] === '1')) {
    throw new Error('top 仅允许单次采样:top -b -n 1');
  }
  if (command === 'ip' && !(args.length === 1 && args[0] === 'addr')) {
    throw new Error('ip 仅允许查看地址:ip addr');
  }
  // Command names alone are insufficient: these utilities also expose writes
  // or continuous event streams. Keep diagnostic probes to query-only modes.
  if (command === 'hostname' && args.some(arg => !['-s', '-f', '-i', '-I', '-d', '-a', '--short', '--fqdn', '--ip-address', '--all-ip-addresses', '--domain', '--alias', '--help', '--version'].includes(arg))) {
    throw new Error('hostname 仅允许查询主机名，禁止设置名称或读取设置文件');
  }
  if (command === 'date' && args.some(arg => !arg.startsWith('+') && !/^(?:-[uR]|-I(?:date|hours|minutes|seconds|ns)?|--(?:utc|universal|rfc-email|help|version)|--iso-8601(?:=(?:date|hours|minutes|seconds|ns))?|--rfc-3339=(?:date|seconds|ns))$/.test(arg))) {
    throw new Error('date 仅允许查看时间与格式化输出，禁止设置时间');
  }
  if (command === 'ss' && args.some(arg => arg.startsWith('-') && !/^-[46abdehilmnoprstuvwxzHOVNZ]+$/.test(arg)
      && !['--all', '--listening', '--tcp', '--udp', '--unix', '--raw', '--numeric', '--processes', '--extended', '--options', '--info', '--memory', '--summary', '--ipv4', '--ipv6', '--no-header', '--oneline', '--help', '--version'].includes(arg))) {
    throw new Error('ss 仅允许查询，禁止断开连接、写入文件或持续监听');
  }
  if (command === 'free' && args.some(arg => !/^-[bkmgtwhlV]+$/.test(arg)
      && !['--bytes', '--kibi', '--mebi', '--gibi', '--tebi', '--pebi', '--human', '--wide', '--lohi', '--total', '--si', '--version', '--help'].includes(arg))) {
    throw new Error('free 仅允许单次内存快照');
  }
  if (command === 'tail' && args.some(arg => /^-[^-]*[fF]/.test(arg) || /^--f/.test(arg))) throw new Error('tail 仅允许有限日志快照，禁止 follow 模式');
  if (command === 'netstat' && args.some(arg => /^-[^-]*c/.test(arg) || /^--c/.test(arg))) throw new Error('netstat 仅允许单次快照，禁止 continuous 模式');
  if (command === 'ping') {
    const count = args[0] === '-c' ? Number(args[1]) : NaN;
    if (args.length !== 3 || args[0] !== '-c' || !Number.isInteger(count) || count < 1 || count > 10 || args[2]?.startsWith('-')) {
      throw new Error('ping 仅允许 ping -c 1..10 <host>');
    }
  }
}

/**
 * 在容器内静默执行一条只读命令,返回 stdout/stderr/exitCode/durationMs。
 * @param {object} container - dockerode Container 实例
 * @param {string} cmdString - 完整命令字符串，须通过命令及参数级只读白名单校验
 */
export async function execReadonly(container, cmdString, { signal, timeoutMs = 15000, maxBytes = 1024 * 1024 } = {}) {
  assertReadonlyExecutable(cmdString);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('探测期限无效');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) throw new TypeError('探测输出上限无效');
  const started = Date.now();
  const fail = (message, code, statusCode = 502) => Object.assign(new Error(message), { code, statusCode });
  const boundary = '停止读取不代表容器内命令已结束，请核对进程后再重试。';
  const controller = new AbortController();
  const abort = () => controller.abort(fail('只读探测已取消；' + boundary, 'PROBE_ABORTED', 499));
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(fail('只读探测超时；' + boundary, 'PROBE_TIMEOUT', 504)), timeoutMs);
  let stream, rejectAborted;
  const aborted = new Promise((_, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });
  const run = async () => {
    controller.signal.throwIfAborted();
    const exec = await container.exec({ AttachStdout: true, AttachStderr: true, Tty: false,
      Cmd: String(cmdString).trim().split(/\s+/), abortSignal: controller.signal });
    controller.signal.throwIfAborted();
    stream = await exec.start({ Tty: false, abortSignal: controller.signal });
    // Some transports return after cancellation. Never leave their stream open.
    if (controller.signal.aborted) { stream?.destroy?.(); controller.signal.throwIfAborted(); }
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw fail('只读探测未返回可读流；' + boundary, 'PROBE_INVALID_STREAM');
    addAbortSignal(controller.signal, stream);
    const chunks = []; let size = 0;
    for await (const chunk of stream) {
      controller.signal.throwIfAborted();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw fail('只读探测输出超过上限，未返回不完整证据；' + boundary, 'PROBE_OUTPUT_TOO_LARGE', 413);
      chunks.push(bytes);
    }
    controller.signal.throwIfAborted();
    const channels = await collectDockerOutput(Buffer.concat(chunks, size), { strict: true, separate: true });
    controller.signal.throwIfAborted();
    const inspection = await exec.inspect({ abortSignal: controller.signal }).catch(() => null);
    controller.signal.throwIfAborted();
    if (inspection?.Running !== false || !Number.isInteger(inspection.ExitCode) || inspection.ExitCode < 0 || inspection.ExitCode > 255) {
      throw fail('无法确认只读探测退出状态；' + boundary, 'PROBE_OUTCOME_UNKNOWN');
    }
    const [stdout, stderr] = redactLogSnapshots([channels.stdout, channels.stderr], 20000);
    return { stdout: stdout.logs, stderr: stderr.logs, truncated: stdout.truncated || stderr.truncated,
      exitCode: inspection.ExitCode, durationMs: Date.now() - started };
  };
  try { return await Promise.race([run(), aborted]); }
  finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectAborted);
    controller.abort(); stream?.destroy?.();
  }
}

/**
 * 读取容器最近 tail 行日志(自动处理 TTY 单流与多路复用流)。默认兼容旧调用的错误描述；
 * 证据采集使用 strict 抛出错误，避免把失败描述误记为成功日志。inspection 可复用已核验的容器信息。
 * @param {object} container - dockerode Container 实例
 * @param {number} tail - 读取的行数
 */
export async function readContainerLogs(container, tail = 200, { inspection: suppliedInspection, strict = false, signal, maxBytes, timeoutMs, timestamps = false } = {}) {
  try {
    const inspection = suppliedInspection ?? await container.inspect().catch(error => { if (strict) throw error; return null; });
    const logStream = await readDockerLogSnapshot(container, { tail, timestamps, signal, maxBytes, timeoutMs });
    if (inspection?.Config?.Tty) {
      return logStream.toString('utf8');
    }
    return await collectDockerOutput(logStream, { strict });
  } catch (error) {
    if (strict) throw error;
    return `读取日志失败: ${error.message}`;
  }
}
