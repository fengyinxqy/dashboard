<script setup lang="ts">
import type {
  AiDelegationStatus,
  InsightsAiCycleUnavailableReason,
  InsightsAiDelegationItem,
  InsightsAiDelegationsResponse,
  InsightsAiEventBucket,
  InsightsAiEventUnavailableReason,
  InsightsPeriodKey,
  InsightsPeriodQuery,
} from '@dashboard/shared';
import {
  AlertTriangle,
  Archive,
  Bot,
  Clock3,
  Info,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Timer,
  Undo2,
} from 'lucide-vue-next';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { fetchInsightsAiDelegations } from '@/api/insightsAi';
import { getAiStatusMeta } from '@/stores/aiDelegations';

const props = withDefaults(
  defineProps<{
    /** 统一周期筛选（与 ARIE-42/43 的洞察筛选保持一致） */
    period?: InsightsPeriodKey;
    start?: string;
    end?: string;
    /** 固定样例/外部注入数据：提供后不再自动请求（便于预览与契约测试） */
    initialData?: InsightsAiDelegationsResponse | null;
    /** 为 false 时不发请求（纯展示静态注入数据时使用） */
    autoFetch?: boolean;
    /** 嵌入到 InsightsView 单卡片趋势明细容器中时去除重复外框 */
    embedded?: boolean;
  }>(),
  {
    period: 'this_week',
    initialData: null,
    autoFetch: true,
    embedded: false,
  },
);

const STATUS_ORDER: AiDelegationStatus[] = [
  'needs_user',
  'pending_acceptance',
  'running',
  'awaiting_pickup',
  'failed',
  'cancelled',
  'archived',
];

const UNAVAILABLE_TEXT: Record<InsightsAiEventUnavailableReason, string> = {
  first_delivery_timestamp_missing: '缺少首次交付时间戳（数据审计 G10），不估算',
  pending_acceptance_timestamp_missing: '缺少待验收进入时间戳（数据审计 G10/G11），不估算',
};

const CYCLE_REASON_TEXT: Record<InsightsAiCycleUnavailableReason, string> = {
  not_archived: '未归档，不计算周期',
  missing_dispatched_at: '缺少派发时间，未估算',
  missing_archived_at: '缺少归档时间，未估算',
  invalid_timestamps: '时间戳缺失或倒挂，已跳过',
};

const rawData = ref<InsightsAiDelegationsResponse | null>(props.initialData);
const loadedQueryKey = ref<string | null>(props.initialData ? 'initial' : null);
const loading = ref(false);
const error = ref<string | null>(null);
let requestSeq = 0;
let controller: AbortController | null = null;

const query = computed<InsightsPeriodQuery>(() => ({
  period: props.period,
  start: props.period === 'custom' ? props.start : undefined,
  end: props.period === 'custom' ? props.end : undefined,
}));

const activeQueryKey = computed(() =>
  query.value.period === 'custom'
    ? `custom:${query.value.start ?? ''}:${query.value.end ?? ''}`
    : query.value.period,
);

const data = computed<InsightsAiDelegationsResponse | null>(() => {
  if (props.initialData) return props.initialData;
  if (!rawData.value) return null;
  return loadedQueryKey.value === activeQueryKey.value ? rawData.value : null;
});

