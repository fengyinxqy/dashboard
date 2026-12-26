<script setup lang="ts">
import {
  AI_API_KEY_MASK,
  AI_BASE_URL_EXAMPLES,
  AI_PROVIDERS,
  AI_PROVIDER_PRESETS,
  type AiBaseUrlExample,
  type AiModelConfigView,
  type AiProvider,
} from '@dashboard/shared';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NInput,
  NModal,
  NPopconfirm,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { formatGeneratedAt } from './formatters';
import {
  createAiModelConfigController,
  normalizeAiBaseUrlForClient,
  type AiModelConfigApiClient,
  type AiModelConfigField,
} from './useAiModelConfig';

const props = withDefaults(
  defineProps<{
    show: boolean;
    /** 可选测试注入 API 客户端 */
    apiClient?: AiModelConfigApiClient;
    /** 可选初始配置（测试或预览用） */
    initialConfig?: AiModelConfigView | null;
  }>(),
  {
    apiClient: undefined,
    initialConfig: null,
  },
);

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [config: AiModelConfigView];
  cleared: [config: AiModelConfigView];
}>();

function useOptionalMessage() {
  try {
    return useMessage();
  } catch {
    return null;
  }
}

const message = useOptionalMessage();

const controller = createAiModelConfigController({
  client: props.apiClient,
  initialConfig: props.initialConfig,
});

const savedConfig = controller.savedConfig;
const draft = controller.draft;
const loading = controller.loading;
const loadError = controller.loadError;
const saving = controller.saving;
const clearing = controller.clearing;
const submitError = controller.submitError;
const destinationChanged = controller.destinationChanged;
const requiresApiKey = controller.requiresApiKey;
const baseUrlWarning = controller.baseUrlWarning;
const endpointPreview = controller.endpointPreview;
const visibleErrors = controller.visibleFieldErrors;

const baseUrlInputRef = ref<InstanceType<typeof NInput> | null>(null);
const modelInputRef = ref<InstanceType<typeof NInput> | null>(null);
const apiKeyInputRef = ref<InstanceType<typeof NInput> | null>(null);

const formId = 'weekly-ai-model-config-form';

const providerOptions = AI_PROVIDERS.map((provider) => AI_PROVIDER_PRESETS[provider]);

const normalizedDraftUrl = computed(() => normalizeAiBaseUrlForClient(draft.base_url));

const activeExample = computed<AiBaseUrlExample | null>(() => {
  const norm = normalizedDraftUrl.value;
  if (!norm) return null;
  return (
    AI_BASE_URL_EXAMPLES.find(
      (item) => item.provider === draft.provider && item.base_url === norm,
    ) ?? null
  );
});

const apiKeyPlaceholder = computed(() => {
  if (savedConfig.value.configured && !destinationChanged.value) {
    return `已保存（${savedConfig.value.api_key_mask ?? AI_API_KEY_MASK}），留空沿用或输入新 Key 替换`;
  }
  return '请输入 API Key（仅加密保存于服务端，不回显明文）';
});

const apiKeyHintText = computed(() => {
  if (savedConfig.value.configured && destinationChanged.value) {
    return '协议或地址已变更：出于安全策略，旧 Key 不会发送到新地址，请重新填写新地址对应的 API Key。';
  }
  if (savedConfig.value.configured) {
    return `当前已加密保存（${savedConfig.value.api_key_mask ?? AI_API_KEY_MASK}）。留空沿用已保存密钥，填入新值即可替换；仅修改模型 ID 时无需重填。`;
  }
  return '首次保存必须填写。服务端使用 AES-256-GCM 加密存储，不明文落盘或回显。';
});

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      if (!props.initialConfig) {
        void controller.load();
      }
    } else {
      controller.clearSensitiveDraft();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller.dispose();
});

