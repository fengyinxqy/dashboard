<script setup lang="ts">
import type {
  WeeklyMetricKey,
  WeeklyReportMetricSnapshot,
  WeeklyReportResponse,
} from '@dashboard/shared';
import {
  AlertCircle,
  AlertTriangle,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  Info,
  Lock,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
} from 'lucide-vue-next';
import { NAlert, NButton, NSkeleton, NTag } from 'naive-ui';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { InsightsModuleContext } from '@/modules/insights/registry';
import { describeComparisonReasons } from '@/utils/insights';
import AiModelConfigModal from './AiModelConfigModal.vue';
import {
  describeNullReason,
  formatGeneratedAt,
  formatInterval,
  formatSnapshotDelta,
  formatSnapshotFraction,
  formatSnapshotValue,
  getAiStatusPresentation,
  mondayOfYmd,
} from './formatters';
import { formatAiChannelDisplay } from './useAiModelConfig';
import { createWeeklyReportController } from './useWeeklyReport';
import WeeklySuggestionCard from './WeeklySuggestionCard.vue';

const props = withDefaults(
  defineProps<{
    context?: InsightsModuleContext;
    reportExpanded?: boolean;
    aiExpanded?: boolean;
    /** 固定样例/外部注入：提供后可直接渲染，便于测试与预览 */
    initialData?: WeeklyReportResponse | null;
    /** 为 false 时不在挂载时自动拉取 GET 接口 */
    autoFetch?: boolean;
    /** 可选外部保持的自然周周一（用于跨页面返回时还原所看周次） */
    weekStart?: string | null;
  }>(),
  {
    reportExpanded: true,
    aiExpanded: false,
    initialData: null,
    autoFetch: true,
    weekStart: null,
  },
);

const emit = defineEmits<{
  'toggle-report': [];
  'toggle-ai': [];
  'update:weekStart': [weekStart: string | null];
}>();

const controller = createWeeklyReportController({
  initialData: props.initialData,
  initialWeekStart: props.weekStart,
});

const allEvidenceExpanded = ref<boolean | null>(null);
const configModalOpen = ref(false);

const report = controller.report;
const loading = controller.loading;
const error = controller.error;
const aiSubmitting = controller.aiSubmitting;
const aiRequestError = controller.aiRequestError;

const week = computed(() => report.value?.week ?? null);
const sections = computed(() => report.value?.sections ?? null);
const ai = computed(() => report.value?.ai ?? null);
const recordedDays = computed(() => report.value?.period.facts.recorded_days ?? 0);
const isEmptyWeek = computed(() => report.value?.period.facts.unknown_reason === 'no_recorded_days');

const aiPresentation = computed(() => getAiStatusPresentation(ai.value, recordedDays.value));
const isChannelConfigured = computed(() => Boolean(ai.value?.channel.configured));
const channelDisplayName = computed(() => formatAiChannelDisplay(ai.value?.channel.name));

const achievementMap = computed(() => {
  const map = new Map<WeeklyMetricKey, WeeklyReportMetricSnapshot>();
  for (const item of sections.value?.achievements ?? []) {
    map.set(item.metric, item);
  }
  return map;
});

