<template>
  <label class="language-select" :aria-busy="localeLoading">
    <Languages class="h-4 w-4 shrink-0" aria-hidden="true" />
    <select
      :value="locale"
      :aria-label="tUi('界面语言')"
      :disabled="localeLoading"
      @change="change($event.target.value)"
    >
      <option value="zh-CN" lang="zh-CN" data-i18n-raw>简体中文</option>
      <option value="en" lang="en">English</option>
    </select>
    <span v-if="error || localeError" class="language-error" role="alert">{{ tUi(error || localeError) }}</span>
  </label>
</template>

<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { ref } from 'vue';
import { Languages } from 'lucide-vue-next';
import { useLocale } from '../../i18n/index.js';
const { locale, localeLoading, setLocale, localeError } = useLocale();
const error = ref('');
async function change(value) {
  error.value = '';
  try {
    await setLocale(value);
  } catch {
    error.value = '语言资源加载失败，请重试。 / Language could not be loaded. Please retry.';
  }
}
</script>

<style scoped>
.language-error {
  position: absolute;
  top: 100%;
  right: 0;
  max-width: 260px;
  padding: 8px;
  background: var(--panel-surface);
  font-size: 12px;
}
.language-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  flex-shrink: 0;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  padding: 0 8px;
  color: var(--text-body);
  background: var(--panel-surface);
}
.language-select select {
  min-width: 0;
  max-width: 108px;
  min-height: 34px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}
@media (max-width: 640px) {
  .language-error {
    position: absolute;
    top: 100%;
    right: 0;
    max-width: 260px;
    padding: 8px;
    background: var(--panel-surface);
    font-size: 12px;
  }
  .language-select {
    position: relative;
    gap: 3px;
    padding-inline: 5px;
  }
  .language-select svg {
    display: none;
  }
  .language-select select {
    max-width: 74px;
    font-size: 11px;
  }
}
</style>
