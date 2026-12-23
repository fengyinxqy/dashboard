import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { Db } from './index';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOTS = 7;
const SNAPSHOT_RE = /^dashboard-.*\.db$/;

function sqlString(value: string): string {
  return `'${value.replace(/\\/g, '/').replace(/'/g, "''")}'`;
}

function snapshotStamp(now = new Date()): string {
  return now.toISOString().replace(/[^0-9]/g, '');
}

export function listSnapshots(backupDir: string): { file: string; mtimeMs: number }[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((file) => SNAPSHOT_RE.test(file))
    .map((file) => {
      const full = path.join(backupDir, file);
      return { file: full, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function pruneSnapshots(backupDir: string): void {
  const snapshots = listSnapshots(backupDir);
  for (const stale of snapshots.slice(MAX_SNAPSHOTS)) {
    try {
      unlinkSync(stale.file);
    } catch {
      // 清理失败不影响主流程
    }
  }
}

export function createSnapshot(db: Db, dataDir: string, label?: string): string {
  const backupDir = path.join(dataDir, 'backups');
  mkdirSync(backupDir, { recursive: true });
  const name = `dashboard-${label ? `${label}-` : ''}${snapshotStamp(new Date())}.db`;
  const target = path.join(backupDir, name);
  db.exec(`VACUUM INTO ${sqlString(target)}`);
  pruneSnapshots(backupDir);
  return target;
}

export function ensureDailyBackup(db: Db, dataDir: string): string | null {
  const backupDir = path.join(dataDir, 'backups');
  const snapshots = listSnapshots(backupDir);
  const latest = snapshots[0];
  if (latest && Date.now() - latest.mtimeMs < DAY_MS) return null;
  return createSnapshot(db, dataDir);
}
