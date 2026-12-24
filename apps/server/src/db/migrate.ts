import { existsSync, readFileSync } from 'node:fs';
import type { Db } from './index';
import { withTransaction } from './index';
import { seedDefaultQuickLinks } from './default-links';

type Migration =
  | { version: number; file: string }
  | { version: number; run: (db: Db) => void };

const MIGRATIONS: Migration[] = [
  { version: 1, file: '001_init.sql' },
  { version: 2, file: '002_feature_requests.sql' },
  { version: 3, file: '003_feature_request_attachments.sql' },
  { version: 4, file: '004_task_source_event.sql' },
  { version: 5, run: seedDefaultQuickLinks },
];

/**
 * 迁移脚本的两种目录布局：
 * - 源码运行（tsx / vitest）：src/db -> ../migrations
 * - Vercel 打包产物：functions/api.func/index.mjs -> ./migrations（构建脚本随包拷贝）
 */
function readMigrationSql(file: string): string {
  for (const relative of [`../migrations/${file}`, `./migrations/${file}`]) {
    const url = new URL(relative, import.meta.url);
    if (existsSync(url)) return readFileSync(url, 'utf8');
  }
  throw new Error(`找不到迁移脚本：${file}`);
}

export function runMigrations(db: Db, targetVersion?: number): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let current = row?.user_version ?? 0;

  for (const migration of MIGRATIONS) {
    if (targetVersion !== undefined && migration.version > targetVersion) break;
    if (migration.version <= current) continue;
    withTransaction(db, () => {
      if ('file' in migration) {
        db.exec(readMigrationSql(migration.file));
      } else {
        migration.run(db);
      }
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
    current = migration.version;
  }
}
