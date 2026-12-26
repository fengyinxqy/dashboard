<script setup lang="ts">
import type {
  InsightsBacklogItem,
  InsightsPeriodQuery,
  InsightsTaskExecutionRow,
  InsightsTimeExecutionResponse,
} from '@dashboard/shared';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Info,
  Layers,
  Moon,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Timer,
} from 'lucide-vue-next';
import { NAlert, NButton, NEmpty, NSkeleton, NTag } from 'naive-ui';
import { computed, getCurrentInstance, onUnmounted, ref, watch } from 'vue';
import type { Router } from 'vue-router';
import { fetchInsightsTimeExecution } from './api';
import DailyTrendChart from './DailyTrendChart.vue';
import FocusSlotsCard from './FocusSlotsCard.vue';
import {
  formatDelta,
  formatDuration,
  formatRate,
  formatTaskVariance,
  formatUntimedTasksCoverageGap,
  formatUntimedTasksSummary,
  getBacklogReasonLabel,
  getPriorityLabel,
  getTaskStatusMeta,
  resolveUntimedTasksStats,
} from './formatters';
import TaskExecutionDetailDrawer from './TaskExecutionDetailDrawer.vue';

type TaskFilterKey = 'all' | 'timed' | 'untimed' | 'attention';
const TASK_FILTER_ORDER: readonly TaskFilterKey[] = ['all', 'timed', 'untimed', 'attention'];

function buildQueryKey(query: InsightsPeriodQuery): string {
  return query.period === 'custom'
    ? `custom:${query.start ?? ''}:${query.end ?? ''}`
    : query.period;
}

const props = withDefaults(
  defineProps<{
    /** 查询参数；未传入 data 时自动请求 GET /api/insights/time-execution */
    query?: InsightsPeriodQuery;
    /** 外部注入数据（如固定样例或由父页面统一管理） */
    data?: InsightsTimeExecutionResponse | null;
    loading?: boolean;
    error?: string | null;
    selectedDate?: string | null;
    /** 可选外部受控/初始任务筛选状态（用于跨页面返回时保持状态） */
    taskFilter?: TaskFilterKey;
  }>(),
  {
    query: () => ({ period: 'this_week' }),
    data: undefined,
    loading: false,
    error: null,
    selectedDate: null,
    taskFilter: undefined,
  },
);

const emit = defineEmits<{
  'select-date': [date: string];
  'select-task': [task: InsightsTaskExecutionRow];
  'update:taskFilter': [filter: TaskFilterKey];
  retry: [];
}>();

const instance = getCurrentInstance();
const router = (instance?.appContext.config.globalProperties.$router ?? null) as Router | null;

const internalData = ref<InsightsTimeExecutionResponse | null>(null);
const loadedQueryKey = ref<string | null>(null);
const internalLoading = ref(false);
const internalError = ref<string | null>(null);
let abortController: AbortController | null = null;
let requestSeq = 0;

const isControlled = computed(() => props.data !== undefined);
const activeQueryKey = computed(() => buildQueryKey(props.query));

const activeData = computed<InsightsTimeExecutionResponse | null>(() => {
  if (isControlled.value) return props.data ?? null;
  if (!internalData.value) return null;
  return loadedQueryKey.value === activeQueryKey.value ? internalData.value : null;
});

const effectiveLoading = computed(() =>
  isControlled.value ? props.loading : internalLoading.value,
);

const effectiveError = computed(() =>
  isControlled.value ? props.error : internalError.value,
);

async function loadData(): Promise<void> {
  if (isControlled.value) return;
  const reqKey = activeQueryKey.value;
  abortController?.abort();
  abortController = new AbortController();
  const signal = abortController.signal;
  const seq = ++requestSeq;

  if (loadedQueryKey.value !== reqKey) {
    internalData.value = null;
    loadedQueryKey.value = null;
  }
  internalLoading.value = true;
  internalError.value = null;
  try {
    const res = await fetchInsightsTimeExecution(props.query, signal);
    if (seq === requestSeq && !signal.aborted) {
      internalData.value = res;
      loadedQueryKey.value = reqKey;
    }
  } catch (err) {
    if (seq !== requestSeq || signal.aborted) return;
    if (loadedQueryKey.value !== reqKey) {
      internalData.value = null;
      loadedQueryKey.value = null;
    }
    internalError.value = err instanceof Error ? err.message : '加载时间投入与任务执行分析失败';
  } finally {
    if (seq === requestSeq && !signal.aborted) {
      internalLoading.value = false;
    }
  }
}

