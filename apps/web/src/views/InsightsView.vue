<script setup lang="ts">
import type { InsightsDayFact, InsightsDayState, InsightsPeriodKey } from '@dashboard/shared';
import {
  AlertCircle,
  CalendarOff,
  ChevronDown,
  ChevronUp,
  LineChart,
  RefreshCw,
} from 'lucide-vue-next';
import { NButton, NDatePicker, NSpin, NTag } from 'naive-ui';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import InsightsDayDrawer from '@/components/insights/InsightsDayDrawer.vue';
import InsightsHeatmapCard from '@/components/insights/InsightsHeatmapCard.vue';
import InsightsKpiSummary from '@/components/insights/InsightsKpiSummary.vue';
import InsightsMilestonesCard from '@/components/insights/InsightsMilestonesCard.vue';
import InsightsModuleBoundary from '@/components/insights/InsightsModuleBoundary.vue';
import GoalInsightsPanel from '@/modules/goals/GoalInsightsPanel.vue';
import { ensureInsightsModulesBootstrapped } from '@/modules/insights/bootstrap';
import {
  getInsightsDetailTab,
  getInsightsDetailTabs,
  getInsightsReportModule,
  type InsightsDetailTabId,
  type InsightsModuleContext,
} from '@/modules/insights/registry';
import { useInsightsStore } from '@/stores/insights';
import { describeComparisonReasons } from '@/utils/insights';

ensureInsightsModulesBootstrapped();

const route = useRoute();
const router = useRouter();
const store = useInsightsStore();

// 在子组件挂载前同步恢复路由 query 状态，避免子组件（如自然周周报面板）首请求读到未恢复的默认值
const hasInitialUrlParams = Object.keys(route.query).length > 0;
const isReturningVisit = store.hasVisited;
if (hasInitialUrlParams) {
  store.hydrateFromRouteQuery(route.query as Record<string, unknown>);
}
store.hasVisited = true;

const draftStart = ref(store.customStart);
const draftEnd = ref(store.customEnd);
const deepDiveRef = ref<HTMLElement | null>(null);

watch(
  () => [store.customStart, store.customEnd] as const,
  ([s, e]) => {
    draftStart.value = s;
    draftEnd.value = e;
  },
);

const periodOptions: Array<{ key: InsightsPeriodKey; label: string }> = [
  { key: 'this_week', label: '本周' },
  { key: 'last_7d', label: '近 7 天' },
  { key: 'last_30d', label: '近 30 天' },
  { key: 'custom', label: '自定义' },
];

const detailTabs = computed(() => getInsightsDetailTabs());
const activeTabEntry = computed(() => getInsightsDetailTab(store.activeDetailTab));
const reportModuleEntry = computed(() => getInsightsReportModule());

const activePeriod = computed(() => store.activePeriodData?.period ?? null);
const isFirstUse = computed(
  () =>
    !store.periodLoading &&
    !store.periodError &&
    store.activePeriodData !== null &&
    store.activePeriodData.coverage_start === null,
);
const isEmptyRange = computed(
  () =>
    !store.periodLoading &&
    !store.periodError &&
    !isFirstUse.value &&
    activePeriod.value !== null &&
    activePeriod.value.facts.unknown_reason === 'no_recorded_days',
);

const comparisonLabel = computed(() => {
  const period = activePeriod.value;
  if (!period) return '';
  if (!period.comparison.eligible) {
    return `暂不可环比（${describeComparisonReasons(period.comparison.reasons)}）`;
  }
  const prev = period.comparison.previous;
  if (!prev) return '暂不可环比';
  const ruleText =
    period.comparison.rule === 'previous_same_weekdays' ? '上周同期' : '上期等长区间';
  return `${ruleText} ${prev.start} 至 ${prev.end}`;
});

