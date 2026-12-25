<script setup lang="ts">
import type { AiDelegation, AiDelegationPreview, AssigneeType, Task } from '@dashboard/shared';
import { AlertTriangle, Bot, RefreshCw, ShieldCheck, Sparkles } from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSelect,
  NSpace,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';

const props = defineProps<{
  show: boolean;
  sourceTask?: Task | null;
  initialText?: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  created: [delegation: AiDelegation];
}>();

const message = useMessage();

const draftText = ref('');
const loadingPreview = ref(false);
const previewError = ref<string | null>(null);
const preview = ref<AiDelegationPreview | null>(null);
const submitting = ref(false);
const requestId = ref<string>('');

const form = reactive<{
  title: string;
  description: string;
  expected_deliverable: string;
  project_id: string | null;
  assignee_key: string | null;
}>({
  title: '',
  description: '',
  expected_deliverable: '',
  project_id: null,
  assignee_key: null,
});

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function encodeAssigneeKey(type: AssigneeType | null, id: string | null): string | null {
  if (!type || !id) return null;
  return `${type}:${id}`;
}

function decodeAssigneeKey(key: string | null): {
  assignee_type: AssigneeType | null;
  assignee_id: string | null;
} {
  if (!key) return { assignee_type: null, assignee_id: null };
  const idx = key.indexOf(':');
  if (idx === -1) return { assignee_type: null, assignee_id: null };
  const type = key.slice(0, idx) as AssigneeType;
  const id = key.slice(idx + 1);
  if (!id || (type !== 'member' && type !== 'agent' && type !== 'squad')) {
    return { assignee_type: null, assignee_id: null };
  }
  return { assignee_type: type, assignee_id: id };
}

const assigneeTypeLabel: Record<AssigneeType, string> = {
  agent: 'Agent',
  squad: '小队',
  member: '成员',
};

const projectSelectOptions = computed(() =>
  (preview.value?.project_options ?? []).map((p) => ({
    label: p.name,
    value: p.id,
  })),
);

const assigneeSelectOptions = computed(() =>
  (preview.value?.assignee_options ?? []).map((a) => ({
    label: `${a.name}（${assigneeTypeLabel[a.type]}${a.capability ? ` · ${a.capability}` : ''}）`,
    value: `${a.type}:${a.id}`,
  })),
);

const isFreeform = computed(() => !props.sourceTask);

function applyPreview(data: AiDelegationPreview): void {
  preview.value = data;
  form.title = data.title;
  form.description = data.description;
  form.expected_deliverable = data.expected_deliverable;
  form.project_id = data.suggested_project_id;
  form.assignee_key = encodeAssigneeKey(data.suggested_assignee_type, data.suggested_assignee_id);
  requestId.value = newRequestId();
}

async function generatePreview(): Promise<void> {
  if (loadingPreview.value) return;
  previewError.value = null;

  if (!props.sourceTask && !draftText.value.trim()) {
    message.warning('请先输入想交给 AI 处理的任务内容');
    return;
  }

  loadingPreview.value = true;
  try {
    const data = await api.previewAiDelegation(
      props.sourceTask
        ? { source_task_id: props.sourceTask.id }
        : { text: draftText.value.trim() },
    );
    applyPreview(data);
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : '生成委派预览失败';
  } finally {
    loadingPreview.value = false;
  }
}

watch(
  () => [props.show, props.sourceTask?.id, props.initialText] as const,
  ([visible]) => {
    if (!visible) return;
    preview.value = null;
    previewError.value = null;
    requestId.value = newRequestId();
    form.title = '';
    form.description = '';
    form.expected_deliverable = '';
    form.project_id = null;
    form.assignee_key = null;

    if (props.sourceTask) {
      draftText.value = props.sourceTask.title;
      void generatePreview();
    } else {
      draftText.value = (props.initialText ?? '').trim();
      if (draftText.value) {
        void generatePreview();
      }
    }
  },
  { immediate: true },
);

