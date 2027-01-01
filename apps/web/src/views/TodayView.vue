<script setup lang="ts">
import type { AiDelegation, Event, HabitWithStats, Link, Task } from '@dashboard/shared';
import { GridItem, GridLayout, type Layout } from 'grid-layout-plus';
import {
  ArrowUpRight,
  Bot,
  CalendarClock,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ClipboardCheck,
  Compass,
  ExternalLink,
  Flame,
  Hourglass,
  ListChecks,
  ListTodo,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Timer,
  WifiOff,
} from 'lucide-vue-next';
import type { InputInst } from 'naive-ui';
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NSkeleton,
  NTag,
  NTooltip,
  useMessage,
} from 'naive-ui';
import { type ComponentPublicInstance, computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '@/api/endpoints';
import AiDelegateModal from '@/components/AiDelegateModal.vue';
import AiDelegationDetailDrawer from '@/components/AiDelegationDetailDrawer.vue';
import CountdownModal from '@/components/CountdownModal.vue';
import DailyPlanModal from '@/components/DailyPlanModal.vue';
import DailyReviewModal from '@/components/DailyReviewModal.vue';
import DayTimelineCard from '@/components/DayTimelineCard.vue';
import EventModal from '@/components/EventModal.vue';
import FocusTimerCard from '@/components/FocusTimerCard.vue';
import HabitModal from '@/components/HabitModal.vue';
import LinkBadge from '@/components/LinkBadge.vue';
import LinkModal from '@/components/LinkModal.vue';
import TaskModal from '@/components/TaskModal.vue';
import TodayWidgetFrame from '@/components/TodayWidgetFrame.vue';
import {
  computeWeeklyGoalOverview,
  formatDuration as formatGoalDuration,
  formatGoalProgress,
  getMondayOf,
  getSundayOf,
  GOAL_PRIORITY_SHORT,
  GOAL_STATUS_LABELS,
} from '@/modules/goals/engine';
import { v14Api } from '@/modules/goals/api';
import { getAiStatusMeta, useAiDelegationsStore } from '@/stores/aiDelegations';
import { useDashboardStore } from '@/stores/dashboard';
import { useFocusTimerStore } from '@/stores/focusTimer';
import { useGoalsStore } from '@/stores/goals';
import { useThemeStore } from '@/stores/theme';
import { useTodayLayoutStore } from '@/stores/todayLayout';
import {
  formatChineseDateFull,
  formatLocalDate,
  formatRelativeTime,
  formatShortDate,
  getGreeting,
  isPastDate,
  timeToMinutes,
} from '@/utils/date';
import { isPastEvent } from '@/utils/eventEdit';
import { extractNotePreview } from '@/utils/markdown';
import {
  computeTodayGridHeightPx,
  computeWidgetFrameCss,
  TODAY_GRID_COLS,
  TODAY_GRID_MARGIN,
  TODAY_GRID_ROW_HEIGHT,
  TODAY_WIDGET_CONSTRAINTS,
  type TodayWidgetId,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

const dashboard = useDashboardStore();
const layoutStore = useTodayLayoutStore();
const focusTimer = useFocusTimerStore();
const themeStore = useThemeStore();
const aiStore = useAiDelegationsStore();
const router = useRouter();
const message = useMessage();

const AI_CARD_COLLAPSED_KEY = 'daily-cockpit-ai-card-collapsed';
const aiCardCollapsed = ref<boolean>(
  typeof window !== 'undefined' && window.localStorage.getItem(AI_CARD_COLLAPSED_KEY) === 'true',
);

function toggleAiCardCollapsed(): void {
  aiCardCollapsed.value = !aiCardCollapsed.value;
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(AI_CARD_COLLAPSED_KEY, String(aiCardCollapsed.value));
  }
}

// Direct drag & fine-grain resize layout (grid-layout-plus)
const COMPACT_BREAKPOINT_QUERY = '(max-width: 1024px)';
const isCompactViewport = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(COMPACT_BREAKPOINT_QUERY).matches
    : false,
);
let compactMediaQuery: MediaQueryList | null = null;

const isGridReady = ref(false);
const isGridAnimated = ref(false);
let gridReadyToken = 0;
let gridAnimFrame1: number | null = null;
let gridAnimFrame2: number | null = null;

const SKELETON_LINE_COUNTS: Record<TodayWidgetId, number> = {
  tasks: 6,
  focus: 3,
  timeline: 5,
  links: 4,
  notes: 4,
};

const GRID_RESIZE_OPTION = {
  edges: {
    right: '.vgl-item__resizer, .widget-resize-e',
    bottom: '.vgl-item__resizer, .widget-resize-s',
    left: false,
    top: false,
  },
};

const renderedWidgets = computed(() =>
  isCompactViewport.value ? layoutStore.orderedItems : layoutStore.items,
);

const gridHeightPx = computed(() => computeTodayGridHeightPx(layoutStore.items));

const skeletonGridStyle = computed(() =>
  isCompactViewport.value ? undefined : { height: `${gridHeightPx.value}px` },
);

const gridBootstrapStyle = computed(() =>
  !isGridReady.value && !isCompactViewport.value
    ? { minHeight: `${gridHeightPx.value}px` }
    : undefined,
);

function widgetBootstrapVars(item: TodayWidgetLayoutItem): Record<string, string> {
  const frame = computeWidgetFrameCss(item);
  return {
    '--today-init-left': frame.left,
    '--today-init-top': frame.top,
    '--today-init-width': frame.width,
    '--today-init-height': frame.height,
  };
}

function widgetSkeletonCardStyle(item: TodayWidgetLayoutItem): Record<string, string> {
  if (isCompactViewport.value) {
    return { minHeight: `${TODAY_WIDGET_CONSTRAINTS[item.i].minHeightPx}px` };
  }
  const frame = computeWidgetFrameCss(item);
  return {
    left: frame.left,
    top: frame.top,
    width: frame.width,
    height: frame.height,
  };
}

function cancelGridAnimFrames(): void {
  if (typeof window === 'undefined') return;
  if (gridAnimFrame1 !== null) {
    window.cancelAnimationFrame(gridAnimFrame1);
    gridAnimFrame1 = null;
  }
  if (gridAnimFrame2 !== null) {
    window.cancelAnimationFrame(gridAnimFrame2);
    gridAnimFrame2 = null;
  }
}

async function handleLayoutReady(): Promise<void> {
  const token = ++gridReadyToken;
  // grid-layout-plus 在 GridItem 的 nextTickOnce(createStyle) 写回真实宽度样式前 1 个 tick 触发 layout-ready，
  // 等待两个 nextTick 确保 DOM 已写入最终 transform/width 后再平滑移交控制权，避免首帧位移或飞入动画。
  await nextTick();
  await nextTick();
  if (token !== gridReadyToken || !dashboard.data) return;

  isGridReady.value = true;
  cancelGridAnimFrames();
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    gridAnimFrame1 = window.requestAnimationFrame(() => {
      gridAnimFrame1 = null;
      gridAnimFrame2 = window.requestAnimationFrame(() => {
        gridAnimFrame2 = null;
        if (token === gridReadyToken && isGridReady.value) {
          isGridAnimated.value = true;
        }
      });
    });
  } else {
    isGridAnimated.value = true;
  }
}

watch(
  () => Boolean(dashboard.data),
  (hasData) => {
    if (!hasData) {
      gridReadyToken += 1;
      cancelGridAnimFrames();
      isGridReady.value = false;
      isGridAnimated.value = false;
    }
  },
);

function handleCompactMediaChange(ev?: MediaQueryListEvent): void {
  isCompactViewport.value = ev ? ev.matches : Boolean(compactMediaQuery?.matches);
}

function handleLayoutUpdated(nextLayout: Layout): void {
  if (isCompactViewport.value) return;
  layoutStore.syncFromGridLayout(nextLayout);
}

function handleItemSettled(): void {
  if (isCompactViewport.value) return;
  layoutStore.syncFromGridLayout();
}

function handleResetLayout(): void {
  layoutStore.resetLayout();
  message.success('已恢复默认工作台布局');
}

// Quick inputs
const quickTaskBarRef = ref<HTMLElement | null>(null);
const quickTaskInputRef = ref<InputInst | null>(null);

function setQuickTaskBarRef(el: Element | ComponentPublicInstance | null): void {
  quickTaskBarRef.value = el instanceof HTMLElement ? el : null;
}

function setQuickTaskInputRef(el: Element | ComponentPublicInstance | null): void {
  quickTaskInputRef.value = el ? (el as unknown as InputInst) : null;
}
const quickTaskTitle = ref('');
const quickTaskFocus = ref(false);
const creatingTask = ref(false);

const quickNoteText = ref('');
const savingNote = ref(false);
const showCompleted = ref(false);
const selectedLinkGroup = ref<string>('__all__');

// Modals state
const taskModalOpen = ref(false);
const editingTask = ref<Task | null>(null);
const defaultTaskFocus = ref(false);

const eventModalOpen = ref(false);
const editingEvent = ref<Event | null>(null);
const schedulingTask = ref<Task | null>(null);
const defaultEventStart = ref('09:00');
const defaultEventEnd = ref('10:00');
const savingEventIds = ref<Set<string>>(new Set());

const dailyPlanModalOpen = ref(false);
const dailyReviewModalOpen = ref(false);
const aiDelegateModalOpen = ref(false);
const delegatingTask = ref<Task | null>(null);
const aiDetailDrawerOpen = ref(false);
const activeDelegationId = ref<string | null>(null);
const skippingPlanBanner = ref(false);

