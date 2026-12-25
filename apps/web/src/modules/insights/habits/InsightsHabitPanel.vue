<script setup lang="ts">
import type { HabitWithStats, InsightsPeriodResponse } from '@dashboard/shared';
import {
  AlertCircle,
  Archive,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Info,
  Minus,
  RotateCcw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Trophy,
  X,
} from 'lucide-vue-next';
import { NButton, NEmpty, NSkeleton, NTag } from 'naive-ui';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { computeHabitInsightsFromApiPayload, loadHabitInsightsFromApi } from './adapter';
import { computeHabitInsights } from './engine';
import type {
  HabitCalendarCell,
  HabitCalendarDayState,
  HabitInsightInput,
  HabitInsightItem,
  HabitInsightRate,
  HabitInsightsComputeOptions,
  HabitInsightsQuery,
  HabitInsightsResult,
} from './types';

const props = withDefaults(
  defineProps<{
    /** 直接传入计算完成的洞察结果（优先级最高，适合固定样例或父组件已计算场景） */
    result?: HabitInsightsResult | null;
    /** 传入原始习惯列表与查询条件由组件内部计算 */
    habits?: readonly HabitInsightInput[] | null;
    /** 传入后端 /api/habits 与 /api/insights/period 数据直接对接真实接口 */
    apiHabits?: readonly HabitWithStats[] | null;
    periodResponse?: InsightsPeriodResponse | null;
    query?: HabitInsightsQuery;
    computeOptions?: HabitInsightsComputeOptions;
    /** 开启后组件自行拉取 /api/insights/period + /api/habits */
    autoLoad?: boolean;
    /** 外部受控加载与错误态 */
    loading?: boolean;
    errorMessage?: string | null;
    /** 可选外部初始/受控筛选与选中习惯（用于返回页面时保持状态） */
    habitFilter?: 'all' | 'active';
    selectedHabitId?: string | null;
  }>(),
  {
    result: null,
    habits: null,
    apiHabits: null,
    periodResponse: null,
    query: () => ({ period: 'this_week', calendar_mode: '14d' }),
    computeOptions: undefined,
    autoLoad: false,
    loading: false,
    errorMessage: null,
    habitFilter: undefined,
    selectedHabitId: undefined,
  },
);

const emit = defineEmits<{
  /** 用户点按某日并请求打开单日明细抽屉（供 ARIE-43/48 集成） */
  'select-day': [date: string];
  /** 重试加载回调 */
  retry: [];
  'update:habitFilter': [filter: 'all' | 'active'];
  'update:calendarMode': [mode: '14d' | '28d' | 'period'];
  'update:selectedHabitId': [habitId: string | null];
}>();

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'] as const;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function buildHabitQueryKey(q: HabitInsightsQuery): string {
  const base = q.period === 'custom' ? `custom:${q.start ?? ''}:${q.end ?? ''}` : q.period;
  return `${base}:${q.calendar_mode ?? '14d'}`;
}

const internalLoading = ref(false);
const internalError = ref<string | null>(null);
const loadedResult = ref<HabitInsightsResult | null>(null);
const loadedQueryKey = ref<string | null>(null);
const habitFilter = ref<'all' | 'active'>(props.habitFilter ?? 'all');
const calendarMode = ref<'14d' | '28d' | 'period'>(props.query.calendar_mode ?? '14d');
const selectedHabitId = ref<string | null>(props.selectedHabitId ?? null);
const selectedCalendarDate = ref<string | null>(null);
const auditExpanded = ref(false);
const calGridRef = ref<HTMLElement | null>(null);

let loadSeq = 0;
let abortController: AbortController | null = null;

watch(
  () => props.habitFilter,
  (next) => {
    if (next && next !== habitFilter.value) habitFilter.value = next;
  },
);

watch(
  () => props.selectedHabitId,
  (next) => {
    if (next !== undefined && next !== selectedHabitId.value) selectedHabitId.value = next;
  },
);

watch(
  () => props.query.calendar_mode,
  (nextMode) => {
    if (nextMode) calendarMode.value = nextMode;
  },
);

const effectiveQuery = computed<HabitInsightsQuery>(() => ({
  period: props.query.period,
  start: props.query.start,
  end: props.query.end,
  calendar_mode: calendarMode.value,
}));

const activeQueryKey = computed(() => buildHabitQueryKey(effectiveQuery.value));

async function fetchFromApi(): Promise<void> {
  if (!props.autoLoad) return;
  const reqKey = activeQueryKey.value;
  abortController?.abort();
  abortController = new AbortController();
  const signal = abortController.signal;
  const seq = ++loadSeq;

  if (loadedQueryKey.value !== reqKey) {
    loadedResult.value = null;
    loadedQueryKey.value = null;
  }
  internalLoading.value = true;
  internalError.value = null;
  try {
    const res = await loadHabitInsightsFromApi(effectiveQuery.value, props.periodResponse, signal);
    if (seq !== loadSeq || signal.aborted) return;
    loadedResult.value = res;
    loadedQueryKey.value = reqKey;
  } catch (err) {
    if (seq !== loadSeq || isAbortError(err)) return;
    if (loadedQueryKey.value !== reqKey) {
      loadedResult.value = null;
      loadedQueryKey.value = null;
    }
    internalError.value = err instanceof Error ? err.message : '加载习惯统计失败';
  } finally {
    if (seq === loadSeq) internalLoading.value = false;
  }
}

