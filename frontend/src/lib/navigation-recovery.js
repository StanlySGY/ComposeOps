import { ref, shallowRef } from 'vue';
import { pageDetails } from './navigation.js';

const recoveries = new WeakMap();

// Install when the router is created, before authentication or the workspace UI
// mounts. Lazy imports can fail while the initial identity check is still pending.
export function navigationRecovery(router) {
  if (recoveries.has(router)) return recoveries.get(router);
  const error = shallowRef(null);
  const retrying = ref(false);
  let latestDestination = null;
  router.beforeEach(to => { latestDestination = to; });
  router.afterEach((to, _from, failure) => {
    if (latestDestination && to !== latestDestination) return;
    if (!failure) error.value = null;
  });
  router.onError((_cause, to) => {
    if (latestDestination && to !== latestDestination) return;
    if (to?.fullPath) error.value = { fullPath: to.fullPath, label: pageDetails(to).label };
  });
  const recovery = {
    error,
    retrying,
    async retry() {
      if (!error.value || retrying.value) return;
      const target = error.value.fullPath;
      retrying.value = true;
      try { await router.push(target); }
      catch { /* onError keeps the recovery notice; never replay a business action. */ }
      finally { retrying.value = false; }
    },
    reset() {
      error.value = null;
      // Ignore completions from the workspace that just left (e.g. logout).
      // The next actual navigation installs its own destination identity.
      latestDestination = {};
    },
  };
  recoveries.set(router, recovery);
  return recovery;
}
