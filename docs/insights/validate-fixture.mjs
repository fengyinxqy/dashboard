#!/usr/bin/env node
/**
 * ARIE-40 样例账本 schema 校验与覆盖审计查询执行器。
 *
 * 做三件事：
 * 1. 在内存 SQLite 中执行真实迁移 001_init / 004_task_source_event / 007_v11_daily_planning_ai；
 * 2. 把 docs/insights/sample-ledger.json 的行按真实列插入（校验 fixture 字段与 schema 一致）；
 * 3. 执行 docs/insights/coverage-audit.sql 的全部命名查询并输出结果。
 *
 * 用法：node docs/insights/validate-fixture.mjs [--json] [--ledger <path>] [--sql <path>]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// ---------- CLI ----------
const cliArgs = process.argv.slice(2);
function flagValue(flag) {
  const index = cliArgs.indexOf(flag);
  if (index < 0) return undefined;
  const value = cliArgs[index + 1];
  if (value === undefined) throw new Error(`缺少参数值：${flag}`);
  return value;
}
const asJson = cliArgs.includes('--json');
const ledgerPath = flagValue('--ledger') ?? fileURLToPath(new URL('./sample-ledger.json', import.meta.url));
const sqlPath = flagValue('--sql') ?? fileURLToPath(new URL('./coverage-audit.sql', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../../apps/server/src/migrations/', import.meta.url));
const MIGRATIONS = ['001_init.sql', '004_task_source_event.sql', '007_v11_daily_planning_ai.sql'];
const INSERT_ORDER = [
  'tasks',
  'events',
  'habits',
  'habit_checkins',
  'focus_sessions',
  'daily_plans',
  'daily_task_snapshots',
  'daily_plan_carryovers',
  'daily_reviews',
  'schedule_suggestions',
  'ai_delegations',
  'ai_delegation_feedback',
];
const JSON_COLUMNS = new Set([
  'focus_task_ids',
  'intervals',
  'task_snapshot',
  'snapshot_json',
  'items_json',
  'unscheduled_json',
  'created_events_json',
  'result_refs',
]);

const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
const tables = ledger.tables ?? {};
const errors = [];
const unknownColumns = [];

function toDbValue(value, column) {
  if (value === undefined || value === null) return null;
  if (JSON_COLUMNS.has(column) && typeof value !== 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function parseSqlFile(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^--\s*name:\s*([A-Za-z0-9_]+)\s*$/.exec(line.trim());
    if (match) {
      if (current) blocks.push(current);
      current = { name: match[1], lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) blocks.push(current);
  return blocks.map((block) => ({
    name: block.name,
    sql: block.lines.join('\n').trim().replace(/;\s*$/, ''),
  }));
}

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON;');

// 1. 真实迁移
const appliedMigrations = [];
for (const file of MIGRATIONS) {
  const sql = readFileSync(`${migrationsDir}${file}`, 'utf8');
  try {
    db.exec(sql);
    appliedMigrations.push(file);
  } catch (error) {
    errors.push(`迁移执行失败 ${file}: ${error.message}`);
  }
}

// 2. 列校验 + 插入 fixture
const columnInfo = new Map();
const schemaTables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((row) => row.name);
for (const table of INSERT_ORDER) {
  if (!schemaTables.includes(table)) {
    errors.push(`缺少表：${table}`);
    continue;
  }
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => ({
    name: row.name,
    type: row.type,
    notnull: row.notnull,
    pk: row.pk,
  }));
  columnInfo.set(table, columns);
  const columnSet = new Set(columns.map((column) => column.name));
  for (const row of tables[table] ?? []) {
    for (const key of Object.keys(row)) {
      if (!columnSet.has(key)) unknownColumns.push(`${table}.${key}`);
    }
  }
}

const expectedCounts = {};
const insertedCounts = {};
if (unknownColumns.length === 0 && errors.length === 0) {
  db.exec('BEGIN');
  try {
    for (const table of INSERT_ORDER) {
      const tableColumns = columnInfo.get(table) ?? [];
      const columnSet = new Set(tableColumns.map((column) => column.name));
      const rows = tables[table] ?? [];
      expectedCounts[table] = rows.length;
      for (const row of rows) {
        // 只插入 fixture 提供的列；schema 级 NOT NULL / CHECK / FK 由 SQLite 校验
        const keys = Object.keys(row).filter((key) => columnSet.has(key));
        if (keys.length === 0) {
          errors.push(`表 ${table} 的 fixture 行没有可用列`);
          continue;
        }
        const sql = `INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys
          .map(() => '?')
          .join(', ')})`;
        db.prepare(sql).run(...keys.map((key) => toDbValue(row[key], key)));
      }
      insertedCounts[table] = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    errors.push(`fixture 插入失败: ${error.message}`);
  }
}

// 3. 执行审计 SQL
const queryResults = {};
const parseErrors = [];
const sqlText = readFileSync(sqlPath, 'utf8');
for (const block of parseSqlFile(sqlText)) {
  try {
    const rows = db.prepare(block.sql).all().map((row) => ({ ...row }));
    queryResults[block.name] = rows;
  } catch (error) {
    parseErrors.push(`查询 ${block.name} 执行失败: ${error.message}`);
    queryResults[block.name] = null;
  }
}

const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all().map((row) => ({ ...row }));
const integrityRows = db.prepare('PRAGMA integrity_check').all().map((row) => ({ ...row }));
const integrityOk =
  integrityRows.length === 1 && Object.values(integrityRows[0])[0] === 'ok';

const countMismatches = [];
for (const table of INSERT_ORDER) {
  const expected = expectedCounts[table] ?? (tables[table] ?? []).length;
  const actual = insertedCounts[table] ?? 0;
  if (expected !== actual) countMismatches.push({ table, expected, actual });
}

const ok =
  errors.length === 0 &&
  parseErrors.length === 0 &&
  unknownColumns.length === 0 &&
  foreignKeyViolations.length === 0 &&
  integrityOk &&
  countMismatches.length === 0;

const result = {
  ok,
  fixture: {
    ledger: ledgerPath,
    meta: ledger.meta ?? null,
    expected_row_counts: Object.fromEntries(INSERT_ORDER.map((table) => [table, (tables[table] ?? []).length])),
    inserted_row_counts: insertedCounts,
    mismatches: countMismatches,
  },
  schema: {
    migrations: appliedMigrations,
    tables: schemaTables,
    columns: queryResults.schema_tables_columns ?? null,
    audit_tables_present: queryResults.audit_tables_present ?? null,
  },
  integrity: {
    foreign_key_violations: foreignKeyViolations,
    integrity_check: integrityRows,
  },
  errors: [...errors, ...parseErrors],
  unknown_columns: unknownColumns,
  queries: queryResults,
};

if (asJson) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  printHuman(result);
}
if (!ok) process.exitCode = 1;

function printHuman(r) {
  const lines = [];
  lines.push(`ARIE-40 样例账本校验: ${r.ok ? 'PASS' : 'FAIL'}`);
  lines.push(`已执行迁移: ${r.schema.migrations.join(', ')}`);
  lines.push(`审计表存在性（应为空）: ${JSON.stringify(r.schema.audit_tables_present)}`);
  lines.push(`fixture 行数: ${JSON.stringify(r.fixture.inserted_row_counts)}`);
  lines.push(`外键违规: ${r.integrity.foreign_key_violations.length}; integrity_check: ${JSON.stringify(r.integrity.integrity_check)}`);
  if (r.errors.length) lines.push(`错误: ${r.errors.join(' | ')}`);
  if (r.unknown_columns.length) lines.push(`fixture 未知列: ${r.unknown_columns.join(', ')}`);
  for (const [name, rows] of Object.entries(r.queries)) {
    if (rows === null) lines.push(`  [${name}] ERROR`);
    else if (name === 'schema_tables_columns') lines.push(`  [${name}] ${rows.length} columns`);
    else lines.push(`  [${name}] rows=${rows.length}${rows.length ? ` ${JSON.stringify(rows[0])}` : ''}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}
