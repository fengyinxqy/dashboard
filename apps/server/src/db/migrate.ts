import { existsSync, readFileSync } from 'node:fs';
import { nowIso } from '../dates';
import { syncLegacyFeatureRequests } from '../services/legacy-feature-requests';
import { seedDefaultQuickLinks } from './default-links';
import { withTransaction, type Db } from './types';

type Migration =
  | { version: number; file: string }
  | { version: number; run: (db: Db) => Promise<void> };

const MIGRATIONS: Migration[] = [
  { version: 1, file: '001_init.sql' },
  { version: 2, file: '002_feature_requests.sql' },
  { version: 3, file: '003_feature_request_attachments.sql' },
  { version: 4, file: '004_task_source_event.sql' },
  { version: 5, run: seedDefaultQuickLinks },
  { version: 6, file: '005_feature_request_attachment_data.sql' },
  { version: 7, file: '007_v11_daily_planning_ai.sql' },
  { version: 8, file: '008_v12_weekly_reports.sql' },
  { version: 9, file: '009_v12_ai_model_config.sql' },
  { version: 10, file: '010_ai_delegation_attachments.sql' },
  {
    version: 11,
    run: async (db) => {
      await syncLegacyFeatureRequests(db);
    },
  },
  {
    // 修复并发同步覆写已归档记录产生的脏数据：archived_at 非空但 status 被改回活跃状态
    version: 12,
    run: async (db) => {
      await db.exec(
        "UPDATE ai_delegations SET status = 'archived' WHERE archived_at IS NOT NULL AND status <> 'archived'",
      );
    },
  },
  { version: 13, file: '011_v14_goals_weekly_plans.sql' },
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

/** 将 SQLite 迁移 DDL 调整为 PostgreSQL 可执行形式（其余语法两者通用） */
export function toPostgresDdl(sql: string): string {
  return sql
    .replace(/\)\s*WITHOUT\s+ROWID\s*;/gi, ');')
    .replace(/\bBLOB\b/gi, 'BYTEA')
    .replace(/\bREAL\b/gi, 'DOUBLE PRECISION')
    .replace(
      /\bALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS\b)/gi,
      'ALTER TABLE $1 ADD COLUMN IF NOT EXISTS ',
    );
}

async function applySqliteMigrations(db: Db, targetVersion?: number): Promise<void> {
  const row = await db.prepare<{ user_version: number }>('PRAGMA user_version').get();
  let current = row?.user_version ?? 0;

  for (const migration of MIGRATIONS) {
    if (targetVersion !== undefined && migration.version > targetVersion) break;
    if (migration.version <= current) continue;
    await withTransaction(db, async (tx) => {
      if ('file' in migration) {
        await tx.exec(readMigrationSql(migration.file));
      } else {
        await migration.run(tx);
      }
      await tx.exec(`PRAGMA user_version = ${migration.version}`);
    });
    current = migration.version;
  }
}

async function applyPostgresMigrations(db: Db, targetVersion?: number): Promise<void> {
  await db.transaction(async (tx) => {
    // 多实例冷启动可能并发迁移，用事务级咨询锁串行化
    await tx.exec("SELECT pg_advisory_xact_lock(hashtext('dashboard_schema_migrations'))");
    await tx.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      )`,
    );
    const appliedRows = await tx
      .prepare<{ version: number }>('SELECT version FROM schema_migrations')
      .all();
    const applied = new Set(appliedRows.map((item) => item.version));

    for (const migration of MIGRATIONS) {
      if (targetVersion !== undefined && migration.version > targetVersion) break;
      if (applied.has(migration.version)) continue;
      if ('file' in migration) {
        await tx.exec(toPostgresDdl(readMigrationSql(migration.file)));
      } else {
        await migration.run(tx);
      }
      await tx
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(migration.version, nowIso());
    }
  });
}

export async function runMigrations(db: Db, targetVersion?: number): Promise<void> {
  if (db.dialect === 'postgres') {
    await applyPostgresMigrations(db, targetVersion);
    return;
  }
  await applySqliteMigrations(db, targetVersion);
}
