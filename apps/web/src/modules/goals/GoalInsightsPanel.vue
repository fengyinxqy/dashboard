<script setup lang="ts">
import type { WeeklyPlanSuggestion } from './types';
import type { GoalInsightsResponse, GoalInsightsRate } from './types';
import {
  formatDuration,
  formatGoalStatus,
  formatRateFraction,
  formatRatePercent,
  GOAL_PERIOD_LABELS,
  GOAL_STATUS_LABELS,
} from './engine';
import {
  describeV14Error,
  isEndpointUnavailableError,
  v14Api,
} from './api';
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Bot,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Sparkles,
  Target,
  Timer,
  TrendingDown,
  WifiOff,
} from 'lucide-vue-next';
import { NButton, NSkeleton, NTag } from 'naive-ui';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import WeeklyPlanModal from './WeeklyPlanModal.vue';

const props = defineProps<{
  query: {
    period: string;
    start?: string;
    end?: string;
  };
}>();

const data = ref<GoalInsightsResponse | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const unavailable = ref(false);
const stalledExpanded = ref(false);
const planModalOpen = ref(false);
const planSeedSuggestions = ref<WeeklyPlanSuggestion[]>([]);
const planWeekStart = ref<string | null>(null);

let controller: AbortController | null = null;
let requestSeq = 0;

function queryKey(): string {
  const q = props.query;
  return `${q.period}|${q.start ?? ''}|${q.end ?? ''}`;
}

async function fetchInsights(): Promise<void> {
  const seq = ++requestSeq;
  controller?.abort();
  controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  try {
    const res = await v14Api.getGoalInsights(
      {
        period: props.query.period,
        ...(props.query.start ? { start: props.query.start } : {}),
        ...(props.query.end ? { end: props.query.end } : {}),
      },
      controller?.signal,
    );
    if (seq !== requestSeq) return;
    data.value = res;
  } catch (err) {
    if (seq !== requestSeq) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    data.value = null;
    if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '加载目标洞察失败');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => queryKey(),
  () => {
    void fetchInsights();
  },
  { immediate: true },
);

onMounted(() => {
  if (!data.value && !loading.value) void fetchInsights();
});

onBeforeUnmount(() => {
  controller?.abort();
});

function ratePct(rate: GoalInsightsRate | null | undefined): string {
  return formatRatePercent(rate);
}

function rateFrac(rate: GoalInsightsRate | null | undefined): string {
  return formatRateFraction(rate);
}

function openCarryPlan(): void {
  if (!data.value) return;
  planSeedSuggestions.value = [...data.value.next_week_suggestions.suggestions];
  planWeekStart.value = data.value.next_week_suggestions.week_start;
  planModalOpen.value = true;
}

function priorityLabel(priority: string): string {
  if (priority === 'high') return '高';
  if (priority === 'medium') return '中';
  return '低';
}

function priorityTagType(priority: string): 'error' | 'warning' | 'default' {
  if (priority === 'high') return 'error';
  if (priority === 'medium') return 'warning';
  return 'default';
}

function periodStatusLabel(status: 'in_progress' | 'completed'): string {
  return status === 'in_progress' ? '进行中' : '已完成';
}
</script>

