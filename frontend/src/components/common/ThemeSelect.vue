<template>
  <label class="theme-select" :class="{ 'theme-select-compact': compact }" :title='tUi("界面主题")'>
    <component :is="themePreference === 'system' ? Monitor : resolvedTheme === 'dark' ? Moon : Sun" class="h-4 w-4 shrink-0" aria-hidden="true" />
    <span class="sr-only">{{ tUi("界面主题") }}</span>
    <select class="input" :aria-label='tUi("界面主题")' :value="themePreference" @change="setTheme($event.target.value)">
      <option value="light">{{ tUi("浅色") }}</option>
      <option value="dark">{{ tUi("深色") }}</option>
      <option value="system">{{ tUi("跟随系统") }}</option>
    </select>
  </label>
</template>

<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { Monitor, Moon, Sun } from 'lucide-vue-next';
import { useTheme } from '../../lib/theme.js';
defineProps({ compact: Boolean });
const { themePreference, resolvedTheme, setTheme } = useTheme();
</script>
