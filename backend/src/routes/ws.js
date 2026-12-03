import { getPrincipal } from '../lib/auth.js';
import { onAuthRevoked } from '../lib/auth-revocations.js';
import { createTerminalInput } from '../lib/terminal-input.js';
import { WebSocket } from 'ws';
import { findProjectContainer } from '../services/scanner.js';
import { getObservedBackgroundJob as getBackgroundJob } from '../services/job-observations.js';
import { subscribeJobEvents } from '../services/job-events.js';
import { getProjectDocker } from '../services/docker-hosts.js';
import { aggregateProjectLogs } from '../services/log-aggregator.js';
import { subscribeEvents } from '../services/events.js';
import { followContainerLogs } from '../services/docker-log-stream.js';
import { parseLogResume } from '../lib/log-resume.js';
import { subscribeContainerEvents, getContainersSnapshot } from '../services/container-events.js';

/** Web Shell 会话上限与超时(防连接泄漏 / 占坑不操作)。 */
const MAX_EXEC_SESSIONS = 20;
const EXEC_INIT_TIMEOUT_MS = 30000;
const EXEC_SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 分钟无活动自动回收
const activeExecSessions = new Map(); // socket -> { idleTimer, destroyed }

export { MAX_EXEC_SESSIONS, EXEC_SESSION_TIMEOUT_MS, activeExecSessions };

/**
 * 释放 Web Shell 会话占用。路由中的 Docker exec 建立可能在 socket 已登记后
 * 失败，因此清理必须独立且幂等，不能只依赖 close/end 事件。
 */
export function teardownExecSession(socket) {
  const session = activeExecSessions.get(socket);
  if (!session) return false;
  session.destroyed = true;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (session.initTimer) clearTimeout(session.initTimer);
  if (session.finishTimer) clearTimeout(session.finishTimer);
  activeExecSessions.delete(socket);
  return true;
}

/**
 * WebSocket 路由：实时日志流与容器 Web Shell。
 *
 * - GET/WS /ws/logs?projectId=<id>&containerId=<id>&tail=200
 *     绑定 Docker API /containers/{id}/logs?follow=true&stdout=true&stderr=true
 * - GET/WS /ws/aggregated-logs?projectId=<id>[&containers=id1,id2][&tail=200]
 *     多容器聚合日志流,按时间归并输出
 * - GET/WS /ws/exec?projectId=<id>&containerId=<id>[&cmd=sh]
 *     基于 xterm.js 的交互式容器 shell
 *
 * 这些路由挂在 /ws 前缀（不经过 /api/v1），方便 nginx 反代区分。
 * 另有 /ws/containers、/ws/events、/ws/jobs 分别推送容器状态、告警事件与任务进度。
 */
function protectSocket(socket, request) {
  const allowed = () => getPrincipal(request)?.role === 'admin';
  const check = () => { if (!allowed()) { socket.close(1008, '登录或管理员权限已失效'); return false; } return true; };
  if (!check()) return false;
  const send = socket.send.bind(socket), emit = socket.emit.bind(socket);
  socket.send = (...args) => { if (check()) return send(...args); };
  socket.emit = (event, ...args) => { if (event === 'message' && !check()) return false; return emit(event, ...args); };
  const timer = setInterval(check, 5000); timer.unref?.();
  const unsubscribe = onAuthRevoked(check);
  socket.once('close', () => { clearInterval(timer); unsubscribe(); });
  return true;
}

