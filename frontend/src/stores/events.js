import { defineStore } from 'pinia';
import { onScopeDispose, ref } from 'vue';
import { api } from '../api/client.js';
import { assertAuthEpoch, getAuthEpoch, onAuthEpochChange } from '../lib/auth-context.js';

export const useEventStore = defineStore('events', () => {
  const events = ref([]);
  const stats = ref(null);
  const page = ref({ total: 0, offset: 0, limit: 50, hasMore: false });
  const loading = ref(false);
  const error = ref('');
  const statsError = ref('');
  const statsLoading = ref(false);
  let requestId = 0;
  let statsId = 0;
  let lastParams = {};
  const pendingUpdates = new Map();

  async function load(params = {}) {
    const id = ++requestId;
    lastParams = { ...params };
    loading.value = true;
    error.value = '';
    try {
      const data = await api.getEvents({ limit: 200, ...params }, true);
      if (id === requestId) { events.value = data.events || []; page.value = { total: data.total ?? events.value.length, offset: data.offset || 0, limit: data.limit || 50, hasMore: !!data.hasMore }; }
    } catch (e) {
      if (id === requestId) error.value = e.message;
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  async function loadStats() {
    const id = ++statsId;
    statsError.value = '';
    statsLoading.value = true;
    try {
      const data = await api.getEventStats(true);
      if (id === statsId) stats.value = data.stats;
    } catch (e) {
      if (id === statsId) statsError.value = e.message;
    } finally {
      if (id === statsId) statsLoading.value = false;
    }
  }

  async function update(id, patch) {
    if (pendingUpdates.has(id)) return pendingUpdates.get(id);
    const epoch = getAuthEpoch();
    const pending = (async () => {
      const data = await api.updateEvent(id, patch);
      assertAuthEpoch(epoch);
      // Show the confirmed mutation even if the follow-up refresh is unavailable.
      const index = events.value.findIndex(event => event.id === id);
      if (index >= 0 && data.event) {
        const updated = { ...events.value[index], ...data.event };
        const matches = (!lastParams.eventType || updated.eventType === lastParams.eventType)
          && (!lastParams.status || updated.status === lastParams.status)
          && (lastParams.view !== 'active' || (!updated.archivedAt && ['open','acknowledged','unknown'].includes(updated.status)))
          && (lastParams.view !== 'history' || (!updated.archivedAt && ['recorded','resolved','closed'].includes(updated.status)));
        if (matches) events.value[index] = updated;
        else events.value.splice(index, 1);
      }
      // 查询条件可能在写入期间变化，按最新条件刷新，避免复活已筛掉的记录。
      await Promise.all([load(lastParams), loadStats()]);
      assertAuthEpoch(epoch);
      return data.event;
    })();
    pendingUpdates.set(id, pending);
    try { return await pending; } finally { if (pendingUpdates.get(id) === pending) pendingUpdates.delete(id); }
  }

  async function prune(days = 30) {
    const epoch = getAuthEpoch();
    await api.pruneEvents(days);
    assertAuthEpoch(epoch);
    await load(lastParams);
    assertAuthEpoch(epoch);
    await loadStats();
  }

  function resetSession(clear = true) {
    ++requestId; ++statsId; pendingUpdates.clear();
    if (clear) { events.value = []; stats.value = null; page.value = { total: 0, offset: 0, limit: 50, hasMore: false }; lastParams = {}; }
    loading.value = statsLoading.value = false;
    error.value = statsError.value = '';
  }
  const stopAuthListener = onAuthEpochChange((_epoch, { identityChanged }) => resetSession(identityChanged));
  onScopeDispose(() => { stopAuthListener(); resetSession(); });

  return { events, page, stats, loading, error, statsError, statsLoading, load, loadStats, update, prune };
});
