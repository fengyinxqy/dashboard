import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { checkpointAndClose, openConfiguredDb } from './db';
import { ensureDailyBackup } from './db/backup';
import { aiEncryptionKeyHint, checkAiEncryptionKey, loadLocalEnvFiles } from './env';
import { createMulticaDispatcher } from './services/multica-dispatcher';
import { createWeeklyAiChannelResolver } from './services/insights/ai-config';
import { AI_LOCAL_MODEL_ENDPOINTS_ENV, createAiSecurityPolicy } from './services/insights/ai-url';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
// 本地启动（npm run dev / dev:server / start）先从仓库根目录加载 .env.local/.env；
// npm workspace 的 cwd 是 apps/server，因此固定按 repoRoot 解析，避免工作目录不同导致读不到配置。
const loadedEnvFiles = loadLocalEnvFiles(repoRoot);
const aiEncryptionKey = checkAiEncryptionKey();
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(repoRoot, 'data');
const staticDir = path.join(repoRoot, 'apps', 'web', 'dist');
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';

const db = await openConfiguredDb(path.join(dataDir, 'dashboard.db'), process.env.DATABASE_URL);
const snapshot = await ensureDailyBackup(db, dataDir);
const aiSecurityPolicy = createAiSecurityPolicy(process.env);

const app = buildApp({
  db,
  dataDir,
  staticDir,
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  dispatcher: createMulticaDispatcher({ searchDir: repoRoot, workDir: dataDir }),
  aiSecurityPolicy,
  weeklyAiChannelResolver: createWeeklyAiChannelResolver({ db, policy: aiSecurityPolicy }),
});

if (snapshot) app.log.info({ snapshot }, 'created daily snapshot');
if (loadedEnvFiles.length > 0) app.log.info({ envFiles: loadedEnvFiles }, 'loaded local env files');
if (aiSecurityPolicy.localEndpoints && aiSecurityPolicy.localEndpoints.length > 0) {
  app.log.info(
    {
      localEndpoints: aiSecurityPolicy.localEndpoints.map((endpoint) => endpoint.origin),
      env: AI_LOCAL_MODEL_ENDPOINTS_ENV,
    },
    '已启用本机受限模型端点白名单（仅白名单内回环主机与端口允许 http 访问）',
  );
}
if (!aiEncryptionKey.configured) {
  app.log.warn(
    { status: aiEncryptionKey.status, hint: aiEncryptionKeyHint(aiEncryptionKey.status) },
    '未检测到可用的 AI_CONFIG_ENCRYPTION_KEY，保存周报 AI 模型配置将返回 503',
  );
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
  } finally {
    try {
      await checkpointAndClose(db);
    } catch (error) {
      app.log.error({ err: error }, 'failed to close database');
    }
    process.exit(0);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

await app.listen({ port, host });
app.log.info({ url: `http://${host}:${port}`, dataDir, dialect: db.dialect }, 'dashboard server started');
