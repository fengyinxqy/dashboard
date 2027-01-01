<script setup lang="ts">
import type { CountdownWithDays, Event, Task } from '@dashboard/shared';
import {
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  Pencil,
  Pin,
  Plus,
  Trash2,
} from 'lucide-vue-next';
import { NButton, NEmpty, NPopconfirm, NSkeleton, NTooltip, useMessage } from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@/api/endpoints';
import CountdownModal from '@/components/CountdownModal.vue';
import EventModal from '@/components/EventModal.vue';
import TimelineDragOverlay from '@/components/TimelineDragOverlay.vue';
import { useTimelineDragSelect } from '@/composables/useTimelineDragSelect';
import {
  type TimelineEventDragResult,
  useTimelineEventDrag,
} from '@/composables/useTimelineEventDrag';
import WeeklyPlanModal from '@/modules/goals/WeeklyPlanModal.vue';
import { useDashboardStore } from '@/stores/dashboard';
import {
  addDays,
  formatChineseDateFull,
  formatLocalDate,
  formatShortDate,
  getWeekdayLabel,
  getWeekDates,
  isPastDate,
  pad2,
} from '@/utils/date';
import { isPastEvent } from '@/utils/eventEdit';
import {
  computeTimelineOverlapLayout,
  type PositionedTimelineEvent,
} from '@/utils/timelineLayout';

const route = useRoute();
const message = useMessage();
const dashboardStore = useDashboardStore();

const START_HOUR = 7;
const END_HOUR = 22;
const HOUR_HEIGHT = 48;
const MIN_EVENT_HEIGHT = 22;

const MOBILE_BREAKPOINT_QUERY = '(max-width: 767px)';
const isMobileViewport = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_BREAKPOINT_QUERY).matches
    : false,
);
let mobileMediaQuery: MediaQueryList | null = null;
const hasManualViewChoice = ref(false);

const viewMode = ref<'week' | 'day'>(isMobileViewport.value ? 'day' : 'week');
const anchorDate = ref<string>(
  typeof route.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.query.date)
    ? route.query.date
    : formatLocalDate(),
);

const events = ref<Event[]>([]);
const eventsLoading = ref(false);
const savingEventIds = ref<Set<string>>(new Set());
const dropAnnouncement = ref('');
const countdowns = ref<CountdownWithDays[]>([]);
const countdownsLoading = ref(false);

const eventModalOpen = ref(false);
const weeklyPlanModalOpen = ref(false);

function openWeeklyPlan(): void {
  weeklyPlanModalOpen.value = true;
}

function handleWeeklyPlanChanged(): void {
  void loadEvents();
  void dashboardStore.fetchToday({ silent: true });
}
const editingEvent = ref<Event | null>(null);
const defaultEventDate = ref(formatLocalDate());
const defaultEventStart = ref('09:00');
const defaultEventEnd = ref('10:00');

const countdownModalOpen = ref(false);
const editingCountdown = ref<CountdownWithDays | null>(null);
const gridScrollRef = ref<HTMLElement | null>(null);
const nowTick = ref(Date.now());
let clockTimer: number | null = null;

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
  scrollContainer: gridScrollRef,
  isDateDisabled: (date) => isPastDate(date),
  onSelect: ({ date, startTime, endTime }) => {
    openCreateEventRange(date, startTime, endTime);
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
  scrollContainer: gridScrollRef,
  isEventDisabled: (ev) => savingEventIds.value.has(ev.id) || isPastEvent(ev),
  onDrop: handleEventDrop,
});

const dragAnnouncement = computed(() => {
  if (activeEventDrag.value) {
    return `正在调整「${activeEventDrag.value.event.title}」至 ${activeEventDrag.value.startTime} 至 ${activeEventDrag.value.endTime}，时长 ${activeEventDrag.value.durationLabel}`;
  }
  if (dragSelection.value) {
    return `已选择 ${dragSelection.value.startTime} 至 ${dragSelection.value.endTime}，时长 ${dragSelection.value.durationLabel}`;
  }
  return dropAnnouncement.value;
});

const todayStr = computed(() => formatLocalDate(new Date(nowTick.value)));
const hours = computed(() =>
  Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i),
);

const weekDates = computed(() => getWeekDates(anchorDate.value));

const visibleDates = computed(() =>
  viewMode.value === 'week' ? weekDates.value : [anchorDate.value],
);

const showMobileWeekStrip = computed(
  () => isMobileViewport.value && viewMode.value === 'day',
);

