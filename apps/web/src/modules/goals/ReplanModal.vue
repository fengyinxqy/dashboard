<script setup lang="ts">
import type {
  ReplanApplyResult,
  ReplanChange,
  ReplanPreviewResponse,
  ReplanTrigger,
} from './types';
import {
  buildReplanApplyInput,
  describeReplanAfter,
  describeReplanBefore,
  formatDuration,
  formatReplanAction,
  REPLAN_TRIGGER_HINTS,
  REPLAN_TRIGGER_LABELS,
  summarizeReplanChanges,
} from './engine';
import { describeV14Error, isConflictError, isEndpointUnavailableError, v14Api } from './api';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw, ShieldCheck, WifiOff, X } from 'lucide-vue-next';
import { NAlert, NButton, NModal, NSkeleton, NTag, useMessage } from 'naive-ui';
import { computed, onUnmounted, ref, watch } from 'vue';

const props = defineProps<{
  show: boolean;
  trigger: ReplanTrigger;
  taskId?: string | null;
  weekStart?: string | null;
  taskTitle?: string | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  applied: [result: ReplanApplyResult];
}>();

const message = useMessage();
const loading = ref(false);
const applying = ref(false);
const preview = ref<ReplanPreviewResponse | null>(null);
const error = ref<string | null>(null);
const unavailable = ref(false);
const conflictError = ref<string | null>(null);
const appliedResult = ref<ReplanApplyResult | null>(null);

const triggerLabel = computed(() => REPLAN_TRIGGER_LABELS[props.trigger]);
const summary = computed(() => summarizeReplanChanges(preview.value?.changes ?? []));

const actionTagType: Record<ReplanChange['action'], 'default' | 'info' | 'success' | 'warning' | 'error'> = {
  schedule: 'info',
  move: 'warning',
  release: 'default',
  defer: 'error',
  keep: 'default',
};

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

onUnmounted(invalidatePreviewRequest);

async function loadPreview(): Promise<void> {
  if (!props.show || applying.value) return;
  invalidatePreviewRequest();
  const seq = previewRequestSeq;
  const controller = new AbortController();
  previewAbort = controller;
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  conflictError.value = null;
  preview.value = null;
  try {
    const res = await v14Api.previewReplan(
      {
        ...(props.weekStart ? { week_start: props.weekStart } : {}),
        trigger: props.trigger,
        ...(props.taskId ? { task_id: props.taskId } : {}),
      },
      controller.signal,
    );
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    preview.value = res;
  } catch (err) {
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '生成调整预览失败');
    }
  } finally {
    if (seq === previewRequestSeq) {
      loading.value = false;
      if (previewAbort === controller) previewAbort = null;
    }
  }
}

watch(
  () => [props.show, props.trigger, props.taskId, props.weekStart] as const,
  ([visible]) => {
    applying.value = false;
    appliedResult.value = null;
    if (!visible) {
      invalidatePreviewRequest();
      preview.value = null;
      return;
    }
    void loadPreview();
  },
  { immediate: true },
);

async function confirmApply(): Promise<void> {
  if (!props.show || !preview.value || applying.value || appliedResult.value || conflictError.value) return;
  const seq = previewRequestSeq;
  if (preview.value.changes.length === 0) {
    message.info('当前没有需要调整的排程');
    return;
  }
  applying.value = true;
  error.value = null;
  try {
    const result = await v14Api.applyReplan(buildReplanApplyInput(preview.value));
    if (seq !== previewRequestSeq || !props.show) return;
    appliedResult.value = result;
    if (result.deduplicated) {
      message.info('该调整已应用过（幂等去重），未重复写入');
    } else {
      message.success('调整已确认应用');
    }
    emit('applied', result);
  } catch (err) {
    if (seq !== previewRequestSeq || !props.show) return;
    if (isConflictError(err)) {
      conflictError.value = describeV14Error(err, '方案已过期，请重新预览后再确认');
    } else if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '应用调整失败');
    }
  } finally {
    if (seq === previewRequestSeq) applying.value = false;
  }
}

