<template>
  <nav v-if="target && target.path !== route.path && target.fullPath !== excludePath" class="shrink-0" :aria-label='tUi("返回来源页面")'>
    <button class="btn-ghost" @click="back"><ArrowLeft class="h-4 w-4" />{{ tUi(source.label) }}</button>
  </nav>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft } from 'lucide-vue-next';
import { fallbackTarget, historyTarget } from '../../lib/navigation.js';
import { returnTarget } from '../../lib/deep-links.js';
defineProps({ excludePath: String });
const route = useRoute();
const router = useRouter();
const source = computed(() => returnTarget(route.query.from));
const target = computed(() => source.value && fallbackTarget(router, route));
function back() {
  const previous = historyTarget(router, window.history.state?.back, route);
  if (previous?.fullPath === target.value.fullPath) router.back();
  else router.push(target.value.fullPath);
}
</script>
