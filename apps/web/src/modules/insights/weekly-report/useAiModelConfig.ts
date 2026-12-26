import {
  AI_BASE_URL_EXAMPLES,
  AI_CONFIG_API_KEY_MAX_LENGTH,
  AI_CONFIG_BASE_URL_MAX_LENGTH,
  AI_CONFIG_MODEL_MAX_LENGTH,
  AI_PROVIDER_PRESETS,
  aiModelConfigSaveSchema,
  emptyAiModelConfigView,
  type AiBaseUrlExample,
  type AiModelConfigSaveInput,
  type AiModelConfigView,
  type AiProvider,
} from '@dashboard/shared';
import { computed, reactive, ref } from 'vue';
import { api } from '@/api/endpoints';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

export interface AiModelConfigApiClient {
  getInsightsAiConfig: typeof api.getInsightsAiConfig;
  saveInsightsAiConfig: typeof api.saveInsightsAiConfig;
  deleteInsightsAiConfig: typeof api.deleteInsightsAiConfig;
}

export interface AiModelConfigDraft {
  provider: AiProvider;
  base_url: string;
  model: string;
  api_key: string;
}

export type AiModelConfigField = 'base_url' | 'model' | 'api_key';

export type AiModelConfigFieldErrors = Partial<Record<AiModelConfigField, string>>;

export interface BaseUrlInspection {
  normalized: string | null;
  blockingError: string | null;
  warning: string | null;
}

const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'metadata.tencentyun.com',
]);
const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.intranet',
  '.corp',
  '.private',
];

function isPrivateOrReservedIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isLikelyPrivateHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(clean)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => clean.endsWith(suffix))) return true;
  if (clean.includes(':')) {
    return clean === '::1' || clean === '::' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd');
  }
  if (/^\d+(\.\d+){3}$/.test(clean)) {
    return isPrivateOrReservedIpv4(clean);
  }
  return !clean.includes('.');
}

/** 与服务端一致：回环 IP 字面量或 localhost 才是受控本机端点白名单可放行的目标 */
function isLocalLoopbackHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase();
  if (clean === 'localhost' || clean === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean);
}

/**
 * 客户端规范化 Base URL（与服务端 normalizeAiBaseUrl 规则保持一致）：
 * - 小写主机、去默认端口、折叠重复斜杠、去末尾斜杠；
 * - 同步返回结构性错误（阻止提交）与生产安全策略提示（仅提示，最终以服务端策略为准）。
 */
export function inspectAiBaseUrl(raw: string): BaseUrlInspection {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { normalized: null, blockingError: '请填写模型服务地址', warning: null };
  }
  if (trimmed.length > AI_CONFIG_BASE_URL_MAX_LENGTH) {
    return {
      normalized: null,
      blockingError: `模型服务地址不能超过 ${AI_CONFIG_BASE_URL_MAX_LENGTH} 个字符`,
      warning: null,
    };
  }
  if (CONTROL_OR_SPACE_RE.test(trimmed)) {
    return {
      normalized: null,
      blockingError: '模型服务地址不能包含空白或控制字符',
      warning: null,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      normalized: null,
      blockingError: '模型服务地址格式不正确，请填写完整 URL（如 https://api.deepseek.com）',
      warning: null,
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      normalized: null,
      blockingError: '模型服务地址必须使用 https:// 协议',
      warning: null,
    };
  }
  if (parsed.username || parsed.password) {
    return {
      normalized: null,
      blockingError: '模型服务地址不能包含用户名或密码',
      warning: null,
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      normalized: null,
      blockingError: '模型服务地址不能包含查询参数或锚点',
      warning: null,
    };
  }

  const ipv6Literal = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']');
  const hostname = (ipv6Literal ? parsed.hostname.slice(1, -1) : parsed.hostname).toLowerCase();
  if (!hostname) {
    return { normalized: null, blockingError: '模型服务地址缺少主机名', warning: null };
  }
  if (hostname.endsWith('.')) {
    return { normalized: null, blockingError: '模型服务地址主机名不能以点结尾', warning: null };
  }

  let pathname = parsed.pathname.replace(/\/{2,}/g, '/');
  if (pathname === '/') pathname = '';
  pathname = pathname.replace(/\/+$/, '');
  if (pathname.length > 300) {
    return { normalized: null, blockingError: '模型服务地址路径过长', warning: null };
  }

  const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  const hostForUrl = ipv6Literal ? `[${hostname}]` : hostname;
  const portSuffix = port === defaultPort ? '' : `:${port}`;
  const normalized = `${parsed.protocol}//${hostForUrl}${portSuffix}${pathname}`;

  let warning: string | null = null;
  if (parsed.protocol === 'http:' && isLocalLoopbackHostname(hostname)) {
    warning =
      '检测到本机回环 HTTP 地址：仅当服务端在 AI_LOCAL_MODEL_ENDPOINTS 中显式允许该回环 IP 与端口时可用；生产环境默认仅允许 https:// 公网地址，云端后端无法经 127.0.0.1 访问你电脑上的模型服务。';
  } else if (parsed.protocol === 'http:') {
    warning = '生产环境仅允许 https:// 公网地址，http:// 将被服务端拒绝（仅本地联调策略允许）。';
  } else if (isLikelyPrivateHostname(hostname)) {
    warning =
      '检测到本机或内网地址：生产环境默认被服务端 SSRF 策略拒绝，仅服务端 AI_LOCAL_MODEL_ENDPOINTS 白名单内的回环端点可用；云端后端无法经回环地址访问你电脑上的模型服务。';
  }

  return { normalized, blockingError: null, warning };
}

