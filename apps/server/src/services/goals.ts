import { randomUUID } from 'node:crypto';
import {
  INSIGHTS_OFFSET_MINUTES,
  resolveGoalPeriod,
  validateDeadlineInPeriod,
  type Goal,
  type GoalCreateInput,
  type GoalDetail,
  type GoalLink,
  type GoalLinkTargetSummary,
  type GoalLinkTargetType,
  type GoalMilestone,
  type GoalMilestoneSummary,
  type GoalPeriodType,
  type GoalPriority,
  type GoalProgressMode,
  type GoalProgressNullReason,
  type GoalStatus,
  type GoalTaskSummary,
  type GoalUpdateInput,
} from '@dashboard/shared';
import { withTransaction, type Db } from '../db';
import { mapTask, parseJsonColumn, type AiDelegationRow, type FocusSessionRow, type HabitRow, type TaskRow } from '../db/mappers';
import { AppError } from '../errors';
import { likeContains } from '../validate';
import { resolveSessionIntervals } from './insights/compute';
import { dayEndMs, dayStartMs, localDate, roundTo } from './insights/time';

export const GOAL_TIMEZONE_OFFSET_MINUTES = INSIGHTS_OFFSET_MINUTES;

export interface GoalRow {
  id: string;
  title: string;
  description: string;
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  deadline: string | null;
  priority: GoalPriority;
  status: GoalStatus;
  progress_mode: GoalProgressMode;
  custom_value: number | null;
  custom_target: number | null;
  custom_unit: string;
  completed_at: string | null;
  completed_early: number;
  paused_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface GoalMilestoneRow {
  id: string;
  goal_id: string;
  title: string;
  due_date: string | null;
  status: 'pending' | 'done';
  sort_order: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface GoalLinkRow {
  id: string;
  goal_id: string;
  target_type: GoalLinkTargetType;
  target_id: string;
  created_at: string;
}

function isoAt(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function localDateOf(iso: string | null, offsetMinutes = GOAL_TIMEZONE_OFFSET_MINUTES): string | null {
  return localDate(iso, offsetMinutes);
}

function getGoalRow(db: Db, id: string): Promise<GoalRow | undefined> {
  return db.prepare<GoalRow>('SELECT * FROM goals WHERE id = ?').get(id);
}

async function requireGoalRow(db: Db, id: string): Promise<GoalRow> {
  const row = await getGoalRow(db, id);
  if (!row) throw AppError.notFound('目标');
  return row;
}

function effectiveDeadline(row: Pick<GoalRow, 'deadline' | 'period_end'>): string {
  return row.deadline ?? row.period_end;
}

function mapMilestone(row: GoalMilestoneRow): GoalMilestone {
  return { ...row };
}

async function queryRowsInChunks<T>(
  db: Db,
  column: string,
  ids: string[],
  asyncBuild: (placeholders: string, chunk: string[]) => Promise<T[]>,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const results: T[] = [];
  const chunkSize = 400;
  for (let index = 0; index < unique.length; index += chunkSize) {
    const chunk = unique.slice(index, index + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    results.push(...(await asyncBuild(placeholders, chunk)));
  }
  return results;
}

async function listLinksForGoals(db: Db, goalIds: string[]): Promise<GoalLinkRow[]> {
  if (goalIds.length === 0) return [];
  return queryRowsInChunks<GoalLinkRow>(db, 'goal_id', goalIds, (placeholders, chunk) =>
    db.prepare<GoalLinkRow>(`SELECT * FROM goal_links WHERE goal_id IN (${placeholders})`).all(...chunk),
  );
}

async function listMilestonesForGoals(db: Db, goalIds: string[]): Promise<GoalMilestoneRow[]> {
  if (goalIds.length === 0) return [];
  return queryRowsInChunks<GoalMilestoneRow>(db, 'goal_id', goalIds, (placeholders, chunk) =>
    db
      .prepare<GoalMilestoneRow>(
        `SELECT * FROM goal_milestones WHERE goal_id IN (${placeholders}) ORDER BY sort_order ASC, created_at ASC, id ASC`,
      )
      .all(...chunk),
  );
}

interface TargetLookup {
  tasks: Map<string, TaskRow>;
  habits: Map<string, HabitRow>;
  delegations: Map<string, AiDelegationRow>;
}

async function loadLinkTargets(db: Db, links: GoalLinkRow[]): Promise<TargetLookup> {
  const taskIds = links.filter((link) => link.target_type === 'task').map((link) => link.target_id);
  const habitIds = links.filter((link) => link.target_type === 'habit').map((link) => link.target_id);
  const delegationIds = links
    .filter((link) => link.target_type === 'ai_delegation')
    .map((link) => link.target_id);
  const taskRows = await queryRowsInChunks<TaskRow>(db, 'id', taskIds, (placeholders, chunk) =>
    db.prepare<TaskRow>(`SELECT * FROM tasks WHERE id IN (${placeholders})`).all(...chunk),
  );
  const habitRows = await queryRowsInChunks<HabitRow>(db, 'id', habitIds, (placeholders, chunk) =>
    db.prepare<HabitRow>(`SELECT * FROM habits WHERE id IN (${placeholders})`).all(...chunk),
  );
  const delegationRows = await queryRowsInChunks<AiDelegationRow>(
    db,
    'id',
    delegationIds,
    (placeholders, chunk) =>
      db.prepare<AiDelegationRow>(`SELECT * FROM ai_delegations WHERE accessible = 1 AND id IN (${placeholders})`).all(...chunk),
  );
  return {
    tasks: new Map(taskRows.map((row) => [row.id, row])),
    habits: new Map(habitRows.map((row) => [row.id, row])),
    delegations: new Map(delegationRows.map((row) => [row.id, row])),
  };
}

function summarizeTarget(link: GoalLinkRow, lookup: TargetLookup): GoalLinkTargetSummary {
  if (link.target_type === 'task') {
    const row = lookup.tasks.get(link.target_id);
    if (!row) {
      return { exists: false, title: '已删除任务', status: null, due_date: null, estimated_minutes: null, detail: null };
    }
    const task = mapTask(row);
    return {
      exists: true,
      title: task.title,
      status: task.status,
      due_date: task.due_date,
      estimated_minutes: task.estimated_minutes,
      detail: task.priority,
    };
  }
  if (link.target_type === 'habit') {
    const row = lookup.habits.get(link.target_id);
    if (!row) {
      return { exists: false, title: '已删除习惯', status: null, due_date: null, estimated_minutes: null, detail: null };
    }
    return {
      exists: true,
      title: row.name,
      status: Number(row.archived) === 1 ? 'archived' : 'active',
      due_date: null,
      estimated_minutes: null,
      detail: row.icon || null,
    };
  }
  const row = lookup.delegations.get(link.target_id);
  if (!row) {
    return {
      exists: false,
      title: 'AI 任务不可用',
      status: null,
      due_date: null,
      estimated_minutes: null,
      detail: null,
    };
  }
  return {
    exists: true,
    title: row.title,
    status: row.status,
    due_date: null,
    estimated_minutes: null,
    detail: row.remote_issue_identifier ?? null,
  };
}

interface FocusInterval {
  sessionId: string;
  start: number;
  end: number;
}

interface GoalMetricsContext {
  links: GoalLinkRow[];
  milestones: GoalMilestoneRow[];
  lookup: TargetLookup;
  focusByTask: Map<string, FocusInterval[]>;
  checkinPeriodCount: Map<string, number>;
}

async function loadGoalMetricsContext(db: Db, goalRows: GoalRow[], links: GoalLinkRow[]): Promise<GoalMetricsContext> {
  const lookup = await loadLinkTargets(db, links);
  const milestoneRows = await listMilestonesForGoals(
    db,
    goalRows.map((row) => row.id),
  );
  const taskIds = links.filter((link) => link.target_type === 'task').map((link) => link.target_id);

  const sessionRows = await queryRowsInChunks<FocusSessionRow>(db, 'task_id', taskIds, (placeholders, chunk) =>
    db
      .prepare(
        `SELECT * FROM focus_sessions WHERE task_id IN (${placeholders}) AND status = 'completed' AND mode = 'focus'`,
      )
      .all(...chunk),
  );
  const focusByTask = new Map<string, FocusInterval[]>();
  for (const row of sessionRows) {
    if (!row.task_id) continue;
    const list = focusByTask.get(row.task_id) ?? [];
    for (const interval of resolveSessionIntervals(row)) {
      list.push({ ...interval, sessionId: row.id });
    }
    focusByTask.set(row.task_id, list);
  }

  return {
    links,
    milestones: milestoneRows,
    lookup,
    focusByTask,
    checkinPeriodCount: new Map(),
  };
}

function unionMs(intervals: Array<{ start: number; end: number }>): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let currentStart = sorted[0]!.start;
  let currentEnd = sorted[0]!.end;
  for (let index = 1; index < sorted.length; index += 1) {
    const item = sorted[index]!;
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

function computeGoalView(row: GoalRow, context: GoalMetricsContext): GoalViewInternal {
  const links = context.links.filter((link) => link.goal_id === row.id);
  const milestones = context.milestones.filter((item) => item.goal_id === row.id);
  const taskLinks = links.filter((link) => link.target_type === 'task');
  const linkedTasks: TaskRow[] = [];
  for (const link of taskLinks) {
    const task = context.lookup.tasks.get(link.target_id);
    if (task) linkedTasks.push(task);
  }
  const taskSummary: GoalTaskSummary = { total: linkedTasks.length, done: 0, todo: 0, cancelled: 0 };
  for (const task of linkedTasks) {
    if (task.cancelled_at) taskSummary.cancelled += 1;
    else if (task.status === 'done') taskSummary.done += 1;
    else taskSummary.todo += 1;
  }
  const milestoneSummary: GoalMilestoneSummary = {
    total: milestones.length,
    done: milestones.filter((item) => item.status === 'done').length,
    pending: milestones.filter((item) => item.status === 'pending').length,
    next_due_date:
      milestones
        .filter((item) => item.status === 'pending' && item.due_date)
        .map((item) => item.due_date as string)
        .sort()[0] ?? null,
  };

  let progressPercent: number | null;
  let progressNullReason: GoalProgressNullReason | null = null;
  if (row.progress_mode === 'custom_value') {
    if (row.custom_target === null || row.custom_target <= 0) {
      progressPercent = null;
      progressNullReason = 'custom_target_missing';
    } else {
      const value = row.custom_value ?? 0;
      progressPercent = roundTo(Math.min(1, Math.max(0, value / row.custom_target)) * 100, 1);
    }
  } else {
    const activeCount = taskSummary.done + taskSummary.todo;
    if (activeCount === 0) {
      progressPercent = null;
      progressNullReason = 'no_linked_tasks';
    } else {
      progressPercent = roundTo((taskSummary.done / activeCount) * 100, 1);
    }
  }

  const periodStartMs = dayStartMs(row.period_start, GOAL_TIMEZONE_OFFSET_MINUTES);
  const periodEndMs = dayEndMs(row.period_end, GOAL_TIMEZONE_OFFSET_MINUTES);
  const clippedIntervals: Array<{ start: number; end: number }> = [];
  const investedSessionIds = new Set<string>();
  for (const taskId of taskLinks.map((link) => link.target_id)) {
    for (const interval of context.focusByTask.get(taskId) ?? []) {
      const start = Math.max(interval.start, periodStartMs);
      const end = Math.min(interval.end, periodEndMs);
      if (end > start) {
        clippedIntervals.push({ start, end });
        investedSessionIds.add(interval.sessionId);
      }
    }
  }
  const investedMinutes = roundTo(unionMs(clippedIntervals) / 60_000, 1);

  let habitCheckinCount = 0;
  for (const link of links) {
    if (link.target_type !== 'habit') continue;
    // 只统计位于目标周期内的打卡
    habitCheckinCount += context.checkinPeriodCount.get(`${row.id}|${link.target_id}`) ?? 0;
  }
  const aiDelegationCount = links.filter(
    (link) => link.target_type === 'ai_delegation' && context.lookup.delegations.has(link.target_id),
  ).length;

  const hydratedLinks: GoalLink[] = links.map((link) => ({
    id: link.id,
    goal_id: link.goal_id,
    target_type: link.target_type,
    target_id: link.target_id,
    created_at: link.created_at,
    target: summarizeTarget(link, context.lookup),
  }));

  const effective = effectiveDeadline(row);
  const completedDate = localDateOf(row.completed_at);
  const completedEarly = Boolean(row.completed_at) && completedDate !== null && completedDate < effective;

  return {
    goal: {
      id: row.id,
      title: row.title,
      description: row.description,
      period_type: row.period_type,
      period_start: row.period_start,
      period_end: row.period_end,
      deadline: row.deadline,
      effective_deadline: effective,
      priority: row.priority,
      status: row.status,
      progress_mode: row.progress_mode,
      custom_value: row.custom_value,
      custom_target: row.custom_target,
      custom_unit: row.custom_unit,
      progress_percent: progressPercent,
      progress_null_reason: progressNullReason,
      completed_at: row.completed_at,
      completed_early: completedEarly,
      paused_at: row.paused_at,
      archived_at: row.archived_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      linked_tasks: taskSummary,
      linked_milestones: milestoneSummary,
      invested_minutes: investedMinutes,
      invested_focus_sessions: investedSessionIds.size,
      habit_checkin_count: habitCheckinCount,
      ai_delegation_count: aiDelegationCount,
      links: hydratedLinks,
    },
    milestones: milestones.map(mapMilestone),
  };
}

interface GoalViewInternal {
  goal: Goal;
  milestones: GoalMilestone[];
}

/**
 * 周期内习惯打卡计数按 (goal_id, habit_id) 在加载上下文后补充；
 * 为避免在 metrics context 中混入周期字段，单独构建映射。
 */
async function attachHabitPeriodCounts(
  db: Db,
  goalRows: GoalRow[],
  links: GoalLinkRow[],
  context: GoalMetricsContext,
): Promise<void> {
  const goalById = new Map(goalRows.map((row) => [row.id, row]));
  const habitLinks = links.filter((link) => link.target_type === 'habit');
  const map = new Map<string, number>();
  if (habitLinks.length > 0) {
    const habitIds = [...new Set(habitLinks.map((link) => link.target_id))];
    const rows = await queryRowsInChunks<{ habit_id: string; date: string }>(
      db,
      'habit_id',
      habitIds,
      (placeholders, chunk) =>
        db
          .prepare<{ habit_id: string; date: string }>(
            `SELECT habit_id, date FROM habit_checkins WHERE habit_id IN (${placeholders})`,
          )
          .all(...chunk),
    );
    const byHabit = new Map<string, string[]>();
    for (const row of rows) {
      const list = byHabit.get(row.habit_id) ?? [];
      list.push(row.date);
      byHabit.set(row.habit_id, list);
    }
    for (const link of habitLinks) {
      const goal = goalById.get(link.goal_id);
      if (!goal) continue;
      const dates = byHabit.get(link.target_id) ?? [];
      const count = dates.filter((date) => date >= goal.period_start && date <= goal.period_end).length;
      map.set(`${link.goal_id}|${link.target_id}`, count);
    }
  }
  context.checkinPeriodCount = map;
}

async function buildGoalViews(db: Db, rows: GoalRow[]): Promise<GoalDetail[]> {
  if (rows.length === 0) return [];
  const goalIds = rows.map((row) => row.id);
  const links = await listLinksForGoals(db, goalIds);
  const context = await loadGoalMetricsContext(db, rows, links);
  await attachHabitPeriodCounts(db, rows, links, context);
  return rows.map((row) => {
    const view = computeGoalView(row, context);
    return { ...view.goal, milestones: view.milestones };
  });
}

function stripMilestones(detail: GoalDetail): Goal {
  const { milestones: _milestones, ...goal } = detail;
  return goal;
}

async function validateTargetForLink(
  db: Db,
  targetType: GoalLinkTargetType,
  targetId: string,
): Promise<void> {
  if (targetType === 'task') {
    const row = await db
      .prepare<Pick<TaskRow, 'id' | 'cancelled_at'>>('SELECT id, cancelled_at FROM tasks WHERE id = ?')
      .get(targetId);
    if (!row) throw AppError.notFound('任务');
    if (row.cancelled_at) throw AppError.badRequest('已取消的任务不能关联目标');
    return;
  }
  if (targetType === 'habit') {
    const row = await db.prepare<{ id: string }>('SELECT id FROM habits WHERE id = ?').get(targetId);
    if (!row) throw AppError.notFound('习惯');
    return;
  }
  const row = await db.prepare<{ id: string }>('SELECT id FROM ai_delegations WHERE accessible = 1 AND id = ?').get(targetId);
  if (!row) throw AppError.notFound('AI 任务');
}

async function assertTargetNotLinkedElsewhere(
  db: Db,
  targetType: GoalLinkTargetType,
  targetId: string,
  goalId: string,
): Promise<'none' | 'same'> {
  const existing = await db
    .prepare<GoalLinkRow>('SELECT * FROM goal_links WHERE target_type = ? AND target_id = ?')
    .get(targetType, targetId);
  if (!existing) return 'none';
  if (existing.goal_id === goalId) return 'same';
  const otherGoal = await getGoalRow(db, existing.goal_id);
  throw AppError.conflict('该记录已关联到其他目标，同一记录只能归属一个目标', {
    target_type: targetType,
    target_id: targetId,
    linked_goal_id: existing.goal_id,
    linked_goal_title: otherGoal?.title ?? null,
  });
}

export async function createGoal(
  db: Db,
  input: GoalCreateInput,
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  const period = resolveGoalPeriod({
    period_type: input.period_type,
    period_start: input.period_start,
    period_end: input.period_end,
  });
  if (!period.ok) throw AppError.badRequest(period.error ?? '目标周期无效');
  const deadline = input.deadline ?? null;
  const deadlineError = validateDeadlineInPeriod({
    period_start: period.period_start,
    period_end: period.period_end,
    deadline,
  });
  if (deadlineError) throw AppError.badRequest(deadlineError);

  const progressMode: GoalProgressMode = input.progress_mode ?? 'task_completion';
  if (progressMode === 'custom_value' && (input.custom_target === undefined || input.custom_target === null)) {
    throw AppError.badRequest('自定义数值进度需要填写大于 0 的目标值 custom_target');
  }
  const customValue = progressMode === 'custom_value' ? input.custom_value ?? null : null;
  const customTarget = progressMode === 'custom_value' ? input.custom_target ?? null : null;
  const customUnit = progressMode === 'custom_value' ? input.custom_unit ?? '' : '';

  const stamp = isoAt(nowMs);
  const goalId = randomUUID();
  const milestones = input.milestones ?? [];
  const links = input.links ?? [];
  const seenLinks = new Set<string>();

  const detail = await withTransaction(db, async (tx) => {
    await tx
      .prepare(
        `INSERT INTO goals (id, title, description, period_type, period_start, period_end, deadline, priority, status,
           progress_mode, custom_value, custom_target, custom_unit, completed_at, completed_early, paused_at, archived_at, created_at, updated_at)
         VALUES (@id, @title, @description, @period_type, @period_start, @period_end, @deadline, @priority, 'active',
           @progress_mode, @custom_value, @custom_target, @custom_unit, NULL, 0, NULL, NULL, @created_at, @updated_at)`,
      )
      .run({
        id: goalId,
        title: input.title,
        description: input.description ?? '',
        period_type: input.period_type,
        period_start: period.period_start,
        period_end: period.period_end,
        deadline,
        priority: input.priority ?? 'medium',
        progress_mode: progressMode,
        custom_value: customValue,
        custom_target: customTarget,
        custom_unit: customUnit,
        created_at: stamp,
        updated_at: stamp,
      });
    for (const [index, milestone] of milestones.entries()) {
      await tx
        .prepare(
          `INSERT INTO goal_milestones (id, goal_id, title, due_date, status, sort_order, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
        )
        .run(
          randomUUID(),
          goalId,
          milestone.title,
          milestone.due_date ?? null,
          milestone.sort_order ?? index,
          stamp,
          stamp,
        );
    }
    for (const link of links) {
      const key = `${link.target_type}:${link.target_id}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      await validateTargetForLink(tx, link.target_type, link.target_id);
      await assertTargetNotLinkedElsewhere(tx, link.target_type, link.target_id, goalId);
      const inserted = await tx
        .prepare(
          `INSERT OR IGNORE INTO goal_links (id, goal_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), goalId, link.target_type, link.target_id, stamp);
      if (inserted.changes === 0) {
        const relation = await assertTargetNotLinkedElsewhere(tx, link.target_type, link.target_id, goalId);
        if (relation !== 'same') {
          throw AppError.conflict('目标关联状态已变化，请重试');
        }
      }
    }
    const row = await requireGoalRow(tx, goalId);
    const [view] = await buildGoalViews(tx, [row]);
    if (!view) throw new AppError('INTERNAL_ERROR', 500, '创建目标失败');
    return view;
  });
  return detail;
}

export async function getGoalDetail(db: Db, id: string): Promise<GoalDetail> {
  const row = await requireGoalRow(db, id);
  const [view] = await buildGoalViews(db, [row]);
  if (!view) throw AppError.notFound('目标');
  return view;
}

export interface GoalListFilters {
  status?: GoalStatus;
  exclude_archived?: boolean;
  period_type?: GoalPeriodType;
  priority?: GoalPriority;
  q?: string;
  limit: number;
  offset: number;
}

export async function listGoals(
  db: Db,
  filters: GoalListFilters,
): Promise<{ items: Goal[]; total: number }> {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (filters.status) {
    where.push('status = @status');
    params.status = filters.status;
  }
  if (filters.exclude_archived) {
    where.push("status <> 'archived'");
  }
  if (filters.period_type) {
    where.push('period_type = @period_type');
    params.period_type = filters.period_type;
  }
  if (filters.priority) {
    where.push('priority = @priority');
    params.priority = filters.priority;
  }
  if (filters.q) {
    where.push("(title LIKE @q ESCAPE '\\' OR description LIKE @q ESCAPE '\\')");
    params.q = likeContains(filters.q);
  }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const countRow = Object.keys(params).length
    ? await db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM goals${whereSql}`).get(params)
    : await db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM goals${whereSql}`).get();
  const rows = await db
    .prepare<GoalRow>(
      `SELECT * FROM goals${whereSql}
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
         COALESCE(deadline, period_end) ASC, created_at DESC, id ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: filters.limit, offset: filters.offset });
  const details = await buildGoalViews(db, rows);
  return { items: details.map(stripMilestones), total: countRow?.total ?? 0 };
}

function resolveUpdatePeriod(existing: GoalRow, input: GoalUpdateInput): { period_start: string; period_end: string } {
  const periodTouched =
    input.period_type !== undefined || input.period_start !== undefined || input.period_end !== undefined;
  if (!periodTouched) {
    return { period_start: existing.period_start, period_end: existing.period_end };
  }
  const periodType = input.period_type ?? existing.period_type;
  const periodStart = input.period_start ?? existing.period_start;
  let periodEnd: string | undefined;
  if (input.period_end === null) {
    periodEnd = undefined;
  } else if (input.period_end !== undefined) {
    periodEnd = input.period_end;
  } else if (periodType === 'custom' && existing.period_type === 'custom') {
    periodEnd = existing.period_end;
  } else {
    periodEnd = undefined;
  }
  const resolved = resolveGoalPeriod({
    period_type: periodType,
    period_start: periodStart,
    period_end: periodEnd,
  });
  if (!resolved.ok) throw AppError.badRequest(resolved.error ?? '目标周期无效');
  return { period_start: resolved.period_start, period_end: resolved.period_end };
}

/** 在事务内锁定并重读目标行：PostgreSQL 使用行锁 FOR UPDATE，SQLite 依赖事务串行队列 */
async function lockGoalRow(tx: Db, id: string): Promise<GoalRow> {
  const sql =
    tx.dialect === 'postgres'
      ? 'SELECT * FROM goals WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM goals WHERE id = ?';
  const row = await tx.prepare<GoalRow>(sql).get(id);
  if (!row) throw AppError.notFound('目标');
  return row;
}

export async function updateGoal(
  db: Db,
  id: string,
  input: GoalUpdateInput,
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const existing = await lockGoalRow(tx, id);
    if (existing.status === 'archived') throw AppError.conflict('已归档的目标不可编辑，请先恢复或新建目标');
    const period = resolveUpdatePeriod(existing, input);
    const deadline = input.deadline !== undefined ? input.deadline : existing.deadline;
    const deadlineError = validateDeadlineInPeriod({
      period_start: period.period_start,
      period_end: period.period_end,
      deadline,
    });
    if (deadlineError) throw AppError.badRequest(deadlineError);

    const progressMode = input.progress_mode ?? existing.progress_mode;
    let customValue = input.custom_value !== undefined ? input.custom_value : existing.custom_value;
    let customTarget = input.custom_target !== undefined ? input.custom_target : existing.custom_target;
    let customUnit = input.custom_unit !== undefined ? input.custom_unit : existing.custom_unit;
    if (progressMode === 'task_completion') {
      customValue = null;
      customTarget = null;
      customUnit = '';
    } else {
      if (customTarget === null || customTarget <= 0) {
        throw AppError.badRequest('自定义数值进度需要填写大于 0 的目标值 custom_target');
      }
      if (customValue !== null && customValue < 0) {
        throw AppError.badRequest('自定义进度值不能小于 0');
      }
    }

    const stamp = isoAt(nowMs);
    const effectiveAfter = deadline ?? period.period_end;
    let completedEarly = existing.completed_early;
    if (existing.completed_at) {
      const completedDate = localDateOf(existing.completed_at);
      completedEarly = completedDate !== null && completedDate < effectiveAfter ? 1 : 0;
    }
    const result = await tx
      .prepare(
        `UPDATE goals SET title = @title, description = @description, period_type = @period_type,
           period_start = @period_start, period_end = @period_end, deadline = @deadline, priority = @priority,
           progress_mode = @progress_mode, custom_value = @custom_value, custom_target = @custom_target,
           custom_unit = @custom_unit, completed_early = @completed_early, updated_at = @updated_at
         WHERE id = @id AND status <> 'archived'`,
      )
      .run({
        id,
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        period_type: input.period_type ?? existing.period_type,
        period_start: period.period_start,
        period_end: period.period_end,
        deadline,
        priority: input.priority ?? existing.priority,
        progress_mode: progressMode,
        custom_value: customValue,
        custom_target: customTarget,
        custom_unit: customUnit,
        completed_early: completedEarly,
        updated_at: stamp,
      });
    if (result.changes === 0) throw AppError.conflict('已归档的目标不可编辑，请先恢复或新建目标');
    return getGoalDetail(tx, id);
  });
}

export async function pauseGoal(db: Db, id: string, nowMs: number = Date.now()): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const row = await lockGoalRow(tx, id);
    if (row.status === 'paused') return getGoalDetail(tx, id);
    if (row.status !== 'active') throw AppError.conflict('只有进行中的目标可以暂停');
    const stamp = isoAt(nowMs);
    const result = await tx
      .prepare(
        `UPDATE goals SET status = @status, paused_at = @paused_at, updated_at = @updated_at
         WHERE id = @id AND status = 'active' AND archived_at IS NULL`,
      )
      .run({ id, status: 'paused', paused_at: stamp, updated_at: stamp });
    if (result.changes === 0) throw AppError.conflict('只有进行中的目标可以暂停');
    return getGoalDetail(tx, id);
  });
}

export async function resumeGoal(db: Db, id: string, nowMs: number = Date.now()): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const row = await lockGoalRow(tx, id);
    if (row.status === 'active') return getGoalDetail(tx, id);
    if (row.status !== 'paused') throw AppError.conflict('只有已暂停的目标可以恢复');
    const stamp = isoAt(nowMs);
    const result = await tx
      .prepare(
        `UPDATE goals SET status = @status, paused_at = NULL, updated_at = @updated_at
         WHERE id = @id AND status = 'paused' AND archived_at IS NULL`,
      )
      .run({ id, status: 'active', updated_at: stamp });
    if (result.changes === 0) throw AppError.conflict('只有已暂停的目标可以恢复');
    return getGoalDetail(tx, id);
  });
}