const countdownModalOpen = ref(false);
const habitModalOpen = ref(false);
const linkModalOpen = ref(false);
const editingLink = ref<Link | null>(null);

const todayStr = computed(() => dashboard.data?.date ?? formatLocalDate());
const isPastToday = computed(() => isPastDate(todayStr.value));

// v1.4 本周目标进展：接口未就绪时自动隐藏，不影响今日工作台既有模块
const goalsStore = useGoalsStore();
const weeklyGoalOverview = computed(() =>
  computeWeeklyGoalOverview(goalsStore.goals, getMondayOf(todayStr.value)),
);
const weeklyGoalRange = computed(
  () => `${getMondayOf(todayStr.value)} ~ ${getSundayOf(getMondayOf(todayStr.value))}`,
);
const showWeeklyGoals = computed(
  () =>
    goalsStore.available !== false &&
    goalsStore.error === null &&
    (goalsStore.loading || weeklyGoalOverview.value.items.length > 0),
);

/**
 * 本周投入：服务端 goal-insights 的 this_week 核心聚焦分钟数（按周窗口裁剪并按区间去重），
 * 不能用目标 invested_minutes（全周期累计）冒充本周。
 * null 表示洞察接口不可用，此时只隐藏该数值，其余本周目标信息照常展示。
 */
const weeklyInvestedMinutes = ref<number | null>(null);
let insightsRequestSeq = 0;

// 专注轮次/专注分钟或日期变化都会改变本周投入，需重新取服务端周窗口数据
watch(
  () => [
    dashboard.data?.date,
    dashboard.data?.focus_summary?.completed_sessions,
    dashboard.data?.focus_summary?.focus_minutes,
  ],
  () => {
    void fetchWeeklyInvestedMinutes();
  },
);

async function fetchWeeklyInvestedMinutes(): Promise<void> {
  if (goalsStore.available === false) return;
  const seq = ++insightsRequestSeq;
  try {
    const res = await v14Api.getGoalInsights({ period: 'this_week' });
    if (seq !== insightsRequestSeq) return;
    const minutes = res.metrics?.investment?.core_focus_minutes;
    weeklyInvestedMinutes.value = typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : null;
  } catch {
    if (seq !== insightsRequestSeq) return;
    weeklyInvestedMinutes.value = null;
  }
}

const greeting = computed(() => getGreeting());
const fullDateLabel = computed(() => formatChineseDateFull(todayStr.value));

const topFocusTasks = computed(() => (dashboard.data?.focus_tasks ?? []).slice(0, 3));
const focusTaskIdSet = computed(() => new Set(topFocusTasks.value.map((t) => t.id)));

const showPlanPromptBanner = computed(() => {
  const dp = dashboard.data?.daily_plan;
  if (!dp) return false;
  return (!dp.focus_configured || dp.carryover_count > 0) && !dp.skipped_at;
});

const aiDelegations = computed(() => dashboard.data?.ai_delegations ?? []);
const aiSummary = computed(
  () =>
    dashboard.data?.ai_delegations_summary ?? {
      needs_user: 0,
      pending_acceptance: 0,
      running: 0,
      awaiting_pickup: 0,
      failed: 0,
      cancelled: 0,
      total: 0,
    },
);

const delegationByTaskId = computed(() => {
  const map = new Map<string, AiDelegation>();
  for (const d of aiDelegations.value) {
    if (d.source_task_id && !map.has(d.source_task_id)) {
      map.set(d.source_task_id, d);
    }
  }
  return map;
});

const completedTodayCount = computed(() => dashboard.data?.today_completed.length ?? 0);
const pendingTodayCount = computed(() => dashboard.data?.today_tasks.length ?? 0);
const totalTodayTasks = computed(() => completedTodayCount.value + pendingTodayCount.value);
const completionPercent = computed(() => {
  if (totalTodayTasks.value === 0) return 0;
  return Math.round((completedTodayCount.value / totalTodayTasks.value) * 100);
});
const overdueCount = computed(
  () =>
    (dashboard.data?.today_tasks ?? []).filter(
      (t) => t.due_date !== null && t.due_date < todayStr.value,
    ).length,
);
const completedFocusCount = computed(
  () => (dashboard.data?.today_completed ?? []).filter((t) => t.is_today_focus).length,
);
const checkedHabitsCount = computed(
  () => (dashboard.data?.habits ?? []).filter((h) => h.checked_today).length,
);

const hudProgressSegments = computed(() => {
  const segCount = 8;
  const filled = Math.round((completionPercent.value / 100) * segCount);
  return Array.from({ length: segCount }, (_, idx) => idx < filled);
});

const allGroupsFlat = computed(() => dashboard.data?.link_groups ?? []);

const linkTabs = computed(() => {
  const tabs: Array<{ id: string; name: string; count: number }> = [];
  const totalCount =
    allGroupsFlat.value.reduce((sum, g) => sum + g.links.length, 0) +
    (dashboard.data?.ungrouped_links.length ?? 0);
  tabs.push({ id: '__all__', name: '全部', count: totalCount });
  for (const g of allGroupsFlat.value) {
    tabs.push({ id: g.id, name: g.name, count: g.links.length });
  }
  if ((dashboard.data?.ungrouped_links.length ?? 0) > 0) {
    tabs.push({
      id: '__ungrouped__',
      name: '未分组',
      count: dashboard.data?.ungrouped_links.length ?? 0,
    });
  }
  return tabs;
});

const visibleLinks = computed<Link[]>(() => {
  if (!dashboard.data) return [];
  if (selectedLinkGroup.value === '__all__') {
    return [
      ...dashboard.data.link_groups.flatMap((g) => g.links),
      ...dashboard.data.ungrouped_links,
    ];
  }
  if (selectedLinkGroup.value === '__ungrouped__') {
    return dashboard.data.ungrouped_links;
  }
  return dashboard.data.link_groups.find((g) => g.id === selectedLinkGroup.value)?.links ?? [];
});

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function countdownLabel(days: number): string {
  if (days === 0) return '就是今天';
  if (days > 0) return `剩 ${days} 天`;
  return `已过 ${Math.abs(days)} 天`;
}

async function refresh(): Promise<void> {
  await dashboard.fetchToday({ silent: true });
}

/** 任务完成/撤销、关联里程碑变化后，目标进度与本周投入都需要跟着刷新 */
async function refreshGoalsProgress(): Promise<void> {
  if (goalsStore.available === false) return;
  await Promise.all([
    goalsStore.fetchGoals({ status: 'active', limit: 200 }, { silent: true }),
    fetchWeeklyInvestedMinutes(),
  ]);
}

function restoreQuickTaskFocus(): void {
  const activeEl = document.activeElement;
  const shouldRestore =
    !activeEl ||
    activeEl === document.body ||
    activeEl === document.documentElement ||
    Boolean(quickTaskBarRef.value?.contains(activeEl));
  if (shouldRestore) {
    quickTaskInputRef.value?.focus();
  }
}

function handleQuickTaskEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if (!(e.target instanceof HTMLInputElement)) return;
  e.preventDefault();
  void handleQuickAddTask();
}

async function handleQuickAddTask(): Promise<void> {
  const title = quickTaskTitle.value.trim();
  if (!title || creatingTask.value) return;
  creatingTask.value = true;
  try {
    await api.createTask({
      title,
      due_date: todayStr.value,
      is_today_focus: quickTaskFocus.value,
      priority: quickTaskFocus.value ? 'high' : 'medium',
    });
    quickTaskTitle.value = '';
    quickTaskFocus.value = false;
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '添加任务失败');
  } finally {
    creatingTask.value = false;
    await nextTick();
    restoreQuickTaskFocus();
  }
}

async function toggleTaskStatus(task: Task): Promise<void> {
  const nextStatus = task.status === 'done' ? 'todo' : 'done';
  try {
    await api.updateTask(task.id, { status: nextStatus });
    await Promise.all([refresh(), refreshGoalsProgress()]);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新任务状态失败');
  }
}

async function toggleTaskFocus(task: Task): Promise<void> {
  if (!task.is_today_focus && topFocusTasks.value.length >= 3 && !focusTaskIdSet.value.has(task.id)) {
    message.info('今日重点最多 3 件，请在「安排今天」中选择要替换的重点任务');
    dailyPlanModalOpen.value = true;
    return;
  }
  try {
    await api.updateTask(task.id, { is_today_focus: !task.is_today_focus });
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新焦点状态失败');
  }
}

async function handleSkipPlanBanner(): Promise<void> {
  if (skippingPlanBanner.value) return;
  skippingPlanBanner.value = true;
  try {
    await api.updateDailyPlan(todayStr.value, { skipped: true });
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '跳过计划失败');
  } finally {
    skippingPlanBanner.value = false;
  }
}

function openScheduleTask(task: Task): void {
  editingEvent.value = null;
  schedulingTask.value = task;
  defaultEventStart.value = '09:00';
  defaultEventEnd.value = '';
  eventModalOpen.value = true;
}

function openDelegateTask(task: Task | null): void {
  if (task) {
    const existing = delegationByTaskId.value.get(task.id);
    if (existing) {
      activeDelegationId.value = existing.id;
      aiDetailDrawerOpen.value = true;
      return;
    }
  }
  delegatingTask.value = task;
  aiDelegateModalOpen.value = true;
}

function openDelegationDetail(delegation: AiDelegation): void {
  activeDelegationId.value = delegation.id;
  aiDetailDrawerOpen.value = true;
}

