<script setup lang="ts">
import {
  FEATURE_REQUEST_ATTACHMENT_MIME_TYPES,
  FEATURE_REQUEST_MAX_ATTACHMENTS,
  type AiDelegation,
  type AiDelegationPreview,
  type AssigneeType,
  type Task,
} from '@dashboard/shared';
import {
  AlertTriangle,
  Bot,
  ImagePlus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NImage,
  NImageGroup,
  NInput,
  NModal,
  NSelect,
  NSpace,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { ApiError } from '@/api/client';
import { api } from '@/api/endpoints';
import {
  formatFileSize,
  usePastedImages,
  type AddImagesResult,
} from '@/composables/usePastedImages';

const props = defineProps<{
  show: boolean;
  sourceTask?: Task | null;
  initialText?: string;
  initialFiles?: File[];
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  created: [delegation: AiDelegation];
}>();

const IMAGE_ACCEPT = FEATURE_REQUEST_ATTACHMENT_MIME_TYPES.join(',');

const message = useMessage();

const draftText = ref('');
const loadingPreview = ref(false);
const previewError = ref<string | null>(null);
const preview = ref<AiDelegationPreview | null>(null);
const submitting = ref(false);
const requestId = ref<string>('');
const fileInputRef = ref<HTMLInputElement | null>(null);
const isDraggingImages = ref(false);
let dragDepth = 0;

const {
  images: pendingImages,
  canAddMore,
  addFiles,
  handlePaste,
  removeImage,
  clearImages,
  toAttachmentInputs,
} = usePastedImages();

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

function reportImageAddResult(result: AddImagesResult, source: 'paste' | 'add'): void {
  if (result.added.length > 0) {
    const verb = source === 'paste' ? '已粘贴' : '已添加';
    message.success(`${verb} ${result.added.length} 张图片`);
  }
  for (const warning of result.warnings) {
    message.warning(warning);
  }
}

function handleImagePaste(event: ClipboardEvent): void {
  if (submitting.value) return;
  const result = handlePaste(event);
  if (result.added.length > 0 || result.warnings.length > 0) {
    reportImageAddResult(result, 'paste');
  }
}

function triggerFilePicker(): void {
  if (submitting.value || !canAddMore.value) return;
  fileInputRef.value?.click();
}

function handleFileInputChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    reportImageAddResult(addFiles(input.files), 'add');
  }
  input.value = '';
}

function hasFileTransfer(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function handleDragEnter(event: DragEvent): void {
  if (submitting.value || !hasFileTransfer(event)) return;
  event.preventDefault();
  dragDepth += 1;
  isDraggingImages.value = true;
}

function handleDragOver(event: DragEvent): void {
  if (submitting.value || !hasFileTransfer(event)) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy';
  }
}

function handleDragLeave(): void {
  if (!isDraggingImages.value) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    isDraggingImages.value = false;
  }
}

function handleDrop(event: DragEvent): void {
  dragDepth = 0;
  isDraggingImages.value = false;
  if (submitting.value) return;
  const files = event.dataTransfer?.files;
  if (!files || files.length === 0) return;
  event.preventDefault();
  reportImageAddResult(addFiles(files), 'add');
}

function handleRemovePendingImage(id: string): void {
  if (submitting.value) return;
  removeImage(id);
}

function handleFormShortcutKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    void handleConfirmSubmit();
  }
}

function formatSubmitError(err: unknown): string {
  if (err instanceof ApiError && Array.isArray(err.details) && err.details.length > 0) {
    const first = err.details[0] as { message?: unknown } | null;
    if (first && typeof first.message === 'string' && first.message.trim()) {
      return first.message;
    }
  }
  return err instanceof Error ? err.message : '提交 AI 委派失败，可保持窗口直接重试';
}