function focusFirstInvalidField(): void {
  const errors = controller.allFieldErrors.value;
  const order: AiModelConfigField[] = ['base_url', 'model', 'api_key'];
  const first = order.find((field) => Boolean(errors[field]));
  if (first === 'base_url') baseUrlInputRef.value?.focus();
  else if (first === 'model') modelInputRef.value?.focus();
  else if (first === 'api_key') apiKeyInputRef.value?.focus();
}

function handleSelectProvider(provider: AiProvider): void {
  controller.selectProvider(provider);
}

function handleApplyExample(example: AiBaseUrlExample): void {
  controller.applyExample(example);
}

function handleBlur(field: AiModelConfigField): void {
  controller.markTouched(field);
}

function handleInput(field: AiModelConfigField): void {
  controller.clearErrorOnInput(field);
}

async function handleSave(): Promise<void> {
  const result = await controller.save();
  if (!result) {
    await nextTick();
    focusFirstInvalidField();
    return;
  }
  message?.success('模型配置已加密保存（未触发推理）');
  emit('saved', result);
  emit('update:show', false);
}

async function handleClear(): Promise<void> {
  const result = await controller.clear();
  if (!result) return;
  message?.success('已清除模型配置与周报 AI 缓存');
  emit('cleared', result);
}

function handleClose(): void {
  if (saving.value || clearing.value) return;
  controller.clearSensitiveDraft();
  emit('update:show', false);
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :bordered="true"
    :mask-closable="!saving && !clearing"
    :close-on-esc="!saving && !clearing"
    class="ai-config-modal"
    style="width: 620px; max-width: calc(100vw - 24px)"
    @update:show="(val: boolean) => (val ? emit('update:show', true) : handleClose())"
  >
    <template #header>
      <div class="modal-header-title">
        <SlidersHorizontal :size="16" class="header-icon" aria-hidden="true" />
        <span>周报 AI 模型设置</span>
        <NTag
          size="small"
          :bordered="false"
          round
          :type="savedConfig.configured ? 'success' : 'default'"
        >
          {{ savedConfig.configured ? '已配置' : '未配置' }}
        </NTag>
      </div>
    </template>

    <div class="modal-body-scroll">
      <!-- Loading -->
      <div v-if="loading && !savedConfig.configured && !loadError" class="loading-stack" aria-busy="true">
        <NSkeleton text :repeat="5" />
      </div>

      <!-- Load Error -->
      <div v-else-if="loadError" class="load-error-box" role="alert">
        <AlertCircle :size="16" class="error-icon" aria-hidden="true" />
        <div class="load-error-text">
          <div class="load-error-title">读取模型配置失败</div>
          <div class="load-error-desc">{{ loadError }}</div>
        </div>
        <NButton size="small" type="primary" secondary @click="controller.load()">
          <template #icon><RefreshCw :size="13" aria-hidden="true" /></template>
          重试
        </NButton>
      </div>

      <template v-else>
        <!-- Current Saved Status Strip -->
        <div
          class="status-card"
          :class="savedConfig.configured ? 'is-configured' : 'is-empty'"
          role="status"
          aria-live="polite"
        >
          <template v-if="savedConfig.configured">
            <div class="status-card-top">
              <span class="status-indicator">
                <CheckCircle2 :size="14" class="status-icon-ok" aria-hidden="true" />
                当前生效：<strong>{{ savedConfig.provider_label }}</strong>
              </span>
              <span v-if="savedConfig.updated_at" class="status-updated tabular-nums">
                更新于 {{ formatGeneratedAt(savedConfig.updated_at) }}
              </span>
            </div>
            <div class="status-meta-row tabular-nums">
              <span class="status-chip">模型：{{ savedConfig.model }}</span>
              <span class="status-chip">
                <KeyRound :size="11" aria-hidden="true" />
                密钥：{{ savedConfig.api_key_mask ?? AI_API_KEY_MASK }}
              </span>
            </div>
          </template>
          <template v-else>
            <div class="status-empty-text">
              当前未配置模型通道，上方基础周报仍可完整使用。填写模型地址、模型 ID 与 API Key 后，即可在洞察周报中按需触发 AI 解读。
            </div>
          </template>
        </div>

        <!-- Server Submit Error -->
        <NAlert
          v-if="submitError"
          type="error"
          :bordered="false"
          class="submit-alert"
          role="alert"
          title="保存或操作未完成"
        >
          {{ submitError }}
        </NAlert>

        <form :id="formId" class="config-form" novalidate @submit.prevent="handleSave">
          <!-- 1. Protocol Selector (2 exclusive options -> radio cards) -->
          <fieldset class="field-group protocol-fieldset">
            <legend class="field-label">
              模型接口协议 <span class="req-mark" aria-hidden="true">*</span>
            </legend>
            <div class="protocol-grid" role="radiogroup" aria-label="模型接口协议">
              <label
                v-for="preset in providerOptions"
                :key="preset.provider"
                class="protocol-card"
                :class="{ 'is-active': draft.provider === preset.provider }"
              >
                <input
                  type="radio"
                  name="ai_provider"
                  class="protocol-radio"
                  :value="preset.provider"
                  :checked="draft.provider === preset.provider"
                  :disabled="saving || clearing"
                  @change="handleSelectProvider(preset.provider)"
                />
                <div class="protocol-copy">
                  <span class="protocol-name">{{ preset.label }}</span>
                  <span class="protocol-sub">
                    {{
                      preset.provider === 'openai'
                        ? '.../chat/completions · Bearer'
                        : '.../v1/messages · x-api-key'
                    }}
                  </span>
                </div>
              </label>
            </div>
          </fieldset>

          <!-- 2. Quick-Fill Examples (DeepSeek & Official) -->
          <div class="examples-box">
            <div class="examples-head">
              <span class="examples-title">常用与 DeepSeek 兼容填写示例</span>
              <span class="examples-sub">点击一键填入协议、地址与默认模型（不改动密钥）</span>
            </div>
            <div class="examples-grid">
              <button
                v-for="ex in AI_BASE_URL_EXAMPLES"
                :key="`${ex.provider}:${ex.base_url}`"
                type="button"
                class="example-chip"
                :class="{
                  'is-selected':
                    draft.provider === ex.provider && normalizedDraftUrl === ex.base_url,
                }"
                :disabled="saving || clearing"
                @click="handleApplyExample(ex)"
              >
                <span class="example-label">{{ ex.label }}</span>
                <code class="example-url">{{ ex.base_url }}</code>
              </button>
            </div>
            <p v-if="activeExample" class="example-note">{{ activeExample.note }}</p>
            <p v-else class="example-note">
              DeepSeek 支持两种协议：OpenAI 格式填 <code>https://api.deepseek.com</code>，Anthropic 格式填
              <code>https://api.deepseek.com/anthropic</code>；末尾斜杠与版本路径会自动规范化。
            </p>
          </div>

          <!-- 3. Base URL -->
          <div class="field-group">
            <label for="ai-config-base-url" class="field-label">
              模型服务地址（Base URL） <span class="req-mark" aria-hidden="true">*</span>
            </label>
            <span id="ai-config-base-url-hint" class="field-hint">
              填写完整 https:// 公网地址；与后端同机的本机模型可用 http://127.0.0.1:端口/v1，但需服务端配置 AI_LOCAL_MODEL_ENDPOINTS 白名单（云端后端无法访问你的电脑）。系统会自动去除末尾斜杠并按协议补齐路径，不会重复拼接 /v1。
            </span>
            <NInput
              ref="baseUrlInputRef"
              v-model:value="draft.base_url"
              :disabled="saving || clearing"
              :status="visibleErrors.base_url ? 'error' : undefined"
              placeholder="例如：https://api.deepseek.com 或 http://127.0.0.1:11434/v1"
              :input-props="{
                id: 'ai-config-base-url',
                name: 'base_url',
                type: 'url',
                required: true,
                autocorrect: 'off',
                autocapitalize: 'none',
                spellcheck: 'false',
                'aria-invalid': visibleErrors.base_url ? 'true' : 'false',
                'aria-describedby': visibleErrors.base_url
                  ? 'ai-config-base-url-hint ai-config-base-url-err'
                  : 'ai-config-base-url-hint',
              }"
              @blur="handleBlur('base_url')"
              @update:value="handleInput('base_url')"
            />
            <div v-if="visibleErrors.base_url" id="ai-config-base-url-err" class="field-error" role="alert">
              <AlertCircle :size="13" aria-hidden="true" />
              <span>{{ visibleErrors.base_url }}</span>
            </div>
            <div v-else-if="baseUrlWarning" class="field-warning">
              <AlertTriangle :size="13" aria-hidden="true" />
              <span>{{ baseUrlWarning }}</span>
            </div>
            <div v-if="endpointPreview && !visibleErrors.base_url" class="endpoint-preview">
              <Link2 :size="12" class="preview-icon" aria-hidden="true" />
              <span class="preview-label">实际请求：</span>
              <code class="preview-url">{{ endpointPreview }}</code>
            </div>
          </div>

          <!-- 4. Model ID -->
          <div class="field-group">
            <label for="ai-config-model" class="field-label">
              模型 ID <span class="req-mark" aria-hidden="true">*</span>
            </label>
            <span id="ai-config-model-hint" class="field-hint">
              填写服务商支持的模型名称（如 deepseek-flash、deepseek-v4-pro、gpt-6.3-astra、claude-sonnet-5-6）。
            </span>
            <NInput
              ref="modelInputRef"
              v-model:value="draft.model"
              :disabled="saving || clearing"
              :status="visibleErrors.model ? 'error' : undefined"
              placeholder="例如：deepseek-flash"
              :input-props="{
                id: 'ai-config-model',
                name: 'model',
                required: true,
                autocorrect: 'off',
                autocapitalize: 'none',
                spellcheck: 'false',
                'aria-invalid': visibleErrors.model ? 'true' : 'false',
                'aria-describedby': visibleErrors.model
                  ? 'ai-config-model-hint ai-config-model-err'
                  : 'ai-config-model-hint',
              }"
              @blur="handleBlur('model')"
              @update:value="handleInput('model')"
            />
            <div v-if="visibleErrors.model" id="ai-config-model-err" class="field-error" role="alert">
              <AlertCircle :size="13" aria-hidden="true" />
              <span>{{ visibleErrors.model }}</span>
            </div>
          </div>

          <!-- 5. API Key (masked password input, never persisted on client) -->
          <div class="field-group">
            <label for="ai-config-api-key" class="field-label">
              API Key
              <span v-if="requiresApiKey" class="req-mark" aria-hidden="true">*</span>
              <span v-else class="optional-tag">留空沿用已保存密钥</span>
            </label>
            <span
              id="ai-config-api-key-hint"
              class="field-hint"
              :class="{ 'is-caution': savedConfig.configured && destinationChanged }"
            >
              {{ apiKeyHintText }}
            </span>
            <NInput
              ref="apiKeyInputRef"
              v-model:value="draft.api_key"
              type="password"
              show-password-on="click"
              :disabled="saving || clearing"
              :status="visibleErrors.api_key ? 'error' : undefined"
              :placeholder="apiKeyPlaceholder"
              :input-props="{
                id: 'ai-config-api-key',
                name: 'api_key',
                autocomplete: 'new-password',
                autocorrect: 'off',
                autocapitalize: 'none',
                spellcheck: 'false',
                required: requiresApiKey,
                'aria-invalid': visibleErrors.api_key ? 'true' : 'false',
                'aria-describedby': visibleErrors.api_key
                  ? 'ai-config-api-key-hint ai-config-api-key-err'
                  : 'ai-config-api-key-hint',
              }"
              @blur="handleBlur('api_key')"
              @update:value="handleInput('api_key')"
            />
            <div v-if="visibleErrors.api_key" id="ai-config-api-key-err" class="field-error" role="alert">
              <AlertCircle :size="13" aria-hidden="true" />
              <span>{{ visibleErrors.api_key }}</span>
            </div>
          </div>
        </form>

        <!-- Security & Behavior Guarantee -->
        <div class="security-footer-note">
          <ShieldCheck :size="14" class="security-icon" aria-hidden="true" />
          <span>
            保存配置<strong>不触发模型推理</strong>，并会清空已缓存的周报 AI 解读以防误复用；密钥仅在服务端加密存储并按用户隔离，不明文存浏览器或日志。
          </span>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="modal-footer-bar">
        <div class="footer-left">
          <NPopconfirm
            v-if="savedConfig.configured"
            positive-text="确认清除"
            negative-text="保留"
            @positive-click="handleClear"
          >
            <template #trigger>
              <NButton
                attr-type="button"
                size="small"
                type="error"
                quaternary
                :loading="clearing"
                :disabled="saving || loading"
              >
                <template #icon><Trash2 :size="13" aria-hidden="true" /></template>
                清除配置
              </NButton>
            </template>
            确认清除已保存的模型配置与周报 AI 缓存？清除后仍保留基础周报。
          </NPopconfirm>
        </div>

        <div class="footer-right">
          <NButton
            attr-type="button"
            size="small"
            :disabled="saving || clearing"
            @click="handleClose"
          >
            取消
          </NButton>
          <NButton
            attr-type="submit"
            :form="formId"
            size="small"
            type="primary"
            :loading="saving"
            :disabled="loading || clearing || Boolean(loadError)"
          >
            {{ savedConfig.configured ? '保存更新' : '保存配置' }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.modal-header-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.header-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.modal-body-scroll {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: min(72vh, 660px);
  overflow-y: auto;
  padding-inline-end: 2px;
}

.loading-stack {
  padding: 8px 0;
}

.load-error-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.24);
}