watch(
  () => [
    props.autoLoad,
    effectiveQuery.value.period,
    effectiveQuery.value.start,
    effectiveQuery.value.end,
    effectiveQuery.value.calendar_mode,
    props.periodResponse,
  ],
  () => {
    if (props.autoLoad) {
      void fetchFromApi();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  abortController?.abort();
});

const computedResult = computed<HabitInsightsResult | null>(() => {
  if (props.result) return props.result;
  if (props.habits) {
    return computeHabitInsights(props.habits, effectiveQuery.value, props.computeOptions);
  }
  if (props.apiHabits && props.periodResponse) {
    return computeHabitInsightsFromApiPayload(
      props.apiHabits,
      props.periodResponse,
      effectiveQuery.value,
    );
  }
  if (!loadedResult.value) return null;
  return loadedQueryKey.value === activeQueryKey.value ? loadedResult.value : null;
});

const isLoading = computed(() => props.loading || internalLoading.value);
const activeError = computed(() => props.errorMessage || internalError.value);

const visibleItems = computed<HabitInsightItem[]>(() => {
  const items = computedResult.value?.items ?? [];
  if (habitFilter.value === 'active') {
    return items.filter((item) => !item.archived);
  }
  return items;
});

watch(
  [computedResult, visibleItems, isLoading, () => props.selectedHabitId],
  ([result, items, loading, propId]) => {
    // 等待数据就绪或切换查询加载中时，保留已传入/已选中的 selectedHabitId，避免清空导致回退首项
    if (!result || loading) return;

    if (items.length === 0) {
      if (selectedHabitId.value !== null) {
        selectedHabitId.value = null;
        emit('update:selectedHabitId', null);
      } else if (propId !== undefined && propId !== null) {
        emit('update:selectedHabitId', null);
      }
      return;
    }

    const preferredId = selectedHabitId.value ?? propId ?? null;
    if (preferredId && items.some((item) => item.id === preferredId)) {
      if (selectedHabitId.value !== preferredId) {
        selectedHabitId.value = preferredId;
      }
      return;
    }

    const fallbackId = items[0]!.id;
    if (selectedHabitId.value !== fallbackId) {
      selectedHabitId.value = fallbackId;
    }
    if (propId !== undefined && propId !== fallbackId) {
      emit('update:selectedHabitId', fallbackId);
    }
  },
  { immediate: true },
);

const activeHabit = computed<HabitInsightItem | null>(() => {
  const items = visibleItems.value;
  if (items.length === 0) return null;
  return items.find((item) => item.id === selectedHabitId.value) ?? items[0] ?? null;
});

watch(
  () => [activeHabit.value?.id, activeHabit.value?.calendar_end],
  () => {
    const habit = activeHabit.value;
    if (!habit || habit.calendar.length === 0) {
      selectedCalendarDate.value = null;
      return;
    }
    const todayCell = habit.calendar.find((c) => c.is_today);
    const lastActiveCell = [...habit.calendar]
      .reverse()
      .find((c) => c.state !== 'future' && c.state !== 'before_coverage');
    selectedCalendarDate.value =
      todayCell?.date ?? lastActiveCell?.date ?? habit.calendar[habit.calendar.length - 1]!.date;
  },
  { immediate: true },
);

const selectedCell = computed<HabitCalendarCell | null>(() => {
  const habit = activeHabit.value;
  if (!habit) return null;
  return (
    habit.calendar.find((c) => c.date === selectedCalendarDate.value) ??
    habit.calendar[habit.calendar.length - 1] ??
    null
  );
});

function formatRateText(rate: HabitInsightRate): string {
  if (rate.value === null) return '—';
  return `${rate.value.toFixed(1)}%`;
}

function formatRateNullHint(rate: HabitInsightRate): string {
  switch (rate.null_reason) {
    case 'no_recorded_days':
      return '区间无记录（不补零）';
    case 'archived_excluded':
      return '已归档（不计入目标）';
    case 'no_due_days':
    default:
      return '无应打卡日';
  }
}

function formatStreakUnit(unit: 'due_days' | 'days'): string {
  return unit === 'due_days' ? '次' : '天';
}

function formatDateSpan(start: string | null, end: string | null): string {
  if (!start || !end) return '暂无纪录';
  if (start === end) return start;
  return `${start} 至 ${end}`;
}

function cellShortLabel(state: HabitCalendarDayState): string {
  switch (state) {
    case 'done':
      return '已打卡';
    case 'missed':
      return '漏签';
    case 'rest':
      return '非应打';
    case 'rest_done':
      return '加练';
    case 'pending_today':
      return '待打卡';
    case 'archived_inactive':
      return '已归档';
    case 'unrecorded':
      return '无记录';
    case 'before_coverage':
      return '范围外';
    case 'future':
      return '未来';
  }
}

function cellTagType(state: HabitCalendarDayState): 'success' | 'error' | 'warning' | 'info' | 'default' {
  switch (state) {
    case 'done':
      return 'success';
    case 'missed':
      return 'error';
    case 'pending_today':
      return 'warning';
    case 'rest_done':
      return 'info';
    default:
      return 'default';
  }
}

function rateTagType(item: HabitInsightItem): 'success' | 'warning' | 'error' | 'default' {
  if (item.archived || item.rate.value === null) return 'default';
  if (item.rate.value >= 80) return 'success';
  if (item.rate.value >= 50) return 'warning';
  return 'error';
}

function handleRetry(): void {
  if (props.autoLoad) {
    void fetchFromApi();
  }
  emit('retry');
}

function setHabitFilter(next: 'all' | 'active'): void {
  habitFilter.value = next;
  emit('update:habitFilter', next);
}

function setCalendarMode(next: '14d' | '28d' | 'period'): void {
  calendarMode.value = next;
  emit('update:calendarMode', next);
}

function selectHabit(habitId: string): void {
  selectedHabitId.value = habitId;
  emit('update:selectedHabitId', habitId);
}

function handleHabitFilterKeydown(e: KeyboardEvent, current: 'all' | 'active'): void {
  const order: Array<'all' | 'active'> = ['all', 'active'];
  const idx = order.indexOf(current);
  if (idx < 0) return;
  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') nextIdx = (idx + 1) % order.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = order.length - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  setHabitFilter(order[nextIdx]!);
  const tablist = (e.currentTarget as HTMLElement | null)?.closest('[role="tablist"]');
  const buttons = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  buttons?.[nextIdx]?.focus();
}

function handleSelectDay(cell: HabitCalendarCell): void {
  selectedCalendarDate.value = cell.date;
}

function handleCalendarCellKeydown(e: KeyboardEvent, idx: number, cell: HabitCalendarCell): void {
  const cells = activeHabit.value?.calendar ?? [];
  if (cells.length === 0) return;
  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight') nextIdx = Math.min(cells.length - 1, idx + 1);
  else if (e.key === 'ArrowLeft') nextIdx = Math.max(0, idx - 1);
  else if (e.key === 'ArrowDown') nextIdx = Math.min(cells.length - 1, idx + 7);
  else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - 7);
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = cells.length - 1;
  else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (selectedCalendarDate.value === cell.date) {
      handleOpenDayDetail(cell.date);
    } else {
      handleSelectDay(cell);
    }
    return;
  }
  if (nextIdx === null || nextIdx === idx) return;
  e.preventDefault();
  const nextCell = cells[nextIdx];
  if (!nextCell) return;
  selectedCalendarDate.value = nextCell.date;
  void nextTick(() => {
    const targetBtn = calGridRef.value?.querySelector<HTMLButtonElement>(
      `[data-cal-date="${nextCell.date}"]`,
    );
    targetBtn?.focus();
  });
}

