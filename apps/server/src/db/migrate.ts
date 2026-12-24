import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Db } from './index';
import { withTransaction } from './index';

interface Migration {
  version: number;
  file: string;
}

const MIGRATIONS: Migration[] = [
  { version: 1, file: '001_init.sql' },
  { version: 2, file: '002_feature_requests.sql' },
  { version: 3, file: '003_feature_request_attachments.sql' },
  { version: 4, file: '004_task_source_event.sql' },
];

export function runMigrations(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let current = row?.user_version ?? 0;

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    const sqlPath = fileURLToPath(new URL(`../migrations/${migration.file}`, import.meta.url));
    const sql = readFileSync(sqlPath, 'utf8');
    withTransaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
    current = migration.version;
  }
}