export async function completeGoal(db: Db, id: string, nowMs: number = Date.now()): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const row = await lockGoalRow(tx, id);
    if (row.status === 'archived') throw AppError.conflict('已归档的目标不能直接完成');
    if (row.status === 'completed') return getGoalDetail(tx, id);
    const stamp = isoAt(nowMs);
    const completedDate = localDateOf(stamp);
    const effective = effectiveDeadline(row);
    const early = completedDate !== null && completedDate < effective ? 1 : 0;
    const result = await tx
      .prepare(
        `UPDATE goals SET status = 'completed', completed_at = @completed_at, completed_early = @completed_early,
           paused_at = NULL, updated_at = @updated_at
         WHERE id = @id AND status IN ('active', 'paused') AND archived_at IS NULL`,
      )
      .run({ id, completed_at: stamp, completed_early: early, updated_at: stamp });
    if (result.changes === 0) throw AppError.conflict('目标状态已变更，无法直接完成');
    return getGoalDetail(tx, id);
  });
}

export async function archiveGoal(db: Db, id: string, nowMs: number = Date.now()): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const row = await lockGoalRow(tx, id);
    if (row.status === 'archived') return getGoalDetail(tx, id);
    const stamp = isoAt(nowMs);
    await tx
      .prepare(
        `UPDATE goals SET status = 'archived', archived_at = @archived_at, updated_at = @updated_at
         WHERE id = @id AND status <> 'archived'`,
      )
      .run({ id, archived_at: stamp, updated_at: stamp });
    return getGoalDetail(tx, id);
  });
}