function handleOpenDayDetail(date: string): void {
  emit('select-day', date);
}
</script>

<template>
  <section class="habit-insights-panel" aria-label="习惯达成与连续打卡记录">
    <!-- Loading State -->
    <div v-if="isLoading" class="habit-loading-state">
      <div class="habit-kpi-grid">
        <div v-for="idx in 4" :key="idx" class="habit-kpi-tile">
          <NSkeleton text style="width: 48%; height: 14px" />
          <NSkeleton text style="width: 68%; height: 26px; margin-top: 8px" />
          <NSkeleton text style="width: 82%; height: 12px; margin-top: 8px" />
        </div>
      </div>
      <div class="habit-cards-grid">
        <div v-for="idx in 2" :key="idx" class="habit-card-skeleton">
          <NSkeleton text :repeat="3" />
        </div>
      </div>
    </div>

    <!-- Isolated Module Error State -->
    <div v-else-if="activeError" class="habit-state-box habit-state-error" role="alert">
      <div class="habit-state-icon is-error">
        <AlertCircle :size="20" />
      </div>
      <div class="habit-state-body">
        <h3 class="habit-state-title">习惯与打卡模块加载失败</h3>
        <p class="habit-state-desc">
          {{ activeError }}（仅当前模块异常，不影响洞察页面其他模块浏览）
        </p>
      </div>
      <NButton size="small" type="primary" secondary @click="handleRetry">
        <template #icon><RotateCcw :size="14" /></template>
        重试加载
      </NButton>
    </div>

    <!-- Empty (No Habits At All) -->
    <div
      v-else-if="!computedResult || computedResult.items.length === 0"
      class="habit-state-box"
    >
      <NEmpty description="暂无习惯记录，新建习惯并打卡后即可追踪达成率与连续纪录">
        <template #extra>
          <span class="habit-empty-hint">无应打卡日时显示「—」，不补零、不臆造百分比</span>
        </template>
      </NEmpty>
    </div>

    <!-- Main Content -->
    <template v-else>
      <!-- Unknown / No Recorded Days Notice -->
      <div
        v-if="!computedResult.meta.has_recorded_days"
        class="habit-notice-bar is-warning"
        role="status"
      >
        <Info :size="15" class="habit-notice-icon" />
        <span>
          所选区间（{{ computedResult.meta.window_start }} 至
          {{ computedResult.meta.window_effective_end }}）暂无系统记录。严格区分「无记录」与「0 值」，完成率显示为「—」并已禁用环比。
        </span>
      </div>

      <!-- Top Summary KPI Strip -->
      <div class="habit-kpi-grid tabular-nums" aria-label="习惯周期汇总指标">
        <div class="habit-kpi-tile">
          <div class="habit-kpi-head">
            <span class="habit-kpi-label">应打卡完成率</span>
            <NTag
              size="small"
              :bordered="false"
              :type="computedResult.summary.overall_rate.value === null ? 'default' : 'primary'"
            >
              {{ computedResult.meta.period_status === 'in_progress' ? '进行中' : '已结算' }}
            </NTag>
          </div>
          <div class="habit-kpi-value-row">
            <strong class="habit-kpi-value">
              {{ formatRateText(computedResult.summary.overall_rate) }}
            </strong>
            <span class="habit-kpi-sub">
              <template
                v-if="
                  computedResult.summary.overall_rate.numerator !== null &&
                  computedResult.summary.overall_rate.denominator !== null &&
                  computedResult.summary.overall_rate.denominator > 0
                "
              >
                {{ computedResult.summary.overall_rate.numerator }} /
                {{ computedResult.summary.overall_rate.denominator }} 应打卡
              </template>
              <template v-else>
                {{ formatRateNullHint(computedResult.summary.overall_rate) }}
              </template>
            </span>
          </div>
          <div class="habit-kpi-foot">
            <span v-if="computedResult.summary.pending_today_count > 0" class="is-warning-text">
              今日待打卡 {{ computedResult.summary.pending_today_count }} 项（未计入漏签）
            </span>
            <span v-else-if="computedResult.summary.missed_total_in_window > 0">
              本区间漏签 {{ computedResult.summary.missed_total_in_window }} 次
            </span>
            <span v-else>本区间无漏签</span>
          </div>
        </div>

        <div class="habit-kpi-tile">
          <div class="habit-kpi-head">
            <span class="habit-kpi-label">阶段进步</span>
            <TrendingUp
              v-if="computedResult.summary.stage_progress.status === 'improved'"
              :size="14"
              class="is-success-text"
            />
            <TrendingDown
              v-else-if="computedResult.summary.stage_progress.status === 'declined'"
              :size="14"
              class="is-danger-text"
            />
            <Minus v-else :size="14" class="is-muted-text" />
          </div>
          <div class="habit-kpi-value-row">
            <strong
              class="habit-kpi-value"
              :class="{
                'is-success-text': computedResult.summary.stage_progress.status === 'improved',
                'is-danger-text': computedResult.summary.stage_progress.status === 'declined',
              }"
            >
              <template v-if="computedResult.summary.stage_progress.delta_pp !== null">
                {{ computedResult.summary.stage_progress.delta_pp > 0 ? '+' : ''
                }}{{ computedResult.summary.stage_progress.delta_pp.toFixed(1) }}pp
              </template>
              <template v-else>—</template>
            </strong>
          </div>
          <div class="habit-kpi-foot">
            <span>{{ computedResult.summary.stage_progress.summary_text }}</span>
          </div>
        </div>

        <div class="habit-kpi-tile">
          <div class="habit-kpi-head">
            <span class="habit-kpi-label">当前最高连续</span>
            <Flame :size="14" class="is-accent-text" />
          </div>
          <div class="habit-kpi-value-row">
            <strong class="habit-kpi-value">
              <template v-if="computedResult.summary.best_current_streak">
                {{ computedResult.summary.best_current_streak.value
                }}{{ formatStreakUnit(computedResult.summary.best_current_streak.unit) }}
              </template>
              <template v-else>0 次</template>
            </strong>
          </div>
          <div class="habit-kpi-foot habit-ellipsis">
            <template v-if="computedResult.summary.best_current_streak">
              {{ computedResult.summary.best_current_streak.habit_name }} ·
              {{
                formatDateSpan(
                  computedResult.summary.best_current_streak.start,
                  computedResult.summary.best_current_streak.end,
                )
              }}
            </template>
            <template v-else>当前尚无连续打卡纪录</template>
          </div>
        </div>

        <div class="habit-kpi-tile">
          <div class="habit-kpi-head">
            <span class="habit-kpi-label">历史最长纪录</span>
            <Trophy :size="14" class="is-warning-text" />
          </div>
          <div class="habit-kpi-value-row">
            <strong class="habit-kpi-value">
              <template v-if="computedResult.summary.best_longest_streak">
                {{ computedResult.summary.best_longest_streak.value
                }}{{ formatStreakUnit(computedResult.summary.best_longest_streak.unit) }}
              </template>
              <template v-else>0 次</template>
            </strong>
          </div>
          <div class="habit-kpi-foot habit-ellipsis">
            <template v-if="computedResult.summary.best_longest_streak">
              {{ computedResult.summary.best_longest_streak.habit_name }} ·
              {{
                formatDateSpan(
                  computedResult.summary.best_longest_streak.start,
                  computedResult.summary.best_longest_streak.end,
                )
              }}
            </template>
            <template v-else>暂无历史打卡纪录</template>
          </div>
        </div>
      </div>

      <!-- Schema / Dedup / Scope Notices -->
      <div
        v-if="computedResult.schema_notices.length > 0"
        class="habit-notice-bar"
        role="note"
      >
        <Info :size="14" class="habit-notice-icon" />
        <div class="habit-notice-list">
          <span v-for="(notice, i) in computedResult.schema_notices" :key="i">
            {{ notice }}
          </span>
        </div>
      </div>

      <!-- Toolbar: Habit Filter + Summary Meta -->
      <div class="habit-toolbar">
        <div class="segmented-control" role="tablist" aria-label="习惯范围筛选">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: habitFilter === 'all' }"
            role="tab"
            :aria-selected="habitFilter === 'all'"
            :tabindex="habitFilter === 'all' ? 0 : -1"
            @click="setHabitFilter('all')"
            @keydown="handleHabitFilterKeydown($event, 'all')"
          >
            全部习惯 ({{ computedResult.items.length }})
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: habitFilter === 'active' }"
            role="tab"
            :aria-selected="habitFilter === 'active'"
            :tabindex="habitFilter === 'active' ? 0 : -1"
            @click="setHabitFilter('active')"
            @keydown="handleHabitFilterKeydown($event, 'active')"
          >
            仅活跃 ({{ computedResult.summary.active_habits_count }})
          </button>
        </div>

        <div class="habit-toolbar-meta tabular-nums">
          <span>区间有效打卡 {{ computedResult.summary.unique_checkins_in_window }} 次</span>
          <span v-if="computedResult.summary.deduped_duplicates_in_window > 0" class="is-accent-text">
            已去重 {{ computedResult.summary.deduped_duplicates_in_window }} 条重复
          </span>
          <span v-if="computedResult.summary.archived_habits_count > 0">
            含 {{ computedResult.summary.archived_habits_count }} 项已归档
          </span>
        </div>
      </div>

      <!-- Habit Cards Grid -->
      <div
        v-if="visibleItems.length === 0"
        class="habit-state-box"
      >
        <NEmpty description="当前筛选下无习惯，可切换「全部习惯」查看已归档历史纪录" />
      </div>

      <div v-else class="habit-cards-grid" role="list" aria-label="习惯达成列表">
        <button
          v-for="item in visibleItems"
          :key="item.id"
          type="button"
          class="habit-item-card"
          :class="{
            selected: activeHabit?.id === item.id,
            'is-archived': item.archived,
          }"
          :aria-pressed="activeHabit?.id === item.id"
          @click="selectHabit(item.id)"
        >
          <div class="habit-card-top">
            <div class="habit-card-title-wrap">
              <span
                class="habit-color-dot"
                :style="{ backgroundColor: item.archived ? 'var(--text-muted)' : item.color }"
                aria-hidden="true"
              />
              <strong class="habit-card-name">{{ item.name }}</strong>
            </div>
            <NTag
              size="small"
              :bordered="false"
              :type="rateTagType(item)"
              class="tabular-nums habit-rate-tag"
            >
              {{ formatRateText(item.rate) }}
            </NTag>
          </div>

          <!-- Progress Track (no fake bar when denominator is 0 or unknown) -->
          <div class="habit-progress-row tabular-nums">
            <div class="habit-progress-track" :class="{ 'is-empty-track': item.rate.value === null }">
              <div
                v-if="item.rate.value !== null"
                class="habit-progress-fill"
                :style="{
                  width: `${Math.min(100, Math.max(0, item.rate.value))}%`,
                  backgroundColor: item.archived ? 'var(--text-muted)' : item.color,
                }"
              />
            </div>
            <span class="habit-progress-ratio">
              <template
                v-if="item.done_in_window !== null && item.due_in_window !== null && item.due_in_window > 0"
              >
                {{ item.done_in_window }}/{{ item.due_in_window }}
              </template>
              <template v-else>{{ formatRateNullHint(item.rate) }}</template>
            </span>
          </div>

          <div class="habit-card-meta tabular-nums">
            <span class="habit-schedule-chip">
              <Archive v-if="item.archived" :size="12" />
              <CalendarDays v-else :size="12" />
              {{ item.schedule_label }}
            </span>
            <span>
              当前连续
              <strong>
                {{ item.streak.current }}{{ formatStreakUnit(item.streak.unit) }}
              </strong>
            </span>
            <span>
              最长纪录
              <strong>
                {{ item.streak.longest }}{{ formatStreakUnit(item.streak.unit) }}
              </strong>
            </span>
          </div>

          <div class="habit-card-foot tabular-nums">
            <span
              class="habit-stage-text"
              :class="{
                'is-success-text': item.stage_progress.status === 'improved',
                'is-danger-text': item.stage_progress.status === 'declined',
              }"
            >
              {{ item.stage_progress.summary_text }}
            </span>
            <div class="habit-card-badges">
              <NTag
                v-if="item.pending_today_in_window > 0"
                size="tiny"
                :bordered="false"
                type="warning"
              >
                今日待打卡
              </NTag>
              <NTag
                v-if="item.deduped_duplicates_in_window > 0"
                size="tiny"
                :bordered="false"
                type="info"
              >
                去重 {{ item.deduped_duplicates_in_window }}
              </NTag>
              <NTag
                v-if="item.rest_done_in_window > 0"
                size="tiny"
                :bordered="false"
                type="info"
              >
                加练 +{{ item.rest_done_in_window }}
              </NTag>
              <NTag
                v-if="item.streak.weekly_quota_current !== null"
                size="tiny"
                :bordered="false"
              >
                周达标连 {{ item.streak.weekly_quota_current }} 周
              </NTag>
            </div>
          </div>
        </button>
      </div>

      <!-- Selected Habit Calendar & Recomputable Audit Sub-Panel -->
      <div v-if="activeHabit" class="habit-sub-panel" aria-label="单习惯回看日历与复算依据">
        <div class="habit-sub-head">
          <div class="habit-sub-title-group">
            <h3 class="habit-sub-title">
              打卡回看日历：{{ activeHabit.name }}
            </h3>
            <p class="habit-sub-subtitle tabular-nums">
              {{ activeHabit.schedule_label }} · 展示区间 {{ activeHabit.calendar_start }} 至
              {{ activeHabit.calendar_end }}
            </p>
          </div>

          <div class="segmented-control" role="group" aria-label="日历回看跨度">
            <button
              type="button"
              class="segmented-btn"
              :class="{ active: calendarMode === '14d' }"
              :aria-pressed="calendarMode === '14d'"
              @click="setCalendarMode('14d')"
            >
              近 14 天
            </button>
            <button
              type="button"
              class="segmented-btn"
              :class="{ active: calendarMode === '28d' }"
              :aria-pressed="calendarMode === '28d'"
              @click="setCalendarMode('28d')"
            >
              近 28 天
            </button>
            <button
              type="button"
              class="segmented-btn"
              :class="{ active: calendarMode === 'period' }"
              :aria-pressed="calendarMode === 'period'"
              @click="setCalendarMode('period')"
            >
              当前周期
            </button>
          </div>
        </div>

        <!-- Contextual Explanation for Archived or Zero-Due Habit -->
        <div
          v-if="activeHabit.archived || activeHabit.rate.value === null"
          class="habit-inline-explain"
        >
          <Info :size="14" class="habit-notice-icon" />
          <span v-if="activeHabit.archived">
            {{ activeHabit.audit.archived_note }}（历史最长连续
            <strong class="tabular-nums">
              {{ activeHabit.streak.longest }}{{ formatStreakUnit(activeHabit.streak.unit) }}
            </strong>
            ，区间 {{ formatDateSpan(activeHabit.streak.longest_start, activeHabit.streak.longest_end) }}）。
          </span>
          <span v-else>
            {{ activeHabit.audit.formula }}（不显示虚假 0% 或 100%）。
          </span>
        </div>

        <!-- Legend -->
        <div class="habit-legend" aria-label="日历图例">
          <span class="habit-legend-item"><i class="habit-swatch" data-h="done" />已打卡</span>
          <span class="habit-legend-item"><i class="habit-swatch" data-h="missed" />漏签</span>
          <span class="habit-legend-item"><i class="habit-swatch" data-h="rest" />非应打卡日</span>
          <span class="habit-legend-item"><i class="habit-swatch" data-h="rest_done" />加练打卡</span>
          <span class="habit-legend-item"><i class="habit-swatch" data-h="pending_today" />今日待打卡</span>
          <span class="habit-legend-item"><i class="habit-swatch" data-h="archived_inactive" />归档/无记录</span>
        </div>

        <!-- 7-Column Mon-Sun Calendar Grid -->
        <div class="habit-cal-weekdays" aria-hidden="true">
          <span v-for="wd in WEEKDAY_HEADERS" :key="wd">周{{ wd }}</span>
        </div>

        <div ref="calGridRef" class="habit-cal-grid tabular-nums" role="grid" aria-label="单习惯逐日打卡状态">
          <button
            v-for="(cell, cellIdx) in activeHabit.calendar"
            :key="cell.date"
            type="button"
            class="habit-day-pill"
            :class="{
              'is-selected': selectedCalendarDate === cell.date,
              'is-today': cell.is_today,
              'is-outside-period': !cell.in_selected_period,
            }"
            :data-h="cell.state"
            :data-cal-date="cell.date"
            :tabindex="selectedCalendarDate === cell.date ? 0 : -1"
            :aria-pressed="selectedCalendarDate === cell.date"
            :aria-label="`${cell.date} ${cell.weekday_label}：${cellShortLabel(cell.state)}。${cell.note}`"
            @click="handleSelectDay(cell)"
            @keydown="handleCalendarCellKeydown($event, cellIdx, cell)"
          >
            <span class="habit-day-date">{{ cell.date.slice(5) }}</span>
            <span class="habit-day-status">
              <Check v-if="cell.state === 'done'" :size="11" />
              <X v-else-if="cell.state === 'missed'" :size="11" />
              <Clock v-else-if="cell.state === 'pending_today'" :size="11" />
              <Sparkles v-else-if="cell.state === 'rest_done'" :size="11" />
              <span>{{ cellShortLabel(cell.state) }}</span>
            </span>
            <span
              v-if="cell.duplicate_deduped > 0"
              class="habit-dup-badge"
              :title="`原始 ${cell.raw_checkin_count} 条，已去重为 1 次`"
            >
              去重×{{ cell.raw_checkin_count }}
            </span>
          </button>
        </div>

        <!-- Zero-Hover Selected Day Inspection Strip -->
        <div v-if="selectedCell" class="habit-day-inspect tabular-nums" aria-live="polite">
          <div class="habit-day-inspect-main">
            <strong class="habit-day-inspect-date">
              {{ selectedCell.date }} {{ selectedCell.weekday_label }}
            </strong>
            <NTag size="small" :bordered="false" :type="cellTagType(selectedCell.state)">
              {{ cellShortLabel(selectedCell.state) }}
            </NTag>
            <NTag v-if="selectedCell.is_today" size="small" :bordered="false" type="warning">
              今日
            </NTag>
            <span class="habit-day-inspect-note">{{ selectedCell.note }}</span>
          </div>
          <NButton
            size="tiny"
            quaternary
            type="primary"
            @click="handleOpenDayDetail(selectedCell.date)"
          >
            查看当日明细 →
          </NButton>
        </div>

        <!-- Collapsible Recomputable Audit Breakdown -->
        <div class="habit-audit-box">
          <button
            type="button"
            class="habit-audit-toggle"
            :aria-expanded="auditExpanded"
            @click="auditExpanded = !auditExpanded"
          >
            <span>查看复算依据与连续区间</span>
            <ChevronUp v-if="auditExpanded" :size="15" />
            <ChevronDown v-else :size="15" />
          </button>

          <div v-if="auditExpanded" class="habit-audit-content tabular-nums">
            <div class="habit-audit-row">
              <span class="habit-audit-key">完成率口径</span>
              <span class="habit-audit-val">{{ activeHabit.audit.formula }}</span>
            </div>
            <div class="habit-audit-row">
              <span class="habit-audit-key">当前连续区间</span>
              <span class="habit-audit-val">
                {{ activeHabit.streak.current }}{{ formatStreakUnit(activeHabit.streak.unit) }}
                （{{
                  formatDateSpan(activeHabit.streak.current_start, activeHabit.streak.current_end)
                }}）
                <template v-if="activeHabit.streak.today_pending"> · 今日待打卡，未中断</template>
              </span>
            </div>
            <div class="habit-audit-row">
              <span class="habit-audit-key">历史最长区间</span>
              <span class="habit-audit-val">
                {{ activeHabit.streak.longest }}{{ formatStreakUnit(activeHabit.streak.unit) }}
                （{{
                  formatDateSpan(activeHabit.streak.longest_start, activeHabit.streak.longest_end)
                }}）
              </span>
            </div>
            <div
              v-if="activeHabit.streak.weekly_quota_longest !== null"
              class="habit-audit-row"
            >
              <span class="habit-audit-key">自然周配额连续</span>
              <span class="habit-audit-val">
                当前连续 {{ activeHabit.streak.weekly_quota_current }} 周 · 历史最长
                {{ activeHabit.streak.weekly_quota_longest }} 周
              </span>
            </div>
            <div class="habit-audit-row">
              <span class="habit-audit-key">阶段对比</span>
              <span class="habit-audit-val">
                {{ activeHabit.stage_progress.summary_text }}
                <template
                  v-if="
                    activeHabit.stage_progress.previous_start &&
                    activeHabit.stage_progress.previous_end
                  "
                >
                  （基期 {{ activeHabit.stage_progress.previous_start }} 至
                  {{ activeHabit.stage_progress.previous_end }}
                  <template v-if="activeHabit.stage_progress.previous_rate !== null">
                    ，{{ activeHabit.stage_progress.previous_numerator }}/{{
                      activeHabit.stage_progress.previous_denominator
                    }}
                    = {{ activeHabit.stage_progress.previous_rate.toFixed(1) }}%
                  </template>
                  ）
                </template>
              </span>
            </div>
            <div
              v-if="activeHabit.audit.duplicate_dates.length > 0"
              class="habit-audit-row"
            >
              <span class="habit-audit-key">重复打卡去重</span>
              <span class="habit-audit-val">
                {{
                  activeHabit.audit.duplicate_dates
                    .map((d) => `${d.date}（原始 ${d.raw_count} 条 → 计 1 次）`)
                    .join('；')
                }}
              </span>
            </div>
            <div
              v-if="activeHabit.audit.rest_done_dates.length > 0"
              class="habit-audit-row"
            >
              <span class="habit-audit-key">非应打卡日加练</span>
              <span class="habit-audit-val">
                {{ activeHabit.audit.rest_done_dates.join('、') }}（保留打卡记录，不计入应打卡分母）
              </span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.habit-insights-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

