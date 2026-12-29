import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { createSnapshot } from '../src/db/backup';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const restoreScriptPath = path.join(repoRoot, 'scripts', 'restore.mjs');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dashboard-restore-test-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runRestoreCli(args: string[]) {
  return spawnSync(process.execPath, [restoreScriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/restore.mjs SQLite 快照恢复工具', () => {
  it('只读校验合法快照并恢复到新目录 dashboard.db，且不修改源快照', async () => {
    const workDir = makeTempDir();
    const sourceDataDir = path.join(workDir, 'source-data');
    mkdirSync(sourceDataDir, { recursive: true });

    const sourceDbPath = path.join(sourceDataDir, 'dashboard.db');
    const db = await openDb(sourceDbPath);
    const now = '2026-12-29T04:00:00.000Z';
    await db
      .prepare(
        `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 'todo', 'high', 1, '2026-12-29', 0, ?, ?)`,
      )
      .run('task-restore-1', '核验恢复任务', '来自快照', now, now);
    await db
      .prepare(
        `INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at)
         VALUES (?, ?, ?, 1, 0, ?, ?)`,
      )
      .run('note-restore-1', '恢复便签', '保留正文', now, now);

    const snapshotPath = await createSnapshot(db, sourceDataDir, 'verify');
    await db.close();

    expect(snapshotPath).toBeTruthy();
    const beforeBytes = readFileSync(snapshotPath!);
    const beforeMtimeMs = statSync(snapshotPath!).mtimeMs;

    const targetDir = path.join(workDir, 'nested', 'restored-data');
    const result = runRestoreCli([snapshotPath!, targetDir]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('SQLite 快照校验并恢复成功');
    expect(result.stdout).toContain('tasks=1');
    expect(result.stdout).toContain('notes=1');

    // 源快照严格只读，未产生任何写入或旁路文件
    expect(readFileSync(snapshotPath!).equals(beforeBytes)).toBe(true);
    expect(statSync(snapshotPath!).mtimeMs).toBe(beforeMtimeMs);
    expect(existsSync(`${snapshotPath!}-wal`)).toBe(false);
    expect(existsSync(`${snapshotPath!}-shm`)).toBe(false);

    // 目标目录生成 dashboard.db 且可被应用层 openDb 正常打开读取
    const restoredDbPath = path.join(targetDir, 'dashboard.db');
    expect(existsSync(restoredDbPath)).toBe(true);

    const restoredDb = await openDb(restoredDbPath);
    try {
      const task = await restoredDb
        .prepare<{ title: string }>('SELECT title FROM tasks WHERE id = ?')
        .get('task-restore-1');
      const note = await restoredDb
        .prepare<{ content: string }>('SELECT content FROM notes WHERE id = ?')
        .get('note-restore-1');
      expect(task?.title).toBe('核验恢复任务');
      expect(note?.content).toBe('保留正文');
    } finally {
      await restoredDb.close();
    }
  });

  it('禁止覆盖已存在的目标目录或文件，且原内容保持不变', async () => {
    const workDir = makeTempDir();
    const sourceDataDir = path.join(workDir, 'source-data');
    mkdirSync(sourceDataDir, { recursive: true });
    const db = await openDb(path.join(sourceDataDir, 'dashboard.db'));
    const snapshotPath = await createSnapshot(db, sourceDataDir, 'no-overwrite');
    await db.close();

    // 1. 已存在的目录（含原有 dashboard.db）
    const existingDir = path.join(workDir, 'existing-dir');
    mkdirSync(existingDir, { recursive: true });
    const sentinelFile = path.join(existingDir, 'dashboard.db');
    writeFileSync(sentinelFile, 'keep-existing-db', 'utf8');

    const dirRes = runRestoreCli([snapshotPath!, existingDir]);
    expect(dirRes.status).not.toBe(0);
    expect(dirRes.stderr).toContain('禁止覆盖');
    expect(readFileSync(sentinelFile, 'utf8')).toBe('keep-existing-db');

    // 2. 已存在的普通文件
    const existingFile = path.join(workDir, 'existing-file');
    writeFileSync(existingFile, 'keep-existing-file', 'utf8');

    const fileRes = runRestoreCli([snapshotPath!, existingFile]);
    expect(fileRes.status).not.toBe(0);
    expect(fileRes.stderr).toContain('禁止覆盖');
    expect(readFileSync(existingFile, 'utf8')).toBe('keep-existing-file');
  });

  it('拒绝损坏或非 SQLite 文件，且不残留目标目录', () => {
    const workDir = makeTempDir();
    const badFile = path.join(workDir, 'corrupt.db');
    writeFileSync(badFile, 'not a sqlite database', 'utf8');

    const targetDir = path.join(workDir, 'should-not-exist');
    const result = runRestoreCli([badFile, targetDir]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('不是有效的 SQLite 3 数据库');
    expect(existsSync(targetDir)).toBe(false);
  });

  it('拒绝损坏页数据的 SQLite 文件（integrity_check 失败），且不残留目标目录', async () => {
    const workDir = makeTempDir();
    const sourceDataDir = path.join(workDir, 'source-data');
    mkdirSync(sourceDataDir, { recursive: true });
    const db = await openDb(path.join(sourceDataDir, 'dashboard.db'));
    const snapshotPath = await createSnapshot(db, sourceDataDir, 'corrupt-page');
    await db.close();

    // 保留 SQLite 头部，破坏后续页面字节以触发 integrity_check 失败
    const raw = Buffer.from(readFileSync(snapshotPath!));
    for (let i = 4096; i < Math.min(raw.length, 8192); i += 1) {
      raw[i] = 0xff;
    }
    const corruptedPath = path.join(workDir, 'corrupted-pages.db');
    writeFileSync(corruptedPath, raw);

    const targetDir = path.join(workDir, 'corrupt-target');
    const result = runRestoreCli([corruptedPath, targetDir]);

    expect(result.status).not.toBe(0);
    expect(existsSync(targetDir)).toBe(false);
  });

  it('拒绝缺少工作台核心表的合法 SQLite 文件，且不创建目标目录', () => {
    const workDir = makeTempDir();
    const foreignDbPath = path.join(workDir, 'other-app.db');
    const foreignDb = new DatabaseSync(foreignDbPath);
    foreignDb.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY, name TEXT);');
    foreignDb.close();

    const targetDir = path.join(workDir, 'foreign-target');
    const result = runRestoreCli([foreignDbPath, targetDir]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('缺少工作台核心表');
    expect(existsSync(targetDir)).toBe(false);
  });

  it('拒绝带有未合并 -wal 的主库文件，避免复制不完整的 WAL 状态', async () => {
    const workDir = makeTempDir();
    const liveDir = path.join(workDir, 'live-data');
    mkdirSync(liveDir, { recursive: true });
    const liveDbPath = path.join(liveDir, 'dashboard.db');
    const db = await openDb(liveDbPath);
    try {
      const now = '2026-12-29T04:00:00.000Z';
      await db
        .prepare(
          `INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at)
           VALUES (?, ?, ?, 0, 0, ?, ?)`,
        )
        .run('note-wal-1', 'WAL', 'in-wal', now, now);

      const targetDir = path.join(workDir, 'wal-target');
      const result = runRestoreCli([liveDbPath, targetDir]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('未合并的 WAL 文件');
      expect(existsSync(targetDir)).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('缺少参数或快照不存在时报错退出', () => {
    const missingArgs = runRestoreCli([]);
    expect(missingArgs.status).not.toBe(0);
    expect(missingArgs.stderr).toContain('需要提供两个参数');

    const workDir = makeTempDir();
    const missingSnap = runRestoreCli([
      path.join(workDir, 'does-not-exist.db'),
      path.join(workDir, 'out'),
    ]);
    expect(missingSnap.status).not.toBe(0);
    expect(missingSnap.stderr).toContain('找不到快照文件');
  });
});
