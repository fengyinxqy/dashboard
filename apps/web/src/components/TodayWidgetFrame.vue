<script setup lang="ts">
import { GripVertical } from 'lucide-vue-next';
import { computed, ref } from 'vue';
import {
  computeWidgetWeightPercent,
  type ResizeDirection,
  type ResizeLimitState,
  TODAY_GRID_COLS,
  TODAY_WIDGET_CONSTRAINTS,
  type TodayWidgetId,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

const props = defineProps<{
  item: TodayWidgetLayoutItem;
  editMode: boolean;
  isDragging: boolean;
  isResizing: boolean;
  isCompactViewport: boolean;
  dragTransform?: string;
  limitState?: ResizeLimitState | null;
}>();

const emit = defineEmits<{
  'drag-start': [id: TodayWidgetId, event: PointerEvent];
  'resize-start': [id: TodayWidgetId, direction: ResizeDirection, event: PointerEvent];
  'keyboard-nudge': [id: TodayWidgetId, dx: number, dy: number];
  'keyboard-resize': [id: TodayWidgetId, dw: number, dh: number];
  'keyboard-announce': [message: string];
}>();

const keyboardGrabbed = ref(false);
const constraints = computed(() => TODAY_WIDGET_CONSTRAINTS[props.item.id]);
const weightPercent = computed(() => computeWidgetWeightPercent(props.item.w));
const isInteracting = computed(() => props.isDragging || props.isResizing);

const limitFeedback = computed(() => {
  if (!props.isResizing || !props.limitState) return '';
  if (props.limitState.hitMinW && props.limitState.hitMinH) {
    return `已达最小 ${constraints.value.minW}/${TODAY_GRID_COLS} × ${constraints.value.minH}行`;
  }
  if (props.limitState.hitMinW) {
    return `已达最小宽 ${constraints.value.minW}/${TODAY_GRID_COLS}`;
  }
  if (props.limitState.hitMinH) {
    return `已达最小高 ${constraints.value.minH}行`;
  }
  if (props.limitState.hitMaxW) {
    return '已达全宽 12/12';
  }
  if (props.limitState.hitMaxH) {
    return `已达最大高 ${constraints.value.maxH}行`;
  }
  return '';
});

const frameStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    '--widget-min-height': `${constraints.value.minHeightPx}px`,
  };
  if (!props.isCompactViewport) {
    style.gridColumn = `${props.item.x + 1} / span ${props.item.w}`;
    style.gridRow = `${props.item.y + 1} / span ${props.item.h}`;
  }
  if (props.dragTransform) {
    style.transform = props.dragTransform;
  }
  return style;
});

function handleDragPointerDown(event: PointerEvent): void {
  if (props.isCompactViewport) return;
  emit('drag-start', props.item.id, event);
}

function handleResizePointerDown(direction: ResizeDirection, event: PointerEvent): void {
  if (props.isCompactViewport) return;
  emit('resize-start', props.item.id, direction, event);
}

function handleHandleKeydown(event: KeyboardEvent): void {
  if (props.isCompactViewport) return;

  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    keyboardGrabbed.value = !keyboardGrabbed.value;
    if (keyboardGrabbed.value) {
      emit(
        'keyboard-announce',
        `已抓取「${constraints.value.title}」，使用方向键调整位置，Shift 加方向键调整宽高占比，按 Space 或 Enter 确认`,
      );
    } else {
      emit('keyboard-announce', `已放下「${constraints.value.title}」`);
    }
    return;
  }

  if (event.key === 'Escape' && keyboardGrabbed.value) {
    event.preventDefault();
    keyboardGrabbed.value = false;
    emit('keyboard-announce', `已退出「${constraints.value.title}」的键盘布局调整`);
    return;
  }

  if (!keyboardGrabbed.value) return;

  const isResize = event.shiftKey;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (isResize) emit('keyboard-resize', props.item.id, -1, 0);
    else emit('keyboard-nudge', props.item.id, -1, 0);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (isResize) emit('keyboard-resize', props.item.id, 1, 0);
    else emit('keyboard-nudge', props.item.id, 1, 0);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (isResize) emit('keyboard-resize', props.item.id, 0, -1);
    else emit('keyboard-nudge', props.item.id, 0, -1);
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    if (isResize) emit('keyboard-resize', props.item.id, 0, 1);
    else emit('keyboard-nudge', props.item.id, 0, 1);
  }
}

