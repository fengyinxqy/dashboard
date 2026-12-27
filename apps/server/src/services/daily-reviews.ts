import type {
  AiDelegation,
  CarryoverDecision,
  DailyReviewEntity,
  DailyReviewResponse,
  DailyReviewSummary,
  DailyReviewTask,
  Task,
} from '@dashboard/shared';
import type { Db } from '../db';
import {
  mapAiDelegation,
  mapTask,
  parseJsonColumn,
  type AiDelegationRow,
  type CarryoverRow,
  type DailyReviewRow,
  type EventRow,
  type TaskRow,
} from '../db/mappers';
import { addDays, nowIso, timeToMinutes } from '../dates';
import { getFocusForDate, isWithinDay } from './focus';
import { getPlanRow } from './daily-plans';

export type DailyReviewUpdateInput = {
  reflection?: string;
  status?: 'draft' | 'final';
  skipped?: boolean;
};

function mapReviewEntity(row: DailyReviewRow): DailyReviewEntity {
  return {
    date: row.date,
    reflection: row.reflection,
    status: row.status,
    skipped_at: row.skipped_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseTaskSnapshot(raw: string): Task | null {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.title !== 'string') return null;
  return parsed as Task;
}

function mapCarryover(row: CarryoverRow): CarryoverDecision {
  return {
    id: row.id,
    date: row.date,
    task_id: row.task_id,
    action: row.action,
    target_date: row.target_date,
    previous_due_date: row.previous_due_date,
    task_snapshot: parseTaskSnapshot(row.task_snapshot),
    created_at: row.created_at,
  };
}

interface MinuteInterval {
  start: number;
  end: number;
}

function unionMinutes(intervals: MinuteInterval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let currentStart = sorted[0]!.start;
  let currentEnd = sorted[0]!.end;
  for (let i = 1; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (item.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, item.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = item.start;
      currentEnd = item.end;
    }
  }
  total += currentEnd - currentStart;
  return total;
}

function plannedMinutesByTask(events: EventRow[]): Map<string, number> {
  const intervals = new Map<string, MinuteInterval[]>();
  for (const event of events) {
    if (!event.task_id || event.all_day === 1 || !event.start_time || !event.end_time) continue;
    const start = timeToMinutes(event.start_time);
    const end = timeToMinutes(event.end_time);
    if (end <= start) continue;
    const list = intervals.get(event.task_id) ?? [];
    list.push({ start, end });
    intervals.set(event.task_id, list);
  }
  const result = new Map<string, number>();
  for (const [taskId, list] of intervals) {
    const minutes = unionMinutes(list);
    if (minutes > 0) result.set(taskId, minutes);
  }
  return result;
}

export async function computeLiveReviewSummary(db: Db, date: string): Promise<DailyReviewSummary> {
  const planRow = await getPlanRow(db, date);
  let focusIds: string[] = [];
  if (planRow && planRow.focus_task_ids !== null) {
    const parsed = parseJsonColumn<unknown>(planRow.focus_task_ids, []);
    focusIds = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } else {
    const legacy = await db
      .prepare<TaskRow>("SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL AND is_today_focus = 1 ORDER BY created_at ASC")
      .all();
    focusIds = legacy.map((row) => row.id);
  }

  const events = await db.prepare<EventRow>('SELECT * FROM events WHERE date = ? ORDER BY start_time ASC').all(date);
  const allocation = await getFocusForDate(db, date);

  const carryoverRows = await db
    .prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers WHERE date = ? ORDER BY created_at ASC, id ASC')
    .all(date);
  const carryoverDecisions = carryoverRows.map(mapCarryover);

  const snapshotRows = await db
    .prepare<{ task_id: string; snapshot_json: string }>(
      'SELECT task_id, snapshot_json FROM daily_task_snapshots WHERE date = ?',
    )
    .all(date);
  const snapshotByTask = new Map<string, Task>();
  for (const row of snapshotRows) {
    const snapshot = parseTaskSnapshot(row.snapshot_json);
    if (snapshot) snapshotByTask.set(row.task_id, snapshot);
  }
  for (const decision of carryoverDecisions) {
    if (decision.task_snapshot && !snapshotByTask.has(decision.task_id)) {
      snapshotByTask.set(decision.task_id, decision.task_snapshot);
    }
  }

  const dueRows = await db
    .prepare<TaskRow>('SELECT * FROM tasks WHERE due_date = ? AND cancelled_at IS NULL ORDER BY created_at ASC')
    .all(date);
  const completedRows = await db
    .prepare<TaskRow>("SELECT * FROM tasks WHERE status = 'done' ORDER BY completed_at ASC, created_at ASC")
    .all();
  const completedInDay = completedRows.filter((row) => !row.cancelled_at && isWithinDay(row.completed_at, date));

  const taskIds = new Set<string>();
  for (const id of focusIds) taskIds.add(id);
  for (const event of events) if (event.task_id) taskIds.add(event.task_id);
  for (const id of allocation.task_minutes.keys()) taskIds.add(id);
  for (const row of dueRows) taskIds.add(row.id);
  for (const row of completedInDay) taskIds.add(row.id);
  for (const row of carryoverRows) taskIds.add(row.task_id);
  for (const id of snapshotByTask.keys()) taskIds.add(id);

  const dbTasks = new Map<string, Task>();
  const ids = [...taskIds];
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    const rows = await db.prepare<TaskRow>(`SELECT * FROM tasks WHERE id IN (${placeholders})`).all(...ids);
    for (const row of rows) dbTasks.set(row.id, mapTask(row));
  }

  const movedTaskIds = new Set(carryoverRows.filter((row) => row.action === 'move' && row.target_date !== date).map((row) => row.task_id));
  const tasks: Task[] = [];
  for (const id of taskIds) {
    // 已移走的任务固定使用当日快照，保留当天视角而不随原任务后续变更漂移
    const movedLater = (dbTasks.get(id)?.due_date ?? '') > date && snapshotByTask.has(id);
    const task = movedTaskIds.has(id) || movedLater ? (snapshotByTask.get(id) ?? dbTasks.get(id)) : (dbTasks.get(id) ?? snapshotByTask.get(id));
    if (!task) continue;
    if (task.status === 'cancelled') continue;
    tasks.push(task);
  }

  const plannedMap = plannedMinutesByTask(events);
  const delegatedRows = await db
    .prepare<{ source_task_id: string }>(
      'SELECT DISTINCT source_task_id FROM ai_delegations WHERE source_task_id IS NOT NULL',
    )
    .all();
  const delegatedTaskIds = new Set(delegatedRows.map((row) => row.source_task_id));

  const focusRank = new Map(focusIds.map((id, index) => [id, index]));
  const sortTasks = (a: Task, b: Task): number => {
    const rankA = focusRank.get(a.id);
    const rankB = focusRank.get(b.id);
    if (rankA !== undefined || rankB !== undefined) {
      if (rankA === undefined) return 1;
      if (rankB === undefined) return -1;
      return rankA - rankB;
    }
    const dueCompare = (a.due_date ?? '9999-12-31').localeCompare(b.due_date ?? '9999-12-31');
    if (dueCompare !== 0) return dueCompare;
    return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  };
  tasks.sort(sortTasks);

  const comparisons: DailyReviewTask[] = tasks.map((task) => {
    const planned = plannedMap.get(task.id) ?? null;
    const actual = allocation.getTaskMinutes(task.id) ?? null;
    return {
      task_id: task.id,
      title: task.title,
      status: task.status,
      completed: task.status === 'done' && isWithinDay(task.completed_at, date),
      completed_at: task.completed_at,
      due_date: task.due_date,
      priority: task.priority,
      planned_minutes: planned,
      actual_minutes: actual,
      planned_recorded: planned !== null,
      actual_recorded: actual !== null,
      is_ai_delegated: delegatedTaskIds.has(task.id),
    };
  });

  const completedTasks = comparisons.filter((item) => item.completed);
  const remainingTasks = comparisons.filter((item) => item.status === 'todo');

  const plannedTotal = comparisons.reduce((sum, item) => sum + (item.planned_minutes ?? 0), 0);
  const actualTaskTotal = comparisons.reduce((sum, item) => sum + (item.actual_minutes ?? 0), 0);
  const pendingRows = await db
    .prepare<AiDelegationRow>(
      `SELECT * FROM ai_delegations WHERE status = 'pending_acceptance' AND accessible = 1 AND archived_at IS NULL
       ORDER BY updated_at DESC, id ASC`,
    )
    .all();
  const aiPending: AiDelegation[] = pendingRows.map(mapAiDelegation);

  return {
    date,
    completed_tasks: completedTasks,
    remaining_tasks: remainingTasks,
    task_comparisons: comparisons,
    planned_minutes_total: plannedTotal,
    actual_focus_minutes_total: actualTaskTotal,
    standalone_focus_minutes: allocation.standalone_minutes,
    focus_minutes_total: actualTaskTotal + allocation.standalone_minutes,
    tasks_without_time: comparisons.filter((item) => !item.planned_recorded && !item.actual_recorded).length,
    ai_pending_acceptance: aiPending,
    carryover_decisions: carryoverDecisions,
  };
}

