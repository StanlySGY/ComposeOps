import { onMounted, onActivated, onDeactivated, onBeforeUnmount, ref, watch } from 'vue';
import { registerAgentPageContext } from './useAgentConsole.js';
import { onAuthEpochChange } from '../lib/auth-context.js';

// The visible page owns explicit resource identity; DOM text remains a fallback
// only for older pages. A cached, inactive page cannot keep publishing targets.
export function useAgentPageContext(read) {
  let registration;
  const active = ref(false);
  function start() { if (!registration) registration = registerAgentPageContext(read()); }
  function stop() { registration?.dispose(); registration = null; }
  const stopAuth = onAuthEpochChange(stop);
  window.addEventListener('composeops:host-changed', stop);
  // Do not evaluate page getters during setup: their dependencies may be
  // declared later. Inactive cached pages also stop reading their resources.
  watch(() => active.value ? read() : null, value => { if (active.value) { if (registration) registration.update(value); else start(); } }, { deep: true, flush: 'sync' });
  function activate() { active.value = true; start(); }
  function deactivate() { active.value = false; stop(); }
  onMounted(activate); onActivated(activate); onDeactivated(deactivate);
  onBeforeUnmount(() => { deactivate(); stopAuth(); window.removeEventListener('composeops:host-changed', stop); });
}
