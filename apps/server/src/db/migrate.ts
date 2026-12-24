import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

export function runMigrations(db: Db, targetVersion?: number): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let current = row?.user_version ?? 0;

  for (const migration of MIGRATIONS) {
    if (targetVersion !== undefined && migration.version > targetVersion) break;
    if (migration.version <= current) continue;
    withTransaction(db, () => {
      if ('file' in migration) {
        const sqlPath = fileURLToPath(new URL(`../migrations/${migration.file}`, import.meta.url));
        const sql = readFileSync(sqlPath, 'utf8');
        db.exec(sql);
      } else {
        migration.run(db);
      }
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
    current = migration.version;
  }
}
