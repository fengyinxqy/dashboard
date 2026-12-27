<script setup lang="ts">
import type { AiDelegation } from '@dashboard/shared';
import {
  AlertCircle,
  Archive,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  Undo2,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NCheckbox,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NInput,
  NPopconfirm,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import AiDelegationAttachmentGrid from '@/components/AiDelegationAttachmentGrid.vue';
import { getAiStatusMeta, useAiDelegationsStore } from '@/stores/aiDelegations';
import { formatRelativeTime } from '@/utils/date';
import { renderMarkdownSafe } from '@/utils/markdown';

const props = defineProps<{
  show: boolean;
  delegationId: string | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  updated: [delegation?: AiDelegation];
}>();

const message = useMessage();
const aiStore = useAiDelegationsStore();

const loading = ref(false);
const errorText = ref<string | null>(null);
const detail = ref<AiDelegation | null>(null);

const completeSourceTask = ref(false);
const archiving = ref(false);
const retrying = ref(false);
const returning = ref(false);
const syncingOne = ref(false);

const feedbackText = ref('');
const feedbackRequestId = ref<string>('');
const sendingFeedback = ref(false);

function makeFeedbackRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `fb-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const statusMeta = computed(() =>
  detail.value ? getAiStatusMeta(detail.value.status) : null,
);

const renderedResultSummary = computed(() =>
  detail.value?.result_summary ? renderMarkdownSafe(detail.value.result_summary) : '',
);

const canArchive = computed(
  () => Boolean(detail.value && detail.value.status !== 'archived' && !detail.value.returned_to_self_at),
);

const canReturn = computed(
  () =>
    Boolean(
      detail.value &&
        (detail.value.status === 'failed' || detail.value.status === 'cancelled') &&
        !detail.value.returned_to_self_at,
    ),
);

const canRetry = computed(
  () => Boolean(detail.value && detail.value.status === 'failed' && !detail.value.returned_to_self_at),
);

const canSendFeedback = computed(
  () =>
    Boolean(
      detail.value &&
        detail.value.remote_issue_id &&
        detail.value.status !== 'archived' &&
        !detail.value.returned_to_self_at,
    ),
);

async function loadDetail(): Promise<void> {
  if (!props.delegationId) return;
  loading.value = true;
  errorText.value = null;
  try {
    detail.value = await api.getAiDelegation(props.delegationId);
  } catch (err) {
    detail.value = null;
    errorText.value = err instanceof Error ? err.message : '加载委派详情失败或无权访问';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.show, props.delegationId] as const,
  ([visible, id]) => {
    if (!visible) return;
    completeSourceTask.value = false;
    feedbackText.value = '';
    feedbackRequestId.value = makeFeedbackRequestId();
    if (id) {
      void loadDetail();
    }
  },
  { immediate: true },
);

watch(feedbackText, () => {
  feedbackRequestId.value = makeFeedbackRequestId();
});

async function handleSyncOne(): Promise<void> {
  if (!detail.value || syncingOne.value) return;
  syncingOne.value = true;
  try {
    const res = await aiStore.syncNow({
      ids: [detail.value.id],
      refreshDashboard: true,
    });
    await loadDetail();
    if (res?.offline) {
      message.warning('当前处于离线状态，已保留上次可信快照');
    } else {
      message.success(res?.changed ? '已同步最新远端状态' : '当前已是最新状态');
    }
    emit('updated', detail.value ?? undefined);
  } finally {
    syncingOne.value = false;
  }
}

async function handleArchive(): Promise<void> {
  if (!detail.value || archiving.value) return;
  archiving.value = true;
  try {
    const updated = await api.archiveAiDelegation(detail.value.id, {
      complete_source_task: detail.value.source_task_id ? completeSourceTask.value : false,
    });
    detail.value = updated;
    message.success(
      detail.value.source_task_id && completeSourceTask.value
        ? '已本地归档，并同步完成来源任务'
        : '已本地归档（远端工单保持原样）',
    );
    emit('updated', updated);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '归档失败');
  } finally {
    archiving.value = false;
  }
}

async function handleReturnToSelf(): Promise<void> {
  if (!detail.value || returning.value) return;
  returning.value = true;
  try {
    const updated = await api.returnAiDelegation(detail.value.id);
    detail.value = updated;
    message.success('已收回任务，可自行安排或重新委派');
    emit('updated', updated);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '收回任务失败');
  } finally {
    returning.value = false;
  }
}

async function handleRetry(): Promise<void> {
  if (!detail.value || retrying.value) return;
  retrying.value = true;
  try {
    const updated = await api.retryAiDelegation(detail.value.id);
    detail.value = updated;
    if (updated.status === 'failed') {
      message.warning(`重试后仍未成功：${updated.error || '桥接暂不可用'}`);
    } else {
      message.success('安全重试成功，已关联远端工单');
    }
    emit('updated', updated);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '重试失败');
  } finally {
    retrying.value = false;
  }
}

async function handleSendFeedback(): Promise<void> {
  if (!detail.value || sendingFeedback.value) return;
  const content = feedbackText.value.trim();
  if (!content) {
    message.warning('请输入补充意见');
    return;
  }
  sendingFeedback.value = true;
  try {
    if (!feedbackRequestId.value) {
      feedbackRequestId.value = makeFeedbackRequestId();
    }
    const res = await api.addAiDelegationFeedback(detail.value.id, {
      content,
      request_id: feedbackRequestId.value,
    });
    feedbackText.value = '';
    feedbackRequestId.value = makeFeedbackRequestId();
    await loadDetail();
    message.success(res.created ? '已发回原单继续处理' : '相同补充意见已发送过，未重复提交');
    emit('updated', detail.value ?? undefined);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '发送补充意见失败');
  } finally {
    sendingFeedback.value = false;
  }
}

const refTypeLabel: Record<string, string> = {
  issue: '原单',
  link: '链接',
  attachment: '附件',
  comment: '评论',
};
</script>

<template>
  <NDrawer
    :show="show"
    placement="right"
    :width="520"
    style="max-width: 100vw"
    @update:show="emit('update:show', $event)"
  >
    <NDrawerContent title="AI 委派详情" closable>
      <NSkeleton v-if="loading && !detail" text :repeat="8" />

      <NAlert v-else-if="errorText" type="error" :bordered="false">
        {{ errorText }}
      </NAlert>

      <div v-else-if="detail" class="detail-stack">
        <!-- Title & Status Header -->
        <div class="detail-header">
          <div class="detail-title-row">
            <h3 class="detail-title">{{ detail.title }}</h3>
            <NTag
              v-if="statusMeta"
              size="small"
              :type="statusMeta.tagType"
              :bordered="false"
            >
              {{ statusMeta.label }}
            </NTag>
          </div>

          <div class="detail-meta-row tabular-nums">
            <span v-if="detail.remote_issue_identifier" class="remote-id">
              {{ detail.remote_issue_identifier }}
            </span>
            <span v-if="detail.last_synced_at">
              最近同步：{{ formatRelativeTime(detail.last_synced_at) }}
            </span>
            <span v-else>尚未同步远端</span>
            <span v-if="detail.remote_status">远端状态：{{ detail.remote_status }}</span>
          </div>

          <div class="detail-top-actions">
            <NButton size="tiny" secondary :loading="syncingOne" @click="handleSyncOne">
              <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
              刷新同步
            </NButton>
            <a
              v-if="detail.remote_issue_url"
              :href="detail.remote_issue_url"
              target="_blank"
              rel="noopener noreferrer"
              class="remote-link-btn"
            >
              <ExternalLink :size="12" aria-hidden="true" />
              查看远端原单
            </a>
          </div>
        </div>

        <!-- Sync Delay / Error Alert -->
        <NAlert
          v-if="detail.last_sync_error"
          type="warning"
          :bordered="false"
          title="同步延迟提示（当前展示上次可信状态）"
        >
          {{ detail.last_sync_error }}
        </NAlert>

        <NAlert
          v-if="detail.status === 'failed'"
          type="error"
          :bordered="false"
          title="提交失败原因"
        >
          <div class="failed-alert-body">
            <div class="plain-multiline">
              {{ detail.error || '远端派发失败，请点击重试重新提交' }}
            </div>
            <div v-if="detail.attempts > 1" class="failed-attempts tabular-nums">
              已尝试 {{ detail.attempts }} 次
            </div>
            <div v-if="canRetry" class="failed-alert-actions">
              <NButton
                type="error"
                secondary
                size="tiny"
                :loading="retrying"
                @click="handleRetry"
              >
                <template #icon><RotateCcw :size="12" aria-hidden="true" /></template>
                安全重试提交
              </NButton>
            </div>
          </div>
        </NAlert>

        <!-- Blocking Reason (needs_user) -->
        <NAlert
          v-if="detail.blocking_reason"
          type="error"
          :bordered="false"
          title="需要您处理 / 阻塞原因"
        >
          <template #icon><AlertCircle :size="15" aria-hidden="true" /></template>
          <div class="plain-multiline">{{ detail.blocking_reason }}</div>
        </NAlert>

        <!-- Latest Progress -->
        <section v-if="detail.latest_progress" class="info-block">
          <div class="block-label">最新进展</div>
          <div class="plain-multiline">{{ detail.latest_progress }}</div>
        </section>

        <!-- Submitted Image Attachments -->
        <section
          v-if="detail.attachments && detail.attachments.length > 0"
          class="info-block"
        >
          <div class="block-label">
            <ImageIcon :size="13" aria-hidden="true" />
            附带图片（{{ detail.attachments.length }}）
          </div>
          <AiDelegationAttachmentGrid :attachments="detail.attachments" size="md" />
        </section>

        <!-- Result & Deliverables -->
        <section class="info-block result-block">
          <div class="block-label">验收成果与附件</div>
          <template v-if="detail.has_result || detail.result_summary || detail.result_refs.length > 0">
            <div
              v-if="renderedResultSummary"
              class="md-prose result-prose"
              v-html="renderedResultSummary"
            />
            <div v-if="detail.result_refs.length > 0" class="result-refs">
              <a
                v-for="(refItem, idx) in detail.result_refs"
                :key="`${refItem.url}-${idx}`"
                :href="refItem.url"
                target="_blank"
                rel="noopener noreferrer"
                class="ref-chip"
              >
                <Link2 :size="12" aria-hidden="true" />
                <span class="ref-type">{{ refTypeLabel[refItem.type] ?? refItem.type }}</span>
                <span class="ref-title">{{ refItem.title || refItem.url }}</span>
                <ExternalLink :size="11" aria-hidden="true" />
              </a>
            </div>
          </template>
          <div v-else class="no-result-box">
            <NEmpty size="small" description="暂无回传成果或附件">
              <template v-if="detail.remote_issue_url" #extra>
                <a
                  :href="detail.remote_issue_url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="remote-link-btn"
                >
                  <ExternalLink :size="12" aria-hidden="true" />
                  前往原单查看
                </a>
              </template>
            </NEmpty>
          </div>
        </section>

        <!-- Expected Deliverable & Description -->
        <section class="info-block">
          <div class="block-label">期望交付物</div>
          <div class="plain-multiline">{{ detail.expected_deliverable || '未填写' }}</div>
          <template v-if="detail.description">
            <div class="block-label" style="margin-top: 10px">委派说明</div>
            <div class="plain-multiline muted-text">{{ detail.description }}</div>
          </template>
        </section>

        <!-- Acceptance / Archive / Retry / Return Actions -->
        <section v-if="canArchive || canRetry || canReturn" class="action-card">
          <div class="block-label">验收与本地处置</div>

          <div v-if="canArchive" class="archive-box">
            <div v-if="detail.source_task_id" class="source-task-opt">
              <NCheckbox v-model:checked="completeSourceTask">
                同时将工作台中的来源任务标记为已完成（默认不勾选）
              </NCheckbox>
            </div>
            <div class="action-hint">
              确认归档仅影响本地工作台展示，不会自动修改远端工单状态。
            </div>
            <NButton
              type="primary"
              size="small"
              :loading="archiving"
              @click="handleArchive"
            >
              <template #icon><Archive :size="14" aria-hidden="true" /></template>
              {{ detail.status === 'pending_acceptance' ? '确认验收并归档' : '本地归档' }}
            </NButton>
          </div>

          <div v-if="canRetry || canReturn" class="recovery-row">
            <NButton
              v-if="canRetry"
              type="primary"
              secondary
              size="small"
              :loading="retrying"
              @click="handleRetry"
            >
              <template #icon><RotateCcw :size="13" aria-hidden="true" /></template>
              安全重试提交
            </NButton>

            <NPopconfirm v-if="canReturn" @positive-click="handleReturnToSelf">
              <template #trigger>
                <NButton size="small" secondary :loading="returning">
                  <template #icon><Undo2 :size="13" aria-hidden="true" /></template>
                  转回自己处理
                </NButton>
              </template>
              收回后该委派将从 AI 列表移出，您可以亲自处理或重新委派。确认收回吗？
            </NPopconfirm>
          </div>
        </section>

        <!-- Feedback Comment Box -->
        <section v-if="canSendFeedback" class="info-block">
          <div class="block-label">
            <MessageSquare :size="13" aria-hidden="true" />
            补充意见并继续处理
          </div>
          <NInput
            v-model:value="feedbackText"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 5 }"
            placeholder="补充修改要求、验收反馈或额外上下文，确认后将作为评论发回远端原单…"
          />
          <div class="feedback-footer">
            <span class="action-hint">发回评论后不会直接改本地状态，下次同步自动纳入远端回复</span>
            <NButton
              size="small"
              type="primary"
              secondary
              :loading="sendingFeedback"
              :disabled="!feedbackText.trim()"
              @click="handleSendFeedback"
            >
              <template #icon><Send :size="13" aria-hidden="true" /></template>
              发送补充意见
            </NButton>
          </div>

          <div v-if="detail.feedbacks && detail.feedbacks.length > 0" class="feedback-history">
            <div class="history-title">已发送记录（{{ detail.feedbacks.length }}）</div>
            <div v-for="fb in detail.feedbacks" :key="fb.id" class="feedback-item">
              <div class="feedback-content">{{ fb.content }}</div>
              <div class="feedback-time tabular-nums">{{ formatRelativeTime(fb.created_at) }}</div>
            </div>
          </div>
        </section>
      </div>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.detail-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.detail-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.detail-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--text-primary);
}

.detail-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-muted);
}

.remote-id {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--accent);
}

.detail-top-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.failed-alert-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.failed-attempts {
  font-size: 11.5px;
  color: var(--text-muted);
}

.failed-alert-actions {
  margin-top: 2px;
}

.remote-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--accent);
}

.remote-link-btn:hover {
  text-decoration: underline;
}

.info-block,
.action-card {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.result-block {
  background: var(--bg-surface);
}

.block-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.plain-multiline {
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.muted-text {
  color: var(--text-secondary);
}

.result-prose {
  font-size: 13.5px;
}

.result-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.ref-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-primary);
  max-width: 100%;
}

.ref-chip:hover {
  border-color: var(--accent-border);
  color: var(--accent);
}

.ref-type {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.ref-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.no-result-box {
  padding: 10px 0;
}

.archive-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.source-task-opt {
  font-size: 13px;
}

.action-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.recovery-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
}

.feedback-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.feedback-history {
  margin-top: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.history-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.feedback-item {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.feedback-content {
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: pre-wrap;
}

.feedback-time {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
}
</style>