const fetchDates = computed(() =>
  viewMode.value === 'week' || showMobileWeekStrip.value ? weekDates.value : [anchorDate.value],
);

const fetchRangeKey = computed(() => {
  const dates = fetchDates.value;
  return `${dates[0] ?? ''}_${dates[dates.length - 1] ?? ''}`;
});

function setViewMode(mode: 'week' | 'day'): void {
  hasManualViewChoice.value = true;
  viewMode.value = mode;
}

function selectDate(date: string): void {
  anchorDate.value = date;
}

function hasEventsOn(date: string): boolean {
  return events.value.some((e) => e.date === date);
}

function handleMobileMediaChange(ev?: MediaQueryListEvent): void {
  const matches = ev ? ev.matches : Boolean(mobileMediaQuery?.matches);
  isMobileViewport.value = matches;
  if (!hasManualViewChoice.value) {
    viewMode.value = matches ? 'day' : 'week';
  }
}

const rangeLabel = computed(() => {
  const dates = visibleDates.value;
  if (dates.length === 1) {
    return formatChineseDateFull(dates[0]!);
  }
  return `${dates[0]} — ${dates[dates.length - 1]}`;
});

const nowInfo = computed<{ top: number; label: string } | null>(() => {
  const now = new Date(nowTick.value);
  const mins = now.getHours() * 60 + now.getMinutes();
  const minStart = START_HOUR * 60;
  const maxEnd = (END_HOUR + 1) * 60;
  if (mins < minStart || mins > maxEnd) return null;
  return {
    top: ((mins - minStart) / 60) * HOUR_HEIGHT,
    label: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
  };
});

function allDayEventsFor(date: string): Event[] {
  return events.value.filter((e) => e.date === date && e.all_day);
}

const positionedEventsByDate = computed(() => {
  const map = new Map<string, PositionedTimelineEvent[]>();
  for (const date of visibleDates.value) {
    const dayTimed = events.value.filter(
      (e) => e.date === date && !e.all_day && e.start_time && e.end_time,
    );
    map.set(
      date,
      computeTimelineOverlapLayout(dayTimed, {
        startHour: START_HOUR,
        endHour: END_HOUR,
        hourHeight: HOUR_HEIGHT,
        minHeightPx: MIN_EVENT_HEIGHT,
        insetLeftPx: 3,
        insetRightPx: 3,
        columnGapPx: 3,
      }),
    );
  }
  return map;
});

function positionedEventsFor(date: string): PositionedTimelineEvent[] {
  return positionedEventsByDate.value.get(date) ?? [];
}

function isEventBeingDragged(eventId: string): boolean {
  return activeEventDrag.value?.event.id === eventId;
}

function displayEventTime(item: PositionedTimelineEvent): string {
  if (isEventBeingDragged(item.event.id) && activeEventDrag.value) {
    return `${activeEventDrag.value.startTime}–${activeEventDrag.value.endTime}`;
  }
  return `${item.event.start_time}–${item.event.end_time}`;
}

function effectiveEventHeight(item: PositionedTimelineEvent): number {
  if (isEventBeingDragged(item.event.id) && activeEventDrag.value) {
    return activeEventDrag.value.heightPx;
  }
  return item.heightPx;
}

function eventBlockStyle(item: PositionedTimelineEvent): Record<string, string> {
  const draggingThis = isEventBeingDragged(item.event.id) ? activeEventDrag.value : null;
  const top = draggingThis ? draggingThis.topPx : item.topPx;
  const height = draggingThis ? draggingThis.heightPx : item.heightPx;
  return {
    top: `${top}px`,
    height: `${height}px`,
    left: item.leftCss,
    width: item.widthCss,
    '--ev-color': item.event.color || '#2563EB',
  };
}

function dragGhostStyleFor(date: string): Record<string, string> | null {
  const drag = activeEventDrag.value;
  if (!drag || drag.event.date !== date) return null;
  const item = positionedEventsFor(date).find((p) => p.event.id === drag.event.id);
  return {
    top: `${drag.originalTopPx}px`,
    height: `${drag.originalHeightPx}px`,
    left: item?.leftCss ?? '3px',
    width: item?.widthCss ?? 'calc(100% - 6px)',
    '--ev-color': drag.event.color || '#2563EB',
  };
}

function replaceEventInList(updated: Event): void {
  const idx = events.value.findIndex((item) => item.id === updated.id);
  if (idx !== -1) {
    events.value.splice(idx, 1, updated);
  }
}