function handleHandleBlur(): void {
  if (keyboardGrabbed.value) {
    keyboardGrabbed.value = false;
  }
}
</script>

<template>
  <section
    class="surface-card widget-frame"
    :class="{
      'is-edit-mode': editMode,
      'is-dragging': isDragging,
      'is-resizing': isResizing,
      'is-kb-grabbed': keyboardGrabbed,
      'is-compact-viewport': isCompactViewport,
    }"
    :style="frameStyle"
    :data-widget-id="item.id"
  >
    <div class="widget-header">
      <div class="widget-title-group">
        <button
          v-if="!isCompactViewport"
          type="button"
          class="drag-handle"
          :class="{ active: isDragging || keyboardGrabbed }"
          :aria-label="`拖动调整「${constraints.title}」的位置，按空格键进入键盘移动与缩放模式`"
          :aria-pressed="keyboardGrabbed"
          :title="editMode ? '拖动调整位置（键盘：Space 抓取，方向键移动，Shift+方向键缩放）' : '拖动调整模块位置'"
          @pointerdown="handleDragPointerDown"
          @keydown="handleHandleKeydown"
          @blur="handleHandleBlur"
        >
          <GripVertical :size="14" />
        </button>

        <h2 class="section-title widget-title">
          <slot name="title" />
        </h2>
      </div>

      <div class="widget-header-right">
        <span
          v-if="!isCompactViewport && (editMode || isInteracting || keyboardGrabbed)"
          class="size-badge tabular-nums"
          :class="{ warning: Boolean(limitFeedback) }"
        >
          <template v-if="limitFeedback">
            {{ limitFeedback }}
          </template>
          <template v-else>
            {{ item.w }}/{{ TODAY_GRID_COLS }} ({{ weightPercent }}%) · {{ item.h }}行
          </template>
        </span>
        <slot name="actions" />
      </div>
    </div>

    <div v-if="keyboardGrabbed" class="kb-hint-bar" aria-hidden="true">
      方向键移动 · Shift+方向键调整宽/高 · Space 确认
    </div>

    <div class="widget-body">
      <slot />
    </div>

    <!-- Resize handles (desktop 12-col grid only) -->
    <template v-if="!isCompactViewport">
      <div
        v-if="editMode"
        class="resize-edge resize-edge-w"
        title="向左侧拖动调整宽度占比"
        @pointerdown.stop="handleResizePointerDown('w', $event)"
      />
      <div
        class="resize-edge resize-edge-e"
        :class="{ visible: editMode }"
        title="向右侧拖动调整宽度占比"
        @pointerdown.stop="handleResizePointerDown('e', $event)"
      />
      <div
        class="resize-edge resize-edge-s"
        :class="{ visible: editMode }"
        title="向下拖动调整模块高度"
        @pointerdown.stop="handleResizePointerDown('s', $event)"
      />
      <div
        class="resize-corner resize-corner-se"
        :class="{ visible: editMode }"
        title="拖动调整宽度占比与高度"
        @pointerdown.stop="handleResizePointerDown('se', $event)"
      >
        <span class="corner-grip" aria-hidden="true" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.widget-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: var(--widget-min-height, 240px);
  padding: 16px 18px;
  container-type: inline-size;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.widget-frame.is-compact-viewport {
  height: auto;
}

.widget-frame.is-edit-mode {
  border-color: var(--border-strong);
}

.widget-frame.is-edit-mode:hover {
  border-color: var(--accent-border);
}

