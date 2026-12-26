import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { AI_CONFIG_ENCRYPTION_ENV, AI_CONFIG_MIN_SECRET_LENGTH } from '@dashboard/shared';

export type AiSecretErrorReason = 'missing_secret' | 'invalid_ciphertext';

/** API Key 加解密失败（缺少部署密钥或密文损坏），调用方不得降级为明文读写 */
export class AiSecretError extends Error {
  readonly reason: AiSecretErrorReason;

  constructor(reason: AiSecretErrorReason, message: string) {
    super(message);
    this.name = 'AiSecretError';
    this.reason = reason;
  }
}

const VERSION_PREFIX = 'v1';
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

/**
 * 读取部署级加密密钥；缺失或长度不足时直接报错（fail closed），
 * 不提供默认密钥，也不允许回退明文存储。
 */
export function resolveAiConfigSecret(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env[AI_CONFIG_ENCRYPTION_ENV] ?? '';
  if (raw.trim().length < AI_CONFIG_MIN_SECRET_LENGTH) {
    throw new AiSecretError(
      'missing_secret',
      `服务端未配置 ${AI_CONFIG_ENCRYPTION_ENV}（至少 ${AI_CONFIG_MIN_SECRET_LENGTH} 个字符），无法安全加密或解密 API Key`,
    );
  }
  return raw;
}

function deriveKey(secret: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(secret, salt, KEY_BYTES, SCRYPT_PARAMS, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * 加密 API Key：每行独立随机 salt + iv，AES-256-GCM 认证加密。
 * 存储格式：`v1:<salt_b64>:<iv_b64>:<tag_b64>:<ciphertext_b64>`。
 */
export async function encryptAiApiKey(plain: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const secret = resolveAiConfigSecret(env);
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(secret, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION_PREFIX,
    salt.toString('base64'),
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export async function decryptAiApiKey(ciphertext: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const secret = resolveAiConfigSecret(env);
  const parts = ciphertext.split(':');
  if (parts.length !== 5 || parts[0] !== VERSION_PREFIX) {
    throw new AiSecretError('invalid_ciphertext', 'API Key 密文格式无效，请重新保存 API Key');
  }
  const salt = Buffer.from(parts[1]!, 'base64');
  const iv = Buffer.from(parts[2]!, 'base64');
  const tag = Buffer.from(parts[3]!, 'base64');
  const data = Buffer.from(parts[4]!, 'base64');
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new AiSecretError('invalid_ciphertext', 'API Key 密文格式无效，请重新保存 API Key');
  }
  const key = await deriveKey(secret, salt);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    throw new AiSecretError(
      'invalid_ciphertext',
      `API Key 解密失败（${AI_CONFIG_ENCRYPTION_ENV} 可能与保存时不一致），请重新保存 API Key`,
    );
  }
}