const coverageNote = computed(() => {
  const res = store.activePeriodData;
  const period = activePeriod.value;
  if (!res || !period) return '';
  if (!res.coverage_start) return '暂无历史记录（不补零）';

  const cov = period.coverage;
  const missingCount = cov.unrecorded_days.length + cov.before_coverage_days.length;
  const parts: string[] = [
    `已记录 ${cov.recorded_days.length}/${cov.total_days} 天`,
  ];
  if (missingCount > 0) {
    parts.push(`缺失 ${missingCount} 天（未记作 0）`);
  }
  if (cov.future_days.length > 0) {
    parts.push(`未来 ${cov.future_days.length} 天不计分母`);
  }
  parts.push(`可统计范围 ${res.coverage_start} ~ ${res.coverage_end ?? res.meta.today}`);
  return parts.join(' · ');
});

const moduleContext = computed<InsightsModuleContext>(() => ({
  periodKey: store.periodKey,
  query: store.activeQuery,
  periodResponse: store.activePeriodData,
  periodLoading: store.periodLoading,
  periodError: store.periodError,
  heatmapYear: store.heatmapYear,
  selectedDate: store.selectedHeatmapDate,
  openDayDrawer: (date: string) => {
    void store.openDayDrawer(date);
  },
  retryPeriod: () => {
    void store.fetchPeriod({ force: true });
  },
  jumpToDetailTab: (tabId: InsightsDetailTabId) => {
    handleJumpToTab(tabId);
  },
}));

const drawerDayInfo = computed<{ state: InsightsDayState | null; fact: InsightsDayFact | null }>(() => {
  const date = store.drawerDate;
  if (!date) return { state: null, fact: null };
  const hmCell = store.heatmapGrid.dayMap.get(date);
  if (hmCell && !hmCell.pad && store.activeHeatmapData) {
    return { state: hmCell.dayState, fact: hmCell.fact };
  }
  const periodDay = activePeriod.value?.days.find((d) => d.date === date) ?? null;
  if (periodDay) {
    return { state: periodDay.state, fact: periodDay };
  }
  if (date > store.serverToday) return { state: 'future', fact: null };
  if (!store.coverageStart || date < store.coverageStart) {
    return { state: 'before_coverage', fact: null };
  }
  return { state: 'unrecorded', fact: null };
});

function handleSelectPeriod(key: InsightsPeriodKey): void {
  if (key === 'custom') {
    store.periodKey = 'custom';
    store.customValidationError = null;
    if (!draftStart.value || !draftEnd.value) {
      draftStart.value = store.customStart;
      draftEnd.value = store.customEnd;
    }
    void store.applyCustomRange(draftStart.value, draftEnd.value);
    return;
  }
  void store.selectPeriod(key);
}

function handleApplyCustomRange(): void {
  void store.applyCustomRange(draftStart.value, draftEnd.value);
}

