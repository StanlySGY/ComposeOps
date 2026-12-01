import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createRouter, createMemoryHistory } from 'vue-router';
import Menu from '../src/components/common/LanguageSelect.vue';
import { setLocale, currentLocale } from '../src/i18n/index.js';
let wrapper;
afterEach(async () => { wrapper?.unmount(); wrapper = null; document.body.innerHTML = ''; await setLocale('zh-CN'); vi.restoreAllMocks(); });
async function start() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] });
  await router.push('/'); await router.isReady();
  wrapper = mount(Menu, { attachTo: document.body, global: { plugins: [router] } });
  return wrapper.get('.language-trigger');
}
it('custom menu opens on selected item, arrows wrap, Escape restores trigger focus', async () => {
  const trigger = await start(); await trigger.trigger('click');
  expect(document.activeElement.dataset.locale).toBe('zh-CN');
  expect(document.querySelector('[aria-checked=true]').dataset.locale).toBe('zh-CN');
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  expect(document.activeElement.dataset.locale).toBe('en');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises();
  expect(document.querySelector('[role=menu]')).toBeNull(); expect(document.activeElement).toBe(trigger.element);
});
it('selection updates global preference and closes without losing trigger focus', async () => {
  const trigger = await start(); await trigger.trigger('keydown', { key: 'ArrowDown' });
  document.querySelector('[data-locale=en]').click(); await vi.waitFor(() => expect(currentLocale()).toBe('en')); await flushPromises();
  expect(currentLocale()).toBe('en'); expect(localStorage.getItem('composeops:locale')).toBe('en');
  expect(document.activeElement).toBe(trigger.element); expect(trigger.attributes('aria-expanded')).toBe('false');
});
it('outside pointer and Tab dismiss without trapping focus', async () => {
  const trigger = await start(); await trigger.trigger('click');
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); await flushPromises();
  expect(trigger.attributes('aria-expanded')).toBe('false');
  await trigger.trigger('click');
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); await flushPromises();
  expect(document.activeElement).toBe(trigger.element); expect(document.querySelector('[role=menu]')).toBeNull();
});
it('teleported menu clamps to viewport and does not retain listeners after unmount', async () => {
  const trigger = await start();
  vi.spyOn(trigger.element, 'getBoundingClientRect').mockReturnValue({ left: 270, right: 318, top: 10, bottom: 50 });
  vi.stubGlobal('innerWidth',320); await trigger.trigger('click');
  const menu=document.querySelector('[role=menu]'); expect(parseFloat(menu.style.left)+parseFloat(menu.style.width)).toBeLessThanOrEqual(308);
  wrapper.unmount(); wrapper=null; window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
  expect(document.querySelector('[role=menu]')).toBeNull(); vi.unstubAllGlobals();
});
