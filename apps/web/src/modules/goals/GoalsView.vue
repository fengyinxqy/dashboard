<script setup lang="ts">
import type { Goal, GoalPeriodType, GoalPriority, GoalStatus } from '@/modules/goals/types';
import {
  clampPercent,
  computeWeeklyGoalOverview,
  formatDuration,
  formatGoalProgress,
  formatGoalStatus,
  getBusinessToday,
  getMondayOf,
  GOAL_PERIOD_LABELS,
  GOAL_PRIORITY_SHORT,
} from '@/modules/goals/engine';
import {
  AlertTriangle,
  Archive,
  Flag,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trophy,
  WifiOff,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NInput,
  NPopconfirm,
  NSelect,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useGoalsStore } from '@/stores/goals';
import { formatLocalDate } from '@/utils/date';
import GoalDecomposeModal from './GoalDecomposeModal.vue';
import GoalDetailModal from './GoalDetailModal.vue';
import GoalModal from './GoalModal.vue';
import { isEndpointUnavailableError } from './api';

const message = useMessage();
const store = useGoalsStore();

type StatusTab = 'all' | GoalStatus;

const statusTab = ref<StatusTab>('all');
const periodFilter = ref<GoalPeriodType | null>(null);
const priorityFilter = ref<GoalPriority | null>(null);
const searchQuery = ref('');

const createModalOpen = ref(false);
const editModalOpen = ref(false);
const editingGoal = ref<Goal | null>(null);
const detailModalOpen = ref(false);
const detailGoalId = ref<string | null>(null);
const decomposeModalOpen = ref(false);
const quickActionId = ref<string | null>(null);

const today = getBusinessToday();
const currentWeekStart = getMondayOf(today);

const statusTabs: Array<{ key: StatusTab; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'paused', label: '已暂停' },
  { key: 'completed', label: '已完成' },
  { key: 'archived', label: '已归档' },
];

const periodFilterOptions = [
  { label: '年度', value: 'year' },
  { label: '季度', value: 'quarter' },
  { label: '月度', value: 'month' },
  { label: '自定义', value: 'custom' },
];

const priorityFilterOptions = [
  { label: '高优先级', value: 'high' },
  { label: '中优先级', value: 'medium' },
  { label: '低优先级', value: 'low' },
];

const statusCounts = computed(() => {
  const counts: Record<StatusTab, number> = {
    all: store.goals.length,
    active: 0,
    paused: 0,
    completed: 0,
    archived: 0,
  };
  for (const goal of store.goals) counts[goal.status] += 1;
  return counts;
});

const filteredGoals = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return store.goals
    .filter((goal) => {
      if (statusTab.value !== 'all' && goal.status !== statusTab.value) return false;
      if (periodFilter.value && goal.period_type !== periodFilter.value) return false;
      if (priorityFilter.value && goal.priority !== priorityFilter.value) return false;
      if (q && !`${goal.title} ${goal.description}`.toLowerCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => {
      const statusOrder: Record<GoalStatus, number> = {
        active: 0,
        paused: 1,
        completed: 2,
        archived: 3,
      };
      if (statusOrder[a.status] !== statusOrder[b.status]) {
        return statusOrder[a.status] - statusOrder[b.status];
      }
      const prioOrder: Record<GoalPriority, number> = { high: 0, medium: 1, low: 2 };
      if (prioOrder[a.priority] !== prioOrder[b.priority]) {
        return prioOrder[a.priority] - prioOrder[b.priority];
      }
      return a.effective_deadline.localeCompare(b.effective_deadline);
    });
});

const weeklyOverview = computed(() =>
  computeWeeklyGoalOverview(store.goals.filter((g) => g.status === 'active'), currentWeekStart),
);

const activeAveragePercent = computed(() => {
  const values = store.goals
    .filter((g) => g.status === 'active')
    .map((g) => g.progress_percent)
    .filter((v): v is number => typeof v === 'number');
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
});

const dueSoonCount = computed(
  () =>
    store.goals.filter(
      (g) =>
        g.status === 'active' &&
        g.effective_deadline >= today &&
        g.effective_deadline <= addDaysLocal(today, 7),
    ).length,
);

function addDaysLocal(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + delta);
  return formatLocalDate(dt);
}

