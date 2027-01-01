<script setup lang="ts">
import type { Task } from '@dashboard/shared';
import type {
  ReplanTrigger,
  WeeklyPlan,
  WeeklyPlanAllocation,
  WeeklyPlanApplyResult,
  WeeklyPlanSuggestion,
} from './types';
import {
  buildWeeklyApplyInput,
  cloneAllocations,
  computeDayLoads,
  deriveDailyFocusFromAllocations,
  diffAllocations,
  formatDuration,
  getBusinessNowMinutes,
  getBusinessToday,
  getMondayOf,
  getSundayOf,
  getWeekDateList,
  moveAllocationToDate,
  REPLAN_TRIGGER_HINTS,
  REPLAN_TRIGGER_LABELS,
  REPLAN_TRIGGER_NEEDS_TASK,
  isFixedEventBlocking,
  toggleAllocationFocus,
  updateAllocationTime,
  validateWeeklyPlanEdits,
} from './engine';
import {
  describeV14Error,
  isConflictError,
  isEndpointUnavailableError,
  v14Api,
} from './api';
import {
  AlertTriangle,
  ArrowRight,
  CalendarRange,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  WifiOff,
  X,
  Zap,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NModal,
  NPopconfirm,
  NSelect,
  NSkeleton,
  NTag,
  NTimePicker,
  useDialog,
  useMessage,
} from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { formatShortDate, getWeekdayLabel } from '@/utils/date';
import ReplanModal from './ReplanModal.vue';

const props = withDefaults(
  defineProps<{
    show: boolean;
    initialWeekStart?: string | null;
    includePreviousSuggestions?: boolean;
    seedSuggestions?: WeeklyPlanSuggestion[];
  }>(),
  {
    initialWeekStart: null,
    includePreviousSuggestions: true,
    seedSuggestions: () => [],
  },
);

const emit = defineEmits<{
  'update:show': [value: boolean];
  applied: [result: WeeklyPlanApplyResult];
  changed: [];
}>();

const message = useMessage();
const dialog = useDialog();

const todayStr = ref(getBusinessToday());
const nowMinutes = ref(getBusinessNowMinutes());
const weekStart = ref(getMondayOf(todayStr.value));
const workStart = ref('09:00');
const workEnd = ref('18:00');
const bufferRatio = ref(0.2);