export async function getDailyReview(db: Db, date: string): Promise<DailyReviewResponse> {
  const row = await db.prepare<DailyReviewRow>('SELECT * FROM daily_reviews WHERE date = ?').get(date);
  let summary: DailyReviewSummary | null = null;
  if (row?.snapshot_json) {
    summary = parseJsonColumn<DailyReviewSummary | null>(row.snapshot_json, null);
  }
  if (!summary) {
    summary = await computeLiveReviewSummary(db, date);
  }
  // A saved review stays immutable. Only propose changes for tasks that are still actionable.
  const pending = await db.prepare<TaskRow>(`SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL
    AND (due_date IS NULL OR due_date <= ?) AND id NOT IN
    (SELECT task_id FROM daily_plan_carryovers WHERE date = ?)`).all(date, addDays(date, 1));
  const byId = new Map(pending.map(task => [task.id, task]));
  const tomorrow = (summary.remaining_tasks ?? []).flatMap(item => {
    const task = byId.get(item.task_id);
    if (!task || item.is_ai_delegated) return [];
    const planned = item.planned_minutes ?? task.estimated_minutes;
    const delta = planned == null || item.actual_minutes == null ? null : item.actual_minutes - planned;
    const estimate = Math.min(1440, (planned ?? 30) + Math.max(0, delta ?? 0));
    return [{ task_id: task.id, title: task.title, estimate, delta }];
  });
  return { date, review: row ? mapReviewEntity(row) : null, summary, tomorrow };
}

