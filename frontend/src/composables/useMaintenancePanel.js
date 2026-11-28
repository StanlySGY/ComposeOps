import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import { onAuthEpochChange } from '../lib/auth-context.js';

// Maintenance requests belong to one visible panel and authenticated identity.
// Cancelling a read is safe; a submitted write keeps its lock until it settles.
export function useMaintenancePanel({ onActivate = () => {}, onReset = () => {}, hostScoped = false } = {}) {
  const busy = ref(false);
  let active = false, generation = 0, pending = null;
  async function run(work, accept, { write = false, onError = () => {} } = {}) {
    if (!active || pending) return;
    const operation = { generation, write, controller: new AbortController() };
    pending = operation; busy.value = true;
    const current = () => active && operation.generation === generation && pending === operation;
    try {
      const result = await work(operation.controller.signal);
      if (current()) accept(result);
    } catch (cause) { if (current()) onError(cause); }
    finally {
      if (pending === operation) {
        pending = null; busy.value = false;
        if (active && operation.generation !== generation) onActivate();
      }
    }
  }
  function invalidate() {
    generation++;
    if (pending && !pending.write) { pending.controller.abort(); pending = null; busy.value = false; }
    onReset();
  }
  function resume() { if (active) return; active = true; onActivate(); }
  function pause() { active = false; invalidate(); }
  function contextChanged() {
    invalidate(); const expected = generation;
    void nextTick(() => { if (active && expected === generation) onActivate(); });
  }
  const stopAuth = onAuthEpochChange(contextChanged);
  if (hostScoped) window.addEventListener('composeops:host-changed', contextChanged);
  onMounted(resume); onActivated(resume); onDeactivated(pause);
  onBeforeUnmount(() => { pause(); stopAuth(); if (hostScoped) window.removeEventListener('composeops:host-changed', contextChanged); });
  return { busy, run };
}

export function maintenanceError(cause, write = false) {
  const message = cause?.message || '请求失败';
  return write && ![400, 403, 404, 409, 422, 429].includes(cause?.status)
    ? `操作结果未确认：${message}。请先重新读取并核对状态，不要重复提交。`
    : message;
}