function handleTaskDragStart(e: DragEvent, task: Task): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData(
    'application/x-dashboard-task',
    JSON.stringify({
      taskId: task.id,
      title: task.title,
      estimatedMinutes: task.estimated_minutes,
    }),
  );
}

async function handleDropTaskOnTimeline(payload: {
  taskId: string;
  title: string;
  startTime: string;
  endTime: string;
}): Promise<void> {
  if (isPastToday.value) return;
  const startM = timeToMinutes(payload.startTime);
  const endM = timeToMinutes(payload.endTime);
  const overlapped = (dashboard.data?.events ?? []).find((ev) => {
    if (ev.all_day || !ev.start_time || !ev.end_time) return false;
    return startM < timeToMinutes(ev.end_time) && endM > timeToMinutes(ev.start_time);
  });

  try {
    await api.createEvent({
      title: payload.title,
      date: todayStr.value,
      start_time: payload.startTime,
      end_time: payload.endTime,
      all_day: false,
      color: '#059669',
      task_id: payload.taskId,
    });
    if (overlapped) {
      message.warning(
        `已排入 ${payload.startTime}–${payload.endTime}（与「${overlapped.title}」重叠，已并排展示）`,
      );
    } else {
      message.success(`已将「${payload.title}」排入 ${payload.startTime}–${payload.endTime}`);
    }
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '拖入时间线排期失败');
  }
}

async function handleSyncAi(): Promise<void> {
  const res = await aiStore.syncNow({ refreshDashboard: true });
  if (!res) return;
  if (res.offline) {
    message.warning('当前远端不可达，已保留本地上次可信状态');
  } else if (res.changed > 0) {
    message.success(`已同步 ${res.changed} 项 AI 任务进展`);
  } else {
    message.info('AI 任务状态已是最新');
  }
}

watch(
  () => dashboard.data?.today_tasks,
  (tasks) => {
    if (tasks) {
      focusTimer.reconcileLinkedTask(tasks);
    }
  },
  { immediate: true },
);

function startFocusOnTask(task: Task): void {
  if (focusTimer.hasActiveSession) {
    message.info('请先结束当前计时，再开始新的专注');
    return;
  }
  focusTimer.setLinkedTask(task.id, task.title);
  if (focusTimer.mode !== 'focus') focusTimer.setModeAndDuration('focus', 25);
  focusTimer.start();
  message.success(`已关联并开始专注「${task.title}」`);
}

async function toggleHabitToday(habit: HabitWithStats): Promise<void> {
  try {
    if (habit.checked_today) {
      await api.uncheckinHabit(habit.id, todayStr.value);
    } else {
      await api.checkinHabit(habit.id, todayStr.value);
    }
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打卡操作失败');
  }
}

async function handleQuickCapture(): Promise<void> {
  const content = quickNoteText.value.trim();
  if (!content || savingNote.value) return;
  savingNote.value = true;
  try {
    await api.createNote({ content });
    quickNoteText.value = '';
    message.success('已存入闪念收集箱');
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存闪念失败');
  } finally {
    savingNote.value = false;
  }
}

function handleNoteKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void handleQuickCapture();
  }
}

async function handleConvertNote(noteId: string): Promise<void> {
  try {
    await api.convertNoteToTask(noteId, { due_date: todayStr.value });
    message.success('已转为今日待办任务');
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '转为任务失败');
  }
}

function openCreateTask(focus = false): void {
  editingTask.value = null;
  defaultTaskFocus.value = focus;
  taskModalOpen.value = true;
}

function openEditTask(task: Task): void {
  editingTask.value = task;
  defaultTaskFocus.value = task.is_today_focus;
  taskModalOpen.value = true;
}

function openCreateEventAt(start: string, end: string): void {
  editingEvent.value = null;
  schedulingTask.value = null;
  defaultEventStart.value = start;
  defaultEventEnd.value = end;
  eventModalOpen.value = true;
}

function openEditEvent(ev: Event): void {
  editingEvent.value = ev;
  schedulingTask.value = null;
  eventModalOpen.value = true;
}

async function handleMoveEvent(payload: {
  event: Event;
  startTime: string;
  endTime: string;
}): Promise<void> {
  if (!dashboard.data || isPastEvent(payload.event)) return;
  const targetId = payload.event.id;
  const idx = dashboard.data.events.findIndex((item) => item.id === targetId);
  if (idx === -1) return;

  const prevSnapshot = dashboard.data.events[idx]!;
  dashboard.data.events.splice(idx, 1, {
    ...prevSnapshot,
    start_time: payload.startTime,
    end_time: payload.endTime,
  });

  const nextSaving = new Set(savingEventIds.value);
  nextSaving.add(targetId);
  savingEventIds.value = nextSaving;

  try {
    const saved = await api.updateEvent(targetId, {
      start_time: payload.startTime,
      end_time: payload.endTime,
    });
    if (dashboard.data) {
      const currentIdx = dashboard.data.events.findIndex((item) => item.id === targetId);
      if (currentIdx !== -1) {
        dashboard.data.events.splice(currentIdx, 1, saved);
      }
    }
    message.success(`已调整至 ${saved.start_time}–${saved.end_time}`);
  } catch (err) {
    if (dashboard.data) {
      const currentIdx = dashboard.data.events.findIndex((item) => item.id === targetId);
      if (currentIdx !== -1) {
        dashboard.data.events.splice(currentIdx, 1, prevSnapshot);
      }
    }
    message.error(err instanceof Error ? err.message : '调整日程时间失败');
  } finally {
    const cleaned = new Set(savingEventIds.value);
    cleaned.delete(targetId);
    savingEventIds.value = cleaned;
  }
}

function openCreateLink(): void {
  editingLink.value = null;
  linkModalOpen.value = true;
}

function openEditLink(link: Link): void {
  editingLink.value = link;
  linkModalOpen.value = true;
}

onMounted(() => {
  void dashboard.fetchToday({ silent: Boolean(dashboard.data) });
  void goalsStore.ensureLoaded();
  void fetchWeeklyInvestedMinutes();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    compactMediaQuery = window.matchMedia(COMPACT_BREAKPOINT_QUERY);
    handleCompactMediaChange();
    compactMediaQuery.addEventListener('change', handleCompactMediaChange);
  }
});

onUnmounted(() => {
  gridReadyToken += 1;
  cancelGridAnimFrames();
  compactMediaQuery?.removeEventListener('change', handleCompactMediaChange);
});
</script>

