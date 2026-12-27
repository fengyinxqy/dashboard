import { randomUUID } from 'node:crypto';
import type {
  CarryoverDecision,
  CarryoverCandidate,
  DailyPlanDashboardSummary,
  DailyPlanFreeSlot,
  DailyPlanResponse,
  DailyPlanView,
  Event,
  ScheduleSuggestionConfirmResponse,
  ScheduleSuggestionEntity,
  ScheduleSuggestionItem,
  ScheduleSuggestionPreviewResponse,
  ScheduleSuggestionUnscheduled,
  Task,
} from '@dashboard/shared';
import type { WeeklyAiChannel } from './insights/weekly-report';
import type { Db } from '../db';
import { withTransaction } from '../db';
import {
  mapTask,
  parseJsonColumn,
  type CarryoverRow,
  type DailyPlanRow,
  type EventRow,
  type ScheduleSuggestionRow,
  type TaskRow,
} from '../db/mappers';
import {
  addDays,
  dayBoundsMs,
  formatLocalDate,
  localMinutesNow,
  minutesToTime,
  nowIso,
  timeToMinutes,
  todayLocal,
} from '../dates';
import { AppError } from '../errors';

export const DEFAULT_WORK_START = '09:00';
export const DEFAULT_WORK_END = '18:00';
export const DEFAULT_TASK_DURATION_MINUTES = 30;