<template>
  <section class="goal-insights surface-card" aria-label="目标洞察">
    <div class="gi-head">
      <div class="gi-head-left">
        <h2 class="gi-title">
          <Target :size="16" aria-hidden="true" />
          目标洞察
        </h2>
        <span v-if="data" class="gi-period tabular-nums">
          {{ data.period.label }} · {{ data.period.start }} ~ {{ data.period.effective_end }}
        </span>
        <NTag v-if="data" size="tiny" :bordered="false" :type="data.period.status === 'in_progress' ? 'info' : 'success'">
          {{ periodStatusLabel(data.period.status) }}
        </NTag>
      </div>
      <div class="gi-head-actions">
        <RouterLink to="/goals" class="gi-link">
          目标管理
          <ArrowUpRight :size="12" aria-hidden="true" />
        </RouterLink>
        <NButton size="tiny" quaternary :loading="loading" :disabled="loading" aria-label="刷新目标洞察" @click="fetchInsights">
          <template #icon><RefreshCw :size="13" /></template>
        </NButton>
      </div>
    </div>

    <div v-if="loading && !data" class="gi-skeleton">
      <NSkeleton text :repeat="5" />
    </div>

    <div v-else-if="unavailable && !data" class="gi-state" role="status">
      <WifiOff :size="18" class="gi-state-icon warn" aria-hidden="true" />
      <span>目标洞察服务尚未就绪，已隐藏统计，不影响下方既有复盘数据。</span>
      <NButton size="tiny" secondary @click="fetchInsights">重新检测</NButton>
    </div>

    <div v-else-if="error && !data" class="gi-state" role="alert">
      <AlertTriangle :size="18" class="gi-state-icon danger" aria-hidden="true" />
      <span>目标洞察加载失败：{{ error }}</span>
      <NButton size="tiny" secondary @click="fetchInsights">重试</NButton>
    </div>

    <template v-else-if="data">
      <div class="gi-kpi-grid tabular-nums">
        <article class="gi-kpi">
          <span class="gi-kpi-label">
            <BarChart3 :size="12" aria-hidden="true" />
            目标完成率
          </span>
          <strong class="gi-kpi-value">{{ ratePct(data.metrics.goal_completion.rate) }}</strong>
          <span class="gi-kpi-sub">
            {{ rateFrac(data.metrics.goal_completion.rate) }} · 到期 {{ data.metrics.goal_completion.goals_due }} 个
          </span>
          <span class="gi-kpi-sub">
            按期 {{ data.metrics.goal_completion.goals_completed_on_time }} · 逾期
            {{ data.metrics.goal_completion.goals_overdue }}
          </span>
        </article>

        <article class="gi-kpi">
          <span class="gi-kpi-label">
            <Timer :size="12" aria-hidden="true" />
            核心投入
          </span>
          <strong class="gi-kpi-value">{{ formatDuration(data.metrics.investment.core_focus_minutes) }}</strong>
          <span class="gi-kpi-sub">
            总专注 {{ formatDuration(data.metrics.investment.total_focus_minutes) }}
          </span>
          <span class="gi-kpi-sub">
            核心占比 {{ ratePct(data.metrics.investment.core_share) }}（{{ rateFrac(data.metrics.investment.core_share) }}）
          </span>
        </article>

        <article class="gi-kpi">
          <span class="gi-kpi-label">非目标占比</span>
          <strong class="gi-kpi-value">{{ ratePct(data.metrics.investment.non_goal_share) }}</strong>
          <span class="gi-kpi-sub">
            非目标投入 {{ formatDuration(data.metrics.investment.non_goal_focus_minutes) }}
          </span>
          <span class="gi-kpi-sub">{{ rateFrac(data.metrics.investment.non_goal_share) }}</span>
        </article>

        <article class="gi-kpi">
          <span class="gi-kpi-label">计划执行率</span>
          <strong class="gi-kpi-value">{{ ratePct(data.metrics.plan_execution.rate) }}</strong>
          <span class="gi-kpi-sub">
            已完成 {{ data.metrics.plan_execution.completed_items }} / 计划
            {{ data.metrics.plan_execution.planned_items }} 项
          </span>
          <span class="gi-kpi-sub">按计划日结束前完成统计</span>
        </article>

        <article class="gi-kpi" :class="{ warn: data.stalled_goals.count > 0 }">
          <span class="gi-kpi-label">
            <TrendingDown :size="12" aria-hidden="true" />
            停滞目标
          </span>
          <strong class="gi-kpi-value">{{ data.stalled_goals.count }}</strong>
          <span class="gi-kpi-sub">连续 {{ data.stalled_goals.stall_days }} 天无进展</span>
          <button
            v-if="data.stalled_goals.items.length > 0"
            type="button"
            class="gi-inline-btn"
            :aria-expanded="stalledExpanded"
            @click="stalledExpanded = !stalledExpanded"
          >
            {{ stalledExpanded ? '收起明细' : '查看明细' }}
            <ChevronUp v-if="stalledExpanded" :size="12" />
            <ChevronDown v-else :size="12" />
          </button>
        </article>

        <article class="gi-kpi">
          <span class="gi-kpi-label">
            <Bot :size="12" aria-hidden="true" />
            AI 完成数
          </span>
          <strong class="gi-kpi-value">{{ data.ai_completed.count }}</strong>
          <span class="gi-kpi-sub">其中关联目标 {{ data.ai_completed.goal_linked_count }} 项</span>
          <span class="gi-kpi-sub">仅统计可访问的已归档委派</span>
        </article>
      </div>

      <div v-if="stalledExpanded && data.stalled_goals.items.length > 0" class="gi-stalled-list">
        <div v-for="item in data.stalled_goals.items" :key="item.goal_id" class="gi-stalled-item">
          <div class="gi-stalled-main">
            <strong>{{ item.title }}</strong>
            <span class="tabular-nums">
              已 {{ item.days_since_activity }} 天无活动 · 最近 {{ item.last_activity_date }} · 进度
              {{ item.progress_percent === null ? '—' : `${item.progress_percent}%` }} · 截止
              {{ item.effective_deadline }}
            </span>
            <span class="gi-stalled-reason">{{ item.reason }}</span>
          </div>
          <NTag size="tiny" :bordered="false" :type="priorityTagType(item.priority)">
            {{ priorityLabel(item.priority) }}优先级
          </NTag>
        </div>
      </div>

      <div v-if="data.goals.length > 0" class="gi-goals">
        <h3 class="gi-subtitle">区间内目标（{{ data.goals.length }}）</h3>
        <ul class="gi-goal-list">
          <li v-for="goal in data.goals" :key="goal.goal_id" class="gi-goal-item">
            <div class="gi-goal-main">
              <strong>{{ goal.title }}</strong>
              <span class="tabular-nums">
                {{ GOAL_PERIOD_LABELS[goal.period_type] }} · {{ goal.period_start }} ~ {{ goal.period_end }} ·
                截止 {{ goal.effective_deadline }}
              </span>
            </div>
            <div class="gi-goal-metrics tabular-nums">
              <NTag size="tiny" :bordered="false">{{ GOAL_STATUS_LABELS[goal.status] ?? formatGoalStatus(goal.status) }}</NTag>
              <span>进度 {{ goal.progress_percent === null ? '—' : `${goal.progress_percent}%` }}</span>
              <span>核心 {{ formatDuration(goal.core_focus_minutes) }}</span>
              <span>投入 {{ formatDuration(goal.invested_minutes) }}</span>
            </div>
          </li>
        </ul>
      </div>

      <div class="gi-suggestions">
        <div class="gi-sugg-head">
          <h3 class="gi-subtitle">
            <Sparkles :size="13" aria-hidden="true" />
            带入下周规划的建议（{{ data.next_week_suggestions.suggestions.length }}）
          </h3>
          <span class="gi-sugg-range tabular-nums">
            {{ data.next_week_suggestions.week_start }} ~ {{ data.next_week_suggestions.week_end }}
          </span>
        </div>
        <div v-if="data.next_week_suggestions.suggestions.length === 0" class="gi-empty">
          暂无下周建议，可前往周规划查看上周遗留与到期目标。
        </div>
        <template v-else>
          <ul class="gi-sugg-list">
            <li
              v-for="(item, idx) in data.next_week_suggestions.suggestions"
              :key="item.id || idx"
              class="gi-sugg-item"
            >
              <NTag size="tiny" :bordered="false" :type="priorityTagType(item.priority)">
                {{ priorityLabel(item.priority) }}
              </NTag>
              <div class="gi-sugg-main">
                <strong>{{ item.title }}</strong>
                <span>{{ item.text }}</span>
              </div>
            </li>
          </ul>
          <div class="gi-sugg-actions">
            <NButton size="small" type="primary" secondary @click="openCarryPlan">
              <template #icon><Sparkles :size="13" /></template>
              带入下周规划
            </NButton>
          </div>
        </template>
      </div>
    </template>
  </section>

  <WeeklyPlanModal
    v-model:show="planModalOpen"
    :initial-week-start="planWeekStart"
    :include-previous-suggestions="true"
    :seed-suggestions="planSeedSuggestions"
  />