async function handleEventDrop(result: TimelineEventDragResult): Promise<void> {
  if (!result.changed || isPastEvent(result.event)) return;

  const targetId = result.event.id;
  const prevSnapshot = events.value.find((item) => item.id === targetId);
  if (!prevSnapshot) return;

  const optimistic: Event = {
    ...prevSnapshot,
    start_time: result.startTime,
    end_time: result.endTime,
  };
  replaceEventInList(optimistic);

  const nextSaving = new Set(savingEventIds.value);
  nextSaving.add(targetId);
  savingEventIds.value = nextSaving;

  try {
    const saved = await api.updateEvent(targetId, {
      start_time: result.startTime,
      end_time: result.endTime,
    });
    replaceEventInList(saved);
    dropAnnouncement.value = `已将「${saved.title}」调整至 ${saved.start_time} 至 ${saved.end_time}`;
    message.success(`已调整至 ${saved.start_time}–${saved.end_time}`);
    if (saved.date === todayStr.value) {
      void dashboardStore.fetchToday({ silent: true });
    }
  } catch (err) {
    replaceEventInList(prevSnapshot);
    message.error(err instanceof Error ? err.message : '调整日程时间失败');
  } finally {
    const cleaned = new Set(savingEventIds.value);
    cleaned.delete(targetId);
    savingEventIds.value = cleaned;
  }
}

function countdownText(days: number): string {
  if (days === 0) return '今天';
  if (days > 0) return `剩 ${days} 天`;
  return `已过 ${Math.abs(days)} 天`;
}

async function loadEvents(): Promise<void> {
  eventsLoading.value = true;
  try {
    const dates = fetchDates.value;
    events.value = await api.listEvents({
      from: dates[0],
      to: dates[dates.length - 1],
    });
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载日程失败');
  } finally {
    eventsLoading.value = false;
  }
}

async function loadCountdowns(): Promise<void> {
  countdownsLoading.value = true;
  try {
    countdowns.value = await api.listCountdowns();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载倒计时失败');
  } finally {
    countdownsLoading.value = false;
  }
}

function shiftRange(direction: -1 | 1): void {
  const delta = viewMode.value === 'week' ? 7 * direction : direction;
  anchorDate.value = addDays(anchorDate.value, delta);
}

function jumpToday(): void {
  anchorDate.value = formatLocalDate();
}

function openCreateEventRange(date: string, startTime: string, endTime: string): void {
  if (isPastDate(date)) return;
  editingEvent.value = null;
  defaultEventDate.value = date;
  defaultEventStart.value = startTime;
  defaultEventEnd.value = endTime;
  eventModalOpen.value = true;
}

function openCreateEvent(date: string, hour = 9): void {
  openCreateEventRange(date, `${pad2(hour)}:00`, `${pad2(Math.min(23, hour + 1))}:00`);
}

function handleCreateButtonClick(): void {
  const today = formatLocalDate();
  const targetDate = isPastDate(anchorDate.value, today) ? today : anchorDate.value;
  openCreateEvent(targetDate, 9);
}

function handleSlotClick(date: string, hour: number): void {
  if (shouldIgnoreSelectClick() || shouldIgnoreEventClick()) return;
  if (isPastDate(date)) return;
  openCreateEvent(date, hour);
}

function handleEventClick(ev: Event): void {
  if (shouldIgnoreEventClick()) return;
  openEditEvent(ev);
}

function openEditEvent(ev: Event): void {
  editingEvent.value = ev;
  eventModalOpen.value = true;
}

function handleEventSaved(_event: Event, syncedTask?: Task | null): void {
  void loadEvents();
  if (syncedTask) {
    void dashboardStore.fetchToday({ silent: true });
  }
}

function openCreateCountdown(): void {
  editingCountdown.value = null;
  countdownModalOpen.value = true;
}

function openEditCountdown(cd: CountdownWithDays): void {
  editingCountdown.value = cd;
  countdownModalOpen.value = true;
}

async function toggleCountdownPin(cd: CountdownWithDays): Promise<void> {
  try {
    await api.updateCountdown(cd.id, { pinned: !cd.pinned });
    await loadCountdowns();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新置顶状态失败');
  }
}

async function deleteCountdown(id: string): Promise<void> {
  try {
    await api.deleteCountdown(id);
    message.success('倒计时已删除');
    await loadCountdowns();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除倒计时失败');
  }
}