.error-icon {
  color: var(--danger);
  flex-shrink: 0;
}

.load-error-text {
  flex: 1;
  min-width: 180px;
}

.load-error-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.load-error-desc {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.status-card {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.status-card.is-configured {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.status-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--text-primary);
}

.status-indicator {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.status-icon-ok {
  color: var(--success);
  flex-shrink: 0;
}

.status-updated {
  font-size: 11.5px;
  color: var(--text-muted);
}

.status-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

.status-empty-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.submit-alert {
  border-radius: var(--radius-md);
}

.config-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.protocol-fieldset {
  border: none;
  padding: 0;
  margin: 0;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.req-mark {
  color: var(--danger);
}

.optional-tag {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
}

.field-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.field-hint.is-caution {
  color: var(--warning);
  font-weight: 500;
}

.protocol-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 2px;
}

.protocol-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.protocol-card:hover {
  border-color: var(--border-strong);
}

.protocol-card.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.protocol-radio {
  margin-top: 3px;
  flex-shrink: 0;
  accent-color: var(--accent);
}

.protocol-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.protocol-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.protocol-sub {
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.examples-box {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.examples-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.examples-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.examples-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.examples-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.example-chip {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.example-chip:hover:not(:disabled) {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}

.example-chip.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.example-chip:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.example-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.example-url {
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.example-note {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.example-note code {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.field-error {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 12px;
  color: var(--danger);
  line-height: 1.45;
}

.field-error svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.field-warning {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 11.5px;
  color: var(--warning);
  line-height: 1.45;
}

.field-warning svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.endpoint-preview {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
}

.preview-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.preview-label {
  color: var(--text-muted);
}

.preview-url {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.security-footer-note {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.security-icon {
  color: var(--accent);
  flex-shrink: 0;
  margin-top: 2px;
}

.modal-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.footer-left,
.footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 640px) {
  .protocol-grid,
  .examples-grid {
    grid-template-columns: 1fr;
  }

  .config-form :deep(.n-input__input-el) {
    font-size: 16px;
  }

  .protocol-card,
  .example-chip {
    min-height: 48px;
  }

  .modal-footer-bar {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