const plan = ref<WeeklyPlan | null>(null);
const allocations = ref<WeeklyPlanAllocation[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const unavailable = ref(false);
const conflictError = ref<string | null>(null);
const applying = ref(false);
const confirmMode = ref(false);
const overloadAcknowledged = ref(false);
const appliedResult = ref<WeeklyPlanApplyResult | null>(null);
const announceText = ref('');
const allTasks = ref<Array<{ id: string; title: string }>>([]);

// drag & drop
const dragId = ref<string | null>(null);
const dragOverDate = ref<string | null>(null);
const openTimeEditId = ref<string | null>(null);

// mobile day view
const MOBILE_QUERY = '(max-width: 767px)';
const isMobileViewport = ref(false);
let mobileMediaQuery: MediaQueryList | null = null;
const selectedMobileDate = ref(weekStart.value);

// replan
const pendingTrigger = ref<ReplanTrigger | null>(null);
const replanTaskId = ref<string | null>(null);
const replanModalOpen = ref(false);
const replanChanged = ref(false);
const activeReplanTrigger = ref<ReplanTrigger>('week_unreachable');

const weekDates = computed(() => getWeekDateList(weekStart.value));
const weekEnd = computed(() => getSundayOf(weekStart.value));
const isCurrentOrFutureWeek = computed(() => weekStart.value >= getMondayOf(todayStr.value));

const workTimeOptions = computed(() => {
  const list: string[] = [];
  for (let h = 6; h <= 22; h += 1) {
    list.push(`${String(h).padStart(2, '0')}:00`);
    if (h < 22) list.push(`${String(h).padStart(2, '0')}:30`);
  }
  return list;
});
const workStartOptions = computed(() =>
  workTimeOptions.value.filter((t) => t < '14:00').map((t) => ({ label: t, value: t })),
);
const workEndOptions = computed(() =>
  workTimeOptions.value.filter((t) => t > '14:00').map((t) => ({ label: t, value: t })),
);
const bufferOptions = [
  { label: '10% 机动', value: 0.1 },
  { label: '20% 机动', value: 0.2 },
  { label: '30% 机动', value: 0.3 },
];

const dayLoads = computed(() =>
  plan.value ? computeDayLoads(plan.value, allocations.value, weekDates.value) : [],
);
const loadByDate = computed(() => new Map(dayLoads.value.map((d) => [d.date, d])));

const validation = computed(() => {
  if (!plan.value) return { errors: [] as string[], warnings: [] as string[], overload: false };
  return validateWeeklyPlanEdits(
    plan.value,
    allocations.value,
    deriveDailyFocusFromAllocations(allocations.value, weekDates.value),
    todayStr.value,
    nowMinutes.value,
  );
});

const diff = computed(() =>
  plan.value
    ? diffAllocations(
        plan.value.allocations,
        allocations.value,
        deriveDailyFocusFromAllocations(plan.value.allocations, weekDates.value),
        deriveDailyFocusFromAllocations(allocations.value, weekDates.value),
      )
    : { entries: [], hasChanges: false, addedCount: 0, removedCount: 0, changedCount: 0 },
);
const hasUnsavedChanges = computed(() => diff.value.hasChanges);

const fixedEventsByDate = computed(() => {
  const map = new Map<string, WeeklyPlan['summary']['fixed_events']>();
  for (const ev of plan.value?.summary.fixed_events ?? []) {
    const list = map.get(ev.date) ?? [];
    list.push(ev);
    map.set(ev.date, list);
  }
  return map;
});

const previousSuggestions = computed<WeeklyPlanSuggestion[]>(() => {
  const list: WeeklyPlanSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of [...(plan.value?.previous_week_suggestions ?? []), ...props.seedSuggestions]) {
    const key = `${item.id}|${item.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(item);
  }
  return list;
});

const visibleBoardDates = computed(() =>
  isMobileViewport.value ? [selectedMobileDate.value] : weekDates.value,
);

const hasPastSource = computed(() => allocations.value.some((a) => a.date < todayStr.value));

const moveDateOptions = computed(() =>
  weekDates.value.map((date) => ({
    label: `${getWeekdayLabel(date)} ${formatShortDate(date)}${date < todayStr.value ? '（已过）' : ''}${date === todayStr.value ? ' · 今天' : ''}`,
    value: date,
    disabled: date < todayStr.value,
  })),
);

const replanTaskOptions = computed(() => {
  const map = new Map<string, string>();
  for (const task of allTasks.value) map.set(task.id, task.title);
  for (const item of plan.value?.focus_items ?? []) map.set(item.task_id, item.title);
  for (const item of allocations.value) map.set(item.task_id, item.title);
  for (const item of plan.value?.summary.previous_week_leftovers.items ?? []) {
    if (!map.has(item.task_id)) map.set(item.task_id, item.title);
  }
  return Array.from(map.entries()).map(([value, label]) => ({ label, value }));
});

const replanTaskTitle = computed(
  () => replanTaskOptions.value.find((o) => o.value === replanTaskId.value)?.label ?? null,
);

const capacityTotals = computed(() => {
  const totals = { available: 0, buffer: 0, allocatable: 0, planned: 0 };
  for (const load of dayLoads.value) {
    if (load.isPast || !load.capacity) continue;
    totals.available += load.capacity.available_minutes;
    totals.buffer += load.capacity.buffer_minutes;
    totals.allocatable += load.capacity.allocatable_minutes;
    totals.planned += load.allocatedMinutes;
  }
  return totals;
});

function loadMobileState(): void {
  isMobileViewport.value = Boolean(mobileMediaQuery?.matches);
}

function resetMobileDate(): void {
  const today = todayStr.value;
  selectedMobileDate.value =
    today >= weekStart.value && today <= weekEnd.value ? today : weekStart.value;
}

function findNextAvailableDate(fromIndex = 0): string | null {
  const dates = weekDates.value;
  for (let i = fromIndex; i < dates.length; i += 1) {
    const d = dates[i]!;
    if (d >= todayStr.value) return d;
  }
  return null;
}

function ensureMobileDateValid(): void {
  if (selectedMobileDate.value < weekStart.value || selectedMobileDate.value > weekEnd.value) {
    resetMobileDate();
  }
}

let previewRequestSeq = 0;
let previewAbort: AbortController | null = null;

function invalidatePreviewRequest(): void {
  previewRequestSeq += 1;
  if (previewAbort) {
    previewAbort.abort();
    previewAbort = null;
  }
  loading.value = false;
}

async function loadPreview(): Promise<void> {
  if (!props.show) return;
  invalidatePreviewRequest();
  const seq = previewRequestSeq;
  const controller = new AbortController();
  previewAbort = controller;
  loading.value = true;
  error.value = null;
  conflictError.value = null;
  unavailable.value = false;
  appliedResult.value = null;
  confirmMode.value = false;
  overloadAcknowledged.value = false;
  pendingTrigger.value = null;
  replanTaskId.value = null;
  openTimeEditId.value = null;
  try {
    const res = await v14Api.previewWeeklyPlan(
      {
        week_start: weekStart.value,
        work_start: workStart.value,
        work_end: workEnd.value,
        buffer_ratio: bufferRatio.value,
        include_previous_suggestions: props.includePreviousSuggestions,
      },
      controller.signal,
    );
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    plan.value = res;
    allocations.value = cloneAllocations(res);
    dragId.value = null;
    dragOverDate.value = null;
    ensureMobileDateValid();
    if (!isMobileViewport.value) {
      const next = findNextAvailableDate();
      if (next) selectedMobileDate.value = next;
    }
  } catch (err) {
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    plan.value = null;
    allocations.value = [];
    if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '生成周规划预览失败');
    }
  } finally {
    if (seq === previewRequestSeq) {
      loading.value = false;
      if (previewAbort === controller) previewAbort = null;
    }
  }
}

async function loadAllTasks(): Promise<void> {
  try {
    const res = await api.listTasks({ scope: 'all', limit: 300 });
    const tasks: Task[] = res.data;
    allTasks.value = tasks
      .filter((t) => t.status !== 'cancelled')
      .map((t) => ({ id: t.id, title: t.title }));
  } catch {
    allTasks.value = [];
  }
}

function openWithDefaults(): void {
  todayStr.value = getBusinessToday();
  nowMinutes.value = getBusinessNowMinutes();
  const monday = getMondayOf(todayStr.value);
  weekStart.value = props.initialWeekStart ? getMondayOf(props.initialWeekStart) : monday;
  workStart.value = '09:00';
  workEnd.value = '18:00';
  bufferRatio.value = 0.2;
  selectedMobileDate.value = weekStart.value;
  resetMobileDate();
  dragId.value = null;
  dragOverDate.value = null;
  openTimeEditId.value = null;
  pendingTrigger.value = null;
  replanTaskId.value = null;
  void loadPreview();
  void loadAllTasks();
}

watch(
  () => [props.show, props.initialWeekStart] as const,
  ([visible]) => {
    invalidatePreviewRequest();
    if (!visible) return;
    openWithDefaults();
  },
  { immediate: true },
);

function confirmDiscardIfNeeded(run: () => void): void {
  if (!hasUnsavedChanges.value || appliedResult.value) {
    run();
    return;
  }
  dialog.warning({
    title: '放弃未确认的调整？',
    content: '当前有尚未确认应用的手动调整，继续操作将丢弃这些本地修改，不会影响已保存数据。',
    positiveText: '丢弃并继续',
    negativeText: '继续编辑',
    onPositiveClick: run,
  });
}

function shiftWeek(delta: number): void {
  if (loading.value || applying.value) return;
  confirmDiscardIfNeeded(() => {
    const [y, m, d] = weekStart.value.split('-').map(Number);
    const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + delta * 7));
    const next = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    weekStart.value = next;
    resetMobileDate();
    void loadPreview();
  });
}

function goThisWeek(): void {
  if (loading.value || applying.value) return;
  const target = getMondayOf(todayStr.value);
  if (target === weekStart.value) return;
  confirmDiscardIfNeeded(() => {
    weekStart.value = target;
    resetMobileDate();
    void loadPreview();
  });
}

function refreshPreview(): void {
  if (loading.value || applying.value) return;
  confirmDiscardIfNeeded(() => {
    void loadPreview();
  });
}

function handleMove(allocationId: string, targetDate: string): void {
  if (!plan.value || applying.value) return;
  todayStr.value = getBusinessToday();
  nowMinutes.value = getBusinessNowMinutes();
  if (targetDate === allocations.value.find((a) => a.allocation_id === allocationId)?.date) return;
  const result = moveAllocationToDate(allocations.value, allocationId, targetDate, {
    today: todayStr.value,
    weekStart: weekStart.value,
    weekEnd: weekEnd.value,
    nowMinutes: nowMinutes.value,
    fixedEvents: plan.value.summary.fixed_events,
  });
  if (!result.ok) {
    message.warning(result.error ?? '无法移动到该日期');
    return;
  }
  allocations.value = result.allocations;
  const moved = result.allocations.find((a) => a.allocation_id === allocationId);
  announceText.value = moved ? `已将「${moved.title}」移动到 ${targetDate} ${moved.start_time}-${moved.end_time}` : '';
  message.success(announceText.value);
}

function handleTimeChange(allocationId: string, startTime: string, endTime: string): void {
  if (!plan.value || applying.value) return;
  todayStr.value = getBusinessToday();
  nowMinutes.value = getBusinessNowMinutes();
  const current = allocations.value.find((a) => a.allocation_id === allocationId);
  if (!current) return;
  const cap = plan.value.summary.daily_capacity.find((c) => c.date === current.date);
  const result = updateAllocationTime(
    allocations.value,
    allocationId,
    current.date,
    startTime,
    endTime,
    {
      today: todayStr.value,
      weekStart: weekStart.value,
      weekEnd: weekEnd.value,
      nowMinutes: nowMinutes.value,
      fixedEvents: plan.value.summary.fixed_events,
      workStart: cap?.work_start ?? workStart.value,
      workEnd: cap?.work_end ?? workEnd.value,
    },
  );
  if (!result.ok) {
    message.warning(result.error ?? '无法调整排程时间');
    return;
  }
  allocations.value = result.allocations;
  const updated = result.allocations.find((a) => a.allocation_id === allocationId);
  announceText.value = updated
    ? `已将「${updated.title}」时间调整为 ${updated.start_time}-${updated.end_time}（${updated.minutes} 分钟）`
    : '';
  message.success(announceText.value);
}

function handleRemoveAllocation(allocationId: string): void {
  if (applying.value) return;
  const target = allocations.value.find((a) => a.allocation_id === allocationId);
  if (!target) return;
  if (target.date < todayStr.value) {
    message.warning('已过去的排程不可移除');
    return;
  }
  allocations.value = allocations.value.filter((a) => a.allocation_id !== allocationId);
  if (openTimeEditId.value === allocationId) openTimeEditId.value = null;
  announceText.value = `已从本周计划中移除「${target.title}」的排程（可重新生成预览恢复）`;
  message.info('已移除该排程，确认应用后生效');
}

function handleToggleFocus(allocationId: string): void {
  if (applying.value) return;
  const result = toggleAllocationFocus(allocations.value, allocationId, weekDates.value);
  if (!result.ok) {
    message.warning(result.error ?? '无法设置重点任务');
    return;
  }
  allocations.value = result.allocations;
  const target = result.allocations.find((a) => a.allocation_id === allocationId);
  announceText.value = target
    ? `${target.title}${target.is_focus ? '已设为' : '已取消'}每日重点`
    : '';
}

function handleDragStart(event: DragEvent, allocation: WeeklyPlanAllocation): void {
  if (applying.value) {
    event.preventDefault();
    return;
  }
  if (allocation.date < todayStr.value) {
    event.preventDefault();
    message.warning('已过去的排程不可拖动');
    return;
  }
  dragId.value = allocation.allocation_id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', allocation.allocation_id);
  }
}

function handleDragOver(event: DragEvent, date: string): void {
  if (!dragId.value || date < todayStr.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  dragOverDate.value = date;
}

function handleDrop(event: DragEvent, date: string): void {
  event.preventDefault();
  const id = dragId.value || event.dataTransfer?.getData('text/plain') || '';
  dragId.value = null;
  dragOverDate.value = null;
  if (id) handleMove(id, date);
}

function handleDragEnd(): void {
  dragId.value = null;
  dragOverDate.value = null;
}

function openConfirm(): void {
  if (!plan.value) return;
  todayStr.value = getBusinessToday();
  nowMinutes.value = getBusinessNowMinutes();
  if (validation.value.errors.length > 0) {
    message.warning(`请先修正 ${validation.value.errors.length} 项排程问题`);
    return;
  }
  overloadAcknowledged.value = false;
  confirmMode.value = true;
}

/**
 * 弹窗可能长时间停留，任何移动/改时段/确认前都按当前业务时钟重新校验。
 * 保持同步语义：确认按钮依赖同步进入 applying 状态来阻止重复提交。
 */
function syncBusinessClock(): boolean {
  const today = getBusinessToday();
  todayStr.value = today;
  nowMinutes.value = getBusinessNowMinutes();
  const monday = getMondayOf(today);
  if (weekStart.value >= monday) return true;
  message.warning('当前周已过去，已刷新到最新一周，请重新确认排程');
  weekStart.value = monday;
  selectedMobileDate.value = monday;
  resetMobileDate();
  confirmMode.value = false;
  void loadPreview();
  return false;
}

async function confirmApply(): Promise<void> {
  if (!plan.value || applying.value) return;
  if (!syncBusinessClock()) return;
  if (!plan.value) return;
  if (validation.value.errors.length > 0) {
    message.warning('存在排程冲突或无效时间，请返回调整');
    return;
  }
  if (validation.value.overload && !overloadAcknowledged.value) {
    message.warning('请先勾选确认已知晓超载安排');
    return;
  }
  if (plan.value.allocations.length > 0 && allocations.value.length === 0) {
    message.warning('已移除全部排程：至少保留 1 项排程后再确认应用');
    return;
  }
  applying.value = true;
  conflictError.value = null;
  error.value = null;
  try {
    // 服务端拒绝写入已过去日期的每日计划，因此仅提交今天及之后的每日重点
    const focusRows = deriveDailyFocusFromAllocations(allocations.value, weekDates.value).filter(
      (row) => row.date >= todayStr.value,
    );
    const input = buildWeeklyApplyInput(plan.value, allocations.value, focusRows);
    const result = await v14Api.applyWeeklyPlan(plan.value.id, input);
    appliedResult.value = result;
    confirmMode.value = false;
    if (result.deduplicated) {
      message.info('该周计划已应用过（幂等去重），未重复创建日程或覆盖每日排程');
    } else {
      message.success('周计划已确认应用到每日排程');
    }
    plan.value = result.plan;
    allocations.value = cloneAllocations(result.plan);
    emit('applied', result);
    emit('changed');
  } catch (err) {
    if (isConflictError(err)) {
      conflictError.value = describeV14Error(err, '本周排程基线已变化，请重新加载预览后再确认');
    } else if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '应用周计划失败');
    }
  } finally {
    applying.value = false;
  }
}

function reloadAfterConflict(): void {
  if (applying.value) return;
  confirmMode.value = false;
  void loadPreview();
}

function startReplan(trigger: ReplanTrigger): void {
  if (!plan.value || appliedResult.value) return;
  pendingTrigger.value = trigger;
  replanTaskId.value = null;
  if (!REPLAN_TRIGGER_NEEDS_TASK[trigger]) {
    activeReplanTrigger.value = trigger;
    replanModalOpen.value = true;
  }
}

function openPendingReplan(): void {
  if (!pendingTrigger.value) return;
  if (REPLAN_TRIGGER_NEEDS_TASK[pendingTrigger.value] && !replanTaskId.value) {
    message.warning('请先选择要调整的任务');
    return;
  }
  activeReplanTrigger.value = pendingTrigger.value;
  replanModalOpen.value = true;
}

function handleReplanApplied(): void {
  emit('changed');
  replanChanged.value = true;
}

function handleReplanShowChange(value: boolean): void {
  replanModalOpen.value = value;
  if (!value) {
    pendingTrigger.value = null;
    replanTaskId.value = null;
    // 重排结果在关闭预览后再刷新周规划，避免覆盖重排弹窗里的已应用结果
    if (replanChanged.value) {
      replanChanged.value = false;
      void loadPreview();
    }
  }
}

function requestClose(): void {
  if (applying.value) return;
  if (confirmMode.value) {
    confirmMode.value = false;
    return;
  }
  if (!appliedResult.value && hasUnsavedChanges.value) {
    dialog.warning({
      title: '关闭周规划？',
      content: '尚未确认应用的本地调整将被丢弃，不会写入每日排程。',
      positiveText: '丢弃并关闭',
      negativeText: '继续编辑',
      onPositiveClick: () => emit('update:show', false),
    });
    return;
  }
  emit('update:show', false);
}

function handleModalShowChange(value: boolean): void {
  if (value) {
    emit('update:show', true);
    return;
  }
  requestClose();
}

function handleFinishAfterApply(): void {
  emit('update:show', false);
}

function selectMobileDate(date: string): void {
  selectedMobileDate.value = date;
}

function focusItemsForDate(date: string): string[] {
  return allocations.value
    .filter((a) => a.date === date && a.is_focus)
    .map((a) => a.title);
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mobileMediaQuery = window.matchMedia(MOBILE_QUERY);
    loadMobileState();
    mobileMediaQuery.addEventListener('change', loadMobileState);
  }
});

onUnmounted(() => {
  mobileMediaQuery?.removeEventListener('change', loadMobileState);
});
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="周一规划 · 本周排程"
    style="width: 1140px; max-width: calc(100dvw - 12px)"
    :bordered="true"
    :content-style="{ maxHeight: '78dvh', overflowY: 'auto' }"
    @update:show="handleModalShowChange"
  >
    <div class="wp-body">
      <!-- Top bar: week nav + capacity settings -->
      <div class="wp-topbar">
        <div class="week-nav">
          <NButton
            size="small"
            quaternary
            aria-label="上一周"
            :disabled="loading || applying"
            @click="shiftWeek(-1)"
          >
            <template #icon><ChevronLeft :size="15" /></template>
          </NButton>
          <span class="week-label tabular-nums">
            <CalendarRange :size="14" aria-hidden="true" />
            {{ weekStart }} ~ {{ weekEnd }}
            <NTag v-if="isCurrentOrFutureWeek" size="small" :bordered="false" type="primary">本周</NTag>
          </span>
          <NButton
            size="small"
            quaternary
            aria-label="下一周"
            :disabled="loading || applying"
            @click="shiftWeek(1)"
          >
            <template #icon><ChevronRight :size="15" /></template>
          </NButton>
          <NButton
            v-if="weekStart !== getMondayOf(todayStr)"
            size="small"
            secondary
            :disabled="loading || applying"
            @click="goThisWeek"
          >
            回到本周
          </NButton>
        </div>

        <div class="capacity-controls">
          <span class="control-label">每日可工作</span>
          <NSelect
            v-model:value="workStart"
            :options="workStartOptions"
            size="small"
            class="time-select"
            :disabled="loading || applying"
          />
          <span class="control-sep">至</span>
          <NSelect
            v-model:value="workEnd"
            :options="workEndOptions"
            size="small"
            class="time-select"
            :disabled="loading || applying"
          />
          <NSelect
            v-model:value="bufferRatio"
            :options="bufferOptions"
            size="small"
            class="buffer-select"
            :disabled="loading || applying"
          />
          <NPopconfirm @positive-click="refreshPreview">
            <template #trigger>
              <NButton size="small" secondary :loading="loading" :disabled="loading || applying">
                <template #icon><RefreshCw :size="13" /></template>
                重新生成
              </NButton>
            </template>
            按当前容量设置重新生成预览并丢弃未确认的手动调整？
          </NPopconfirm>
        </div>
      </div>

      <!-- 接口未就绪 -->
      <section v-if="unavailable" class="state-box" role="status">
        <WifiOff :size="24" class="state-icon warn" aria-hidden="true" />
        <h3>周规划服务尚未就绪</h3>
        <p>
          当前服务端尚未提供 v1.4 周规划接口，未改动任何日程或每日排程；原有日历、每日计划与任务功能不受影响。
        </p>
        <NButton size="small" type="primary" @click="loadPreview">
          <template #icon><RefreshCw :size="13" /></template>
          重新检测
        </NButton>
      </section>

      <!-- 加载 -->
      <div v-else-if="loading && !plan" class="wp-skeleton">
        <NSkeleton text :repeat="8" />
      </div>

      <!-- 常规错误 -->
      <section v-else-if="error && !plan" class="state-box" role="alert">
        <AlertTriangle :size="24" class="state-icon danger" aria-hidden="true" />
        <h3>生成周规划预览失败</h3>
        <p>{{ error }}</p>
        <NButton size="small" type="primary" @click="loadPreview">重试</NButton>
      </section>

      <template v-else-if="plan">
        <!-- 已应用结果 -->
        <section v-if="appliedResult" class="applied-banner" aria-live="polite">
          <CheckCircle2 :size="20" class="applied-icon" aria-hidden="true" />
          <div class="applied-copy">
            <strong>
              {{ appliedResult.deduplicated ? '该周计划此前已应用（未重复写入）' : '周计划已确认应用' }}
            </strong>
            <span class="tabular-nums">
              新建日程 {{ appliedResult.created_events.length }} 项 · 更新每日排程
              {{ appliedResult.daily_plans.length }} 天
              <template v-if="appliedResult.deduplicated_items.length > 0">
                · 自动跳过重复项 {{ appliedResult.deduplicated_items.length }} 项
              </template>
            </span>
          </div>
          <NButton size="small" type="primary" @click="handleFinishAfterApply">完成</NButton>
        </section>

        <!-- 冲突提示 -->
        <NAlert v-if="error" type="error" :bordered="false" :title="error">
          <div class="alert-row">
            <span>当前手动调整已保留，可按提示修改后重新应用，或刷新最新预览。</span>
            <NButton size="small" :disabled="applying" @click="error = null">保留编辑</NButton>
          </div>
        </NAlert>
        <NAlert v-if="conflictError" type="warning" :bordered="false" title="本周排程基线已变化">
          <div class="alert-row">
            <span>{{ conflictError }}。请重新加载最新预览后再确认，当前手动调整不会自动覆盖服务端数据。</span>
            <NButton size="small" @click="reloadAfterConflict">重新加载预览</NButton>
          </div>
        </NAlert>

        <!-- 确认视图 -->
        <template v-if="confirmMode">
          <section class="confirm-panel surface-card">
            <div class="confirm-head">
              <div>
                <h3 class="confirm-title">确认应用到每日排程</h3>
                <p class="confirm-sub">
                  以下调整仅在点击「确认应用」后才写入：将创建 / 更新对应日程，并把每日重点写入每日计划（同任务同一天去重）。
                </p>
              </div>
              <NButton size="small" quaternary :disabled="applying" @click="confirmMode = false">
                返回调整
              </NButton>
            </div>

            <div class="confirm-metrics tabular-nums">
              <span>生效排程 {{ allocations.length }} 项</span>
              <span>调整 {{ diff.entries.length }} 项</span>
              <span>已排 {{ formatDuration(allocations.reduce((sum, a) => sum + a.minutes, 0)) }}</span>
              <span v-if="validation.overload" class="overload-text">存在超载日期</span>
            </div>

            <div v-if="diff.entries.length === 0" class="empty-inline">
              尚未做手动调整，确认后将按推荐排程写入每日排程与每日重点。
            </div>
            <ul v-else class="diff-list">
              <li v-for="entry in diff.entries" :key="`${entry.kind}-${entry.allocation_id}`" class="diff-item">
                <NTag
                  size="small"
                  :bordered="false"
                  :type="
                    entry.kind === 'added'
                      ? 'info'
                      : entry.kind === 'removed'
                        ? 'error'
                        : entry.kind === 'focus_changed'
                          ? 'success'
                          : 'warning'
                  "
                >
                  {{
                    entry.kind === 'added'
                      ? '新排入'
                      : entry.kind === 'removed'
                        ? '移除'
                        : entry.kind === 'focus_changed'
                          ? '每日重点'
                          : entry.kind === 'moved'
                            ? '跨日移动'
                            : '改时'
                  }}
                </NTag>
                <span class="diff-title">{{ entry.title }}</span>
                <span class="diff-values tabular-nums">
                  {{ entry.before }}
                  <ArrowRight :size="12" aria-hidden="true" />
                  {{ entry.after }}
                </span>
              </li>
            </ul>

            <div v-if="validation.errors.length > 0" class="issue-box error" role="alert">
              <strong>需先修正的问题</strong>
              <ul>
                <li v-for="(err, idx) in validation.errors" :key="idx">{{ err }}</li>
              </ul>
            </div>

            <div v-if="validation.warnings.length > 0" class="issue-box warning" role="status">
              <strong>超载与提醒</strong>
              <ul>
                <li v-for="(warn, idx) in validation.warnings" :key="idx">{{ warn }}</li>
              </ul>
              <label v-if="validation.overload" class="overload-ack">
                <input v-model="overloadAcknowledged" type="checkbox" :disabled="applying" />
                <span>我已知晓超载日期，仍要按当前安排确认应用</span>
              </label>
            </div>

          </section>
        </template>

        <!-- 规划视图 -->
        <template v-else-if="!appliedResult">
          <!-- 概览指标 -->
          <section class="wp-metrics tabular-nums" aria-label="周规划概览">
            <div class="metric-tile">
              <span class="metric-label">上周遗留</span>
              <strong>{{ plan.summary.previous_week_leftovers.count }} 项</strong>
              <span class="metric-sub">{{ formatDuration(plan.summary.previous_week_leftovers.minutes) }}</span>
            </div>
            <div class="metric-tile">
              <span class="metric-label">到期目标 / 里程碑</span>
              <strong>{{ plan.summary.due_goals.length }} / {{ plan.summary.due_milestones.length }}</strong>
              <span class="metric-sub">本周需关注</span>
            </div>
            <div class="metric-tile">
              <span class="metric-label">本周可用</span>
              <strong>{{ formatDuration(capacityTotals.available) }}</strong>
              <span class="metric-sub">机动 {{ formatDuration(capacityTotals.buffer) }}</span>
            </div>
            <div class="metric-tile" :class="{ warn: capacityTotals.planned > capacityTotals.allocatable }">
              <span class="metric-label">已排 / 可排</span>
              <strong>{{ formatDuration(capacityTotals.planned) }} / {{ formatDuration(capacityTotals.allocatable) }}</strong>
              <span class="metric-sub">
                {{ capacityTotals.planned > capacityTotals.allocatable ? '已超载，请调整或确认' : '余量充足' }}
              </span>
            </div>
            <div class="metric-tile" :class="{ warn: plan.summary.totals.unallocated_minutes > 0 }">
              <span class="metric-label">未排入</span>
              <strong>{{ formatDuration(plan.summary.totals.unallocated_minutes) }}</strong>
              <span class="metric-sub">{{ plan.deferred.length }} 项延后</span>
            </div>
          </section>

          <!-- 推荐三件重点 -->
          <section v-if="plan.focus_items.length > 0" class="wp-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">
                <Star :size="14" aria-hidden="true" />
                本周推荐三件重点
              </h3>
              <span class="muted-text">推荐基于到期目标、优先级与剩余容量，可拖动或调整后再确认</span>
            </div>
            <div class="focus-grid">
              <article
                v-for="(item, idx) in plan.focus_items.slice(0, 3)"
                :key="item.item_id"
                class="focus-card"
                :class="`prio-${item.priority}`"
              >
                <span class="focus-rank tabular-nums">{{ idx + 1 }}</span>
                <div class="focus-main">
                  <div class="focus-title-row">
                    <strong class="focus-title">{{ item.title }}</strong>
                    <NTag size="small" :bordered="false">{{ item.estimated_minutes }}m</NTag>
                  </div>
                  <span v-if="item.goal_title" class="focus-goal">{{ item.goal_title }}</span>
                  <span class="focus-reason">{{ item.reason }}</span>
                </div>
              </article>
            </div>
          </section>

          <!-- 容量与超载 -->
          <section class="wp-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">
                <Clock :size="14" aria-hidden="true" />
                每日容量与机动时间
              </h3>
              <span v-if="plan.notes.length > 0" class="muted-text">{{ plan.notes[0] }}</span>
            </div>
            <div class="capacity-strip">
              <div
                v-for="load in dayLoads"
                :key="load.date"
                class="capacity-day"
                :class="{ today: load.date === todayStr, past: load.isPast, overload: load.overMinutes > 0 }"
              >
                <div class="cap-head">
                  <span class="cap-wk">{{ getWeekdayLabel(load.date) }}</span>
                  <span class="cap-date tabular-nums">{{ formatShortDate(load.date) }}</span>
                </div>
                <div class="cap-bar" aria-hidden="true">
                  <div
                    class="cap-fill"
                    :style="{
                      width: `${load.allocatableMinutes > 0 ? Math.min(100, Math.round((load.allocatedMinutes / load.allocatableMinutes) * 100)) : 0}%`,
                    }"
                  />
                </div>
                <div class="cap-nums tabular-nums">
                  <span>可排 {{ load.allocatableMinutes }}m</span>
                  <span :class="{ danger: load.overMinutes > 0 }">
                    已排 {{ load.allocatedMinutes }}m
                  </span>
                </div>
                <div class="cap-sub tabular-nums">
                  <span>固定 {{ load.fixedMinutes }}m · 机动 {{ load.capacity?.buffer_minutes ?? 0 }}m</span>
                  <span v-if="load.isPast">已过去</span>
                  <span v-else-if="load.overMinutes > 0" class="danger">超载 {{ load.overMinutes }}m</span>
                </div>
              </div>
            </div>
            <div v-if="validation.errors.length > 0" class="issue-box error" role="alert">
              <strong>排程存在 {{ validation.errors.length }} 项问题</strong>
              <ul>
                <li v-for="(err, idx) in validation.errors" :key="idx">{{ err }}</li>
              </ul>
            </div>
            <div v-else-if="validation.warnings.length > 0" class="issue-box warning">
              <strong>超载与提醒</strong>
              <ul>
                <li v-for="(warn, idx) in validation.warnings" :key="idx">{{ warn }}</li>
              </ul>
            </div>
          </section>

          <!-- 遗留 / 到期目标 -->
          <div class="wp-two-col">
            <section class="wp-section">
              <div class="wp-section-head">
                <h3 class="wp-subtitle">
                  <Flag :size="14" aria-hidden="true" />
                  上周遗留（{{ plan.summary.previous_week_leftovers.count }}）
                </h3>
              </div>
              <div v-if="plan.summary.previous_week_leftovers.items.length === 0" class="empty-inline">
                上周没有遗留未完成任务。
              </div>
              <ul v-else class="info-list">
                <li
                  v-for="item in plan.summary.previous_week_leftovers.items.slice(0, 8)"
                  :key="`${item.task_id}-${item.original_date}`"
                >
                  <span class="info-title">{{ item.title }}</span>
                  <span class="info-meta tabular-nums">
                    {{ item.original_date }} · {{ item.estimated_minutes }}m · {{ item.reason }}
                  </span>
                </li>
              </ul>
            </section>

            <section class="wp-section">
              <div class="wp-section-head">
                <h3 class="wp-subtitle">到期目标与里程碑</h3>
              </div>
              <div
                v-if="plan.summary.due_goals.length === 0 && plan.summary.due_milestones.length === 0"
                class="empty-inline"
              >
                本周没有到期目标或里程碑。
              </div>
              <ul v-else class="info-list">
                <li
                  v-for="goal in plan.summary.due_goals"
                  :key="goal.goal_id"
                  :class="{ overdue: goal.is_overdue }"
                >
                  <span class="info-title">
                    {{ goal.title }}
                    <NTag size="small" :bordered="false" :type="goal.is_overdue ? 'error' : 'warning'">
                      {{ goal.is_overdue ? '已逾期' : `剩 ${goal.days_left} 天` }}
                    </NTag>
                  </span>
                  <span class="info-meta tabular-nums">
                    {{ goal.effective_deadline }} · 进度
                    {{ goal.progress_percent === null ? '—' : `${goal.progress_percent}%` }} · {{ goal.reason }}
                  </span>
                </li>
                <li
                  v-for="ms in plan.summary.due_milestones"
                  :key="ms.milestone_id"
                  :class="{ overdue: ms.is_overdue }"
                >
                  <span class="info-title">
                    里程碑 · {{ ms.title }}
                    <span class="info-goal">{{ ms.goal_title }}</span>
                  </span>
                  <span class="info-meta tabular-nums">{{ ms.due_date }} · {{ ms.reason }}</span>
                </li>
              </ul>
            </section>
          </div>

          <!-- 排程看板 -->
          <section class="wp-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">周排程调整（跨日拖动 / 选择移动日期）</h3>
              <span class="muted-text">拖动卡片到其他日期，或使用卡片内「移至」选择日期与时间按钮调整时段（手机与键盘等效）；已过去日期和固定日程不可修改</span>
            </div>

            <div v-if="isMobileViewport" class="mobile-day-tabs" role="tablist" aria-label="选择日期查看排程">
              <button
                v-for="date in weekDates"
                :key="`mday-${date}`"
                type="button"
                role="tab"
                class="mobile-day-btn"
                :class="{
                  active: selectedMobileDate === date,
                  today: date === todayStr,
                  past: date < todayStr,
                  overload: (loadByDate.get(date)?.overMinutes ?? 0) > 0,
                }"
                :aria-selected="selectedMobileDate === date"
                @click="selectMobileDate(date)"
              >
                <span>{{ getWeekdayLabel(date).replace('周', '') }}</span>
                <strong class="tabular-nums">{{ Number(date.slice(8, 10)) }}</strong>
                <i class="day-dot" aria-hidden="true" />
              </button>
            </div>

            <div class="board-scroll">
              <div class="week-board" :class="{ 'is-mobile': isMobileViewport }">
                <div
                  v-for="date in visibleBoardDates"
                  :key="date"
                  class="day-column"
                  :class="{
                    today: date === todayStr,
                    past: date < todayStr,
                    'drag-over': dragOverDate === date,
                  }"
                  @dragover="handleDragOver($event, date)"
                  @drop="handleDrop($event, date)"
                >
                  <div class="day-col-head">
                    <div class="day-col-title">
                      <strong>{{ getWeekdayLabel(date) }}</strong>
                      <span class="tabular-nums">{{ formatShortDate(date) }}</span>
                    </div>
                    <NTag
                      v-if="(loadByDate.get(date)?.overMinutes ?? 0) > 0"
                      size="small"
                      type="error"
                      :bordered="false"
                    >
                      超 {{ loadByDate.get(date)?.overMinutes }}m
                    </NTag>
                    <NTag v-else-if="date < todayStr" size="small" :bordered="false">已过去</NTag>
                  </div>

                  <div class="day-col-focus">
                    <template v-if="focusItemsForDate(date).length > 0">
                      <Star :size="11" aria-hidden="true" />
                      <span>重点：{{ focusItemsForDate(date).join('、') }}</span>
                    </template>
                    <span v-else class="muted-text">未设置每日重点</span>
                  </div>

                  <div v-if="(fixedEventsByDate.get(date) ?? []).length > 0" class="day-fixed-list">
                    <div
                      v-for="ev in fixedEventsByDate.get(date) ?? []"
                      :key="ev.event_id"
                      class="fixed-chip"
                      :class="{ occupied: !isFixedEventBlocking(ev) }"
                    >
                      <ShieldCheck v-if="isFixedEventBlocking(ev)" :size="11" aria-hidden="true" />
                      <Clock v-else :size="11" aria-hidden="true" />
                      <span class="fixed-title">{{ isFixedEventBlocking(ev) ? ev.title : `已有日程 · ${ev.title}` }}</span>
                      <span class="tabular-nums">
                        {{ ev.all_day ? '全天' : `${ev.start_time ?? ''}-${ev.end_time ?? ''}` }}
                      </span>
                    </div>
                  </div>

                  <div
                    v-if="(loadByDate.get(date)?.allocations.length ?? 0) === 0"
                    class="day-empty"
                  >
                    暂无排程
                  </div>

                  <article
                    v-for="alloc in loadByDate.get(date)?.allocations ?? []"
                    :key="alloc.allocation_id"
                    class="alloc-card"
                    :class="{
                      focus: alloc.is_focus,
                      past: alloc.date < todayStr,
                      dragging: dragId === alloc.allocation_id,
                    }"
                    :draggable="alloc.date >= todayStr && !applying"
                    @dragstart="handleDragStart($event, alloc)"
                    @dragend="handleDragEnd"
                  >
                    <div class="alloc-head">
                      <span class="alloc-time tabular-nums">{{ alloc.start_time }}-{{ alloc.end_time }}</span>
                      <span class="alloc-head-btns">
                        <button
                          type="button"
                          class="time-btn"
                          :class="{ active: openTimeEditId === alloc.allocation_id }"
                          :disabled="alloc.date < todayStr || applying"
                          :aria-expanded="openTimeEditId === alloc.allocation_id"
                          :aria-label="`调整「${alloc.title}」时间`"
                          title="调整时间"
                          @click="openTimeEditId = openTimeEditId === alloc.allocation_id ? null : alloc.allocation_id"
                        >
                          <Clock :size="12" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          class="star-btn"
                          :class="{ active: alloc.is_focus }"
                          :disabled="alloc.date < todayStr || applying"
                          :aria-pressed="alloc.is_focus"
                          :aria-label="alloc.is_focus ? `取消「${alloc.title}」每日重点` : `设为「${alloc.title}」每日重点`"
                          @click="handleToggleFocus(alloc.allocation_id)"
                        >
                          <Star :size="12" :fill="alloc.is_focus ? 'currentColor' : 'none'" aria-hidden="true" />
                        </button>
                      </span>
                    </div>
                    <div class="alloc-title">{{ alloc.title }}</div>
                    <div v-if="alloc.goal_title || alloc.goal_id" class="alloc-goal">
                      {{ alloc.goal_title ?? '关联目标' }}
                    </div>
                    <div class="alloc-reason">
                      <span class="alloc-mins tabular-nums">{{ alloc.minutes }} 分钟</span> · {{ alloc.reason }}
                    </div>
                    <div class="alloc-actions">
                      <NSelect
                        :value="alloc.date"
                        :options="moveDateOptions"
                        size="small"
                        class="move-select"
                        :disabled="alloc.date < todayStr || applying"
                        aria-label="移动排程日期"
                        @update:value="(value: string) => handleMove(alloc.allocation_id, value)"
                      />
                      <button
                        type="button"
                        class="remove-btn"
                        :disabled="alloc.date < todayStr || applying"
                        :aria-label="`移除「${alloc.title}」的排程`"
                        @click="handleRemoveAllocation(alloc.allocation_id)"
                      >
                        <Trash2 :size="12" aria-hidden="true" />
                      </button>
                    </div>
                    <div v-if="openTimeEditId === alloc.allocation_id" class="alloc-time-edit">
                      <NTimePicker
                        :formatted-value="alloc.start_time"
                        size="small"
                        format="HH:mm"
                        value-format="HH:mm"
                        :minutes="5"
                        :disabled="alloc.date < todayStr || applying"
                        class="time-picker"
                        aria-label="开始时间"
                        @update:formatted-value="(value: string | null) => handleTimeChange(alloc.allocation_id, value ?? alloc.start_time, alloc.end_time)"
                      />
                      <span class="time-sep">–</span>
                      <NTimePicker
                        :formatted-value="alloc.end_time"
                        size="small"
                        format="HH:mm"
                        value-format="HH:mm"
                        :minutes="5"
                        :disabled="alloc.date < todayStr || applying"
                        class="time-picker"
                        aria-label="结束时间"
                        @update:formatted-value="(value: string | null) => handleTimeChange(alloc.allocation_id, alloc.start_time, value ?? alloc.end_time)"
                      />
                    </div>
                  </article>
                </div>
              </div>
            </div>

            <p class="sr-announce" aria-live="polite">{{ announceText }}</p>
            <p v-if="hasPastSource" class="past-note">
              <ShieldCheck :size="12" aria-hidden="true" />
              已过去的日期仅展示，不可拖动、改时或移除，避免改写历史记录。
            </p>
          </section>

          <!-- 延后项 -->
          <section v-if="plan.deferred.length > 0" class="wp-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">超负荷延后与未排入项（{{ plan.deferred.length }}）</h3>
            </div>
            <ul class="deferred-list">
              <li v-for="item in plan.deferred" :key="item.item_id" class="deferred-item">
                <div class="deferred-head">
                  <strong>{{ item.title }}</strong>
                  <NTag size="small" :bordered="false">{{ item.estimated_minutes }}m</NTag>
                </div>
                <span class="deferred-reason">{{ item.reason_text }}</span>
                <span class="deferred-impact tabular-nums">
                  影响：{{ item.impact }}
                  <template v-if="item.suggested_date"> · 建议日期 {{ item.suggested_date }}</template>
                </span>
              </li>
            </ul>
          </section>

          <!-- 建议带入 -->
          <section v-if="previousSuggestions.length > 0" class="wp-section suggestions-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">
                <Sparkles :size="14" aria-hidden="true" />
                带入本周的周报建议（{{ previousSuggestions.length }}）
              </h3>
              <span class="muted-text">仅作参考，不会自动修改任务或委派</span>
            </div>
            <ul class="suggestion-list">
              <li v-for="(item, idx) in previousSuggestions" :key="item.id || idx" class="suggestion-item">
                <NTag
                  size="small"
                  :bordered="false"
                  :type="item.priority === 'high' ? 'error' : item.priority === 'medium' ? 'warning' : 'default'"
                >
                  {{ item.priority === 'high' ? '高' : item.priority === 'medium' ? '中' : '低' }}
                </NTag>
                <div class="suggestion-main">
                  <strong>{{ item.title }}</strong>
                  <span>{{ item.text }}</span>
                </div>
              </li>
            </ul>
          </section>

          <!-- 动态调整 -->
          <section class="wp-section replan-section">
            <div class="wp-section-head">
              <h3 class="wp-subtitle">
                <Zap :size="14" aria-hidden="true" />
                动态调整
              </h3>
              <span class="muted-text">先预览调整前后差异、原因和下一行动，可拒绝；只有确认才写入排程</span>
            </div>
            <div class="replan-triggers">
              <button
                v-for="trigger in (Object.keys(REPLAN_TRIGGER_LABELS) as ReplanTrigger[])"
                :key="trigger"
                type="button"
                class="trigger-btn"
                :class="{ active: pendingTrigger === trigger }"
                :disabled="applying"
                @click="startReplan(trigger)"
              >
                {{ REPLAN_TRIGGER_LABELS[trigger] }}
              </button>
            </div>
            <div v-if="pendingTrigger" class="replan-picker">
              <p class="replan-pick-hint">{{ REPLAN_TRIGGER_HINTS[pendingTrigger] }}</p>
              <div v-if="REPLAN_TRIGGER_NEEDS_TASK[pendingTrigger]" class="replan-pick-row">
                <NSelect
                  v-model:value="replanTaskId"
                  :options="replanTaskOptions"
                  filterable
                  size="small"
                  placeholder="选择要调整的任务"
                  class="replan-task-select"
                />
                <NButton size="small" type="primary" secondary :disabled="!replanTaskId" @click="openPendingReplan">
                  预览调整方案
                </NButton>
              </div>
              <NButton
                v-else
                size="small"
                type="primary"
                secondary
                @click="openPendingReplan"
              >
                预览调整方案
              </NButton>
              <NButton size="small" quaternary @click="pendingTrigger = null">取消</NButton>
            </div>
          </section>
        </template>
      </template>
    </div>

    <template #footer>
      <div class="wp-footer">
        <div class="wp-footer-info tabular-nums">
          <template v-if="plan && !confirmMode && !appliedResult">
            已排 {{ allocations.length }} 项
            <template v-if="hasUnsavedChanges">
              · 本地已调整 {{ diff.entries.length }} 处（未确认）
            </template>
          </template>
        </div>
        <div class="wp-footer-actions">
          <NButton :disabled="applying" @click="requestClose">
            <template #icon><X :size="13" /></template>
            {{ confirmMode ? '返回调整' : '关闭' }}
          </NButton>
          <NButton
            v-if="plan && !confirmMode && !appliedResult && !unavailable"
            type="primary"
            :disabled="loading || applying || validation.errors.length > 0"
            @click="openConfirm"
          >
            预览确认
          </NButton>
          <NButton
            v-if="confirmMode"
            type="primary"
            :loading="applying"
            :disabled="applying || validation.errors.length > 0 || (validation.overload && !overloadAcknowledged)"
            @click="confirmApply"
          >
            {{ applying ? '正在应用…' : '确认应用' }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>

  <ReplanModal
    :show="replanModalOpen"
    :trigger="activeReplanTrigger"
    :task-id="replanTaskId"
    :week-start="weekStart"
    :task-title="replanTaskTitle"
    @update:show="handleReplanShowChange"
    @applied="handleReplanApplied"
  />
</template>

<style scoped>
.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.wp-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wp-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.week-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.week-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.capacity-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.control-label,
.control-sep {
  font-size: 12px;
  color: var(--text-muted);
}

.time-select {
  width: 86px;
}

.buffer-select {
  width: 104px;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 12px;
  text-align: center;
}

.state-box h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.state-box p {
  margin: 0;
  max-width: 520px;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.state-icon.warn {
  color: var(--warning);
}

.state-icon.danger {
  color: var(--danger);
}

.wp-skeleton {
  padding: 8px 0;
}

.applied-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--success-soft);
  border: 1px solid rgba(21, 128, 61, 0.25);
  flex-wrap: wrap;
}

.applied-icon {
  color: var(--success);
  flex-shrink: 0;
}

.applied-copy {
  flex: 1;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.applied-copy strong {
  color: var(--text-primary);
  font-size: 13px;
}

.wp-metrics {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.metric-tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.metric-tile.warn {
  border-color: rgba(180, 83, 9, 0.35);
  background: var(--warning-soft);
}

.metric-label {
  font-size: 11px;
  color: var(--text-muted);
}

.metric-tile strong {
  font-size: 13.5px;
  color: var(--text-primary);
}

.metric-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.wp-section {
  border-top: 1px solid var(--border-subtle);
  padding-top: 11px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.wp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.wp-subtitle {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.muted-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

.focus-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.focus-card {
  display: flex;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--accent);
}

.focus-card.prio-high {
  border-left-color: var(--danger);
}

.focus-card.prio-medium {
  border-left-color: var(--warning);
}

.focus-rank {
  font-size: 15px;
  font-weight: 700;
  color: var(--accent);
  line-height: 1.2;
}

.focus-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.focus-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.focus-title {
  font-size: 12.5px;
  color: var(--text-primary);
}

.focus-goal {
  font-size: 11px;
  color: var(--accent);
}

.focus-reason {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}

.capacity-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.capacity-day {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary);
  min-width: 0;
}

.capacity-day.today {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.capacity-day.past {
  opacity: 0.68;
}

.capacity-day.overload {
  border-color: rgba(220, 38, 38, 0.35);
  background: var(--danger-soft);
}

.cap-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary);
}

.cap-date {
  color: var(--text-muted);
  font-size: 11px;
}

.cap-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--bg-hover);
  overflow: hidden;
}

.cap-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}

.capacity-day.overload .cap-fill {
  background: var(--danger);
}

.cap-nums,
.cap-sub {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.cap-sub {
  color: var(--text-muted);
  font-size: 10.5px;
}

.danger {
  color: var(--danger);
  font-weight: 600;
}

.wp-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.info-list,
.deferred-list,
.suggestion-list,
.diff-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.info-list li,
.deferred-item,
.suggestion-item,
.diff-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.info-list li.overdue {
  border-color: rgba(220, 38, 38, 0.3);
  background: var(--danger-soft);
}

.info-title {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  color: var(--text-primary);
  font-weight: 550;
}

.info-goal {
  font-size: 11px;
  color: var(--muted);
  font-weight: 400;
  color: var(--text-muted);
}

.info-meta,
.deferred-impact {
  font-size: 11px;
  color: var(--text-muted);
}

.deferred-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--text-primary);
}

.deferred-reason {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.board-scroll {
  overflow-x: auto;
  padding-bottom: 4px;
}

.week-board {
  display: grid;
  grid-template-columns: repeat(7, minmax(150px, 1fr));
  gap: 8px;
  min-width: 1080px;
  align-items: start;
}

.week-board.is-mobile {
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.day-column {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-height: 120px;
  min-width: 0;
}

.day-column.today {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.day-column.past {
  opacity: 0.74;
}

.day-column.drag-over {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.day-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  flex-wrap: wrap;
}

.day-col-title {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 12px;
  color: var(--text-primary);
}

.day-col-title span {
  font-size: 11px;
  color: var(--text-muted);
}

.day-col-focus {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  font-size: 10.5px;
  color: var(--accent);
  line-height: 1.35;
}

.day-fixed-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.fixed-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  font-size: 10.5px;
  color: var(--text-secondary);
}

.fixed-chip.occupied {
  border-style: dotted;
  opacity: 0.85;
}

.fixed-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.day-empty {
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
  padding: 10px 4px;
  border: 1px dashed var(--border-subtle);
  border-radius: var(--radius-sm);
}

.alloc-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 8px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-xs);
  cursor: grab;
  min-width: 0;
}

.alloc-card.focus {
  border-color: var(--accent-border);
  box-shadow: 0 0 0 1px var(--accent-soft);
}

.alloc-card.past {
  cursor: default;
  opacity: 0.8;
}

.alloc-card.dragging {
  opacity: 0.55;
}

.alloc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted);
  min-width: 0;
}

.alloc-time {
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alloc-head-btns {
  display: inline-flex;
  align-items: center;
  gap: 0;
  flex-shrink: 0;
}

.time-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.time-btn.active,
.time-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--accent);
}

.time-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.alloc-time-edit {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  min-width: 0;
}

.alloc-time-edit .time-picker {
  flex: 1;
  min-width: 0;
}

.time-sep {
  font-size: 10.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.alloc-mins {
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}

.star-btn,
.remove-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.star-btn.active {
  color: var(--warning);
}

.star-btn:hover:not(:disabled),
.remove-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.remove-btn:hover:not(:disabled) {
  color: var(--danger);
  background: var(--danger-soft);
}

.star-btn:disabled,
.remove-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.alloc-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.alloc-goal {
  font-size: 10.5px;
  color: var(--accent);
}

.alloc-reason {
  font-size: 10.5px;
  color: var(--text-muted);
  line-height: 1.35;
}

.alloc-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.move-select {
  flex: 1;
  min-width: 0;
}

.mobile-day-tabs {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
}

.mobile-day-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 5px 2px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 10.5px;
  cursor: pointer;
  position: relative;
  min-height: 44px;
}

.mobile-day-btn strong {
  font-size: 13px;
  color: var(--text-primary);
}

.mobile-day-btn.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

.mobile-day-btn.today strong {
  color: var(--accent);
}

.mobile-day-btn.past {
  opacity: 0.6;
}

.mobile-day-btn.overload .day-dot {
  background: var(--danger);
}

.day-dot {
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: transparent;
}

.sr-announce {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.past-note {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.deferred-item .deferred-head {
  justify-content: space-between;
}

.suggestion-item {
  flex-direction: row;
  align-items: flex-start;
  gap: 8px;
}

.suggestion-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.suggestion-main strong {
  font-size: 12.5px;
  color: var(--text-primary);
}

.suggestion-main span {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.replan-triggers {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.trigger-btn {
  padding: 6px 11px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  min-height: 32px;
}

.trigger-btn:hover:not(:disabled) {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.trigger-btn.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

.trigger-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.replan-picker {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.replan-pick-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.replan-pick-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.replan-task-select {
  flex: 1;
  min-width: 200px;
}

.issue-box {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.issue-box strong {
  font-size: 12px;
}

.issue-box ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.issue-box.error {
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.3);
  color: var(--text-primary);
}

.issue-box.warning {
  background: var(--warning-soft);
  border: 1px solid rgba(180, 83, 9, 0.3);
  color: var(--text-primary);
}

.overload-ack {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  cursor: pointer;
}

.empty-inline {
  font-size: 12px;
  color: var(--text-muted);
  padding: 9px 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-subtle);
}

.confirm-panel {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.confirm-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.confirm-title {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.confirm-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
  max-width: 680px;
}

.confirm-metrics {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary);
}

.overload-text {
  color: var(--warning);
  font-weight: 600;
}

.diff-item {
  flex-direction: row;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.diff-title {
  font-size: 12px;
  font-weight: 550;
  color: var(--text-primary);
}

.diff-values {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  margin-left: auto;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.wp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.wp-footer-info {
  font-size: 12px;
  color: var(--text-muted);
}

.wp-footer-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 1024px) {
  .wp-metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .capacity-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .wp-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .capacity-strip,
  .focus-grid,
  .wp-two-col {
    grid-template-columns: minmax(0, 1fr);
  }

  .wp-topbar {
    align-items: flex-start;
    flex-direction: column;
  }

  .time-select {
    width: 78px;
  }

  .replan-task-select {
    min-width: 0;
    width: 100%;
  }

  .wp-footer-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
