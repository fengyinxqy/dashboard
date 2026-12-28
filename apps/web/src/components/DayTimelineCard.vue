<script setup lang="ts">
import type { Event } from '@dashboard/shared';
import { CalendarClock, Link2, Plus } from 'lucide-vue-next';
import { NButton } from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import TimelineDragOverlay from '@/components/TimelineDragOverlay.vue';
import { useTimelineDragSelect } from '@/composables/useTimelineDragSelect';
import {
  type TimelineEventDragResult,
  useTimelineEventDrag,
} from '@/composables/useTimelineEventDrag';
import { formatLocalDate, isPastDate, minutesToTime, pad2 } from '@/utils/date';
import { isPastEvent } from '@/utils/eventEdit';
import {
  computeTimelineOverlapLayout,
  type PositionedTimelineEvent,
} from '@/utils/timelineLayout';

const props = defineProps<{
  date: string;
  events: Event[];
  embedded?: boolean;
  savingEventIds?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  'create-at': [startTime: string, endTime: string];
  'edit-event': [event: Event];
  'move-event': [payload: { event: Event; startTime: string; endTime: string }];
  'drop-task': [payload: { taskId: string; title: string; startTime: string; endTime: string }];
}>();

const START_HOUR = 8;
const END_HOUR = 22;
const HOUR_HEIGHT = 52;
const MIN_EVENT_HEIGHT = 24;

const timelineScrollRef = ref<HTMLElement | null>(null);
const timelineCanvasRef = ref<HTMLElement | null>(null);
const hoveredHour = ref<number | null>(null);
const taskDropPreview = ref<{ topPx: number; startTime: string } | null>(null);
const nowTick = ref(Date.now());
let clockTimer: number | null = null;

function computeDropMinutes(clientY: number): number {
  const el = timelineCanvasRef.value;
  if (!el) return START_HOUR * 60;
  const rect = el.getBoundingClientRect();
  const offsetY = Math.max(0, Math.min(rect.height, clientY - rect.top));
  const rawMinutes = START_HOUR * 60 + (offsetY / HOUR_HEIGHT) * 60;
  const snapped = Math.round(rawMinutes / 15) * 15;
  return Math.max(START_HOUR * 60, Math.min((END_HOUR + 1) * 60 - 15, snapped));
}

function handleTaskDragOver(e: DragEvent): void {
  if (isPastDay.value) return;
  const types = e.dataTransfer?.types ?? [];
  if (!Array.from(types).includes('application/x-dashboard-task')) return;
  e.preventDefault();
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = 'copy';
  }
  const mins = computeDropMinutes(e.clientY);
  taskDropPreview.value = {
    topPx: ((mins - START_HOUR * 60) / 60) * HOUR_HEIGHT,
    startTime: minutesToTime(mins),
  };
}