async function handleConfirmSubmit(): Promise<void> {
  if (submitting.value) return;
  const title = form.title.trim();
  if (!title) {
    message.warning('请填写委派标题');
    return;
  }
  const { assignee_id, assignee_type } = decodeAssigneeKey(form.assignee_key);

  if (preview.value?.bridge.available && preview.value.requires_choice) {
    if (!form.project_id && preview.value.project_options.length > 0) {
      message.warning('请选择目标项目');
      return;
    }
    if (!assignee_id && preview.value.assignee_options.length > 0) {
      message.warning('系统未能自动判断归属，请手动选择执行人或小队');
      return;
    }
  }

  submitting.value = true;
  try {
    if (!requestId.value) {
      requestId.value = newRequestId();
    }
    const res = await api.createAiDelegation({
      request_id: requestId.value,
      source_task_id: props.sourceTask?.id ?? null,
      title,
      description: form.description,
      expected_deliverable: form.expected_deliverable,
      project_id: form.project_id,
      assignee_id,
      assignee_type,
    });

    if (res.data.status === 'failed') {
      message.warning(
        `已记录委派，但远端提交失败：${res.data.error || '桥接暂不可用'}，可在 AI 任务中心安全重试`,
      );
    } else if (!res.created) {
      message.info('该委派已提交过，已复用同一远端工单');
    } else {
      const refText = res.data.remote_issue_identifier ? `（${res.data.remote_issue_identifier}）` : '';
      message.success(`已交给 AI 执行${refText}`);
    }
    emit('created', res.data);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '提交 AI 委派失败，可保持窗口直接重试');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="sourceTask ? '把任务交给 AI' : '发起 AI 委派'"
    style="width: 600px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <div class="delegate-stack">
      <!-- Source Task Pill or Freeform Prompt Input -->
      <div v-if="sourceTask" class="source-task-banner">
        <Bot :size="15" aria-hidden="true" />
        <span class="source-label">来源任务：</span>
        <strong class="source-title">{{ sourceTask.title }}</strong>
        <NButton
          size="tiny"
          quaternary
          :loading="loadingPreview"
          style="margin-left: auto"
          @click="generatePreview"
        >
          <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
          刷新建议
        </NButton>
      </div>

      <div v-else class="freeform-input-box">
        <NInput
          v-model:value="draftText"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="例如：调研三款视频生成工具，整理一张对比表"
          @keydown.ctrl.enter="generatePreview"
          @keydown.meta.enter="generatePreview"
        />
        <div class="freeform-actions">
          <span class="freeform-hint">独立发起不会额外生成个人待办任务</span>
          <NButton
            size="small"
            type="primary"
            secondary
            :loading="loadingPreview"
            :disabled="!draftText.trim()"
            @click="generatePreview"
          >
            <template #icon><Sparkles :size="13" aria-hidden="true" /></template>
            {{ preview ? '重新生成预览' : '生成委派预览' }}
          </NButton>
        </div>
      </div>

      <NAlert v-if="previewError" type="error" :bordered="false">
        {{ previewError }}
      </NAlert>

      <NSkeleton v-if="loadingPreview" text :repeat="6" />

      <template v-else-if="preview">
        <!-- Bridge Status -->
        <NAlert
          v-if="!preview.bridge.available"
          type="warning"
          :bordered="false"
          title="Multica 桥接当前不可用"
        >
          <div>
            {{ preview.bridge.error || '无法连接 Multica 远端服务。' }}
          </div>
          <div class="bridge-sub-hint">
            当前不伪造项目与执行人选项。如现在提交，将记录为「失败」状态，恢复连接后可在 AI 任务中心安全重试（不会重复派单）。
          </div>
        </NAlert>

        <NAlert
          v-else-if="preview.requires_choice"
          type="info"
          :bordered="false"
        >
          <template #icon><AlertTriangle :size="15" aria-hidden="true" /></template>
          系统无法根据语义高置信度确定归属，请手动确认目标项目和执行人或小队。
        </NAlert>

        <NForm label-placement="top" :show-feedback="false">
          <div class="form-stack">
            <NFormItem label="委派标题" required>
              <NInput
                v-model:value="form.title"
                maxlength="200"
                placeholder="简明描述要交给 AI 完成的事项"
              />
            </NFormItem>

            <NFormItem label="详细说明">
              <NInput
                v-model:value="form.description"
                type="textarea"
                :autosize="{ minRows: 3, maxRows: 6 }"
                placeholder="补充背景、约束条件与参考信息"
              />
            </NFormItem>

            <NFormItem label="期望交付物">
              <NInput
                v-model:value="form.expected_deliverable"
                maxlength="500"
                placeholder="例如：一张对比表 / 可运行代码改动与验证说明"
              />
            </NFormItem>

            <div class="form-row-2">
              <NFormItem label="目标项目">
                <NSelect
                  v-model:value="form.project_id"
                  :options="projectSelectOptions"
                  clearable
                  filterable
                  :disabled="!preview.bridge.available && projectSelectOptions.length === 0"
                  :placeholder="preview.bridge.available ? '选择目标项目' : '桥接不可用，暂无项目'"
                />
              </NFormItem>

              <NFormItem label="执行人 / 小队">
                <NSelect
                  v-model:value="form.assignee_key"
                  :options="assigneeSelectOptions"
                  clearable
                  filterable
                  :disabled="!preview.bridge.available && assigneeSelectOptions.length === 0"
                  :placeholder="preview.bridge.available ? '选择执行人或小队' : '桥接不可用，暂无执行人'"
                />
              </NFormItem>
            </div>
          </div>
        </NForm>

        <div class="privacy-note">
          <ShieldCheck :size="14" aria-hidden="true" />
          <span>
            仅在确认后提交上方预览内容，不会附带您的私人便签或每日复盘。
            <template v-if="isFreeform">不会额外创建个人任务。</template>
          </span>
          <NTag size="tiny" :bordered="false" style="margin-left: auto">
            桥接：{{ preview.bridge.mode.toUpperCase() }}
          </NTag>
        </div>
      </template>
    </div>

    <template #footer>
      <NSpace justify="end">
        <NButton :disabled="submitting" @click="emit('update:show', false)">取消</NButton>
        <NButton
          type="primary"
          :loading="submitting"
          :disabled="!preview || loadingPreview || !form.title.trim()"
          @click="handleConfirmSubmit"
        >
          <template #icon><Bot :size="14" aria-hidden="true" /></template>
          确认交给 AI
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.delegate-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.source-task-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--text-primary);
  font-size: 13px;
}

.source-label {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.source-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.freeform-input-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.freeform-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.freeform-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.bridge-sub-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.form-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.form-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.privacy-note {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

@media (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
