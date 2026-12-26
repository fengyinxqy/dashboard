import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { checkpointAndClose, openConfiguredDb } from './db';
import { ensureDailyBackup } from './db/backup';
import { createMulticaDispatcher } from './services/multica-dispatcher';
import { createWeeklyAiChannelResolver } from './services/insights/ai-config';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(repoRoot, 'data');
const staticDir = path.join(repoRoot, 'apps', 'web', 'dist');
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';

const db = await openConfiguredDb(path.join(dataDir, 'dashboard.db'), process.env.DATABASE_URL);
const snapshot = await ensureDailyBackup(db, dataDir);

const app = buildApp({
  db,
  dataDir,
  staticDir,
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  dispatcher: createMulticaDispatcher({ searchDir: repoRoot, workDir: dataDir }),
  weeklyAiChannelResolver: createWeeklyAiChannelResolver({ db }),
});

if (snapshot) app.log.info({ snapshot }, 'created daily snapshot');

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