function handleTaskDragLeave(e: DragEvent): void {
  const el = timelineCanvasRef.value;
  if (el && e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
  taskDropPreview.value = null;
}

function handleTaskDrop(e: DragEvent): void {
  taskDropPreview.value = null;
  if (isPastDay.value) return;
  const raw = e.dataTransfer?.getData('application/x-dashboard-task');
  if (!raw) return;
  e.preventDefault();
  try {
    const parsed = JSON.parse(raw) as {
      taskId?: string;
      title?: string;
      estimatedMinutes?: number | null;
    };
    if (!parsed.taskId || !parsed.title) return;
    const startMins = computeDropMinutes(e.clientY);
    const duration =
      typeof parsed.estimatedMinutes === 'number' && parsed.estimatedMinutes >= 5
        ? Math.min(480, Math.round(parsed.estimatedMinutes))
        : 30;
    const endMins = Math.min(23 * 60 + 55, startMins + duration);
    emit('drop-task', {
      taskId: parsed.taskId,
      title: parsed.title,
      startTime: minutesToTime(startMins),
      endTime: minutesToTime(endMins),
    });
  } catch {
    // ignore malformed drag payload
  }
}

const todayStr = computed(() => formatLocalDate(new Date(nowTick.value)));
const isPastDay = computed(() => isPastDate(props.date, todayStr.value));

const {
  selection: dragSelection,
  isDragging: isSelectDragging,
  handleColumnPointerDown,
  shouldIgnoreClick: shouldIgnoreSelectClick,
  cancelDrag: cancelSelectDrag,
} = useTimelineDragSelect({
  startHour: START_HOUR,
  endHour: END_HOUR,
  hourHeight: HOUR_HEIGHT,
  stepMinutes: 15,
  scrollContainer: timelineScrollRef,
  isDateDisabled: (date) => isPastDate(date),
  onSelect: ({ date, startTime, endTime }) => {
    if (isPastDate(date)) return;
    emit('create-at', startTime, endTime);
  },
});

const {
  activeDrag: activeEventDrag,
  isDragging: isEventDragging,
  handleEventPointerDown,
  shouldIgnoreClick: shouldIgnoreEventClick,
  cancelDrag: cancelEventDrag,
} = useTimelineEventDrag({
  startHour: START_HOUR,
  endHour: END_HOUR,
  hourHeight: HOUR_HEIGHT,
  minHeightPx: MIN_EVENT_HEIGHT,
  stepMinutes: 15,
  scrollContainer: timelineScrollRef,
  isEventDisabled: (ev) => Boolean(props.savingEventIds?.has(ev.id)) || isPastEvent(ev),
  onDrop: (result: TimelineEventDragResult) => {
    if (!result.changed || isPastEvent(result.event)) return;
    emit('move-event', {
      event: result.event,
      startTime: result.startTime,
      endTime: result.endTime,
    });
  },
});

const isAnyDragging = computed(() => isSelectDragging.value || isEventDragging.value);

const dragAnnouncement = computed(() => {
  if (activeEventDrag.value) {
    return `正在调整「${activeEventDrag.value.event.title}」至 ${activeEventDrag.value.startTime} 至 ${activeEventDrag.value.endTime}，时长 ${activeEventDrag.value.durationLabel}`;
  }
  if (dragSelection.value) {
    return `已选择 ${dragSelection.value.startTime} 至 ${dragSelection.value.endTime}，时长 ${dragSelection.value.durationLabel}`;
  }
  return '';
});

watch(
  () => props.date,
  () => {
    cancelSelectDrag();
    cancelEventDrag();
    hoveredHour.value = null;
  },
);

const hours = computed(() =>
  Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i),
);

const allDayEvents = computed(() => props.events.filter((e) => e.all_day));
const timedEvents = computed(() =>
  props.events.filter((e) => !e.all_day && e.start_time && e.end_time),
);

const positionedEvents = computed(() =>
  computeTimelineOverlapLayout(timedEvents.value, {
    startHour: START_HOUR,
    endHour: END_HOUR,
    hourHeight: HOUR_HEIGHT,
    minHeightPx: MIN_EVENT_HEIGHT,
    insetLeftPx: 48,
    insetRightPx: 2,
    columnGapPx: 4,
  }),
);

function isEventBeingDragged(eventId: string): boolean {
  return activeEventDrag.value?.event.id === eventId;
}

function displayEventStartTime(item: PositionedTimelineEvent): string {
  if (isEventBeingDragged(item.event.id) && activeEventDrag.value) {
    return activeEventDrag.value.startTime;
  }
  return item.event.start_time ?? '';
}

function displayEventEndTime(item: PositionedTimelineEvent): string {
  if (isEventBeingDragged(item.event.id) && activeEventDrag.value) {
    return activeEventDrag.value.endTime;
  }
  return item.event.end_time ?? '';
}

function effectiveEventHeight(item: PositionedTimelineEvent): number {
  if (isEventBeingDragged(item.event.id) && activeEventDrag.value) {
    return activeEventDrag.value.heightPx;
  }
  return item.heightPx;
}

const dragGhostStyle = computed<Record<string, string> | null>(() => {
  const drag = activeEventDrag.value;
  if (!drag) return null;
  const item = positionedEvents.value.find((p) => p.event.id === drag.event.id);
  return {
    top: `${drag.originalTopPx}px`,
    height: `${drag.originalHeightPx}px`,
    left: item?.leftCss ?? '48px',
    width: item?.widthCss ?? 'calc(100% - 50px)',
    '--ev-color': drag.event.color || '#0F766E',
  };
});

const nowInfo = computed<{ top: number; label: string } | null>(() => {
  const now = new Date(nowTick.value);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const minStart = START_HOUR * 60;
  const maxEnd = (END_HOUR + 1) * 60;
  if (minutes < minStart || minutes > maxEnd) return null;
  return {
    top: ((minutes - minStart) / 60) * HOUR_HEIGHT,
    label: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
  };
});

function isHourLabelNearNow(hour: number): boolean {
  if (!nowInfo.value) return false;
  const hourTop = (hour - START_HOUR) * HOUR_HEIGHT;
  return Math.abs(nowInfo.value.top - hourTop) < 13;
}