const achievementCards = computed(() => {
  const m = achievementMap.value;
  if (m.size === 0) return [];
  const tasksDone = m.get('tasks_completed_days');
  const tasksPlanned = m.get('tasks_planned_days');
  const taskRate = m.get('task_completion_rate');
  const focus = m.get('focus_minutes_total');
  const habits = m.get('habit_checkins');
  const habitRate = m.get('habit_quota_rate');
  const reviewDays = m.get('review_final_days');
  const reviewRate = m.get('review_final_rate');
  const aiDeliveries = m.get('ai_archived_deliveries');

  return [
    {
      key: 'tasks',
      label: '任务完成',
      value:
        tasksDone?.value !== null && tasksDone !== undefined
          ? `${tasksDone.value}/${tasksPlanned?.value ?? '—'} 日次`
          : '—',
      sub:
        taskRate?.value !== null && taskRate !== undefined
          ? `完成率 ${formatSnapshotValue(taskRate.value, 'percent')}`
          : describeNullReason(taskRate?.null_reason),
    },
    {
      key: 'focus',
      label: '个人有效专注',
      value: focus ? formatSnapshotValue(focus.value, 'minutes') : '—',
      sub: focus?.value === null ? describeNullReason(focus.null_reason) : '不含 AI 耗时',
    },
    {
      key: 'habits',
      label: '习惯打卡与配额',
      value: habits ? formatSnapshotValue(habits.value, 'count', 'habit_checkins') : '—',
      sub:
        habitRate?.value !== null && habitRate !== undefined
          ? `配额达成率 ${formatSnapshotValue(habitRate.value, 'percent')}`
          : describeNullReason(habitRate?.null_reason),
    },
    {
      key: 'review',
      label: '定稿复盘',
      value: reviewDays ? formatSnapshotValue(reviewDays.value, 'count', 'review_final_days') : '—',
      sub:
        reviewRate?.value !== null && reviewRate !== undefined
          ? `定稿率 ${formatSnapshotValue(reviewRate.value, 'percent')}`
          : describeNullReason(reviewRate?.null_reason),
    },
    {
      key: 'ai',
      label: 'AI 归档交付',
      value: aiDeliveries
        ? formatSnapshotValue(aiDeliveries.value, 'count', 'ai_archived_deliveries')
        : '—',
      sub: '独立统计（与个人专注分开）',
    },
  ];
});

const displayDeltas = computed(() => {
  const changes = sections.value?.changes;
  if (!changes || !changes.eligible) return [];
  const preferredKeys: WeeklyMetricKey[] = [
    'focus_minutes_total',
    'task_completion_rate',
    'tasks_completed_days',
    'habit_quota_rate',
    'review_final_rate',
    'deferred_task_days',
    'ai_archived_deliveries',
  ];
  const byKey = new Map(changes.deltas.map((item) => [item.metric, item]));
  return preferredKeys
    .map((key) => byKey.get(key))
    .filter((item): item is WeeklyReportMetricSnapshot => item !== undefined);
});

const canJumpLatestRecordedWeek = computed(() => {
  if (!isEmptyWeek.value || !report.value?.coverage_end || !week.value) return false;
  return mondayOfYmd(report.value.coverage_end) !== week.value.week_start;
});

const comparisonHeadline = computed(() => {
  const changes = sections.value?.changes;
  if (!changes) return '';
  if (!changes.eligible) {
    return `暂不可环比（${describeComparisonReasons(changes.reasons)}）`;
  }
  const ruleLabel = changes.rule === 'previous_same_weekdays' ? '上周同期' : '上期等长区间';
  return `对比${ruleLabel} ${formatInterval(changes.previous_interval)}`;
});

const nonZeroLeftoversCount = computed(() =>
  (sections.value?.leftovers ?? []).reduce(
    (sum, item) => sum + (item.value !== null && item.value > 0 ? 1 : 0),
    0,
  ),
);

function handleRefresh(): void {
  void controller.loadWeek(controller.activeWeekStart.value, { force: true });
}

function handleTriggerAi(): void {
  allEvidenceExpanded.value = null;
  void controller.triggerAiInterpretation();
}

function handleToggleAllEvidence(): void {
  allEvidenceExpanded.value = allEvidenceExpanded.value === true ? false : true;
}

function handleJumpCoverageWeek(): void {
  if (!report.value?.coverage_end) return;
  void controller.goToDateWeek(report.value.coverage_end);
}

function handleOpenConfigModal(): void {
  configModalOpen.value = true;
}

function handleModelConfigChanged(): void {
  // 配置保存/清除后仅通过 GET 刷新自然周状态与通道信息，绝不自动触发推理
  void controller.invalidateCacheAndReload();
}

watch(
  () => controller.report.value,
  (loaded) => {
    if (!loaded) return;
    const nextValue = loaded.week.is_current_week ? null : loaded.week.week_start;
    const propNormalized = props.weekStart ? mondayOfYmd(props.weekStart) : null;
    if (nextValue !== propNormalized) {
      emit('update:weekStart', nextValue);
    }
  },
);

