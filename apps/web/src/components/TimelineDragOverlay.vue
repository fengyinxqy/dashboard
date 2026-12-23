<script setup lang="ts">
import { computed } from 'vue';
import type { ActiveTimelineSelection } from '@/composables/useTimelineDragSelect';

const props = withDefaults(
  defineProps<{
    selection: ActiveTimelineSelection;
    /** Align floating compact pill to right edge (useful for rightmost week column) */
    alignRight?: boolean;
    /** 'stacked' fits narrow week columns; 'inline' fits wide compact timelines */
    layout?: 'stacked' | 'inline';
  }>(),
  {
    alignRight: false,
    layout: 'stacked',
  },
);

const isCompact = computed(() =>
  props.layout === 'inline' ? props.selection.heightPx < 26 : props.selection.heightPx < 42,
);
const showPillBelow = computed(() => props.selection.topPx < 28);

const blockStyle = computed(() => ({
  top: `${props.selection.topPx}px`,
  height: `${Math.max(8, props.selection.heightPx)}px`,
}));
</script>

<template>
  <div
    class="drag-selection"
    :class="{ 'is-compact': isCompact, 'is-inline': layout === 'inline' }"
    :style="blockStyle"
    aria-hidden="true"
  >
    <div
      v-if="isCompact"
      class="drag-floating-pill tabular-nums"
      :class="{ 'is-below': showPillBelow, 'is-right': alignRight }"
    >
      <span>{{ selection.startTime }}–{{ selection.endTime }}</span>
      <span class="drag-pill-sep">·</span>
      <span>{{ selection.durationLabel }}</span>
    </div>
    <div v-else class="drag-inner-content" :class="{ 'is-inline': layout === 'inline' }">
      <div class="drag-time tabular-nums">{{ selection.startTime }}–{{ selection.endTime }}</div>
      <div class="drag-meta tabular-nums">{{ selection.durationLabel }}</div>
    </div>
  </div>
</template>

<style scoped>
.drag-selection {
  position: absolute;
  left: var(--drag-inset-left, 3px);
  right: var(--drag-inset-right, 3px);
  z-index: 4;
  border-radius: 6px;
  border: 1px solid var(--accent-border);
  border-left: 3px solid var(--accent);
  background: var(--accent-soft);
  background: color-mix(in srgb, var(--accent) 14%, var(--bg-surface) 35%);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent) 14%, transparent);
  pointer-events: none;
  -webkit-user-select: none;
  user-select: none;
}

.drag-inner-content {
  padding: 4px 7px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  overflow: hidden;
  max-height: 100%;
}

.drag-inner-content.is-inline {
  padding: 3px 9px;
  height: 100%;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.drag-time {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drag-meta {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  line-height: 1.2;
}

.drag-floating-pill {
  position: absolute;
  left: 0;
  bottom: calc(100% + 4px);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--accent);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
  z-index: 6;
}

.drag-floating-pill.is-below {
  bottom: auto;
  top: calc(100% + 4px);
}

.drag-floating-pill.is-right {
  left: auto;
  right: 0;
}

.drag-pill-sep {
  opacity: 0.7;
}
</style>
