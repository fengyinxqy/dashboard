#!/usr/bin/env node
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const CORE_TABLES = [
  'notes',
  'note_tags',
  'tasks',
  'habits',
  'habit_checkins',
  'focus_sessions',
  'events',
  'countdowns',
  'link_groups',
  'links',
];

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');

const USAGE = `用法：npm run restore -- <快照路径> <新目录>
   或：node scripts/restore.mjs <快照路径> <新目录>

只读校验 SQLite 快照（integrity_check + 工作台核心表）并将其恢复为 <新目录>/dashboard.db。
安全约定：禁止覆盖已有目录或文件，绝不修改源快照或现有数据库。

选项：
  -h, --help  显示帮助
`;

function pathExistsOrSymlink(targetPath) {
  try {
    lstatSync(targetPath);
    return true;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

function assertSqliteHeader(filePath) {
  const buf = Buffer.alloc(SQLITE_HEADER.length);
  const fd = openSync(filePath, 'r');
  let bytesRead = 0;
  try {
    bytesRead = readSync(fd, buf, 0, SQLITE_HEADER.length, 0);
  } finally {
    closeSync(fd);
  }
  if (bytesRead < SQLITE_HEADER.length || !buf.equals(SQLITE_HEADER)) {
    throw new Error(`文件不是有效的 SQLite 3 数据库：${filePath}`);
  }
}

function runIntegrityCheck(db, label) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  const messages = rows.map((row) => String(row.integrity_check ?? '')).filter(Boolean);
  if (messages.length !== 1 || messages[0].toLowerCase() !== 'ok') {
    const detail = messages.length > 0 ? messages.slice(0, 5).join('; ') : '未知错误';
    throw new Error(`${label} SQLite integrity_check 未通过：${detail}`);
  }
}

/**
 * 以严格只读方式校验 SQLite 快照完整性与工作台核心表，不写入源快照。
 */
export function verifySnapshotReadOnly(snapshotPath) {
  const resolved = path.resolve(snapshotPath);
  if (!existsSync(resolved)) {
    throw new Error(`找不到快照文件：${resolved}`);
  }
  const stat = statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`快照路径必须是普通文件：${resolved}`);
  }

  const walPath = `${resolved}-wal`;
  if (existsSync(walPath) && statSync(walPath).size > 0) {
    throw new Error(
      `检测到未合并的 WAL 文件（${walPath}），请使用 data/backups/ 下的独立快照文件，不要直接恢复运行中的 WAL 主库`,
    );
  }

  assertSqliteHeader(resolved);

  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    runIntegrityCheck(db, '源快照');

    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    const existingTables = new Set(tableRows.map((row) => String(row.name)));
    const missingTables = CORE_TABLES.filter((table) => !existingTables.has(table));
    if (missingTables.length > 0) {
      throw new Error(`快照缺少工作台核心表：${missingTables.join(', ')}`);
    }

    const versionRow = db.prepare('PRAGMA user_version').get();
    const userVersion = Number(versionRow?.user_version ?? 0);

    const summaryTables = ['tasks', 'notes', 'events', 'habits', 'focus_sessions'];
    const counts = {};
    for (const table of summaryTables) {
      const countRow = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
      counts[table] = Number(countRow?.count ?? 0);
    }

    return {
      snapshotPath: resolved,
      sizeBytes: stat.size,
      userVersion,
      tableCount: existingTables.size,
      counts,
    };
  } finally {
    db.close();
  }
}

/**
 * 校验源快照后恢复到全新的目标目录 `<targetDir>/dashboard.db`。
 * 禁止覆盖任何已有目录或文件；恢复后对目标文件做只读完整性复核。
 */
export function restoreSnapshot(snapshotPath, targetDir) {
  const targetDirResolved = path.resolve(targetDir);
  if (pathExistsOrSymlink(targetDirResolved)) {
    throw new Error(`目标路径已存在，禁止覆盖：${targetDirResolved}`);
  }

  const verified = verifySnapshotReadOnly(snapshotPath);

  const parentDir = path.dirname(targetDirResolved);
  if (parentDir && !existsSync(parentDir)) {
    mkdirSync(parentDir, { recursive: true });
  }

  // 非递归创建最终目标目录，依赖系统级 EEXIST 防止并发覆盖已有目录
  mkdirSync(targetDirResolved);

  const restoredDbPath = path.join(targetDirResolved, 'dashboard.db');
  try {
    copyFileSync(verified.snapshotPath, restoredDbPath, fsConstants.COPYFILE_EXCL);

    // 复核恢复后的 dashboard.db 完整性
    const checkDb = new DatabaseSync(restoredDbPath, { readOnly: true });
    try {
      runIntegrityCheck(checkDb, '恢复后的目标库');
    } finally {
      checkDb.close();
    }
  } catch (err) {
    try {
      rmSync(targetDirResolved, { recursive: true, force: true });
    } catch {
      // 清理失败时不掩盖原始错误
    }
    throw err;
  }

  return {
    ...verified,
    targetDir: targetDirResolved,
    restoredDbPath,
  };
}

function parseCliArgs(argv) {
  const positional = [];
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      return { help: true, snapshotPath: null, targetDir: null };
    }
    if (arg.startsWith('-')) {
      throw new Error(`未知选项：${arg}`);
    }
    positional.push(arg);
  }
  if (positional.length !== 2) {
    throw new Error('需要提供两个参数：<快照路径> <新目录>');
  }
  return { help: false, snapshotPath: positional[0], targetDir: positional[1] };
}

function runCli(argv) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error('');
    console.error(USAGE);
    process.exit(1);
  }

  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }

  try {
    const result = restoreSnapshot(parsed.snapshotPath, parsed.targetDir);
    const { counts } = result;
    console.log('SQLite 快照校验并恢复成功：');
    console.log(`  源快照：${result.snapshotPath}`);
    console.log(`  目标库：${result.restoredDbPath}`);
    console.log(`  Schema：user_version=${result.userVersion}（共 ${result.tableCount} 张表，核心表完整）`);
    console.log(
      `  数据量：tasks=${counts.tasks}, notes=${counts.notes}, events=${counts.events}, habits=${counts.habits}, focus_sessions=${counts.focus_sessions}`,
    );
    console.log('');
    console.log('下一步（详见 docs/restore.md）：');
    console.log('  1. 停止当前运行中的工作台服务');
    console.log(`  2. 将 DATA_DIR 设为 ${result.targetDir} 后重新启动并核验数据`);
    console.log('  3. 如需回退，停服后将 DATA_DIR 改回原目录（或留空恢复默认 data/）即可');
  } catch (err) {
    console.error(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runCli(process.argv.slice(2));
}