function close(): void {
  if (!applying.value) emit('update:show', false);
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="`动态调整预览 · ${triggerLabel}`"
    style="width: 760px; max-width: calc(100dvw - 16px)"
    :bordered="true"
    :content-style="{ maxHeight: '74dvh', overflowY: 'auto' }"
    :closable="!applying"
    :mask-closable="!applying"
    :close-on-esc="!applying"
    @update:show="!$event && close()"
  >
    <div class="replan-body">
      <p class="replan-hint">
        {{ REPLAN_TRIGGER_HINTS[trigger] }}
        <template v-if="taskTitle">当前任务：<strong>{{ taskTitle }}</strong>。</template>
        预览不会写入任何数据，只有点击「确认应用」才会调整排程；固定日程与已过去日期保持不变。
      </p>

      <div v-if="loading" class="replan-skeleton">
        <NSkeleton text :repeat="6" />
      </div>

      <section v-else-if="unavailable" class="state-box" role="status">
        <WifiOff :size="22" class="state-icon warn" aria-hidden="true" />
        <h3>服务端重排接口尚未就绪</h3>
        <p>当前无法生成调整预览，未改动任何数据。既有日程与每日排程不受影响。</p>
        <NButton size="small" type="primary" @click="loadPreview">
          <template #icon><RefreshCw :size="13" /></template>
          重新检测
        </NButton>
      </section>

      <section v-else-if="appliedResult" class="applied-box">
        <CheckCircle2 :size="22" class="state-icon ok" aria-hidden="true" />
        <h3>{{ appliedResult.deduplicated ? '该调整此前已应用' : '调整已应用' }}</h3>
        <p class="tabular-nums">
          新建日程 {{ appliedResult.applied.created_events.length }} 项 · 改期
          {{ appliedResult.applied.moved_events.length }} 项 · 释放
          {{ appliedResult.applied.released_event_ids.length }} 项 · 延期任务
          {{ appliedResult.applied.deferred_tasks.length }} 项
        </p>
        <p v-if="appliedResult.applied.deduplicated_items.length > 0" class="dedupe-note">
          已自动跳过 {{ appliedResult.applied.deduplicated_items.length }} 项重复/已存在排程。
        </p>
        <NButton size="small" type="primary" @click="close">完成</NButton>
      </section>

      <template v-else-if="preview">
        <NAlert v-if="conflictError" type="warning" :bordered="false" title="方案基线已过期">
          <div class="alert-row">
            <span>{{ conflictError }}</span>
            <NButton size="tiny" @click="loadPreview">重新预览</NButton>
          </div>
        </NAlert>
        <NAlert v-if="error" type="error" :bordered="false" :title="error">
          <NButton size="tiny" @click="loadPreview">重试</NButton>
        </NAlert>

        <div class="replan-metrics tabular-nums">
          <div class="metric-cell">
            <span>本周可用</span>
            <strong>{{ formatDuration(preview.summary.available_minutes) }}</strong>
          </div>
          <div class="metric-cell">
            <span>调整后已排</span>
            <strong>{{ formatDuration(preview.summary.allocated_minutes) }}</strong>
          </div>
          <div class="metric-cell">
            <span>可释放</span>
            <strong>{{ formatDuration(preview.summary.reclaimed_minutes) }}</strong>
          </div>
          <div class="metric-cell">
            <span>延期时长</span>
            <strong>{{ formatDuration(preview.summary.deferred_minutes) }}</strong>
          </div>
          <div v-if="preview.summary.overload" class="metric-cell warn">
            <span>负载</span>
            <strong>仍超载</strong>
          </div>
        </div>

        <div class="change-summary">
          <NTag size="small" :bordered="false">变更 {{ summary.total }} 项</NTag>
          <span v-if="summary.scheduleCount > 0">新排入 {{ summary.scheduleCount }}</span>
          <span v-if="summary.moveCount > 0">改期/改时 {{ summary.moveCount }}</span>
          <span v-if="summary.releaseCount > 0">释放 {{ summary.releaseCount }}</span>
          <span v-if="summary.deferCount > 0">延期 {{ summary.deferCount }}</span>
          <span v-if="summary.keepCount > 0">保持 {{ summary.keepCount }}</span>
        </div>

        <section class="replan-section">
          <h3 class="replan-subtitle">调整前后差异（{{ preview.changes.length }} 项）</h3>
          <div v-if="preview.changes.length === 0" class="empty-inline">当前无需调整，排程保持不变。</div>
          <ul v-else class="change-list">
            <li v-for="change in preview.changes" :key="change.change_id" class="change-card">
              <div class="change-head">
                <NTag size="tiny" :type="actionTagType[change.action]" :bordered="false">
                  {{ formatReplanAction(change.action) }}
                </NTag>
                <span class="change-title">{{ change.title }}</span>
                <span v-if="change.minutes_delta !== null" class="change-delta tabular-nums">
                  {{ change.minutes_delta > 0 ? '+' : '' }}{{ change.minutes_delta }}m
                </span>
              </div>
              <div class="change-diff tabular-nums">
                <span class="diff-before">{{ describeReplanBefore(change) }}</span>
                <ArrowRight :size="13" aria-hidden="true" />
                <span class="diff-after">{{ describeReplanAfter(change) }}</span>
              </div>
              <p class="change-reason"><strong>原因：</strong>{{ change.reason }}</p>
              <p class="change-impact"><strong>影响：</strong>{{ change.impact }}</p>
            </li>
          </ul>
        </section>

        <section v-if="preview.next_actions.length > 0" class="replan-section">
          <h3 class="replan-subtitle">建议的下一行动</h3>
          <ul class="next-action-list">
            <li v-for="action in preview.next_actions" :key="action.id">
              <strong>{{ action.title }}</strong>
              <span>{{ action.text }}</span>
            </li>
          </ul>
        </section>

        <section class="replan-section preserved-box">
          <h3 class="replan-subtitle">
            <ShieldCheck :size="13" aria-hidden="true" />
            保护范围
          </h3>
          <p class="preserved-note">{{ preview.preserved.note }}</p>
          <div class="preserved-tags tabular-nums">
            <NTag size="tiny" :bordered="false">
              固定日程 {{ preview.preserved.fixed_events.length }} 项保持不变
            </NTag>
            <NTag v-if="preview.preserved.past_dates.length > 0" size="tiny" :bordered="false">
              已过去日期 {{ preview.preserved.past_dates.join('、') }} 不改动
            </NTag>
          </div>
        </section>

        <div v-if="error" class="inline-error" role="alert">
          <AlertTriangle :size="13" aria-hidden="true" />
          <span>{{ error }}</span>
        </div>
      </template>

      <section v-else-if="error" class="state-box" role="alert">
        <AlertTriangle :size="22" class="state-icon danger" aria-hidden="true" />
        <h3>生成调整预览失败</h3>
        <p>{{ error }}</p>
        <NButton size="small" type="primary" @click="loadPreview">重试</NButton>
      </section>
    </div>

    <template #footer>
      <div class="replan-footer">
        <span v-if="applying" role="status">正在保存调整，完成后可关闭。</span>
        <NButton :disabled="applying" @click="close">
          <template #icon><X :size="13" /></template>
          {{ appliedResult ? '关闭' : loading ? '取消预览' : '拒绝，不调整' }}
        </NButton>
        <NButton
          v-if="!appliedResult && preview"
          type="primary"
          :loading="applying"
          :disabled="applying || loading || preview.changes.length === 0 || Boolean(conflictError)"
          @click="confirmApply"
        >
          {{ applying ? '正在应用…' : `确认应用（${preview.changes.length} 项变更）` }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.replan-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.replan-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.replan-skeleton {
  padding: 6px 0;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 12px;
  text-align: center;
}

.state-box h3 {
  margin: 0;
  font-size: 14px;
  color: var(--text-primary);
}

.state-box p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  max-width: 460px;
}

.state-icon.warn {
  color: var(--warning);
}

.state-icon.ok {
  color: var(--success);
}

.state-icon.danger {
  color: var(--danger);
}

.applied-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 20px 12px;
  text-align: center;
}

.applied-box h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.applied-box p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.dedupe-note {
  color: var(--text-muted);
}

.replan-metrics {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.metric-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}

.metric-cell strong {
  font-size: 14px;
  color: var(--text-primary);
}

.metric-cell.warn strong {
  color: var(--warning);
}

.change-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary);
}

.replan-section {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.replan-subtitle {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.change-list,
.next-action-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.change-card {
  padding: 9px 11px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.change-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.change-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  flex: 1;
  min-width: 0;
}

.change-delta {
  font-size: 11.5px;
  color: var(--text-muted);
}

.change-diff {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}

.diff-before {
  color: var(--text-muted);
  text-decoration: line-through;
}

.diff-after {
  color: var(--accent);
  font-weight: 600;
}

.change-reason,
.change-impact {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.next-action-list li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.next-action-list strong {
  color: var(--text-primary);
  font-size: 12.5px;
}

.preserved-box {
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-md);
  padding: 10px 12px;
}

.preserved-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.preserved-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.empty-inline {
  font-size: 12px;
  color: var(--text-muted);
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-subtle);
}

.inline-error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

.replan-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 640px) {
  .replan-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