function eventStyle(item: PositionedTimelineEvent): Record<string, string> {
  const draggingThis = isEventBeingDragged(item.event.id) ? activeEventDrag.value : null;
  const top = draggingThis ? draggingThis.topPx : item.topPx;
  const height = draggingThis ? draggingThis.heightPx : item.heightPx;
  return {
    top: `${top}px`,
    height: `${height}px`,
    left: item.leftCss,
    width: item.widthCss,
    '--ev-color': item.event.color || '#0F766E',
  };
}

function formatHoverRange(hour: number): string {
  return `${pad2(hour)}:00–${pad2(Math.min(23, hour + 1))}:00`;
}

function handleQuickCreate(): void {
  if (isPastDate(props.date)) return;
  emit('create-at', '09:00', '10:00');
}

function handleSlotClick(hour: number): void {
  if (shouldIgnoreSelectClick() || shouldIgnoreEventClick()) return;
  if (isPastDate(props.date)) return;
  const start = `${pad2(hour)}:00`;
  const end = `${pad2(Math.min(23, hour + 1))}:00`;
  emit('create-at', start, end);
}

function handleEventClick(ev: Event): void {
  if (shouldIgnoreEventClick()) return;
  emit('edit-event', ev);
}

onMounted(() => {
  clockTimer = window.setInterval(() => {
    nowTick.value = Date.now();
  }, 30_000);
});

onUnmounted(() => {
  if (clockTimer !== null) window.clearInterval(clockTimer);
});
</script>

<template>
  <component
    :is="embedded ? 'div' : 'section'"
    :class="embedded ? 'timeline-embedded' : 'surface-card timeline-card'"
  >
    <div v-if="!embedded" class="section-header">
      <h2 class="section-title">
        <CalendarClock :size="15" aria-hidden="true" />
        今日日程时间线
      </h2>
      <div class="header-actions">
        <NButton size="tiny" quaternary :disabled="isPastDay" @click="handleQuickCreate">
          <template #icon><Plus :size="13" aria-hidden="true" /></template>
          排期
        </NButton>
        <RouterLink to="/calendar" class="more-link">周视图 →</RouterLink>
      </div>
    </div>

    <div v-if="allDayEvents.length > 0" class="allday-strip">
      <button
        v-for="ev in allDayEvents"
        :key="ev.id"
        type="button"
        class="allday-chip"
        :style="{ '--ev-color': ev.color || '#0F766E' }"
        :title="
          isPastEvent(ev, todayStr)
            ? `全天 · ${ev.title}（历史日程，点击编辑备注或色标）`
            : `全天 · ${ev.title}（点击编辑）`
        "
        @click="emit('edit-event', ev)"
      >
        <span class="chip-dot" />
        <span>全天 · {{ ev.title }}</span>
      </button>
    </div>

    <div
      ref="timelineScrollRef"
      class="timeline-scroll"
      :class="{ 'is-dragging': isSelectDragging, 'is-event-dragging': isEventDragging }"
      @mouseleave="hoveredHour = null"
    >
      <div
        ref="timelineCanvasRef"
        data-timeline-column
        data-no-drag
        class="timeline-canvas"
        :class="{ 'is-past': isPastDay, 'is-drop-target': Boolean(taskDropPreview) }"
        :style="{ height: `${hours.length * HOUR_HEIGHT}px` }"
        @pointerdown="handleColumnPointerDown($event, props.date)"
        @dragover="handleTaskDragOver"
        @dragleave="handleTaskDragLeave"
        @drop="handleTaskDrop"
      >
        <div
          v-for="hour in hours"
          :key="hour"
          class="hour-row"
          :style="{ height: `${HOUR_HEIGHT}px` }"
          @mouseenter="!isPastDay && !isAnyDragging && (hoveredHour = hour)"
          @click="handleSlotClick(hour)"
        >
          <span
            class="hour-label tabular-nums"
            :class="{ 'is-suppressed': isHourLabelNearNow(hour) }"
          >
            {{ pad2(hour) }}:00
          </span>
          <div class="hour-line">
            <span
              v-if="hoveredHour === hour && !isPastDay && !isAnyDragging"
              class="slot-hover-hint tabular-nums"
            >
              + {{ formatHoverRange(hour) }} 点击或拖选排期
            </span>
          </div>
        </div>

        <div
          v-if="nowInfo !== null"
          class="now-line"
          :style="{ top: `${nowInfo.top}px` }"
        >
          <span class="now-pill tabular-nums">{{ nowInfo.label }}</span>
        </div>

        <div
          v-if="taskDropPreview"
          class="task-drop-line"
          :style="{ top: `${taskDropPreview.topPx}px` }"
          aria-hidden="true"
        >
          <span class="task-drop-pill tabular-nums">放入 {{ taskDropPreview.startTime }}</span>
        </div>

        <TimelineDragOverlay
          v-if="dragSelection"
          :selection="dragSelection"
          layout="inline"
          style="--drag-inset-left: 48px; --drag-inset-right: 2px"
        />

        <div
          v-if="dragGhostStyle"
          class="event-drag-ghost"
          :style="dragGhostStyle"
          aria-hidden="true"
        />

        <button
          v-for="item in positionedEvents"
          :key="item.event.id"
          type="button"
          class="event-block"
          :data-event-id="item.event.id"
          :data-overlap-col="item.column"
          :data-overlap-total="item.totalColumns"
          :class="{
            'is-overlapped': item.isOverlapped,
            'is-dense': item.totalColumns >= 3,
            'is-stacked': item.isOverlapped && effectiveEventHeight(item) >= 34,
            'is-tall-stacked': item.isOverlapped && effectiveEventHeight(item) >= 54,
            'is-dragging-source': isEventBeingDragged(item.event.id),
            'is-saving': Boolean(savingEventIds?.has(item.event.id)),
            'is-past-event': isPastEvent(item.event, todayStr),
          }"
          :style="eventStyle(item)"
          :title="
            isPastEvent(item.event, todayStr)
              ? `${item.event.start_time}–${item.event.end_time} ${item.event.title}（历史日程，点击编辑备注或色标）`
              : `${item.event.start_time}–${item.event.end_time} ${item.event.title}（上下拖动调整时间，点击编辑）`
          "
          @mouseenter="hoveredHour = null"
          @pointerdown.stop="handleEventPointerDown($event, item.event)"
          @click.stop="handleEventClick(item.event)"
        >
          <span
            v-if="isEventBeingDragged(item.event.id) && activeEventDrag && activeEventDrag.heightPx < 30"
            class="event-drag-pill tabular-nums"
            :class="{ 'is-below': activeEventDrag.topPx < 26 }"
            aria-hidden="true"
          >
            {{ activeEventDrag.startTime }}–{{ activeEventDrag.endTime }}
          </span>
          <span class="event-meta">
            <span class="event-time tabular-nums">
              <span class="event-time-start">{{ displayEventStartTime(item) }}</span><span class="event-time-end">–{{ displayEventEndTime(item) }}</span>
            </span>
            <Link2 v-if="item.event.task_id" :size="10" class="event-link-icon" aria-hidden="true" />
          </span>
          <span class="event-title">{{ item.event.title }}</span>
        </button>
      </div>
    </div>

    <div v-if="events.length === 0" class="empty-hint">
      {{ isPastDay ? '历史日期仅支持查看已有日程' : '点击或按住竖向拖动空白处，快速安排今日时间块' }}
    </div>
    <div class="sr-only" aria-live="polite">{{ dragAnnouncement }}</div>
  </component>