/* KPI Strip */
.habit-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.habit-kpi-tile {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.habit-kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.habit-kpi-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.habit-kpi-value-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.habit-kpi-value {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  line-height: 1.2;
}

.habit-kpi-sub {
  font-size: 12px;
  color: var(--text-muted);
}

.habit-kpi-foot {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.habit-ellipsis {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Semantic Text Colors */
.is-accent-text {
  color: var(--accent);
}
.is-success-text {
  color: var(--success);
}
.is-warning-text {
  color: var(--warning);
}
.is-danger-text {
  color: var(--danger);
}
.is-muted-text {
  color: var(--text-muted);
}

/* Notice Bar */
.habit-notice-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.habit-notice-bar.is-warning {
  background: var(--warning-soft);
  border-color: rgba(180, 83, 9, 0.26);
  color: var(--text-primary);
}

.habit-notice-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--accent);
}

.habit-notice-bar.is-warning .habit-notice-icon {
  color: var(--warning);
}

.habit-notice-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

/* Toolbar */
.habit-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.habit-toolbar-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--text-muted);
}

/* Habit Cards Grid */
.habit-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.habit-card-skeleton {
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.habit-item-card {
  width: 100%;
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    box-shadow 0.14s ease;
}

.habit-item-card:hover {
  border-color: var(--accent-border);
  background: var(--bg-surface);
}

.habit-item-card.selected {
  border-color: var(--accent);
  background: var(--bg-surface);
  box-shadow: 0 0 0 1px var(--accent-border), var(--shadow-xs);
}

.habit-item-card.is-archived {
  opacity: 0.88;
}

.habit-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.habit-card-title-wrap {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.habit-color-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  margin-top: 6px;
}

.habit-card-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.45;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.habit-rate-tag {
  flex-shrink: 0;
  font-weight: 600;
}

/* Progress Track */
.habit-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.habit-progress-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-hover);
  overflow: hidden;
  min-width: 48px;
}

