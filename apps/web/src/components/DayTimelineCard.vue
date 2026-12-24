<script setup lang="ts">
import type { Event } from '@dashboard/shared';
import { CalendarClock, Plus } from 'lucide-vue-next';
import { NButton } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import TimelineDragOverlay from '@/components/TimelineDragOverlay.vue';
import { useTimelineDragSelect } from '@/composables/useTimelineDragSelect';
import { isPastDate, pad2, timeToMinutes } from '@/utils/date';

const props = defineProps<{
  date: string;
  events: Event[];
  embedded?: boolean;
}>();

const emit = defineEmits<{
  'create-at': [startTime: string, endTime: string];
  'edit-event': [event: Event];
}>();

const START_HOUR = 8;
const END_HOUR = 22;
const HOUR_HEIGHT = 36;

const timelineScrollRef = ref<HTMLElement | null>(null);
const isPastDay = computed(() => isPastDate(props.date));

const {
  selection: dragSelection,
  isDragging,
  handleColumnPointerDown,
  shouldIgnoreClick,
  cancelDrag,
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

const dragAnnouncement = computed(() =>
  dragSelection.value
    ? `已选择 ${dragSelection.value.startTime} 至 ${dragSelection.value.endTime}，时长 ${dragSelection.value.durationLabel}`
    : '',
);

watch(
  () => props.date,
  () => {
    cancelDrag();
  },
);

const hours = computed(() =>
  Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i),
);

const allDayEvents = computed(() => props.events.filter((e) => e.all_day));
const timedEvents = computed(() =>
  props.events.filter((e) => !e.all_day && e.start_time && e.end_time),
);

const nowMarkerTop = computed<number | null>(() => {
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const minStart = START_HOUR * 60;
  const maxEnd = (END_HOUR + 1) * 60;
  if (minutes < minStart || minutes > maxEnd) return null;
  return ((minutes - minStart) / 60) * HOUR_HEIGHT;
});

function eventStyle(ev: Event): Record<string, string> {
  const startMin = timeToMinutes(ev.start_time ?? '09:00');
  const endMin = timeToMinutes(ev.end_time ?? '10:00');
  const minBase = START_HOUR * 60;
  const maxBase = (END_HOUR + 1) * 60;
  const clampedStart = Math.max(minBase, Math.min(maxBase - 15, startMin));
  const clampedEnd = Math.max(clampedStart + 25, Math.min(maxBase, endMin));
  const top = ((clampedStart - minBase) / 60) * HOUR_HEIGHT;
  const height = Math.max(24, ((clampedEnd - clampedStart) / 60) * HOUR_HEIGHT - 2);
  return {
    top: `${top}px`,
    height: `${height}px`,
    '--ev-color': ev.color || '#2563EB',
  };
}

function handleQuickCreate(): void {
  if (isPastDate(props.date)) return;
  emit('create-at', '09:00', '10:00');
}

function handleSlotClick(hour: number): void {
  if (shouldIgnoreClick()) return;
  if (isPastDate(props.date)) return;
  const start = `${pad2(hour)}:00`;
  const end = `${pad2(Math.min(23, hour + 1))}:00`;
  emit('create-at', start, end);
}
</script>

<template>
  <component
    :is="embedded ? 'div' : 'section'"
    :class="embedded ? 'timeline-embedded' : 'surface-card timeline-card'"
  >
    <div v-if="!embedded" class="section-header">
      <h2 class="section-title">
        <CalendarClock :size="15" />
        今日日程时间线
      </h2>
      <div class="header-actions">
        <NButton size="tiny" quaternary :disabled="isPastDay" @click="handleQuickCreate">
          <template #icon><Plus :size="13" /></template>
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
        :style="{ '--ev-color': ev.color || '#2563EB' }"
        @click="emit('edit-event', ev)"
      >
        <span class="chip-dot" />
        <span>全天 · {{ ev.title }}</span>
      </button>
    </div>

    <div
      ref="timelineScrollRef"
      class="timeline-scroll"
      :class="{ 'is-dragging': isDragging }"
    >
      <div
        class="timeline-canvas"
        :class="{ 'is-past': isPastDay }"
        :style="{ height: `${hours.length * HOUR_HEIGHT}px` }"
        @pointerdown="handleColumnPointerDown($event, props.date)"
      >
        <div
          v-for="hour in hours"
          :key="hour"
          class="hour-row"
          :style="{ height: `${HOUR_HEIGHT}px` }"
          @click="handleSlotClick(hour)"
        >
          <span class="hour-label tabular-nums">{{ pad2(hour) }}:00</span>
          <div class="hour-line" />
        </div>

        <div
          v-if="nowMarkerTop !== null"
          class="now-line"
          :style="{ top: `${nowMarkerTop}px` }"
        >
          <span class="now-dot" />
        </div>

        <TimelineDragOverlay
          v-if="dragSelection"
          :selection="dragSelection"
          layout="inline"
          style="--drag-inset-left: 50px; --drag-inset-right: 2px"
        />

        <button
          v-for="ev in timedEvents"
          :key="ev.id"
          type="button"
          class="event-block"
          :style="eventStyle(ev)"
          @click.stop="emit('edit-event', ev)"
        >
          <span class="event-time tabular-nums">{{ ev.start_time }}–{{ ev.end_time }}</span>
          <span class="event-title">{{ ev.title }}</span>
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
  padding: 18px 20px;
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
  margin-bottom: 10px;
}

.allday-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 12px;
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
  padding-top: 6px;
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
  border-radius: 4px;
}

.hour-row:hover .hour-line {
  background: var(--bg-hover);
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

.timeline-scroll.is-dragging {
  -webkit-user-select: none;
  user-select: none;
  cursor: ns-resize;
}

.timeline-scroll.is-dragging .timeline-canvas {
  touch-action: none;
}

.timeline-scroll.is-dragging .hour-row {
  cursor: ns-resize;
}

.timeline-scroll.is-dragging .hour-row:hover .hour-line {
  background: transparent;
}

.timeline-scroll.is-dragging .event-block {
  pointer-events: none;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.hour-label {
  width: 40px;
  font-size: 11px;
  color: var(--text-muted);
  transform: translateY(-6px);
  flex-shrink: 0;
}

.hour-line {
  flex: 1;
  height: 100%;
  border-top: 1px dashed var(--border-subtle);
  transition: background-color 0.12s ease;
}

.now-line {
  position: absolute;
  left: 44px;
  right: 0;
  height: 1.5px;
  background: var(--danger);
  pointer-events: none;
  z-index: 3;
}

.now-dot {
  position: absolute;
  left: -3px;
  top: -3px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--danger);
}

.event-block {
  position: absolute;
  left: 50px;
  right: 2px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--ev-color);
  background: var(--bg-surface);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.event-block:hover {
  border-color: var(--ev-color);
  background: var(--bg-subtle);
}

.event-time {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.event-title {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.empty-hint {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
}
</style>
