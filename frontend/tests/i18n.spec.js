import { collectUiCopy } from '../../scripts/i18n/catalog.mjs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { msg, setLocale, currentLocale, formatNumber, formatDate } from '../src/i18n/index.js';
import LanguageSelect from '../src/components/common/LanguageSelect.vue';
import catalog from '../src/locales/en.json';
let wrapper;
afterEach(async () => { wrapper?.unmount(); wrapper = null; await setLocale('zh-CN'); localStorage.clear(); });
describe('shared product localization', () => {
  it('changes mounted copy immediately while preserving input and component state', async () => {
    const Panel = defineComponent({ setup: () => ({ msg, draft: ref('用户服务名称'), count: ref(0) }), template: '<div><h1>{{ msg("刷新") }}</h1><input v-model="draft"><button @click="count++">{{count}}</button></div>' });
    wrapper = mount(Panel);
    await wrapper.get('button').trigger('click');
    await setLocale('en'); await flushPromises();
    expect(wrapper.get('h1').text()).toBe('Refresh');
    expect(wrapper.get('input').element.value).toBe('用户服务名称');
    expect(wrapper.get('button').text()).toBe('1');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem('composeops:locale')).toBe('en');
    await setLocale('zh-CN'); expect(wrapper.get('h1').text()).toBe('刷新');
  });
  it('preserves names, log content and punctuation in parameters', async () => {
    await setLocale('en');
    const source = Object.keys(catalog).find(key => key.includes('{0}'));
    expect(msg(source, ['服务@host|token={0}'])).toContain('服务@host|token={0}');
    expect(msg('unregistered arbitrary log 用户内容')).toBe('unregistered arbitrary log 用户内容');
  });
  it('a newer language choice wins over an earlier asynchronous load', async () => {
    const first = setLocale('en'); const last = setLocale('zh-CN'); await Promise.all([first, last]);
    expect(currentLocale()).toBe('zh-CN');
  });
  it('provides accessible Chinese and English options without requiring a page reload', async () => {
    wrapper = mount(LanguageSelect, { attachTo: document.body });
    await wrapper.get('.language-trigger').trigger('click');
    document.querySelector('[data-locale=en]').click(); await flushPromises();
    expect(currentLocale()).toBe('en');
    expect(wrapper.find('select').exists()).toBe(false);
    expect(wrapper.get('.language-trigger').attributes('aria-haspopup')).toBe('menu');
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatDate('invalid')).toBe('—');
  });
  it('all committed translations preserve numbered parameters and have no empty outputs', () => {
    const params = text => [...text.matchAll(/\{\d+\}/g)].map(m => m[0]).sort();
    for (const [source, translated] of Object.entries(catalog)) {
      expect(translated.trim(), source).not.toBe('');
      expect(params(translated), source).toEqual(params(source));
    }
  });
});

it('all explicit product messages have translations and templates contain no hardcoded Chinese copy', () => {
  const result = collectUiCopy(path.resolve(import.meta.dirname, '../src'));
  expect(result.violations).toEqual([]);
  expect(Object.keys(result.messages).filter(key => !Object.hasOwn(catalog,key))).toEqual([]);
}, 15000);

it('dynamic storage policy and navigation copy has translated coverage', async () => {
  const texts = ['清理建议','服务与挂载','目录与大文件','清理历史','仍被容器引用，包括停止的容器。','数据卷可能保存数据库或应用持久数据；未引用不代表可以删除。','删除后再次使用需要重新拉取；共享层释放量可能低于镜像大小。','仅允许删除无容器引用且非 Docker 内置的网络。'];
  await setLocale('en');
  for(const text of texts) {expect(catalog[text],text).toBeTruthy();expect(msg(text),text).not.toMatch(/[\u3400-\u9fff]/);}
});

it('unrecognized backend diagnostics stay available without becoming untranslated UI feedback', async () => {
  const {userError} = await import('../src/lib/user-error.js');
  await setLocale('en');const error=userError('仅在新运行时产生的未知错误提示',{status:409,code:'future_runtime_error'});
  expect(error.message).not.toMatch(/[\u3400-\u9fff]/);expect(error.details).toContain('仅在新运行时产生的未知错误提示');expect(error.code).toBe('future_runtime_error');
});

it('backend-generated cost recommendations translate variable numbers without translating resource names', async () => {
 await setLocale('en');
 for (const text of ['未引用镜像占用较多','构建缓存占用 15059 MB','发现 78 个已停止容器','发现 20 个超过 1GB 的镜像']) expect(msg(text)).not.toMatch(/[\u3400-\u9fff]/);
 expect(msg('项目甲 内存使用超过 2GB')).toBe('项目甲 uses more than 2 GB of memory');
});

it('event scope and service status options retain translated dynamic labels', async () => {
  await setLocale('en');
  for (const label of ['已归档','状态待核对','观察记录','切换中','运行中','已停止','已暂停']) expect(msg(label), label).not.toMatch(/[\u3400-\u9fff]/);
});