</template>

<style scoped>
.timeline-card {
  padding: var(--card-pad-y) var(--card-pad-x);
}

.timeline-embedded {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.timeline-embedded .timeline-scroll {
  flex: 1;
  min-height: 180px;
  max-height: none;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.more-link {
  font-size: 12px;
  color: var(--text-muted);
  transition: color 0.14s ease;
}

.more-link:hover {
  color: var(--accent);
}

.allday-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.allday-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--ev-color) 25%, var(--border-subtle));
  background: color-mix(in srgb, var(--ev-color) 10%, var(--bg-surface));
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.chip-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ev-color);
}

.timeline-scroll {
  max-height: 292px;
  overflow-y: auto;
  padding-top: 8px;
  padding-right: 4px;
}

.timeline-canvas {
  position: relative;
  -webkit-user-select: none;
  user-select: none;
}

.hour-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}

.hour-label {
  width: 38px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  transform: translateY(-6px);
  flex-shrink: 0;
  transition: opacity 0.12s ease;
}

.hour-label.is-suppressed {
  opacity: 0;
}

.hour-line {
  position: relative;
  flex: 1;
  height: 100%;
  border-top: 1px solid color-mix(in srgb, var(--border-subtle) 75%, transparent);
  display: flex;
  align-items: center;
  padding: 0 8px;
  border-radius: 5px;
  transition: background-color 0.12s ease;
}

.hour-row:hover .hour-line {
  background: var(--accent-soft);
}