export function normalizeAiBaseUrlForClient(raw: string): string | null {
  return inspectAiBaseUrl(raw).normalized;
}

/**
 * 预览最终请求端点（与服务端 buildAiEndpointUrl 逻辑一致），帮助用户确认无重复 /v1 或双斜杠。
 */
export function previewAiEndpointUrl(provider: AiProvider, rawBaseUrl: string): string | null {
  const { normalized } = inspectAiBaseUrl(rawBaseUrl);
  if (!normalized) return null;
  try {
    const endpoint = new URL(normalized);
    const path = endpoint.pathname === '/' ? '' : endpoint.pathname.replace(/\/+$/, '');
    if (provider === 'openai') {
      endpoint.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
    } else if (path.endsWith('/messages')) {
      endpoint.pathname = path;
    } else if (path.endsWith('/v1')) {
      endpoint.pathname = `${path}/messages`;
    } else {
      endpoint.pathname = `${path}/v1/messages`;
    }
    return endpoint.toString();
  } catch {
    return null;
  }
}

/**
 * 判断协议或规范化后的 Base URL 是否发生变更。
 * 仅末尾斜杠、重复斜杠、主机大小写变化不算变更。
 */
export function isAiDestinationChanged(
  saved: AiModelConfigView | null | undefined,
  provider: AiProvider,
  rawBaseUrl: string,
): boolean {
  if (!saved?.configured || !saved.provider || !saved.base_url) return false;
  if (saved.provider !== provider) return true;
  const normalizedDraft = normalizeAiBaseUrlForClient(rawBaseUrl);
  const normalizedSaved = normalizeAiBaseUrlForClient(saved.base_url) ?? saved.base_url;
  if (!normalizedDraft) return true;
  return normalizedDraft !== normalizedSaved;
}

export function validateAiModelConfigDraft(
  draft: AiModelConfigDraft,
  saved: AiModelConfigView | null | undefined,
): AiModelConfigFieldErrors {
  const errors: AiModelConfigFieldErrors = {};
  const urlCheck = inspectAiBaseUrl(draft.base_url);
  if (urlCheck.blockingError) {
    errors.base_url = urlCheck.blockingError;
  }

  const trimmedModel = draft.model.trim();
  if (!trimmedModel) {
    errors.model = '请填写模型 ID';
  } else if (trimmedModel.length > AI_CONFIG_MODEL_MAX_LENGTH) {
    errors.model = `模型 ID 不能超过 ${AI_CONFIG_MODEL_MAX_LENGTH} 个字符`;
  } else if (CONTROL_OR_SPACE_RE.test(trimmedModel)) {
    errors.model = '模型 ID 不能包含空白或控制字符';
  }

  const trimmedKey = draft.api_key.trim();
  const mustProvideKey = !saved?.configured || isAiDestinationChanged(saved, draft.provider, draft.base_url);
  if (mustProvideKey && !trimmedKey) {
    errors.api_key = saved?.configured
      ? '修改模型协议或地址后需要重新填写 API Key（旧 Key 不会发送到新地址）'
      : '首次保存需要填写 API Key';
  } else if (trimmedKey) {
    if (trimmedKey.length > AI_CONFIG_API_KEY_MAX_LENGTH) {
      errors.api_key = `API Key 不能超过 ${AI_CONFIG_API_KEY_MAX_LENGTH} 个字符`;
    } else if (CONTROL_OR_SPACE_RE.test(trimmedKey)) {
      errors.api_key = 'API Key 不能包含空白或控制字符';
    }
  }

  // 与 @dashboard/shared 的 Zod schema 再做一次兜底对齐
  if (Object.keys(errors).length === 0) {
    const payload: AiModelConfigSaveInput = {
      provider: draft.provider,
      base_url: draft.base_url.trim(),
      model: trimmedModel,
      ...(trimmedKey ? { api_key: trimmedKey } : {}),
    };
    const parsed = aiModelConfigSaveSchema.safeParse(payload);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === 'base_url' || field === 'model' || field === 'api_key') {
          errors[field] = issue.message;
        }
      }
    }
  }

  return errors;
}