watch(
  () => [isControlled.value, props.query.period, props.query.start, props.query.end] as const,
  ([controlled]) => {
    if (!controlled) {
      void loadData();
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  abortController?.abort();
});

function handleRetry(): void {
  if (isControlled.value) {
    emit('retry');
  } else {
    void loadData();
  }
}

// Filter for deduplicated task execution table
const taskFilter = ref<TaskFilterKey>(props.taskFilter ?? 'all');

watch(
  () => props.taskFilter,
  (next) => {
    if (next && next !== taskFilter.value) {
      taskFilter.value = next;
    }
  },
);

function setTaskFilter(next: TaskFilterKey): void {
  taskFilter.value = next;
  emit('update:taskFilter', next);
}

function handleTaskFilterKeydown(e: KeyboardEvent, current: TaskFilterKey): void {
  const idx = TASK_FILTER_ORDER.indexOf(current);
  if (idx < 0) return;
  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TASK_FILTER_ORDER.length;
  else if (e.key === 'ArrowLeft')
    nextIdx = (idx - 1 + TASK_FILTER_ORDER.length) % TASK_FILTER_ORDER.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = TASK_FILTER_ORDER.length - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  const nextKey = TASK_FILTER_ORDER[nextIdx]!;
  setTaskFilter(nextKey);
  const tablist = (e.currentTarget as HTMLElement | null)?.closest('[role="tablist"]');
  const buttons = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  buttons?.[nextIdx]?.focus();
}

const taskFilterCounts = computed(() => {
  const list = activeData.value?.tasks ?? [];
  return {
    all: list.length,
    timed: list.filter((t) => !t.untimed).length,
    untimed: list.filter((t) => t.untimed).length,
    attention: list.filter((t) => t.deferred_count > 0 || t.is_backlog).length,
  };
});

const filteredTasks = computed(() => {
  const list = activeData.value?.tasks ?? [];
  switch (taskFilter.value) {
    case 'timed':
      return list.filter((t) => !t.untimed);
    case 'untimed':
      return list.filter((t) => t.untimed);
    case 'attention':
      return list.filter((t) => t.deferred_count > 0 || t.is_backlog);
    default:
      return list;
  }
});

// Task drilldown drawer
const drawerOpen = ref(false);
const drawerTask = ref<InsightsTaskExecutionRow | null>(null);

function openTaskDetail(task: InsightsTaskExecutionRow): void {
  drawerTask.value = task;
  drawerOpen.value = true;
}

function openBacklogItem(item: InsightsBacklogItem): void {
  const existing = activeData.value?.tasks.find((t) => t.task_id === item.task_id);
  if (existing) {
    openTaskDetail(existing);
    return;
  }
  const fallbackRow: InsightsTaskExecutionRow = {
    task_id: item.task_id,
    title: item.title,
    status: 'todo',
    priority: item.priority,
    due_date: item.due_date,
    completed_at: null,
    completed_in_window: false,
    is_ai_delegated: false,
    exists_in_db: true,
    source_snapshot_only: false,
    planned_minutes: null,
    planned_segments_count: 0,
    planned_segments: [],
    focus_minutes: null,
    focus_sessions_count: 0,
    pause_minutes: 0,
    cross_midnight_split: false,
    cross_midnight_allocations: [],
    untimed: true,
    variance_minutes: null,
    saved_minutes: null,
    deferred_count: item.deferred_count_in_window,
    deferred_dates: item.last_deferred_date ? [item.last_deferred_date] : [],
    is_backlog: true,
    overdue_days: item.overdue_days,
    dates: item.last_deferred_date ? [item.last_deferred_date] : [],
    notes: [getBacklogReasonLabel(item.reason)],
  };
  openTaskDetail(fallbackRow);
}

function handleOpenTaskInModule(task: InsightsTaskExecutionRow): void {
  emit('select-task', task);
  drawerOpen.value = false;
  if (router && task.exists_in_db) {
    void router.push({ path: '/tasks', query: { q: task.title } });
  }
}

// Formatted KPI helpers
const summary = computed(() => activeData.value?.summary ?? null);
const trend = computed(() => activeData.value?.trend ?? null);
const coverage = computed(() => activeData.value?.coverage_explanation ?? null);

const focusRatioFmt = computed(() => formatRate(summary.value?.focus_ratio));
const completionRateFmt = computed(() => formatRate(summary.value?.task_completion_rate));
const uniqueCompletionRateFmt = computed(() =>
  formatRate(summary.value?.unique_task_completion_rate),
);
const dateCoverageFmt = computed(() => formatRate(coverage.value?.date_coverage_rate));
const timeRecordedRateFmt = computed(() => formatRate(summary.value?.time_recorded_rate));
const focusTimingCoverageFmt = computed(() => formatRate(summary.value?.focus_timing_coverage_rate));
const summaryUntimedStats = computed(() =>
  resolveUntimedTasksStats({
    untimedTasks: summary.value?.untimed_tasks,
    untimedPlannedTasks: summary.value?.untimed_planned_tasks,
    focusTimingCoverageRate: summary.value?.focus_timing_coverage_rate,
  }),
);
const coverageUntimedStats = computed(() =>
  resolveUntimedTasksStats({
    untimedTasks: coverage.value?.untimed_tasks,
    untimedPlannedTasks: coverage.value?.untimed_planned_tasks,
    focusTimingCoverageRate: coverage.value?.focus_timing_coverage_rate,
  }),
);
const untimedSummaryText = computed(() => formatUntimedTasksSummary(summaryUntimedStats.value));
const untimedCoverageGapText = computed(() =>
  formatUntimedTasksCoverageGap(coverageUntimedStats.value),
);

const focusDeltaFmt = computed(() =>
  trend.value?.comparison_enabled ? formatDelta(trend.value.deltas?.focus_minutes_total) : null,
);
const completionDeltaFmt = computed(() =>
  trend.value?.comparison_enabled ? formatDelta(trend.value.deltas?.task_completion_rate) : null,
);
const deferredDeltaFmt = computed(() =>
  trend.value?.comparison_enabled
    ? formatDelta(trend.value.deltas?.deferred_task_days, { invertGood: true })
    : null,
);
const timeCoverageDeltaFmt = computed(() =>
  trend.value?.comparison_enabled ? formatDelta(trend.value.deltas?.time_recorded_rate) : null,
);

const trendNotices = computed(() => {
  const notices: string[] = [];
  if (!trend.value) return notices;
  if (!trend.value.comparison_enabled && trend.value.comparison_disabled_summary) {
    notices.push(trend.value.comparison_disabled_summary);
  }
  if (
    trend.value.long_range_trend_required &&
    !trend.value.long_range_trend_enabled &&
    trend.value.long_range_trend_disabled_reason
  ) {
    notices.push(trend.value.long_range_trend_disabled_reason);
  }
  return notices;
});
</script>

<template>
  <div class="time-execution-panel" aria-label="时间投入与任务执行分析">
    <!-- Loading State -->
    <div v-if="effectiveLoading && !activeData" class="state-card">
      <NSkeleton text :repeat="6" />
    </div>

    <!-- Error State (Module-Isolated) -->
    <div v-else-if="effectiveError && !activeData" class="state-card error-box" role="alert">
      <div class="error-icon-wrap" aria-hidden="true">
        <AlertTriangle :size="20" />
      </div>
      <h3 class="state-title">「时间投入与任务执行」模块加载失败</h3>
      <p class="state-desc">{{ effectiveError }}</p>
      <NButton type="primary" size="small" @click="handleRetry">
        <template #icon><RefreshCw :size="14" /></template>
        重试加载本模块
      </NButton>
    </div>

    <!-- Main Content -->
    <template v-else-if="activeData && summary && trend && coverage">
      <!-- Non-blocking refresh error banner -->
      <NAlert v-if="effectiveError" type="error" :bordered="false" class="inline-alert">
        <div class="alert-row">
          <span>刷新失败：{{ effectiveError }}</span>
          <NButton size="tiny" secondary @click="handleRetry">重试</NButton>
        </div>
      </NAlert>

      <!-- Insufficient history / disabled trend explanation banner -->
      <div v-if="trendNotices.length > 0" class="notice-banner" role="status">
        <Info :size="15" class="notice-icon" aria-hidden="true" />
        <div class="notice-lines">
          <p v-for="(line, idx) in trendNotices" :key="idx" class="notice-text">{{ line }}</p>
        </div>
      </div>

      <!-- 4-Column Core KPI Strip -->
      <section class="kpi-grid tabular-nums" aria-label="时间与任务核心指标">
        <!-- 1. Planned vs Effective Focus -->
        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">
              <Timer :size="13" aria-hidden="true" />
              计划 vs 个人有效专注
            </span>
            <NTag size="tiny" :bordered="false" :type="focusRatioFmt.isNull ? 'default' : 'primary'">
              投入比 {{ focusRatioFmt.text }}
            </NTag>
          </div>
          <div class="kpi-val-row">
            <strong class="kpi-value">{{ formatDuration(summary.focus_minutes_total) }}</strong>
            <span class="kpi-sep">/</span>
            <span class="kpi-sub-val">{{ formatDuration(summary.planned_task_minutes) }} 计划</span>
          </div>
          <div class="kpi-meta">
            <template v-if="summary.unknown_reason === 'no_recorded_days'">
              区间无已记录日（未知不记作 0）
            </template>
            <template v-else>
              任务 {{ formatDuration(summary.task_focus_minutes) }} · 独立 {{ formatDuration(summary.standalone_focus_minutes) }}
              <template v-if="summary.pause_excluded_minutes">
                · 剔除暂停 {{ formatDuration(summary.pause_excluded_minutes) }}
              </template>
            </template>
          </div>
          <div v-if="focusDeltaFmt" class="kpi-delta" :class="focusDeltaFmt.tone">
            {{ focusDeltaFmt.text }}
          </div>
        </article>

        <!-- 2. Task Completion Rate -->
        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">
              <CheckCircle2 :size="13" aria-hidden="true" />
              任务完成率
            </span>
            <NTag size="tiny" :bordered="false">
              唯一任务 {{ uniqueCompletionRateFmt.text }}
            </NTag>
          </div>
          <div class="kpi-val-row">
            <strong class="kpi-value">{{ completionRateFmt.text }}</strong>
            <span v-if="completionRateFmt.hint" class="kpi-sub-val">
              {{ completionRateFmt.hint }}
            </span>
          </div>
          <div class="kpi-meta">
            <template v-if="summary.unknown_reason === 'no_recorded_days'">
              所选区间无任务执行记录
            </template>
            <template v-else>
              去重后完成 {{ summary.unique_tasks_completed }} / {{ summary.unique_tasks_planned }} 项唯一任务
            </template>
          </div>
          <div v-if="completionDeltaFmt" class="kpi-delta" :class="completionDeltaFmt.tone">
            {{ completionDeltaFmt.text }}
          </div>
        </article>

        <!-- 3. Deferrals & Backlog -->
        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">
              <AlertTriangle :size="13" aria-hidden="true" />
              延期与当前积压
            </span>
            <NTag
              size="tiny"
              :bordered="false"
              :type="summary.overdue_count > 0 ? 'error' : summary.backlog_count > 0 ? 'warning' : 'success'"
            >
              当前积压 {{ summary.backlog_count }} 项
            </NTag>
          </div>
          <div class="kpi-val-row">
            <strong class="kpi-value">
              {{ summary.deferred_task_days !== null ? `${summary.deferred_task_days} 次` : '—' }}
            </strong>
            <span class="kpi-sub-val">
              周期内延期 · 取消 {{ summary.cancelled_task_days !== null ? `${summary.cancelled_task_days} 项` : '—' }}
            </span>
          </div>
          <div class="kpi-meta">
            截至 {{ activeData.meta.today }}：逾期 {{ summary.overdue_count }} 项，未完成延期 {{ activeData.backlog.deferred_uncompleted_count }} 项
          </div>
          <div v-if="deferredDeltaFmt" class="kpi-delta" :class="deferredDeltaFmt.tone">
            {{ deferredDeltaFmt.text }}
          </div>
        </article>

        <!-- 4. Statistical Coverage -->
        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">
              <ShieldCheck :size="13" aria-hidden="true" />
              统计覆盖率
            </span>
            <NTag
              size="tiny"
              :bordered="false"
              :type="coverage.recorded_days < coverage.total_days ? 'warning' : 'success'"
            >
              日期 {{ coverage.recorded_days }}/{{ coverage.total_days }} 天
            </NTag>
          </div>
          <div class="kpi-val-row">
            <strong class="kpi-value">{{ timeRecordedRateFmt.text }}</strong>
            <span class="kpi-sub-val">任务时间记录率</span>
          </div>
          <div class="kpi-meta">
            <template v-if="summary.unknown_reason === 'no_recorded_days'">
              区间无已记录日（未知不记作 0）
            </template>
            <template v-else>
              日期覆盖 {{ dateCoverageFmt.text }} · 专注计时覆盖 {{ focusTimingCoverageFmt.text }}<template v-if="!focusTimingCoverageFmt.isNull && focusTimingCoverageFmt.hint">（{{ focusTimingCoverageFmt.hint }}）</template><template v-else-if="summary.focus_timing_coverage_rate.null_reason === 'zero_denominator'">（无分母）</template>
              <template v-if="untimedSummaryText">
                · {{ untimedSummaryText }}
              </template>
            </template>
          </div>
          <div v-if="timeCoverageDeltaFmt" class="kpi-delta" :class="timeCoverageDeltaFmt.tone">
            {{ timeCoverageDeltaFmt.text }}
          </div>
        </article>
      </section>

      <!-- Two-Column Analytics: Daily Trend + Focus Slots -->
      <div class="two-col-grid">
        <DailyTrendChart
          :days="activeData.daily_series"
          :trend="trend"
          :selected-date="selectedDate"
          :unrecorded-count="coverage.unrecorded_days.length"
          :before-coverage-count="coverage.before_coverage_days.length"
          @select-date="emit('select-date', $event)"
        />
        <FocusSlotsCard
          :focus-slots="activeData.focus_slots"
          :pause-excluded-minutes="summary.pause_excluded_minutes"
          :timezone="activeData.meta.timezone"
        />
      </div>

      <!-- Current Backlog Strip (Overdue & Deferred Uncompleted) -->
      <section v-if="activeData.backlog.items.length > 0" class="backlog-card" aria-label="当前积压任务清单">
        <header class="card-bar">
          <div class="card-bar-left">
            <AlertTriangle :size="14" class="warn-icon" aria-hidden="true" />
            <h3 class="card-bar-title">当前积压与逾期任务（点击下钻）</h3>
            <span class="card-bar-meta tabular-nums">
              截至 {{ activeData.meta.today }} 共 {{ activeData.backlog.backlog_count }} 项
            </span>
          </div>
          <span class="card-bar-hint">当前快照（独立于历史周期）</span>
        </header>
        <div class="backlog-list tabular-nums" role="list">
          <button
            v-for="item in activeData.backlog.items"
            :key="item.task_id"
            type="button"
            role="listitem"
            class="backlog-item"
            @click="openBacklogItem(item)"
          >
            <div class="backlog-main">
              <strong class="backlog-title">{{ item.title }}</strong>
              <div class="backlog-tags">
                <NTag
                  size="tiny"
                  :bordered="false"
                  :type="item.overdue_days ? 'error' : 'warning'"
                >
                  {{
                    item.overdue_days
                      ? `已逾期 ${item.overdue_days} 天`
                      : getBacklogReasonLabel(item.reason)
                  }}
                </NTag>
                <NTag v-if="item.deferred_count_total > 0" size="tiny" :bordered="false">
                  累计延期 {{ item.deferred_count_total }} 次
                </NTag>
                <span v-if="item.due_date" class="backlog-due">截止 {{ item.due_date }}</span>
              </div>
            </div>
            <ArrowUpRight :size="15" class="row-arrow" aria-hidden="true" />
          </button>
        </div>
      </section>

      <!-- Deduplicated Task Execution Breakdown -->
      <section class="table-card" aria-label="关联任务执行明细">
        <header class="card-bar">
          <div class="card-bar-left">
            <Layers :size="14" class="accent-icon" aria-hidden="true" />
            <h3 class="card-bar-title">关联任务执行明细（点击任意任务下钻）</h3>
            <NTag size="tiny" :bordered="false">同一任务多段排期自动合并去重</NTag>
          </div>

          <div class="segmented-control tabular-nums" role="tablist" aria-label="任务筛选">
            <button
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: taskFilter === 'all' }"
              :aria-selected="taskFilter === 'all'"
              :tabindex="taskFilter === 'all' ? 0 : -1"
              @click="setTaskFilter('all')"
              @keydown="handleTaskFilterKeydown($event, 'all')"
            >
              全部 ({{ taskFilterCounts.all }})
            </button>
            <button
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: taskFilter === 'timed' }"
              :aria-selected="taskFilter === 'timed'"
              :tabindex="taskFilter === 'timed' ? 0 : -1"
              @click="setTaskFilter('timed')"
              @keydown="handleTaskFilterKeydown($event, 'timed')"
            >
              已计时 ({{ taskFilterCounts.timed }})
            </button>
            <button
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: taskFilter === 'untimed' }"
              :aria-selected="taskFilter === 'untimed'"
              :tabindex="taskFilter === 'untimed' ? 0 : -1"
              @click="setTaskFilter('untimed')"
              @keydown="handleTaskFilterKeydown($event, 'untimed')"
            >
              未计时 ({{ taskFilterCounts.untimed }})
            </button>
            <button
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: taskFilter === 'attention' }"
              :aria-selected="taskFilter === 'attention'"
              :tabindex="taskFilter === 'attention' ? 0 : -1"
              @click="setTaskFilter('attention')"
              @keydown="handleTaskFilterKeydown($event, 'attention')"
            >
              延期/积压 ({{ taskFilterCounts.attention }})
            </button>
          </div>
        </header>

        <div v-if="filteredTasks.length === 0" class="empty-table-wrap">
          <NEmpty
            size="small"
            :description="
              summary.unknown_reason === 'no_recorded_days'
                ? '所选区间无已记录日期，暂无关联任务明细'
                : '当前筛选条件下暂无关联任务'
            "
          />
        </div>

        <template v-else>
          <!-- Desktop Table -->
          <div class="desktop-table-wrap">
            <table class="data-table tabular-nums">
              <thead>
                <tr>
                  <th>任务标题</th>
                  <th>排期与拆分</th>
                  <th>计划时长</th>
                  <th>有效专注</th>
                  <th>偏差 / 节省</th>
                  <th>状态</th>
                  <th>口径备注</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in filteredTasks"
                  :key="row.task_id"
                  class="clickable-row"
                  tabindex="0"
                  @click="openTaskDetail(row)"
                  @keydown.enter.prevent="openTaskDetail(row)"
                  @keydown.space.prevent="openTaskDetail(row)"
                >
                  <td class="title-cell">
                    <div class="task-title-line">
                      <strong class="task-name">{{ row.title }}</strong>
                      <span class="priority-pill" :data-priority="row.priority">
                        {{ getPriorityLabel(row.priority) }}
                      </span>
                    </div>
                    <div class="task-dates-sub">
                      {{ row.dates.join('、') }}
                      <template v-if="!row.exists_in_db"> · 历史快照</template>
                    </div>
                  </td>
                  <td class="nowrap-cell">
                    <div class="seg-badges">
                      <span v-if="row.planned_segments_count > 1" class="inline-chip">
                        {{ row.planned_segments_count }} 段合并（仅列 1 次）
                      </span>
                      <span v-else-if="row.planned_segments_count === 1" class="muted-cell">
                        1 段排期
                      </span>
                      <span v-else class="muted-cell">未排期</span>
                      <span v-if="row.cross_midnight_split" class="inline-chip chip-info">
                        <Moon :size="11" aria-hidden="true" />
                        跨日拆分
                      </span>
                    </div>
                  </td>
                  <td class="nowrap-cell">
                    {{ row.planned_minutes !== null ? formatDuration(row.planned_minutes) : '—' }}
                  </td>
                  <td class="nowrap-cell">
                    <div class="focus-cell">
                      <strong :class="{ muted: row.untimed }">
                        {{ row.untimed ? '未计时' : formatDuration(row.focus_minutes) }}
                      </strong>
                      <span v-if="row.pause_minutes > 0" class="pause-sub">
                        <PauseCircle :size="11" aria-hidden="true" />
                        剔除暂停 {{ row.pause_minutes }}m
                      </span>
                    </div>
                  </td>
                  <td class="nowrap-cell">
                    <NTag
                      size="tiny"
                      :bordered="false"
                      :type="formatTaskVariance(row).tone"
                    >
                      {{ formatTaskVariance(row).text }}
                    </NTag>
                  </td>
                  <td class="nowrap-cell">
                    <NTag
                      size="tiny"
                      :bordered="false"
                      :type="getTaskStatusMeta(row).type"
                    >
                      {{ getTaskStatusMeta(row).label }}
                    </NTag>
                  </td>
                  <td class="note-cell">
                    {{ row.notes.length > 0 ? row.notes.join('；') : '—' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Mobile Card List (No cramped horizontal tables at 390px) -->
          <div class="mobile-task-list tabular-nums" role="list">
            <button
              v-for="row in filteredTasks"
              :key="row.task_id"
              type="button"
              role="listitem"
              class="mobile-task-card"
              @click="openTaskDetail(row)"
            >
              <div class="mobile-card-top">
                <strong class="task-name">{{ row.title }}</strong>
                <NTag size="tiny" :bordered="false" :type="getTaskStatusMeta(row).type">
                  {{ getTaskStatusMeta(row).label }}
                </NTag>
              </div>
              <div class="mobile-card-metrics">
                <span>
                  <Clock :size="12" aria-hidden="true" />
                  计划 {{ row.planned_minutes !== null ? formatDuration(row.planned_minutes) : '—' }}
                  <template v-if="row.planned_segments_count > 1">
                    （{{ row.planned_segments_count }}段）
                  </template>
                </span>
                <span>
                  <Timer :size="12" aria-hidden="true" />
                  专注 {{ row.untimed ? '未计时' : formatDuration(row.focus_minutes) }}
                </span>
                <NTag size="tiny" :bordered="false" :type="formatTaskVariance(row).tone">
                  {{ formatTaskVariance(row).text }}
                </NTag>
              </div>
              <div v-if="row.notes.length > 0" class="mobile-card-notes">
                {{ row.notes.join('；') }}
              </div>
            </button>
          </div>
        </template>
      </section>

      <!-- Statistical Coverage & Methodology Disclosure -->
      <section class="coverage-card" aria-label="统计覆盖率与口径说明">
        <div class="coverage-head tabular-nums">
          <div class="coverage-title-wrap">
            <ShieldCheck :size="14" class="accent-icon" aria-hidden="true" />
            <h3 class="coverage-title">统计覆盖率与计算口径</h3>
          </div>
          <div class="coverage-pills">
            <NTag size="tiny" :bordered="false">
              历史覆盖起点：{{ coverage.coverage_start ?? '暂无记录' }}
            </NTag>
            <NTag size="tiny" :bordered="false">
              有效记录日：{{ coverage.recorded_days }} / {{ coverage.total_days }} 天（{{ dateCoverageFmt.text }}）
            </NTag>
            <NTag size="tiny" :bordered="false">
              任务时间记录率：{{ timeRecordedRateFmt.text }}
            </NTag>
            <NTag size="tiny" :bordered="false">
              专注计时覆盖率：{{ focusTimingCoverageFmt.text }}<template v-if="!focusTimingCoverageFmt.isNull && focusTimingCoverageFmt.hint">（{{ focusTimingCoverageFmt.hint }}）</template>
            </NTag>
          </div>
        </div>

        <div
          v-if="
            coverage.unrecorded_days.length > 0 ||
            coverage.before_coverage_days.length > 0 ||
            coverage.future_days.length > 0 ||
            (coverage.tasks_without_time ?? 0) > 0 ||
            Boolean(untimedCoverageGapText)
          "
          class="coverage-gaps tabular-nums"
        >
          <span v-if="coverage.before_coverage_days.length > 0">
            早于覆盖起点 {{ coverage.before_coverage_days.length }} 天（不记作 0）
          </span>
          <span v-if="coverage.unrecorded_days.length > 0">
            未记录日 {{ coverage.unrecorded_days.length }} 天（{{ coverage.unrecorded_days.slice(0, 4).join('、') }}<template v-if="coverage.unrecorded_days.length > 4"> 等</template>）
          </span>
          <span v-if="coverage.future_days.length > 0">
            本周未来日 {{ coverage.future_days.length }} 天未计入分母
          </span>
          <span v-if="(coverage.tasks_without_time ?? 0) > 0">
            无排期且无计时任务日 {{ coverage.tasks_without_time }} 项
          </span>
          <span v-if="untimedCoverageGapText">
            {{ untimedCoverageGapText }}
          </span>
        </div>

        <ul class="rules-list">
          <li v-for="(note, idx) in coverage.rules_notes" :key="idx">{{ note }}</li>
        </ul>
      </section>
    </template>

    <!-- Task Drilldown Drawer -->
    <TaskExecutionDetailDrawer
      v-model:show="drawerOpen"
      :task="drawerTask"
      @select-date="emit('select-date', $event)"
      @open-task="handleOpenTaskInModule"
    />
  </div>
</template>

<style scoped>
.time-execution-panel {
  display: flex;
  flex-direction: column;
  gap: var(--section-gap, 16px);
  min-width: 0;
}

.state-card {
  padding: 24px 18px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.error-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
}

.error-icon-wrap {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--danger-soft);
  color: var(--danger);
}

.state-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.state-desc {
  margin: 0 0 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
  max-width: 44ch;
}

.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.notice-banner {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  background: var(--warning-soft);
  border: 1px solid rgba(180, 83, 9, 0.24);
}

.notice-icon {
  color: var(--warning);
  flex-shrink: 0;
  margin-top: 2px;
}

.notice-lines {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.notice-text {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.5;
}

/* KPI Strip */
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.kpi-card {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.kpi-val-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 6px;
  margin-top: 2px;
}

.kpi-value {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.kpi-sep {
  color: var(--text-muted);
  font-size: 13px;
}

.kpi-sub-val {
  font-size: 12px;
  color: var(--text-secondary);
}

.kpi-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.kpi-delta {
  margin-top: auto;
  padding-top: 2px;
  font-size: 11.5px;
  font-weight: 500;
}

.kpi-delta.positive {
  color: var(--success);
}

.kpi-delta.negative {
  color: var(--warning);
}

.kpi-delta.neutral {
  color: var(--text-muted);
}

/* Two-Column Charts */
.two-col-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: var(--section-gap, 16px);
}

/* Shared Card Header */
.backlog-card,
.table-card,
.coverage-card {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow: hidden;
  min-width: 0;
}

.card-bar {
  padding: 11px 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.card-bar-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}

.card-bar-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.card-bar-meta,
.card-bar-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.warn-icon {
  color: var(--warning);
  flex-shrink: 0;
}

.accent-icon {
  color: var(--accent);
  flex-shrink: 0;
}

/* Backlog List */
.backlog-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 14px;
}

.backlog-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  cursor: pointer;
  text-align: left;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.backlog-item:hover {
  border-color: var(--accent-border);
  background: var(--bg-surface);
}

.backlog-main {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.backlog-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.backlog-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.backlog-due {
  font-size: 11px;
  color: var(--text-muted);
}

.row-arrow {
  color: var(--text-muted);
  flex-shrink: 0;
}

/* Task Table */
.empty-table-wrap {
  padding: 28px 16px;
}

.desktop-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.data-table th {
  text-align: left;
  padding: 9px 12px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.data-table td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle);
  vertical-align: top;
  color: var(--text-primary);
}

.data-table tbody tr:last-child td {
  border-bottom: none;
}

.clickable-row {
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.clickable-row:hover td,
.clickable-row:focus-visible td {
  background: var(--bg-subtle);
}

.title-cell {
  min-width: 210px;
  max-width: 340px;
}

.task-title-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.task-name {
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.priority-pill {
  flex-shrink: 0;
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
}

.priority-pill[data-priority='high'] {
  background: var(--danger-soft);
  color: var(--danger);
  border-color: transparent;
}

.priority-pill[data-priority='medium'] {
  background: var(--warning-soft);
  color: var(--warning);
  border-color: transparent;
}

.task-dates-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
}

.nowrap-cell {
  white-space: nowrap;
}

.seg-badges {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.inline-chip.chip-info {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent-border);
}

.muted-cell,
.muted {
  color: var(--text-muted);
  font-weight: 500;
}

.focus-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pause-sub {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--text-muted);
}

.note-cell {
  min-width: 170px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* Mobile Task Cards */
.mobile-task-list {
  display: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
}

.mobile-task-card {
  width: 100%;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
  text-align: left;
  cursor: pointer;
}

.mobile-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.mobile-card-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.mobile-card-metrics span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mobile-card-notes {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* Coverage Disclosure */
.coverage-card {
  padding: 12px 14px;
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.coverage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.coverage-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.coverage-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.coverage-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.coverage-gaps {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 11.5px;
  color: var(--warning);
}

.rules-list {
  margin: 0;
  padding-left: 1.25em;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.rules-list li + li {
  margin-top: 2px;
}

/* Breakpoints */
@media (max-width: 1120px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .two-col-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .backlog-list {
    grid-template-columns: minmax(0, 1fr);
  }

  .desktop-table-wrap {
    display: none;
  }

  .mobile-task-list {
    display: flex;
  }

  .segmented-control {
    width: 100%;
    max-width: 100%;
    overflow-x: auto;
  }

  .segmented-control .segmented-btn {
    flex: 1 0 auto;
    padding: 4px 7px;
    font-size: 11px;
  }
}
</style>
