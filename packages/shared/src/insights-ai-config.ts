import { z } from 'zod';

/** 前端可选择的模型协议：OpenAI Chat Completions 或 Anthropic Messages */
export const AI_PROVIDERS = ['openai', 'anthropic'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** API Key 在接口与前端展示中恒为固定掩码，不回传任何明文或片段 */
export const AI_API_KEY_MASK = '••••••••';

export const AI_CONFIG_ENCRYPTION_ENV = 'AI_CONFIG_ENCRYPTION_KEY';
export const AI_CONFIG_MIN_SECRET_LENGTH = 16;
export const AI_CONFIG_BASE_URL_MAX_LENGTH = 500;
export const AI_CONFIG_MODEL_MAX_LENGTH = 200;
export const AI_CONFIG_API_KEY_MAX_LENGTH = 4096;

export interface AiProviderPreset {
  provider: AiProvider;
  label: string;
  /** 协议对应的上游接口格式 */
  protocol: 'openai_chat_completions' | 'anthropic_messages';
  default_base_url: string;
  default_model: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProvider, AiProviderPreset> = {
  openai: {
    provider: 'openai',
    label: 'OpenAI（Chat Completions 格式）',
    protocol: 'openai_chat_completions',
    default_base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-6.3-astra',
  },
  anthropic: {
    provider: 'anthropic',
    label: 'Anthropic（Messages 格式）',
    protocol: 'anthropic_messages',
    default_base_url: 'https://api.anthropic.com',
    default_model: 'claude-sonnet-5-6',
  },
};

export interface AiBaseUrlExample {
  label: string;
  provider: AiProvider;
  base_url: string;
  model: string;
  note: string;
}

/**
 * 官方文档核对后的填写示例（含 DeepSeek 的两种协议地址）。
 * 服务端会统一去除末尾斜杠并按协议补齐接口路径，已包含版本路径或完整端点时不会重复拼接。
 */
export const AI_BASE_URL_EXAMPLES: readonly AiBaseUrlExample[] = [
  {
    label: 'DeepSeek（OpenAI 兼容格式）',
    provider: 'openai',
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    note: '协议选 OpenAI，地址填 https://api.deepseek.com，服务端请求 /chat/completions；模型也可填 deepseek-v4-pro。',
  },
  {
    label: 'DeepSeek（Anthropic 兼容格式）',
    provider: 'anthropic',
    base_url: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash',
    note: '协议选 Anthropic，地址填 https://api.deepseek.com/anthropic，服务端请求 /anthropic/v1/messages。',
  },
  {
    label: 'OpenAI 官方',
    provider: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-6.3-astra',
    note: '地址带 /v1，服务端请求 /v1/chat/completions；末尾斜杠会自动去除。',
  },
  {
    label: 'Anthropic 官方',
    provider: 'anthropic',
    base_url: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-6',
    note: '地址不带 /v1，服务端请求 /v1/messages。',
  },
  {
    label: '本机模型（OpenAI 兼容，需服务端白名单）',
    provider: 'openai',
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'local-model',
    note: '仅当后端与模型同机且服务端配置 AI_LOCAL_MODEL_ENDPOINTS=http://127.0.0.1:11434/v1 时可用；服务端请求 /v1/chat/completions，模型 ID 填本机实际模型名。云端后端无法经 127.0.0.1 访问你的电脑。',
  },
  {
    label: '本机模型（Anthropic 兼容，需服务端白名单）',
    provider: 'anthropic',
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'local-model',
    note: '仅当后端与模型同机且服务端配置 AI_LOCAL_MODEL_ENDPOINTS=http://127.0.0.1:11434/v1 时可用；服务端请求 /v1/messages，模型 ID 填本机实际模型名。云端后端无法经 127.0.0.1 访问你的电脑。',
  },
];

export function aiProviderLabel(provider: AiProvider | null | undefined): string | null {
  if (!provider) return null;
  return AI_PROVIDER_PRESETS[provider].label;
}

export const aiProviderSchema = z.enum(AI_PROVIDERS);

const apiKeyInputSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .trim()
    .min(1, 'API Key 不能为空')
    .max(AI_CONFIG_API_KEY_MAX_LENGTH, `API Key 不能超过 ${AI_CONFIG_API_KEY_MAX_LENGTH} 个字符`)
    .refine((value) => !/[\s\u0000-\u001f\u007f]/.test(value), 'API Key 不能包含空白或控制字符')
    .optional(),
);

/**
 * 保存配置请求。`api_key` 省略（或传空字符串）表示沿用已保存的 Key；
 * 首次保存、或修改协议 / 地址时必须重新填写，旧 Key 绝不会发送到新地址。
 */
export const aiModelConfigSaveSchema = z
  .object({
    provider: aiProviderSchema,
    base_url: z
      .string()
      .trim()
      .min(1, '请填写模型服务地址')
      .max(AI_CONFIG_BASE_URL_MAX_LENGTH, `模型服务地址不能超过 ${AI_CONFIG_BASE_URL_MAX_LENGTH} 个字符`),
    model: z
      .string()
      .trim()
      .min(1, '请填写模型 ID')
      .max(AI_CONFIG_MODEL_MAX_LENGTH, `模型 ID 不能超过 ${AI_CONFIG_MODEL_MAX_LENGTH} 个字符`)
      .refine((value) => !/[\s\u0000-\u001f\u007f]/.test(value), '模型 ID 不能包含空白或控制字符'),
    api_key: apiKeyInputSchema,
  })
  .strict();
export type AiModelConfigSaveInput = z.infer<typeof aiModelConfigSaveSchema>;

/** 配置视图：只暴露掩码与基本信息，绝不包含 API Key 明文或其片段 */
export interface AiModelConfigView {
  configured: boolean;
  provider: AiProvider | null;
  provider_label: string | null;
  base_url: string | null;
  model: string | null;
  api_key_configured: boolean;
  api_key_mask: string | null;
  updated_at: string | null;
}

export function emptyAiModelConfigView(): AiModelConfigView {
  return {
    configured: false,
    provider: null,
    provider_label: null,
    base_url: null,
    model: null,
    api_key_configured: false,
    api_key_mask: null,
    updated_at: null,
  };
}