async function load(): Promise<void> {
  if (!props.autoFetch) return;
  const reqKey = activeQueryKey.value;
  controller?.abort();
  controller = new AbortController();
  const seq = ++requestSeq;
  if (loadedQueryKey.value !== reqKey) {
    rawData.value = null;
    loadedQueryKey.value = null;
  }
  loading.value = true;
  error.value = null;
  try {
    const response = await fetchInsightsAiDelegations(query.value, controller.signal);
    if (seq === requestSeq) {
      rawData.value = response;
      loadedQueryKey.value = reqKey;
    }
  } catch (err) {
    if (seq !== requestSeq) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    if (loadedQueryKey.value !== reqKey) {
      rawData.value = null;
      loadedQueryKey.value = null;
    }
    error.value = err instanceof Error ? err.message : '加载 AI 委派洞察失败';
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

function refresh(): void {
  void load();
}

watch(
  () => [props.period, props.start, props.end, props.autoFetch] as const,
  () => {
    if (!props.autoFetch || props.initialData) return;
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller?.abort();
});

const period = computed(() => data.value?.period ?? null);
const isUnknown = computed(() => data.value?.period.unknown_reason === 'no_recorded_days');

const policyNotes = computed<string[]>(() => {
  const policy = data.value?.policy;
  if (!policy) return [];
  const notes: string[] = [];
  if (policy.event_date_basis === 'event_local_date') {
    notes.push('事件按事件时间戳的本地自然日（Asia/Shanghai）归属窗口，跨周交付归归档日');
  }
  if (policy.retry_dedup_key === 'request_id') {
    notes.push('重试/多次派发按 request_id 去重，同一委派只计一次');
  }
  if (policy.missing_timestamps_not_estimated) {
    notes.push('缺少可靠时间戳的事件不估算耗时，首次交付与待验收不回溯');
  }
  if (policy.inaccessible_filtered_before_aggregation) {
    notes.push('权限失效的委派在聚合前已过滤，不计数、不展示明细');
  }
  notes.push('当前状态为查询时点快照，不随周期变化');
  return notes;
});

function eventValue(bucket: InsightsAiEventBucket): string {
  if (bucket.count !== null) return String(bucket.count);
  return bucket.timestamp_available ? '未知' : '—';
}

function eventHint(bucket: InsightsAiEventBucket): string {
  if (bucket.count === null) {
    return bucket.timestamp_available ? '窗口内无已记录日，不记作 0' : '无可靠时间戳';
  }
  if (bucket.ids.length > 0) return `ID：${bucket.ids.join(' · ')}`;
  return '窗口内无事件';
}

const cycleValue = computed<string>(() => {
  const cycle = data.value?.cycle;
  if (!cycle) return '—';
  if (cycle.unknown_reason === 'no_recorded_days') return '未知';
  if (cycle.median_minutes === null) return '—';
  return `${cycle.median_minutes} 分钟`;
});

const cycleHint = computed<string>(() => {
  const cycle = data.value?.cycle;
  if (!cycle) return '';
  if (cycle.unknown_reason === 'no_recorded_days') return '无已记录日，中位数不可计算';
  if (cycle.sample_count === null) return '';
  if (cycle.sample_count === 0) return '窗口内无可计算周期的已归档委派';
  const parts = [`样本 ${cycle.sample_count} 条`];
  if (cycle.skipped_ids.length > 0) {
    parts.push(`跳过 ${cycle.skipped_ids.length} 条（${cycle.skipped_ids.join('、')}）`);
  }
  return parts.join(' · ');
});

const unavailableEvents = computed(() => {
  if (!data.value) return [];
  return [
    { key: 'first_delivered', label: '首次交付（事件）', bucket: data.value.events.first_delivered },
    { key: 'pending_acceptance', label: '待验收（事件）', bucket: data.value.events.pending_acceptance },
  ];
});

const statusGroups = computed(() => {
  const status = data.value?.current_status;
  if (!status) return [];
  return [
    {
      key: 'pending_acceptance',
      label: '待验收（当前）',
      items: status.pending_acceptance,
      empty: '无待验收委派',
    },
    {
      key: 'failed_not_returned',
      label: '失败且未收回',
      items: status.failed_not_returned,
      empty: '无失败未收回委派',
    },
    {
      key: 'cancelled_not_returned',
      label: '已取消且未收回',
      items: status.cancelled_not_returned,
      empty: '无取消未收回委派',
    },
    {
      key: 'returned',
      label: '已收回',
      items: status.returned,
      empty: '无已收回委派',
    },
  ];
});

function statusMeta(status: AiDelegationStatus) {
  return getAiStatusMeta(status);
}

function unavailableText(reason: InsightsAiEventUnavailableReason | null): string {
  return reason ? UNAVAILABLE_TEXT[reason] : '';
}

function cycleReasonText(reason: InsightsAiCycleUnavailableReason | null): string {
  return reason ? CYCLE_REASON_TEXT[reason] : '';
}

function isOutOfWindow(date: string | null): boolean {
  if (!date || !period.value) return false;
  return date < period.value.start || date > period.value.effective_end;
}

function itemNote(item: InsightsAiDelegationItem): string {
  if (item.event_dates.delegated && isOutOfWindow(item.event_dates.delegated) && item.event_dates.archived) {
    return `委派日 ${item.event_dates.delegated} 在窗口外，按归档日 ${item.event_dates.archived} 归属`;
  }
  if (item.retried) return `重试 ${item.attempts} 次，按 request_id 仅计一次`;
  if (
    item.cycle_unavailable_reason &&
    item.cycle_unavailable_reason !== 'not_archived'
  ) {
    return cycleReasonText(item.cycle_unavailable_reason);
  }
  if (item.status === 'failed' && !item.returned) return '失败未收回，与已取消/已收回可区分';
  if (item.status === 'cancelled' && !item.returned) return '已取消未收回';
  return '—';
}
</script>

<template>
  <section
    class="ai-insight"
    :class="{ 'surface-card': !embedded, 'is-embedded': embedded, 'is-loading': loading }"
    :aria-busy="loading"
    aria-label="AI 委派效率与交付记录"
  >
    <header class="ai-insight__header">
      <div>
        <div v-if="!embedded" class="ai-insight__eyebrow">
          <Sparkles :size="14" />
          <span>洞察 07</span>
        </div>
        <h2 class="ai-insight__title">AI 委派效率</h2>
        <p v-if="period" class="ai-insight__subtitle">
          {{ period.label }} · {{ period.start }} ~ {{ period.effective_end }}
          <template v-if="period.calendar_end !== period.effective_end">
            （自然周截至 {{ period.calendar_end }}，未来日不计入）
          </template>
          · 已记录 {{ period.recorded_days }} 天
        </p>
      </div>
      <button
        v-if="autoFetch"
        type="button"
        class="ai-insight__refresh"
        :disabled="loading"
        @click="refresh"
      >
        <RefreshCw :size="14" :class="{ spin: loading }" />
        {{ loading ? '加载中…' : '刷新' }}
      </button>
    </header>

    <div v-if="error && !data" class="ai-insight__state ai-insight__state--error" role="alert">
      <AlertTriangle :size="18" />
      <div>
        <div class="state-title">加载 AI 委派洞察失败</div>
        <div class="state-desc">{{ error }}</div>
      </div>
      <button type="button" class="ai-insight__retry" @click="refresh">重试</button>
    </div>

    <div v-else-if="!data" class="ai-insight__state">
      <Info :size="18" />
      <div class="state-title">{{ loading ? '正在加载 AI 委派洞察…' : '暂无 AI 委派洞察数据' }}</div>
    </div>

    <template v-else>
      <div v-if="error" class="ai-insight__inline-error" role="alert">
        <AlertTriangle :size="14" />
        <span>刷新失败：{{ error }}（当前展示上次结果）</span>
      </div>

      <div class="ai-insight__policy" role="note">
        <div class="policy-primary">
          <ShieldCheck :size="15" />
          <span>AI 用时独立统计，<strong>不计入个人专注时长</strong></span>
        </div>
        <ul class="policy-list">
          <li v-for="note in policyNotes" :key="note">{{ note }}</li>
        </ul>
      </div>

      <div v-if="isUnknown" class="ai-insight__unknown" role="status">
        <AlertTriangle :size="16" />
        <div>
          <strong>该窗口没有已记录日：事件与周期均为未知，不记作 0。</strong>
          <span>当前状态为查询时点快照，仍按全库可访问委派展示。</span>
        </div>
      </div>

      <div class="kpi-grid">
        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-icon"><Send :size="14" /></span>
            <span class="kpi-label">委派（窗口事件）</span>
          </div>
          <div class="kpi-value tabular-nums">{{ eventValue(data.events.delegated) }}</div>
          <div class="kpi-hint">{{ eventHint(data.events.delegated) }}</div>
        </article>

        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-icon"><Archive :size="14" /></span>
            <span class="kpi-label">已验收归档</span>
          </div>
          <div class="kpi-value tabular-nums">{{ eventValue(data.events.archived) }}</div>
          <div class="kpi-hint">{{ eventHint(data.events.archived) }}</div>
        </article>

        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-icon"><Undo2 :size="14" /></span>
            <span class="kpi-label">已收回（退回）</span>
          </div>
          <div class="kpi-value tabular-nums">{{ eventValue(data.events.returned) }}</div>
          <div class="kpi-hint">{{ eventHint(data.events.returned) }}</div>
        </article>

        <article class="kpi-card kpi-card--accent">
          <div class="kpi-head">
            <span class="kpi-icon"><Timer :size="14" /></span>
            <span class="kpi-label">交付周期中位数</span>
          </div>
          <div class="kpi-value tabular-nums">{{ cycleValue }}</div>
          <div class="kpi-hint">
            口径：派发 → 归档<template v-if="cycleHint"> · {{ cycleHint }}</template>
          </div>
        </article>
      </div>

      <div class="unavailable-row">
        <div
          v-for="entry in unavailableEvents"
          :key="entry.key"
          class="unavailable-item"
          :class="{ 'has-value': entry.bucket.count !== null }"
        >
          <div class="unavailable-head">
            <span class="unavailable-label">{{ entry.label }}</span>
            <span v-if="!entry.bucket.timestamp_available" class="unavailable-badge">无可靠时间戳</span>
          </div>
          <div class="unavailable-value tabular-nums">{{ eventValue(entry.bucket) }}</div>
          <div class="kpi-hint">
            {{ entry.bucket.count !== null ? eventHint(entry.bucket) : unavailableText(entry.bucket.unavailable_reason) }}
          </div>
        </div>
      </div>

      <section class="panel-block" aria-labelledby="ai-current-status-heading">
        <div class="block-head">
          <h3 id="ai-current-status-heading" class="block-title">
            <Bot :size="15" />
            <span>当前状态（查询时点快照）</span>
          </h3>
          <span class="block-meta">
            截至 {{ data.current_status.as_of }} · 可访问 {{ data.current_status.accessible_count }} 条
          </span>
        </div>
        <p class="block-hint">
          当前状态与窗口事件分离：待验收只作为当前状态出现；已收回可与失败/取消重叠；权限失效记录已过滤。
        </p>

        <div class="status-chips">
          <span
            v-for="status in STATUS_ORDER"
            :key="status"
            class="status-chip"
            :class="{ 'is-zero': data.current_status.by_status[status] === 0 }"
          >
            <i class="dot" :style="{ background: statusMeta(status).dotColor }" />
            <span>{{ statusMeta(status).label }}</span>
            <strong class="tabular-nums">{{ data.current_status.by_status[status] }}</strong>
          </span>
        </div>

        <div class="status-lists">
          <div
            v-for="group in statusGroups"
            :key="group.key"
            class="status-group"
            :class="{ 'is-empty': group.items.length === 0 }"
          >
            <div class="status-group__head">
              <span>{{ group.label }}</span>
              <strong class="tabular-nums">{{ group.items.length }}</strong>
            </div>
            <div v-if="group.items.length === 0" class="status-group__empty">{{ group.empty }}</div>
            <ul v-else class="status-group__list">
              <li v-for="item in group.items" :key="`${group.key}-${item.id}`">
                <span class="mono-id">{{ item.id }}</span>
                <span class="status-item-title">{{ item.title }}</span>
                <span class="status-chip status-chip--sm">
                  <i class="dot" :style="{ background: statusMeta(item.status).dotColor }" />
                  {{ statusMeta(item.status).label }}
                </span>
                <span v-if="item.returned" class="flag flag--returned">已收回</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section class="panel-block" aria-labelledby="ai-items-heading">
        <div class="block-head">
          <h3 id="ai-items-heading" class="block-title">
            <Clock3 :size="15" />
            <span>可访问委派明细</span>
          </h3>
          <span class="block-meta">窗口内 {{ data.items.length }} 条</span>
        </div>
        <p class="block-hint">
          事件日期按本地自然日归属窗口，跨周交付只计入归档日；首次交付与待验收无可靠时间戳，不展示估算日期。
        </p>

        <div v-if="data.items.length === 0" class="empty-table">窗口内没有可访问的委派事件。</div>
        <div v-else class="table-scroll">
          <table class="ai-table">
            <caption class="sr-only">
              窗口内可访问的 AI 委派事件、当前状态与交付周期
            </caption>
            <thead>
              <tr>
                <th scope="col">编号</th>
                <th scope="col">标题</th>
                <th scope="col">事件日期（窗口归属）</th>
                <th scope="col">当前状态</th>
                <th scope="col">交付周期</th>
                <th scope="col">备注</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in data.items" :key="item.id">
                <td>
                  <span class="mono-id">{{ item.id }}</span>
                  <div class="cell-sub">{{ item.request_id }}</div>
                </td>
                <td class="cell-title">{{ item.title }}</td>
                <td>
                  <div class="event-dates">
                    <span
                      class="date-chip"
                      :class="{ 'is-out': isOutOfWindow(item.event_dates.delegated) }"
                      :title="isOutOfWindow(item.event_dates.delegated) ? '窗口外，不计入本窗口' : undefined"
                    >
                      <em>委派</em>{{ item.event_dates.delegated ?? '—' }}
                    </span>
                    <span
                      class="date-chip"
                      :class="{ 'is-out': isOutOfWindow(item.event_dates.archived) }"
                      :title="isOutOfWindow(item.event_dates.archived) ? '窗口外，不计入本窗口' : undefined"
                    >
                      <em>归档</em>{{ item.event_dates.archived ?? '—' }}
                    </span>
                    <span
                      class="date-chip"
                      :class="{ 'is-out': isOutOfWindow(item.event_dates.returned) }"
                      :title="isOutOfWindow(item.event_dates.returned) ? '窗口外，不计入本窗口' : undefined"
                    >
                      <em>退回</em>{{ item.event_dates.returned ?? '—' }}
                    </span>
                  </div>
                  <div class="cell-sub">首次交付 / 待验收：{{ item.event_dates.first_delivered ?? '无可靠时间戳' }}</div>
                </td>
                <td>
                  <span class="status-chip status-chip--sm">
                    <i class="dot" :style="{ background: statusMeta(item.status).dotColor }" />
                    {{ statusMeta(item.status).label }}
                  </span>
                  <div v-if="item.retried" class="cell-sub">重试 ×{{ item.attempts }}（只计一次）</div>
                  <div v-if="item.returned" class="cell-sub cell-sub--success">已收回</div>
                  <div v-if="item.status === 'failed' && !item.returned" class="cell-sub cell-sub--danger">
                    失败未收回
                  </div>
                  <div v-if="item.status === 'cancelled' && !item.returned" class="cell-sub">
                    取消未收回
                  </div>
                </td>
                <td>
                  <template v-if="item.cycle_minutes !== null">
                    <strong class="tabular-nums">{{ item.cycle_minutes }}</strong> 分钟
                    <div class="cell-sub">派发 → 归档</div>
                  </template>
                  <template v-else>
                    <span class="muted">—</span>
                    <div class="cell-sub">{{ cycleReasonText(item.cycle_unavailable_reason) }}</div>
                  </template>
                </td>
                <td class="cell-note">{{ itemNote(item) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.ai-insight {
  display: flex;
  flex-direction: column;
  gap: var(--section-gap);
  padding: var(--card-pad-y) var(--card-pad-x);
  min-width: 0;
  max-width: 100%;
}

.ai-insight.is-embedded {
  padding: 0;
}

.ai-insight.is-loading {
  opacity: 0.86;
}

.ai-insight__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ai-insight__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--accent);
}

.ai-insight__title {
  margin: 2px 0 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.ai-insight__subtitle {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.ai-insight__refresh,
.ai-insight__retry {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 10px;
  min-height: 28px;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.ai-insight__refresh:hover:not(:disabled),
.ai-insight__retry:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.ai-insight__refresh:disabled {
  cursor: default;
  opacity: 0.7;
}

.spin {
  animation: ai-spin 0.9s linear infinite;
}

@keyframes ai-spin {
  to {
    transform: rotate(360deg);
  }
}

.ai-insight__state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-md);
  color: var(--text-secondary);
  font-size: 13px;
}

.ai-insight__state--error {
  border-style: solid;
  border-color: var(--danger);
  background: var(--danger-soft);
  color: var(--danger);
}

.ai-insight__state .state-title {
  font-weight: 600;
  color: inherit;
}

.ai-insight__state .state-desc {
  font-size: 12px;
  margin-top: 2px;
  color: var(--text-secondary);
}

.ai-insight__state .ai-insight__retry {
  margin-left: auto;
}

.ai-insight__inline-error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12.5px;
}

.ai-insight__policy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding: 10px 12px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.policy-primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-primary);
}