export async function updateDailyReview(
  db: Db,
  date: string,
  input: DailyReviewUpdateInput,
): Promise<DailyReviewResponse> {
  const existing = await db.prepare<DailyReviewRow>('SELECT * FROM daily_reviews WHERE date = ?').get(date);
  const summary = await computeLiveReviewSummary(db, date);
  const stamp = nowIso();
  let skippedAt = existing?.skipped_at ?? null;
  if (input.skipped === true) skippedAt = skippedAt ?? stamp;
  if (input.skipped === false) skippedAt = null;

  const row: DailyReviewRow = {
    date,
    reflection: input.reflection ?? existing?.reflection ?? '',
    status: input.status ?? existing?.status ?? 'draft',
    skipped_at: skippedAt,
    snapshot_json: JSON.stringify(summary),
    created_at: existing?.created_at ?? stamp,
    updated_at: stamp,
  };
  await db
    .prepare(
      `INSERT INTO daily_reviews (date, reflection, status, skipped_at, snapshot_json, created_at, updated_at)
       VALUES (@date, @reflection, @status, @skipped_at, @snapshot_json, @created_at, @updated_at)
       ON CONFLICT(date) DO UPDATE SET reflection = excluded.reflection, status = excluded.status,
         skipped_at = excluded.skipped_at, snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at`,
    )
    .run({
      date: row.date,
      reflection: row.reflection,
      status: row.status,
      skipped_at: row.skipped_at,
      snapshot_json: row.snapshot_json,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  return getDailyReview(db, date);
}