function handleJumpToTab(tabId: InsightsDetailTabId): void {
  store.jumpToDetailTab(tabId);
  if (deepDiveRef.value && typeof deepDiveRef.value.scrollIntoView === 'function') {
    deepDiveRef.value.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function handleSelectDetailTab(tabId: InsightsDetailTabId): void {
  store.activeDetailTab = tabId;
  store.detailsExpanded = true;
}

function handlePeriodKeydown(e: KeyboardEvent, idx: number): void {
  const count = periodOptions.length;
  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % count;
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + count) % count;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = count - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  const nextOpt = periodOptions[nextIdx];
  if (!nextOpt) return;
  handleSelectPeriod(nextOpt.key);
  const tablist = (e.currentTarget as HTMLElement | null)?.closest('[role="tablist"]');
  const buttons = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  buttons?.[nextIdx]?.focus();
}

function handleDetailTabKeydown(e: KeyboardEvent, idx: number): void {
  const tabs = detailTabs.value;
  if (tabs.length === 0) return;
  let nextIdx: number | null = null;
  if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
  else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = tabs.length - 1;
  if (nextIdx === null) return;
  e.preventDefault();
  const nextTab = tabs[nextIdx];
  if (!nextTab) return;
  handleSelectDetailTab(nextTab.id);
  const tablist = (e.currentTarget as HTMLElement | null)?.closest('[role="tablist"]');
  const buttons = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  buttons?.[nextIdx]?.focus();
}

function buildSyncedQuery(): Record<string, string> {
  const q: Record<string, string> = {};
  if (store.periodKey !== 'this_week') {
    q.period = store.periodKey;
  }
  if (store.periodKey === 'custom') {
    q.start = store.customStart;
    q.end = store.customEnd;
  }
  const defaultYear = Number(store.serverToday.slice(0, 4)) || new Date().getFullYear();
  if (store.heatmapYear !== defaultYear) {
    q.year = String(store.heatmapYear);
  }
  if (store.detailsExpanded) {
    q.details = '1';
    q.tab = store.activeDetailTab;
  }
  if (store.weeklyReportWeekStart) {
    q.week = store.weeklyReportWeekStart;
  }
  return q;
}

function syncUrlQuery(): void {
  if (route.path !== '/insights') return;
  const next = buildSyncedQuery();
  const cur = route.query;
  const keys = new Set([...Object.keys(next), ...Object.keys(cur)]);
  let changed = false;
  for (const k of keys) {
    if (String(cur[k] ?? '') !== String(next[k] ?? '')) {
      changed = true;
      break;
    }
  }
  if (changed) {
    void router.replace({ path: '/insights', query: next });
  }
}

watch(
  () => [
    store.periodKey,
    store.customStart,
    store.customEnd,
    store.heatmapYear,
    store.detailsExpanded,
    store.activeDetailTab,
    store.weeklyReportWeekStart,
  ],
  () => {
    if (store.hasVisited) {
      syncUrlQuery();
    }
  },
);

function saveScrollPosition(): void {
  if (typeof window !== 'undefined') {
    store.lastScrollY = window.scrollY;
  }
}

onBeforeRouteLeave(() => {
  saveScrollPosition();
  store.closeDayDrawer();
});

onBeforeUnmount(() => {
  saveScrollPosition();
});

onMounted(async () => {
  draftStart.value = store.customStart;
  draftEnd.value = store.customEnd;
  syncUrlQuery();
  await store.init();
  if (isReturningVisit && store.lastScrollY > 0 && typeof window !== 'undefined') {
    await nextTick();
    window.scrollTo({ top: store.lastScrollY, behavior: 'auto' });
  }
});
</script>

<template>
  <div class="page-container insights-page">
    <!-- Page Header & Unified Time Filter -->
    <header class="page-header">
      <div class="page-title-group">
        <div class="page-title-row">
          <h1 class="page-title">洞察</h1>
          <NTag size="small" :bordered="false" round>只读分析 · 不自动改计划</NTag>
        </div>
        <p class="page-subtitle">
          先看周期摘要、年度活跃热力图与成长里程碑，再按需展开趋势明细与 AI 解读。
        </p>
      </div>

      <div class="filter-controls">
        <div class="segmented-control" role="tablist" aria-label="统一时间区间筛选">
          <button
            v-for="(opt, optIdx) in periodOptions"
            :key="opt.key"
            type="button"
            role="tab"
            class="segmented-btn"
            :class="{ active: store.periodKey === opt.key }"
            :aria-selected="store.periodKey === opt.key"
            :tabindex="store.periodKey === opt.key ? 0 : -1"
            @click="handleSelectPeriod(opt.key)"
            @keydown="handlePeriodKeydown($event, optIdx)"
          >
            {{ opt.label }}
          </button>
        </div>

        <div v-if="store.periodKey === 'custom'" class="custom-date-box">
          <NDatePicker
            v-model:formatted-value="draftStart"
            type="date"
            size="small"
            value-format="yyyy-MM-dd"
            placeholder="开始日期"
            class="custom-date-picker"
            aria-label="自定义开始日期"
          />
          <span class="date-sep">至</span>
          <NDatePicker
            v-model:formatted-value="draftEnd"
            type="date"
            size="small"
            value-format="yyyy-MM-dd"
            placeholder="结束日期"
            class="custom-date-picker"
            aria-label="自定义结束日期"
          />
          <NButton
            size="small"
            type="primary"
            :loading="store.periodLoading"
            @click="handleApplyCustomRange"
          >
            应用
          </NButton>
        </div>
      </div>
    </header>

    <!-- Custom Date Validation Error -->
    <div v-if="store.customValidationError" class="inline-alert warning" role="alert">
      <AlertCircle :size="15" aria-hidden="true" />
      <span>{{ store.customValidationError }}</span>
    </div>

    <!-- Active Filter & Coverage Context Strip -->
    <div class="scope-strip tabular-nums" aria-live="polite">
      <div class="scope-strip-main">
        <span class="scope-dot" aria-hidden="true" />
        <template v-if="store.periodLoading">
          <NSpin :size="12" />
          <span>正在加载所选时间区间统计…</span>
        </template>
        <template v-else-if="store.periodError">
          <span class="scope-error-text">周期统计加载失败：{{ store.periodError }}</span>
        </template>
        <template v-else-if="activePeriod">
          <span class="scope-strong">
            {{ activePeriod.label }}：{{ activePeriod.start }} 至 {{ activePeriod.effective_end }}
            <template v-if="activePeriod.status === 'in_progress'">
              （自然周期至 {{ activePeriod.calendar_end }} · 进行中）
            </template>
          </span>
          <span class="scope-sep">|</span>
          <span>对比：{{ comparisonLabel }}</span>
          <span class="scope-sep">|</span>
          <span>{{ coverageNote }}</span>
        </template>
      </div>

      <NTag size="small" :bordered="false" round>个人专注与 AI 耗时分开统计</NTag>
    </div>

    <!-- Period Load Error Banner (Does not block independent Annual Heatmap below) -->
    <section
      v-if="store.periodError"
      class="surface-card state-card error-card"
      role="alert"
    >
      <div class="state-icon danger" aria-hidden="true">
        <AlertCircle :size="22" />
      </div>
      <h2 class="state-title">暂时无法加载该区间的洞察统计</h2>
      <p class="state-desc">
        {{ store.periodError }}。已清空旧区间显示以防数据残留，下方年度热力图仍可独立查看。
      </p>
      <div class="state-actions">
        <NButton type="primary" size="small" @click="store.fetchPeriod({ force: true })">
          <template #icon><RefreshCw :size="13" /></template>
          重试加载
        </NButton>
        <NButton
          v-if="store.periodKey !== 'this_week'"
          size="small"
          @click="handleSelectPeriod('this_week')"
        >
          回到本周
        </NButton>
      </div>
    </section>

    <!-- First-Use Onboarding State (DB has zero recorded days) -->
    <section v-else-if="isFirstUse" class="surface-card state-card">
      <div class="state-icon accent" aria-hidden="true">
        <LineChart :size="22" />
      </div>
      <h2 class="state-title">欢迎来到「洞察」—— 你的成长轨迹将从今天开始沉淀</h2>
      <p class="state-desc">
        当前本地工作台尚无历史任务、专注、习惯打卡或复盘记录。系统严格区分「无记录」与「0 值」，暂无数据时不展示虚假百分比，也不触发 AI 推断。
      </p>
      <div class="state-actions">
        <NButton type="primary" size="small" @click="router.push('/')">
          去今日工作台开始记录
        </NButton>
      </div>
    </section>

    <!-- Empty Selected Range State (DB has records, but this window has 0 recorded days) -->
    <section v-else-if="isEmptyRange" class="surface-card state-card">
      <div class="state-icon warning" aria-hidden="true">
        <CalendarOff :size="22" />
      </div>
      <h2 class="state-title">所选时间区间内暂无可统计记录</h2>
      <p class="state-desc">
        该区间缺少已记录的任务、专注、打卡或复盘标记。系统按「未知」处理且不记作 0，已禁用环比对比。
      </p>
      <div class="state-actions">
        <NButton
          v-if="store.periodKey !== 'this_week'"
          type="primary"
          size="small"
          @click="handleSelectPeriod('this_week')"
        >
          回到「本周」
        </NButton>
        <NButton
          v-if="store.coverageEnd"
          size="small"
          secondary
          type="primary"
          @click="store.openDayDrawer(store.coverageEnd)"
        >
          查看最近记录日（{{ store.coverageEnd }}）
        </NButton>
      </div>
    </section>

    <!-- Layer 1: KPI Summary (Default Expanded) -->
    <InsightsKpiSummary
      v-else
      :data="store.activePeriodData"
      :loading="store.periodLoading"
      @jump-tab="handleJumpToTab"
    />

    <!-- Layer 2: Annual Heatmap (Independent Year) + Verifiable Growth Milestones (Default Expanded) -->
    <section class="growth-grid" aria-label="年度热力图与成长里程碑">
      <InsightsHeatmapCard
        :year="store.heatmapYear"
        :available-years="store.availableHeatmapYears"
        :metric="store.heatmapMetric"
        :grid="store.heatmapGrid"
        :selected-date="store.selectedHeatmapDate"
        :selected-cell="store.selectedHeatmapCell"
        :loading="store.heatmapLoading"
        :error="store.heatmapError"
        :server-today="store.serverToday"
        @update:year="(y) => store.selectHeatmapYear(y)"
        @update:metric="(m) => store.selectHeatmapMetric(m)"
        @select-date="(d) => store.selectHeatmapDate(d)"
        @open-day="(d) => store.openDayDrawer(d)"
        @retry="store.fetchHeatmapYear(store.heatmapYear, { force: true })"
      />

      <InsightsMilestonesCard
        :year="store.heatmapYear"
        :milestones="store.milestones"
        :loading="store.heatmapLoading"
        @inspect="(d) => store.openDayDrawer(d)"
      />
    </section>

    <!-- Layer 3: Registered Weekly Report Summary (Expanded) & AI Interpretation (Collapsed by Default) -->
    <InsightsModuleBoundary
      v-if="reportModuleEntry && !isFirstUse"
      :module-name="reportModuleEntry.title"
    >
      <component
        :is="reportModuleEntry.component"
        :context="moduleContext"
        :report-expanded="store.reportExpanded"
        :ai-expanded="store.aiExpanded"
        :week-start="store.weeklyReportWeekStart"
        @toggle-report="store.toggleReportExpanded()"
        @toggle-ai="store.toggleAiExpanded()"
        @update:week-start="(w: string | null) => (store.weeklyReportWeekStart = w)"
      />
    </InsightsModuleBoundary>

    <!-- v1.4 目标洞察与下周建议带入（接口未就绪时仅展示降级提示，不影响既有复盘） -->
    <GoalInsightsPanel v-if="!isFirstUse" :query="store.activeQuery" />

    <!-- Layer 4: Registered Trend & Detail Single-Card Tabs (Collapsed by Default per ARIE-39 #2 & #3) -->
    <section
      v-if="!isFirstUse"
      id="insights-deep-dive"
      ref="deepDiveRef"
      class="surface-card details-shell"
      aria-label="趋势与明细分析"
    >
      <div class="details-header">
        <div class="details-header-left">
          <h2 class="details-title">趋势与明细分析</h2>
          <div class="segmented-control" role="tablist" aria-label="分析维度切换">
            <button
              v-for="(tab, tabIdx) in detailTabs"
              :key="tab.id"
              :id="`insights-tab-${tab.id}`"
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: store.activeDetailTab === tab.id }"
              :aria-selected="store.activeDetailTab === tab.id"
              :tabindex="store.activeDetailTab === tab.id ? 0 : -1"
              aria-controls="insights-deep-dive-panel"
              @click="handleSelectDetailTab(tab.id)"
              @keydown="handleDetailTabKeydown($event, tabIdx)"
            >
              {{ tab.label }}
            </button>
          </div>
        </div>

        <NButton
          size="small"
          quaternary
          :aria-expanded="store.detailsExpanded"
          aria-controls="insights-deep-dive-panel"
          @click="store.toggleDetailsExpanded()"
        >
          <template #icon>
            <ChevronUp v-if="store.detailsExpanded" :size="14" />
            <ChevronDown v-else :size="14" />
          </template>
          {{ store.detailsExpanded ? '收起趋势明细' : '展开趋势明细' }}
        </NButton>
      </div>

      <div
        v-if="store.detailsExpanded && activeTabEntry"
        id="insights-deep-dive-panel"
        role="tabpanel"
        :aria-labelledby="`insights-tab-${activeTabEntry.id}`"
        class="details-body"
      >
        <InsightsModuleBoundary :module-name="activeTabEntry.label">
          <component
            :is="activeTabEntry.component"
            :tab-id="activeTabEntry.id"
            :owner-issue="activeTabEntry.ownerIssue"
            :description="activeTabEntry.description"
            :context="moduleContext"
          />
        </InsightsModuleBoundary>
      </div>
    </section>

    <!-- Day Detail Drilldown Drawer -->
    <InsightsDayDrawer
      :show="store.drawerOpen"
      :date="store.drawerDate"
      :day-state="drawerDayInfo.state"
      :day-fact="drawerDayInfo.fact"
      :server-today="store.serverToday"
      @update:show="(v) => (v ? null : store.closeDayDrawer())"
      @step-day="(delta) => store.stepDayDrawer(delta)"
    />
  </div>
</template>

<style scoped>
.insights-page {
  max-width: 1440px;
}

.page-title-group {
  min-width: 0;
}

.page-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.filter-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.custom-date-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.custom-date-picker {
  width: 136px;
}

.date-sep {
  font-size: 12px;
  color: var(--text-muted);
}

.inline-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  margin-bottom: 12px;
  font-size: 12.5px;
}

