#!/usr/bin/env node
/**
 * ARIE-40 洞察 v1.2 指标参考实现（可复算样例）。
 *
 * 输入：docs/insights/sample-ledger.json（或 --ledger <path>）。
 * 输出：默认人类可读摘要；--json 输出结构化结果供测试与联调使用。
 *
 * 约定：
 * - 所有本地自然日按 meta.offset_minutes 固定偏移换算，不依赖宿主 TZ；
 * - 业务日期字段（YYYY-MM-DD）本身即本地自然日，不做二次换算；
 * - 时间戳字段为 UTC ISO-8601，换算为本地日期后再参与日/周聚合；
 * - 快照优先（daily_reviews.snapshot_json）为历史事实口径，live 重算用于漂移诊断；
 * - 缺失/未记录 ≠ 0；分母为 0 的比率返回 null + zero_denominator。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DAY_MS = 24 * 60 * 60 * 1000;
const HEATMAP_WEIGHTS = { task_completed: 25, habit_checkin: 20 };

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
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
const meta = ledger.meta ?? {};
const tables = ledger.tables ?? {};
if (!meta.today) throw new Error('账本 meta.today 缺失');
if (typeof meta.offset_minutes !== 'number') throw new Error('账本 meta.offset_minutes 缺失');

const OFFSET_MS = meta.offset_minutes * 60_000;
const TODAY = meta.today;

// ---------- 日期/时间工具（固定偏移，宿主 TZ 无关） ----------
function pad2(value) {
  return String(value).padStart(2, '0');
}
function dateParts(date) {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
}
function addDays(date, days) {
  const [y, m, d] = dateParts(date);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}
function daysBetween(from, to) {
  const [fy, fm, fd] = dateParts(from);
  const [ty, tm, td] = dateParts(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS);
}
function enumerateDates(start, end) {
  const out = [];
  if (!start || !end || start > end) return out;
  let cursor = start;
  while (cursor <= end) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}
function toMs(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}
function localDate(iso) {
  const ms = toMs(iso);
  if (ms === null) return null;
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
}
function localDateTime(iso) {
  const ms = toMs(iso);
  if (ms === null) return null;
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}
function localDateFromMs(ms) {
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
}
function dayStartMs(date) {
  const [y, m, d] = dateParts(date);
  return Date.UTC(y, m - 1, d) - OFFSET_MS;
}
function dayEndMs(date) {
  return dayStartMs(date) + DAY_MS;
}
function isWithinDay(iso, date) {
  const ms = toMs(iso);
  if (ms === null) return false;
  const start = dayStartMs(date);
  return ms >= start && ms < start + DAY_MS;
}
function mondayOf(date) {
  const [y, m, d] = dateParts(date);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDays(date, diff);
}
function sundayOf(date) {
  return addDays(mondayOf(date), 6);
}
function minDate(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a <= b ? a : b;
}
function maxDate(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}
function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function parseMaybeJson(value) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value ?? null;
}
function rate(numerator, denominator, digits = 1) {
  if (!denominator) {
    return { numerator, denominator, value: null, unit: 'percent', null_reason: 'zero_denominator' };
  }
  return { numerator, denominator, value: roundTo((numerator / denominator) * 100, digits), unit: 'percent' };
}
function ratioPercent(numerator, denominator, digits = 0) {
  if (!denominator) {
    return { numerator, denominator, value: null, unit: 'percent', null_reason: 'zero_denominator' };
  }
  return { numerator, denominator, value: roundTo((numerator / denominator) * 100, digits), unit: 'percent' };
}

// ---------- 表数据 ----------
const tasks = tables.tasks ?? [];
const events = tables.events ?? [];
const focusSessions = tables.focus_sessions ?? [];
const habits = tables.habits ?? [];
const habitCheckins = tables.habit_checkins ?? [];
const dailyPlans = tables.daily_plans ?? [];
const carryovers = tables.daily_plan_carryovers ?? [];
const taskSnapshots = tables.daily_task_snapshots ?? [];
const dailyReviews = tables.daily_reviews ?? [];
const scheduleSuggestions = tables.schedule_suggestions ?? [];
const rawAiDelegations = tables.ai_delegations ?? [];
const rawAiFeedback = tables.ai_delegation_feedback ?? [];

// 不可访问的委派及其关联反馈在计算覆盖日期与所有用户侧汇总前过滤；
// 用户侧结果不返回被排除记录的 ID、数量或其他存在性信号。
function isAccessibleAi(row) {
  return row.accessible === 1 || row.accessible === true;
}
const aiDelegations = rawAiDelegations.filter(isAccessibleAi);
const accessibleAiIds = new Set(aiDelegations.map((row) => row.id));
const aiFeedback = rawAiFeedback.filter((row) => accessibleAiIds.has(row.delegation_id));

const taskByRawId = new Map(tasks.map((row) => [row.id, row]));
const reviewByDate = new Map(dailyReviews.map((row) => [row.date, row]));
const planByDate = new Map(dailyPlans.map((row) => [row.date, row]));

// ---------- 专注分配（镜像 apps/server/src/services/focus.ts） ----------
function parseIntervals(raw) {
  const parsed = parseMaybeJson(raw);
  if (!Array.isArray(parsed)) return [];
  const result = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    if (typeof item.start_at === 'string' && typeof item.end_at === 'string') {
      result.push({ start_at: item.start_at, end_at: item.end_at });
    }
  }
  return result;
}
function mergeIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else merged.push({ ...item });
  }
  return merged;
}
function resolveSessionIntervals(row) {
  const parsed = parseIntervals(row.intervals);
  const raw = [];
  for (const interval of parsed) {
    const start = Date.parse(interval.start_at);
    const end = Date.parse(interval.end_at);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) raw.push({ start, end });
  }
  if (raw.length === 0) {
    const start = Date.parse(row.started_at);
    if (!Number.isFinite(start)) return [];
    let end;
    if (row.ended_at) {
      end = Date.parse(row.ended_at);
    } else {
      const minutes = row.actual_minutes ?? row.planned_minutes;
      end = start + minutes * 60_000;
    }
    if (Number.isFinite(end) && end > start) raw.push({ start, end });
  }
  return mergeIntervals(raw);
}
function sessionOverlapByDay(intervals) {
  const byDay = new Map();
  for (const interval of intervals) {
    let cursor = interval.start;
    while (cursor < interval.end) {
      const dateKey = localDateFromMs(cursor);
      const boundsStart = dayStartMs(dateKey);
      const boundsEnd = boundsStart + DAY_MS;
      const segmentEnd = Math.min(interval.end, boundsEnd);
      const overlapMs = segmentEnd - Math.max(cursor, boundsStart);
      if (overlapMs > 0) byDay.set(dateKey, (byDay.get(dateKey) ?? 0) + overlapMs);
      if (segmentEnd <= cursor) break;
      cursor = segmentEnd;
    }
  }
  return byDay;
}
function allocateMinutesByDay(totalMinutes, overlaps) {
  const result = new Map();
  const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
  if (totalMinutes <= 0 || totalMs <= 0) return result;
  const rows = overlaps.map((item) => {
    const numerator = totalMinutes * item.ms;
    return { date: item.date, floor: Math.floor(numerator / totalMs), remainder: numerator % totalMs };
  });
  let remaining = totalMinutes - rows.reduce((sum, item) => sum + item.floor, 0);
  const order = [...rows].sort((a, b) => b.remainder - a.remainder || a.date.localeCompare(b.date));
  for (const row of order) {
    if (remaining <= 0) break;
    row.floor += 1;
    remaining -= 1;
  }
  for (const row of rows) {
    if (row.floor > 0) result.set(row.date, (result.get(row.date) ?? 0) + row.floor);
  }
  return result;
}

const focusByDate = new Map(); // date -> { task_minutes: Map, standalone_minutes, completed_sessions, total_minutes }
function buildFocusAllocations() {
  const rows = focusSessions
    .filter((row) => row.status === 'completed' && row.mode === 'focus')
    .sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));
  for (const row of rows) {
    const intervals = resolveSessionIntervals(row);
    if (intervals.length === 0) continue;
    const byDay = sessionOverlapByDay(intervals);
    const overlaps = [...byDay.entries()].map(([date, ms]) => ({ date, ms }));
    const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
    if (totalMs <= 0) continue;
    const totalMinutes = row.actual_minutes ?? Math.round(totalMs / 60_000);
    const allocation = allocateMinutesByDay(totalMinutes, overlaps);
    for (const [dateKey, minutes] of allocation) {
      if (minutes <= 0) continue;
      let rec = focusByDate.get(dateKey);
      if (!rec) {
        rec = { task_minutes: new Map(), standalone_minutes: 0, completed_sessions: 0, total_minutes: 0 };
        focusByDate.set(dateKey, rec);
      }
      rec.completed_sessions += 1;
      if (row.task_id) rec.task_minutes.set(row.task_id, (rec.task_minutes.get(row.task_id) ?? 0) + minutes);
      else rec.standalone_minutes += minutes;
    }
  }
  for (const rec of focusByDate.values()) {
    rec.total_minutes = rec.standalone_minutes + [...rec.task_minutes.values()].reduce((sum, v) => sum + v, 0);
  }
}
buildFocusAllocations();

// ---------- 记录覆盖（recorded day） ----------
const recordedSet = new Set();
function addDate(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) recordedSet.add(date);
}
function addIso(iso) {
  const d = localDate(iso);
  if (d) recordedSet.add(d);
}
function addIntervalDays(startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
  const startDate = localDateFromMs(startMs);
  const endDate = localDateFromMs(endMs - 1);
  for (const d of enumerateDates(startDate, endDate)) recordedSet.add(d);
}
function collectRecordedDates() {
  for (const p of dailyPlans) addDate(p.date);
  for (const r of dailyReviews) addDate(r.date);
  for (const c of carryovers) {
    addDate(c.date);
    addIso(c.created_at);
  }
  for (const s of taskSnapshots) {
    addDate(s.date);
    addIso(s.captured_at);
  }
  for (const e of events) {
    addDate(e.date);
    addIso(e.created_at);
    // updated_at 是纯编辑时间：编辑旧日程不得把原本未记录的日期变成已记录
  }
  for (const c of habitCheckins) {
    addDate(c.date);
    addIso(c.created_at);
  }
  for (const t of tasks) {
    addIso(t.created_at);
    addIso(t.completed_at);
    addIso(t.cancelled_at);
  }
  for (const f of focusSessions) {
    addIso(f.started_at);
    addIso(f.ended_at);
    addIso(f.created_at);
    for (const iv of parseIntervals(f.intervals)) {
      const s = toMs(iv.start_at);
      const e = toMs(iv.end_at);
      if (s !== null && e !== null && e > s) addIntervalDays(s, e);
    }
    const resolved = resolveSessionIntervals(f);
    for (const iv of resolved) addIntervalDays(iv.start, iv.end);
  }
  for (const a of aiDelegations) {
    addIso(a.created_at);
    addIso(a.dispatched_at);
    addIso(a.archived_at);
    addIso(a.returned_to_self_at);
  }
  for (const f of aiFeedback) addIso(f.created_at);
  for (const s of scheduleSuggestions) {
    addDate(s.plan_date);
    addIso(s.created_at);
    addIso(s.confirmed_at);
  }
}
collectRecordedDates();

const recordedDaysUpToToday = [...recordedSet].filter((d) => d <= TODAY).sort();
const COVERAGE_START = recordedDaysUpToToday[0] ?? null;

function dayState(date) {
  if (date > TODAY) return 'future';
  if (!COVERAGE_START || date < COVERAGE_START) return 'before_coverage';
  return recordedSet.has(date) ? 'recorded' : 'unrecorded';
}

const rawCheckinByDate = new Map();
const seenCheckinKeys = new Set();
for (const c of habitCheckins) {
  const key = `${c.habit_id}|${c.date}`;
  if (seenCheckinKeys.has(key)) continue;
  seenCheckinKeys.add(key);
  rawCheckinByDate.set(c.date, (rawCheckinByDate.get(c.date) ?? 0) + 1);
}
function rawCheckinCount(start, end) {
  let total = 0;
  for (const [date, count] of rawCheckinByDate) {
    if (date >= start && date <= end) total += count;
  }
  return total;
}

// ---------- live 日视图（镜像 daily-reviews.ts computeLiveReviewSummary） ----------
function timeToMinutes(time) {
  const [hh, mm] = time.split(':').map(Number);
  return (hh ?? 0) * 60 + (mm ?? 0);
}
function unionMinutes(intervals) {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let currentStart = sorted[0].start;
  let currentEnd = sorted[0].end;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start <= currentEnd) currentEnd = Math.max(currentEnd, sorted[i].end);
    else {
      total += currentEnd - currentStart;
      currentStart = sorted[i].start;
      currentEnd = sorted[i].end;
    }
  }
  total += currentEnd - currentStart;
  return total;
}
function plannedMinutesByTask(dayEvents) {
  const intervalsByTask = new Map();
  for (const event of dayEvents) {
    if (!event.task_id || event.all_day === 1 || event.all_day === true || !event.start_time || !event.end_time) continue;
    const start = timeToMinutes(event.start_time);
    const end = timeToMinutes(event.end_time);
    if (end <= start) continue;
    const list = intervalsByTask.get(event.task_id) ?? [];
    list.push({ start, end });
    intervalsByTask.set(event.task_id, list);
  }
  const result = new Map();
  for (const [taskId, list] of intervalsByTask) {
    const minutes = unionMinutes(list);
    if (minutes > 0) result.set(taskId, minutes);
  }
  return result;
}
function mapDbTask(row) {
  return {
    ...row,
    status: row.cancelled_at ? 'cancelled' : row.status,
    is_today_focus: Boolean(row.is_today_focus),
    estimated_minutes: row.estimated_minutes ?? null,
    cancelled_at: row.cancelled_at ?? null,
  };
}
function parseTaskSnapshot(raw) {
  const parsed = parseMaybeJson(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  if (typeof parsed.id !== 'string' || typeof parsed.title !== 'string') return null;
  return parsed;
}
function parseFocusIds(raw) {
  const parsed = parseMaybeJson(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item) => typeof item === 'string');
}
function mapCarryover(row) {
  return {
    id: row.id,
    date: row.date,
    task_id: row.task_id,
    action: row.action,
    target_date: row.target_date ?? null,
    previous_due_date: row.previous_due_date ?? null,
    task_snapshot: parseTaskSnapshot(row.task_snapshot),
    created_at: row.created_at,
  };
}

const liveDayCache = new Map();
function computeLiveDay(date) {
  if (liveDayCache.has(date)) return liveDayCache.get(date);

  const planRow = planByDate.get(date);
  let focusIds = [];
  if (planRow && planRow.focus_task_ids !== null && planRow.focus_task_ids !== undefined) {
    focusIds = parseFocusIds(planRow.focus_task_ids);
  } else {
    focusIds = tasks
      .filter((t) => t.status === 'todo' && !t.cancelled_at && (t.is_today_focus === 1 || t.is_today_focus === true))
      .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id))
      .map((t) => t.id);
  }

  const dayEvents = events
    .filter((e) => e.date === date)
    .sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
  const allocation = focusByDate.get(date) ?? { task_minutes: new Map(), standalone_minutes: 0, completed_sessions: 0, total_minutes: 0 };

  const carryoverRows = carryovers
    .filter((c) => c.date === date)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
  const carryoverDecisions = carryoverRows.map(mapCarryover);

  const snapshotRows = taskSnapshots.filter((s) => s.date === date);
  const snapshotByTask = new Map();
  for (const row of snapshotRows) {
    const snapshot = parseTaskSnapshot(row.snapshot_json);
    if (snapshot) snapshotByTask.set(row.task_id, snapshot);
  }
  for (const decision of carryoverDecisions) {
    if (decision.task_snapshot && !snapshotByTask.has(decision.task_id)) {
      snapshotByTask.set(decision.task_id, decision.task_snapshot);
    }
  }

  const dueRows = tasks
    .filter((t) => t.due_date === date && !t.cancelled_at)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
  const completedInDay = tasks
    .filter((t) => t.status === 'done' && !t.cancelled_at && isWithinDay(t.completed_at, date))
    .sort((a, b) => (a.completed_at ?? '').localeCompare(b.completed_at ?? '') || (a.created_at ?? '').localeCompare(b.created_at ?? ''));

  const taskIds = new Set();
  for (const id of focusIds) taskIds.add(id);
  for (const event of dayEvents) if (event.task_id) taskIds.add(event.task_id);
  for (const id of allocation.task_minutes.keys()) taskIds.add(id);
  for (const row of dueRows) taskIds.add(row.id);
  for (const row of completedInDay) taskIds.add(row.id);
  for (const row of carryoverRows) taskIds.add(row.task_id);
  for (const id of snapshotByTask.keys()) taskIds.add(id);

  const dbTasks = new Map();
  for (const id of taskIds) {
    const row = taskByRawId.get(id);
    if (row) dbTasks.set(id, mapDbTask(row));
  }

  const movedTaskIds = new Set(carryoverRows.filter((row) => row.action === 'move').map((row) => row.task_id));
  const dayTaskList = [];
  for (const id of taskIds) {
    const task = movedTaskIds.has(id)
      ? (snapshotByTask.get(id) ?? dbTasks.get(id))
      : (dbTasks.get(id) ?? snapshotByTask.get(id));
    if (!task) continue;
    if (task.status === 'cancelled') continue;
    dayTaskList.push(task);
  }

  const plannedMap = plannedMinutesByTask(dayEvents);
  const delegatedTaskIds = new Set(
    aiDelegations.filter((row) => row.source_task_id !== null && row.source_task_id !== undefined).map((row) => row.source_task_id),
  );

  const focusRank = new Map(focusIds.map((id, index) => [id, index]));
  dayTaskList.sort((a, b) => {
    const rankA = focusRank.get(a.id);
    const rankB = focusRank.get(b.id);
    if (rankA !== undefined || rankB !== undefined) {
      if (rankA === undefined) return 1;
      if (rankB === undefined) return -1;
      return rankA - rankB;
    }
    const dueCompare = (a.due_date ?? '9999-12-31').localeCompare(b.due_date ?? '9999-12-31');
    if (dueCompare !== 0) return dueCompare;
    return (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id);
  });

  const comparisons = dayTaskList.map((task) => {
    const planned = plannedMap.get(task.id) ?? null;
    const actual = allocation.task_minutes.get(task.id) ?? null;
    return {
      task_id: task.id,
      title: task.title,
      status: task.status,
      completed: task.status === 'done' && isWithinDay(task.completed_at, date),
      completed_at: task.completed_at ?? null,
      due_date: task.due_date ?? null,
      priority: task.priority,
      planned_minutes: planned,
      actual_minutes: actual,
      planned_recorded: planned !== null,
      actual_recorded: actual !== null,
      is_ai_delegated: delegatedTaskIds.has(task.id),
    };
  });

  const completedComps = comparisons.filter((item) => item.completed);
  const remainingComps = comparisons.filter((item) => item.status === 'todo');
  const plannedTotal = comparisons.reduce((sum, item) => sum + (item.planned_minutes ?? 0), 0);
  const actualTaskTotal = comparisons.reduce((sum, item) => sum + (item.actual_minutes ?? 0), 0);
  const pendingRows = aiDelegations
    .filter(
      (row) =>
        row.status === 'pending_acceptance' &&
        (row.accessible === 1 || row.accessible === true) &&
        (row.archived_at === null || row.archived_at === undefined),
    )
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '') || a.id.localeCompare(b.id));

  const result = {
    tasks_planned: comparisons.length,
    tasks_completed: completedComps.length,
    planned_minutes_total: plannedTotal,
    actual_task_focus_minutes: actualTaskTotal,
    standalone_focus_minutes: allocation.standalone_minutes,
    focus_minutes_total: actualTaskTotal + allocation.standalone_minutes,
    tasks_without_time: comparisons.filter((item) => !item.planned_recorded && !item.actual_recorded).length,
    completed_task_ids: completedComps.map((item) => item.task_id),
    remaining_task_ids: remainingComps.map((item) => item.task_id),
    comparisons,
    carryover_decisions: carryoverDecisions,
    ai_pending_acceptance_ids: pendingRows.map((row) => row.id),
  };
  liveDayCache.set(date, result);
  return result;
}

// ---------- 快照视图 ----------
function canonicalFromSnapshot(snapshot) {
  const comparisons = Array.isArray(snapshot.task_comparisons) ? snapshot.task_comparisons : [];
  const completedIds = Array.isArray(snapshot.completed_tasks)
    ? snapshot.completed_tasks.map((t) => t.id)
    : comparisons.filter((c) => c.completed).map((c) => c.task_id);
  const remainingIds = Array.isArray(snapshot.remaining_tasks)
    ? snapshot.remaining_tasks.map((t) => t.id)
    : comparisons.filter((c) => c.status === 'todo').map((c) => c.task_id);
  const pendingIds = Array.isArray(snapshot.ai_pending_acceptance)
    ? snapshot.ai_pending_acceptance.map((d) => d.id).filter((id) => typeof id === 'string')
    : [];
  return {
    tasks_planned: comparisons.length,
    tasks_completed: completedIds.length,
    planned_minutes_total: snapshot.planned_minutes_total ?? 0,
    actual_task_focus_minutes: snapshot.actual_focus_minutes_total ?? 0,
    standalone_focus_minutes: snapshot.standalone_focus_minutes ?? 0,
    focus_minutes_total: snapshot.focus_minutes_total ?? 0,
    tasks_without_time: snapshot.tasks_without_time ?? 0,
    completed_task_ids: completedIds,
    remaining_task_ids: remainingIds,
    comparisons,
    carryover_decisions: Array.isArray(snapshot.carryover_decisions) ? snapshot.carryover_decisions : [],
    ai_pending_acceptance_ids: pendingIds,
  };
}

const DRIFT_NUMERIC_FIELDS = [
  'tasks_planned',
  'tasks_completed',
  'planned_minutes_total',
  'actual_task_focus_minutes',
  'standalone_focus_minutes',
  'focus_minutes_total',
  'tasks_without_time',
];
function sameIdSet(a, b) {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
function diffCanonical(snapshotCanonical, liveCanonical) {
  const drifts = [];
  for (const field of DRIFT_NUMERIC_FIELDS) {
    if (snapshotCanonical[field] !== liveCanonical[field]) {
      drifts.push({ field, snapshot: snapshotCanonical[field], live: liveCanonical[field] });
    }
  }
  for (const field of ['completed_task_ids', 'remaining_task_ids']) {
    if (!sameIdSet(snapshotCanonical[field], liveCanonical[field])) {
      drifts.push({
        field,
        snapshot: [...snapshotCanonical[field]].sort(),
        live: [...liveCanonical[field]].sort(),
      });
    }
  }
  return drifts;
}

const dayRecordCache = new Map();
function getDayRecord(date) {
  if (dayRecordCache.has(date)) return dayRecordCache.get(date);
  const state = dayState(date);
  if (state !== 'recorded') {
    const rec = { date, state, review_status: null, canonical_source: null, canonical: null, live: null, drift: [] };
    dayRecordCache.set(date, rec);
    return rec;
  }
  const live = computeLiveDay(date);
  const reviewRow = reviewByDate.get(date);
  let canonicalSource = 'live';
  let canonical = live;
  if (reviewRow) {
    const parsed = parseMaybeJson(reviewRow.snapshot_json);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      canonicalSource = 'snapshot';
      canonical = canonicalFromSnapshot(parsed);
    }
  }
  const drift = canonicalSource === 'snapshot' ? diffCanonical(canonical, live) : [];
  const reviewStatus = reviewRow ? (reviewRow.skipped_at ? 'skipped' : reviewRow.status) : 'no_review';
  const rec = {
    date,
    state: 'recorded',
    review_status: reviewStatus,
    canonical_source: canonicalSource,
    canonical,
    live: canonicalSource === 'snapshot' ? live : null,
    drift,
  };
  dayRecordCache.set(date, rec);
  return rec;
}

// ---------- 指标聚合 ----------
function summarizeCoverage(dates, futureDates = []) {
  const dayStates = {};
  const recorded = [];
  const unrecorded = [];
  const beforeCoverage = [];
  for (const date of dates) {
    const state = dayState(date);
    dayStates[date] = state;
    if (state === 'recorded') recorded.push(date);
    else if (state === 'unrecorded') unrecorded.push(date);
    else if (state === 'before_coverage') beforeCoverage.push(date);
  }
  return {
    start: dates[0] ?? null,
    end: dates[dates.length - 1] ?? null,
    total_days: dates.length,
    recorded_days: recorded,
    unrecorded_days: unrecorded,
    before_coverage_days: beforeCoverage,
    future_days: futureDates,
    day_states: dayStates,
  };
}

function isArchivedHabit(habit) {
  return habit.archived === 1 || habit.archived === true;
}
const activeHabits = habits
  .filter((habit) => !isArchivedHabit(habit))
  .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));

function weeksIntersecting(start, end) {
  const weeks = [];
  if (start > end) return weeks;
  const endMonday = mondayOf(end);
  let ws = mondayOf(start);
  while (ws <= endMonday) {
    weeks.push(ws);
    ws = addDays(ws, 7);
  }
  return weeks;
}

function computeHabitQuota(start, end) {
  const weeks = [];
  let totalExpected = 0;
  let totalDone = 0;
  for (const weekStart of weeksIntersecting(start, end)) {
    const weekEnd = addDays(weekStart, 6);
    const segStart = maxDate(weekStart, start);
    const segEnd = minDate(weekEnd, end);
    const activeDates = enumerateDates(segStart, segEnd).filter((d) => d <= TODAY && recordedSet.has(d));
    const habitRows = [];
    for (const habit of activeHabits) {
      const createdDate = localDate(habit.created_at) ?? segStart;
      const activeDays = activeDates.filter((d) => d >= createdDate).length;
      const expected = Math.min(Number(habit.target_days_per_week), activeDays);
      if (expected <= 0) continue;
      const checkinDates = new Set();
      for (const c of habitCheckins) {
        if (c.habit_id !== habit.id) continue;
        if (c.date < segStart || c.date > segEnd) continue;
        if (c.date < createdDate || c.date > TODAY) continue;
        checkinDates.add(c.date);
      }
      const rawDone = checkinDates.size;
      const counted = Math.min(rawDone, expected);
      habitRows.push({
        habit_id: habit.id,
        target_days_per_week: Number(habit.target_days_per_week),
        active_days: activeDays,
        expected,
        raw_done: rawDone,
        counted,
      });
      totalExpected += expected;
      totalDone += counted;
    }
    if (habitRows.length > 0) {
      weeks.push({
        week_start: weekStart,
        week_end: weekEnd,
        segment_start: segStart,
        segment_end: segEnd,
        active_recorded_days: activeDates,
        expected: habitRows.reduce((sum, row) => sum + row.expected, 0),
        done: habitRows.reduce((sum, row) => sum + row.counted, 0),
        habits: habitRows,
      });
    }
  }
  return { done: totalDone, expected: totalExpected, rate: rate(totalDone, totalExpected), weeks };
}

function computeAiWindow(start, end) {
  const archived = aiDelegations.filter((row) => {
    if (row.status !== 'archived' || !isAccessibleAi(row)) return false;
    if (!row.archived_at) return false;
    const d = localDate(row.archived_at);
    return d && d >= start && d <= end;
  });
  const cycles = [];
  for (const row of archived) {
    const archivedMs = toMs(row.archived_at);
    const dispatchedMs = toMs(row.dispatched_at);
    if (archivedMs === null || dispatchedMs === null || archivedMs < dispatchedMs) continue;
    cycles.push(roundTo((archivedMs - dispatchedMs) / 60_000, 1));
  }
  cycles.sort((a, b) => a - b);
  const returned = aiDelegations.filter((row) => {
    if (!isAccessibleAi(row) || !row.returned_to_self_at) return false;
    const d = localDate(row.returned_to_self_at);
    return d && d >= start && d <= end;
  });
  return {
    archived_deliveries: archived.length,
    archived_ids: archived.map((row) => row.id).sort(),
    cycle_samples: cycles,
    cycle_median_minutes: cycles.length ? roundTo(median(cycles), 1) : null,
    returned_events: returned.length,
    returned_ids: returned.map((row) => row.id).sort(),
  };
}

function computeDeferredAndCancelled(start, end) {
  const deferred = carryovers.filter(
    (row) => row.date >= start && row.date <= end && (row.action === 'move' || row.action === 'keep'),
  );
  const cancelledPairs = new Set();
  const carryoverCancelPairs = [];
  for (const row of carryovers) {
    if (row.date < start || row.date > end || row.action !== 'cancel') continue;
    const pair = `${row.task_id}|${row.date}`;
    cancelledPairs.add(pair);
    carryoverCancelPairs.push(pair);
  }
  const directCancelPairs = [];
  for (const task of tasks) {
    if (!task.cancelled_at) continue;
    const local = localDate(task.cancelled_at);
    if (!local || local < start || local > end) continue;
    const pair = `${task.id}|${local}`;
    cancelledPairs.add(pair);
    directCancelPairs.push(pair);
  }
  return {
    deferred_task_days: deferred.length,
    deferred_ids: deferred.map((row) => row.id).sort(),
    cancelled_task_days: cancelledPairs.size,
    cancelled_pairs: [...cancelledPairs].sort(),
    carryover_cancel_pairs: carryoverCancelPairs.sort(),
    direct_cancel_pairs: directCancelPairs.sort(),
  };
}

function computeReviewStats(recordedDates) {
  const counts = { final: 0, draft: 0, skipped: 0, no_review: 0 };
  for (const date of recordedDates) {
    const status = getDayRecord(date).review_status ?? 'no_review';
    counts[status] = (counts[status] ?? 0) + 1;
  }
  const anyRecorded = counts.final + counts.draft + counts.skipped;
  return {
    recorded_days: recordedDates.length,
    final_days: counts.final,
    draft_days: counts.draft,
    skipped_days: counts.skipped,
    no_review_days: counts.no_review,
    final_rate: rate(counts.final, recordedDates.length),
    any_rate: rate(anyRecorded, recordedDates.length),
  };
}

function buildWindowFacts(effectiveDates) {
  const recordedDates = effectiveDates.filter((d) => dayState(d) === 'recorded');
  const days = effectiveDates.map((date) => {
    const rec = getDayRecord(date);
    if (rec.state !== 'recorded') {
      return {
        date,
        state: rec.state,
        review_status: null,
        tasks_planned: null,
        tasks_completed: null,
        planned_minutes_total: null,
        task_focus_minutes: null,
        standalone_focus_minutes: null,
        focus_minutes_total: null,
        tasks_without_time: null,
        habit_checkins_raw: null,
      };
    }
    const c = rec.canonical;
    return {
      date,
      state: 'recorded',
      review_status: rec.review_status,
      tasks_planned: c.tasks_planned,
      tasks_completed: c.tasks_completed,
      planned_minutes_total: c.planned_minutes_total,
      task_focus_minutes: c.actual_task_focus_minutes,
      standalone_focus_minutes: c.standalone_focus_minutes,
      focus_minutes_total: c.focus_minutes_total,
      tasks_without_time: c.tasks_without_time,
      habit_checkins_raw: rawCheckinByDate.get(date) ?? 0,
    };
  });
  const start = effectiveDates[0] ?? null;
  const end = effectiveDates[effectiveDates.length - 1] ?? null;

  // 窗口内没有任何已记录日：该区间是“未知”，不是“全为零”。
  // 所有累计指标返回 null + unknown_reason，比率返回 null_reason='no_recorded_days'；
  // 环比因覆盖原因失格且不计算 deltas。已记录但实际为零的日期仍走下方正常路径并保留 0。
  if (recordedDates.length === 0) {
    const unknownReason = 'no_recorded_days';
    const unknownRate = () => ({
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: unknownReason,
    });
    return {
      facts: {
        recorded_days: 0,
        unknown_reason: unknownReason,
        tasks_planned_days: null,
        tasks_completed_days: null,
        task_completion_rate: unknownRate(),
        unique_tasks_planned: null,
        unique_tasks_completed: null,
        unique_task_completion_rate: unknownRate(),
        planned_task_minutes: null,
        task_focus_minutes: null,
        standalone_focus_minutes: null,
        focus_minutes_total: null,
        focus_ratio: unknownRate(),
        tasks_without_time: null,
        time_recorded_rate: unknownRate(),
        habit_checkins: null,
        habit_quota: { done: null, expected: null, rate: unknownRate(), weeks: [], unknown_reason: unknownReason },
        ai: {
          archived_deliveries: null,
          archived_ids: [],
          cycle_samples: [],
          cycle_median_minutes: null,
          returned_events: null,
          returned_ids: [],
          unknown_reason: unknownReason,
        },
        deferred_task_days: null,
        cancelled_task_days: null,
        review: {
          recorded_days: 0,
          final_days: null,
          draft_days: null,
          skipped_days: null,
          no_review_days: null,
          final_rate: unknownRate(),
          any_rate: unknownRate(),
          unknown_reason: unknownReason,
        },
      },
      days,
      details: {
        deferredAndCancelled: {
          deferred_task_days: null,
          deferred_ids: [],
          cancelled_task_days: null,
          cancelled_pairs: [],
          carryover_cancel_pairs: [],
          direct_cancel_pairs: [],
        },
        unique_planned_task_ids: [],
        unique_completed_task_ids: [],
        unknown_reason: unknownReason,
      },
    };
  }

  let tasksPlannedDays = 0;
  let tasksCompletedDays = 0;
  let plannedTaskMinutes = 0;
  let taskFocusMinutes = 0;
  let standaloneFocusMinutes = 0;
  let focusMinutesTotal = 0;
  let tasksWithoutTime = 0;
  const uniquePlanned = new Set();
  const uniqueCompleted = new Set();
  for (const date of recordedDates) {
    const c = getDayRecord(date).canonical;
    tasksPlannedDays += c.tasks_planned;
    tasksCompletedDays += c.tasks_completed;
    plannedTaskMinutes += c.planned_minutes_total;
    taskFocusMinutes += c.actual_task_focus_minutes;
    standaloneFocusMinutes += c.standalone_focus_minutes;
    focusMinutesTotal += c.focus_minutes_total;
    tasksWithoutTime += c.tasks_without_time;
    for (const comp of c.comparisons) uniquePlanned.add(comp.task_id);
    for (const id of c.completed_task_ids) uniqueCompleted.add(id);
  }

  const ai = computeAiWindow(start, end);
  const deferredAndCancelled = computeDeferredAndCancelled(start, end);
  const habitQuota = computeHabitQuota(start, end);
  const rawCheckins = rawCheckinCount(start, end);

  const facts = {
    recorded_days: recordedDates.length,
    unknown_reason: null,
    tasks_planned_days: tasksPlannedDays,
    tasks_completed_days: tasksCompletedDays,
    task_completion_rate: rate(tasksCompletedDays, tasksPlannedDays),
    unique_tasks_planned: uniquePlanned.size,
    unique_tasks_completed: uniqueCompleted.size,
    unique_task_completion_rate: rate(uniqueCompleted.size, uniquePlanned.size),
    planned_task_minutes: plannedTaskMinutes,
    task_focus_minutes: taskFocusMinutes,
    standalone_focus_minutes: standaloneFocusMinutes,
    focus_minutes_total: focusMinutesTotal,
    focus_ratio: ratioPercent(focusMinutesTotal, plannedTaskMinutes, 0),
    tasks_without_time: tasksWithoutTime,
    time_recorded_rate: rate(tasksPlannedDays - tasksWithoutTime, tasksPlannedDays),
    habit_checkins: rawCheckins,
    habit_quota: { ...habitQuota, unknown_reason: null },
    ai: { ...ai, unknown_reason: null },
    deferred_task_days: deferredAndCancelled.deferred_task_days,
    cancelled_task_days: deferredAndCancelled.cancelled_task_days,
    review: { ...computeReviewStats(recordedDates), unknown_reason: null },
  };
  return {
    facts,
    days,
    details: {
      deferredAndCancelled,
      unique_planned_task_ids: [...uniquePlanned].sort(),
      unique_completed_task_ids: [...uniqueCompleted].sort(),
      unknown_reason: null,
    },
  };
}

function deltaEntry(current, previous, unit) {
  const entry = { current, previous, unit };
  if (current === null || previous === null || current === undefined || previous === undefined) {
    entry.delta = null;
    entry.null_reason = 'missing_value';
  } else {
    entry.delta = roundTo(current - previous, 1);
  }
  return entry;
}

function buildDeltas(current, previous) {
  const rateValue = (obj) => (obj ? obj.value : null);
  return {
    tasks_completed_days: deltaEntry(current.tasks_completed_days, previous.tasks_completed_days, 'count'),
    tasks_planned_days: deltaEntry(current.tasks_planned_days, previous.tasks_planned_days, 'count'),
    task_completion_rate: deltaEntry(rateValue(current.task_completion_rate), rateValue(previous.task_completion_rate), 'percentage_points'),
    unique_tasks_planned: deltaEntry(current.unique_tasks_planned, previous.unique_tasks_planned, 'count'),
    unique_tasks_completed: deltaEntry(current.unique_tasks_completed, previous.unique_tasks_completed, 'count'),
    unique_task_completion_rate: deltaEntry(rateValue(current.unique_task_completion_rate), rateValue(previous.unique_task_completion_rate), 'percentage_points'),
    planned_task_minutes: deltaEntry(current.planned_task_minutes, previous.planned_task_minutes, 'minutes'),
    focus_minutes_total: deltaEntry(current.focus_minutes_total, previous.focus_minutes_total, 'minutes'),
    focus_ratio: deltaEntry(rateValue(current.focus_ratio), rateValue(previous.focus_ratio), 'percentage_points'),
    tasks_without_time: deltaEntry(current.tasks_without_time, previous.tasks_without_time, 'count'),
    time_recorded_rate: deltaEntry(rateValue(current.time_recorded_rate), rateValue(previous.time_recorded_rate), 'percentage_points'),
    habit_quota_rate: deltaEntry(rateValue(current.habit_quota.rate), rateValue(previous.habit_quota.rate), 'percentage_points'),
    habit_checkins: deltaEntry(current.habit_checkins, previous.habit_checkins, 'count'),
    ai_archived_deliveries: deltaEntry(current.ai.archived_deliveries, previous.ai.archived_deliveries, 'count'),
    ai_cycle_median_minutes: deltaEntry(current.ai.cycle_median_minutes, previous.ai.cycle_median_minutes, 'minutes'),
    deferred_task_days: deltaEntry(current.deferred_task_days, previous.deferred_task_days, 'count'),
    cancelled_task_days: deltaEntry(current.cancelled_task_days, previous.cancelled_task_days, 'count'),
    review_final_rate: deltaEntry(rateValue(current.review.final_rate), rateValue(previous.review.final_rate), 'percentage_points'),
    review_any_rate: deltaEntry(rateValue(current.review.any_rate), rateValue(previous.review.any_rate), 'percentage_points'),
  };
}

function buildComparison({ currentDates, effectiveEnd, sameWeekdaysPrevious, currentFacts }) {
  if (currentDates.length === 0) {
    return {
      eligible: false,
      rule: sameWeekdaysPrevious ? 'previous_same_weekdays' : 'previous_equal_length_window',
      previous: null,
      reasons: [{ code: 'empty_current_window', dates: [] }],
      deltas: null,
    };
  }
  const start = currentDates[0];
  let prevStart;
  let prevEnd;
  if (sameWeekdaysPrevious) {
    prevStart = addDays(start, -7);
    prevEnd = addDays(effectiveEnd, -7);
  } else {
    const length = currentDates.length;
    prevEnd = addDays(start, -1);
    prevStart = addDays(prevEnd, -(length - 1));
  }
  const prevDates = enumerateDates(prevStart, prevEnd);
  const reasons = [];
  const curBefore = currentDates.filter((d) => dayState(d) === 'before_coverage');
  const curUnrecorded = currentDates.filter((d) => dayState(d) === 'unrecorded');
  if (curBefore.length) reasons.push({ code: 'current_before_coverage', dates: curBefore });
  if (curUnrecorded.length) reasons.push({ code: 'current_unrecorded', dates: curUnrecorded });
  const prevBefore = prevDates.filter((d) => dayState(d) === 'before_coverage');
  const prevUnrecorded = prevDates.filter((d) => dayState(d) === 'unrecorded');
  const prevFuture = prevDates.filter((d) => dayState(d) === 'future');
  if (prevBefore.length) reasons.push({ code: 'previous_before_coverage', dates: prevBefore });
  if (prevUnrecorded.length) reasons.push({ code: 'previous_unrecorded', dates: prevUnrecorded });
  if (prevFuture.length) reasons.push({ code: 'previous_future', dates: prevFuture });
  const prevWindow = buildWindowFacts(prevDates);
  if (currentFacts.unknown_reason) reasons.push({ code: 'current_no_recorded_days', dates: [] });
  if (prevWindow.facts.unknown_reason) reasons.push({ code: 'previous_no_recorded_days', dates: [] });
  const eligible = reasons.length === 0;
  return {
    eligible,
    rule: sameWeekdaysPrevious ? 'previous_same_weekdays' : 'previous_equal_length_window',
    previous: {
      start: prevStart,
      end: prevEnd,
      coverage: summarizeCoverage(prevDates),
      facts: prevWindow.facts,
    },
    reasons,
    deltas: eligible ? buildDeltas(currentFacts, prevWindow.facts) : null,
  };
}

function buildPeriod({ key, label, start, end, calendarEnd, sameWeekdaysPrevious = false }) {
  const effectiveEnd = minDate(calendarEnd, TODAY);
  const calendarDates = enumerateDates(start, calendarEnd);
  const effectiveDates = calendarDates.filter((d) => d <= TODAY);
  const futureDates = calendarDates.filter((d) => d > TODAY);
  const coverage = summarizeCoverage(effectiveDates, futureDates);
  const window = buildWindowFacts(effectiveDates);
  const comparison = buildComparison({
    currentDates: effectiveDates,
    effectiveEnd,
    sameWeekdaysPrevious,
    currentFacts: window.facts,
  });
  return {
    key,
    label,
    start,
    effective_end: effectiveEnd,
    calendar_end: calendarEnd,
    status: futureDates.length > 0 ? 'in_progress' : 'completed',
    coverage,
    facts: window.facts,
    comparison,
    days: window.days,
    details: window.details,
  };
}

// ---------- 周期定义 ----------
const thisWeekStart = mondayOf(TODAY);
const thisWeekEnd = sundayOf(TODAY);
const customStart = flagValue('--custom-start') ?? meta.custom_period?.start ?? addDays(TODAY, -10);
const customEnd = flagValue('--custom-end') ?? meta.custom_period?.end ?? TODAY;

const periods = {
  this_week: buildPeriod({
    key: 'this_week',
    label: '本周（自然周，周一至周日）',
    start: thisWeekStart,
    end: TODAY,
    calendarEnd: thisWeekEnd,
    sameWeekdaysPrevious: true,
  }),
  last_7d: buildPeriod({
    key: 'last_7d',
    label: '近 7 天（滚动窗口）',
    start: addDays(TODAY, -6),
    end: TODAY,
    calendarEnd: TODAY,
  }),
  last_30d: buildPeriod({
    key: 'last_30d',
    label: '近 30 天（滚动窗口）',
    start: addDays(TODAY, -29),
    end: TODAY,
    calendarEnd: TODAY,
  }),
  custom: buildPeriod({
    key: 'custom',
    label: '自定义区间',
    start: customStart,
    end: customEnd,
    calendarEnd: customEnd,
  }),
};

// ---------- AI 当前状态（as of today，不随周期变化） ----------
function buildAiCurrent() {
  const accessible = aiDelegations.filter(isAccessibleAi);
  const pending = accessible
    .filter((row) => row.status === 'pending_acceptance' && !row.archived_at)
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '') || a.id.localeCompare(b.id));
  const failedNotReturned = accessible.filter((row) => row.status === 'failed' && !row.returned_to_self_at);
  const cancelledNotReturned = accessible.filter((row) => row.status === 'cancelled' && !row.returned_to_self_at);
  const returned = accessible.filter((row) => Boolean(row.returned_to_self_at));
  const byStatus = {};
  for (const row of accessible) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  return {
    as_of: TODAY,
    accessible_count: accessible.length,
    pending_acceptance: { count: pending.length, ids: pending.map((row) => row.id) },
    failed_not_returned: { count: failedNotReturned.length, ids: failedNotReturned.map((row) => row.id).sort() },
    cancelled_not_returned: { count: cancelledNotReturned.length, ids: cancelledNotReturned.map((row) => row.id).sort() },
    returned: { count: returned.length, ids: returned.map((row) => row.id).sort() },
    by_status: byStatus,
    note: '当前状态是查询时点快照，不属于任何统计周期；returned 与 failed/cancelled 可能重叠；已过滤不可访问委派。',
  };
}
const aiCurrent = buildAiCurrent();

// ---------- 热力图 ----------
function buildHeatmap(year) {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const dates = enumerateDates(yearStart, yearEnd);
  const days = {};
  const counts = { future: 0, before_coverage: 0, unrecorded: 0, recorded: 0 };
  let maxValue = null;
  const maxDates = [];
  for (const date of dates) {
    const state = dayState(date);
    counts[state] += 1;
    if (state !== 'recorded') {
      days[date] = { state, value: null, components: null };
      continue;
    }
    const c = getDayRecord(date).canonical;
    const habitCheckinsCount = rawCheckinByDate.get(date) ?? 0;
    const taskWeighted = HEATMAP_WEIGHTS.task_completed * c.tasks_completed;
    const habitWeighted = HEATMAP_WEIGHTS.habit_checkin * habitCheckinsCount;
    const value = c.focus_minutes_total + taskWeighted + habitWeighted;
    days[date] = {
      state,
      value,
      components: {
        focus_minutes_total: c.focus_minutes_total,
        tasks_completed: c.tasks_completed,
        task_weighted: taskWeighted,
        habit_checkins: habitCheckinsCount,
        habit_weighted: habitWeighted,
      },
    };
    if (maxValue === null || value > maxValue) {
      maxValue = value;
      maxDates.length = 0;
      maxDates.push(date);
    } else if (value === maxValue) {
      maxDates.push(date);
    }
  }
  return {
    year,
    total_days: dates.length,
    weights: { tasks_completed: HEATMAP_WEIGHTS.task_completed, habit_checkins: HEATMAP_WEIGHTS.habit_checkin },
    counts,
    max_value: maxValue,
    max_dates: maxDates,
    days,
    note: '未记录日（unrecorded）与覆盖前（before_coverage）、未来（future）均不是 0；热力图分档阈值由 ARIE-43 决定。',
  };
}
const heatmap = buildHeatmap(Number(TODAY.slice(0, 4)));

// ---------- 习惯连续记录 ----------
function computeStreak(dateSet, today) {
  let cursor = dateSet.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (dateSet.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}
function computeDailyHabitStreaks() {
  const rows = activeHabits.map((habit) => {
    const dates = [
      ...new Set(
        habitCheckins
          .filter((c) => c.habit_id === habit.id && c.date <= TODAY)
          .map((c) => c.date),
      ),
    ].sort();
    const set = new Set(dates);
    const current = computeStreak(set, TODAY);
    let longest = 0;
    let longestStart = null;
    let longestEnd = null;
    for (let i = 0; i < dates.length; i += 1) {
      if (i > 0 && dates[i] === addDays(dates[i - 1], 1)) continue;
      let j = i;
      while (j + 1 < dates.length && dates[j + 1] === addDays(dates[j], 1)) j += 1;
      const length = j - i + 1;
      if (length > longest) {
        longest = length;
        longestStart = dates[i];
        longestEnd = dates[j];
      }
    }
    return {
      habit_id: habit.id,
      name: habit.name,
      current_days: current,
      longest_days: longest,
      longest_start: longestStart,
      longest_end: longestEnd,
    };
  });
  let best = null;
  for (const row of rows) {
    if (!best || row.longest_days > best.longest_days) best = row;
  }
  return { habits: rows, best: best ? { ...best } : null };
}
function computeWeeklyHabitStreaks() {
  const currentWeekStart = mondayOf(TODAY);
  const rows = activeHabits.map((habit) => {
    const createdDate = localDate(habit.created_at) ?? currentWeekStart;
    const checkinDates = [...new Set(habitCheckins.filter((c) => c.habit_id === habit.id).map((c) => c.date))].filter(
      (d) => d <= TODAY,
    );
    const earliest = [createdDate, ...checkinDates].filter(Boolean).sort()[0] ?? currentWeekStart;
    let ws = mondayOf(earliest);
    let run = 0;
    let longest = 0;
    let currentStreak = 0;
    while (ws <= currentWeekStart) {
      const we = addDays(ws, 6);
      const segEnd = minDate(we, TODAY);
      const activeDates = enumerateDates(ws, segEnd).filter((d) => d >= createdDate && recordedSet.has(d));
      const expected = Math.min(Number(habit.target_days_per_week), activeDates.length);
      if (expected > 0) {
        const rawDone = checkinDates.filter((d) => d >= ws && d <= segEnd && d >= createdDate).length;
        const met = rawDone >= expected;
        if (ws === currentWeekStart) {
          if (met) {
            run += 1;
            if (run > longest) longest = run;
          }
          currentStreak = run;
        } else if (met) {
          run += 1;
          if (run > longest) longest = run;
        } else {
          run = 0;
        }
      }
      ws = addDays(ws, 7);
    }
    return {
      habit_id: habit.id,
      name: habit.name,
      current_weeks: currentStreak,
      longest_weeks: longest,
    };
  });
  let best = null;
  for (const row of rows) {
    if (!best || row.longest_weeks > best.longest_weeks) best = row;
  }
  return {
    habits: rows,
    best: best ? { habit_id: best.habit_id, name: best.name, weeks: best.longest_weeks, current_weeks: best.current_weeks } : null,
    note: '配额周 = 自然周（周一至周日）；当前周未达标不打断连续记录（本周仍可能补足），历史周未达标则中断；expected=0 的周不计入也不中断。',
  };
}

// ---------- 成长里程碑 ----------
function buildMilestones() {
  const start = COVERAGE_START;
  const end = TODAY;
  const recorded = start ? enumerateDates(start, end).filter((d) => dayState(d) === 'recorded') : [];
  let bestFocus = null;
  let bestTask = null;
  let bestPlanned = null;
  for (const date of recorded) {
    const c = getDayRecord(date).canonical;
    if (!bestFocus || c.focus_minutes_total > bestFocus.value) bestFocus = { date, value: c.focus_minutes_total };
    if (!bestTask || c.tasks_completed > bestTask.value) bestTask = { date, value: c.tasks_completed };
    if (!bestPlanned || c.planned_minutes_total > bestPlanned.value) bestPlanned = { date, value: c.planned_minutes_total };
  }
  const archiveCounts = new Map();
  for (const row of aiDelegations) {
    if (row.status !== 'archived' || row.accessible !== 1 || !row.archived_at) continue;
    const d = localDate(row.archived_at);
    if (!d || !start || d < start || d > end) continue;
    archiveCounts.set(d, (archiveCounts.get(d) ?? 0) + 1);
  }
  let bestArchive = null;
  for (const date of [...archiveCounts.keys()].sort()) {
    const value = archiveCounts.get(date);
    if (!bestArchive || value > bestArchive.value) bestArchive = { date, value };
  }
  return {
    scope: { start, end, recorded_days: recorded.length },
    best_focus_day: bestFocus,
    best_task_day: bestTask,
    best_planned_day: bestPlanned,
    best_ai_archive_day: bestArchive,
    habit_streaks_daily: computeDailyHabitStreaks(),
    habit_streaks_weekly: computeWeeklyHabitStreaks(),
    note: '里程碑覆盖当前可用历史（coverage_start..today 的已记录日）；并列时取最早日期。',
  };
}
const milestones = buildMilestones();

// ---------- 数据来源与覆盖 ----------
function buildSources() {
  const sourceDates = new Map();
  const add = (name, dates) => {
    const list = dates.filter(Boolean).sort();
    sourceDates.set(name, { earliest: list[0] ?? null, latest: list[list.length - 1] ?? null });
  };
  const focusDates = () => {
    const list = [];
    for (const f of focusSessions) {
      const started = localDate(f.started_at);
      const ended = localDate(f.ended_at);
      if (started) list.push(started);
      if (ended) list.push(ended);
      const resolved = resolveSessionIntervals(f);
      for (const iv of resolved) {
        const s = localDateFromMs(iv.start);
        const e = localDateFromMs(iv.end - 1);
        for (const d of enumerateDates(s, e)) list.push(d);
      }
    }
    return list;
  };
  const rows = [
    ['tasks', tasks.length, tasks.flatMap((t) => [localDate(t.created_at), localDate(t.completed_at), localDate(t.cancelled_at)])],
    ['events', events.length, events.flatMap((e) => [e.date, localDate(e.created_at)])],
    ['focus_sessions', focusSessions.length, focusDates()],
    ['habits', habits.length, habits.map((h) => localDate(h.created_at))],
    ['habit_checkins', habitCheckins.length, habitCheckins.map((c) => c.date)],
    ['daily_plans', dailyPlans.length, dailyPlans.map((p) => p.date)],
    ['daily_task_snapshots', taskSnapshots.length, taskSnapshots.flatMap((s) => [s.date, localDate(s.captured_at)])],
    ['daily_plan_carryovers', carryovers.length, carryovers.flatMap((c) => [c.date, localDate(c.created_at)])],
    ['daily_reviews', dailyReviews.length, dailyReviews.map((r) => r.date)],
    ['schedule_suggestions', scheduleSuggestions.length, scheduleSuggestions.flatMap((s) => [s.plan_date, localDate(s.created_at), localDate(s.confirmed_at)])],
    ['ai_delegations', aiDelegations.length, aiDelegations.flatMap((a) => [localDate(a.created_at), localDate(a.dispatched_at), localDate(a.archived_at), localDate(a.returned_to_self_at)])],
    ['ai_delegation_feedback', aiFeedback.length, aiFeedback.map((f) => localDate(f.created_at))],
  ];
  const sources = {};
  for (const [name, count, dates] of rows) {
    add(name, dates);
    sources[name] = { row_count: count, ...sourceDates.get(name) };
  }
  return sources;
}

const allRecordedDates = [...recordedSet].sort();
const unrecordedWithinCoverage = COVERAGE_START
  ? enumerateDates(COVERAGE_START, TODAY).filter((d) => !recordedSet.has(d))
  : [];
const coverage = {
  coverage_start: COVERAGE_START,
  coverage_end: recordedDaysUpToToday[recordedDaysUpToToday.length - 1] ?? null,
  today: TODAY,
  recorded_days: recordedDaysUpToToday,
  unrecorded_days: unrecordedWithinCoverage,
  recorded_after_today: allRecordedDates.filter((d) => d > TODAY),
  sources: buildSources(),
  table_counts: Object.fromEntries(
    [
      ['tasks', tasks.length],
      ['events', events.length],
      ['focus_sessions', focusSessions.length],
      ['habits', habits.length],
      ['habit_checkins', habitCheckins.length],
      ['daily_plans', dailyPlans.length],
      ['daily_plan_carryovers', carryovers.length],
      ['daily_task_snapshots', taskSnapshots.length],
      ['daily_reviews', dailyReviews.length],
      ['schedule_suggestions', scheduleSuggestions.length],
      ['ai_delegations', aiDelegations.length],
      ['ai_delegation_feedback', aiFeedback.length],
    ],
  ),
};

// ---------- 覆盖范围内的逐日视图 ----------
const days = {};
if (COVERAGE_START) {
  for (const date of enumerateDates(COVERAGE_START, TODAY)) {
    const rec = getDayRecord(date);
    days[date] = {
      state: rec.state,
      review_status: rec.review_status,
      canonical_source: rec.canonical_source,
      canonical: rec.canonical,
      live: rec.live,
      drift: rec.drift,
    };
  }
}

// ---------- 边界场景（从数据自动抽取） ----------
function buildBoundaryCases() {
  const crossMidnightFocus = [];
  for (const row of focusSessions) {
    if (row.status !== 'completed' || row.mode !== 'focus') continue;
    const intervals = resolveSessionIntervals(row);
    if (intervals.length === 0) continue;
    const byDay = sessionOverlapByDay(intervals);
    if (byDay.size <= 1) continue;
    const overlaps = [...byDay.entries()].map(([date, ms]) => ({ date, ms }));
    const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
    const totalMinutes = row.actual_minutes ?? Math.round(totalMs / 60_000);
    const allocation = allocateMinutesByDay(totalMinutes, overlaps);
    crossMidnightFocus.push({
      session_id: row.id,
      total_minutes: totalMinutes,
      overlap_minutes: Object.fromEntries(overlaps.map((item) => [item.date, roundTo(item.ms / 60_000, 2)])),
      allocated_minutes: Object.fromEntries([...allocation.entries()].sort()),
    });
  }

  const crossWeekAiArchive = [];
  for (const row of aiDelegations) {
    if (row.status !== 'archived' || row.accessible !== 1 || !row.archived_at || !row.dispatched_at) continue;
    const dispatchedDate = localDate(row.dispatched_at);
    const archivedDate = localDate(row.archived_at);
    if (!dispatchedDate || !archivedDate) continue;
    if (mondayOf(dispatchedDate) === mondayOf(archivedDate)) continue;
    crossWeekAiArchive.push({
      id: row.id,
      dispatched_local_date: dispatchedDate,
      archived_local_date: archivedDate,
      dispatched_week_start: mondayOf(dispatchedDate),
      archived_week_start: mondayOf(archivedDate),
      cycle_minutes: roundTo((toMs(row.archived_at) - toMs(row.dispatched_at)) / 60_000, 1),
    });
  }

  const reschedules = carryovers
    .filter((row) => row.action === 'move')
    .map((row) => ({
      carryover_id: row.id,
      task_id: row.task_id,
      date: row.date,
      previous_due_date: row.previous_due_date ?? null,
      target_date: row.target_date ?? null,
      snapshot_due_date: parseTaskSnapshot(row.task_snapshot)?.due_date ?? null,
    }));

  const cancelPairs = new Set();
  const carryoverCancels = [];
  for (const row of carryovers) {
    if (row.action !== 'cancel') continue;
    const pair = `${row.task_id}|${row.date}`;
    cancelPairs.add(pair);
    carryoverCancels.push(pair);
  }
  const directCancels = [];
  for (const task of tasks) {
    if (!task.cancelled_at) continue;
    const local = localDate(task.cancelled_at);
    if (!local) continue;
    const pair = `${task.id}|${local}`;
    cancelPairs.add(pair);
    directCancels.push(pair);
  }

  const zeroDenominators = [];
  const rateChecks = [
    ['task_completion_rate', periods.custom.facts.task_completion_rate],
    ['unique_task_completion_rate', periods.custom.facts.unique_task_completion_rate],
    ['focus_ratio', periods.custom.facts.focus_ratio],
    ['time_recorded_rate', periods.custom.facts.time_recorded_rate],
  ];
  for (const [metric, value] of rateChecks) {
    if (value && value.value === null && value.null_reason === 'zero_denominator') {
      zeroDenominators.push({
        period: 'custom',
        metric,
        numerator: value.numerator,
        denominator: value.denominator,
        null_reason: value.null_reason,
      });
    }
  }
  const unknownWindows = Object.entries(periods)
    .filter(([, period]) => period.facts.unknown_reason)
    .map(([key, period]) => ({
      period: key,
      reason: period.facts.unknown_reason,
      recorded_days: 0,
    }));

  const snapshotDrifts = Object.entries(days)
    .filter(([, rec]) => rec.drift.length > 0)
    .map(([date, rec]) => ({ date, drift: rec.drift }));

  return {
    cross_midnight_focus: crossMidnightFocus,
    cross_week_ai_archive: crossWeekAiArchive,
    reschedule: reschedules,
    cancel: {
      carryover_cancel_pairs: carryoverCancels.sort(),
      direct_cancel_pairs: directCancels.sort(),
      deduped_pairs: [...cancelPairs].sort(),
      dedupe_key: '(task_id, local_date)',
      note: '结转取消与 tasks.cancelled_at 落在同一 (task_id, local_date) 时只计 1 次。',
    },
    unrecorded_days: unrecordedWithinCoverage,
    zero_denominators: zeroDenominators,
    unknown_windows: unknownWindows,
    week_in_progress: {
      calendar_start: thisWeekStart,
      calendar_end: thisWeekEnd,
      effective_end: TODAY,
      future_days: periods.this_week.coverage.future_days,
      previous_comparable: periods.this_week.comparison.previous
        ? { start: periods.this_week.comparison.previous.start, end: periods.this_week.comparison.previous.end }
        : null,
    },
    snapshot_drift: snapshotDrifts,
  };
}
const boundaryCases = buildBoundaryCases();

// ---------- 输出 ----------
const result = {
  meta: {
    fixture_version: meta.fixture_version ?? null,
    purpose: meta.purpose ?? null,
    today: TODAY,
    timezone: meta.timezone ?? null,
    offset_minutes: meta.offset_minutes,
    note: meta.note ?? null,
  },
  conventions: {
    business_date: '本地自然日 YYYY-MM-DD（按 meta.offset_minutes 固定偏移换算）',
    timestamp: 'UTC ISO-8601；换算为本地日期后再聚合',
    live_recompute: '镜像 apps/server/src/services/daily-reviews.ts computeLiveReviewSummary',
    canonical: 'daily_reviews.snapshot_json 优先；无快照时使用 live 重算；live 漂移仅作诊断',
    rounding: { rates: '百分比保留 1 位小数', focus_ratio: '整数百分比（四舍五入）', median: '偶数个样本取中间两项均值，保留 1 位小数' },
    recorded_marker: '仅活动记录与业务时间戳（date/created_at/completed_at/cancelled_at/archived_at/returned_to_self_at 等）可作为记录标记；updated_at、remote_updated_at、last_synced_at 等纯编辑/同步时间不计入',
    ai_access: '不可访问（accessible≠1）的 AI 委派及其关联反馈在计算覆盖日期与所有用户侧汇总前过滤，不输出其 ID 或数量',
    zero_denominator: '分母为 0 时返回 value=null 且 null_reason=zero_denominator',
    no_recorded_days: '窗口内没有任何已记录日时，所有指标返回 null 且 unknown_reason=no_recorded_days（比率 null_reason=no_recorded_days），不按 0 处理；已记录但实际为零的日期仍返回 0',
    heatmap_weights: HEATMAP_WEIGHTS,
  },
  coverage,
  days,
  periods,
  ai_current: aiCurrent,
  heatmap,
  milestones,
  boundary_cases: boundaryCases,
};

if (asJson) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  printHuman(result);
}

function printHuman(r) {
  const lines = [];
  lines.push(`ARIE-40 洞察指标参考复算（样例账本）`);
  lines.push(`today=${r.meta.today} tz=${r.meta.timezone} offset=${r.meta.offset_minutes}min`);
  lines.push(`覆盖起点=${r.coverage.coverage_start} 已记录日=${r.coverage.recorded_days.length} 未记录日=${r.coverage.unrecorded_days.join(',') || '无'}`);
  lines.push('');
  for (const key of ['this_week', 'last_7d', 'last_30d', 'custom']) {
    const p = r.periods[key];
    const f = p.facts;
    lines.push(`[${key}] ${p.start}..${p.effective_end} (calendar_end=${p.calendar_end}, ${p.status}) days=${f.recorded_days}/${p.coverage.total_days}`);
    if (f.unknown_reason) lines.push(`  unknown_reason=${f.unknown_reason}（无已记录日，指标为 null）`);
    lines.push(
      `  任务完成 ${f.tasks_completed_days}/${f.tasks_planned_days}=${fmtRate(f.task_completion_rate)}；唯一任务 ${f.unique_tasks_completed}/${f.unique_tasks_planned}=${fmtRate(f.unique_task_completion_rate)}`,
    );
    lines.push(
      `  计划 ${f.planned_task_minutes}min；专注 ${f.focus_minutes_total}min（任务 ${f.task_focus_minutes}+独立 ${f.standalone_focus_minutes}）；专注/计划=${fmtRate(f.focus_ratio)}；未记录时间任务日=${f.tasks_without_time} 时间记录率=${fmtRate(f.time_recorded_rate)}`,
    );
    lines.push(
      `  打卡 ${f.habit_checkins}；配额 ${f.habit_quota.done}/${f.habit_quota.expected}=${fmtRate(f.habit_quota.rate)}；AI归档 ${f.ai.archived_deliveries} 中位周期=${f.ai.cycle_median_minutes ?? 'null'}min；延期日=${f.deferred_task_days} 取消日=${f.cancelled_task_days}`,
    );
    lines.push(
      `  复盘 final=${f.review.final_days}/${f.review.recorded_days}=${fmtRate(f.review.final_rate)} any=${fmtRate(f.review.any_rate)}`,
    );
    const cmp = p.comparison;
    lines.push(
      cmp.eligible
        ? `  环比: eligible=true prev=${cmp.previous.start}..${cmp.previous.end} 任务完成变化=${cmp.deltas.tasks_completed_days.delta} 专注变化=${cmp.deltas.focus_minutes_total.delta}min`
        : `  环比: eligible=false 原因=${cmp.reasons.map((item) => item.code).join(',')}`,
    );
  }
  lines.push('');
  lines.push(`热力图 ${r.heatmap.year}: ${JSON.stringify(r.heatmap.counts)} max=${r.heatmap.max_value}@${r.heatmap.max_dates.join(',')}`);
  lines.push(
    `里程碑: 最佳专注=${r.milestones.best_focus_day?.date}(${r.milestones.best_focus_day?.value}) 最佳任务=${r.milestones.best_task_day?.date}(${r.milestones.best_task_day?.value}) 最长日连续打卡=${r.milestones.habit_streaks_daily.best?.habit_id}(${r.milestones.habit_streaks_daily.best?.longest_days}天)`,
  );
  lines.push(`边界: 跨午夜专注=${r.boundary_cases.cross_midnight_focus.map((x) => x.session_id).join(',') || '无'} 跨周AI归档=${r.boundary_cases.cross_week_ai_archive.map((x) => x.id).join(',') || '无'} 快照漂移日=${r.boundary_cases.snapshot_drift.map((x) => x.date).join(',') || '无'} 未知窗口=${r.boundary_cases.unknown_windows.map((x) => x.period).join(',') || '无'}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

function fmtRate(value) {
  if (!value) return 'null';
  return value.value === null ? `null(${value.null_reason})` : `${value.value}%`;
}