<template>
  <div class="page-container">
    <!-- Error State -->
    <NAlert
      v-if="dashboard.error && !dashboard.data"
      type="error"
      title="无法连接到本地工作台服务"
    >
      <div style="margin-bottom: 10px">{{ dashboard.error }}</div>
      <NButton size="small" @click="dashboard.fetchToday()">
        <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
        重试连接
      </NButton>
    </NAlert>

    <!-- Main Daily Cockpit (Header stays mounted; Skeleton mirrors exact 24-col geometry) -->
    <template v-else>
      <!-- Compact Command Header -->
      <header class="cockpit-header">
        <div class="cockpit-title-row">
          <h1 class="greeting-title">{{ greeting }}</h1>
          <span class="date-label tabular-nums">{{ fullDateLabel }}</span>
        </div>

        <div class="cockpit-actions">
          <div class="segmented-control" role="group" aria-label="界面密度">
            <button
              type="button"
              class="segmented-btn"
              :class="{ active: !themeStore.isCompact }"
              :aria-pressed="!themeStore.isCompact"
              @click="themeStore.setDensity('comfortable')"
            >
              舒适
            </button>
            <button
              type="button"
              class="segmented-btn"
              :class="{ active: themeStore.isCompact }"
              :aria-pressed="themeStore.isCompact"
              @click="themeStore.setDensity('compact')"
            >
              紧凑
            </button>
          </div>

          <NTooltip v-if="!isCompactViewport && layoutStore.isCustomized" trigger="hover">
            <template #trigger>
              <NButton size="small" quaternary @click="handleResetLayout">
                <template #icon><RotateCcw :size="14" aria-hidden="true" /></template>
                恢复布局
              </NButton>
            </template>
            将各模块位置与大小重置为默认 7:5 布局
          </NTooltip>

          <NButton size="small" secondary @click="dailyPlanModalOpen = true">
            <template #icon><ListChecks :size="14" aria-hidden="true" /></template>
            安排今天
            <span
              v-if="dashboard.data && dashboard.data.daily_plan.carryover_count > 0"
              class="header-count-dot tabular-nums"
            >
              {{ dashboard.data.daily_plan.carryover_count }}
            </span>
          </NButton>
          <NButton size="small" secondary @click="dailyReviewModalOpen = true">
            <template #icon><ClipboardCheck :size="14" aria-hidden="true" /></template>
            结束今天
          </NButton>
          <NButton size="small" secondary @click="openCreateEventAt('09:00', '10:00')">
            <template #icon><CalendarPlus :size="14" aria-hidden="true" /></template>
            排日程
          </NButton>
          <NButton size="small" type="primary" @click="openCreateTask(false)">
            <template #icon><Plus :size="14" aria-hidden="true" /></template>
            新建任务
          </NButton>
        </div>
      </header>

      <!-- Loading Skeleton (exact 4-tile HUD + 24-col grid footprint) -->
      <div v-if="!dashboard.data" class="skeleton-layout" aria-busy="true">
        <section class="hud-grid" aria-label="正在加载今日关键指标">
          <div v-for="n in 4" :key="n" class="surface-card hud-tile hud-tile-skeleton">
            <NSkeleton text :repeat="3" />
          </div>
        </section>

        <div
          class="today-skeleton-grid"
          :class="{ 'is-compact-viewport': isCompactViewport }"
          :style="skeletonGridStyle"
          aria-label="正在加载今日工作台模块"
        >
          <section
            v-for="widgetItem in renderedWidgets"
            :key="widgetItem.i"
            class="surface-card today-skeleton-card"
            :data-skeleton-widget-id="widgetItem.i"
            :style="widgetSkeletonCardStyle(widgetItem)"
          >
            <div class="today-skeleton-head">
              <NSkeleton text style="width: 36%; height: 16px" />
              <NSkeleton text style="width: 18%; height: 14px" />
            </div>
            <div class="today-skeleton-body">
              <NSkeleton text :repeat="SKELETON_LINE_COUNTS[widgetItem.i]" />
            </div>
          </section>
        </div>
      </div>

      <!-- Loaded Daily Cockpit -->
      <template v-else>
        <!-- Lightweight Morning Plan Prompt -->
        <section v-if="showPlanPromptBanner" class="surface-card plan-prompt-bar" aria-label="今日计划入口">
          <div class="plan-prompt-copy">
            <ListChecks :size="16" class="plan-prompt-icon" aria-hidden="true" />
            <span class="plan-prompt-text">
              <strong>安排今天</strong>：今日剩余可排
              <span class="tabular-nums">{{ dashboard.data.daily_plan.remaining_minutes }} 分钟</span>
              <template v-if="dashboard.data.daily_plan.carryover_count > 0">
                ，另有
                <strong class="tabular-nums">{{ dashboard.data.daily_plan.carryover_count }}</strong>
                项此前未完成任务待结转
              </template>
            </span>
          </div>
          <div class="plan-prompt-ops">
            <NButton size="tiny" type="primary" @click="dailyPlanModalOpen = true">
              开始安排
            </NButton>
            <NButton
              size="tiny"
              quaternary
              :loading="skippingPlanBanner"
              @click="handleSkipPlanBanner"
            >
              先跳过
            </NButton>
          </div>
        </section>

        <!-- 4-Tile Compact HUD Strip -->
        <section class="hud-grid" aria-label="今日关键指标">
        <!-- Tile 1: Today Task Progress -->
        <div class="surface-card hud-tile">
          <div class="hud-head">
            <span class="hud-label">今日待办进度</span>
            <span v-if="overdueCount > 0" class="hud-alert tabular-nums">
              {{ overdueCount }} 项逾期
            </span>
            <span v-else class="hud-ok tabular-nums">
              习惯 {{ checkedHabitsCount }}/{{ dashboard.data.habits.length }}
            </span>
          </div>
          <div class="hud-metric-row tabular-nums">
            <strong class="hud-value">{{ completedTodayCount }} / {{ totalTodayTasks }}</strong>
            <span class="hud-sub">{{ completionPercent }}%</span>
          </div>
          <div
            class="hud-seg-bar"
            role="progressbar"
            :aria-valuenow="completionPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-label="`今日待办已完成 ${completionPercent}%`"
          >
            <span
              v-for="(filled, idx) in hudProgressSegments"
              :key="idx"
              class="hud-seg-cell"
              :class="{ filled }"
            />
          </div>
        </div>

        <!-- Tile 2: Today Top Focus -->
        <div class="surface-card hud-tile">
          <div class="hud-head">
            <span class="hud-label">
              <Star :size="12" aria-hidden="true" />
              今日核心焦点
            </span>
            <button
              v-if="topFocusTasks.length < 3"
              type="button"
              class="hud-link-btn"
              @click="openCreateTask(true)"
            >
              + 添加
            </button>
            <span v-else class="hud-accent-text tabular-nums">
              已完成 {{ completedFocusCount }} 项
            </span>
          </div>
          <div v-if="topFocusTasks.length > 0" class="hud-list">
            <button
              v-for="task in topFocusTasks"
              :key="task.id"
              type="button"
              class="hud-focus-item"
              title="点击标记完成"
              @click="toggleTaskStatus(task)"
            >
              <Circle :size="12" class="hud-focus-circle" aria-hidden="true" />
              <span class="hud-focus-text">{{ task.title }}</span>
            </button>
          </div>
          <div v-else class="hud-empty-inline">
            <span v-if="completedFocusCount > 0" class="hud-accent-text">
              今日焦点已全部达成 ({{ completedFocusCount }})
            </span>
            <button v-else type="button" class="hud-link-btn" @click="openCreateTask(true)">
              + 设定今日核心 3 件事
            </button>
          </div>
        </div>

        <!-- Tile 3: Focus Timer Status -->
        <div class="surface-card hud-tile" :class="{ 'hud-tile-active': focusTimer.isRunning }">
          <div class="hud-head">
            <span class="hud-label">
              <Timer :size="12" aria-hidden="true" />
              今日专注状态
            </span>
            <span v-if="focusTimer.isRunning" class="hud-live-badge">
              <span class="live-dot" aria-hidden="true" />
              {{ focusTimer.mode === 'focus' ? '专注中' : '休息中' }}
            </span>
            <span v-else class="hud-muted-text">待开始</span>
          </div>
          <div class="hud-metric-row tabular-nums">
            <strong class="hud-value">{{ dashboard.data.focus_summary.focus_minutes }}m</strong>
            <span class="hud-sub">已完成 {{ dashboard.data.focus_summary.completed_sessions }} 轮</span>
          </div>
          <div class="hud-foot tabular-nums">
            <template v-if="focusTimer.isRunning">
              <span class="hud-accent-text">
                剩余 {{ focusTimer.formattedRemaining
                }}{{ focusTimer.linkedTaskTitle ? ` · ${focusTimer.linkedTaskTitle}` : '' }}
              </span>
            </template>
            <template v-else>
              <span>{{ focusTimer.linkedTaskTitle || '可从下方任务一键关联开始' }}</span>
            </template>
          </div>
        </div>

        <!-- Tile 4: Pinned Countdowns -->
        <div class="surface-card hud-tile">
          <div class="hud-head">
            <span class="hud-label">
              <Hourglass :size="12" aria-hidden="true" />
              重要节点倒计时
            </span>
            <button type="button" class="hud-link-btn" @click="countdownModalOpen = true">
              + 新增
            </button>
          </div>
          <div v-if="dashboard.data.countdowns.length > 0" class="hud-list">
            <RouterLink
              v-for="cd in dashboard.data.countdowns.slice(0, 3)"
              :key="cd.id"
              to="/calendar"
              class="hud-cd-row"
            >
              <span class="hud-cd-name">{{ cd.title }}</span>
              <strong
                class="hud-cd-days tabular-nums"
                :class="{ urgent: cd.days_remaining >= 0 && cd.days_remaining <= 3 }"
              >
                {{ countdownLabel(cd.days_remaining) }}
              </strong>
            </RouterLink>
          </div>
          <div v-else class="hud-empty-inline">
            <button type="button" class="hud-link-btn" @click="countdownModalOpen = true">
              + 添加重要节点倒计时
            </button>
          </div>
        </div>
      </section>

      <!-- v1.4 本周目标进展 -->
      <section
        v-if="showWeeklyGoals"
        class="surface-card weekly-goals-card"
        aria-label="本周目标进展"
      >
        <div class="weekly-goals-head">
          <div class="weekly-goals-title-row">
            <h2 class="weekly-goals-title">本周目标进展</h2>
            <span class="weekly-goals-range tabular-nums">{{ weeklyGoalRange }}</span>
          </div>
          <RouterLink to="/goals" class="weekly-goals-link">
            查看全部目标
            <ArrowUpRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>

        <div v-if="goalsStore.loading && weeklyGoalOverview.items.length === 0" class="weekly-goals-loading">
          <NSkeleton text :repeat="2" />
        </div>
        <template v-else>
          <div class="weekly-goals-summary tabular-nums">
            <span>本周推进 <strong>{{ weeklyGoalOverview.items.length }}</strong> 个目标</span>
            <span>
              平均完成率
              <strong>{{ weeklyGoalOverview.averagePercent === null ? '—' : `${weeklyGoalOverview.averagePercent}%` }}</strong>
            </span>
            <span>
              本周投入
              <strong>{{ weeklyInvestedMinutes === null ? '—' : formatGoalDuration(weeklyInvestedMinutes) }}</strong>
            </span>
            <span>
              里程碑
              <strong>{{ weeklyGoalOverview.milestonesDone }} / {{ weeklyGoalOverview.milestonesTotal }}</strong>
            </span>
          </div>
          <ul class="weekly-goals-list">
            <li v-for="goal in weeklyGoalOverview.items.slice(0, 4)" :key="goal.id" class="weekly-goal-item">
              <div class="weekly-goal-main">
                <div class="weekly-goal-title-row">
                  <RouterLink to="/goals" class="weekly-goal-title">{{ goal.title }}</RouterLink>
                  <NTag size="tiny" :bordered="false" :type="goal.priority === 'high' ? 'error' : goal.priority === 'medium' ? 'warning' : 'default'">
                    {{ GOAL_PRIORITY_SHORT[goal.priority] }}
                  </NTag>
                  <NTag v-if="goal.status !== 'active'" size="tiny" :bordered="false">
                    {{ GOAL_STATUS_LABELS[goal.status] }}
                  </NTag>
                </div>
                <div class="weekly-goal-progress">
                  <div class="weekly-goal-bar" aria-hidden="true">
                    <div
                      class="weekly-goal-bar-fill"
                      :style="{ width: `${formatGoalProgress(goal).percent ?? 0}%` }"
                    />
                  </div>
                  <span class="weekly-goal-percent tabular-nums">
                    {{
                      formatGoalProgress(goal).percent !== null
                        ? `${formatGoalProgress(goal).percent}%`
                        : formatGoalProgress(goal).nullReasonText
                    }}
                  </span>
                </div>
              </div>
              <div class="weekly-goal-meta tabular-nums">
                <span>投入 {{ formatGoalDuration(goal.invested_minutes) }}</span>
                <span>截止 {{ goal.effective_deadline }}</span>
              </div>
            </li>
          </ul>
        </template>
      </section>

      <!-- Collapsible "AI 正在为我工作" Card -->
      <section class="surface-card ai-home-card" aria-label="AI 正在为我工作">
        <div class="ai-home-head">
          <button
            type="button"
            class="ai-home-toggle"
            :aria-expanded="!aiCardCollapsed"
            @click="toggleAiCardCollapsed"
          >
            <Bot :size="15" class="ai-home-icon" aria-hidden="true" />
            <span class="ai-home-title">AI 正在为我工作</span>
            <ChevronDown v-if="aiCardCollapsed" :size="14" aria-hidden="true" />
            <ChevronUp v-else :size="14" aria-hidden="true" />
          </button>

          <div class="ai-home-counts tabular-nums">
            <NTag v-if="aiSummary.needs_user > 0" size="tiny" type="error" :bordered="false">
              需要我处理 {{ aiSummary.needs_user }}
            </NTag>
            <NTag v-if="aiSummary.pending_acceptance > 0" size="tiny" type="warning" :bordered="false">
              待验收 {{ aiSummary.pending_acceptance }}
            </NTag>
            <NTag v-if="aiSummary.running > 0" size="tiny" type="info" :bordered="false">
              执行中 {{ aiSummary.running }}
            </NTag>
            <NTag v-if="aiSummary.awaiting_pickup > 0" size="tiny" :bordered="false">
              待领取 {{ aiSummary.awaiting_pickup }}
            </NTag>
            <NTag v-if="aiStore.offline || aiStore.lastSyncError" size="tiny" type="warning" :bordered="false">
              <template #icon><WifiOff :size="11" aria-hidden="true" /></template>
              同步延迟
            </NTag>
            <span v-if="aiSummary.total === 0" class="ai-idle-meta">当前无进行中的 AI 任务</span>
          </div>

          <div class="ai-home-actions">
            <NButton size="tiny" quaternary :loading="aiStore.syncing" @click="handleSyncAi">
              <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
              同步
            </NButton>
            <NButton size="tiny" secondary type="primary" @click="openDelegateTask(null)">
              <template #icon><Bot :size="12" aria-hidden="true" /></template>
              交给 AI
            </NButton>
            <RouterLink to="/ai-tasks" class="more-link">查看全部 →</RouterLink>
          </div>
        </div>

        <div v-if="!aiCardCollapsed" class="ai-home-body">
          <div v-if="aiDelegations.length > 0" class="ai-home-list">
            <button
              v-for="item in aiDelegations.slice(0, 5)"
              :key="item.id"
              type="button"
              class="ai-home-row"
              :class="`status-${item.status}`"
              @click="openDelegationDetail(item)"
            >
              <NTag
                size="tiny"
                :type="getAiStatusMeta(item.status).tagType"
                :bordered="false"
                style="flex-shrink: 0"
              >
                {{ getAiStatusMeta(item.status).label }}
              </NTag>
              <span class="ai-row-title">{{ item.title }}</span>
              <span class="ai-row-snippet">
                {{
                  item.blocking_reason ||
                  item.result_summary ||
                  item.latest_progress ||
                  item.error ||
                  item.expected_deliverable ||
                  '等待远端更新'
                }}
              </span>
              <span v-if="item.remote_issue_identifier" class="ai-row-id tabular-nums">
                {{ item.remote_issue_identifier }}
              </span>
            </button>
          </div>
          <div v-else class="ai-home-empty">
            <span>把调研、整理或代码任务交给 AI 执行，结果将自动汇总到此处待您验收。</span>
          </div>
        </div>
      </section>

      <!-- 24-Col Direct Drag & Fine-Grain Resize Bento Grid -->
      <GridLayout
        v-model:layout="layoutStore.items"
        class="today-grid-layout"
        :class="{
          'is-compact-viewport': isCompactViewport,
          'is-grid-ready': isGridReady,
          'is-grid-animated': isGridAnimated,
        }"
        :style="gridBootstrapStyle"
        :col-num="TODAY_GRID_COLS"
        :row-height="TODAY_GRID_ROW_HEIGHT"
        :margin="[TODAY_GRID_MARGIN, TODAY_GRID_MARGIN]"
        :is-draggable="!isCompactViewport"
        :is-resizable="!isCompactViewport"
        :vertical-compact="true"
        :use-css-transforms="true"
        :use-style-cursor="true"
        @layout-ready="handleLayoutReady"
        @layout-updated="handleLayoutUpdated"
      >
        <GridItem
          v-for="widgetItem in renderedWidgets"
          :key="widgetItem.i"
          :i="widgetItem.i"
          :x="widgetItem.x"
          :y="widgetItem.y"
          :w="widgetItem.w"
          :h="widgetItem.h"
          :min-w="widgetItem.minW"
          :max-w="widgetItem.maxW"
          :min-h="widgetItem.minH"
          :max-h="widgetItem.maxH"
          :style="widgetBootstrapVars(widgetItem)"
          drag-allow-from=".widget-drag-handle"
          drag-ignore-from="a, button, input, textarea, select, [data-no-drag]"
          resize-ignore-from="a, button, input, textarea, select"
          :resize-option="GRID_RESIZE_OPTION"
          @moved="handleItemSettled"
          @resized="handleItemSettled"
        >
          <TodayWidgetFrame
            :item="widgetItem"
            :is-compact-viewport="isCompactViewport"
            :class="{ 'is-focus-running': widgetItem.i === 'focus' && focusTimer.isRunning }"
          >
            <template #title>
              <template v-if="widgetItem.i === 'tasks'">
                <ListTodo :size="15" aria-hidden="true" />
                今日任务与习惯
                <span class="title-count tabular-nums">({{ pendingTodayCount }})</span>
              </template>
              <template v-else-if="widgetItem.i === 'links'">
                <Compass :size="15" aria-hidden="true" />
                高频快捷导航
              </template>
              <template v-else-if="widgetItem.i === 'focus'">
                <Timer :size="15" aria-hidden="true" />
                专注番茄钟
              </template>
              <template v-else-if="widgetItem.i === 'timeline'">
                <CalendarClock :size="15" aria-hidden="true" />
                今日日程时间线
              </template>
              <template v-else-if="widgetItem.i === 'notes'">
                <Sparkles :size="15" aria-hidden="true" />
                闪念收集箱
              </template>
            </template>

            <template #actions>
              <RouterLink v-if="widgetItem.i === 'tasks'" to="/tasks" class="more-link">
                全部任务 →
              </RouterLink>
              <div v-else-if="widgetItem.i === 'links'" class="header-right">
                <NButton size="tiny" quaternary @click="openCreateLink">
                  <template #icon><Plus :size="13" aria-hidden="true" /></template>
                  添加
                </NButton>
                <RouterLink to="/links" class="more-link">管理 →</RouterLink>
              </div>
              <span
                v-else-if="widgetItem.i === 'focus'"
                class="section-meta tabular-nums focus-meta-text"
              >
                今日 {{ dashboard.data.focus_summary.completed_sessions }} 轮 ·
                {{ dashboard.data.focus_summary.focus_minutes }}m
              </span>
              <div v-else-if="widgetItem.i === 'timeline'" class="header-right">
                <NButton
                  size="tiny"
                  quaternary
                  :disabled="isPastToday"
                  @click="openCreateEventAt('09:00', '10:00')"
                >
                  <template #icon><Plus :size="13" aria-hidden="true" /></template>
                  排期
                </NButton>
                <RouterLink to="/calendar" class="more-link">周视图 →</RouterLink>
              </div>
              <RouterLink v-else-if="widgetItem.i === 'notes'" to="/notes" class="more-link">
                全部便签 →
              </RouterLink>
            </template>

            <!-- Module: Today Tasks & Habits -->
            <template v-if="widgetItem.i === 'tasks'">
              <!-- Inline Quick Add -->
              <div :ref="setQuickTaskBarRef" class="quick-task-bar">
                <NInput
                  :ref="setQuickTaskInputRef"
                  v-model:value="quickTaskTitle"
                  size="small"
                  placeholder="输入任务标题，回车直接加入今日待办…"
                  :readonly="creatingTask"
                  @keydown.enter="handleQuickTaskEnter"
                >
                  <template #suffix>
                    <NTooltip trigger="hover">
                      <template #trigger>
                        <button
                          type="button"
                          class="inline-star-btn"
                          :class="{ active: quickTaskFocus }"
                          :aria-pressed="quickTaskFocus"
                          :aria-label="quickTaskFocus ? '取消设为今日焦点' : '同时设为今日焦点'"
                          @click="quickTaskFocus = !quickTaskFocus"
                        >
                          <Star
                            :size="14"
                            :fill="quickTaskFocus ? 'currentColor' : 'none'"
                            aria-hidden="true"
                          />
                        </button>
                      </template>
                      {{ quickTaskFocus ? '取消设为今日焦点' : '同时设为今日焦点' }}
                    </NTooltip>
                  </template>
                </NInput>
                <NButton
                  size="small"
                  type="primary"
                  secondary
                  :loading="creatingTask"
                  :disabled="!quickTaskTitle.trim()"
                  @click="handleQuickAddTask"
                >
                  添加
                </NButton>
              </div>

              <!-- Active Today Tasks -->
              <div v-if="dashboard.data.today_tasks.length > 0" class="task-list">
                <div
                  v-for="task in dashboard.data.today_tasks"
                  :key="task.id"
                  class="task-row"
                  :class="[
                    `prio-${task.priority}`,
                    { 'is-focus-highlight': focusTaskIdSet.has(task.id) },
                  ]"
                  :draggable="!isCompactViewport"
                  @dragstart="handleTaskDragStart($event, task)"
                >
                  <button
                    type="button"
                    class="task-check"
                    :aria-label="`完成任务：${task.title}`"
                    title="标记完成"
                    @click="toggleTaskStatus(task)"
                  >
                    <Circle :size="15" aria-hidden="true" />
                  </button>

                  <button type="button" class="task-body" @click="openEditTask(task)">
                    <span class="task-title">{{ task.title }}</span>
                    <span class="task-meta">
                      <span v-if="dashboard.data.task_focus_minutes?.[task.id] != null" class="due-text tabular-nums">
                        已专注 {{ dashboard.data.task_focus_minutes[task.id] }}m
                      </span>
                      <NTag
                        v-if="delegationByTaskId.get(task.id)"
                        size="tiny"
                        :type="getAiStatusMeta(delegationByTaskId.get(task.id)!.status).tagType"
                        :bordered="false"
                        @click.stop="openDelegateTask(task)"
                      >
                        AI·{{ getAiStatusMeta(delegationByTaskId.get(task.id)!.status).label }}
                      </NTag>
                      <span
                        v-if="task.estimated_minutes"
                        class="due-text tabular-nums"
                      >
                        {{ task.estimated_minutes }}m
                      </span>
                      <span
                        v-if="task.due_date"
                        class="due-text tabular-nums"
                        :class="{ overdue: task.due_date < todayStr }"
                      >
                        {{ task.due_date === todayStr ? '今天' : formatShortDate(task.due_date) }}
                      </span>
                    </span>
                  </button>

                  <div class="task-row-ops">
                    <NTooltip trigger="hover">
                      <template #trigger>
                        <button
                          type="button"
                          class="row-action-btn"
                          :aria-label="`为「${task.title}」安排日程时间`"
                          @click="openScheduleTask(task)"
                        >
                          <CalendarPlus :size="12" aria-hidden="true" />
                        </button>
                      </template>
                      安排时间（或拖到时间线）
                    </NTooltip>

                    <NTooltip trigger="hover">
                      <template #trigger>
                        <button
                          type="button"
                          class="row-action-btn"
                          :class="{ active: Boolean(delegationByTaskId.get(task.id)) }"
                          :aria-label="
                            delegationByTaskId.get(task.id)
                              ? `查看「${task.title}」AI 委派详情`
                              : `将「${task.title}」交给 AI`
                          "
                          @click="openDelegateTask(task)"
                        >
                          <Bot :size="12" aria-hidden="true" />
                        </button>
                      </template>
                      {{ delegationByTaskId.get(task.id) ? '查看 AI 委派进度' : '交给 AI' }}
                    </NTooltip>

                    <NTooltip trigger="hover">
                      <template #trigger>
                        <button
                          type="button"
                          class="row-action-btn row-focus-start"
                          :class="{ active: focusTimer.linkedTaskId === task.id && focusTimer.isRunning }"
                          :aria-label="`针对「${task.title}」开始专注`"
                          @click="startFocusOnTask(task)"
                        >
                          <Play :size="12" aria-hidden="true" />
                        </button>
                      </template>
                      关联此任务并开始专注
                    </NTooltip>

                    <button
                      type="button"
                      class="row-action-btn"
                      :class="{ starred: task.is_today_focus || focusTaskIdSet.has(task.id) }"
                      :aria-pressed="task.is_today_focus || focusTaskIdSet.has(task.id)"
                      :aria-label="task.is_today_focus ? '移出今日焦点' : '设为今日焦点'"
                      :title="task.is_today_focus ? '移出今日焦点' : '设为今日焦点'"
                      @click="toggleTaskFocus(task)"
                    >
                      <Star
                        :size="13"
                        :fill="task.is_today_focus || focusTaskIdSet.has(task.id) ? 'currentColor' : 'none'"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
              </div>

              <div v-else class="compact-empty">
                <NEmpty size="small" description="今日待办已清空，保持节奏或添加新任务" />
              </div>

              <!-- Completed Today Collapsible -->
              <div v-if="dashboard.data.today_completed.length > 0" class="completed-section">
                <button
                  type="button"
                  class="completed-toggle"
                  :aria-expanded="showCompleted"
                  @click="showCompleted = !showCompleted"
                >
                  <CheckCircle2 :size="13" aria-hidden="true" />
                  今日已完成 {{ dashboard.data.today_completed.length }} 项
                  <span>{{ showCompleted ? '收起' : '展开' }}</span>
                </button>
                <div v-if="showCompleted" class="completed-list">
                  <div
                    v-for="task in dashboard.data.today_completed"
                    :key="task.id"
                    class="task-row done"
                  >
                    <button
                      type="button"
                      class="task-check done"
                      :aria-label="`恢复任务：${task.title}`"
                      title="恢复为待办"
                      @click="toggleTaskStatus(task)"
                    >
                      <CheckCircle2 :size="15" aria-hidden="true" />
                    </button>
                    <span class="task-title done">{{ task.title }}</span>
                  </div>
                </div>
              </div>

              <!-- Compact Habit Cards Strip -->
              <div class="habits-strip">
                <div class="habits-strip-head">
                  <span class="habits-label">
                    <Flame :size="13" aria-hidden="true" />
                    今日习惯打卡
                    <span class="habits-progress-meta tabular-nums">
                      {{ checkedHabitsCount }}/{{ dashboard.data.habits.length }}
                    </span>
                  </span>
                  <button type="button" class="text-action" @click="habitModalOpen = true">
                    + 新增习惯
                  </button>
                </div>
                <div v-if="dashboard.data.habits.length > 0" class="habit-cards">
                  <button
                    v-for="habit in dashboard.data.habits"
                    :key="habit.id"
                    type="button"
                    class="habit-card"
                    :class="{ checked: habit.checked_today }"
                    :aria-pressed="habit.checked_today"
                    :style="{ '--habit-color': habit.color || '#0F766E' }"
                    @click="toggleHabitToday(habit)"
                  >
                    <div class="habit-card-top">
                      <span class="habit-indicator" aria-hidden="true">
                        <Check v-if="habit.checked_today" :size="10" />
                      </span>
                      <span class="habit-name">{{ habit.name }}</span>
                      <span class="habit-streak tabular-nums">
                        {{ habit.streak > 0 ? `${habit.streak}天` : '0天' }}
                      </span>
                    </div>
                    <div class="habit-card-meta tabular-nums">
                      <span>{{ habit.checked_today ? '今日已打卡' : '待打卡' }}</span>
                      <span>目标 {{ habit.target_days_per_week }}天/周</span>
                    </div>
                  </button>
                </div>
                <div v-else class="habits-empty">
                  还没有设置每日习惯，点击右上角「+ 新增习惯」开始记录连续打卡。
                </div>
              </div>
            </template>

            <!-- Module: Quick Links -->
            <template v-else-if="widgetItem.i === 'links'">
              <div v-if="linkTabs.length > 1" class="segmented-control link-tabs" role="tablist">
                <button
                  v-for="tab in linkTabs"
                  :key="tab.id"
                  type="button"
                  role="tab"
                  :aria-selected="selectedLinkGroup === tab.id"
                  class="segmented-btn link-tab"
                  :class="{ active: selectedLinkGroup === tab.id }"
                  @click="selectedLinkGroup = tab.id"
                >
                  {{ tab.name }}
                  <span class="tab-count tabular-nums">{{ tab.count }}</span>
                </button>
              </div>

              <div v-if="visibleLinks.length > 0" class="links-grid">
                <div v-for="link in visibleLinks" :key="link.id" class="link-tile">
                  <a
                    :href="link.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="link-anchor"
                  >
                    <LinkBadge
                      :title="link.title"
                      :url="link.url"
                      :icon="link.icon"
                      size="sm"
                    />
                    <span class="link-info">
                      <span class="link-name">{{ link.title }}</span>
                      <span class="link-host">{{ link.description || hostnameOf(link.url) }}</span>
                    </span>
                    <ExternalLink :size="12" class="link-ext" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    class="link-edit-btn"
                    :aria-label="`编辑书签：${link.title}`"
                    title="编辑书签"
                    @click.stop="openEditLink(link)"
                  >
                    <Pencil :size="12" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div v-else class="compact-empty">
                <NEmpty size="small" description="暂无常用导航入口">
                  <template #extra>
                    <NButton size="tiny" secondary @click="openCreateLink">添加第一个书签</NButton>
                  </template>
                </NEmpty>
              </div>
            </template>

            <!-- Module: Pomodoro Focus Timer -->
            <template v-else-if="widgetItem.i === 'focus'">
              <FocusTimerCard
                embedded
                :tasks="dashboard.data.today_tasks"
                :completed-sessions="dashboard.data.focus_summary.completed_sessions"
                :focus-minutes="dashboard.data.focus_summary.focus_minutes"
              />
            </template>

            <!-- Module: Today Timeline -->
            <template v-else-if="widgetItem.i === 'timeline'">
              <DayTimelineCard
                embedded
                :date="todayStr"
                :events="dashboard.data.events"
                :saving-event-ids="savingEventIds"
                @create-at="openCreateEventAt"
                @edit-event="openEditEvent"
                @move-event="handleMoveEvent"
                @drop-task="handleDropTaskOnTimeline"
              />
            </template>

            <!-- Module: Quick Capture Inbox -->
            <template v-else-if="widgetItem.i === 'notes'">
              <div class="capture-box">
                <NInput
                  v-model:value="quickNoteText"
                  type="textarea"
                  size="small"
                  :autosize="{ minRows: 2, maxRows: 4 }"
                  placeholder="随时记录一个灵感、待跟进事项或 Markdown 片段…（Ctrl+Enter 保存）"
                  @keydown="handleNoteKeydown"
                />
                <div class="capture-footer">
                  <span class="capture-hint tabular-nums">
                    <template v-if="quickNoteText.trim().length > 0">
                      {{ quickNoteText.trim().length }} 字 · Ctrl+Enter 速存
                    </template>
                    <template v-else>支持 Markdown · Ctrl+Enter 速存</template>
                  </span>
                  <NButton
                    size="tiny"
                    type="primary"
                    secondary
                    :loading="savingNote"
                    :disabled="!quickNoteText.trim()"
                    @click="handleQuickCapture"
                  >
                    <template #icon><Send :size="12" aria-hidden="true" /></template>
                    存入
                  </NButton>
                </div>
              </div>

              <div v-if="dashboard.data.recent_notes.length > 0" class="recent-notes">
                <div v-for="note in dashboard.data.recent_notes" :key="note.id" class="note-mini">
                  <button
                    type="button"
                    class="note-mini-body"
                    @click="router.push({ path: '/notes', query: { id: note.id } })"
                  >
                    <div class="note-mini-title">
                      {{ note.title || extractNotePreview(note.content, 42) }}
                    </div>
                    <div v-if="note.title" class="note-mini-preview">
                      {{ extractNotePreview(note.content, 68) }}
                    </div>
                    <div class="note-mini-meta">
                      <span>{{ formatRelativeTime(note.updated_at) }}</span>
                      <NTag
                        v-for="tag in note.tags.slice(0, 2)"
                        :key="tag"
                        size="tiny"
                        :bordered="false"
                      >
                        #{{ tag }}
                      </NTag>
                    </div>
                  </button>
                  <NTooltip trigger="hover">
                    <template #trigger>
                      <button
                        type="button"
                        class="note-convert-btn"
                        aria-label="一键转为今日任务"
                        @click="handleConvertNote(note.id)"
                      >
                        <ArrowUpRight :size="14" aria-hidden="true" />
                      </button>
                    </template>
                    一键转为今日任务
                  </NTooltip>
                </div>
              </div>
              <div v-else class="habits-empty" style="margin-top: 8px">
                暂无闪念记录，先随手写下今天冒出来的想法吧。
              </div>
            </template>
          </TodayWidgetFrame>
        </GridItem>
      </GridLayout>
      </template>
    </template>

    <!-- Modals -->
    <TaskModal
      v-model:show="taskModalOpen"
      :task="editingTask"
      :default-focus="defaultTaskFocus"
      :default-due-date="todayStr"
      @saved="refresh"
    />
    <EventModal
      v-model:show="eventModalOpen"
      :event="editingEvent"
      :linked-task="schedulingTask"
      :existing-events="dashboard.data?.events ?? []"
      :default-date="todayStr"
      :default-start-time="defaultEventStart"
      :default-end-time="defaultEventEnd"
      @saved="refresh"
      @deleted="refresh"
    />
    <DailyPlanModal
      v-model:show="dailyPlanModalOpen"
      :date="todayStr"
      @updated="refresh"
    />
    <DailyReviewModal
      v-model:show="dailyReviewModalOpen"
      :date="todayStr"
      @updated="refresh"
      @open-delegation="openDelegationDetail"
    />
    <AiDelegateModal
      v-model:show="aiDelegateModalOpen"
      :source-task="delegatingTask"
      @created="refresh"
    />
    <AiDelegationDetailDrawer
      v-model:show="aiDetailDrawerOpen"
      :delegation-id="activeDelegationId"
      @updated="refresh"
    />
    <CountdownModal v-model:show="countdownModalOpen" @saved="refresh" />
    <HabitModal v-model:show="habitModalOpen" @saved="refresh" />
    <LinkModal
      v-model:show="linkModalOpen"
      :link="editingLink"
      :groups="allGroupsFlat"
      @saved="refresh"
    />
  </div>