.habit-progress-track.is-empty-track {
  background: transparent;
  border: 1px dashed var(--border-strong);
}

.habit-progress-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.22s ease;
}

.habit-progress-ratio {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.habit-card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.habit-schedule-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-muted);
}

.habit-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
}

.habit-stage-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

.habit-card-badges {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

/* Calendar Sub-Panel */
.habit-sub-panel {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.habit-sub-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.habit-sub-title-group {
  min-width: 0;
  flex: 1;
}

.habit-sub-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.habit-sub-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.habit-inline-explain {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

/* Legend */
.habit-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.habit-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.habit-swatch {
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 3px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.habit-swatch[data-h='done'] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
}

.habit-swatch[data-h='missed'] {
  background: var(--danger-soft);
  border-color: rgba(220, 38, 38, 0.35);
}

.habit-swatch[data-h='rest'] {
  background: var(--bg-subtle);
  border-style: dashed;
}

.habit-swatch[data-h='rest_done'] {
  background: var(--success-soft);
  border-color: rgba(21, 128, 61, 0.35);
}

.habit-swatch[data-h='pending_today'] {
  background: var(--warning-soft);
  border-color: rgba(180, 83, 9, 0.35);
}

.habit-swatch[data-h='archived_inactive'] {
  background: repeating-linear-gradient(
    -45deg,
    var(--bg-subtle),
    var(--bg-subtle) 3px,
    var(--bg-hover) 3px,
    var(--bg-hover) 6px
  );
}

/* Calendar Grid */
.habit-cal-weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  text-align: center;
}

.habit-cal-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}

.habit-day-pill {
  position: relative;
  min-height: 46px;
  padding: 5px 3px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease,
    transform 0.12s ease;
}

.habit-day-pill:hover {
  border-color: var(--accent-border);
}

.habit-day-pill.is-selected {
  box-shadow: 0 0 0 2px var(--accent);
  z-index: 1;
}

.habit-day-pill.is-today {
  font-weight: 600;
}

.habit-day-pill.is-outside-period {
  opacity: 0.72;
}

.habit-day-pill[data-h='done'] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}