watch(
  () => props.weekStart,
  (nextWeek) => {
    if (!props.autoFetch || props.initialData) return;
    const normalized = nextWeek ? mondayOfYmd(nextWeek) : null;
    if (normalized === null) {
      if (controller.report.value && !controller.report.value.week.is_current_week) {
        void controller.goCurrentWeek();
      }
      return;
    }
    if (normalized !== controller.activeWeekStart.value) {
      void controller.loadWeek(normalized);
    }
  },
);

onMounted(() => {
  if (props.autoFetch && !props.initialData) {
    void controller.loadWeek(props.weekStart ?? undefined);
  }
});

onBeforeUnmount(() => {
  controller.dispose();
});
</script>

<template>
  <section class="surface-card weekly-report-card" aria-label="自动周报与可核实 AI 建议">
    <!-- Top Bar: Title + Natural Week Switcher + Expand/Collapse Controls -->
    <div class="report-top">
      <div class="title-cluster">
        <div class="title-row">
          <h2 class="card-title">
            <FileText :size="15" class="title-icon" aria-hidden="true" />
            自动周报与可核实 AI 建议
          </h2>
          <NTag v-if="week" size="small" :bordered="false" round :type="week.is_current_week ? 'primary' : 'default'">
            {{ week.status === 'in_progress' ? '本周进行中' : '自然周已结束' }}
          </NTag>
          <NTag size="small" :bordered="false" round>只读 · 不自动派单或发送</NTag>
        </div>

        <div class="week-nav tabular-nums" role="group" aria-label="自然周切换">
          <NButton
            size="tiny"
            quaternary
            :disabled="!controller.canGoPrevWeek.value"
            aria-label="上一自然周"
            @click="controller.goPreviousWeek()"
          >
            <template #icon><ChevronLeft :size="14" /></template>
            上周
          </NButton>

          <span class="week-label">
            <CalendarRange :size="13" aria-hidden="true" />
            <template v-if="week">
              {{ week.week_start }} ~ {{ week.week_end }}
            </template>
            <template v-else>当前自然周</template>
          </span>

          <NButton
            size="tiny"
            quaternary
            :disabled="!controller.canGoNextWeek.value"
            aria-label="下一自然周"
            @click="controller.goNextWeek()"
          >
            下周
            <template #icon><ChevronRight :size="14" /></template>
          </NButton>

          <NButton
            v-if="week && !week.is_current_week"
            size="tiny"
            secondary
            type="primary"
            :disabled="loading"
            @click="controller.goCurrentWeek()"
          >
            回到本周
          </NButton>

          <NButton
            size="tiny"
            quaternary
            :loading="loading"
            aria-label="刷新当前自然周基础周报"
            title="仅刷新基础周报与缓存状态，不调用 AI"
            @click="handleRefresh"
          >
            <template #icon><RefreshCw :size="12" /></template>
          </NButton>
        </div>
      </div>

      <div class="tools">
        <NButton
          size="small"
          :secondary="!isChannelConfigured"
          :quaternary="isChannelConfigured"
          :type="!isChannelConfigured ? 'primary' : 'default'"
          aria-label="打开周报 AI 模型设置"
          :title="isChannelConfigured ? `当前模型：${channelDisplayName}` : '配置 OpenAI / Anthropic / DeepSeek 模型'"
          @click="handleOpenConfigModal"
        >
          <template #icon><SlidersHorizontal :size="13" /></template>
          <span>模型设置</span>
          <span
            class="config-status-dot"
            :class="isChannelConfigured ? 'is-ready' : 'is-unconfigured'"
            aria-hidden="true"
          />
        </NButton>

        <NButton
          size="small"
          quaternary
          :aria-expanded="reportExpanded"
          @click="emit('toggle-report')"
        >
          <template #icon>
            <ChevronUp v-if="reportExpanded" :size="14" />
            <ChevronDown v-else :size="14" />
          </template>
          {{ reportExpanded ? '收起周报摘要' : '展开周报摘要' }}
        </NButton>

        <NButton
          size="small"
          type="primary"
          :secondary="!aiExpanded"
          :aria-expanded="aiExpanded"
          @click="emit('toggle-ai')"
        >
          <template #icon><Sparkles :size="13" /></template>
          {{ aiExpanded ? '收起 AI 解读' : aiPresentation.toggleSummary }}
        </NButton>
      </div>
    </div>

    <!-- Base Weekly Report Body (Default Expanded per ARIE-39 #2) -->
    <div v-if="reportExpanded" class="report-body">
      <!-- Loading Skeleton -->
      <div v-if="loading && !report" class="report-skeleton-grid" aria-busy="true">
        <div v-for="i in 4" :key="i" class="skeleton-box">
          <NSkeleton text style="width: 38%" />
          <NSkeleton text :repeat="3" style="margin-top: 8px" />
        </div>
      </div>

      <!-- Load Error -->
      <div v-else-if="error && !report" class="report-error-box" role="alert">
        <AlertCircle :size="18" class="error-icon" aria-hidden="true" />
        <div class="error-content">
          <div class="error-title">自然周报加载失败</div>
          <div class="error-desc">{{ error }}</div>
        </div>
        <NButton size="small" type="primary" @click="handleRefresh">
          <template #icon><RefreshCw :size="13" /></template>
          重试
        </NButton>
      </div>

      <!-- Loaded Base Weekly Report -->
      <template v-else-if="report && sections && week">
        <!-- Inline refresh error while stale week stays visible -->
        <div v-if="error" class="inline-banner warning" role="alert">
          <AlertTriangle :size="14" aria-hidden="true" />
          <span>刷新周报失败：{{ error }}</span>
        </div>

        <!-- Natural-Week Coverage Context Strip -->
        <div class="week-meta-strip tabular-nums">
          <span class="meta-item">
            自然周口径（独立于顶部滚动筛选）：有效统计
            <strong>{{ week.week_start }} ~ {{ week.effective_end }}</strong>
          </span>
          <span class="meta-sep">|</span>
          <span class="meta-item">
            已记录 <strong>{{ recordedDays }}</strong> 天
          </span>
          <span class="meta-sep">|</span>
          <span class="meta-item">{{ comparisonHeadline }}</span>
        </div>

        <!-- Empty Natural Week -->
        <div v-if="isEmptyWeek" class="empty-week-box">
          <div class="empty-week-text">
            <strong>{{ week.label }}</strong> 内暂无已记录日。系统严格区分「无记录」与「0 值」，不补零、不生成对比变化或推断建议。
          </div>
          <NButton
            v-if="canJumpLatestRecordedWeek"
            size="small"
            secondary
            type="primary"
            @click="handleJumpCoverageWeek"
          >
            查看最近有记录的自然周（{{ report.coverage_end }} 所在周）
          </NButton>
        </div>

        <!-- 4 Structured Base Weekly Report Sections -->
        <div v-else class="sections-grid">
          <!-- 1. Achievements -->
          <section class="section-box" aria-label="本周成果">
            <div class="section-box-head">
              <h3 class="section-box-title">
                <CheckCircle2 :size="14" class="sec-icon accent" aria-hidden="true" />
                本周成果
              </h3>
              <span class="section-box-sub tabular-nums">{{ week.week_start }} ~ {{ week.effective_end }}</span>
            </div>

            <div class="achievements-list tabular-nums">
              <div v-for="item in achievementCards" :key="item.key" class="achievement-row">
                <div class="ach-left">
                  <span class="ach-label">{{ item.label }}</span>
                  <span class="ach-sub">{{ item.sub }}</span>
                </div>
                <strong class="ach-value">{{ item.value }}</strong>
              </div>
            </div>
          </section>

          <!-- 2. Changes vs Previous Comparable Period -->
          <section class="section-box" aria-label="较上期变化">
            <div class="section-box-head">
              <h3 class="section-box-title">
                <TrendingUp :size="14" class="sec-icon accent" aria-hidden="true" />
                较上期变化
              </h3>
              <span class="section-box-sub tabular-nums">
                {{ sections.changes.eligible ? formatInterval(sections.changes.previous_interval) : '不可比' }}
              </span>
            </div>

            <div v-if="!sections.changes.eligible" class="muted-callout">
              <Info :size="14" class="callout-icon" aria-hidden="true" />
              <span>{{ sections.changes.note ?? '暂不可直接环比，不展示变化结论。' }}</span>
            </div>

            <div v-else class="deltas-list tabular-nums">
              <div v-for="item in displayDeltas" :key="item.metric" class="delta-row">
                <div class="delta-meta">
                  <span class="delta-name">{{ item.label }}</span>
                  <span class="delta-compare">
                    本期 {{ formatSnapshotValue(item.value, item.unit, item.metric) }}
                    · 上期 {{ formatSnapshotValue(item.previous_value, item.unit, item.metric) }}
                  </span>
                </div>
                <span class="delta-pill" :class="`tone-${formatSnapshotDelta(item).tone}`">
                  {{ formatSnapshotDelta(item).text }}
                </span>
              </div>
            </div>
          </section>

          <!-- 3. Growth Highlights -->
          <section class="section-box" aria-label="成长亮点">
            <div class="section-box-head">
              <h3 class="section-box-title">
                <Sparkles :size="14" class="sec-icon accent" aria-hidden="true" />
                成长亮点
              </h3>
              <span class="section-box-sub">均有数值与区间依据</span>
            </div>

            <div v-if="sections.growth_highlights.length === 0" class="muted-callout">
              <Info :size="14" class="callout-icon" aria-hidden="true" />
              <span>本周暂无满足条件的环比上升或满额达成亮点（不虚构表扬）。</span>
            </div>

            <div v-else class="highlights-list">
              <div v-for="hl in sections.growth_highlights" :key="hl.key" class="highlight-item">
                <div class="hl-title">{{ hl.title }}</div>
                <p class="hl-text tabular-nums">{{ hl.text }}</p>
                <div v-if="hl.evidence.length > 0" class="hl-evidence-line tabular-nums">
                  <span v-for="ev in hl.evidence" :key="ev.metric" class="hl-ev-tag">
                    {{ ev.label }}：{{ formatSnapshotValue(ev.value, ev.unit, ev.metric) }}
                    <template v-if="ev.previous_interval">
                      （对比 {{ formatInterval(ev.previous_interval) }}）
                    </template>
                  </span>
                </div>
              </div>
            </div>
          </section>

          <!-- 4. Leftovers -->
          <section class="section-box" aria-label="遗留事项">
            <div class="section-box-head">
              <h3 class="section-box-title">
                <AlertTriangle :size="14" class="sec-icon warning" aria-hidden="true" />
                遗留与待关注
              </h3>
              <span class="section-box-sub tabular-nums">
                {{ nonZeroLeftoversCount > 0 ? `${nonZeroLeftoversCount} 项待跟进` : '暂无遗留项' }}
              </span>
            </div>

            <div class="leftovers-list tabular-nums">
              <div v-for="item in sections.leftovers" :key="item.metric" class="leftover-row">
                <div class="leftover-left">
                  <span class="leftover-label">{{ item.label }}</span>
                  <span v-if="item.value === null" class="leftover-note">
                    {{ describeNullReason(item.null_reason) }}
                  </span>
                  <span v-else-if="formatSnapshotFraction(item)" class="leftover-note">
                    {{ formatSnapshotFraction(item) }}
                  </span>
                  <span v-else-if="item.delta !== null" class="leftover-note">
                    较上期 {{ formatSnapshotDelta(item).text }}
                  </span>
                </div>
                <span
                  class="leftover-val"
                  :class="{
                    'is-warn': item.value !== null && item.value > 0,
                    'is-clear': item.value === 0,
                    'is-null': item.value === null,
                  }"
                >
                  {{ formatSnapshotValue(item.value, item.unit, item.metric) }}
                </span>
              </div>
            </div>
          </section>
        </div>
      </template>
    </div>

    <!-- User-Triggered AI Interpretation Panel (Collapsed by Default per ARIE-39 #2 & #4) -->
    <div v-if="aiExpanded" class="ai-panel" aria-label="可核实的 AI 周报解读">
      <div class="ai-panel-top">
        <div class="ai-panel-title-group">
          <span class="ai-badge">
            <Sparkles :size="12" aria-hidden="true" />
            可核实 AI 解读
          </span>
          <NTag size="small" :bordered="false" round :type="aiPresentation.tagType">
            {{ aiPresentation.badgeText }}
          </NTag>
          <span class="channel-meta">
            <Lock :size="12" aria-hidden="true" />
            <template v-if="isChannelConfigured">
              当前模型：{{ channelDisplayName }}
            </template>
            <template v-else>未配置可用模型通道</template>
          </span>
        </div>

        <div class="ai-panel-actions">
          <NButton
            size="tiny"
            quaternary
            @click="handleOpenConfigModal"
          >
            <template #icon><SlidersHorizontal :size="12" /></template>
            {{ isChannelConfigured ? '更换模型' : '配置模型' }}
          </NButton>

          <NButton
            v-if="ai?.status === 'generated' && ai.suggestions.length > 0"
            size="tiny"
            quaternary
            @click="handleToggleAllEvidence"
          >
            {{ allEvidenceExpanded ? '收起全部依据' : '展开全部依据' }}
          </NButton>

          <NButton
            v-if="aiPresentation.canTrigger || aiRequestError"
            size="small"
            type="primary"
            :loading="aiSubmitting"
            :disabled="loading || !report"
            @click="handleTriggerAi"
          >
            <template #icon><Sparkles :size="13" /></template>
            {{ aiSubmitting ? '正在生成并校验…' : aiPresentation.actionLabel }}
          </NButton>
        </div>
      </div>

      <p class="privacy-ribbon">
        仅向已授权通道发送本周聚合数值（不上传任务标题、复盘文本、笔记或密钥）；每条建议强制核验比较区间、指标与数值，拒绝把相关性写成因果，且只读不自动派单或发送。
      </p>

      <!-- Network/HTTP failure on POST (preserves base weekly report above) -->
      <NAlert
        v-if="aiRequestError"
        type="warning"
        :bordered="false"
        class="ai-status-alert"
        title="AI 解读请求未完成（基础周报已完整保留）"
      >
        {{ aiRequestError }}。你可以稍后点击上方「{{ aiPresentation.actionLabel }}」重试。
      </NAlert>

      <!-- Loading state when report itself is still fetching -->
      <div v-if="loading && !report" class="ai-loading-note">
        正在读取自然周基础数据与本周缓存状态…
      </div>

      <!-- Status Views -->
      <template v-else-if="ai">
        <!-- 1. Generated (fresh or cached) -->
        <template v-if="ai.status === 'generated'">
          <div class="generated-meta-bar tabular-nums">
            <span class="verified-pill">
              <ShieldCheck :size="13" aria-hidden="true" />
              数值与非因果校验通过
            </span>
            <span class="cache-pill">
              {{ ai.from_cache ? '命中本周缓存 · 重复打开不重复调用' : '本次新生成 · 已按用户与自然周缓存' }}
            </span>
            <span v-if="ai.generated_at" class="gen-time">
              生成于 {{ formatGeneratedAt(ai.generated_at) }}
            </span>
          </div>

          <div class="suggestions-list">
            <WeeklySuggestionCard
              v-for="(item, idx) in ai.suggestions"
              :key="item.id"
              :suggestion="item"
              :index="idx"
              :force-expanded="allEvidenceExpanded"
            />
          </div>
        </template>

        <!-- 2. Validation Failed (explicit issues list + retry) -->
        <NAlert
          v-else-if="ai.status === 'validation_failed'"
          type="warning"
          :bordered="false"
          class="ai-status-alert"
          :title="ai.message"
        >
          <p class="alert-helper">{{ aiPresentation.helperText }}</p>
          <ul v-if="ai.validation?.issues?.length" class="validation-issues-list">
            <li v-for="(issue, idx) in ai.validation.issues" :key="idx">{{ issue }}</li>
          </ul>
        </NAlert>

        <!-- 3. Not Generated / No Authorization / Insufficient Data / Offline -->
        <NAlert
          v-else
          :type="aiPresentation.alertType"
          :bordered="false"
          class="ai-status-alert"
          :title="ai.message"
        >
          <div class="alert-body-stack">
            <span>{{ aiPresentation.helperText }}</span>
            <div
              v-if="ai.status === 'no_authorization' || ai.status === 'offline'"
              class="alert-inline-actions"
            >
              <NButton
                size="tiny"
                :type="ai.status === 'no_authorization' ? 'primary' : 'default'"
                secondary
                @click="handleOpenConfigModal"
              >
                <template #icon><SlidersHorizontal :size="12" /></template>
                {{ ai.status === 'no_authorization' ? '立即配置模型' : '检查模型设置' }}
              </NButton>
            </div>
          </div>
        </NAlert>
      </template>
    </div>

    <AiModelConfigModal
      v-model:show="configModalOpen"
      @saved="handleModelConfigChanged"
      @cleared="handleModelConfigChanged"
    />
  </section>
</template>

<style scoped>
.weekly-report-card {
  margin-bottom: var(--section-gap);
  overflow: hidden;
}

.report-top {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.title-cluster {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.title-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.week-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.week-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.config-status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin-inline-start: 5px;
  flex-shrink: 0;
}

.config-status-dot.is-ready {
  background: var(--success);
}

.config-status-dot.is-unconfigured {
  background: var(--warning);
}

.report-body {
  padding: 14px var(--card-pad-x);
}

.report-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.skeleton-box {
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.report-error-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.22);
}

.error-icon {
  color: var(--danger);
  flex-shrink: 0;
}

.error-content {
  flex: 1;
  min-width: 180px;
}

.error-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.error-desc {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.inline-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  margin-bottom: 10px;
  font-size: 12px;
}

.inline-banner.warning {
  background: var(--warning-soft);
  color: var(--text-primary);
}

.week-meta-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 7px 11px;
  margin-bottom: 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.meta-item strong {
  color: var(--text-primary);
  font-weight: 600;
}

.meta-sep {
  color: var(--border-strong);
}

.empty-week-box {
  padding: 16px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px dashed var(--border-strong);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.empty-week-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.sections-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.section-box {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.section-box-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sec-icon.accent {
  color: var(--accent);
}

.sec-icon.warning {
  color: var(--warning);
}

.section-box-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.achievements-list,
.deltas-list,
.leftovers-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.achievement-row,
.delta-row,
.leftover-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.ach-left,
.delta-meta,
.leftover-left {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.ach-label,
.delta-name,
.leftover-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.ach-sub,
.delta-compare,
.leftover-note {
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.ach-value {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  flex-shrink: 0;
}

.delta-pill {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.tone-up {
  color: var(--success);
}

.tone-down {
  color: var(--warning);
}

.tone-flat {
  color: var(--text-muted);
}

.muted-callout {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.callout-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-top: 2px;
}

.highlights-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.highlight-item {
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.hl-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.hl-text {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.hl-evidence-line {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}

.hl-ev-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}

.leftover-val {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.leftover-val.is-warn {
  color: var(--warning);
}

.leftover-val.is-clear {
  color: var(--success);
}

.leftover-val.is-null {
  color: var(--text-muted);
}

/* AI Panel */
.ai-panel {
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  padding: 14px var(--card-pad-x);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-panel-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.ai-panel-title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ai-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--ai-soft);
  color: var(--ai-hue);
  border: 1px solid var(--ai-border);
}

.channel-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.ai-panel-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.privacy-ribbon {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.ai-status-alert {
  border-radius: var(--radius-md);
}

.alert-body-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.alert-inline-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.alert-helper {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
}

.validation-issues-list {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.55;
}

.ai-loading-note {
  font-size: 12.5px;
  color: var(--text-secondary);
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.generated-meta-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  font-size: 12px;
}

.verified-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--success);
  font-weight: 600;
}

.cache-pill {
  color: var(--text-secondary);
}

.gen-time {
  color: var(--text-muted);
}

.suggestions-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

@media (max-width: 1080px) {
  .sections-grid,
  .report-skeleton-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 767px) {
  .report-top,
  .report-body,
  .ai-panel {
    padding: 12px;
  }

  .tools {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
