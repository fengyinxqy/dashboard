import { existsSync } from 'node:fs';
import path from 'node:path';
import { AI_CONFIG_ENCRYPTION_ENV, AI_CONFIG_MIN_SECRET_LENGTH } from '@dashboard/shared';

/** 本地环境变量文件，按优先级从高到低；进程环境变量始终高于两者 */
export const LOCAL_ENV_FILES = ['.env.local', '.env'] as const;

/**
 * 加载仓库根目录下的本地环境变量文件（仅本地启动入口调用）。
 * process.loadEnvFile 不会覆盖已存在的 process.env，因此按 .env.local -> .env 顺序加载后，
 * 优先级为：进程环境变量 > .env.local > .env。
 * 返回实际加载的文件名（相对 repoRoot），用于启动日志；不存在时静默跳过。
 */
export function loadLocalEnvFiles(repoRoot: string): string[] {
  const loaded: string[] = [];
  for (const fileName of LOCAL_ENV_FILES) {
    const filePath = path.join(repoRoot, fileName);
    if (!existsSync(filePath)) continue;
    process.loadEnvFile(filePath);
    loaded.push(fileName);
  }
  return loaded;
}

export type AiEncryptionKeyStatus = 'configured' | 'missing' | 'too_short';

/** 仅检查是否具备可用的加密密钥（不返回、不记录密钥值），用于启动时给出明确提示 */
export function checkAiEncryptionKey(
  env: NodeJS.ProcessEnv = process.env,
): { configured: boolean; status: AiEncryptionKeyStatus } {
  const length = (env[AI_CONFIG_ENCRYPTION_ENV] ?? '').trim().length;
  if (length === 0) return { configured: false, status: 'missing' };
  if (length < AI_CONFIG_MIN_SECRET_LENGTH) return { configured: false, status: 'too_short' };
  return { configured: true, status: 'configured' };
}

export function aiEncryptionKeyHint(status: AiEncryptionKeyStatus): string {
  const base = `请在仓库根目录 .env 中配置 ${AI_CONFIG_ENCRYPTION_ENV}（至少 ${AI_CONFIG_MIN_SECRET_LENGTH} 个字符，密钥值不要提交到仓库）后重启服务，见 README「本地环境变量」`;
  return status === 'too_short'
    ? `${AI_CONFIG_ENCRYPTION_ENV} 长度不足（至少 ${AI_CONFIG_MIN_SECRET_LENGTH} 个字符）；${base}`
    : base;
}