/**
 * 将周报返回的 channel.name（如 `model:openai:deepseek-flash`）转为可读展示文案。
 */
export function formatAiChannelDisplay(channelName: string | null | undefined): string {
  if (!channelName) return '已配置';
  if (channelName.startsWith('model:')) {
    const rest = channelName.slice('model:'.length);
    const sep = rest.indexOf(':');
    if (sep > 0) {
      const provider = rest.slice(0, sep);
      const model = rest.slice(sep + 1);
      const providerShort =
        provider === 'openai' ? 'OpenAI' : provider === 'anthropic' ? 'Anthropic' : provider;
      return `${providerShort} · ${model}`;
    }
  }
  return channelName;
}

function isKnownPresetOrExampleValue(
  provider: AiProvider,
  baseUrl: string,
  model: string,
): boolean {
  const norm = normalizeAiBaseUrlForClient(baseUrl) ?? baseUrl.trim();
  const preset = AI_PROVIDER_PRESETS[provider];
  if (norm === preset.default_base_url && (!model.trim() || model.trim() === preset.default_model)) {
    return true;
  }
  return AI_BASE_URL_EXAMPLES.some(
    (ex) =>
      ex.provider === provider &&
      ex.base_url === norm &&
      (!model.trim() || model.trim() === ex.model),
  );
}

export interface CreateAiModelConfigControllerOptions {
  client?: AiModelConfigApiClient;
  initialConfig?: AiModelConfigView | null;
}