.habit-day-pill[data-h='missed'] {
  background: var(--danger-soft);
  border-color: rgba(220, 38, 38, 0.3);
  color: var(--danger);
}

.habit-day-pill[data-h='rest'] {
  background: var(--bg-subtle);
  border-style: dashed;
  color: var(--text-muted);
}

.habit-day-pill[data-h='rest_done'] {
  background: var(--success-soft);
  border-color: rgba(21, 128, 61, 0.32);
  color: var(--success);
}

.habit-day-pill[data-h='pending_today'] {
  background: var(--warning-soft);
  border-color: rgba(180, 83, 9, 0.35);
  color: var(--warning);
}

.habit-day-pill[data-h='archived_inactive'],
.habit-day-pill[data-h='unrecorded'],
.habit-day-pill[data-h='before_coverage'] {
  background: repeating-linear-gradient(
    -45deg,
    var(--bg-subtle),
    var(--bg-subtle) 4px,
    var(--bg-hover) 4px,
    var(--bg-hover) 8px
  );
  color: var(--text-muted);
}

.habit-day-pill[data-h='future'] {
  background: transparent;
  border-style: dotted;
  color: var(--text-muted);
  opacity: 0.65;
}

.habit-day-date {
  font-size: 11px;
  line-height: 1.2;
}