</template>

<style scoped>
.skeleton-layout {
  display: flex;
  flex-direction: column;
}

.hud-tile-skeleton {
  min-height: 94px;
}

.today-skeleton-grid {
  position: relative;
  margin: -14px -14px 0;
}

.today-skeleton-card {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: var(--card-pad-y) var(--card-pad-x);
  overflow: hidden;
}

.today-skeleton-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.today-skeleton-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.today-skeleton-grid.is-compact-viewport {
  margin: 0;
  height: auto;
  display: flex;
  flex-direction: column;
  gap: var(--section-gap);
}

.today-skeleton-grid.is-compact-viewport .today-skeleton-card {
  position: static;
  width: 100%;
  height: auto;
}

/* Compact Command Header */
.cockpit-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: var(--section-gap);
}

.cockpit-title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}

.greeting-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}

.date-label {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.cockpit-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.header-count-dot {
  margin-left: 4px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--warning);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.plan-prompt-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 14px;
  margin-bottom: var(--section-gap);
  border-color: var(--accent-border);
  background: linear-gradient(90deg, var(--accent-soft), var(--bg-surface) 60%);
}

.plan-prompt-copy {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-primary);
}

.plan-prompt-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.plan-prompt-ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ai-home-card {
  padding: 10px 14px;
  margin-bottom: var(--section-gap);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-home-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.ai-home-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--text-primary);
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
}