function isOverdue(goal: Goal): boolean {
  return goal.status === 'active' && goal.effective_deadline < today;
}

function isDueSoon(goal: Goal): boolean {
  return (
    goal.status === 'active' &&
    goal.effective_deadline >= today &&
    goal.effective_deadline <= addDaysLocal(today, 7)
  );
}

function statusTagType(status: GoalStatus): 'default' | 'info' | 'success' | 'warning' {
  return status === 'active'
    ? 'info'
    : status === 'paused'
      ? 'warning'
      : status === 'completed'
        ? 'success'
        : 'default';
}

function progressOf(goal: Goal): { percent: number | null; text: string; nullReasonText: string | null } {
  return formatGoalProgress(goal);
}

async function reload(): Promise<void> {
  await store.fetchGoals({ limit: 500 });
}

async function handleQuickStatus(goal: Goal, action: 'pause' | 'resume' | 'complete' | 'archive'): Promise<void> {
  if (quickActionId.value) return;
  quickActionId.value = `${action}:${goal.id}`;
  try {
    await store.changeGoalStatus(goal.id, action);
    const labels = {
      pause: `已暂停「${goal.title}」`,
      resume: `已恢复「${goal.title}」`,
      complete: `已完成「${goal.title}」`,
      archive: `已归档「${goal.title}」`,
    };
    message.success(labels[action]);
  } catch (err) {
    message.error(
      isEndpointUnavailableError(err) ? '服务端 v1.4 接口尚未就绪' : err instanceof Error ? err.message : '操作失败',
    );
  } finally {
    quickActionId.value = null;
  }
}

function openCreate(): void {
  createModalOpen.value = true;
}

function openEdit(goal: Goal): void {
  editingGoal.value = goal;
  editModalOpen.value = true;
}

function openDetail(goal: Goal): void {
  detailGoalId.value = goal.id;
  detailModalOpen.value = true;
}

function handleSaved(): void {
  void reload();
}

function handleDetailChanged(): void {
  void reload();
}

function handleEditFromDetail(goalId: string): void {
  const target = store.goals.find((g) => g.id === goalId);
  if (target) openEdit(target);
}

function handleDecomposeCommitted(): void {
  void reload();
}

onMounted(() => {
  void reload();
});

onUnmounted(() => {
  store.resetDetail();
});
</script>