export default async function wsRoutes(fastify) {
  // ---- 容器状态实时推送 ----
  fastify.get('/containers', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    if (socket.readyState !== WebSocket.OPEN) return;
    const unsubscribe = subscribeContainerEvents(event => safeSend(socket, event));
    socket.once('close', unsubscribe);
    // 先登记清理,避免快照请求期间断开后留下订阅。
    try {
      const snapshot = await getContainersSnapshot();
      safeSend(socket, snapshot);
    } catch (e) {
      safeSend(socket, { type: 'error', data: e.message });
    }

  });

  // ---- 告警事件实时流 ----
  fastify.get('/events', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    const unsubscribe = subscribeEvents((event) => {
      safeSend(socket, { type: 'event', data: event });
    });
    socket.on('close', unsubscribe);
  });

  // ---- 批量任务进度推送 ----
  fastify.get('/jobs', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    const { jobId } = request.query;
    if (jobId) {
      const job = getBackgroundJob(String(jobId));
      if (!job) {
        safeSend(socket, { type: 'error', data: 'job not found' });
        return socket.close();
      }
      // 先发当前快照；存储失败时携带明确标记的进程内观察值。
      safeSend(socket, { type: 'snapshot', job });
    }
    const unsubscribe = subscribeJobEvents(({ jobId: id, event, ...rest }) => {
      if (id !== jobId) return; // 只推订阅的任务
      const job = getBackgroundJob(id);
      if (!job) return;
      safeSend(socket, { type: 'update', event, ...rest, job });
    });
    socket.on('close', unsubscribe);
  });

  // ---- 实时日志流 ----
  fastify.get('/logs', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    const controller = socketAbortController(socket);
    const { projectId, containerId, tail = 200 } = request.query;
    try {
      if (!projectId || !containerId) throw new Error('缺少项目或容器');
      const resume = parseLogResume(request.query.resume);
      const match = await findProjectContainer(projectId, containerId);
      if (controller.signal.aborted) return;
      if (match.project && !match.project.managed) throw new Error('项目尚未加入管理');
      if (!match.container) throw new Error('项目中未找到该容器');
      await followContainerLogs({
        container: getProjectDocker(match.project).getContainer(match.container.id), tail,
        since: resume[match.container.id], signal: controller.signal,
        onLine: line => safeSend(socket, { ...line, containerId: match.container.id, containerName: match.container.name }),
        onError: error => safeSend(socket, { type: 'error', data: error.message }),
        onEnd: () => {
          safeSend(socket, { type: 'end', data: '日志流已结束' });
          socket.close();
        },
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        safeSend(socket, { type: 'error', data: error.message });
        safeSend(socket, { type: 'end', data: '日志连接未建立' });
        socket.close();
      }
    }
  });

  // ---- 多容器聚合日志流 ----
  fastify.get('/aggregated-logs', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    const controller = socketAbortController(socket);
    const { projectId, containers, tail = 200 } = request.query;
    try {
      if (!projectId) throw new Error('缺少项目');
      const resume = parseLogResume(request.query.resume);
      const { findProject } = await import('../services/scanner.js');
      const project = await findProject(String(projectId));
      if (controller.signal.aborted) return;
      if (!project) throw new Error('项目不存在');
      if (!project.managed) throw new Error('项目尚未加入管理');
      const ids = String(containers || '').split(',').map(item => item.trim()).filter(Boolean);
      const aggregator = await aggregateProjectLogs({
        project, containerIds: ids, tail, resume, signal: controller.signal,
        onLine: line => safeSend(socket, { type: 'line', data: line }),
        onError: error => safeSend(socket, { type: 'error', data: `${error.containerName}: ${error.message}` }),
        onEnd: () => {
          safeSend(socket, { type: 'end', data: '所有容器日志流已结束' });
          socket.close();
        },
      });
      safeSend(socket, { type: 'meta', data: { count: aggregator.count } });
    } catch (error) {
      if (!controller.signal.aborted) {
        safeSend(socket, { type: 'error', data: error.message });
        safeSend(socket, { type: 'end', data: '聚合日志连接未建立' });
        socket.close();
      }
    }
  });

  // ---- 容器 Web Shell ----
  fastify.get('/exec', { websocket: true }, async (socket, request) => {
    if (!protectSocket(socket, request)) return;
    if (process.env.ENABLE_SHELL !== '1') {
      socket.send(JSON.stringify({ type: 'error', data: 'Web Shell 未启用' }));
      return socket.close();
    }
    if (activeExecSessions.size >= MAX_EXEC_SESSIONS) {
      socket.send(JSON.stringify({ type: 'error', data: `Web Shell 会话数已达上限(${MAX_EXEC_SESSIONS}),请先关闭其它会话` }));
      return socket.close();
    }
    const { projectId, containerId, cmd = 'sh' } = request.query;
    if (!projectId || !containerId) {
      socket.send(JSON.stringify({ type: 'error', data: 'missing projectId or containerId' }));
      return socket.close();
    }
    if (!['sh', 'bash'].includes(cmd)) {
      socket.send(JSON.stringify({ type: 'error', data: '只允许 sh 或 bash' }));
      return socket.close();
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    // 在第一次 await 前占位并绑定释放,并发初始化也计入上限。
    const session = { idleTimer: null, initTimer: null, destroyed: false };
    activeExecSessions.set(socket, session);
    let exec;
    let stream;
    let initialized = false;
    let ending = false;
    let streamEnded = false;
    let pendingInput = [];
    let pendingBytes = 0;
    let pendingResize = null;
    const input = createTerminalInput(bytes => { if (stream?.writable) stream.write(bytes); }, () => {
      safeSend(socket, { type: 'error', data: '终端输入过多，请重新连接后分段粘贴' });
      teardown(); socket.close();
    });
    function teardown() {
      teardownExecSession(socket);
      socket.removeListener('message', onMessage);
      input.close();
      pendingInput = [];
      pendingBytes = 0;
      pendingResize = null;
      stream?.destroy();
    }
    async function finishExec() {
      if (session.destroyed || ending) return;
      ending = true;
      session.finishTimer = setTimeout(() => {
        safeSend(socket, { type: 'error', data: '会话已结束，退出状态核对超时，请查看终端输出' });
        teardown(); socket.close();
      }, 3000);
      session.finishTimer.unref?.();
      try {
        const state = await exec.inspect();
        if (!session.destroyed && Number.isInteger(state.ExitCode) && state.ExitCode !== 0) {
          safeSend(socket, { type: 'error', data: `Shell 异常结束（退出码 ${state.ExitCode}），请查看下方输出；若 ${cmd} 不存在，可选择其他 Shell` });
        }
      } catch {
        if (!session.destroyed) safeSend(socket, { type: 'error', data: '会话已结束，退出状态暂时无法核对，请查看终端输出' });
      } finally { teardown(); socket.close(); }
    }
    function refreshIdle() {
      if (session.destroyed) return;
      clearTimeout(session.idleTimer);
      session.idleTimer = setTimeout(() => {
        safeSend(socket, { type: 'error', data: '会话因超过 30 分钟无操作已自动关闭' });
        teardown();
        socket.close();
      }, EXEC_SESSION_TIMEOUT_MS);
      session.idleTimer.unref?.();
    }
    function onMessage(data, isBinary) {
      if (session.destroyed || ending) return;
      refreshIdle();
      if (!isBinary) {
        try {
          const message = JSON.parse(data.toString());
          if (message.type === 'resize') {
            if (Number.isInteger(message.cols) && Number.isInteger(message.rows) && message.cols > 0 && message.rows > 0 && message.cols <= 1000 && message.rows <= 1000) {
              const size = { w: message.cols, h: message.rows };
              if (initialized) void exec.resize(size).catch(() => {});
              else pendingResize = size;
            }
            return;
          }
        } catch { /* 普通终端输入继续按字节透传。 */ }
      }
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (!initialized) {
        if (pendingBytes + bytes.length > 64 * 1024) {
          safeSend(socket, { type: 'error', data: '终端初始化期间输入过多,请重新连接后再粘贴' });
          teardown();
          socket.close();
          return;
        }
        pendingInput.push(bytes);
        pendingBytes += bytes.length;
      } else input.send(bytes);
    }
    socket.once('close', teardown);
    socket.on('message', onMessage);
    refreshIdle();
    session.initTimer = setTimeout(() => {
      safeSend(socket, { type: 'error', data: 'Shell 初始化超时，请检查容器后重新连接' });
      teardown(); socket.close();
    }, EXEC_INIT_TIMEOUT_MS);
    session.initTimer.unref?.();
    try {
      const match = await findProjectContainer(projectId, containerId);
      if (session.destroyed) return;
      if (match.project && !match.project.managed) throw new Error('项目尚未加入管理');
      if (!match.container) throw new Error('项目中未找到该容器');
      const container = getProjectDocker(match.project).getContainer(match.container.id);
      exec = await container.exec({ AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true, Cmd: [cmd] });
      if (session.destroyed) return;
      stream = await exec.start({ hijack: true, stdin: true, Tty: true });
      if (session.destroyed) { stream.destroy(); return; }
      stream.on('data', bytes => {
        if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
      });
      stream.on('error', error => {
        safeSend(socket, { type: 'error', data: error.message });
        teardown();
        socket.close();
      });
      const endStream = () => {
        streamEnded = true;
        if (initialized) void finishExec();
      };
      stream.on('end', endStream);
      stream.on('close', endStream);
      // Docker可能先建立hijack流，再把OCI启动错误写入流；流打开不代表Shell已运行。
      let state = await exec.inspect();
      // Hijack响应可能先于Docker处理启动请求；没有退出码时仍在等待启动。
      while (!state.Running && !Number.isInteger(state.ExitCode) && !streamEnded && !session.destroyed) {
        await new Promise(resolve => setTimeout(resolve, 50));
        if (session.destroyed || streamEnded) break;
        state = await exec.inspect();
      }
      if (session.destroyed) return;
      if (!state.Running || streamEnded) {
        throw new Error(`Shell 未能启动或已退出${Number.isInteger(state.ExitCode) ? `（退出码 ${state.ExitCode}）` : ''}，请确认容器内已安装 ${cmd}，并查看下方输出`);
      }
      initialized = true;
      clearTimeout(session.initTimer); session.initTimer = null;
      safeSend(socket, { type: 'ready' });
      if (pendingResize) void exec.resize(pendingResize).catch(() => {});
      pendingResize = null;
      for (const bytes of pendingInput) input.send(bytes);
      pendingInput = [];
      pendingBytes = 0;
    } catch (error) {
      if (!session.destroyed) safeSend(socket, { type: 'error', data: error.message });
      teardown();
      socket.close();
    }
  });
}

function safeSend(socket, payload) {
  try {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  } catch { /* WebSocket 路由清理必须保持幂等。 */ }
}

/** 在任何异步初始化之前绑定断连,迟到的 Docker 流由同一 signal 回收。 */
function socketAbortController(socket) {
  const controller = new AbortController();
  // Application heartbeat detects half-open log streams even when no log is produced.
  // It is intentionally scoped to logs; terminal input never enters this protocol.
  const heartbeat = (data, isBinary) => {
    if (isBinary || data.length > 64) return;
    try { if (JSON.parse(data.toString()).type === 'ping') safeSend(socket, { type: 'pong' }); }
    catch { /* Ignore unsupported control frames. */ }
  };
  socket.on('message', heartbeat);
  socket.once('close', () => { socket.removeListener('message', heartbeat); controller.abort(); });
  if (socket.readyState !== WebSocket.OPEN) controller.abort();
  return controller;
}