.policy-primary svg {
  color: var(--accent);
  flex-shrink: 0;
}

.policy-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12px;
  color: var(--text-secondary);
}

.policy-list li {
  position: relative;
  padding-left: 10px;
}

.policy-list li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0.55em;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--accent);
  opacity: 0.7;
}

.ai-insight__unknown {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-md);
  background: var(--warning-soft);
  color: var(--text-primary);
  font-size: 12.5px;
}

.ai-insight__unknown svg {
  color: var(--warning);
  flex-shrink: 0;
  margin-top: 2px;
}

.ai-insight__unknown span {
  margin-left: 6px;
  color: var(--text-secondary);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--list-gap-lg);
}

.kpi-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.kpi-card--accent {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.kpi-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.kpi-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
}

.kpi-label {
  font-weight: 500;
}

.kpi-value {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.kpi-hint {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-muted);
  word-break: break-word;
}

.unavailable-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--list-gap-lg);
}

.unavailable-item {
  padding: 10px 14px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}

.unavailable-item.has-value {
  border-style: solid;
  border-color: var(--border-subtle);
}

.unavailable-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.unavailable-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.unavailable-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--warning-soft);
  color: var(--warning);
  white-space: nowrap;
}

.unavailable-value {
  margin-top: 2px;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-muted);
}

