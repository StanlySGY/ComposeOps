import { createBoundedSseWriter } from '../lib/bounded-sse-writer.js';
import { getActiveHostId, getDockerForHost, onActiveHostChange } from './docker-hosts.js';
import { scanProjects } from './scanner.js';
import { readContainerStat } from './stats.js';

/** Both metrics APIs share a bounded, node-pinned subscription lifecycle. */
export function streamProjectStats(raw, { projectIds, interval, hostId = getActiveHostId(), legacy = false }) {
  const docker = getDockerForHost(hostId);
  const wanted = new Set(projectIds);
  const delay = Math.max(1000, Math.min(Number(interval) || 2500, 10000));
  const connection = new AbortController();
  const samples = new Set();
  let closed = false, timer, heartbeat, unsubscribe;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer); clearInterval(heartbeat);
    unsubscribe?.();
    raw.off('close', close); raw.off('error', close);
    connection.abort();
    for (const sample of samples) sample.abort();
    if (!raw.destroyed && !raw.writableEnded) raw.end();
  }
  const writer = createBoundedSseWriter(raw, { onOverflow: close });
  const send = frame => { if (!closed) writer.send(frame); };
  const sendProject = (projectId, frame) => send(legacy ? frame : { projectId, ...frame });
  raw.on('close', close); raw.on('error', close);
  unsubscribe = onActiveHostChange(close);
  if (raw.destroyed || raw.writableEnded || getActiveHostId() !== hostId) { close(); return; }
  raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  raw.flushHeaders?.();
  heartbeat = setInterval(() => {
    if (getActiveHostId() !== hostId) { close(); return; }
    send({ type: 'heartbeat', ts: Date.now() });
  }, 15_000);
  heartbeat.unref?.();

  async function sampleContainer(id) {
    const sample = new AbortController(); samples.add(sample);
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(sample.signal.reason);
      sample.signal.addEventListener('abort', abort, { once: true });
    });
    const timeout = setTimeout(() => sample.abort(new Error('指标读取超时')), 5000);
    timeout.unref?.();
    try { return await Promise.race([readContainerStat(id, docker, sample.signal), cancelled]); }
    finally {
      clearTimeout(timeout);
      sample.signal.removeEventListener('abort', abort);
      samples.delete(sample);
    }
  }

  async function tick() {
    if (closed) return;
    if (getActiveHostId() !== hostId) { close(); return; }
    try {
      // The scan is shared by subscribers. Cancel only this waiter; the shared
      // scan retains its own deadline and remains available to other readers.
      const projects = await scanProjects(hostId, { signal: connection.signal });
      if (closed || getActiveHostId() !== hostId) { close(); return; }
      const queue = [...wanted];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length && !closed) {
          const projectId = queue.shift();
          const project = projects.find(item => item.id === projectId && item.managed);
          if (!project) { sendProject(projectId, { type: 'error', data: '项目不存在或尚未纳管' }); continue; }
          const rows = [];
          for (const container of project.containers.filter(item => item.state === 'running')) {
            if (closed || getActiveHostId() !== hostId) { close(); return; }
            try {
              const stat = await sampleContainer(container.id);
              rows.push({ containerId: container.id, name: container.name, ...stat });
            } catch { /* A failed container must not block the remaining projects. */ }
          }
          if (getActiveHostId() !== hostId) { close(); return; }
          sendProject(projectId, { type: 'stats', data: rows, ts: Date.now() });
        }
      }));
    } catch (error) { for (const projectId of wanted) sendProject(projectId, { type: 'error', data: error.message }); }
    if (!closed) { timer = setTimeout(() => void tick(), delay); timer.unref?.(); }
  }
  void tick();
}
