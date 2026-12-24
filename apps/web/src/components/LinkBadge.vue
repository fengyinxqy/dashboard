<script setup lang="ts">
import { computed } from 'vue';
import { getCustomLinkIconText, getLinkIconComponent } from '@/utils/linkIcon';
import { getMonogramChar, getMonogramStyle } from '@/utils/monogram';

const props = withDefaults(
  defineProps<{
    title: string;
    url: string;
    icon?: string;
    size?: 'sm' | 'md';
  }>(),
  {
    icon: '',
    size: 'sm',
  },
);

const iconComponent = computed(() => getLinkIconComponent(props.icon));
const badgeText = computed(() => getCustomLinkIconText(props.icon) ?? getMonogramChar(props.title));
const badgeStyle = computed(() => getMonogramStyle(props.title || props.url));
const iconPixelSize = computed(() => (props.size === 'md' ? 15 : 14));
</script>

<template>
  <span
    class="link-badge"
    :class="`size-${size}`"
    :style="badgeStyle"
    aria-hidden="true"
  >
    <component :is="iconComponent" v-if="iconComponent" :size="iconPixelSize" :stroke-width="2" />
    <template v-else>{{ badgeText }}</template>
  </span>
</template>

<style scoped>
.link-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-weight: 700;
  line-height: 1;
}

.link-badge.size-sm {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  font-size: 12px;
}

.link-badge.size-md {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  font-size: 13px;
}
</style>
