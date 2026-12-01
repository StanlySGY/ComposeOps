// One bounded idle queue per application. Never preload editors/terminals/charts.
export function createRoutePreloader({ routes, current, allowed = () => true, env = window }) {
  const warmed = new Set();
  let generation = 0, handle = null, scheduled = false, inFlight = null, queue = [];
  const eligible = () => allowed() && !document.hidden && !navigator.connection?.saveData && !/2g/.test(navigator.connection?.effectiveType || '');
  function cancel() {
    generation++; queue = []; scheduled = false;
    if (handle !== null) {
      if (env.requestIdleCallback) env.cancelIdleCallback?.(handle); else env.clearTimeout(handle);
      handle = null;
    }
  }
  function schedule() {
    if (scheduled || inFlight || !queue.length || !eligible()) return;
    scheduled = true;
    const epoch = generation;
    const run = async () => {
      if (epoch !== generation) return;
      scheduled = false; handle = null;
      if (!eligible()) { cancel(); return; }
      const name = queue.shift();
      if (name !== current() && !warmed.has(name)) {
        const route = routes.find(item => item.name === name);
        if (route) {
          const task = Promise.resolve().then(() => route.component()); inFlight = task;
          try { await task; warmed.add(name); } catch { /* Navigation handles errors; no retry loop. */ }
          finally { if (inFlight === task) inFlight = null; }
        }
      }
      if (epoch === generation || queue.length) schedule();
    };
    handle = env.requestIdleCallback ? env.requestIdleCallback(run) : env.setTimeout(run, 1500);
  }
  return {
    start() {
      if (!eligible()) return;
      // No competing preload during initial navigation/data paint; each import gets its own idle turn.
      if (!queue.length) {
        const next = { dashboard: 'service-platform', services: 'service-platform', 'service-platform': 'services' }[current()];
        queue = next && !warmed.has(next) ? [next] : [];
      }
      schedule();
    },
    cancel,
  };
}