export function createAiModelConfigController(
  options: CreateAiModelConfigControllerOptions = {},
) {
  const client = options.client ?? api;

  const savedConfig = ref<AiModelConfigView>(options.initialConfig ?? emptyAiModelConfigView());
  const loading = ref(false);
  const loadError = ref<string | null>(null);
  const saving = ref(false);
  const clearing = ref(false);
  const submitError = ref<string | null>(null);

  const initialProvider: AiProvider = savedConfig.value.provider ?? 'openai';
  const draft = reactive<AiModelConfigDraft>({
    provider: initialProvider,
    base_url:
      savedConfig.value.base_url ?? AI_PROVIDER_PRESETS[initialProvider].default_base_url,
    model: savedConfig.value.model ?? AI_PROVIDER_PRESETS[initialProvider].default_model,
    api_key: '',
  });

  const touched = reactive<Record<AiModelConfigField, boolean>>({
    base_url: false,
    model: false,
    api_key: false,
  });

  let loadAbort: AbortController | null = null;
  let loadSeq = 0;

  function syncDraftFromView(view: AiModelConfigView): void {
    const nextProvider: AiProvider = view.provider ?? 'openai';
    draft.provider = nextProvider;
    draft.base_url = view.base_url ?? AI_PROVIDER_PRESETS[nextProvider].default_base_url;
    draft.model = view.model ?? AI_PROVIDER_PRESETS[nextProvider].default_model;
    draft.api_key = '';
    touched.base_url = false;
    touched.model = false;
    touched.api_key = false;
    submitError.value = null;
  }

  const destinationChanged = computed(() =>
    isAiDestinationChanged(savedConfig.value, draft.provider, draft.base_url),
  );

  const requiresApiKey = computed(
    () => !savedConfig.value.configured || destinationChanged.value,
  );

  const baseUrlInspection = computed(() => inspectAiBaseUrl(draft.base_url));
  const baseUrlWarning = computed(() => baseUrlInspection.value.warning);
  const endpointPreview = computed(() => previewAiEndpointUrl(draft.provider, draft.base_url));

  const allFieldErrors = computed(() => validateAiModelConfigDraft(draft, savedConfig.value));

  /** 仅展示已交互（blur）或已提交字段的校验错误，避免输入中途过早报错 */
  const visibleFieldErrors = computed<AiModelConfigFieldErrors>(() => {
    const all = allFieldErrors.value;
    const out: AiModelConfigFieldErrors = {};
    if (touched.base_url && all.base_url) out.base_url = all.base_url;
    if (touched.model && all.model) out.model = all.model;
    if (touched.api_key && all.api_key) out.api_key = all.api_key;
    return out;
  });

  async function load(): Promise<AiModelConfigView | null> {
    loadAbort?.abort();
    const controller = new AbortController();
    loadAbort = controller;
    const seq = ++loadSeq;

    loading.value = true;
    loadError.value = null;
    submitError.value = null;

    try {
      const view = await client.getInsightsAiConfig(controller.signal);
      if (seq !== loadSeq) return null;
      savedConfig.value = view;
      syncDraftFromView(view);
      return view;
    } catch (err) {
      if (seq !== loadSeq || isAbortError(err)) return null;
      loadError.value = err instanceof Error ? err.message : '读取模型配置失败';
      return null;
    } finally {
      if (seq === loadSeq) {
        loading.value = false;
      }
    }
  }

  function selectProvider(nextProvider: AiProvider): void {
    const prevProvider = draft.provider;
    if (prevProvider === nextProvider) return;
    const shouldReplaceWithPreset =
      !draft.base_url.trim() ||
      isKnownPresetOrExampleValue(prevProvider, draft.base_url, draft.model);
    draft.provider = nextProvider;
    if (shouldReplaceWithPreset) {
      draft.base_url = AI_PROVIDER_PRESETS[nextProvider].default_base_url;
      draft.model = AI_PROVIDER_PRESETS[nextProvider].default_model;
    }
    submitError.value = null;
  }

  function applyExample(example: AiBaseUrlExample): void {
    draft.provider = example.provider;
    draft.base_url = example.base_url;
    draft.model = example.model;
    touched.base_url = false;
    touched.model = false;
    submitError.value = null;
  }

  function markTouched(field: AiModelConfigField): void {
    touched[field] = true;
  }

  function clearErrorOnInput(field: AiModelConfigField): void {
    submitError.value = null;
    if (touched[field] && !allFieldErrors.value[field]) {
      touched[field] = false;
    }
  }

  async function save(): Promise<AiModelConfigView | null> {
    if (saving.value || clearing.value) return null;
    touched.base_url = true;
    touched.model = true;
    touched.api_key = true;
    submitError.value = null;

    const errors = allFieldErrors.value;
    if (Object.keys(errors).length > 0) {
      return null;
    }

    const trimmedKey = draft.api_key.trim();
    const payload: AiModelConfigSaveInput = {
      provider: draft.provider,
      base_url: draft.base_url.trim(),
      model: draft.model.trim(),
      ...(trimmedKey ? { api_key: trimmedKey } : {}),
    };

    saving.value = true;
    try {
      const view = await client.saveInsightsAiConfig(payload);
      savedConfig.value = view;
      syncDraftFromView(view);
      return view;
    } catch (err) {
      submitError.value = err instanceof Error ? err.message : '保存模型配置失败';
      return null;
    } finally {
      saving.value = false;
    }
  }

  async function clear(): Promise<AiModelConfigView | null> {
    if (clearing.value || saving.value) return null;
    submitError.value = null;
    clearing.value = true;
    try {
      const view = await client.deleteInsightsAiConfig();
      savedConfig.value = view;
      syncDraftFromView(view);
      return view;
    } catch (err) {
      submitError.value = err instanceof Error ? err.message : '清除模型配置失败';
      return null;
    } finally {
      clearing.value = false;
    }
  }

  function clearSensitiveDraft(): void {
    draft.api_key = '';
  }

  function dispose(): void {
    loadAbort?.abort();
    clearSensitiveDraft();
  }

  return {
    savedConfig,
    draft,
    touched,
    loading,
    loadError,
    saving,
    clearing,
    submitError,
    destinationChanged,
    requiresApiKey,
    baseUrlWarning,
    endpointPreview,
    allFieldErrors,
    visibleFieldErrors,
    load,
    selectProvider,
    applyExample,
    markTouched,
    clearErrorOnInput,
    save,
    clear,
    clearSensitiveDraft,
    dispose,
  };
}