<template>
  <div class="page-container goals-page">
    <header class="page-header">
      <div>
        <h1 class="page-title">目标</h1>
        <p class="page-subtitle">
          管理年度、季度、月度与自定义周期目标，拆解里程碑，关联已有任务、习惯和 AI 任务并追踪累计投入。
        </p>
      </div>
      <div class="header-btns">
        <NButton secondary @click="decomposeModalOpen = true">
          <template #icon><Sparkles :size="15" aria-hidden="true" /></template>
          自然语言拆解
        </NButton>
        <NButton type="primary" @click="openCreate">
          <template #icon><Plus :size="15" aria-hidden="true" /></template>
          新建目标
        </NButton>
      </div>
    </header>

    <!-- 服务端接口尚未就绪：降级提示，不阻塞既有页面 -->
    <section v-if="store.available === false" class="surface-card state-card" role="status">
      <div class="state-icon warn" aria-hidden="true">
        <WifiOff :size="22" />
      </div>
      <h2 class="state-title">目标与周规划服务暂未就绪</h2>
      <p class="state-desc">
        当前服务端尚未提供 v1.4 目标接口，页面已进入保护模式：不会写入或覆盖任何既有数据，任务、日程、习惯与洞察等原有功能不受影响。
      </p>
      <div class="state-actions">
        <NButton type="primary" size="small" :loading="store.loading" @click="reload">
          <template #icon><RefreshCw :size="13" /></template>
          重新检测
        </NButton>
      </div>
    </section>

    <!-- 常规加载失败 -->
    <NAlert v-else-if="store.error" type="error" :title="store.error">
      <NButton size="small" @click="reload">
        <template #icon><RefreshCw :size="13" /></template>
        重试
      </NButton>
    </NAlert>

    <template v-else>
      <!-- 概览指标 -->
      <section class="goals-overview" aria-label="目标概览">
        <div class="surface-card overview-card">
          <span class="overview-label">进行中目标</span>
          <strong class="overview-value tabular-nums">{{ statusCounts.active }}</strong>
          <span class="overview-sub tabular-nums">共 {{ statusCounts.all }} 个目标</span>
        </div>
        <div class="surface-card overview-card">
          <span class="overview-label">平均完成率</span>
          <strong class="overview-value tabular-nums">
            {{ activeAveragePercent === null ? '—' : `${activeAveragePercent}%` }}
          </strong>
          <span class="overview-sub">按已有关联任务 / 自定义进度</span>
        </div>
        <div class="surface-card overview-card">
          <span class="overview-label">本周推进目标</span>
          <strong class="overview-value tabular-nums">{{ weeklyOverview.items.length }}</strong>
          <span class="overview-sub tabular-nums">
            累计投入 {{ formatDuration(weeklyOverview.totalInvestedMinutes) }}
          </span>
        </div>
        <div class="surface-card overview-card">
          <span class="overview-label">7 天内到期</span>
          <strong class="overview-value tabular-nums">{{ dueSoonCount }}</strong>
          <span class="overview-sub">截止日期取截止日或周期结束</span>
        </div>
      </section>

      <!-- 筛选工具栏 -->
      <section class="surface-card filter-card">
        <div class="segmented-control status-tabs" role="tablist" aria-label="目标状态筛选">
          <button
            v-for="tab in statusTabs"
            :key="tab.key"
            type="button"
            role="tab"
            class="segmented-btn"
            :class="{ active: statusTab === tab.key }"
            :aria-selected="statusTab === tab.key"
            @click="statusTab = tab.key"
          >
            {{ tab.label }}
            <span class="tab-count tabular-nums">{{ statusCounts[tab.key] }}</span>
          </button>
        </div>

        <div class="filter-controls">
          <NInput
            v-model:value="searchQuery"
            size="small"
            clearable
            placeholder="搜索目标标题或说明…"
            class="filter-search"
          />
          <NSelect
            v-model:value="periodFilter"
            :options="periodFilterOptions"
            size="small"
            clearable
            placeholder="周期类型"
            class="filter-select"
          />
          <NSelect
            v-model:value="priorityFilter"
            :options="priorityFilterOptions"
            size="small"
            clearable
            placeholder="优先级"
            class="filter-select"
          />
        </div>
      </section>

      <!-- 加载骨架 -->
      <div v-if="store.loading && store.goals.length === 0" class="goal-grid">
        <div v-for="i in 4" :key="i" class="surface-card goal-card">
          <NSkeleton text :repeat="4" />
        </div>
      </div>

      <!-- 空态 -->
      <section v-else-if="store.goals.length === 0" class="surface-card state-card">
        <div class="state-icon accent" aria-hidden="true">
          <Target :size="22" />
        </div>
        <h2 class="state-title">还没有目标</h2>
        <p class="state-desc">
          创建第一个年度 / 季度 / 月度目标，或使用自然语言拆解为可执行里程碑与任务。目标只关联已有记录，不会复制数据。
        </p>
        <div class="state-actions">
          <NButton type="primary" size="small" @click="openCreate">
            <template #icon><Plus :size="13" /></template>
            新建目标
          </NButton>
          <NButton size="small" secondary @click="decomposeModalOpen = true">
            <template #icon><Sparkles :size="13" /></template>
            自然语言拆解
          </NButton>
        </div>
      </section>

      <section v-else-if="filteredGoals.length === 0" class="surface-card state-card">
        <div class="state-icon accent" aria-hidden="true">
          <Target :size="22" />
        </div>
        <h2 class="state-title">当前筛选下没有目标</h2>
        <p class="state-desc">调整状态、周期、优先级或搜索关键词后再试。</p>
        <div class="state-actions">
          <NButton
            size="small"
            secondary
            @click="
              statusTab = 'all';
              periodFilter = null;
              priorityFilter = null;
              searchQuery = '';
            "
          >
            清空筛选
          </NButton>
        </div>
      </section>

      <!-- 目标卡片 -->
      <section v-else class="goal-grid" aria-label="目标列表">
        <article
          v-for="goal in filteredGoals"
          :key="goal.id"
          class="surface-card goal-card"
          :class="[`status-${goal.status}`, `prio-${goal.priority}`]"
        >
          <div class="goal-card-head">
            <button type="button" class="goal-title-btn" @click="openDetail(goal)">
              <h2 class="goal-title">{{ goal.title }}</h2>
            </button>
            <div class="goal-tags">
              <NTag size="tiny" :type="statusTagType(goal.status)" :bordered="false">
                {{ formatGoalStatus(goal.status) }}
              </NTag>
              <NTag
                size="tiny"
                :bordered="false"
                :type="goal.priority === 'high' ? 'error' : goal.priority === 'medium' ? 'warning' : 'default'"
              >
                {{ GOAL_PRIORITY_SHORT[goal.priority] }}
              </NTag>
            </div>
          </div>

          <p v-if="goal.description" class="goal-desc">{{ goal.description }}</p>

          <div class="goal-meta tabular-nums">
            <span class="meta-pill">{{ GOAL_PERIOD_LABELS[goal.period_type] }} · {{ goal.period_start }} ~ {{ goal.period_end }}</span>
            <span
              class="meta-pill deadline"
              :class="{ overdue: isOverdue(goal), soon: isDueSoon(goal) }"
            >
              截止 {{ goal.effective_deadline }}
              <template v-if="isOverdue(goal)">（已逾期）</template>
              <template v-else-if="isDueSoon(goal)">（即将到期）</template>
            </span>
          </div>

          <div class="goal-progress-block">
            <div class="progress-head">
              <span
                v-if="progressOf(goal).percent !== null || goal.progress_mode === 'custom_value'"
                class="progress-text"
              >
                {{ progressOf(goal).text }}
              </span>
              <span v-if="goal.completed_early" class="early-badge">
                <Trophy :size="12" aria-hidden="true" />
                提前完成
              </span>
            </div>
            <div
              v-if="progressOf(goal).percent !== null"
              class="progress-track"
              role="progressbar"
              :aria-valuenow="clampPercent(progressOf(goal).percent)"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-label="`${goal.title} 进度 ${clampPercent(progressOf(goal).percent)}%`"
            >
              <div
                class="progress-fill"
                :class="{ done: goal.status === 'completed' }"
                :style="{ width: `${clampPercent(progressOf(goal).percent)}%` }"
              />
            </div>
            <p v-else-if="progressOf(goal).nullReasonText" class="progress-null">
              {{ progressOf(goal).nullReasonText }}
            </p>
          </div>

          <div class="goal-stats tabular-nums">
            <span>
              <Flag :size="12" aria-hidden="true" />
              里程碑 {{ goal.linked_milestones.done }}/{{ goal.linked_milestones.total }}
            </span>
            <span>任务 {{ goal.linked_tasks.done }}/{{ goal.linked_tasks.total }}</span>
            <span>投入 {{ formatDuration(goal.invested_minutes) }}</span>
          </div>

          <div class="goal-card-actions">
            <NButton size="tiny" secondary @click="openDetail(goal)">详情</NButton>
            <NButton
              v-if="goal.status === 'active' || goal.status === 'paused'"
              size="tiny"
              quaternary
              @click="openEdit(goal)"
            >
              <template #icon><Pencil :size="12" /></template>
              编辑
            </NButton>
            <NButton
              v-if="goal.status === 'active'"
              size="tiny"
              secondary
              :loading="quickActionId === `pause:${goal.id}`"
              :disabled="quickActionId !== null"
              @click="handleQuickStatus(goal, 'pause')"
            >
              <template #icon><Pause :size="12" /></template>
              暂停
            </NButton>
            <NButton
              v-if="goal.status === 'paused'"
              size="tiny"
              secondary
              type="primary"
              :loading="quickActionId === `resume:${goal.id}`"
              :disabled="quickActionId !== null"
              @click="handleQuickStatus(goal, 'resume')"
            >
              <template #icon><Play :size="12" /></template>
              恢复
            </NButton>
            <NButton
              v-if="goal.status === 'active' || goal.status === 'paused'"
              size="tiny"
              type="primary"
              secondary
              :loading="quickActionId === `complete:${goal.id}`"
              :disabled="quickActionId !== null"
              @click="handleQuickStatus(goal, 'complete')"
            >
              <template #icon><Trophy :size="12" /></template>
              提前完成
            </NButton>
            <NPopconfirm
              v-if="goal.status !== 'archived'"
              @positive-click="handleQuickStatus(goal, 'archive')"
            >
              <template #trigger>
                <NButton
                  size="tiny"
                  quaternary
                  :loading="quickActionId === `archive:${goal.id}`"
                  :disabled="quickActionId !== null"
                >
                  <template #icon><Archive :size="12" /></template>
                  归档
                </NButton>
              </template>
              归档后目标不可再编辑，确认归档吗？
            </NPopconfirm>
          </div>
        </article>
      </section>

      <p v-if="weeklyOverview.averagePercent !== null" class="weekly-note tabular-nums">
        <AlertTriangle v-if="dueSoonCount > 0" :size="12" aria-hidden="true" />
        本周共 {{ weeklyOverview.items.length }} 个目标推进中 · 平均完成率
        {{ weeklyOverview.averagePercent }}% · 里程碑 {{ weeklyOverview.milestonesDone }}/{{ weeklyOverview.milestonesTotal }}
      </p>
    </template>

    <GoalModal v-model:show="createModalOpen" @saved="handleSaved" />
    <GoalModal v-model:show="editModalOpen" :goal="editingGoal" @saved="handleSaved" />
    <GoalDetailModal
      v-model:show="detailModalOpen"
      :goal-id="detailGoalId"
      @edit="handleEditFromDetail"
      @changed="handleDetailChanged"
    />
    <GoalDecomposeModal v-model:show="decomposeModalOpen" @created="handleDecomposeCommitted" />
  </div>
