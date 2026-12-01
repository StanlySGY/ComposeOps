<template>
  <nav v-if="target && target.path !== route.path && target.path !== excludePath" class="shrink-0" :aria-label='tUi("返回来源页面")'>
    <button class="btn-ghost" @click="back"><ArrowLeft class="h-4 w-4" />{{ tUi(target.label) }}</button>
  </nav>
</template>
<script setup>
import { msg as tUi } from '../../i18n/index.js';

import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft } from 'lucide-vue-next';
import { cockpitReturn } from '../../lib/infrastructure.js';
import { returnTarget } from '../../lib/deep-links.js';
defineProps({ excludePath: String });
const route = useRoute();
const router = useRouter();
const target = computed(() => returnTarget(route.query.from));
function back() {
  const previous = window.history.state?.back;
  if (previous && router.resolve(previous).path === target.value.path) router.back();
  else router.push(route.query.from === 'dashboard' ? cockpitReturn(route.query.returnTo) : target.value.path);
}
</script>