.habit-day-status {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  line-height: 1.1;
  white-space: nowrap;
}

.habit-dup-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  padding: 0 3px;
  border-radius: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font-size: 9px;
  line-height: 1.3;
  font-weight: 600;
}

/* Selected Day Inspect Strip */
.habit-day-inspect {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.habit-day-inspect-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  flex: 1;
}

.habit-day-inspect-date {
  color: var(--text-primary);
  font-weight: 600;
}

.habit-day-inspect-note {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

/* Audit Breakdown */
.habit-audit-box {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}

.habit-audit-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 2px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.habit-audit-toggle:hover {
  color: var(--text-primary);
}

.habit-audit-content {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}

.habit-audit-row {
  display: grid;
  grid-template-columns: 108px minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
}

.habit-audit-key {
  color: var(--text-muted);
  font-weight: 500;
}

.habit-audit-val {
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

/* Error / Empty Box */
.habit-state-box {
  padding: 20px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.habit-state-box:not(.habit-state-error) {
  justify-content: center;
}

.habit-state-error {
  border-color: rgba(220, 38, 38, 0.28);
  background: var(--danger-soft);
}

.habit-state-icon.is-error {
  color: var(--danger);
  display: inline-flex;
  align-items: center;
}

.habit-state-body {
  flex: 1;
  min-width: 200px;
}

.habit-state-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.habit-state-desc {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.habit-empty-hint {
  font-size: 12px;
  color: var(--text-muted);
}

/* Responsive */
@media (max-width: 960px) {
  .habit-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 680px) {
  .habit-cards-grid {
    grid-template-columns: 1fr;
  }

  .habit-sub-panel {
    padding: 12px;
  }

  .habit-sub-head {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .habit-cal-weekdays,
  .habit-cal-grid {
    gap: 4px;
  }

  .habit-day-pill {
    min-height: 44px;
    padding: 4px 2px;
  }

  .habit-day-date {
    font-size: 10.5px;
  }

  .habit-day-status {
    font-size: 9.5px;
  }

  .habit-day-status svg {
    display: none;
  }

  .habit-dup-badge {
    display: none;
  }

  .habit-audit-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }
}

@media (max-width: 420px) {
  .habit-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .habit-kpi-tile {
    padding: 10px 11px;
  }

  .habit-kpi-value {
    font-size: 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .habit-item-card,
  .habit-day-pill,
  .habit-progress-fill {
    transition: none;
  }
}
</style>