watch(
  () => [props.show, props.sourceTask?.id, props.initialText, props.initialFiles] as const,
  ([visible]) => {
    dragDepth = 0;
    isDraggingImages.value = false;
    clearImages();
    if (!visible) return;
    preview.value = null;
    previewError.value = null;
    requestId.value = newRequestId();
    form.title = '';
    form.description = '';
    form.expected_deliverable = '';
    form.project_id = null;
    form.assignee_key = null;

    if (props.initialFiles && props.initialFiles.length > 0) {
      const res = addFiles(props.initialFiles);
      for (const warning of res.warnings) {
        message.warning(warning);
      }
    }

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
    const attachments = await toAttachmentInputs();
    const res = await api.createAiDelegation({
      request_id: requestId.value,
      source_task_id: props.sourceTask?.id ?? null,
      title,
      description: form.description,
      expected_deliverable: form.expected_deliverable,
      project_id: form.project_id,
      assignee_id,
      assignee_type,
      ...(attachments.length > 0 ? { attachments } : {}),
    });

    clearImages();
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
    message.error(formatSubmitError(err));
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
    <div
      class="delegate-stack"
      :class="{ 'is-dragging': isDraggingImages }"
      @paste="handleImagePaste"
      @dragenter="handleDragEnter"
      @dragover="handleDragOver"
      @dragleave="handleDragLeave"
      @drop="handleDrop"
    >
      <input
        ref="fileInputRef"
        type="file"
        :accept="IMAGE_ACCEPT"
        multiple
        class="sr-only"
        tabindex="-1"
        @change="handleFileInputChange"
      />

      <div v-if="isDraggingImages" class="drop-overlay" aria-hidden="true">
        <ImagePlus :size="18" />
        <span>松开即可添加图片（最多 {{ FEATURE_REQUEST_MAX_ATTACHMENTS }} 张）</span>
      </div>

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
          placeholder="例如：调研三款视频生成工具，或描述需求与问题（支持 Ctrl+V 粘贴截图）"
          @keydown.ctrl.enter="generatePreview"
          @keydown.meta.enter="generatePreview"
        />
        <div class="freeform-actions">
          <span class="freeform-hint">独立发起不会额外生成个人待办任务</span>
          <div class="freeform-action-btns">
            <NButton
              v-if="!preview"
              size="small"
              quaternary
              attr-type="button"
              :disabled="submitting || !canAddMore"
              @click="triggerFilePicker"
            >
              <template #icon><ImagePlus :size="13" aria-hidden="true" /></template>
              添加图片{{ pendingImages.length > 0 ? ` (${pendingImages.length}/${FEATURE_REQUEST_MAX_ATTACHMENTS})` : '' }}
            </NButton>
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

        <div
          v-if="!preview && pendingImages.length > 0"
          class="pending-attachments"
          :class="{ 'is-disabled': submitting }"
          aria-label="待提交图片预览"
        >
          <NImageGroup show-toolbar-tooltip>
            <div class="attachment-grid">
              <div
                v-for="img in pendingImages"
                :key="img.id"
                class="pending-thumb"
                :title="`${img.filename}（${formatFileSize(img.size)}）`"
              >
                <NImage
                  :src="img.previewUrl"
                  :alt="img.filename"
                  object-fit="cover"
                  :preview-disabled="submitting"
                  show-toolbar-tooltip
                  class="thumb-image"
                />
                <button
                  type="button"
                  class="thumb-remove-btn"
                  :disabled="submitting"
                  :aria-label="`移除图片 ${img.filename}`"
                  :title="`移除 ${img.filename}`"
                  @click.stop="handleRemovePendingImage(img.id)"
                >
                  <X :size="11" aria-hidden="true" />
                </button>
              </div>
            </div>
          </NImageGroup>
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
                @keydown="handleFormShortcutKeydown"
              />
            </NFormItem>

            <NFormItem label="详细说明">
              <NInput
                v-model:value="form.description"
                type="textarea"
                :autosize="{ minRows: 3, maxRows: 6 }"
                placeholder="补充背景、约束条件、复现步骤（支持直接 Ctrl+V 粘贴截图）"
                @keydown="handleFormShortcutKeydown"
              />
            </NFormItem>

            <NFormItem label="附带图片（可选）">
              <div class="attachment-composer">
                <div class="attachment-toolbar">
                  <span class="attachment-hint">
                    支持 <span class="kbd-hint">Ctrl</span> + <span class="kbd-hint">V</span> 粘贴截图、拖拽或点击上传（≤ {{ FEATURE_REQUEST_MAX_ATTACHMENTS }} 张，单张 ≤ 5MB）
                    <span
                      v-if="pendingImages.length > 0"
                      class="attachment-counter tabular-nums"
                    >
                      · {{ pendingImages.length }} / {{ FEATURE_REQUEST_MAX_ATTACHMENTS }}
                    </span>
                  </span>

                  <NButton
                    size="tiny"
                    quaternary
                    attr-type="button"
                    :disabled="submitting || !canAddMore"
                    @click="triggerFilePicker"
                  >
                    <template #icon><ImagePlus :size="13" aria-hidden="true" /></template>
                    添加图片
                  </NButton>
                </div>

                <div
                  v-if="pendingImages.length > 0"
                  class="pending-attachments"
                  :class="{ 'is-disabled': submitting }"
                  aria-label="待提交图片预览"
                >
                  <NImageGroup show-toolbar-tooltip>
                    <div class="attachment-grid">
                      <div
                        v-for="img in pendingImages"
                        :key="img.id"
                        class="pending-thumb"
                        :title="`${img.filename}（${formatFileSize(img.size)}）`"
                      >
                        <NImage
                          :src="img.previewUrl"
                          :alt="img.filename"
                          object-fit="cover"
                          :preview-disabled="submitting"
                          show-toolbar-tooltip
                          class="thumb-image"
                        />
                        <button
                          type="button"
                          class="thumb-remove-btn"
                          :disabled="submitting"
                          :aria-label="`移除图片 ${img.filename}`"
                          :title="`移除 ${img.filename}`"
                          @click.stop="handleRemovePendingImage(img.id)"
                        >
                          <X :size="11" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </NImageGroup>
                </div>
              </div>
            </NFormItem>

            <NFormItem label="期望交付物">
              <NInput
                v-model:value="form.expected_deliverable"
                maxlength="500"
                placeholder="例如：一张对比表 / 可运行代码改动与验证说明"
                @keydown="handleFormShortcutKeydown"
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
            仅在确认后提交上方预览内容{{ pendingImages.length > 0 ? '及所附图片' : '' }}，不会附带您的私人便签或每日复盘。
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
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.drop-overlay {
  position: absolute;
  inset: -4px;
  z-index: 6;
  border-radius: var(--radius-md);
  border: 1.5px dashed var(--accent);
  background: var(--accent-soft);
  backdrop-filter: blur(2px);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  pointer-events: none;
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
  flex-wrap: wrap;
  gap: 8px;
}

.freeform-action-btns {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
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

.attachment-composer {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.attachment-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.attachment-hint {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.attachment-counter {
  color: var(--text-secondary);
  font-weight: 500;
}

.pending-attachments {
  padding-top: 2px;
}

.pending-attachments.is-disabled {
  opacity: 0.6;
  pointer-events: none;
}

.attachment-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pending-thumb {
  position: relative;
  width: 68px;
  height: 68px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow: hidden;
  flex-shrink: 0;
  transition: border-color 0.14s ease;
}

.pending-thumb:hover {
  border-color: var(--border-strong);
}

.thumb-image {
  width: 100%;
  height: 100%;
  display: block;
}

.thumb-image :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  cursor: zoom-in;
}

.thumb-remove-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 2;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.76);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s ease, background-color 0.14s ease;
}

.pending-thumb:hover .thumb-remove-btn,
.pending-thumb:focus-within .thumb-remove-btn,
.thumb-remove-btn:focus-visible {
  opacity: 1;
}

.thumb-remove-btn:hover {
  background: var(--danger);
}

.thumb-remove-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.thumb-remove-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.privacy-note {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

@media (hover: none), (pointer: coarse), (max-width: 640px) {
  .thumb-remove-btn {
    opacity: 0.92;
  }
}

@media (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