.ai-home-icon {
  color: var(--accent);
}

.ai-home-counts {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ai-idle-meta {
  font-size: 12px;
  color: var(--text-muted);
}

.ai-home-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ai-home-body {
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.ai-home-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-home-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.ai-home-row:hover {
  border-color: var(--accent-border);
  background: var(--bg-surface);
}

.ai-home-row.status-needs_user {
  border-left: 3px solid var(--danger);
}

.ai-home-row.status-pending_acceptance {
  border-left: 3px solid var(--warning);
}

.ai-row-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 260px;
  flex-shrink: 0;
}

.ai-row-snippet {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-row-id {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent);
  flex-shrink: 0;
}

.ai-home-empty {
  font-size: 12.5px;
  color: var(--text-muted);
}

.task-row.is-focus-highlight {
  background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-surface));
  border-color: var(--accent-border);
}

@media (max-width: 640px) {
  .ai-row-snippet {
    display: none;
  }

  .ai-row-title {
    max-width: none;
    flex: 1;
  }
}

/* 4-Tile HUD Strip */
.hud-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--section-gap);
  margin-bottom: var(--section-gap);
}

.hud-tile {
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  transition: border-color 0.16s ease;
}

.hud-tile-active {
  border-color: var(--accent-border);
}

.hud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
}