.widget-frame:has(.drag-handle:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.widget-frame.is-kb-grabbed {
  border-color: var(--accent);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
}

.widget-frame.is-dragging {
  z-index: 30;
  pointer-events: none;
  border-color: var(--accent);
  box-shadow: 0 18px 38px rgba(15, 23, 42, 0.16);
  will-change: transform;
  transition: none;
}

.widget-frame.is-resizing {
  z-index: 25;
  border-color: var(--accent);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.12);
}

.widget-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
  min-width: 0;
  flex-shrink: 0;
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

.drag-handle {
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 22px;
  height: 22px;
  margin-left: -4px;
  padding: 0;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  flex-shrink: 0;
  opacity: 0.38;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  transition:
    opacity 0.14s ease,
    background-color 0.14s ease,
    color 0.14s ease;
}

.widget-frame:hover .drag-handle,
.widget-frame.is-edit-mode .drag-handle,
.drag-handle:is(:hover, :focus-visible),
.drag-handle.active {
  opacity: 1;
}

.drag-handle:is(:hover, :focus-visible) {
  background: var(--bg-hover);
  color: var(--text-primary);
  outline: none;
}

.drag-handle.active {
  cursor: grabbing;
  background: var(--accent-soft);
  color: var(--accent);
}

.widget-header-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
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
}

.size-badge.warning {
  border-color: rgba(180, 83, 9, 0.35);
  background: var(--warning-soft);
  color: var(--warning);
}

.kb-hint-bar {
  margin: -4px 0 8px;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 500;
  flex-shrink: 0;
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

/* Resize handles */
.resize-edge {
  position: absolute;
  z-index: 6;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.resize-edge-e {
  top: 14px;
  bottom: 18px;
  right: -4px;
  width: 9px;
  cursor: ew-resize;
}

.resize-edge-w {
  top: 14px;
  bottom: 18px;
  left: -4px;
  width: 9px;
  cursor: ew-resize;
}

.resize-edge-s {
  left: 14px;
  right: 18px;
  bottom: -4px;
  height: 9px;
  cursor: ns-resize;
}

.resize-edge::after {
  content: '';
  position: absolute;
  border-radius: 999px;
  background: var(--accent);
  opacity: 0;
  transition: opacity 0.14s ease;
}

.resize-edge-e::after,
.resize-edge-w::after {
  top: 50%;
  left: 50%;
  width: 3px;
  height: 32px;
  transform: translate(-50%, -50%);
}

.resize-edge-s::after {
  top: 50%;
  left: 50%;
  width: 36px;
  height: 3px;
  transform: translate(-50%, -50%);
}

.resize-edge.visible::after {
  opacity: 0.28;
}

.resize-edge:hover::after,
.widget-frame.is-resizing .resize-edge:hover::after {
  opacity: 0.9;
}

.resize-corner-se {
  position: absolute;
  right: 1px;
  bottom: 1px;
  width: 18px;
  height: 18px;
  z-index: 7;
  cursor: nwse-resize;
  display: inline-flex;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 4px;
  opacity: 0;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  transition: opacity 0.14s ease;
}

.widget-frame:hover .resize-corner-se,
.resize-corner-se.visible,
.resize-corner-se:hover,
.widget-frame.is-resizing .resize-corner-se {
  opacity: 1;
}

.corner-grip {
  width: 9px;
  height: 9px;
  border-right: 2px solid var(--border-strong);
  border-bottom: 2px solid var(--border-strong);
  border-bottom-right-radius: 2px;
  transition: border-color 0.14s ease;
}

.resize-corner-se:hover .corner-grip,
.widget-frame.is-resizing .corner-grip {
  border-color: var(--accent);
}

@media (prefers-reduced-motion: reduce) {
  .widget-frame,
  .drag-handle,
  .resize-edge::after,
  .resize-corner-se {
    transition: none;
  }
}
</style>
