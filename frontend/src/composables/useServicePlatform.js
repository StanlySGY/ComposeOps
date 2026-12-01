import { ref, onActivated, onDeactivated, onMounted, onBeforeUnmount, watch } from 'vue';
import { useHostsStore } from '../stores/hosts.js';
import { servicePlatformApi } from '../api/service-platform.js';
import { onAuthEpochChange } from '../lib/auth-context.js';
export function useServicePlatform() {
  const hosts = useHostsStore(),
    data = ref(null),
    error = ref(''),
    loading = ref(false);
  let active = false,
    timer = null,
    controller = null,
    generation = 0;
  async function load() {
    if (!active || loading.value || document.hidden) return;
    const epoch = ++generation,
      host = hosts.activeHostId || 'local';
    controller?.abort();
    controller = new AbortController();
    loading.value = true;
    try {
      const result = await servicePlatformApi.discover(host, controller.signal);
      if (active && epoch === generation) {
        data.value = result;
        error.value = '';
      }
    } catch (e) {
      if (active && epoch === generation && e.name !== 'AbortError') error.value = e.message;
    } finally {
      if (epoch === generation) loading.value = false;
    }
  }
  function invalidate() {
    generation++;
    controller?.abort();
    loading.value = false;
  }
  function visible() {
    if (document.hidden) invalidate();
    else void load();
  }
  function start() {
    if (active) return;
    active = true;
    void load();
    timer = setInterval(load, 15000);
    document.addEventListener('visibilitychange', visible);
  }
  function stop() {
    active = false;
    invalidate();
    clearInterval(timer);
    timer = null;
    document.removeEventListener('visibilitychange', visible);
  }
  watch(
    () => hosts.activeHostId,
    () => {
      invalidate();
      data.value = null;
      error.value = '';
      if (active) void load();
    },
    { flush: 'sync' }
  );
  const off = onAuthEpochChange(() => {
    invalidate();
    data.value = null;
    error.value = '';
  });
  onMounted(start);
  onActivated(start);
  onDeactivated(stop);
  onBeforeUnmount(() => {
    stop();
    off();
  });
  return { data, error, loading, load, hosts };
}
