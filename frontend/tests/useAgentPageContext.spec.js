/* eslint-disable vue/one-component-per-file -- Mount a cached page inside its lifecycle test host. */
import { afterEach, expect, it } from 'vitest';
import { defineComponent, ref, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { useAgentPageContext } from '../src/composables/useAgentPageContext.js';
import { useAgentConsole } from '../src/composables/useAgentConsole.js';
import { advanceAuthEpoch } from '../src/lib/auth-context.js';
let wrapper;
const agent = useAgentConsole();
afterEach(() => { wrapper?.unmount(); wrapper = null; agent.stopPageTracking(); agent.closeAgent(); agent.resetAgentContext(); document.body.innerHTML = ''; });
function render(target, shown = ref(true)) {
  window.location.hash = '#/services';
  document.body.innerHTML = '<main class="app-main"><section data-project-id="stale-dom" class="is-expanded"><h1>old DOM</h1></section></main>';
  const Page = defineComponent({ setup() { useAgentPageContext(() => target.value); }, template: '<div />' });
  wrapper = mount(defineComponent({ components: { Page }, setup: () => ({ shown }), template: '<KeepAlive><Page v-if="shown" /></KeepAlive>' }));
  agent.openAgent();
}
it('页面显式身份覆盖 DOM，资源切换清除手动旧目标及日志附件', async () => {
  const target = ref({ hostId: 'a', projectId: 'first', resourceVersion: 1 }); render(target);
  expect(agent.context.value.projectId).toBe('first');
  agent.openAgent({ hostId: 'a', projectId: 'first', containerId: 'old', attachedLogs: 'old-log' });
  target.value = { hostId: 'b', projectId: 'second', resourceVersion: 2 }; await nextTick();
  expect(agent.context.value).toMatchObject({ hostId: 'b', projectId: 'second', containerId: '' });
  expect(agent.context.value.attachedLogs).toBeUndefined();
});
it('失活不再发布，重新激活只使用当前状态', async () => {
  const shown = ref(true), target = ref({ projectId: 'first' }); render(target, shown);
  shown.value = false; await nextTick(); target.value = { projectId: 'hidden' }; await nextTick();
  expect(agent.context.value.projectId).not.toBe('hidden');
  agent.openAgent(); expect(agent.context.value.projectId).not.toBe('stale-dom');
  shown.value = true; await nextTick(); expect(agent.context.value.projectId).toBe('hidden');
});
it('账号或节点变化立即清除旧上下文，新读取之后才恢复', async () => {
  const target = ref({ hostId: 'a', projectId: 'old' }); render(target);
  advanceAuthEpoch(); expect(agent.context.value).toEqual({});
  target.value = { hostId: 'b', projectId: 'new' }; await nextTick(); agent.openAgent();
  expect(agent.context.value.projectId).toBe('new');
  window.dispatchEvent(new CustomEvent('composeops:host-changed')); expect(agent.context.value).toEqual({});
  agent.openAgent(); expect(agent.context.value.projectId).toBe('');
});
it('同页查询切换和再次选择目标不会合并上一个目标的字段', () => {
  window.location.hash = '#/reliability?projectId=a';
  agent.openAgent({ projectId: 'a', containerId: 'old', attachedLogs: 'private-log' });
  window.location.hash = '#/reliability?projectId=b'; window.dispatchEvent(new HashChangeEvent('hashchange'));
  expect(agent.context.value.attachedLogs).toBeUndefined();
  agent.openAgent({ projectId: 'b' }); expect(agent.context.value.containerId).toBe('');
});