watch([anchorDate, viewMode], () => {
  cancelSelectDrag();
  cancelEventDrag();
});

watch(fetchRangeKey, () => {
  void loadEvents();
});

watch(
  () => route.query.date,
  (d) => {
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      anchorDate.value = d;
    }
  },
);

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mobileMediaQuery = window.matchMedia(MOBILE_BREAKPOINT_QUERY);
    handleMobileMediaChange();
    mobileMediaQuery.addEventListener('change', handleMobileMediaChange);
  }
  void Promise.all([loadEvents(), loadCountdowns()]);
  clockTimer = window.setInterval(() => {
    nowTick.value = Date.now();
  }, 30_000);
});

onUnmounted(() => {
  mobileMediaQuery?.removeEventListener('change', handleMobileMediaChange);
  if (clockTimer !== null) window.clearInterval(clockTimer);
});
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h1 class="page-title">日程时间线</h1>
        <p class="page-subtitle">按日 / 周点击或竖向拖选排期，上下拖动日程可快速调整时间，并管理重要节点倒计时。</p>
      </div>
      <div class="header-btns">
        <NButton secondary @click="openWeeklyPlan">
          <template #icon><CalendarRange :size="15" /></template>
          周一规划
        </NButton>
        <NButton secondary @click="openCreateCountdown">
          <template #icon><Hourglass :size="15" /></template>
          新建倒计时
        </NButton>
        <NButton type="primary" @click="handleCreateButtonClick">
          <template #icon><Plus :size="15" /></template>
          新建日程
        </NButton>
      </div>
    </div>

    <div class="calendar-layout">
      <!-- Timeline Panel -->
      <section class="surface-card schedule-card">
        <div class="schedule-toolbar">
          <div class="nav-group">
            <NButton
              size="small"
              quaternary
              :aria-label="viewMode === 'week' ? '上一周' : '上一天'"
              @click="shiftRange(-1)"
            >
              <template #icon><ChevronLeft :size="16" aria-hidden="true" /></template>
            </NButton>
            <NButton size="small" secondary @click="jumpToday">今天</NButton>
            <NButton
              size="small"
              quaternary
              :aria-label="viewMode === 'week' ? '下一周' : '下一天'"
              @click="shiftRange(1)"
            >
              <template #icon><ChevronRight :size="16" aria-hidden="true" /></template>
            </NButton>
            <span class="range-title tabular-nums">{{ rangeLabel }}</span>
          </div>

          <div class="segmented-control view-switcher" role="tablist" aria-label="日程视图切换">
            <button
              type="button"
              role="tab"
              :aria-selected="viewMode === 'day'"
              class="segmented-btn"
              :class="{ active: viewMode === 'day' }"
              @click="setViewMode('day')"
            >
              日视图
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="viewMode === 'week'"
              class="segmented-btn"
              :class="{ active: viewMode === 'week' }"
              @click="setViewMode('week')"
            >
              周视图
            </button>
          </div>
        </div>

        <div
          v-if="showMobileWeekStrip"
          class="mobile-week-strip"
          role="tablist"
          aria-label="选择本周日期"
        >
          <button
            v-for="date in weekDates"
            :key="`strip-${date}`"
            type="button"
            role="tab"
            :aria-selected="date === anchorDate"
            class="week-strip-btn"
            :class="{
              active: date === anchorDate,
              today: date === todayStr,
              'is-past': isPastDate(date, todayStr),
            }"
            @click="selectDate(date)"
          >
            <span class="strip-wk">{{ getWeekdayLabel(date).replace('周', '') }}</span>
            <span class="strip-day tabular-nums">{{ Number(date.slice(8, 10)) }}</span>
            <span class="strip-dot" :class="{ visible: hasEventsOn(date) }" aria-hidden="true" />
          </button>
        </div>

        <NSkeleton v-if="eventsLoading && events.length === 0" text :repeat="8" />

        <div
          v-else
          ref="gridScrollRef"
          tabindex="0"
          role="region"
          aria-label="日程时间线网格"
          class="grid-scroll"
          :class="{ 'is-dragging': isSelectDragging, 'is-event-dragging': isEventDragging }"
        >
          <div class="grid-inner" :class="{ 'is-day': viewMode === 'day' }">
            <!-- Day Header Row -->
            <div v-if="!showMobileWeekStrip" class="grid-header">
              <div class="time-gutter-head" />
              <div
                v-for="date in visibleDates"
                :key="date"
                class="day-head"
                :class="{ today: date === todayStr, 'is-past': isPastDate(date, todayStr) }"
              >
                <span class="day-wk">{{ getWeekdayLabel(date) }}</span>
                <span class="day-date tabular-nums">{{ formatShortDate(date) }}</span>
              </div>
            </div>

            <!-- All-day Row -->
            <div class="allday-row">
              <div class="time-gutter-allday">全天</div>
              <div
                v-for="date in visibleDates"
                :key="`allday-${date}`"
                class="allday-cell"
              >
                <button
                  v-for="ev in allDayEventsFor(date)"
                  :key="ev.id"
                  type="button"
                  class="allday-pill"
                  :style="{ '--ev-color': ev.color || '#2563EB' }"
                  :title="
                    isPastEvent(ev, todayStr)
                      ? `全天 · ${ev.title}（历史日程，点击编辑备注或色标）`
                      : `全天 · ${ev.title}（点击编辑）`
                  "
                  @click="openEditEvent(ev)"
                >
                  {{ ev.title }}
                </button>
              </div>
            </div>

            <!-- Timed Grid -->
            <div class="timed-body">
              <div class="time-gutter" :style="{ height: `${hours.length * HOUR_HEIGHT}px` }">
                <div
                  v-for="hour in hours"
                  :key="hour"
                  class="gutter-label tabular-nums"
                  :style="{ height: `${HOUR_HEIGHT}px` }"
                >
                  {{ pad2(hour) }}:00
                </div>
              </div>

              <div
                v-for="(date, colIdx) in visibleDates"
                :key="`col-${date}`"
                data-timeline-column
                class="day-column"
                :class="{ today: date === todayStr, 'is-past': isPastDate(date, todayStr) }"
                :style="{ height: `${hours.length * HOUR_HEIGHT}px` }"
                @pointerdown="handleColumnPointerDown($event, date)"
              >
                <div
                  v-for="hour in hours"
                  :key="hour"
                  class="hour-slot"
                  :style="{ height: `${HOUR_HEIGHT}px` }"
                  @click="handleSlotClick(date, hour)"
                />

                <div
                  v-if="date === todayStr && nowInfo !== null"
                  class="now-indicator"
                  :style="{ top: `${nowInfo.top}px` }"
                >
                  <span class="now-pill tabular-nums">{{ nowInfo.label }}</span>
                </div>

                <TimelineDragOverlay
                  v-if="dragSelection && dragSelection.date === date"
                  :selection="dragSelection"
                  :align-right="visibleDates.length > 1 && colIdx === visibleDates.length - 1"
                />

                <div
                  v-if="dragGhostStyleFor(date)"
                  class="ev-drag-ghost"
                  :style="dragGhostStyleFor(date)!"
                  aria-hidden="true"
                />

                <button
                  v-for="item in positionedEventsFor(date)"
                  :key="item.event.id"
                  type="button"
                  class="ev-block"
                  :data-event-id="item.event.id"
                  :data-overlap-col="item.column"
                  :data-overlap-total="item.totalColumns"
                  :class="{
                    'is-overlapped': item.isOverlapped,
                    'is-dense': item.totalColumns >= 3,
                    'is-compact': effectiveEventHeight(item) < 42,
                    'is-dragging-source': isEventBeingDragged(item.event.id),
                    'is-saving': savingEventIds.has(item.event.id),
                    'is-past-event': isPastEvent(item.event, todayStr),
                  }"
                  :style="eventBlockStyle(item)"
                  :title="
                    isPastEvent(item.event, todayStr)
                      ? `${item.event.start_time}–${item.event.end_time} ${item.event.title}（历史日程，点击编辑备注或色标）`
                      : `${item.event.start_time}–${item.event.end_time} ${item.event.title}（上下拖动调整时间，点击编辑）`
                  "
                  @pointerdown.stop="handleEventPointerDown($event, item.event)"
                  @click.stop="handleEventClick(item.event)"
                >
                  <span
                    v-if="isEventBeingDragged(item.event.id) && activeEventDrag && activeEventDrag.heightPx < 40"
                    class="ev-drag-pill tabular-nums"
                    :class="{
                      'is-below': activeEventDrag.topPx < 28,
                      'is-right': visibleDates.length > 1 && colIdx === visibleDates.length - 1,
                    }"
                    aria-hidden="true"
                  >
                    {{ activeEventDrag.startTime }}–{{ activeEventDrag.endTime }}
                  </span>
                  <div class="ev-time tabular-nums">{{ displayEventTime(item) }}</div>
                  <div class="ev-name">{{ item.event.title }}</div>
                </button>
              </div>
            </div>
          </div>
        </div>
        <div class="sr-only" aria-live="polite">{{ dragAnnouncement }}</div>
      </section>

      <!-- Countdowns Sidebar -->
      <aside class="surface-card countdown-panel">
        <div class="section-header">
          <h2 class="section-title">
            <Hourglass :size="15" />
            重要节点倒计时
          </h2>
          <NButton size="tiny" quaternary @click="openCreateCountdown">
            <template #icon><Plus :size="13" /></template>
            添加
          </NButton>
        </div>

        <NSkeleton v-if="countdownsLoading && countdowns.length === 0" text :repeat="4" />

        <div v-else-if="countdowns.length > 0" class="cd-list">
          <div v-for="cd in countdowns" :key="cd.id" class="cd-card">
            <div class="cd-main">
              <div class="cd-title-row">
                <span class="cd-title">{{ cd.title }}</span>
                <span
                  class="cd-days tabular-nums"
                  :class="{
                    urgent: cd.days_remaining >= 0 && cd.days_remaining <= 3,
                    passed: cd.days_remaining < 0,
                  }"
                >
                  {{ countdownText(cd.days_remaining) }}
                </span>
              </div>
              <div class="cd-date tabular-nums">目标日期：{{ cd.target_date }}</div>
            </div>

            <div class="cd-ops">
              <NTooltip trigger="hover">
                <template #trigger>
                  <button
                    type="button"
                    class="icon-btn"
                    :class="{ pinned: cd.pinned }"
                    :aria-label="cd.pinned ? '取消置顶到首页' : '置顶到今日工作台'"
                    :aria-pressed="cd.pinned"
                    @click="toggleCountdownPin(cd)"
                  >
                    <Pin :size="13" aria-hidden="true" />
                  </button>
                </template>
                {{ cd.pinned ? '取消置顶到首页' : '置顶到今日工作台' }}
              </NTooltip>
              <button
                type="button"
                class="icon-btn"
                title="编辑"
                aria-label="编辑倒计时"
                @click="openEditCountdown(cd)"
              >
                <Pencil :size="13" aria-hidden="true" />
              </button>
              <NPopconfirm @positive-click="deleteCountdown(cd.id)">
                <template #trigger>
                  <button type="button" class="icon-btn danger" title="删除" aria-label="删除倒计时">
                    <Trash2 :size="13" aria-hidden="true" />
                  </button>
                </template>
                确认删除这个倒计时吗？
              </NPopconfirm>
            </div>
          </div>
        </div>

        <div v-else style="padding: 24px 0">
          <NEmpty size="small" description="暂无倒计时节点">
            <template #extra>
              <NButton size="tiny" secondary @click="openCreateCountdown">添加一个节点</NButton>
            </template>
          </NEmpty>
        </div>
      </aside>
    </div>

    <EventModal
      v-model:show="eventModalOpen"
      :event="editingEvent"
      :existing-events="events"
      :default-date="defaultEventDate"
      :default-start-time="defaultEventStart"
      :default-end-time="defaultEventEnd"
      @saved="handleEventSaved"
      @deleted="loadEvents"
    />

    <CountdownModal
      v-model:show="countdownModalOpen"
      :countdown="editingCountdown"
      @saved="loadCountdowns"
    />

    <WeeklyPlanModal
      v-model:show="weeklyPlanModalOpen"
      @changed="handleWeeklyPlanChanged"
    />
  </div>