.inline-alert.warning {
  background: var(--warning-soft);
  border: 1px solid rgba(180, 83, 9, 0.28);
  color: var(--text-primary);
}

.scope-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 14px;
  padding: 9px 14px;
  margin-bottom: var(--section-gap);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.scope-strip-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.scope-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--accent);
  flex-shrink: 0;
}

.scope-strong {
  color: var(--text-primary);
  font-weight: 600;
}

.scope-sep {
  color: var(--border-strong);
}

.scope-error-text {
  color: var(--danger);
  font-weight: 500;
}

.state-card {
  padding: 32px 20px;
  margin-bottom: var(--section-gap);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.state-icon {
  width: 46px;
  height: 46px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.state-icon.accent {
  background: var(--accent-soft);
  color: var(--accent);
}

.state-icon.warning {
  background: var(--warning-soft);
  color: var(--warning);
}

.state-icon.danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.state-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.state-desc {
  margin: 0;
  max-width: 540px;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.state-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.growth-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--section-gap);
  margin-bottom: var(--section-gap);
  align-items: stretch;
}

.details-shell {
  overflow: hidden;
}

.details-header {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.details-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}

.details-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.details-body {
  padding: var(--card-pad-y) var(--card-pad-x);
  border-top: 1px solid var(--border-subtle);
}

@media (max-width: 1180px) {
  .growth-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 767px) {
  .filter-controls {
    width: 100%;
  }

  .filter-controls .segmented-control {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
  }

  .custom-date-box {
    width: 100%;
  }

  .custom-date-picker {
    flex: 1;
    min-width: 120px;
  }

  .details-header-left {
    width: 100%;
  }

  .details-header-left .segmented-control {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
  }

  .details-header {
    padding: 12px;
  }

  .details-body {
    padding: 12px;
  }
}
</style>
