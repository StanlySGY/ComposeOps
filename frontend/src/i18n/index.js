import { readonly, ref } from 'vue';
import { createI18n } from 'vue-i18n';

const STORAGE_KEY = 'composeops:locale';
const normalize = (value) => (value === 'en' || value === 'en-US' ? 'en' : 'zh-CN');
export const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  fallbackLocale: false,
  missingWarn: false,
  fallbackWarn: false,
  messageResolver: (messages, key) => messages[key] ?? null,
  messages: { 'zh-CN': {}, en: {} },
});
const loading = ref(false);
const localeError = ref('');
let english;
let pendingEnglish;
let generation = 0;
let initialized = false;
let patterns = [];
const resolvedMessages = new Map();
const interpolate = (source, values = []) =>
  source.replace(/\{(\d+)\}/g, (token, index) => (index in values ? String(values[index] ?? '') : token));
const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function loadEnglish() {
  if (english) return;
  if (!pendingEnglish)
    pendingEnglish = import('../locales/en.json')
      .then(({ default: catalog }) => {
        // Functions avoid interpreting punctuation, shell syntax, @ or pipes as ICU syntax.
        i18n.global.setLocaleMessage(
          'en',
          Object.fromEntries(
            Object.entries(catalog).map(([source, translated]) => [
              source,
              (ctx) =>
                interpolate(
                  translated,
                  Array.from({ length: 40 }, (_, i) => ctx.list(i))
                ),
            ])
          )
        );
        english = catalog;
        // Compatibility boundary for existing server messages and UI label helpers.
        // This only runs at explicit product-copy call sites; never over DOM/user data.
        patterns = Object.entries(catalog)
          .filter(([source]) => /\{\d+\}/.test(source))
          .map(([source, translated]) => {
            const indices = [];
            const pieces = source.split(/(\{\d+\})/).map((piece) => {
              if (/^\{\d+\}$/.test(piece)) {
                indices.push(Number(piece.slice(1, -1)));
                return '([\\s\\S]*?)';
              }
              return escapePattern(piece);
            });
            return {
              regex: new RegExp('^' + pieces.join('') + '$'),
              indices,
              translated,
              weight: source.replace(/\{\d+\}/g, '').length,
            };
          })
          .filter((item) => item.weight >= 4)
          .sort((a, b) => b.weight - a.weight);
      })
      .finally(() => {
        pendingEnglish = undefined;
      });
  return pendingEnglish;
}

export function msg(source, values) {
  if (source == null) return '';
  source = String(source);
  if (i18n.global.locale.value !== 'en' || !english) return interpolate(source, values);
  if (Object.hasOwn(english, source)) return i18n.global.t(source, values || []);
  if (values || !/[\u3400-\u9fff]/.test(source) || source.length > 4000) return interpolate(source, values);
  if (resolvedMessages.has(source)) return resolvedMessages.get(source);
  for (const pattern of patterns) {
    const match = pattern.regex.exec(source);
    if (!match) continue;
    const args = [];
    pattern.indices.forEach((index, i) => {
      args[index] = match[i + 1];
    });
    const result = interpolate(pattern.translated, args);
    if (resolvedMessages.size >= 500) resolvedMessages.clear();
    resolvedMessages.set(source, result);
    return result;
  }
  return source;
}

export async function setLocale(value, { persist = true } = {}) {
  const next = normalize(value),
    epoch = ++generation;
  loading.value = true;
  try {
    if (next === 'en') await loadEnglish();
    if (epoch !== generation) return;
    i18n.global.locale.value = next;
    localeError.value = '';
    if (typeof document !== 'undefined') document.documentElement.lang = next;
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* Session preference still works. */
      }
    }
  } finally {
    if (epoch === generation) loading.value = false;
  }
}

export async function initializeLocale() {
  if (initialized) return;
  initialized = true;
  let saved;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    /* Default Chinese. */
  }
  try {
    await setLocale(saved, { persist: false });
  } catch {
    await setLocale('zh-CN', { persist: false });
    localeError.value = '语言资源加载失败，请重试。 / Language could not be loaded. Please retry.';
  }
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) void setLocale(event.newValue, { persist: false }).catch(() => {});
  });
}

export function useLocale() {
  return {
    locale: readonly(i18n.global.locale),
    localeLoading: readonly(loading),
    localeError: readonly(localeError),
    setLocale,
    msg,
  };
}
export const currentLocale = () => i18n.global.locale.value;
export const formatNumber = (value, options = {}) =>
  new Intl.NumberFormat(i18n.global.locale.value, options).format(value);
export const formatDate = (value, options = {}) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(i18n.global.locale.value, options).format(date);
};

export function formatBytes(value, { maximumFractionDigits = 1 } = {}) {
  if (!Number.isFinite(value)) return '—';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(Math.max(1, Math.abs(value))) / Math.log(1024))));
  return formatNumber(value / 1024 ** unit, { maximumFractionDigits }) + ' ' + ['B','KiB','MiB','GiB','TiB'][unit];
}
export const formatPercent = (value, options = {}) => Number.isFinite(value) ? formatNumber(value / 100, { style:'percent', maximumFractionDigits:1, ...options }) : '—';
