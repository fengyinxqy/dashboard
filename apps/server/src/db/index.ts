import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrate';
import { createPostgresDb } from './postgres';
import { SqliteDb } from './sqlite';
import { withTransaction, type Db } from './types';

export type { Db, DbDialect, DbRunResult, DbStatement } from './types';
export { createSqliteDb } from './sqlite';
export { withTransaction };

export async function openDb(dbPath: string): Promise<Db> {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new SqliteDb(new DatabaseSync(dbPath));
  await db.exec('PRAGMA journal_mode = WAL');
  await db.exec('PRAGMA synchronous = NORMAL');
  await db.exec('PRAGMA foreign_keys = ON');
  await db.exec('PRAGMA busy_timeout = 5000');
  await runMigrations(db);
  return db;
}

export async function openPostgresDb(connectionString: string): Promise<Db> {
  const db = createPostgresDb(connectionString);
  try {
    await runMigrations(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  return db;
}

/** 配置了 DATABASE_URL（Neon/Postgres）时走 Postgres，否则回退本地 SQLite 文件 */
export async function openConfiguredDb(dbPath: string, databaseUrl?: string | null): Promise<Db> {
  const url = databaseUrl?.trim();
  return url ? openPostgresDb(url) : openDb(dbPath);
}

export async function checkpointAndClose(db: Db): Promise<void> {
  await db.close();
}
