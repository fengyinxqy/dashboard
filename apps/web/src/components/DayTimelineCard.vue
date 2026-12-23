<script setup lang="ts">
import type { Event } from '@dashboard/shared';
import { CalendarClock, Plus } from 'lucide-vue-next';
import { NButton } from 'naive-ui';
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { pad2, timeToMinutes } from '@/utils/date';

const props = defineProps<{
  date: string;
  events: Event[];
}>();

const emit = defineEmits<{
  'create-at': [startTime: string, endTime: string];
  'edit-event': [event: Event];
}>();

const START_HOUR = 8;
const END_HOUR = 22;
const HOUR_HEIGHT = 36;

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

function handleSlotClick(hour: number): void {
  const start = `${pad2(hour)}:00`;
  const end = `${pad2(Math.min(23, hour + 1))}:00`;
  emit('create-at', start, end);
}
</script>

<template>
  <section class="surface-card timeline-card">
    <div class="section-header">
      <h2 class="section-title">
        <CalendarClock :size="15" />
        今日日程时间线
      </h2>
      <div class="header-actions">
        <NButton size="tiny" quaternary @click="emit('create-at', '09:00', '10:00')">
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

    <div class="timeline-scroll">
      <div class="timeline-canvas" :style="{ height: `${hours.length * HOUR_HEIGHT}px` }">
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
      点击任意整点空白处快速安排今日时间块
    </div>
  </section>
</template>

<style scoped>
.timeline-card {
  padding: 18px 20px;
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
  padding-right: 4px;
}

.timeline-canvas {
  position: relative;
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