</template>

<style scoped>
.goal-insights {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.gi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.gi-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.gi-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.gi-period {
  font-size: 12px;
  color: var(--text-muted);
}

.gi-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.gi-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
}

.gi-link:hover {
  text-decoration: underline;
}

.gi-skeleton {
  padding: 6px 0;
}

.gi-state {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.gi-state-icon.warn {
  color: var(--warning);
}

.gi-state-icon.danger {
  color: var(--danger);
}

.gi-kpi-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}

.gi-kpi {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
}

.gi-kpi.warn {
  border-color: rgba(180, 83, 9, 0.35);
  background: var(--warning-soft);
}

.gi-kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
}

.gi-kpi-value {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.25;
}

.gi-kpi-sub {
  font-size: 10.5px;
  color: var(--text-muted);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.gi-inline-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  align-self: flex-start;
  border: none;
  background: transparent;
  padding: 2px 0;
  font-size: 11px;
  color: var(--accent);
  cursor: pointer;
}

.gi-stalled-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.gi-stalled-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.22);
  flex-wrap: wrap;
}

.gi-stalled-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gi-stalled-main strong {
  font-size: 12.5px;
  color: var(--text-primary);
}

.gi-stalled-main span {
  font-size: 11px;
  color: var(--text-muted);
}

.gi-stalled-reason {
  color: var(--text-secondary) !important;
}

.gi-goals,
.gi-suggestions {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.gi-subtitle {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.gi-goal-list,
.gi-sugg-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.gi-goal-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.gi-goal-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gi-goal-main strong {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.gi-goal-main span {
  font-size: 11px;
  color: var(--text-muted);
}

.gi-goal-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-secondary);
}

.gi-sugg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.gi-sugg-range {
  font-size: 11px;
  color: var(--text-muted);
}

.gi-sugg-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.gi-sugg-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gi-sugg-main strong {
  font-size: 12px;
  color: var(--text-primary);
}

.gi-sugg-main span {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.gi-sugg-actions {
  display: flex;
  justify-content: flex-end;
}

.gi-empty {
  font-size: 12px;
  color: var(--text-muted);
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-subtle);
}

@media (max-width: 1200px) {
  .gi-kpi-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .goal-insights {
    padding: 12px;
  }

  .gi-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