.unavailable-item.has-value .unavailable-value {
  color: var(--text-primary);
}

.panel-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: var(--section-gap);
  border-top: 1px solid var(--border-subtle);
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.block-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.block-title svg {
  color: var(--accent);
}

.block-meta {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.block-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.status-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}

.status-chip.is-zero {
  color: var(--text-muted);
  background: transparent;
}

.status-chip strong {
  font-weight: 700;
}

.status-chip--sm {
  padding: 1px 7px;
  font-size: 11.5px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-lists {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--list-gap-lg);
  margin-top: 4px;
}

.status-group {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  padding: 9px 11px;
  min-width: 0;
}

.status-group.is-empty {
  background: var(--bg-subtle);
}

.status-group__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.status-group__head strong {
  color: var(--text-primary);
}

.status-group__empty {
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-muted);
}

.status-group__list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 7px 0 0;
  padding: 0;
  list-style: none;
}

.status-group__list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 7px;
  font-size: 12px;
}

.status-item-title {
  color: var(--text-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}

.mono-id {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.flag {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.flag--returned {
  background: var(--success-soft);
  color: var(--success);
  border-color: transparent;
}

.flag--warn {
  background: var(--warning-soft);
  color: var(--warning);
  border-color: transparent;
}

.empty-table {
  padding: 18px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-md);
}

.table-scroll {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}

.ai-table {
  width: 100%;
  min-width: 940px;
  border-collapse: collapse;
  font-size: 12.5px;
}

.ai-table th {
  text-align: left;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.ai-table td {
  vertical-align: top;
  padding: 9px 10px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-primary);
}

.ai-table tbody tr:last-child td {
  border-bottom: none;
}

.ai-table tbody tr:hover td {
  background: var(--bg-subtle);
}

.cell-title {
  font-weight: 500;
  min-width: 120px;
  overflow-wrap: anywhere;
}

.cell-sub {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.cell-sub--danger {
  color: var(--danger);
}

.cell-sub--success {
  color: var(--success);
}

.cell-note {
  font-size: 11.5px;
  color: var(--text-secondary);
  min-width: 150px;
  line-height: 1.45;
}

.event-dates {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.date-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  white-space: nowrap;
}

.date-chip em {
  font-style: normal;
  color: var(--text-muted);
}

.date-chip.is-out {
  opacity: 0.55;
  text-decoration: line-through;
  text-decoration-color: var(--text-muted);
}

.muted {
  color: var(--text-muted);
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

@media (max-width: 1100px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .ai-insight {
    padding: 12px;
  }

  .kpi-grid,
  .unavailable-row,
  .status-lists {
    grid-template-columns: minmax(0, 1fr);
  }

  .kpi-value {
    font-size: 20px;
  }

  .ai-table {
    min-width: 780px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }

  .ai-insight__refresh,
  .ai-insight__retry {
    transition: none;
  }
}
</style>