</template>

<style scoped>
.goals-page {
  max-width: 1380px;
}

.header-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.goals-overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--section-gap);
  margin-bottom: var(--section-gap);
}

.overview-card {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.overview-label {
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 600;
}

.overview-value {
  font-size: 24px;
  line-height: 1.15;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}

.overview-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.filter-card {
  padding: 12px 14px;
  margin-bottom: var(--section-gap);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.status-tabs {
  flex-wrap: wrap;
}

.tab-count {
  font-size: 11px;
  opacity: 0.75;
}

.filter-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filter-search {
  width: 190px;
}

.filter-select {
  width: 118px;
}

.goal-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--section-gap);
}

.goal-card {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  border-left: 3px solid var(--border-subtle);
}

.goal-card.prio-high {
  border-left-color: var(--danger);
}

.goal-card.prio-medium {
  border-left-color: var(--warning);
}

.goal-card.prio-low {
  border-left-color: var(--info);
}

.goal-card.status-completed {
  opacity: 0.88;
}

.goal-card.status-archived {
  opacity: 0.7;
}

.goal-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.goal-title-btn {
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.goal-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.goal-title-btn:hover .goal-title {
  color: var(--accent);
}

.goal-tags {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.goal-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.goal-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-muted);
}

.meta-pill {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.meta-pill.deadline.overdue {
  color: var(--danger);
  border-color: rgba(220, 38, 38, 0.3);
  background: var(--danger-soft);
}

.meta-pill.deadline.soon {
  color: var(--warning);
  border-color: rgba(180, 83, 9, 0.3);
  background: var(--warning-soft);
}

.goal-progress-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.progress-text {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.early-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--success);
  font-weight: 600;
}

.progress-track {
  height: 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), #14b8a6);
  transition: width 0.25s ease;
}

.progress-fill.done {
  background: var(--success);
}

.progress-null {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.goal-stats {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-secondary);
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.goal-stats span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.goal-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.state-card {
  padding: 30px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.state-icon {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.state-icon.accent {
  background: var(--accent-soft);
  color: var(--accent);
}

.state-icon.warn {
  background: var(--warning-soft);
  color: var(--warning);
}

.state-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  color: var(--text-primary);
}

.state-desc {
  margin: 0;
  max-width: 520px;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.state-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
  margin-top: 4px;
}

.weekly-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 14px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

@media (max-width: 1024px) {
  .goals-overview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .goal-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .goals-overview {
    gap: 10px;
  }

  .overview-value {
    font-size: 20px;
  }

  .filter-search {
    width: 100%;
  }

  .filter-controls {
    width: 100%;
  }

  .filter-select {
    flex: 1;
    width: auto;
    min-width: 100px;
  }
}
</style>
