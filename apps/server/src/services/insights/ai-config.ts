import { randomUUID } from 'node:crypto';
import {
  AI_API_KEY_MASK,
  AI_PROVIDER_PRESETS,
  aiProviderSchema,
  emptyAiModelConfigView,
  type AiModelConfigSaveInput,
  type AiModelConfigView,
  type AiProvider,
} from '@dashboard/shared';
import type { Db } from '../../db';
import { nowIso } from '../../dates';
import { AppError } from '../../errors';
import { createModelWeeklyAiChannel } from './ai-channel';
import { AiSecretError, decryptAiApiKey, encryptAiApiKey } from './ai-crypto';
import {
  AiDestinationError,
  createAiSecurityPolicy,
  normalizeAiBaseUrl,
  type AiSecurityPolicy,
  type NormalizedAiBaseUrl,
} from './ai-url';
import type { WeeklyAiChannel } from './weekly-report';

interface AiModelConfigRow {
  id: string;
  user_id: string;
  provider: string;
  base_url: string;
  model: string;
  api_key_ciphertext: string;
  created_at: string;
  updated_at: string;
}

async function findAiModelConfig(db: Db, userId: string): Promise<AiModelConfigRow | undefined> {
  return db
    .prepare<AiModelConfigRow>('SELECT * FROM ai_model_configs WHERE user_id = ?')
    .get(userId);
}

function parseProvider(value: string): AiProvider | null {
  const parsed = aiProviderSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function toView(row: AiModelConfigRow | undefined): AiModelConfigView {
  if (!row) return emptyAiModelConfigView();
  const provider = parseProvider(row.provider);
  if (!provider) return emptyAiModelConfigView();
  return {
    configured: true,
    provider,
    provider_label: AI_PROVIDER_PRESETS[provider].label,
    base_url: row.base_url,
    model: row.model,
    api_key_configured: true,
    api_key_mask: AI_API_KEY_MASK,
    updated_at: row.updated_at,
  };
}

/** 读取当前用户的模型配置视图：只返回掩码与基本信息，绝不回传 API Key 明文或片段 */
export async function getAiModelConfigView(db: Db, userId: string): Promise<AiModelConfigView> {
  return toView(await findAiModelConfig(db, userId));
}

export interface SaveAiModelConfigOptions {
  db: Db;
  userId: string;
  input: AiModelConfigSaveInput;
  env?: NodeJS.ProcessEnv;
  policy?: AiSecurityPolicy;
}

/**
 * 保存（新建或更新）当前用户的模型配置：
 * - 地址先按安全策略规范化与校验，落库统一使用规范化后的 Base URL
 * - 首次保存必须填写 API Key；修改协议或地址也必须重新填写，旧 Key 绝不会发往新地址
 * - 协议与地址不变时可只改模型 ID 并沿用已保存密文
 * - 任何保存都会清除当前用户的周报建议缓存，避免配置变更后错误复用旧结果
 */
export async function saveAiModelConfig(options: SaveAiModelConfigOptions): Promise<AiModelConfigView> {
  const { db, userId, input } = options;
  const env = options.env ?? process.env;
  const policy = options.policy ?? createAiSecurityPolicy(env);

  let normalized: NormalizedAiBaseUrl;
  try {
    normalized = normalizeAiBaseUrl(input.base_url, policy);
  } catch (error) {
    const message = error instanceof AiDestinationError ? error.message : '模型服务地址无效';
    throw AppError.badRequest(`模型服务地址不符合要求：${message}`);
  }

  const existing = await findAiModelConfig(db, userId);
  const existingProvider = existing ? parseProvider(existing.provider) : null;
  const existingUsable = existing !== undefined && existingProvider !== null;
  const incomingKey = input.api_key?.trim() || null;
  const destinationUnchanged =
    existingUsable &&
    existing!.provider === input.provider &&
    existing!.base_url === normalized.baseUrl;

  let ciphertext: string;
  try {
    if (incomingKey) {
      ciphertext = await encryptAiApiKey(incomingKey, env);
    } else if (!existingUsable) {
      throw AppError.badRequest('首次保存需要填写 API Key');
    } else if (destinationUnchanged) {
      // 复用已保存密文前先验证部署密钥可解密，避免把不可用配置当作保存成功
      ciphertext = existing!.api_key_ciphertext;
      await decryptAiApiKey(ciphertext, env);
    } else {
      throw AppError.badRequest('修改模型协议或地址后需要重新填写 API Key（旧 Key 不会发送到新地址）');
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof AiSecretError) {
      throw AppError.serviceUnavailable(error.message);
    }
    throw error;
  }

  const now = nowIso();
  await db.transaction(async (tx) => {
    if (existing) {
      await tx
        .prepare(
          `UPDATE ai_model_configs
             SET provider = ?, base_url = ?, model = ?, api_key_ciphertext = ?, updated_at = ?
           WHERE user_id = ?`,
        )
        .run(input.provider, normalized.baseUrl, input.model, ciphertext, now, userId);
    } else {
      await tx
        .prepare(
          `INSERT INTO ai_model_configs
             (id, user_id, provider, base_url, model, api_key_ciphertext, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), userId, input.provider, normalized.baseUrl, input.model, ciphertext, now, now);
    }
    await tx.prepare('DELETE FROM weekly_reports WHERE user_id = ?').run(userId);
  });

  return {
    configured: true,
    provider: input.provider,
    provider_label: AI_PROVIDER_PRESETS[input.provider].label,
    base_url: normalized.baseUrl,
    model: input.model,
    api_key_configured: true,
    api_key_mask: AI_API_KEY_MASK,
    updated_at: now,
  };
}

/** 清除当前用户的模型配置与周报建议缓存，幂等 */
export async function clearAiModelConfig(db: Db, userId: string): Promise<AiModelConfigView> {
  await db.transaction(async (tx) => {
    await tx.prepare('DELETE FROM ai_model_configs WHERE user_id = ?').run(userId);
    await tx.prepare('DELETE FROM weekly_reports WHERE user_id = ?').run(userId);
  });
  return emptyAiModelConfigView();
}

export interface WeeklyAiChannelResolverOptions {
  db: Db;
  env?: NodeJS.ProcessEnv;
  policy?: AiSecurityPolicy;
  timeoutMs?: number;
}

/**
 * 按受信用户标识解析周报 AI 通道：仅当该用户已保存模型配置时返回通道，
 * 配置按用户隔离；每次调用都会重新读取数据库，配置变更后立即生效。
 */
export function createWeeklyAiChannelResolver(
  options: WeeklyAiChannelResolverOptions,
): (userId: string) => Promise<WeeklyAiChannel | null> {
  const { db } = options;
  const env = options.env ?? process.env;
  const policy = options.policy ?? createAiSecurityPolicy(env);
  return async (userId: string): Promise<WeeklyAiChannel | null> => {
    const row = await findAiModelConfig(db, userId);
    if (!row) return null;
    const provider = parseProvider(row.provider);
    if (!provider) return null;
    return createModelWeeklyAiChannel({
      config: {
        provider,
        baseUrl: row.base_url,
        model: row.model,
        apiKeyCiphertext: row.api_key_ciphertext,
      },
      env,
      policy,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
  };
}