.slot-hover-hint {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.timeline-canvas.is-past {
  background: color-mix(in srgb, var(--bg-canvas) 65%, transparent);
}

.timeline-canvas.is-past .hour-row {
  cursor: default;
}

.timeline-canvas.is-past .hour-row:hover .hour-line {
  background: transparent;
}

.timeline-scroll.is-dragging,
.timeline-scroll.is-event-dragging {
  -webkit-user-select: none;
  user-select: none;
}

.timeline-scroll.is-dragging {
  cursor: ns-resize;
}

.timeline-scroll.is-event-dragging {
  cursor: grabbing;
}

.timeline-scroll.is-dragging .timeline-canvas,
.timeline-scroll.is-event-dragging .timeline-canvas {
  touch-action: none;
}

.timeline-scroll.is-dragging .hour-row {
  cursor: ns-resize;
}

.timeline-scroll.is-event-dragging .hour-row {
  cursor: grabbing;
}

.timeline-scroll.is-dragging .hour-row:hover .hour-line,
.timeline-scroll.is-event-dragging .hour-row:hover .hour-line {
  background: transparent;
}

.timeline-scroll.is-dragging .event-block,
.timeline-scroll.is-event-dragging .event-block:not(.is-dragging-source) {
  pointer-events: none;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.now-line {
  position: absolute;
  left: 44px;
  right: 0;
  height: 1.5px;
  background: var(--danger);
  pointer-events: none;
  z-index: 4;
}

.now-pill {
  position: absolute;
  left: -44px;
  top: -8px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--danger);
  color: #ffffff;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
}

.event-drag-ghost {
  position: absolute;
  z-index: 1;
  border-radius: var(--radius-sm);
  border: 1px dashed color-mix(in srgb, var(--ev-color) 55%, var(--border-strong));
  background: color-mix(in srgb, var(--ev-color) 6%, transparent);
  pointer-events: none;
}

.event-block {
  position: absolute;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--ev-color) 28%, var(--border-subtle));
  border-left: 3px solid var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 11%, var(--bg-surface));
  color: var(--text-primary);
  text-align: left;
  cursor: grab;
  overflow: hidden;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    box-shadow 0.14s ease;
}

.event-block:hover {
  border-color: var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 18%, var(--bg-surface));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
  z-index: 4;
}

.event-block.is-overlapped {
  container-type: inline-size;
  padding: 2px 5px;
  gap: 4px;
  border-color: color-mix(in srgb, var(--ev-color) 36%, var(--border-subtle));
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--bg-surface) 85%, transparent),
    0 1px 2px rgba(15, 23, 42, 0.06);
}

.event-block.is-dense {
  padding: 2px 4px;
}

.event-block.is-overlapped .event-time {
  font-size: 9.5px;
  letter-spacing: -0.02em;
}

.event-block.is-overlapped .event-title {
  font-size: 11.5px;
  line-height: 1.25;
}

.event-block.is-stacked {
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 1px;
  padding: 3px 6px;
}

.event-block.is-stacked .event-meta {
  width: 100%;
}

.event-block.is-tall-stacked .event-title {
  white-space: normal;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.event-block.is-dragging-source {
  container-type: normal;
  z-index: 12;
  cursor: grabbing;
  overflow: visible;
  border-color: var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 20%, var(--bg-surface));
  box-shadow: var(--shadow-elevated);
  transition: none;
}

.event-block.is-past-event {
  cursor: pointer;
}

.event-block.is-saving {
  opacity: 0.72;
  cursor: progress;
}

.event-drag-pill {
  position: absolute;
  left: 0;
  bottom: calc(100% + 4px);
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--ev-color);
  color: #ffffff;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
  pointer-events: none;
  z-index: 14;
}

.event-drag-pill.is-below {
  bottom: auto;
  top: calc(100% + 4px);
}

.event-meta {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.event-time {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ev-color);
  flex-shrink: 0;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.event-link-icon {
  color: var(--ev-color);
  opacity: 0.8;
  flex-shrink: 0;
}

@container (max-width: 120px) {
  .event-block.is-overlapped:not(.is-stacked) .event-link-icon {
    display: none;
  }
}

@container (max-width: 102px) {
  .event-block.is-overlapped:not(.is-stacked) .event-time-end {
    display: none;
  }
}

.timeline-canvas.is-drop-target {
  background: var(--accent-soft);
  border-radius: var(--radius-sm);
}

.task-drop-line {
  position: absolute;
  left: 44px;
  right: 0;
  height: 2px;
  background: var(--accent);
  pointer-events: none;
  z-index: 9;
}

.task-drop-pill {
  position: absolute;
  right: 4px;
  top: -10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--accent);
  color: var(--accent-contrast);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
}

.event-title {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  max-width: 100%;
}

.empty-hint {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  text-align: center;
}
</style>