function parseFocusTaskIds(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return null;
  const parsed = parseJsonColumn<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

async function selectTasksByIds(db: Db, ids: string[]): Promise<Task[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db
    .prepare<TaskRow>(`SELECT * FROM tasks WHERE cancelled_at IS NULL AND id IN (${placeholders})`)
    .all(...ids);
  const byId = new Map(rows.map((row) => [row.id, mapTask(row)]));
  const ordered: Task[] = [];
  for (const id of ids) {
    const task = byId.get(id);
    if (task) ordered.push(task);
  }
  return ordered;
}

async function listLegacyFocusTasks(db: Db): Promise<Task[]> {
  const rows = await db
    .prepare<TaskRow>(
      `SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL AND is_today_focus = 1
       ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at ASC, id ASC`,
    )
    .all();
  return rows.map(mapTask);
}

export async function requireFocusTasks(db: Db, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const tasks = await selectTasksByIds(db, ids);
  if (tasks.length !== ids.length) {
    throw AppError.badRequest('专注任务不存在或已取消');
  }
}

function mapPlanView(row: DailyPlanRow | undefined, date: string): DailyPlanView {
  const focusIds = row ? parseFocusTaskIds(row.focus_task_ids) : null;
  return {
    date,
    work_start: row?.work_start ?? DEFAULT_WORK_START,
    work_end: row?.work_end ?? DEFAULT_WORK_END,
    focus_task_ids: focusIds,
    focus_configured: focusIds !== null,
    skipped_at: row?.skipped_at ?? null,
    saved: Boolean(row),
    created_at: row?.created_at ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

export async function getPlanRow(db: Db, date: string): Promise<DailyPlanRow | undefined> {
  return db.prepare<DailyPlanRow>('SELECT * FROM daily_plans WHERE date = ?').get(date);
}

export async function getEffectiveFocusTasks(db: Db, date: string): Promise<Task[]> {
  const row = await getPlanRow(db, date);
  const focusIds = row ? parseFocusTaskIds(row.focus_task_ids) : null;
  if (focusIds !== null) return selectTasksByIds(db, focusIds);
  return listLegacyFocusTasks(db);
}

interface SlotInterval {
  start: number;
  end: number;
}

function mergeMinuteIntervals(intervals: SlotInterval[]): SlotInterval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: SlotInterval[] = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.start <= last.end) {
      last.end = Math.max(last.end, item.end);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

export interface FreeSlotInput {
  date: string;
  workStart: string;
  workEnd: string;
  now?: Date;
  events: Array<Pick<EventRow, 'date' | 'start_time' | 'end_time'> & { all_day: number | boolean }>;
}

/** 计算某天工作时间内未被日程占用的连续空档；今天从当前时刻开始，过去日期不再产生空档 */
export function computeFreeSlots(input: FreeSlotInput): { free_slots: DailyPlanFreeSlot[]; remaining_minutes: number } {
  const now = input.now ?? new Date();
  const today = todayLocal(now);
  if (input.date < today) return { free_slots: [], remaining_minutes: 0 };

  let windowStart = timeToMinutes(input.workStart);
  const windowEnd = timeToMinutes(input.workEnd);
  if (windowEnd <= windowStart) return { free_slots: [], remaining_minutes: 0 };

  if (input.date === today) {
    windowStart = Math.max(windowStart, localMinutesNow(now));
  }
  if (windowStart >= windowEnd) return { free_slots: [], remaining_minutes: 0 };

  const dayEvents = input.events.filter((event) => event.date === input.date);
  if (dayEvents.some((event) => event.all_day === 1 || event.all_day === true)) {
    return { free_slots: [], remaining_minutes: 0 };
  }

  const occupied: SlotInterval[] = [];
  for (const event of dayEvents) {
    if (!event.start_time || !event.end_time) continue;
    const start = Math.max(windowStart, timeToMinutes(event.start_time));
    const end = Math.min(windowEnd, timeToMinutes(event.end_time));
    if (end > start) occupied.push({ start, end });
  }
  const merged = mergeMinuteIntervals(occupied);

  const gaps: SlotInterval[] = [];
  let cursor = windowStart;
  for (const item of merged) {
    if (item.start > cursor) gaps.push({ start: cursor, end: item.start });
    cursor = Math.max(cursor, item.end);
  }
  if (cursor < windowEnd) gaps.push({ start: cursor, end: windowEnd });

  const free_slots = gaps.map((gap) => ({
    start_time: minutesToTime(gap.start),
    end_time: minutesToTime(gap.end),
    minutes: gap.end - gap.start,
  }));
  const remaining_minutes = free_slots.reduce((sum, slot) => sum + slot.minutes, 0);
  return { free_slots, remaining_minutes };
}

function parseTaskSnapshot(raw: string): Task | null {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.title !== 'string') return null;
  return parsed as Task;
}

function mapCarryoverDecision(row: CarryoverRow): CarryoverDecision {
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

async function listCarryoverDecisions(db: Db, date: string): Promise<CarryoverDecision[]> {
  const rows = await db
    .prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers WHERE date = ? ORDER BY created_at ASC, id ASC')
    .all(date);
  return rows.map(mapCarryoverDecision);
}

async function listCarryoverCandidates(db: Db, date: string): Promise<CarryoverCandidate[]> {
  const rows = await db
    .prepare<TaskRow>("SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL ORDER BY created_at ASC, id ASC")
    .all();
  const decided = new Set(
    (await db.prepare<{ task_id: string }>('SELECT task_id FROM daily_plan_carryovers WHERE date = ?').all(date)).map(
      (row) => row.task_id,
    ),
  );
  const candidates: Array<CarryoverCandidate & { sortKey: string }> = [];
  for (const row of rows) {
    if (decided.has(row.id)) continue;
    const createdDate = formatLocalDate(new Date(row.created_at));
    const originalDate = row.due_date ?? createdDate;
    if (originalDate >= date) continue;
    candidates.push({ task: mapTask(row), original_date: originalDate, sortKey: originalDate });
  }
  candidates.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.task.created_at.localeCompare(b.task.created_at));
  return candidates.map(({ task, original_date }) => ({ task, original_date }));
}

async function listEventsForDate(db: Db, date: string): Promise<EventRow[]> {
  return db
    .prepare<EventRow>('SELECT * FROM events WHERE date = ? ORDER BY all_day DESC, start_time ASC, created_at ASC')
    .all(date);
}

export async function getDailyPlanResponse(db: Db, date: string, now: Date = new Date()): Promise<DailyPlanResponse> {
  const row = await getPlanRow(db, date);
  const plan = mapPlanView(row, date);
  const events = await listEventsForDate(db, date);
  const { free_slots, remaining_minutes } = computeFreeSlots({
    date,
    workStart: plan.work_start,
    workEnd: plan.work_end,
    now,
    events,
  });
  const focusTasks = plan.focus_configured
    ? await selectTasksByIds(db, plan.focus_task_ids ?? [])
    : await listLegacyFocusTasks(db);
  const carryoverCandidates = await listCarryoverCandidates(db, date);
  const carryoverDecisions = await listCarryoverDecisions(db, date);
  return {
    date,
    plan,
    remaining_minutes,
    free_slots,
    focus_tasks: focusTasks,
    carryover_candidates: carryoverCandidates,
    carryover_decisions: carryoverDecisions,
  };
}

export interface DailyPlanUpdateInput {
  work_start?: string;
  work_end?: string;
  focus_task_ids?: string[] | null;
  skipped?: boolean;
}

export async function updateDailyPlan(
  db: Db,
  date: string,
  input: DailyPlanUpdateInput,
  now: Date = new Date(),
): Promise<DailyPlanResponse> {
  const existing = await getPlanRow(db, date);
  const workStart = input.work_start ?? existing?.work_start ?? DEFAULT_WORK_START;
  const workEnd = input.work_end ?? existing?.work_end ?? DEFAULT_WORK_END;
  if (timeToMinutes(workStart) >= timeToMinutes(workEnd)) {
    throw AppError.badRequest('工作开始时间必须早于结束时间');
  }

  let focusRaw: string | null;
  if (input.focus_task_ids === undefined) {
    focusRaw = existing?.focus_task_ids ?? null;
  } else if (input.focus_task_ids === null) {
    focusRaw = null;
  } else {
    await requireFocusTasks(db, input.focus_task_ids);
    focusRaw = JSON.stringify(input.focus_task_ids);
  }

  let skippedAt = existing?.skipped_at ?? null;
  if (input.skipped === true) skippedAt = skippedAt ?? nowIso();
  if (input.skipped === false) skippedAt = null;

  const stamp = nowIso();
  await db
    .prepare(
      `INSERT INTO daily_plans (date, work_start, work_end, focus_task_ids, skipped_at, created_at, updated_at)
       VALUES (@date, @work_start, @work_end, @focus_task_ids, @skipped_at, @created_at, @updated_at)
       ON CONFLICT(date) DO UPDATE SET work_start = excluded.work_start, work_end = excluded.work_end,
         focus_task_ids = excluded.focus_task_ids, skipped_at = excluded.skipped_at, updated_at = excluded.updated_at`,
    )
    .run({
      date,
      work_start: workStart,
      work_end: workEnd,
      focus_task_ids: focusRaw,
      skipped_at: skippedAt,
      created_at: existing?.created_at ?? stamp,
      updated_at: stamp,
    });
  return getDailyPlanResponse(db, date, now);
}

export interface CarryoverItemInput {
  task_id: string;
  action: 'move' | 'keep' | 'cancel';
  source_date?: string;
  estimate?: number;
  target_date?: string | null;
}

export async function applyCarryover(
  db: Db,
  date: string,
  items: CarryoverItemInput[],
  now: Date = new Date(),
): Promise<DailyPlanResponse> {
  const stamp = nowIso();
  await withTransaction(db, async (tx) => {
    for (const item of items) {
      const taskRow = await tx.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(item.task_id);
      if (!taskRow) throw AppError.badRequest(`任务不存在：${item.task_id}`);
      if (taskRow.cancelled_at || taskRow.status === 'done') {
        throw AppError.badRequest(`任务已结束，无法结转：${taskRow.title}`);
      }
      const existing = await tx
        .prepare<{ id: string }>('SELECT id FROM daily_plan_carryovers WHERE date = ? AND task_id = ?')
        .get(date, item.task_id);
      if (existing) continue;

      let targetDate: string | null = null;
      if (item.action === 'move') {
        targetDate = item.target_date ?? date;
        if (targetDate < date) throw AppError.badRequest('结转目标日期不能早于当前处理日期');
      }

      if (item.source_date && (item.action !== 'move' || targetDate !== date ||
          item.source_date !== addDays(date, -1) || (taskRow.due_date && taskRow.due_date > item.source_date))) {
        throw AppError.conflict('任务日期已变化，请刷新复盘');
      }
      const snapshot = mapTask(taskRow);
      const decisionId = randomUUID();
      const inserted = await tx
        .prepare(
          `INSERT INTO daily_plan_carryovers (id, date, task_id, action, target_date, previous_due_date, task_snapshot, created_at)
           VALUES (@id, @date, @task_id, @action, @target_date, @previous_due_date, @task_snapshot, @created_at)
           ON CONFLICT(date, task_id) DO NOTHING`,
        )
        .run({
          id: decisionId,
          date,
          task_id: item.task_id,
          action: item.action,
          target_date: targetDate,
          previous_due_date: taskRow.due_date,
          task_snapshot: JSON.stringify(snapshot),
          created_at: stamp,
        });
      if (inserted.changes === 0) continue;

      await tx
        .prepare(
          `INSERT INTO daily_task_snapshots (date, task_id, snapshot_json, captured_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(date, task_id) DO NOTHING`,
        )
        .run(date, item.task_id, JSON.stringify(snapshot), stamp);

      if (item.action === 'move') {
        const previous = item.source_date ?? taskRow.due_date ?? formatLocalDate(new Date(taskRow.created_at));
        if (previous < date) {
          await tx.prepare(`INSERT INTO daily_task_snapshots (date, task_id, snapshot_json, captured_at)
            VALUES (?, ?, ?, ?) ON CONFLICT(date, task_id) DO UPDATE
            SET snapshot_json = excluded.snapshot_json, captured_at = excluded.captured_at`)
            .run(previous, item.task_id, JSON.stringify(snapshot), stamp);
        }
        if (item.source_date && item.estimate) {
          await tx.prepare('UPDATE tasks SET estimated_minutes = ? WHERE id = ?').run(item.estimate, item.task_id);
        }
        await tx
          .prepare('UPDATE tasks SET due_date = @due_date, is_today_focus = 0, updated_at = @updated_at WHERE id = @id')
          .run({ id: item.task_id, due_date: targetDate, updated_at: stamp });
      } else if (item.action === 'cancel') {
        await tx
          .prepare(
            'UPDATE tasks SET cancelled_at = @cancelled_at, is_today_focus = 0, updated_at = @updated_at WHERE id = @id',
          )
          .run({ id: item.task_id, cancelled_at: stamp, updated_at: stamp });
      }
    }
  });
  return getDailyPlanResponse(db, date, now);
}

export async function undoCarryover(
  db: Db,
  date: string,
  taskId: string,
  now: Date = new Date(),
): Promise<DailyPlanResponse> {
  const stamp = nowIso();
  await withTransaction(db, async (tx) => {
    const decision = await tx
      .prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers WHERE date = ? AND task_id = ?')
      .get(date, taskId);
    if (!decision) throw AppError.notFound('结转记录');
    const later = await tx.prepare('SELECT id FROM daily_plan_carryovers WHERE task_id = ? AND date > ?').get(taskId, date);
    if (later) throw AppError.conflict('此任务已有后续安排，请先撤销后续决定');
    const snapshot = parseTaskSnapshot(decision.task_snapshot);
    if (snapshot) {
      await tx
        .prepare(
          `UPDATE tasks SET estimated_minutes = @estimate, due_date = @due_date, cancelled_at = @cancelled_at, is_today_focus = @is_today_focus,
             updated_at = @updated_at WHERE id = @id`,
        )
        .run({
          id: taskId,
          estimate: snapshot.estimated_minutes ?? null,
          due_date: snapshot.due_date ?? null,
          cancelled_at: snapshot.cancelled_at ?? null,
          is_today_focus: snapshot.is_today_focus ? 1 : 0,
          updated_at: stamp,
        });
    }
    await tx.prepare('DELETE FROM daily_plan_carryovers WHERE date = ? AND task_id = ?').run(date, taskId);
    await tx.prepare('DELETE FROM daily_task_snapshots WHERE date = ? AND task_id = ?').run(date, taskId);
  });
  return getDailyPlanResponse(db, date, now);
}

export interface ScheduleSuggestionInput {
  use_ai?: boolean;
  focus_task_ids?: string[];
  work_start?: string;
  work_end?: string;
}

function mapSuggestionEntity(row: ScheduleSuggestionRow): ScheduleSuggestionEntity {
  return {
    id: row.id,
    plan_date: row.plan_date,
    items: parseJsonColumn<ScheduleSuggestionItem[]>(row.items_json, []),
    unscheduled: parseJsonColumn<ScheduleSuggestionUnscheduled[]>(row.unscheduled_json, []),
    confirmed_at: row.confirmed_at,
    created_at: row.created_at,
  };
}

async function loadScheduledTaskIds(db: Db, date: string): Promise<Set<string>> {
  const rows = await db
    .prepare<{ task_id: string }>('SELECT DISTINCT task_id FROM events WHERE date = ? AND task_id IS NOT NULL')
    .all(date);
  return new Set(rows.map((row) => row.task_id));
}

async function loadDelegatedTaskIds(db: Db): Promise<Set<string>> {
  const rows = await db
    .prepare<{ source_task_id: string }>(
      `SELECT DISTINCT source_task_id FROM ai_delegations
       WHERE source_task_id IS NOT NULL AND archived_at IS NULL AND returned_to_self_at IS NULL
         AND status NOT IN ('failed', 'cancelled')`,
    )
    .all();
  return new Set(rows.map((row) => row.source_task_id));
}

export async function createScheduleSuggestion(
  db: Db,
  date: string,
  input: ScheduleSuggestionInput,
  now: Date = new Date(),
  resolveModel?: () => Promise<WeeklyAiChannel | null | undefined>,
): Promise<ScheduleSuggestionPreviewResponse> {
  const planRow = await getPlanRow(db, date);
  const workStart = input.work_start ?? planRow?.work_start ?? DEFAULT_WORK_START;
  const workEnd = input.work_end ?? planRow?.work_end ?? DEFAULT_WORK_END;
  if (timeToMinutes(workStart) >= timeToMinutes(workEnd)) {
    throw AppError.badRequest('工作开始时间必须早于结束时间');
  }
  if (input.focus_task_ids && input.focus_task_ids.length > 0) {
    await requireFocusTasks(db, input.focus_task_ids);
  }

  const events = await listEventsForDate(db, date);
  const { free_slots, remaining_minutes } = computeFreeSlots({
    date,
    workStart,
    workEnd,
    now,
    events,
  });

  let focusTasks: Task[];
  if (input.focus_task_ids) {
    focusTasks = await selectTasksByIds(db, input.focus_task_ids);
  } else {
    const planFocusIds = planRow ? parseFocusTaskIds(planRow.focus_task_ids) : null;
    focusTasks = planFocusIds !== null ? await selectTasksByIds(db, planFocusIds) : await listLegacyFocusTasks(db);
  }

  const otherRows = await db
    .prepare<TaskRow>(
      `SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL
       ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at ASC, id ASC`,
    )
    .all();
  const focusIds = new Set(focusTasks.map((task) => task.id));
  const otherTasks = otherRows
    .map(mapTask)
    .filter((task) => !focusIds.has(task.id) && task.due_date !== null && task.due_date <= date);

  const scheduledIds = await loadScheduledTaskIds(db, date);
  const delegatedIds = await loadDelegatedTaskIds(db);

  const capacities = free_slots.map((slot) => ({
    cursor: timeToMinutes(slot.start_time),
    end: timeToMinutes(slot.end_time),
  }));
  const items: ScheduleSuggestionItem[] = [];
  const unscheduled: ScheduleSuggestionUnscheduled[] = [];

  const skipped = new Set((await listCarryoverDecisions(db, date))
    .filter(item => item.action === 'keep' || (item.target_date && item.target_date > date))
    .map(item => item.task_id));
  const tasks = [...focusTasks, ...otherTasks].filter(task => task.status === 'todo' && !skipped.has(task.id));
  const cutoff = new Date(dayBoundsMs(date).start).toISOString();
  const history = await db.prepare<{ estimated_minutes: number; actual: number }>(
    `SELECT t.estimated_minutes, SUM(f.actual_minutes) AS actual
     FROM tasks t JOIN focus_sessions f ON f.task_id = t.id
     WHERE t.status = 'done' AND t.estimated_minutes > 0 AND t.completed_at < ?
       AND f.mode = 'focus' AND f.status = 'completed' AND f.actual_minutes > 0 AND f.ended_at < ?
     GROUP BY t.id, t.estimated_minutes, t.completed_at ORDER BY t.completed_at DESC, t.id LIMIT 30`,
  ).all(cutoff, cutoff);
  const ratios = history.map(row => Number(row.actual) / row.estimated_minutes).sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const medianRatio = ratios.length ? (ratios[mid]! + ratios[ratios.length - 1 - mid]!) / 2 : 1;
  let factor = Math.min(1.5, Math.max(0.75, medianRatio));
  let method: ScheduleSuggestionPreviewResponse['method'] = 'local';
  const eligible = tasks.filter(task => !scheduledIds.has(task.id) && !delegatedIds.has(task.id));
  if (input.use_ai && eligible.length && remaining_minutes > 0) {
    method = 'fallback';
    try {
      const model = await resolveModel?.();
      const result = await model?.suggestBuffer?.({
        samples: ratios.length, medianRatio, availableMinutes: remaining_minutes,
        loadMinutes: eligible.reduce((sum, task) => sum + (task.estimated_minutes ?? DEFAULT_TASK_DURATION_MINUTES), 0),
      });
      if (result && typeof result === 'object' && 'factor' in result &&
          typeof result.factor === 'number' && result.factor >= 0.75 && result.factor <= 1.5) {
        factor = result.factor;
        method = 'ai';
      }
    } catch {
      // Model availability never blocks the local planner.
    }
  }

  for (const task of tasks) {
    if (delegatedIds.has(task.id)) {
      unscheduled.push({ task_id: task.id, title: task.title, reason: '已交给 AI 执行，不自动排期' });
      continue;
    }
    if (scheduledIds.has(task.id)) {
      unscheduled.push({ task_id: task.id, title: task.title, reason: '当日已有日程安排' });
      continue;
    }
    const estimate = task.estimated_minutes ?? DEFAULT_TASK_DURATION_MINUTES;
    const duration = Math.max(1, Math.round(estimate * factor));
    if (items.length >= 50) {
      unscheduled.push({ task_id: task.id, title: task.title, reason: '单次最多安排 50 项' });
      continue;
    }
    const slot = capacities.find((candidate) => candidate.cursor + duration <= candidate.end);
    if (!slot) {
      unscheduled.push({ task_id: task.id, title: task.title, reason: '剩余空档不足' });
      continue;
    }
    const start = slot.cursor;
    const end = start + duration;
    slot.cursor = end;
    items.push({
      task_id: task.id,
      title: task.title,
      date,
      start_time: minutesToTime(start),
      end_time: minutesToTime(end),
      minutes: duration,
      estimated_minutes: estimate,
    });
  }

  const suggestionId = randomUUID();
  const createdAt = nowIso();
  await db
    .prepare(
      `INSERT INTO schedule_suggestions (id, plan_date, items_json, unscheduled_json, confirmed_at, created_events_json, created_at)
       VALUES (@id, @plan_date, @items_json, @unscheduled_json, NULL, NULL, @created_at)`,
    )
    .run({
      id: suggestionId,
      plan_date: date,
      items_json: JSON.stringify(items),
      unscheduled_json: JSON.stringify(unscheduled),
      created_at: createdAt,
    });
  const row = await db.prepare<ScheduleSuggestionRow>('SELECT * FROM schedule_suggestions WHERE id = ?').get(suggestionId);
  if (!row) throw new AppError('INTERNAL_ERROR', 500, '创建排期建议失败');
  return { method, history_count: ratios.length, suggestion: mapSuggestionEntity(row), free_slots, remaining_minutes };
}

export interface ConfirmItemInput {
  task_id: string;
  date?: string;
  start_time: string;
  end_time: string;
}

export async function confirmScheduleSuggestion(
  db: Db,
  date: string,
  suggestionId: string,
  input: { items?: ConfirmItemInput[] },
): Promise<ScheduleSuggestionConfirmResponse> {
  const row = await db
    .prepare<ScheduleSuggestionRow>('SELECT * FROM schedule_suggestions WHERE id = ? AND plan_date = ?')
    .get(suggestionId, date);
  if (!row) throw AppError.notFound('排期建议');
  const storedItems = parseJsonColumn<ScheduleSuggestionItem[]>(row.items_json, []);

  if (row.confirmed_at) {
    return { suggestion: mapSuggestionEntity(row), created_events: parseJsonColumn<Event[]>(row.created_events_json, []), deduplicated: true };
  }
  const finalItems = (input.items ?? storedItems).map(item => {
    const stored = storedItems.find(candidate => candidate.task_id === item.task_id);
    if (!stored || (item.date && item.date !== date)) throw AppError.badRequest('只能调整本次预览中的当日任务');
    const minutes = timeToMinutes(item.end_time) - timeToMinutes(item.start_time);
    if (minutes <= 0) throw AppError.badRequest('结束时间必须晚于开始时间');
    return { ...stored, date, start_time: item.start_time, end_time: item.end_time, minutes };
  });

  const stamp = nowIso();
  const outcome = await withTransaction(db, async (tx) => {
    const claimed = await tx
      .prepare(
        `UPDATE schedule_suggestions SET confirmed_at = @confirmed_at, items_json = @items_json
         WHERE id = @id AND confirmed_at IS NULL`,
      )
      .run({ id: suggestionId, confirmed_at: stamp, items_json: JSON.stringify(finalItems) });
    if (claimed.changes === 0) {
      const fresh = await tx
        .prepare<ScheduleSuggestionRow>('SELECT * FROM schedule_suggestions WHERE id = ?')
        .get(suggestionId);
      if (!fresh) throw AppError.notFound('排期建议');
      const created = parseJsonColumn<Event[]>(fresh.created_events_json, []);
      return { suggestion: mapSuggestionEntity(fresh), created_events: created, deduplicated: true };
    }

    // Serialize competing confirmations and event writes on PostgreSQL. SQLite already owns the write lock.
    if (tx.dialect === 'postgres') await tx.exec('LOCK TABLE events IN SHARE ROW EXCLUSIVE MODE');
    const busy = await listEventsForDate(tx, date);
    const delegated = await loadDelegatedTaskIds(tx);
    const decisions = await listCarryoverDecisions(tx, date);
    const createdEvents: Event[] = [];
    for (const item of finalItems) {
      const task = await tx.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(item.task_id);
      if (!task || task.status !== 'todo' || task.cancelled_at || delegated.has(task.id) ||
          decisions.some(d => d.task_id === task.id && (d.action === 'keep' || (d.target_date && d.target_date > date)))) {
        throw AppError.conflict('任务状态已变更，请重新生成建议');
      }
      if ([...busy, ...createdEvents].some(event => event.all_day || event.task_id === item.task_id ||
          (event.start_time && event.end_time && event.start_time < item.end_time && event.end_time > item.start_time))) {
        throw AppError.conflict('「' + item.title + '」与现有安排冲突，请调整时间或重新生成');
      }
      const eventId = randomUUID();
      const eventDate = item.date || date;
      await tx
        .prepare(
          `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
           VALUES (@id, @title, @date, @start_time, @end_time, 0, @color, @note, @task_id, @created_at, @updated_at)`,
        )
        .run({
          id: eventId,
          title: item.title,
          date: eventDate,
          start_time: item.start_time,
          end_time: item.end_time,
          color: '',
          note: '',
          task_id: item.task_id,
          created_at: stamp,
          updated_at: stamp,
        });
      createdEvents.push({
        id: eventId,
        title: item.title,
        date: eventDate,
        start_time: item.start_time,
        end_time: item.end_time,
        all_day: false,
        color: '',
        note: '',
        task_id: item.task_id,
        created_at: stamp,
        updated_at: stamp,
      });
    }
    await tx
      .prepare('UPDATE schedule_suggestions SET created_events_json = @created_events_json WHERE id = @id')
      .run({ id: suggestionId, created_events_json: JSON.stringify(createdEvents) });
    const fresh = await tx.prepare<ScheduleSuggestionRow>('SELECT * FROM schedule_suggestions WHERE id = ?').get(suggestionId);
    if (!fresh) throw AppError.notFound('排期建议');
    return { suggestion: mapSuggestionEntity(fresh), created_events: createdEvents, deduplicated: false };
  });

  return outcome;
}

export async function getDailyPlanDashboardSummary(
  db: Db,
  date: string,
  now: Date = new Date(),
): Promise<DailyPlanDashboardSummary> {
  const row = await getPlanRow(db, date);
  const plan = mapPlanView(row, date);
  const events = await listEventsForDate(db, date);
  const { remaining_minutes } = computeFreeSlots({
    date,
    workStart: plan.work_start,
    workEnd: plan.work_end,
    now,
    events,
  });
  const carryoverCandidates = await listCarryoverCandidates(db, date);
  return {
    date,
    work_start: plan.work_start,
    work_end: plan.work_end,
    focus_task_ids: plan.focus_task_ids,
    focus_configured: plan.focus_configured,
    skipped_at: plan.skipped_at,
    remaining_minutes,
    carryover_count: carryoverCandidates.length,
  };
}