.hud-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  color: var(--text-muted);
}

.hud-alert {
  color: var(--danger);
  font-weight: 600;
  font-size: 11px;
}

.hud-ok {
  color: var(--text-secondary);
  font-size: 11px;
}

.hud-muted-text {
  color: var(--text-muted);
  font-size: 11px;
}

.hud-accent-text {
  color: var(--accent);
  font-weight: 600;
  font-size: 11.5px;
}

.hud-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--accent);
  font-weight: 600;
  font-size: 11px;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.hud-link-btn {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 500;
  padding: 0;
  cursor: pointer;
}

.hud-link-btn:hover {
  text-decoration: underline;
}

.hud-metric-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.hud-value {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--text-primary);
}

.hud-sub {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.hud-seg-bar {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 3px;
  height: 5px;
}

.hud-seg-cell {
  border-radius: 2px;
  background: var(--bg-subtle);
  transition: background-color 0.2s ease;
}

.hud-seg-cell.filled {
  background: var(--accent);
}

.hud-list {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
}

.hud-focus-item {
  border: none;
  background: transparent;
  padding: 2px 4px;
  margin: 0 -4px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  gap: 6px;
  text-align: left;
  cursor: pointer;
  color: var(--text-primary);
  font-size: 12px;
  transition: background-color 0.12s ease;
}

.hud-focus-item:hover {
  background: var(--bg-subtle);
}

.hud-focus-circle {
  color: var(--accent);
  flex-shrink: 0;
}

.hud-focus-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hud-foot {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hud-cd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  padding: 1px 0;
}

.hud-cd-row:hover .hud-cd-name {
  color: var(--accent);
}

.hud-cd-name {
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hud-cd-days {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  flex-shrink: 0;
}

.hud-cd-days.urgent {
  color: var(--warning);
}

.hud-empty-inline {
  font-size: 12px;
  color: var(--text-muted);
  padding: 4px 0;
}

/* GridLayout Integration */
.today-grid-layout {
  margin: -14px -14px 0;
  --vgl-placeholder-bg: var(--accent);
  --vgl-placeholder-opacity: 14%;
  --vgl-placeholder-z-index: 1;
  --vgl-item-dragging-z-index: 30;
  --vgl-item-dragging-opacity: 100%;
  --vgl-item-resizing-z-index: 25;
  --vgl-item-resizing-opacity: 98%;
  --vgl-resizer-size: 18px;
  --vgl-resizer-border-color: var(--border-strong);
  --vgl-resizer-border-width: 2px;
}

.today-grid-layout:not(.is-grid-animated) {
  transition: none;
}

.today-grid-layout:not(.is-grid-animated) :deep(.vgl-item) {
  transition: none;
}

.today-grid-layout:not(.is-grid-ready):not(.is-compact-viewport)
  :deep(.vgl-item:not(.vgl-item--placeholder)) {
  position: absolute !important;
  top: var(--today-init-top) !important;
  left: var(--today-init-left) !important;
  width: var(--today-init-width) !important;
  height: var(--today-init-height) !important;
  transform: none !important;
  transition: none !important;
}

.today-grid-layout.is-grid-animated
  :deep(.vgl-item:not(.vgl-item--dragging):not(.vgl-item--resizing)) {
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    width 160ms ease,
    height 160ms ease;
}

.today-grid-layout :deep(.vgl-item--dragging),
.today-grid-layout :deep(.vgl-item--resizing) {
  transition: none;
}

.today-grid-layout :deep(.vgl-item--placeholder) {
  border-radius: var(--radius-lg);
  border: 1.5px dashed var(--accent);
  box-sizing: border-box;
  transition:
    transform 140ms ease,
    width 140ms ease,
    height 140ms ease;
}

.today-grid-layout :deep(.vgl-item--dragging .widget-frame) {
  border-color: var(--accent);
  box-shadow: var(--shadow-elevated);
}

.today-grid-layout :deep(.vgl-item--resizing .widget-frame) {
  border-color: var(--accent);
  box-shadow: var(--shadow-elevated);
}

.today-grid-layout :deep(.is-focus-running) {
  border-color: var(--accent-border);
}

.today-grid-layout :deep(.vgl-item--dragging .size-badge),
.today-grid-layout :deep(.vgl-item--resizing .size-badge) {
  opacity: 1;
}

.today-grid-layout :deep(.vgl-item--dragging .widget-drag-handle) {
  cursor: grabbing;
  background: var(--accent-soft);
}

.today-grid-layout :deep(.vgl-item--dragging .drag-grip) {
  opacity: 1;
  color: var(--accent);
}

.today-grid-layout :deep(.vgl-item__resizer) {
  right: 2px;
  bottom: 2px;
  z-index: 8;
  opacity: 0;
  touch-action: none;
  transition: opacity 0.14s ease;
}

.today-grid-layout :deep(.vgl-item:hover .vgl-item__resizer),
.today-grid-layout :deep(.vgl-item--resizing .vgl-item__resizer) {
  opacity: 0.9;
}

.today-grid-layout :deep(.vgl-item__resizer:hover::before),
.today-grid-layout :deep(.vgl-item--resizing .vgl-item__resizer::before) {
  border-color: var(--accent);
}

.today-grid-layout.is-compact-viewport {
  margin: 0;
  height: auto !important;
  display: flex;
  flex-direction: column;
  gap: var(--section-gap);
}

.today-grid-layout.is-compact-viewport :deep(.vgl-item) {
  position: static !important;
  transform: none !important;
  width: 100% !important;
  height: auto !important;
}

.title-count {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.focus-meta-text {
  white-space: nowrap;
}

@container (max-width: 340px) {
  .links-grid {
    grid-template-columns: 1fr;
  }

  .habit-cards {
    grid-template-columns: 1fr;
  }

  .focus-meta-text {
    display: none;
  }

  .capture-hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .today-grid-layout.is-grid-animated
    :deep(.vgl-item:not(.vgl-item--dragging):not(.vgl-item--resizing)),
  .today-grid-layout :deep(.vgl-item--placeholder) {
    transition: none;
  }
}

.header-right {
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

/* Tasks */
.quick-task-bar {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}

.inline-star-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 2px;
}

.inline-star-btn.active {
  color: var(--warning);
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.task-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: var(--row-pad-y) 10px;
  border: 1px solid var(--border-subtle);
  border-left-width: 3px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease;
}

.task-row.prio-high {
  border-left-color: var(--danger);
}

.task-row.prio-medium {
  border-left-color: var(--warning);
}

.task-row.prio-low {
  border-left-color: var(--border-strong);
}

.task-row.done {
  border-left-color: var(--success);
}

.task-row:hover {
  background: var(--bg-subtle);
}

.task-check {
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  min-height: 22px;
  padding: 2px;
  border-radius: 999px;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    color 0.12s ease,
    transform 0.12s ease;
}

.task-check:hover {
  color: var(--accent);
}

.task-check:active {
  transform: scale(0.9);
}

.task-check.done {
  color: var(--success);
}

.task-body {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}

.task-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-title.done {
  color: var(--text-muted);
  text-decoration: line-through;
  font-weight: 400;
}

.task-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.due-text {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.due-text.overdue {
  color: var(--danger);
  font-weight: 600;
}

.task-row-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.row-action-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  min-width: 24px;
  min-height: 24px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition:
    opacity 0.14s ease,
    color 0.14s ease,
    background-color 0.14s ease;
}

.task-row:hover .row-action-btn,
.task-row:focus-within .row-action-btn,
.row-action-btn.starred,
.row-action-btn.active {
  opacity: 1;
}

.row-action-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.row-focus-start:hover,
.row-focus-start.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.row-action-btn.starred {
  color: var(--warning);
}

@media (max-width: 767px), (hover: none) {
  .row-action-btn {
    opacity: 1;
    min-width: 28px;
    min-height: 28px;
  }
}

.completed-section {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.completed-toggle {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  padding: 2px 4px;
}

.completed-toggle:hover {
  color: var(--text-primary);
}

.completed-list {
  margin-top: var(--list-gap);
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.compact-empty {
  padding: 16px 0;
}

/* Compact Habit Cards Strip */
.habits-strip {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.habits-strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.habits-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.habits-progress-meta {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
}

.text-action {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  padding: 0;
}

.habit-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: var(--list-gap);
}

.habit-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    transform 0.12s ease;
}

.habit-card:hover {
  border-color: var(--habit-color);
}

.habit-card:active {
  transform: scale(0.985);
}

.habit-card.checked {
  border-color: color-mix(in srgb, var(--habit-color) 42%, var(--border-subtle));
  background: color-mix(in srgb, var(--habit-color) 11%, var(--bg-surface));
}

.habit-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.habit-indicator {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  border: 1.5px solid var(--habit-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
}

.habit-card.checked .habit-indicator {
  background: var(--habit-color);
}

.habit-name {
  flex: 1;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.habit-streak {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.habit-card.checked .habit-streak {
  color: var(--habit-color);
}

.habit-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-muted);
}

.habits-empty {
  font-size: 12px;
  color: var(--text-muted);
}

/* Quick Links */
.link-tabs {
  flex-wrap: wrap;
  margin-bottom: 10px;
  align-self: flex-start;
}

.link-tab {
  font-size: 11.5px;
  padding: 3px 8px;
  min-height: 24px;
}

.tab-count {
  font-size: 10.5px;
  opacity: 0.7;
}

.links-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: var(--list-gap);
}

.link-tile {
  position: relative;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.link-tile:hover {
  border-color: var(--border-strong);
  background: var(--bg-surface);
}

.link-anchor {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  min-width: 0;
}

.link-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.link-name {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.link-host {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.link-ext {
  color: var(--text-muted);
  opacity: 0;
  flex-shrink: 0;
  transition: opacity 0.14s ease;
}

.link-tile:hover .link-ext {
  opacity: 1;
}

.link-edit-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  width: 22px;
  height: 22px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.14s ease,
    color 0.14s ease;
}

.link-tile:hover .link-edit-btn,
.link-tile:focus-within .link-edit-btn {
  opacity: 1;
}

.link-edit-btn:hover {
  color: var(--accent);
}

/* Quick Capture */
.capture-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.capture-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.capture-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.recent-notes {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.note-mini {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  transition: border-color 0.12s ease;
}

.note-mini:hover {
  border-color: var(--border-strong);
}

.note-mini-body {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
}

.note-mini-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-mini-preview {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-mini-meta {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.note-convert-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  min-width: 24px;
  min-height: 24px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.note-convert-btn:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

@media (max-width: 1120px) {
  .hud-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 600px) {
  .hud-grid {
    grid-template-columns: 1fr;
  }
}

/* v1.4 本周目标进展 */
.weekly-goals-card {
  padding: 14px 16px;
  margin-bottom: var(--section-gap);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.weekly-goals-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.weekly-goals-title-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.weekly-goals-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.weekly-goals-range {
  font-size: 11.5px;
  color: var(--text-muted);
}

.weekly-goals-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
}

.weekly-goals-link:hover {
  text-decoration: underline;
}

.weekly-goals-summary {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary);
}

.weekly-goals-summary strong {
  color: var(--text-primary);
}

.weekly-goals-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.weekly-goal-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
}

.weekly-goal-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.weekly-goal-title-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.weekly-goal-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  text-decoration: none;
  overflow-wrap: anywhere;
}

.weekly-goal-title:hover {
  color: var(--accent);
}

.weekly-goal-progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.weekly-goal-bar {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-hover);
  overflow: hidden;
}

.weekly-goal-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}

.weekly-goal-percent {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.weekly-goal-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}

@media (max-width: 767px) {
  .weekly-goals-list {
    grid-template-columns: 1fr;
  }
}
</style>