</template>

<style scoped>
.header-btns {
  display: flex;
  gap: 8px;
}

.calendar-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 292px;
  gap: var(--section-gap);
  align-items: start;
}

.schedule-card,
.countdown-panel {
  padding: var(--card-pad-y) var(--card-pad-x);
  min-width: 0;
}

.schedule-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.nav-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.range-title {
  margin-left: 6px;
  font-size: 13.5px;
  font-weight: 600;
  overflow-wrap: break-word;
}

.mobile-week-strip {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 10px;
  padding: 6px 4px;
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.week-strip-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 48px;
  padding: 5px 2px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.week-strip-btn.is-past {
  color: var(--text-muted);
}

.week-strip-btn.today {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}

.week-strip-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-contrast);
}

.strip-wk {
  font-size: 10.5px;
  line-height: 1.2;
  opacity: 0.78;
}

.strip-day {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
}

.strip-dot {
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: transparent;
}

.strip-dot.visible {
  background: var(--accent);
}

.week-strip-btn.active .strip-dot.visible {
  background: var(--accent-contrast);
}

.grid-scroll {
  overflow-x: auto;
  max-height: calc(100dvh - 220px);
  overflow-y: auto;
  overscroll-behavior-x: contain;
}

.grid-inner {
  min-width: 680px;
}

