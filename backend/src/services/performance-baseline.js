import { addPerformanceBaseline } from '../lib/db.js';
import { getActiveHostId, getDockerForHost, hostConnectionRevision, onHostsChange } from './docker-hosts.js';
import { scanProjects } from './scanner.js';
import { readContainerStat } from './stats.js';
import { mapLimited } from './container-sampler.js';

/** Cancel this waiter even if an underlying transport fails to honour abort. */
async function cancellable(action, signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([action(), cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

/** A bounded point-in-time sample of managed containers, never a health verdict. */
export async function capturePerformanceBaseline(params = {}, context = {}) {
  const hostId = context.hostId || getActiveHostId();
  const hostRevision = hostConnectionRevision(hostId), docker = getDockerForHost(hostId);
  const scope = new AbortController(), deadline = new AbortController();
  const cancel = () => scope.abort(context.signal.reason);
  if (context.signal?.aborted) cancel();
  else context.signal?.addEventListener('abort', cancel, { once: true });
  const unsubscribe = onHostsChange(id => {
    if (id === hostId) scope.abort(new Error('节点连接配置已变化，取消基线采样，请重新核对节点'));
  });
  const timeout = setTimeout(() => deadline.abort(new Error('本次基线采样已达到 15 秒上限')), 15_000);
  timeout.unref?.();
  const collectionSignal = AbortSignal.any([scope.signal, deadline.signal]);
  const capturedAt = new Date().toISOString();
  try {
    const projects = await scanProjects(hostId, { signal: collectionSignal });
    scope.signal.throwIfAborted();
    const containers = projects.filter(project => project.managed).flatMap(project =>
      project.containers.filter(container => container.state === 'running').map(container => ({ project, container })));
    const snapshot = await mapLimited(containers.slice(0, 200), 4, async ({ project, container }) => {
      scope.signal.throwIfAborted();
      const identity = { projectId: project.id, project: project.projectName, containerId: container.id, container: container.name };
      const sample = new AbortController();
      const sampleTimeout = setTimeout(() => sample.abort(new Error('容器指标读取超时')), 5000);
      sampleTimeout.unref?.();
      const signal = AbortSignal.any([collectionSignal, sample.signal]);
      try {
        const stat = await cancellable(() => readContainerStat(container.id, docker, signal), signal);
        const complete = [stat.cpuPercent, stat.memUsage, stat.memLimit, stat.memPercent,
          stat.netIO.rxBytes, stat.netIO.txBytes, stat.blockIO.readBytes, stat.blockIO.writeBytes].every(Number.isFinite);
        return { ...identity, ...stat, status: complete ? 'complete' : 'partial' };
      } catch {
        scope.signal.throwIfAborted();
        return { ...identity, status: 'unavailable', error: signal.aborted ? signal.reason.message : '无法读取容器统计' };
      } finally { clearTimeout(sampleTimeout); }
    });
    scope.signal.throwIfAborted();
    if (hostConnectionRevision(hostId) !== hostRevision) throw new Error('节点连接配置已变化，未保存基线');
    const counts = { running: containers.length, sampled: snapshot.filter(item => item.status !== 'unavailable').length,
      complete: snapshot.filter(item => item.status === 'complete').length,
      unavailable: snapshot.filter(item => item.status === 'unavailable').length, omitted: Math.max(0, containers.length - snapshot.length) };
    const status = !containers.length ? 'empty' : !counts.sampled ? 'unavailable'
      : counts.complete === containers.length ? 'complete' : 'partial';
    const note = `已保存节点 ${hostId} 的基线：${containers.length} 个运行容器，${counts.complete} 个指标完整，${counts.sampled - counts.complete} 个部分指标缺失，${counts.unavailable} 个不可用，${counts.omitted} 个超出单次 200 容器上限未采样。I/O 为累计字节；这次快照不代表服务健康或持续性能。`;
    const baseline = { label: String(params.label || '').slice(0, 160), hostId, hostRevision, capturedAt, finishedAt: new Date().toISOString(), status, counts, snapshot, note };
    const id = addPerformanceBaseline(baseline.label, baseline);
    return { id, ...baseline, verification: { status: 'recorded', reason: note } };
  } finally {
    clearTimeout(timeout); unsubscribe();
    context.signal?.removeEventListener('abort', cancel);
  }
}