export async function addGoalMilestone(
  db: Db,
  goalId: string,
  input: { title: string; due_date?: string | null; sort_order?: number },
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const goal = await lockGoalRow(tx, goalId);
    if (goal.status === 'archived') throw AppError.conflict('已归档的目标不可编辑');
    let sortOrder = input.sort_order;
    if (sortOrder === undefined) {
      const row = await tx
        .prepare<{ next_order: number | null }>(
          'SELECT MAX(sort_order) AS next_order FROM goal_milestones WHERE goal_id = ?',
        )
        .get(goalId);
      sortOrder = (row?.next_order ?? -1) + 1;
    }
    const stamp = isoAt(nowMs);
    await tx
      .prepare(
        `INSERT INTO goal_milestones (id, goal_id, title, due_date, status, sort_order, completed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
      )
      .run(randomUUID(), goalId, input.title, input.due_date ?? null, sortOrder, stamp, stamp);
    await tx.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(stamp, goalId);
    return getGoalDetail(tx, goalId);
  });
}

export async function updateGoalMilestone(
  db: Db,
  goalId: string,
  milestoneId: string,
  input: { title?: string; due_date?: string | null; sort_order?: number; status?: 'pending' | 'done' },
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const goal = await lockGoalRow(tx, goalId);
    if (goal.status === 'archived') throw AppError.conflict('已归档的目标不可编辑');
    const existing = await tx
      .prepare<GoalMilestoneRow>('SELECT * FROM goal_milestones WHERE id = ? AND goal_id = ?')
      .get(milestoneId, goalId);
    if (!existing) throw AppError.notFound('里程碑');
    const stamp = isoAt(nowMs);
    const status = input.status ?? existing.status;
    let completedAt = existing.completed_at;
    if (status === 'done') completedAt = existing.completed_at ?? stamp;
    if (status === 'pending') completedAt = null;
    await tx
      .prepare(
        `UPDATE goal_milestones SET title = @title, due_date = @due_date, sort_order = @sort_order,
           status = @status, completed_at = @completed_at, updated_at = @updated_at
         WHERE id = @id AND goal_id = @goal_id`,
      )
      .run({
        id: milestoneId,
        goal_id: goalId,
        title: input.title ?? existing.title,
        due_date: input.due_date !== undefined ? input.due_date : existing.due_date,
        sort_order: input.sort_order ?? existing.sort_order,
        status,
        completed_at: completedAt,
        updated_at: stamp,
      });
    await tx.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(stamp, goalId);
    return getGoalDetail(tx, goalId);
  });
}

export async function deleteGoalMilestone(
  db: Db,
  goalId: string,
  milestoneId: string,
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const goal = await lockGoalRow(tx, goalId);
    if (goal.status === 'archived') throw AppError.conflict('已归档的目标不可编辑');
    const result = await tx
      .prepare('DELETE FROM goal_milestones WHERE id = ? AND goal_id = ?')
      .run(milestoneId, goalId);
    if (result.changes === 0) throw AppError.notFound('里程碑');
    await tx.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(isoAt(nowMs), goalId);
    return getGoalDetail(tx, goalId);
  });
}

export async function addGoalLink(
  db: Db,
  goalId: string,
  input: { target_type: GoalLinkTargetType; target_id: string },
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const goal = await lockGoalRow(tx, goalId);
    if (goal.status === 'archived') throw AppError.conflict('已归档的目标不可编辑');
    await validateTargetForLink(tx, input.target_type, input.target_id);
    const relation = await assertTargetNotLinkedElsewhere(tx, input.target_type, input.target_id, goalId);
    if (relation === 'same') return getGoalDetail(tx, goalId);
    const stamp = isoAt(nowMs);
    const inserted = await tx
      .prepare(
        'INSERT OR IGNORE INTO goal_links (id, goal_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), goalId, input.target_type, input.target_id, stamp);
    if (inserted.changes === 0) {
      const retryRelation = await assertTargetNotLinkedElsewhere(tx, input.target_type, input.target_id, goalId);
      if (retryRelation === 'same') return getGoalDetail(tx, goalId);
      throw AppError.conflict('目标关联状态已变化，请重试');
    }
    await tx.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(stamp, goalId);
    return getGoalDetail(tx, goalId);
  });
}

export async function removeGoalLink(
  db: Db,
  goalId: string,
  linkId: string,
  nowMs: number = Date.now(),
): Promise<GoalDetail> {
  return withTransaction(db, async (tx) => {
    const goal = await lockGoalRow(tx, goalId);
    if (goal.status === 'archived') throw AppError.conflict('已归档的目标不可编辑');
    const result = await tx.prepare('DELETE FROM goal_links WHERE id = ? AND goal_id = ?').run(linkId, goalId);
    if (result.changes === 0) throw AppError.notFound('目标关联');
    await tx.prepare('UPDATE goals SET updated_at = ? WHERE id = ?').run(isoAt(nowMs), goalId);
    return getGoalDetail(tx, goalId);
  });
}

export function parseStoredGoalJson<T>(raw: string | null | undefined, fallback: T): T {
  return parseJsonColumn<T>(raw, fallback);
}