.grid-inner.is-day {
  min-width: 0;
  width: 100%;
}

.grid-header {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}

.time-gutter-head,
.time-gutter-allday,
.time-gutter {
  width: 52px;
  flex-shrink: 0;
  position: sticky;
  inset-inline-start: 0;
}

.time-gutter-head {
  z-index: 6;
  background: var(--bg-surface);
}

.time-gutter-allday {
  z-index: 4;
  background: var(--bg-canvas);
}

.time-gutter {
  z-index: 3;
  background: var(--bg-surface);
}

.day-head {
  flex: 1;
  min-width: 0;
  padding: 8px 6px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-left: 1px solid var(--border-subtle);
}

.day-head.today {
  background: var(--accent-soft);
}

.day-wk {
  font-size: 11px;
  color: var(--text-muted);
}

.day-date {
  font-size: 13px;
  font-weight: 600;
}

.day-head.today .day-date {
  color: var(--accent);
}

.day-head.is-past .day-date {
  color: var(--text-muted);
}

.allday-row {
  display: flex;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.time-gutter-allday {
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 4px;
}

.allday-cell {
  flex: 1;
  min-width: 0;
  padding: 5px;
  border-left: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
}

.allday-pill {
  border: none;
  border-left: 3px solid var(--ev-color);
  background: var(--bg-surface);
  color: var(--text-primary);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 11.5px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.timed-body {
  display: flex;
}

.gutter-label {
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
  padding-right: 8px;
  transform: translateY(-7px);
}

.gutter-label:first-child {
  transform: translateY(1px);
}

.day-column {
  flex: 1;
  min-width: 0;
  position: relative;
  border-left: 1px solid var(--border-subtle);
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}

.day-column.today {
  background: color-mix(in srgb, var(--accent-soft) 35%, transparent);
}

.day-column.is-past {
  background: color-mix(in srgb, var(--bg-canvas) 65%, transparent);
}

.day-column.is-past .hour-slot {
  cursor: default;
}

.day-column.is-past .hour-slot:hover {
  background: transparent;
}

.hour-slot {
  border-bottom: 1px solid color-mix(in srgb, var(--border-subtle) 65%, transparent);
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.hour-slot:hover {
  background: var(--accent-soft);
}

.grid-scroll.is-dragging,
.grid-scroll.is-event-dragging {
  -webkit-user-select: none;
  user-select: none;
}

.grid-scroll.is-dragging {
  cursor: ns-resize;
}

.grid-scroll.is-event-dragging {
  cursor: grabbing;
}

.grid-scroll.is-dragging .day-column,
.grid-scroll.is-event-dragging .day-column {
  touch-action: none;
}

.grid-scroll.is-dragging .hour-slot {
  cursor: ns-resize;
}

.grid-scroll.is-event-dragging .hour-slot {
  cursor: grabbing;
}

.grid-scroll.is-dragging .hour-slot:hover,
.grid-scroll.is-event-dragging .hour-slot:hover {
  background: transparent;
}

.grid-scroll.is-dragging .ev-block,
.grid-scroll.is-event-dragging .ev-block:not(.is-dragging-source) {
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

.now-indicator {
  position: absolute;
  left: 0;
  right: 0;
  height: 1.5px;
  background: var(--danger);
  z-index: 4;
  pointer-events: none;
}

.now-pill {
  position: absolute;
  left: 4px;
  top: -8px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--danger);
  color: #ffffff;
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.5;
}

.ev-drag-ghost {
  position: absolute;
  z-index: 1;
  border-radius: var(--radius-sm);
  border: 1px dashed color-mix(in srgb, var(--ev-color) 55%, var(--border-strong));
  background: color-mix(in srgb, var(--ev-color) 6%, transparent);
  pointer-events: none;
}

.ev-block {
  position: absolute;
  z-index: 2;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: stretch;
  gap: 1px;
  border: 1px solid color-mix(in srgb, var(--ev-color) 28%, var(--border-subtle));
  border-left: 3px solid var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 11%, var(--bg-surface));
  color: var(--text-primary);
  border-radius: var(--radius-sm);
  padding: 4px 6px;
  text-align: left;
  cursor: grab;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    box-shadow 0.14s ease;
}

.ev-block:hover {
  border-color: var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 18%, var(--bg-surface));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
  z-index: 4;
}

.ev-block:focus-visible {
  z-index: 5;
}

.ev-block.is-overlapped {
  padding: 3px 4px;
  border-color: color-mix(in srgb, var(--ev-color) 36%, var(--border-subtle));
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--bg-surface) 85%, transparent),
    0 1px 3px rgba(15, 23, 42, 0.06);
}

