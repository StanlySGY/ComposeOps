<template>
  <div class="language-select" :aria-busy="localeLoading">
    <button ref="trigger" type="button" class="header-control language-trigger" :aria-label="tUi('界面语言') + '：' + (locale === 'en' ? 'English' : '简体中文')"
      aria-haspopup="menu" :aria-expanded="open" :aria-controls="open ? menuId : undefined"
      :aria-disabled="localeLoading || undefined" @click="toggle" @keydown="triggerKey">
      <Languages class="h-4 w-4" aria-hidden="true" />
      <span class="language-name" data-i18n-raw>{{ locale === 'en' ? 'English' : '简体中文' }}</span>
      <span class="language-short" data-i18n-raw>{{ locale === 'en' ? 'EN' : '中' }}</span>
      <ChevronDown class="header-chevron h-3 w-3" aria-hidden="true" />
    </button>
    <span v-if="error || localeError" class="sr-only" role="alert">{{ tUi(error || localeError) }}</span>
    <Teleport to="body">
      <Transition name="language-menu">
        <div v-if="open" :id="menuId" ref="panel" class="language-menu" :style="position" role="menu"
          :aria-label="tUi('界面语言')" @keydown="menuKey">
          <p class="language-menu-title">{{ tUi('界面语言') }}</p>
          <button v-for="(option, index) in options" :key="option.value" type="button"
            role="menuitemradio" :aria-checked="locale === option.value" :aria-disabled="localeLoading || undefined"
            tabindex="-1" class="language-option" :data-locale="option.value" :lang="option.value"
            @focus="focused = index" @click="change(option.value)">
            <span data-i18n-raw>{{ option.name }}</span>
            <Check v-if="locale === option.value" class="h-4 w-4" aria-hidden="true" />
          </button>
          <p v-if="error || localeError" class="language-menu-error">{{ tUi(error || localeError) }}</p>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
<script setup>
import { ref, nextTick, watch, onBeforeUnmount, useId } from 'vue';
import { Languages, ChevronDown, Check } from 'lucide-vue-next';
import { useLocale, msg as tUi } from '../../i18n/index.js';
import { useEscapeKey } from '../../composables/useEscapeKey.js';
const { locale, localeLoading, setLocale, localeError } = useLocale();
const trigger = ref(null), panel = ref(null), open = ref(false), focused = ref(0), error = ref('');
const menuId = 'language-menu-' + useId();
const position = ref({});
const options = [{ value: 'zh-CN', name: '简体中文' }, { value: 'en', name: 'English' }];
function place() {
  if (!trigger.value || !open.value) return;
  const rect = trigger.value.getBoundingClientRect(), gap = 8, width = Math.min(208, window.innerWidth - 24);
  const height = panel.value?.getBoundingClientRect().height || 136;
  const top = rect.bottom + gap + height <= window.innerHeight - 12 ? rect.bottom + gap : Math.max(12, rect.top - height - gap);
  position.value = { width: width + 'px', left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)) + 'px', top: top + 'px', maxHeight: Math.max(0, window.innerHeight - top - 12) + 'px' };
}
function focusOption(index) {
  focused.value = (index + options.length) % options.length;
  panel.value?.querySelectorAll('[role=menuitemradio]')[focused.value]?.focus();
}
async function show(index) {
  if (localeLoading.value) return;
  open.value = true;
  await nextTick();
  place();
  focusOption(index ?? options.findIndex(item => item.value === locale.value));
}
function close(restore = true) {
  if (!open.value) return;
  open.value = false;
  if (restore && trigger.value?.isConnected) trigger.value.focus();
}
function toggle() { if (open.value) close(); else void show(); }
function triggerKey(event) {
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault(); void show(event.key === 'ArrowDown' ? 0 : options.length - 1);
  }
}
function menuKey(event) {
  if (event.key === 'Tab') { close(); return; }
  const index = { ArrowDown: focused.value + 1, ArrowUp: focused.value - 1, Home: 0, End: options.length - 1, e: 1, E: 1 }[event.key];
  if (index !== undefined) { event.preventDefault(); focusOption(index); }
}
function outside(event) {
  if (!panel.value?.contains(event.target) && !trigger.value?.contains(event.target)) close(false);
}
function focusOutside(event) {
  if (!panel.value?.contains(event.target) && !trigger.value?.contains(event.target)) close(false);
}
function listen(enabled) {
  const action = enabled ? 'addEventListener' : 'removeEventListener';
  document[action]('pointerdown', outside, true);
  document[action]('focusin', focusOutside);
  window[action]('resize', place);
  window[action]('scroll', place, true);
}
watch(open, listen, { flush: 'sync' });
useEscapeKey({ active: open, onClose: () => close(), layer: 'event' });
onBeforeUnmount(() => listen(false));
async function change(value) {
  if (localeLoading.value) return;
  error.value = '';
  try { await setLocale(value); close(); }
  catch { error.value = '语言资源加载失败，请重试。 / Language could not be loaded. Please retry.'; }
}
</script>
<style scoped>
.language-select { display: inline-flex; align-items: center; flex-shrink: 0; }
.language-trigger[aria-disabled="true"] { opacity: .6; cursor: wait; }
.language-trigger:focus-visible, .language-option:focus-visible { outline: 2px solid var(--color-link); outline-offset: 2px; }
.language-short { display: none; }
.language-menu { position: fixed; z-index: 50; overflow: auto; padding: 6px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--panel-surface); box-shadow: 0 12px 36px #0005; color: var(--text-body); }
.language-menu-title { padding: 5px 8px 8px; font-size: 11px; color: var(--text-muted); }
.language-option { display: flex; align-items: center; justify-content: space-between; width: 100%; min-height: 40px; padding: 8px 10px; border-radius: 7px; font-size: 13px; text-align: left; }
.language-option:hover, .language-option:focus-visible { background: var(--panel-raised); }
.language-option[aria-checked="true"] { color: var(--color-link); background: color-mix(in srgb, var(--color-link) 10%, transparent); }
.language-option[aria-disabled="true"] { opacity: .6; cursor: wait; }
.language-menu-error { padding: 8px; font-size: 12px; }
.language-menu-enter-active, .language-menu-leave-active { transition: opacity 120ms, transform 120ms; }
.language-menu-enter-from, .language-menu-leave-to { opacity: 0; transform: translateY(-4px); }
@media (max-width: 640px) { .language-trigger { gap: 5px; } .language-name { display: none; } .language-short { display: inline; } .language-trigger > .header-chevron { display: none; } }
@media (prefers-reduced-motion: reduce) { .language-menu-enter-active, .language-menu-leave-active { transition: none; } }
</style>
