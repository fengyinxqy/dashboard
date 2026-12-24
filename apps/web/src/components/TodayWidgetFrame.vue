<script setup lang="ts">
import { GripVertical } from 'lucide-vue-next';
import { computed } from 'vue';
import {
  computeWidgetWeightPercent,
  TODAY_GRID_COLS,
  TODAY_WIDGET_CONSTRAINTS,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

const props = defineProps<{
  item: TodayWidgetLayoutItem;
  isCompactViewport: boolean;
}>();

const constraints = computed(() => TODAY_WIDGET_CONSTRAINTS[props.item.i]);
const weightPercent = computed(() => computeWidgetWeightPercent(props.item.w));

const atMinW = computed(() => props.item.w <= constraints.value.minW);
const atMinH = computed(() => props.item.h <= constraints.value.minH);

const sizeBadgeText = computed(() => {
  if (atMinW.value && atMinH.value) {
    return `最小 ${props.item.w}/${TODAY_GRID_COLS} · ${props.item.h}行`;
  }
  return `${props.item.w}/${TODAY_GRID_COLS} (${weightPercent.value}%) · ${props.item.h}行`;
});

function clearTextSelection(): void {
  if (typeof window !== 'undefined') {
    window.getSelection()?.removeAllRanges();
  }
}
</script>

<template>
  <section
    class="surface-card widget-frame"
    :class="{ 'is-compact-viewport': isCompactViewport }"
    :style="{ '--widget-min-height': `${constraints.minHeightPx}px` }"
    :data-widget-id="item.i"
  >
    <div
      class="widget-header"
      :class="{ 'widget-drag-handle': !isCompactViewport }"
      :title="isCompactViewport ? undefined : '按住标题栏直接拖动调整位置'"
      @pointerdown="clearTextSelection"
    >
      <div class="widget-title-group">
        <span v-if="!isCompactViewport" class="drag-grip" aria-hidden="true">
          <GripVertical :size="14" />
        </span>

        <h2 class="section-title widget-title">
          <slot name="title" />
        </h2>
      </div>

      <div class="widget-header-right" data-no-drag>
        <span
          v-if="!isCompactViewport"
          class="size-badge tabular-nums"
          :class="{ warning: atMinW || atMinH }"
        >
          {{ sizeBadgeText }}
        </span>
        <slot name="actions" />
      </div>
    </div>

    <div class="widget-body">
      <slot />
    </div>

    <!-- Right & Bottom Edge Resize Handles (paired with grid-layout-plus bottom-right corner resizer) -->
    <template v-if="!isCompactViewport">
      <span
        class="widget-resize-e"
        aria-hidden="true"
        title="拖动调整宽度占比"
        @pointerdown="clearTextSelection"
      />
      <span
        class="widget-resize-s"
        aria-hidden="true"
        title="拖动调整模块高度"
        @pointerdown="clearTextSelection"
      />
    </template>
  </section>
</template>

<style scoped>
.widget-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: var(--widget-min-height, 190px);
  padding: var(--card-pad-y) var(--card-pad-x);
  container-type: inline-size;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.widget-frame:hover {
  border-color: var(--border-strong);
}

.widget-frame.is-compact-viewport {
  height: auto;
}

.widget-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: -4px -5px 8px;
  padding: 4px 5px;
  border-radius: var(--radius-sm);
  min-width: 0;
  flex-shrink: 0;
  transition: background-color 0.14s ease;
}

.widget-drag-handle {
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.widget-drag-handle:hover {
  background: color-mix(in srgb, var(--bg-hover) 65%, transparent);
}

.widget-drag-handle:active {
  cursor: grabbing;
}

.widget-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.widget-title {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drag-grip {
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  opacity: 0.36;
  transition:
    opacity 0.14s ease,
    color 0.14s ease;
}

.widget-drag-handle:hover .drag-grip {
  opacity: 0.95;
  color: var(--text-primary);
}

.widget-header-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  cursor: default;
}

.size-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
}

.size-badge.warning {
  border-color: rgba(180, 83, 9, 0.35);
  background: var(--warning-soft);
  color: var(--warning);
}

.widget-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 2px;
}

.widget-frame.is-compact-viewport .widget-body {
  overflow-y: visible;
  padding-right: 0;
}

/* Edge resize handles */
.widget-resize-e,
.widget-resize-s {
  position: absolute;
  z-index: 6;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.widget-resize-e {
  top: 16px;
  bottom: 20px;
  right: -4px;
  width: 9px;
  cursor: ew-resize;
}

.widget-resize-s {
  left: 16px;
  right: 20px;
  bottom: -4px;
  height: 9px;
  cursor: ns-resize;
}

.widget-resize-e::after,
.widget-resize-s::after {
  content: '';
  position: absolute;
  border-radius: 999px;
  background: var(--accent);
  opacity: 0;
  transition: opacity 0.14s ease;
}

.widget-resize-e::after {
  top: 50%;
  left: 50%;
  width: 3px;
  height: 36px;
  transform: translate(-50%, -50%);
}

.widget-resize-s::after {
  top: 50%;
  left: 50%;
  width: 36px;
  height: 3px;
  transform: translate(-50%, -50%);
}

.widget-resize-e:hover::after,
.widget-resize-s:hover::after {
  opacity: 0.85;
}

@media (prefers-reduced-motion: reduce) {
  .widget-frame,
  .widget-header,
  .drag-grip,
  .size-badge,
  .widget-resize-e::after,
  .widget-resize-s::after {
    transition: none;
  }
}
</style>