.ev-block.is-overlapped .ev-time {
  font-size: 9.5px;
  letter-spacing: -0.02em;
}

.ev-block.is-overlapped .ev-name {
  font-size: 11.5px;
  line-height: 1.25;
  white-space: normal;
  word-break: break-word;
  overflow: hidden;
  flex: 1 1 auto;
}

.ev-block.is-overlapped.is-compact {
  padding: 2px 4px;
  flex-direction: row;
  align-items: center;
  gap: 4px;
}

.ev-block.is-overlapped.is-compact .ev-name {
  white-space: nowrap;
  flex: 1 1 auto;
}

.ev-block.is-dense {
  padding: 2px 4px;
}

.ev-block.is-compact:not(.is-overlapped) {
  padding: 2px 6px;
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.ev-block.is-dragging-source {
  z-index: 12;
  cursor: grabbing;
  overflow: visible;
  border-color: var(--ev-color);
  background: color-mix(in srgb, var(--ev-color) 20%, var(--bg-surface));
  box-shadow: var(--shadow-elevated);
  transition: none;
}

.ev-block.is-past-event {
  cursor: pointer;
}

.ev-block.is-saving {
  opacity: 0.72;
  cursor: progress;
}

.ev-drag-pill {
  position: absolute;
  left: 0;
  bottom: calc(100% + 4px);
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--ev-color);
  color: #ffffff;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
  pointer-events: none;
  z-index: 14;
}

.ev-drag-pill.is-below {
  bottom: auto;
  top: calc(100% + 4px);
}

.ev-drag-pill.is-right {
  left: auto;
  right: 0;
}

.ev-time {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--ev-color);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
}

.ev-name {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

/* Countdowns */
.cd-list {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.cd-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.cd-main {
  flex: 1;
  min-width: 0;
}

.cd-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cd-title {
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cd-days {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  flex-shrink: 0;
}

.cd-days.urgent {
  color: var(--warning);
}

.cd-days.passed {
  color: var(--text-muted);
}

.cd-date {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.cd-ops {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-btn.pinned {
  color: var(--accent);
}

.icon-btn.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

@media (max-width: 1080px) {
  .calendar-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .header-btns {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }

  .schedule-card,
  .countdown-panel {
    padding: 12px;
  }

  .schedule-toolbar {
    align-items: stretch;
    gap: 8px;
  }

  .nav-group {
    width: 100%;
    gap: 4px;
  }

  .range-title {
    flex-basis: 100%;
    margin-left: 0;
    margin-top: 2px;
    font-size: 13.5px;
    color: var(--text-primary);
  }

  .view-switcher {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }

  .view-switcher .segmented-btn {
    min-height: 36px;
  }

  .grid-scroll {
    max-height: min(62dvh, 560px);
    min-height: 320px;
  }

  .grid-inner {
    min-width: 560px;
  }

  .grid-inner.is-day {
    min-width: 0;
    width: 100%;
  }

  .time-gutter-head,
  .time-gutter-allday,
  .time-gutter {
    width: 44px;
  }

  .gutter-label {
    font-size: 10.5px;
    padding-right: 6px;
  }

  .allday-pill {
    min-height: 32px;
    padding: 4px 8px;
    display: flex;
    align-items: center;
    font-size: 12px;
  }

  .ev-block {
    min-height: 30px;
    padding: 4px 7px;
  }

  .cd-card {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .cd-title {
    white-space: normal;
    overflow-wrap: break-word;
  }

  .cd-ops {
    justify-content: flex-end;
    gap: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border-subtle);
  }

  .icon-btn {
    width: 36px;
    height: 36px;
  }
}

@media (pointer: coarse) {
  .icon-btn {
    min-width: 40px;
    min-height: 40px;
  }

  .allday-pill {
    min-height: 36px;
  }
}
</style>
