import { createHash, randomUUID } from 'node:crypto';
import {
  INSIGHTS_OFFSET_MINUTES,
  REPLAN_MAX_CHANGES,
  type Event,
  type ReplanAction,
  type ReplanApplyInput,
  type ReplanApplyResult,
  type ReplanChange,
  type ReplanPreviewRequest,
  type ReplanPreviewResponse,
  type WeeklyPlan,
  type WeeklyPlanAllocation,
  type WeeklyPlanApplyInput,
  type WeeklyPlanApplyResult,
  type WeeklyPlanDayCapacity,
  type WeeklyPlanDeferredItem,
  type WeeklyPlanDueGoal,
  type WeeklyPlanDueMilestone,
  type WeeklyPlanFixedEvent,
  type WeeklyPlanFocusItem,
  type WeeklyPlanLeftoverItem,
  type WeeklyPlanPreviewRequest,
  type WeeklyPlanStatus,
} from '@dashboard/shared';
import { withTransaction, type Db } from '../db';
import {
  parseJsonColumn,
  type AiDelegationRow,
  type CarryoverRow,
  type DailyPlanRow,
  type EventRow,
  type TaskRow,
} from '../db/mappers';
import {
  addDays,
  compareDates,
  dateToUtcDay,
  daysBetween,
  minutesToTime,
  timeToMinutes,
} from '../dates';
import { AppError } from '../errors';
import { getPreviousWeekSuggestions } from './goal-insights';
import type { GoalLinkRow, GoalMilestoneRow, GoalRow } from './goals';
import {
  enumerateDates,
  localDate,
  localDateFromMs,
  mondayOf,
  roundTo,
} from './insights/time';

const OFFSET_MINUTES = INSIGHTS_OFFSET_MINUTES;
const WEEK_DAYS = 7;
const DEFAULT_WORK_START = '09:00';
const DEFAULT_WORK_END = '18:00';
const DEFAULT_TASK_MINUTES = 30;
const DEFAULT_BUFFER_RATIO = 0.2;

function isoAt(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function nowParts(nowMs: number): { today: string; minutesNow: number } {
  const today = localDateFromMs(nowMs, OFFSET_MINUTES);
  const shifted = new Date(nowMs + OFFSET_MINUTES * 60_000);
  return { today, minutesNow: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

function requireMondayOrThrow(weekStart: string): void {
  const day = new Date(dateToUtcDay(weekStart) * 86_400_000).getUTCDay();
  if (day !== 1) throw AppError.badRequest('week_start 必须为周一');
}

function resolveBufferRatio(value: number | undefined): number {
  if (value === undefined) return DEFAULT_BUFFER_RATIO;
  if (!Number.isFinite(value) || value < 0 || value > 0.5) {
    throw AppError.badRequest('buffer_ratio 需在 0 到 0.5 之间');
  }
  return value;
}

function resolveWorkOverrides(input: {
  work_start?: string;
  work_end?: string;
}): { workStart?: string; workEnd?: string } {
  if (!input.work_start && !input.work_end) return {};
  const workStart = input.work_start ?? DEFAULT_WORK_START;
  const workEnd = input.work_end ?? DEFAULT_WORK_END;
  if (timeToMinutes(workEnd) <= timeToMinutes(workStart)) {
    throw AppError.badRequest('工作结束时间必须晚于开始时间');
  }
  return { workStart, workEnd };
}

// ---------- 日程时间辅助 ----------

interface EventLike {
  id: string;
  title: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: number | boolean;
  task_id: string | null;
}

function toEventLike(row: EventRow): EventLike {
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    start_time: row.start_time,
    end_time: row.end_time,
    all_day: row.all_day,
    task_id: row.task_id,
  };
}

function isAllDay(event: EventLike): boolean {
  return event.all_day === 1 || event.all_day === true;
}

function isFixedEvent(event: EventLike): boolean {
  return isAllDay(event) || event.task_id === null;
}

function eventDurationMinutes(event: EventLike): number {
  if (!event.start_time || !event.end_time) return 0;
  return Math.max(0, timeToMinutes(event.end_time) - timeToMinutes(event.start_time));
}

function isEventMovable(event: EventLike, today: string, nowMinutes: number): boolean {
  if (isFixedEvent(event)) return false;
  if (compareDates(event.date, today) < 0) return false;
  if (event.date === today && event.start_time && timeToMinutes(event.start_time) <= nowMinutes) return false;
  return true;
}

interface MinuteInterval {
  start: number;
  end: number;
}

function mergeMinuteIntervals(intervals: MinuteInterval[]): MinuteInterval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: MinuteInterval[] = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else merged.push({ ...item });
  }
  return merged;
}

interface DayState {
  date: string;
  work_start: string;
  work_end: string;
  is_past: boolean;
  fixed_minutes: number;
  available_minutes: number;
  buffer_minutes: number;
  allocatable_minutes: number;
  gaps: MinuteInterval[];
}

function computeDayState(input: {
  date: string;
  today: string;
  nowMinutes: number;
  bufferRatio: number;
  workStartOverride?: string;
  workEndOverride?: string;
  dayPlan?: DailyPlanRow;
  events: EventLike[];
}): DayState {
  const { date, today, nowMinutes, bufferRatio } = input;
  const workStart = input.workStartOverride ?? input.dayPlan?.work_start ?? DEFAULT_WORK_START;
  const workEnd = input.workEndOverride ?? input.dayPlan?.work_end ?? DEFAULT_WORK_END;
  const isPast = compareDates(date, today) < 0;
  const startLimit = timeToMinutes(workStart);
  const endLimit = timeToMinutes(workEnd);
  const empty = (): DayState => ({
    date,
    work_start: workStart,
    work_end: workEnd,
    is_past: isPast,
    fixed_minutes: 0,
    available_minutes: 0,
    buffer_minutes: 0,
    allocatable_minutes: 0,
    gaps: [],
  });
  if (isPast || endLimit <= startLimit) return empty();
  let windowStart = startLimit;
  if (date === today) windowStart = Math.max(windowStart, nowMinutes);
  if (windowStart >= endLimit) return empty();
  const windowMinutes = endLimit - windowStart;
  if (input.events.some((event) => isAllDay(event))) {
    return {
      date,
      work_start: workStart,
      work_end: workEnd,
      is_past: isPast,
      fixed_minutes: windowMinutes,
      available_minutes: 0,
      buffer_minutes: 0,
      allocatable_minutes: 0,
      gaps: [],
    };
  }
  const occupied: MinuteInterval[] = [];
  for (const event of input.events) {
    if (!event.start_time || !event.end_time) continue;
    const start = Math.max(windowStart, timeToMinutes(event.start_time));
    const end = Math.min(endLimit, timeToMinutes(event.end_time));
    if (end > start) occupied.push({ start, end });
  }
  const merged = mergeMinuteIntervals(occupied);
  const fixedMinutes = merged.reduce((sum, item) => sum + (item.end - item.start), 0);
  const gaps: MinuteInterval[] = [];
  let cursor = windowStart;
  for (const item of merged) {
    if (item.start > cursor) gaps.push({ start: cursor, end: item.start });
    cursor = Math.max(cursor, item.end);
  }
  if (cursor < endLimit) gaps.push({ start: cursor, end: endLimit });
  const available = gaps.reduce((sum, item) => sum + (item.end - item.start), 0);
  const buffer = Math.round(available * bufferRatio);
  return {
    date,
    work_start: workStart,
    work_end: workEnd,
    is_past: isPast,
    fixed_minutes: fixedMinutes,
    available_minutes: available,
    buffer_minutes: buffer,
    allocatable_minutes: Math.max(0, available - buffer),
    gaps,
  };
}

function dayStateForDate(
  date: string,
  input: {
    today: string;
    nowMinutes: number;
    bufferRatio: number;
    workStartOverride?: string;
    workEndOverride?: string;
    events: EventLike[];
    dailyPlansByDate: Map<string, DailyPlanRow>;
  },
): DayState {
  return computeDayState({
    date,
    today: input.today,
    nowMinutes: input.nowMinutes,
    bufferRatio: input.bufferRatio,
    workStartOverride: input.workStartOverride,
    workEndOverride: input.workEndOverride,
    dayPlan: input.dailyPlansByDate.get(date),
    events: input.events.filter((event) => event.date === date),
  });
}

interface FreeSlot {
  date: string;
  start_time: string;
  end_time: string;
  start_minutes: number;
  end_minutes: number;
  minutes: number;
}

function findFreeSlot(input: {
  startDate: string;
  endDate: string;
  today: string;
  nowMinutes: number;
  bufferRatio: number;
  duration: number;
  events: EventLike[];
  dailyPlansByDate: Map<string, DailyPlanRow>;
  dueDate?: string | null;
  notBefore?: EndPoint | null;
  workStartOverride?: string;
  workEndOverride?: string;
}): FreeSlot | null {
  let from = compareDates(input.startDate, input.today) < 0 ? input.today : input.startDate;
  if (input.notBefore && compareDates(input.notBefore.date, from) > 0) from = input.notBefore.date;
  const dates = enumerateDates(from, input.endDate, 30);
  for (const date of dates) {
    // 已逾期的截止日不再约束新排期（由调用方给出延后建议）
    if (
      input.dueDate &&
      compareDates(input.dueDate, input.today) >= 0 &&
      compareDates(date, input.dueDate) > 0
    ) {
      continue;
    }
    const state = dayStateForDate(date, {
      today: input.today,
      nowMinutes: input.nowMinutes,
      bufferRatio: input.bufferRatio,
      workStartOverride: input.workStartOverride,
      workEndOverride: input.workEndOverride,
      events: input.events,
      dailyPlansByDate: input.dailyPlansByDate,
    });
    if (state.allocatable_minutes < input.duration) continue;
    let remainingCapacity = state.allocatable_minutes;
    for (const gap of state.gaps) {
      const earliest = input.notBefore?.date === date ? Math.max(gap.start, input.notBefore.minutes) : gap.start;
      const gapMinutes = gap.end - earliest;
      if (gapMinutes <= 0) continue;
      const usable = Math.min(gapMinutes, remainingCapacity);
      if (usable >= input.duration) {
        const start = earliest;
        const end = start + input.duration;
        return {
          date,
          start_time: minutesToTime(start),
          end_time: minutesToTime(end),
          start_minutes: start,
          end_minutes: end,
          minutes: input.duration,
        };
      }
      remainingCapacity -= usable;
      if (remainingCapacity <= 0) break;
    }
  }
  return null;
}

// ---------- 周上下文 ----------

interface EndPoint { date: string; minutes: number }

function assertTaskSchedulable(context: Pick<WeekContext, 'taskById' | 'delegatedTaskIds'>, taskId: string): TaskRow {
  const task = context.taskById.get(taskId);
  if (!task) throw AppError.conflict(`任务不存在：${taskId}`);
  if (task.status !== 'todo' || task.cancelled_at) throw AppError.conflict(`任务「${task.title}」已完成或已取消，不可安排`);
  if (context.delegatedTaskIds.has(task.id)) throw AppError.conflict(`任务「${task.title}」已交给 AI 执行，不可安排日程`);
  return task;
}

function eventEndOnDate(event: EventLike, context: Pick<WeekContext, 'dailyPlansByDate' | 'workStartOverride' | 'workEndOverride'>): number {
  if (!isAllDay(event) && event.end_time) return timeToMinutes(event.end_time);
  const workEnd = context.dailyPlansByDate.get(event.date)?.work_end ?? context.workEndOverride;
  return timeToMinutes(workEnd ?? DEFAULT_WORK_END);
}

/** 今日已结束的限时事件（不含全天事件）；全天事件表示当日已被占用，不算结束。 */
function isEventElapsedToday(event: EventLike, today: string, nowMinutes: number): boolean {
  if (event.date !== today) return false;
  if (isAllDay(event)) return false;
  if (!event.end_time) return false;
  return timeToMinutes(event.end_time) <= nowMinutes;
}

/** 某任务在某日是否仍有未结束的日程：过去的日期不算，今日只看未结束事件，全天事件算已占用。 */
function hasUnfinishedEventOnDate(
  events: EventLike[],
  taskId: string,
  date: string,
  today: string,
  nowMinutes: number,
): boolean {
  if (compareDates(date, today) < 0) return false;
  return events.some(
    (event) =>
      event.task_id === taskId &&
      event.date === date &&
      !isEventElapsedToday(event, today, nowMinutes),
  );
}

/** 任务在本周工作时段内已排的时长（与 computeDayState 的占用口径一致，供 week_unreachable 抵扣工作量）。 */
function taskScheduledMinutesWithinWeek(
  context: Pick<
    WeekContext,
    'weekStart' | 'weekEnd' | 'today' | 'nowMinutes' | 'dailyPlansByDate' | 'workStartOverride' | 'workEndOverride'
  >,
  events: EventLike[],
  taskId: string,
): number {
  let total = 0;
  for (const date of enumerateDates(context.weekStart, context.weekEnd, WEEK_DAYS)) {
    const workStart = context.workStartOverride ?? context.dailyPlansByDate.get(date)?.work_start ?? DEFAULT_WORK_START;
    const workEnd = context.workEndOverride ?? context.dailyPlansByDate.get(date)?.work_end ?? DEFAULT_WORK_END;
    const startLimit = timeToMinutes(workStart);
    const endLimit = timeToMinutes(workEnd);
    if (endLimit <= startLimit) continue;
    let windowStart = startLimit;
    if (date === context.today) windowStart = Math.max(windowStart, context.nowMinutes);
    if (windowStart >= endLimit) continue;
    const dayEvents = events.filter((event) => event.task_id === taskId && event.date === date);
    if (dayEvents.length === 0) continue;
    if (dayEvents.some((event) => isAllDay(event))) {
      total += endLimit - windowStart;
      continue;
    }
    const intervals: MinuteInterval[] = [];
    for (const event of dayEvents) {
      if (!event.start_time || !event.end_time) continue;
      const start = Math.max(windowStart, timeToMinutes(event.start_time));
      const end = Math.min(endLimit, timeToMinutes(event.end_time));
      if (end > start) intervals.push({ start, end });
    }
    total += mergeMinuteIntervals(intervals).reduce((sum, item) => sum + (item.end - item.start), 0);
  }
  return total;
}

/** 直接或间接依赖 taskId 的未完成任务（传递闭包，排除自身与已完成/已取消任务）。 */
function findDependentTaskIds(context: Pick<WeekContext, 'dependencies' | 'taskById' | 'delegatedTaskIds'>, taskId: string): string[] {
  const dependents = new Map<string, string[]>();
  for (const [dependentId, deps] of context.dependencies) {
    for (const depId of deps) {
      const list = dependents.get(depId) ?? [];
      list.push(dependentId);
      dependents.set(depId, list);
    }
  }
  const result: string[] = [];
  const seen = new Set<string>([taskId]);
  const queue = [taskId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of dependents.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
      const task = context.taskById.get(next);
      if (!task) continue;
      if (task.status !== 'todo' || task.cancelled_at || context.delegatedTaskIds.has(next)) continue;
      result.push(next);
    }
  }
  return result;
}

/** 已完成的前置忽略；未完成时必须有未来日程，返回所有前置日程中最晚的结束点。 */
function dependencyNotBefore(
  context: Pick<WeekContext, 'today' | 'nowMinutes' | 'taskById' | 'dependencies' | 'delegatedTaskIds' | 'dailyPlansByDate' | 'workStartOverride' | 'workEndOverride'>,
  taskId: string,
  events: EventLike[],
  allocatedEnds?: Map<string, EndPoint>,
  ignoreEventId?: string | null,
): { constraint: EndPoint | null; missing: TaskRow | string | null } {
  let constraint: EndPoint | null = null;
  for (const depId of context.dependencies.get(taskId) ?? []) {
    if (depId === taskId) continue;
    const dep = context.taskById.get(depId);
    if (dep && dep.status === 'done' && !dep.cancelled_at) continue;
    const depEnds: EndPoint[] = [];
    const scheduled = allocatedEnds?.get(depId);
    if (scheduled) depEnds.push(scheduled);
    for (const event of events) {
      if (event.task_id !== depId || event.id === ignoreEventId) continue;
      if (compareDates(event.date, context.today) < 0) continue;
      const end = eventEndOnDate(event, context);
      if (event.date === context.today && end <= context.nowMinutes) continue;
      depEnds.push({ date: event.date, minutes: end });
    }
    if (depEnds.length === 0) return { constraint: null, missing: dep ?? depId };
    for (const point of depEnds) {
      if (!constraint || point.date > constraint.date || (point.date === constraint.date && point.minutes > constraint.minutes)) constraint = point;
    }
  }
  return { constraint, missing: null };
}

interface WeekContext {
  weekStart: string;
  weekEnd: string;
  today: string;
  nowMinutes: number;
  bufferRatio: number;
  workStartOverride?: string;
  workEndOverride?: string;
  tasks: TaskRow[];
  taskById: Map<string, TaskRow>;
  events: EventRow[];
  goals: GoalRow[];
  goalById: Map<string, GoalRow>;
  links: GoalLinkRow[];
  milestones: GoalMilestoneRow[];
  dailyPlans: DailyPlanRow[];
  dailyPlansByDate: Map<string, DailyPlanRow>;
  dependencies: Map<string, string[]>;
  delegatedTaskIds: Set<string>;
  carryovers: CarryoverRow[];
}

async function loadWeekContext(
  db: Db,
  input: {
    weekStart: string;
    weekEnd: string;
    today: string;
    nowMinutes: number;
    bufferRatio: number;
    workStartOverride?: string;
    workEndOverride?: string;
  },
): Promise<WeekContext> {
  const tasks = await db.prepare<TaskRow>('SELECT * FROM tasks').all();
  const events = await db.prepare<EventRow>('SELECT * FROM events').all();
  const goals = await db.prepare<GoalRow>('SELECT * FROM goals').all();
  const links = await db.prepare<GoalLinkRow>('SELECT * FROM goal_links').all();
  const milestones = await db.prepare<GoalMilestoneRow>('SELECT * FROM goal_milestones').all();
  const dailyPlans = await db.prepare<DailyPlanRow>('SELECT * FROM daily_plans').all();
  const depRows = await db
    .prepare<{ task_id: string; depends_on_task_id: string }>('SELECT * FROM task_dependencies')
    .all();
  const delegationRows = await db.prepare<AiDelegationRow>('SELECT * FROM ai_delegations').all();
  const carryovers = await db.prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers').all();

  const delegatedTaskIds = new Set<string>();
  for (const row of delegationRows) {
    if (!row.source_task_id) continue;
    if (row.archived_at !== null || row.returned_to_self_at !== null) continue;
    if (row.status === 'failed' || row.status === 'cancelled') continue;
    delegatedTaskIds.add(row.source_task_id);
  }
  const dependencies = new Map<string, string[]>();
  for (const row of depRows) {
    const list = dependencies.get(row.task_id) ?? [];
    list.push(row.depends_on_task_id);
    dependencies.set(row.task_id, list);
  }
  const dailyPlansByDate = new Map(dailyPlans.map((row) => [row.date, row]));
  return {
    ...input,
    tasks,
    taskById: new Map(tasks.map((row) => [row.id, row])),
    events,
    goals,
    goalById: new Map(goals.map((row) => [row.id, row])),
    links,
    milestones,
    dailyPlans,
    dailyPlansByDate,
    dependencies,
    delegatedTaskIds,
    carryovers,
  };
}

function eventLikes(context: Pick<WeekContext, 'events'>): EventLike[] {
  return context.events.map(toEventLike);
}

function dayStatesForWeek(context: WeekContext): Map<string, DayState> {
  const map = new Map<string, DayState>();
  const events = eventLikes(context);
  for (const date of enumerateDates(context.weekStart, context.weekEnd, WEEK_DAYS)) {
    map.set(
      date,
      dayStateForDate(date, {
        today: context.today,
        nowMinutes: context.nowMinutes,
        bufferRatio: context.bufferRatio,
        workStartOverride: context.workStartOverride,
        workEndOverride: context.workEndOverride,
        events,
        dailyPlansByDate: context.dailyPlansByDate,
      }),
    );
  }
  return map;
}

// ---------- 基线版本 ----------

export async function computeBaselineVersion(db: Db, weekStart: string, weekEnd: string): Promise<string> {
  const tasks = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes,
              completed_at, cancelled_at, updated_at
       FROM tasks ORDER BY id ASC`,
    )
    .all();
  const events = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, title, date, start_time, end_time, all_day, task_id, updated_at FROM events ORDER BY id ASC`,
    )
    .all();
  const goals = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, title, status, period_type, period_start, period_end, deadline, priority, progress_mode,
              custom_value, custom_target, completed_at, updated_at
       FROM goals ORDER BY id ASC`,
    )
    .all();
  const milestones = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, goal_id, title, due_date, status, completed_at, updated_at FROM goal_milestones ORDER BY id ASC`,
    )
    .all();
  const links = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, goal_id, target_type, target_id FROM goal_links ORDER BY id ASC`,
    )
    .all();
  const dailyPlans = await db
    .prepare<Record<string, unknown>>(
      `SELECT date, work_start, work_end, focus_task_ids, skipped_at, updated_at FROM daily_plans ORDER BY date ASC`,
    )
    .all();
  const dependencies = await db
    .prepare<Record<string, unknown>>(
      `SELECT task_id, depends_on_task_id FROM task_dependencies ORDER BY task_id ASC, depends_on_task_id ASC`,
    )
    .all();
  const delegations = await db
    .prepare<Record<string, unknown>>(
      `SELECT id, source_task_id, status, archived_at, returned_to_self_at FROM ai_delegations ORDER BY id ASC`,
    )
    .all();
  const carryovers = await db.prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers ORDER BY id ASC').all();
  const snapshot = {
    carryovers,
    week_start: weekStart,
    week_end: weekEnd,
    tasks,
    events,
    goals,
    milestones,
    links,
    daily_plans: dailyPlans,
    task_dependencies: dependencies,
    ai_delegations: delegations,
  };
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

// ---------- 周计划预览 ----------

function goalEffectiveDeadline(goal: Pick<GoalRow, 'deadline' | 'period_end'>): string {
  return goal.deadline ?? goal.period_end;
}

function computeGoalProgressLocal(
  goal: GoalRow,
  links: GoalLinkRow[],
  taskById: Map<string, TaskRow>,
): number | null {
  if (goal.progress_mode === 'custom_value') {
    if (goal.custom_target === null || goal.custom_target <= 0) return null;
    const value = goal.custom_value ?? 0;
    return roundTo(Math.min(1, Math.max(0, value / goal.custom_target)) * 100, 1);
  }
  let done = 0;
  let todo = 0;
  for (const link of links) {
    if (link.target_type !== 'task') continue;
    const task = taskById.get(link.target_id);
    if (!task || task.cancelled_at) continue;
    if (task.status === 'done') done += 1;
    else todo += 1;
  }
  return done + todo === 0 ? null : roundTo((done / (done + todo)) * 100, 1);
}

const PRIORITY_SCORE: Record<string, number> = { high: 30, medium: 20, low: 10 };

interface CandidateInfo {
  task: TaskRow;
  score: number;
  reason: string;
  goalId: string | null;
  goalTitle: string | null;
  estimatedMinutes: number;
}

function listWeekLeftovers(
  context: WeekContext,
  weekStart: string,
): WeeklyPlanLeftoverItem[] {
  const tasks = context.taskById;
  const previousWeekStart = addDays(weekStart, -7);
  const previousWeekEnd = addDays(weekStart, -1);
  const carryoverByTask = new Map<string, CarryoverRow[]>();
  for (const row of context.carryovers) {
    if (row.date < previousWeekStart || row.date > previousWeekEnd) continue;
    if (row.action !== 'move' && row.action !== 'keep') continue;
    const list = carryoverByTask.get(row.task_id) ?? [];
    list.push(row);
    carryoverByTask.set(row.task_id, list);
  }
  const items: WeeklyPlanLeftoverItem[] = [];
  const seen = new Set<string>();
  for (const task of context.tasks) {
    if (task.status !== 'todo' || task.cancelled_at) continue;
    const dueDate = task.due_date;
    const carryovers = carryoverByTask.get(task.id) ?? [];
    let originalDate: string | null = null;
    let reason = '';
    if (dueDate !== null && compareDates(dueDate, weekStart) < 0) {
      originalDate = dueDate;
      reason = '上周及更早到期未完成';
    } else if (carryovers.length > 0) {
      const last = [...carryovers].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
      if (last && last.target_date && compareDates(last.target_date, context.weekEnd) > 0) continue;
      originalDate = last?.previous_due_date ?? last?.date ?? weekStart;
      reason = '上周结转保留';
    }
    if (!originalDate || seen.has(task.id)) continue;
    void tasks;
    seen.add(task.id);
    items.push({
      task_id: task.id,
      title: task.title,
      due_date: task.due_date,
      original_date: originalDate,
      estimated_minutes: task.estimated_minutes ?? DEFAULT_TASK_MINUTES,
      reason,
    });
  }
  items.sort(
    (a, b) =>
      a.original_date.localeCompare(b.original_date) ||
      (a.due_date ?? '9999-12-31').localeCompare(b.due_date ?? '9999-12-31') ||
      a.task_id.localeCompare(b.task_id),
  );
  return items;
}

function listDueGoalsAndMilestones(
  context: WeekContext,
  weekStart: string,
  weekEnd: string,
): { dueGoals: WeeklyPlanDueGoal[]; dueMilestones: WeeklyPlanDueMilestone[]; goalDueTaskIds: Set<string>; milestoneDueGoalIds: Set<string> } {
  const linksByGoal = new Map<string, GoalLinkRow[]>();
  for (const link of context.links) {
    const list = linksByGoal.get(link.goal_id) ?? [];
    list.push(link);
    linksByGoal.set(link.goal_id, list);
  }
  const dueGoals: WeeklyPlanDueGoal[] = [];
  const dueGoalIds = new Set<string>();
  const dueMilestones: WeeklyPlanDueMilestone[] = [];
  const milestoneDueGoalIds = new Set<string>();
  for (const goal of context.goals) {
    if (goal.status !== 'active' && goal.status !== 'paused') continue;
    const deadline = goalEffectiveDeadline(goal);
    if (compareDates(deadline, weekEnd) <= 0) {
      dueGoalIds.add(goal.id);
      const isOverdue = compareDates(deadline, context.today) < 0;
      let reason = '本周到期目标';
      if (compareDates(deadline, weekStart) < 0) reason = '已逾期未完成目标';
      else if (isOverdue) reason = '已过截止日期';
      dueGoals.push({
        goal_id: goal.id,
        title: goal.title,
        priority: goal.priority,
        effective_deadline: deadline,
        progress_percent: computeGoalProgressLocal(goal, linksByGoal.get(goal.id) ?? [], context.taskById),
        is_overdue: isOverdue,
        days_left: daysBetween(context.today, deadline),
        reason,
      });
    }
    for (const milestone of context.milestones) {
      if (milestone.goal_id !== goal.id || milestone.status !== 'pending' || !milestone.due_date) continue;
      if (compareDates(milestone.due_date, weekEnd) > 0) continue;
      milestoneDueGoalIds.add(goal.id);
      dueMilestones.push({
        goal_id: goal.id,
        milestone_id: milestone.id,
        goal_title: goal.title,
        title: milestone.title,
        due_date: milestone.due_date,
        is_overdue: compareDates(milestone.due_date, context.today) < 0,
        reason: compareDates(milestone.due_date, context.today) < 0 ? '已逾期里程碑' : '本周到期里程碑',
      });
    }
  }
  dueGoals.sort(
    (a, b) => a.effective_deadline.localeCompare(b.effective_deadline) || a.goal_id.localeCompare(b.goal_id),
  );
  dueMilestones.sort(
    (a, b) =>
      a.due_date.localeCompare(b.due_date) ||
      a.goal_id.localeCompare(b.goal_id) ||
      a.milestone_id.localeCompare(b.milestone_id),
  );
  const goalDueTaskIds = new Set<string>();
  for (const link of context.links) {
    if (link.target_type !== 'task') continue;
    if (dueGoalIds.has(link.goal_id) || milestoneDueGoalIds.has(link.goal_id)) {
      goalDueTaskIds.add(link.target_id);
    }
  }
  void weekStart;
  return { dueGoals, dueMilestones, goalDueTaskIds, milestoneDueGoalIds };
}

function buildFixedEventsSummary(context: WeekContext, dayStates: Map<string, DayState>): WeeklyPlanFixedEvent[] {
  const result: WeeklyPlanFixedEvent[] = [];
  for (const event of context.events) {
    if (compareDates(event.date, context.weekStart) < 0 || compareDates(event.date, context.weekEnd) > 0) continue;
    const allDay = isAllDay(event);
    let minutes = eventDurationMinutes(event);
    if (allDay) {
      const day = dayStates.get(event.date);
      minutes =
        day && timeToMinutes(day.work_end) > timeToMinutes(day.work_start)
          ? timeToMinutes(day.work_end) - timeToMinutes(day.work_start)
          : 0;
    }
    result.push({
      event_id: event.id,
      title: event.title,
      date: event.date,
      start_time: event.start_time,
      end_time: event.end_time,
      all_day: allDay,
      task_id: event.task_id,
      minutes,
      fixed: isFixedEvent(toEventLike(event)),
    });
  }
  result.sort(
    (a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.event_id.localeCompare(b.event_id),
  );
  return result;
}

function describeCandidateReason(task: TaskRow, info: {
  leftoverIds: Set<string>;
  goalId: string | null;
  goalDue: boolean;
  milestoneDue: boolean;
  weekEnd: string;
  today: string;
}): string {
  const parts: string[] = [];
  if (info.goalId && info.goalDue) parts.push('关联到期目标');
  else if (info.goalId && info.milestoneDue) parts.push('关联里程碑到期');
  else if (info.goalId) parts.push('关联目标');
  if (info.leftoverIds.has(task.id)) parts.push('上周遗留');
  if (task.due_date) {
    if (compareDates(task.due_date, info.today) < 0) parts.push('已逾期');
    else if (compareDates(task.due_date, info.weekEnd) <= 0) parts.push('本周到期');
  }
  if (parts.length === 0) parts.push(task.priority === 'high' ? '高优先级' : '待办任务');
  return parts.join(' + ');
}

function orderCandidatesWithDependencies(candidates: CandidateInfo[], dependencies: Map<string, string[]>): CandidateInfo[] {
  const byId = new Map(candidates.map((item) => [item.task.id, item]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: CandidateInfo[] = [];
  const sortedRoots = [...candidates].sort(
    (a, b) =>
      b.score - a.score ||
      (a.task.due_date ?? '9999-12-31').localeCompare(b.task.due_date ?? '9999-12-31') ||
      a.task.created_at.localeCompare(b.task.created_at) ||
      a.task.id.localeCompare(b.task.id),
  );
  const visit = (item: CandidateInfo): void => {
    if (visited.has(item.task.id) || visiting.has(item.task.id)) return;
    visiting.add(item.task.id);
    const deps = [...(dependencies.get(item.task.id) ?? [])].sort((a, b) => {
      const depA = byId.get(a)?.score ?? 0;
      const depB = byId.get(b)?.score ?? 0;
      return depB - depA || a.localeCompare(b);
    });
    for (const depId of deps) {
      const depItem = byId.get(depId);
      if (depItem) visit(depItem);
    }
    visiting.delete(item.task.id);
    visited.add(item.task.id);
    ordered.push(item);
  };
  for (const item of sortedRoots) visit(item);
  return ordered;
}

export interface BuiltWeeklyPlan {
  plan: WeeklyPlan;
  baselineVersion: string;
}

async function buildWeeklyPlan(
  db: Db,
  input: WeeklyPlanPreviewRequest,
  nowMs: number,
): Promise<BuiltWeeklyPlan> {
  const { today, minutesNow } = nowParts(nowMs);
  const weekStart = input.week_start ?? mondayOf(today);
  requireMondayOrThrow(weekStart);
  const weekEnd = addDays(weekStart, WEEK_DAYS - 1);
  const bufferRatio = resolveBufferRatio(input.buffer_ratio);
  const { workStart, workEnd } = resolveWorkOverrides(input);
  const context = await loadWeekContext(db, {
    weekStart,
    weekEnd,
    today,
    nowMinutes: minutesNow,
    bufferRatio,
    ...(workStart !== undefined ? { workStartOverride: workStart } : {}),
    ...(workEnd !== undefined ? { workEndOverride: workEnd } : {}),
  });
  const dayStates = dayStatesForWeek(context);
  const baselineVersion = await computeBaselineVersion(db, weekStart, weekEnd);
  const stamp = isoAt(nowMs);

  const leftovers = listWeekLeftovers(context, weekStart);
  const leftoverIds = new Set(leftovers.map((item) => item.task_id));
  const { dueGoals, dueMilestones, goalDueTaskIds, milestoneDueGoalIds } = listDueGoalsAndMilestones(
    context,
    weekStart,
    weekEnd,
  );
  const fixedEvents = buildFixedEventsSummary(context, dayStates);
  const dailyCapacity: WeeklyPlanDayCapacity[] = enumerateDates(weekStart, weekEnd, WEEK_DAYS).map((date) => {
    const state = dayStates.get(date)!;
    return {
      date,
      work_start: state.work_start,
      work_end: state.work_end,
      fixed_minutes: state.fixed_minutes,
      available_minutes: state.available_minutes,
      buffer_minutes: state.buffer_minutes,
      allocatable_minutes: state.allocatable_minutes,
      is_past: state.is_past,
    };
  });

  const linksByGoal = new Map<string, GoalLinkRow[]>();
  const goalByTask = new Map<string, string>();
  for (const link of context.links) {
    const list = linksByGoal.get(link.goal_id) ?? [];
    list.push(link);
    linksByGoal.set(link.goal_id, list);
    if (link.target_type === 'task') {
      const existing = goalByTask.get(link.target_id);
      const goal = context.goalById.get(link.goal_id);
      if (!existing && goal && goal.status !== 'archived') goalByTask.set(link.target_id, link.goal_id);
    }
  }

  // 已有未来日程（今日及之后、本周内）的任务不重复排期
  const scheduledTaskDates = new Map<string, string>();
  for (const event of context.events) {
    if (!event.task_id) continue;
    if (compareDates(event.date, today) < 0) continue;
    if (!scheduledTaskDates.has(event.task_id)) scheduledTaskDates.set(event.task_id, event.date);
  }

  const candidates: CandidateInfo[] = [];
  for (const task of context.tasks) {
    if (task.status !== 'todo' || task.cancelled_at) continue;
    const goalId = goalByTask.get(task.id) ?? null;
    const goalDue = goalDueTaskIds.has(task.id);
    const milestoneDue = goalId !== null && milestoneDueGoalIds.has(goalId);
    const dueThisWeekOrOverdue = task.due_date !== null && compareDates(task.due_date, weekEnd) <= 0;
    if (!dueThisWeekOrOverdue && !leftoverIds.has(task.id) && !goalDue && !milestoneDue) continue;
    let score = PRIORITY_SCORE[task.priority] ?? 20;
    if (task.due_date) {
      if (compareDates(task.due_date, today) < 0) score += 20;
      else if (compareDates(task.due_date, weekEnd) <= 0) score += 10;
    }
    if (leftoverIds.has(task.id)) score += 15;
    if (goalId && goalDue) score += 25;
    if (goalId && milestoneDue) score += 10;
    const goal = goalId ? context.goalById.get(goalId) : undefined;
    candidates.push({
      task,
      score,
      reason: describeCandidateReason(task, {
        leftoverIds,
        goalId,
        goalDue,
        milestoneDue,
        weekEnd,
        today,
      }),
      goalId: goal && goal.status !== 'archived' ? goalId : null,
      goalTitle: goal && goal.status !== 'archived' ? goal.title : null,
      estimatedMinutes: task.estimated_minutes ?? DEFAULT_TASK_MINUTES,
    });
  }
  const ordered = orderCandidatesWithDependencies(candidates, context.dependencies);

  const focusItems: WeeklyPlanFocusItem[] = ordered
    .filter((item) => !context.delegatedTaskIds.has(item.task.id))
    .slice(0, 3)
    .map((item) => ({
      item_id: `task:${item.task.id}`,
      task_id: item.task.id,
      title: item.task.title,
      goal_id: item.goalId,
      goal_title: item.goalTitle,
      priority: item.task.priority,
      reason: item.reason,
      estimated_minutes: item.estimatedMinutes,
      due_date: item.task.due_date,
    }));
  const focusTaskIds = new Set(focusItems.map((item) => item.task_id));

  // 日容量可分配状态（按顺序消耗空档）
  const allocationStates = new Map<
    string,
    { gaps: MinuteInterval[]; remainingAllocatable: number; state: DayState }
  >();
  for (const date of enumerateDates(weekStart, weekEnd, WEEK_DAYS)) {
    const state = dayStates.get(date)!;
    if (state.is_past || state.allocatable_minutes <= 0) continue;
    allocationStates.set(date, {
      gaps: state.gaps.map((gap) => ({ ...gap })),
      remainingAllocatable: state.allocatable_minutes,
      state,
    });
  }
  const allocationDates = [...allocationStates.keys()].sort(compareDates);

  const allocations: WeeklyPlanAllocation[] = [];
  const deferred: WeeklyPlanDeferredItem[] = [];
  const allocatedEnds = new Map<string, EndPoint>();
  const previewEvents = eventLikes(context);
  const nextMonday = addDays(weekEnd, 1);

  for (const item of ordered) {
    const task = item.task;
    if (context.delegatedTaskIds.has(task.id)) {
      deferred.push({
        item_id: `task:${task.id}`,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        estimated_minutes: item.estimatedMinutes,
        reason: 'delegated',
        reason_text: '已交给 AI 执行，不自动排期',
        suggested_date: null,
        impact: '保持 AI 委派状态，不重复占用个人日程',
      });
      continue;
    }
    const existingDate = scheduledTaskDates.get(task.id);
    if (existingDate) {
      deferred.push({
        item_id: `task:${task.id}`,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        estimated_minutes: item.estimatedMinutes,
        reason: 'already_scheduled',
        reason_text: '本周已有日程安排',
        suggested_date: existingDate,
        impact: `已在 ${existingDate} 安排，跳过以避免每日排程重复`,
      });
      continue;
    }
    const dependency = dependencyNotBefore(context, task.id, previewEvents, allocatedEnds);
    if (dependency.missing !== null) {
      const dependencyMissing = typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.title;
      deferred.push({
        item_id: `task:${task.id}`,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        estimated_minutes: item.estimatedMinutes,
        reason: 'dependency',
        reason_text: '依赖任务尚未完成或安排',
        suggested_date: null,
        impact: `需先完成「${dependencyMissing}」后再安排`,
      });
      continue;
    }
    const duration = Math.max(1, item.estimatedMinutes);
    if (allocations.length >= 50) {
      deferred.push({
        item_id: `task:${task.id}`,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        estimated_minutes: duration,
        reason: 'overload',
        reason_text: '单次最多安排 50 项',
        suggested_date: nextMonday,
        impact: '超出单次计划条目上限，建议延后或合并',
      });
      continue;
    }
    let placed = false;
    for (const date of allocationDates) {
      if (compareDates(date, today) < 0) continue;
      // 已逾期或落在计划周之前的截止日不再阻止安排；计划周内的未来截止日只安排到截止日当天
      if (
        task.due_date &&
        compareDates(task.due_date, today) >= 0 &&
        compareDates(task.due_date, weekStart) >= 0 &&
        compareDates(date, task.due_date) > 0
      ) {
        continue;
      }
      if (dependency.constraint && date < dependency.constraint.date) continue;
      const notBefore = dependency.constraint?.date === date ? dependency.constraint.minutes : 0;
      const day = allocationStates.get(date)!;
      if (day.remainingAllocatable < duration) continue;
      const gapIndex = day.gaps.findIndex((gap) => gap.end - Math.max(gap.start, notBefore) >= duration);
      if (gapIndex < 0) continue;
      const gap = day.gaps[gapIndex]!;
      const start = Math.max(gap.start, notBefore);
      const end = start + duration;
      const originalEnd = gap.end;
      day.gaps.splice(gapIndex, 1);
      if (gap.start < start) day.gaps.splice(gapIndex, 0, { start: gap.start, end: start });
      if (end < originalEnd) day.gaps.splice(gap.start < start ? gapIndex + 1 : gapIndex, 0, { start: end, end: originalEnd });
      day.remainingAllocatable -= duration;
      allocations.push({
        allocation_id: `alloc:${weekStart}:${task.id}:${date}:${minutesToTime(start)}`,
        date,
        start_time: minutesToTime(start),
        end_time: minutesToTime(end),
        minutes: duration,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        goal_title: item.goalTitle,
        is_focus: focusTaskIds.has(task.id),
        reason: item.reason,
      });
      allocatedEnds.set(task.id, { date, minutes: end });
      previewEvents.push({
        id: `preview:${task.id}:${date}:${minutesToTime(start)}`,
        title: task.title,
        date,
        start_time: minutesToTime(start),
        end_time: minutesToTime(end),
        all_day: false,
        task_id: task.id,
      });
      placed = true;
      break;
    }
    if (!placed) {
      deferred.push({
        item_id: `task:${task.id}`,
        task_id: task.id,
        title: task.title,
        goal_id: item.goalId,
        estimated_minutes: duration,
        reason: 'overload',
        reason_text: '本周可分配时间不足',
        suggested_date: nextMonday,
        impact:
          task.due_date && compareDates(task.due_date, weekEnd) <= 0
            ? `需 ${duration} 分钟，截止日 ${task.due_date} 前无法容纳，建议延后至 ${nextMonday} 或缩小范围`
            : `需 ${duration} 分钟，本周可分配余量不足，建议延后至 ${nextMonday}`,
      });
    }
  }
  allocations.sort(
    (a, b) => a.date.localeCompare(b.date) || a.start_time.localeCompare(b.start_time) || a.task_id.localeCompare(b.task_id),
  );

  const totals = {
    available_minutes: dailyCapacity.reduce((sum, day) => sum + day.available_minutes, 0),
    buffer_minutes: dailyCapacity.reduce((sum, day) => sum + day.buffer_minutes, 0),
    allocatable_minutes: dailyCapacity.reduce((sum, day) => sum + day.allocatable_minutes, 0),
    planned_minutes: allocations.reduce((sum, item) => sum + item.minutes, 0),
    unallocated_minutes: Math.max(
      0,
      dailyCapacity.reduce((sum, day) => sum + day.allocatable_minutes, 0) -
        allocations.reduce((sum, item) => sum + item.minutes, 0),
    ),
  };

  const previousSuggestions =
    input.include_previous_suggestions === false
      ? []
      : await getPreviousWeekSuggestions(db, weekStart, nowMs, 7);

  const notes = [
    `每日机动余量按可用时间的 ${Math.round(bufferRatio * 100)}% 预留（每日向上取整到分钟）。`,
    '固定日程（全天或未关联任务的日程）计入占用且不会被重排；过去日期与当日已过去时段不会被安排。',
    '已关联进行中 AI 委派的任务不自动排期；已有当日或未来日程的任务不重复排程。',
  ];

  const id = randomUUID();
  const plan: WeeklyPlan = {
    id,
    week_start: weekStart,
    week_end: weekEnd,
    status: 'preview',
    method: 'local',
    baseline_version: baselineVersion,
    created_at: stamp,
    updated_at: stamp,
    confirmed_at: null,
    summary: {
      previous_week_leftovers: {
        count: leftovers.length,
        minutes: leftovers.reduce((sum, item) => sum + item.estimated_minutes, 0),
        items: leftovers,
      },
      due_goals: dueGoals,
      due_milestones: dueMilestones,
      fixed_events: fixedEvents,
      daily_capacity: dailyCapacity,
      totals,
    },
    focus_items: focusItems,
    allocations,
    deferred,
    previous_week_suggestions: previousSuggestions,
    notes,
  };

  await db
    .prepare(
      `UPDATE weekly_plans SET status = 'superseded', updated_at = @updated_at
       WHERE week_start = @week_start AND status = 'preview'`,
    )
    .run({ week_start: weekStart, updated_at: stamp });
  await db
    .prepare(
      `INSERT INTO weekly_plans (id, week_start, week_end, status, method, baseline_version, plan_json, confirmed_at, created_at, updated_at)
       VALUES (@id, @week_start, @week_end, 'preview', 'local', @baseline_version, @plan_json, NULL, @created_at, @updated_at)`,
    )
    .run({
      id,
      week_start: weekStart,
      week_end: weekEnd,
      baseline_version: baselineVersion,
      plan_json: JSON.stringify(plan),
      created_at: stamp,
      updated_at: stamp,
    });

  return { plan, baselineVersion };
}

function withPlanPreview<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return withTransaction(db, async (tx) => {
    if (tx.dialect === 'postgres') await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    return fn(tx);
  });
}

export async function createWeeklyPlanPreview(
  db: Db,
  input: WeeklyPlanPreviewRequest,
  nowMs: number = Date.now(),
): Promise<WeeklyPlan> {
  return withPlanPreview(db, async (tx) => {
    const { plan } = await buildWeeklyPlan(tx, input, nowMs);
    return plan;
  });
}

interface WeeklyPlanRow {
  id: string;
  week_start: string;
  week_end: string;
  status: WeeklyPlanStatus;
  method: 'local';
  baseline_version: string;
  plan_json: string;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapPlanRow(row: WeeklyPlanRow): WeeklyPlan {
  const parsed = parseJsonColumn<WeeklyPlan | null>(row.plan_json, null);
  if (!parsed) throw new AppError('INTERNAL_ERROR', 500, '周计划数据损坏');
  return {
    ...parsed,
    id: row.id,
    week_start: row.week_start,
    week_end: row.week_end,
    status: row.status,
    method: row.method,
    baseline_version: row.baseline_version,
    confirmed_at: row.confirmed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getWeeklyPlan(db: Db, id: string): Promise<WeeklyPlan> {
  const row = await db.prepare<WeeklyPlanRow>('SELECT * FROM weekly_plans WHERE id = ?').get(id);
  if (!row) throw AppError.notFound('周计划');
  return mapPlanRow(row);
}

export async function listWeeklyPlans(
  db: Db,
  filters: { week_start?: string; status?: WeeklyPlanStatus; limit: number; offset: number },
): Promise<{ items: WeeklyPlan[]; total: number }> {
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (filters.week_start) {
    where.push('week_start = @week_start');
    params.week_start = filters.week_start;
  }
  if (filters.status) {
    where.push('status = @status');
    params.status = filters.status;
  }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const totalRow = Object.keys(params).length
    ? await db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM weekly_plans${whereSql}`).get(params)
    : await db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM weekly_plans${whereSql}`).get();
  const rows = await db
    .prepare<WeeklyPlanRow>(
      `SELECT * FROM weekly_plans${whereSql} ORDER BY week_start DESC, created_at DESC, id ASC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: filters.limit, offset: filters.offset });
  return { items: rows.map(mapPlanRow), total: totalRow?.total ?? 0 };
}

// ---------- 周计划应用 ----------

interface AppliedItem {
  task_id: string;
  date: string;
  start_time: string;
  end_time: string;
}

interface ApplicationRow {
  id: string;
  plan_id: string | null;
  week_start: string;
  kind: 'weekly_plan' | 'replan';
  trigger: string | null;
  idempotency_key: string;
  result_json: string;
  created_at: string;
}

async function findApplicationByKey(db: Db, key: string): Promise<ApplicationRow | undefined> {
  return db.prepare<ApplicationRow>('SELECT * FROM weekly_plan_applications WHERE idempotency_key = ?').get(key);
}

async function findApplicationByPlan(db: Db, planId: string): Promise<ApplicationRow | undefined> {
  return db
    .prepare<ApplicationRow>(
      `SELECT * FROM weekly_plan_applications WHERE plan_id = ? AND kind = 'weekly_plan' ORDER BY created_at DESC LIMIT 1`,
    )
    .get(planId);
}

type PlanClock = number | (() => number);

// 基线覆盖所有周。SQLite 通过连接队列串行执行，PostgreSQL 还需隔离其他连接的业务写入。
function withPlanWrite<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return withTransaction(db, async (tx) => {
    if (tx.dialect === 'postgres') {
      await tx.exec(`LOCK TABLE tasks, events, daily_plans, daily_plan_carryovers, goals, goal_milestones,
        goal_links, task_dependencies, ai_delegations, weekly_plans IN SHARE ROW EXCLUSIVE MODE`);
    }
    return fn(tx);
  });
}

function assertFutureSlot(date: string, startTime: string, today: string, minutesNow: number): void {
  if (date < today || (date === today && timeToMinutes(startTime) < minutesNow)) {
    throw AppError.conflict('不能安排到过去日期或已开始的时段，请重新预览', { date, start_time: startTime });
  }
}

function parseDailyPlanFocusIds(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return null;
  const parsed = parseJsonColumn<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

function intervalOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number },
): boolean {
  return a.start < b.end && a.end > b.start;
}

export async function applyWeeklyPlan(
  db: Db,
  planId: string,
  input: WeeklyPlanApplyInput,
  clock: PlanClock = Date.now,
): Promise<WeeklyPlanApplyResult> {
  return withPlanWrite(db, async (tx) => {
    const existingByKey = await findApplicationByKey(tx, input.idempotency_key);
    if (existingByKey) {
      if (existingByKey.kind !== 'weekly_plan' || existingByKey.plan_id !== planId) {
        throw AppError.conflict('幂等键已被其他计划使用', { idempotency_key: input.idempotency_key });
      }
      const stored = parseJsonColumn<WeeklyPlanApplyResult>(existingByKey.result_json, {} as WeeklyPlanApplyResult);
      return { ...stored, deduplicated: true };
    }

    const row = await tx.prepare<WeeklyPlanRow>('SELECT * FROM weekly_plans WHERE id = ?').get(planId);
    if (!row) throw AppError.notFound('周计划');
    if (row.status === 'superseded') {
      throw AppError.conflict('周计划预览已被更新的预览替代，请重新生成预览');
    }
    if (row.status === 'confirmed') {
      const application = await findApplicationByPlan(tx, planId);
      if (!application) throw AppError.conflict('周计划已确认，无法重复应用');
      const stored = parseJsonColumn<WeeklyPlanApplyResult>(application.result_json, {} as WeeklyPlanApplyResult);
      return { ...stored, plan: mapPlanRow(row), deduplicated: true };
    }
    if (input.baseline_version !== row.baseline_version) {
      throw AppError.conflict('基线版本不匹配，请重新获取周计划预览', {
        expected: row.baseline_version,
        received: input.baseline_version,
      });
    }
    const currentBaseline = await computeBaselineVersion(tx, row.week_start, row.week_end);
    if (currentBaseline !== row.baseline_version) {
      throw AppError.conflict('业务数据已发生变化，请重新生成周计划预览', {
        expected: row.baseline_version,
        current: currentBaseline,
      });
    }

    const plan = mapPlanRow(row);
    const nowMs = typeof clock === 'function' ? clock() : clock;
    const { today, minutesNow } = nowParts(nowMs);
    const stamp = isoAt(nowMs);
    const finalItems: AppliedItem[] =
      input.items ??
      plan.allocations.map((allocation) => ({
        task_id: allocation.task_id,
        date: allocation.date,
        start_time: allocation.start_time,
        end_time: allocation.end_time,
      }));

    for (const item of finalItems) {
      if (compareDates(item.date, row.week_start) < 0 || compareDates(item.date, row.week_end) > 0) {
        throw AppError.badRequest(`日程日期 ${item.date} 不在周计划范围内（${row.week_start} ~ ${row.week_end}）`);
      }
      assertFutureSlot(item.date, item.start_time, today, minutesNow);
    }
    for (const focus of input.daily_focus ?? []) {
      if (compareDates(focus.date, row.week_start) < 0 || compareDates(focus.date, row.week_end) > 0) {
        throw AppError.badRequest(`每日计划日期 ${focus.date} 不在周计划范围内`);
      }
      if (compareDates(focus.date, today) < 0) {
        throw AppError.conflict(`不能修改过去日期（${focus.date}）的每日计划`);
      }
    }

    const writeEvents = input.write_events !== false;
    const writeDailyPlans = input.write_daily_plans !== false;


    const delegatedRows = await tx
      .prepare<AiDelegationRow>('SELECT * FROM ai_delegations')
      .all();
    const delegatedTaskIds = new Set<string>();
    for (const delegation of delegatedRows) {
      if (!delegation.source_task_id) continue;
      if (delegation.archived_at !== null || delegation.returned_to_self_at !== null) continue;
      if (delegation.status === 'failed' || delegation.status === 'cancelled') continue;
      delegatedTaskIds.add(delegation.source_task_id);
    }

    const assertItemSchedulable = async (taskId: string): Promise<TaskRow> => {
      const task = await tx.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(taskId);
      if (!task) throw AppError.conflict(`任务不存在，请重新生成周计划预览：${taskId}`);
      if (task.status !== 'todo' || task.cancelled_at) {
        throw AppError.conflict(`任务「${task.title}」状态已变更，请重新生成周计划预览`);
      }
      if (delegatedTaskIds.has(task.id)) {
        throw AppError.conflict(`任务「${task.title}」已交给 AI 执行，不可安排日程`);
      }
      return task;
    };
    for (const item of finalItems) await assertItemSchedulable(item.task_id);
    const eventRows = await tx.prepare<EventRow>('SELECT * FROM events').all();
    const eventState: EventLike[] = eventRows.map(toEventLike);

    // 逐条按提交顺序校验依赖：后继起点不得早于所有前置的结束点
    const orderTasks = await tx.prepare<TaskRow>('SELECT * FROM tasks').all();
    const orderDeps = await tx.prepare<{ task_id: string; depends_on_task_id: string }>('SELECT task_id, depends_on_task_id FROM task_dependencies').all();
    const orderPlans = await tx.prepare<DailyPlanRow>('SELECT * FROM daily_plans').all();
    const orderDependencies = new Map<string, string[]>();
    for (const row of orderDeps) {
      const list = orderDependencies.get(row.task_id) ?? [];
      list.push(row.depends_on_task_id);
      orderDependencies.set(row.task_id, list);
    }
    const orderContext = {
      today,
      nowMinutes: minutesNow,
      taskById: new Map(orderTasks.map((row) => [row.id, row])),
      dependencies: orderDependencies,
      delegatedTaskIds,
      dailyPlansByDate: new Map(orderPlans.map((row) => [row.date, row])),
      workStartOverride: undefined,
      workEndOverride: undefined,
    };
    const orderedEnds = new Map<string, EndPoint>();
    for (const item of finalItems) {
      const dependency = dependencyNotBefore(orderContext, item.task_id, eventState, orderedEnds);
      if (dependency.missing !== null) {
        const missing = typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.title;
        throw AppError.conflict(`需先为前置任务「${missing}」安排日程，再确认「${item.task_id}」`, {
          task_id: item.task_id,
          dependency_id: typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.id,
        });
      }
      const start = timeToMinutes(item.start_time);
      if (
        dependency.constraint &&
        (item.date < dependency.constraint.date ||
          (item.date === dependency.constraint.date && start < dependency.constraint.minutes))
      ) {
        throw AppError.conflict(`前置任务到 ${dependency.constraint.date} ${minutesToTime(dependency.constraint.minutes)} 才结束，不能把「${item.task_id}」排到更早的 ${item.date} ${item.start_time}`, {
          task_id: item.task_id,
          date: item.date,
          start_time: item.start_time,
        });
      }
      orderedEnds.set(item.task_id, { date: item.date, minutes: timeToMinutes(item.end_time) });
    }
    const createdEvents: Event[] = [];
    const deduplicatedItems: Array<{ task_id: string; date: string; reason: string }> = [];

    if (writeEvents) {
      for (const item of finalItems) {
        const task = await assertItemSchedulable(item.task_id);
        const sameTaskSameDay = eventState.find(
          (event) => event.task_id === task.id && event.date === item.date,
        );
        if (sameTaskSameDay) {
          deduplicatedItems.push({
            task_id: task.id,
            date: item.date,
            reason: `当日已有该任务日程（${sameTaskSameDay.start_time ?? '全天'}-${sameTaskSameDay.end_time ?? ''}），跳过避免重复`,
          });
          continue;
        }
        const start = timeToMinutes(item.start_time);
        const end = timeToMinutes(item.end_time);
        if (end <= start) throw AppError.badRequest('结束时间必须晚于开始时间');
        const dayEvents = eventState.filter((event) => event.date === item.date);
        if (dayEvents.some((event) => isAllDay(event))) {
          throw AppError.conflict(`「${item.date}」存在全天日程，无法安排「${task.title}」`, {
            date: item.date,
            task_id: task.id,
          });
        }
        const conflict = dayEvents.find(
          (event) =>
            event.start_time &&
            event.end_time &&
            intervalOverlap(
              { start, end },
              { start: timeToMinutes(event.start_time), end: timeToMinutes(event.end_time) },
            ),
        );
        if (conflict) {
          throw AppError.conflict(`「${task.title}」与现有日程「${conflict.title}」时间冲突`, {
            date: item.date,
            task_id: task.id,
            conflicting_event_id: conflict.id,
          });
        }
        const eventId = randomUUID();
        const created: Event = {
          id: eventId,
          title: task.title,
          date: item.date,
          start_time: item.start_time,
          end_time: item.end_time,
          all_day: false,
          color: '',
          note: '周计划',
          task_id: task.id,
          created_at: stamp,
          updated_at: stamp,
        };
        await tx
          .prepare(
            `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
             VALUES (@id, @title, @date, @start_time, @end_time, 0, @color, @note, @task_id, @created_at, @updated_at)`,
          )
          .run({
            id: created.id,
            title: created.title,
            date: created.date,
            start_time: created.start_time,
            end_time: created.end_time,
            color: created.color,
            note: created.note,
            task_id: created.task_id,
            created_at: stamp,
            updated_at: stamp,
          });
        createdEvents.push(created);
        eventState.push(toEventLike({ ...created, all_day: 0 } as unknown as EventRow));
      }
    }

    const dailyPlanResults: WeeklyPlanApplyResult['daily_plans'] = [];
    const focusByDate = new Map<string, string[]>();
    if (writeDailyPlans) {
      if (input.daily_focus && input.daily_focus.length > 0) {
        for (const focus of input.daily_focus) {
          for (const taskId of focus.focus_task_ids) {
            await assertItemSchedulable(taskId);
          }
          focusByDate.set(focus.date, [...focus.focus_task_ids]);
        }
      } else {
        for (const item of finalItems) {
          if (compareDates(item.date, today) < 0) continue;
          const list = focusByDate.get(item.date) ?? [];
          if (list.length < 3 && !list.includes(item.task_id)) list.push(item.task_id);
          focusByDate.set(item.date, list);
        }
      }
      const capacityByDate = new Map(plan.summary.daily_capacity.map((day) => [day.date, day]));
      for (const date of [...focusByDate.keys()].sort(compareDates)) {
        const focusIds = focusByDate.get(date) ?? [];
        if (focusIds.length === 0) continue;
        const existing = await tx.prepare<DailyPlanRow>('SELECT * FROM daily_plans WHERE date = ?').get(date);
        const previousFocus = existing ? parseDailyPlanFocusIds(existing.focus_task_ids) : null;
        const sameFocus =
          existing !== undefined &&
          previousFocus !== null &&
          previousFocus.length === focusIds.length &&
          previousFocus.every((id, index) => id === focusIds[index]);
        if (sameFocus) {
          dailyPlanResults.push({
            date,
            focus_task_ids: focusIds,
            created: false,
            previous_focus_task_ids: previousFocus,
            deduplicated: true,
          });
          continue;
        }
        const capacity = capacityByDate.get(date);
        const workStart = existing?.work_start ?? capacity?.work_start ?? DEFAULT_WORK_START;
        const workEnd = existing?.work_end ?? capacity?.work_end ?? DEFAULT_WORK_END;
        if (existing) {
          await tx
            .prepare('UPDATE daily_plans SET focus_task_ids = @focus_task_ids, updated_at = @updated_at WHERE date = @date')
            .run({ date, focus_task_ids: JSON.stringify(focusIds), updated_at: stamp });
        } else {
          await tx
            .prepare(
              `INSERT INTO daily_plans (date, work_start, work_end, focus_task_ids, skipped_at, created_at, updated_at)
               VALUES (@date, @work_start, @work_end, @focus_task_ids, NULL, @created_at, @updated_at)`,
            )
            .run({
              date,
              work_start: workStart,
              work_end: workEnd,
              focus_task_ids: JSON.stringify(focusIds),
              created_at: stamp,
              updated_at: stamp,
            });
        }
        dailyPlanResults.push({
          date,
          focus_task_ids: focusIds,
          created: existing === undefined,
          previous_focus_task_ids: previousFocus,
          deduplicated: false,
        });
      }
    }

    const activeGoalRows = await tx
      .prepare<Pick<GoalRow, 'id'>>("SELECT id FROM goals WHERE status <> 'archived'")
      .all();
    const activeGoalIds = new Set(activeGoalRows.map((goal) => goal.id));
    const applyLinks = await tx
      .prepare<GoalLinkRow>("SELECT * FROM goal_links WHERE target_type = 'task' ORDER BY created_at ASC")
      .all();
    const goalByTaskForApply = new Map<string, string>();
    for (const link of applyLinks) {
      if (!activeGoalIds.has(link.goal_id) || goalByTaskForApply.has(link.target_id)) continue;
      goalByTaskForApply.set(link.target_id, link.goal_id);
    }
    const focusIdsForApply = focusByDate;

    // 确认后计划反映用户实际提交的分配与时长，刷新和幂等重放读取同一份数据
    const confirmedAllocations: WeeklyPlanAllocation[] = finalItems.map((item, index) => {
      const start = timeToMinutes(item.start_time);
      const end = timeToMinutes(item.end_time);
      const matched = plan.allocations.find(
        (allocation) => allocation.task_id === item.task_id && allocation.date === item.date,
      );
      const task = orderContext.taskById.get(item.task_id);
      const goalId = matched?.goal_id ?? goalByTaskForApply.get(item.task_id) ?? null;
      return {
        allocation_id: `alloc:${row.week_start}:${item.task_id}:${item.date}:${item.start_time}`,
        date: item.date,
        start_time: item.start_time,
        end_time: item.end_time,
        minutes: Math.max(0, end - start),
        task_id: item.task_id,
        title: task?.title ?? matched?.title ?? '',
        goal_id: goalId,
        goal_title: goalId ? (plan.allocations.find((allocation) => allocation.goal_id === goalId)?.goal_title ?? null) : null,
        is_focus: focusIdsForApply?.get(item.date)?.includes(item.task_id) ?? matched?.is_focus ?? false,
        reason: matched?.reason ?? '按确认的分配写入',
      };
    });
    const confirmedPlanned = confirmedAllocations.reduce((sum, allocation) => sum + allocation.minutes, 0);
    const updatedPlan: WeeklyPlan = {
      ...plan,
      allocations: confirmedAllocations,
      summary: {
        ...plan.summary,
        totals: {
          ...plan.summary.totals,
          planned_minutes: confirmedPlanned,
          unallocated_minutes: Math.max(0, plan.summary.totals.allocatable_minutes - confirmedPlanned),
        },
      },
      status: 'confirmed',
      confirmed_at: stamp,
      updated_at: stamp,
    };
    await tx
      .prepare(
        `UPDATE weekly_plans SET status = 'confirmed', confirmed_at = @confirmed_at,
           plan_json = @plan_json, updated_at = @updated_at WHERE id = @id`,
      )
      .run({
        id: planId,
        confirmed_at: stamp,
        plan_json: JSON.stringify(updatedPlan),
        updated_at: stamp,
      });

    const result: WeeklyPlanApplyResult = {
      plan: updatedPlan,
      created_events: createdEvents,
      deduplicated_items: deduplicatedItems,
      daily_plans: dailyPlanResults,
      deduplicated: false,
      applied_at: stamp,
    };
    await tx
      .prepare(
        `INSERT INTO weekly_plan_applications (id, plan_id, week_start, kind, trigger, idempotency_key, result_json, created_at)
         VALUES (?, ?, ?, 'weekly_plan', NULL, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        planId,
        row.week_start,
        input.idempotency_key,
        JSON.stringify(result),
        stamp,
      );
    return result;
  });
}

// ---------- 动态重排预览 ----------

interface ReplanPreviewBuild {
  preview: ReplanPreviewResponse;
  context: WeekContext;
  dayStates: Map<string, DayState>;
}

function buildPreserved(context: WeekContext, dayStates: Map<string, DayState>): ReplanPreviewResponse['preserved'] {
  const fixed = buildFixedEventsSummary(context, dayStates).filter((event) => event.fixed);
  const pastDates: string[] = [];
  for (const date of enumerateDates(context.weekStart, context.weekEnd, WEEK_DAYS)) {
    if (compareDates(date, context.today) < 0) pastDates.push(date);
  }
  return {
    fixed_events: fixed,
    past_dates: pastDates,
    note: '固定日程（全天或未关联任务的日程）与过去日期（含当日已过时段）受保护，重排只调整可移动的未来任务日程或任务截止日期。',
  };
}

function makeChange(input: {
  task: { id: string; title: string };
  action: ReplanAction;
  eventId?: string | null;
  before?: Partial<ReplanChange['before']>;
  after?: Partial<ReplanChange['after']>;
  date?: string;
  start_time?: string;
  end_time?: string;
  target_date?: string;
  minutesDelta?: number | null;
  reason: string;
  impact: string;
  changeId: string;
}): ReplanChange {
  return {
    change_id: input.changeId,
    action: input.action,
    task_id: input.task.id,
    event_id: input.eventId ?? null,
    title: input.task.title,
    before: {
      event_id: input.eventId ?? null,
      date: input.before?.date ?? null,
      start_time: input.before?.start_time ?? null,
      end_time: input.before?.end_time ?? null,
      due_date: input.before?.due_date ?? null,
    },
    after: {
      date: input.after?.date ?? null,
      start_time: input.after?.start_time ?? null,
      end_time: input.after?.end_time ?? null,
      due_date: input.after?.due_date ?? null,
    },
    minutes_delta: input.minutesDelta ?? null,
    reason: input.reason,
    impact: input.impact,
    ...(input.date !== undefined ? { date: input.date } : {}),
    ...(input.start_time !== undefined ? { start_time: input.start_time } : {}),
    ...(input.end_time !== undefined ? { end_time: input.end_time } : {}),
    ...(input.target_date !== undefined ? { target_date: input.target_date } : {}),
  };
}

function summaryFromState(input: {
  context: WeekContext;
  dayStates: Map<string, DayState>;
  events: EventLike[];
  extra?: { reclaimed_minutes?: number; deferred_minutes?: number; overload?: boolean };
}): ReplanPreviewResponse['summary'] {
  const available = [...input.dayStates.values()]
    .filter((day) => !day.is_past && compareDates(day.date, input.context.today) >= 0)
    .reduce((sum, day) => sum + day.available_minutes, 0);
  const weekEventMinutes = input.events
    .filter(
      (event) =>
        event.task_id !== null &&
        compareDates(event.date, input.context.weekStart) >= 0 &&
        compareDates(event.date, input.context.weekEnd) <= 0,
    )
    .reduce((sum, event) => sum + eventDurationMinutes(event), 0);
  return {
    available_minutes: available,
    allocated_minutes: weekEventMinutes,
    reclaimed_minutes: input.extra?.reclaimed_minutes ?? 0,
    deferred_minutes: input.extra?.deferred_minutes ?? 0,
    overload: input.extra?.overload ?? false,
  };
}

function detectConsecutiveDelays(context: WeekContext, taskId: string): { count: number; dates: string[]; task: TaskRow | undefined } {
  const task = context.taskById.get(taskId);
  const rows = context.carryovers
    .filter((row) => row.task_id === taskId && (row.action === 'move' || row.action === 'keep'))
    .sort((a, b) => a.date.localeCompare(b.date));
  const dates = [...new Set(rows.map((row) => row.date))];
  let count = rows.length;
  if (task && task.due_date && compareDates(task.due_date, context.today) < 0 && rows.length === 0) {
    count = 1;
    dates.push(task.due_date);
  } else if (task && task.due_date && compareDates(task.due_date, context.today) < 0) {
    count += 1;
    dates.push(context.today);
  }
  return { count, dates, task };
}

function buildReplanPreviewInternal(
  db: Db,
  context: WeekContext,
  dayStates: Map<string, DayState>,
  baselineVersion: string,
  input: { trigger: ReplanPreviewRequest['trigger']; taskId?: string; weekStart: string },
): ReplanPreviewResponse {
  const events = eventLikes(context);
  const eventState: EventLike[] = events.map((event) => ({ ...event }));
  const preserved = buildPreserved(context, dayStates);
  const nextMonday = addDays(context.weekEnd, 1);
  const nextWeekEnd = addDays(nextMonday, WEEK_DAYS - 1);
  const freeSlotParams = {
    today: context.today,
    nowMinutes: context.nowMinutes,
    bufferRatio: context.bufferRatio,
    dailyPlansByDate: context.dailyPlansByDate,
    workStartOverride: context.workStartOverride,
    workEndOverride: context.workEndOverride,
  };
  const changes: ReplanChange[] = [];
  const nextActions: ReplanPreviewResponse['next_actions'] = [];
  let detected: Record<string, unknown> = {};
  let reclaimed = 0;
  let deferredMinutes = 0;
  let overload = false;

  const task = input.taskId ? context.taskById.get(input.taskId) : undefined;
  if (input.trigger !== 'week_unreachable' && !task) {
    throw AppError.notFound('任务');
  }
  if (task && input.trigger === 'urgent_insert') {
    assertTaskSchedulable(context, task.id);
  }

  const weekHorizonStart = compareDates(context.today, context.weekStart) > 0 ? context.today : context.weekStart;
  const weekEvents = (): EventLike[] => eventState;
  const addEvent = (event: EventLike): void => {
    eventState.push(event);
  };
  const removeEvent = (eventId: string): void => {
    const index = eventState.findIndex((event) => event.id === eventId);
    if (index >= 0) eventState.splice(index, 1);
  };

  // 被移动任务的后继若排到了新的前置结束时间之前，联动顺延到下周；无法安排时留给 apply 阶段复核回滚
  const cascadeDependents = (movedTaskId: string): void => {
    const dependents = findDependentTaskIds(context, movedTaskId);
    for (let pass = 0; pass < dependents.length + 1; pass += 1) {
      let movedAny = false;
      for (const depId of dependents) {
        const depTask = context.taskById.get(depId);
        if (!depTask) continue;
        const dependency = dependencyNotBefore(context, depId, eventState);
        if (dependency.missing !== null || !dependency.constraint) continue;
        const constraint = dependency.constraint;
        const movable = eventState
          .filter((event) => event.task_id === depId && isEventMovable(event, context.today, context.nowMinutes))
          .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
        for (const event of movable) {
          const start = event.start_time ? timeToMinutes(event.start_time) : 0;
          const violates =
            compareDates(event.date, constraint.date) < 0 ||
            (event.date === constraint.date && start < constraint.minutes);
          if (!violates) continue;
          if (changes.length >= REPLAN_MAX_CHANGES) return;
          const duration = eventDurationMinutes(event) || (depTask.estimated_minutes ?? DEFAULT_TASK_MINUTES);
          const slot = findFreeSlot({
            ...freeSlotParams,
            startDate: nextMonday,
            endDate: nextWeekEnd,
            duration,
            events: eventState.filter((candidate) => candidate.id !== event.id),
            notBefore: constraint,
          });
          if (!slot) continue;
          changes.push(
            makeChange({
              changeId: `delay_cascade_move:${event.id}`,
              task: depTask,
              action: 'move',
              eventId: event.id,
              date: slot.date,
              start_time: slot.start_time,
              end_time: slot.end_time,
              before: {
                date: event.date,
                start_time: event.start_time,
                end_time: event.end_time,
                due_date: depTask.due_date,
              },
              after: {
                date: slot.date,
                start_time: slot.start_time,
                end_time: slot.end_time,
                due_date: depTask.due_date,
              },
              minutesDelta: 0,
              reason: '前置任务顺延，联动调整后继日程',
              impact: `前置任务延后后，「${depTask.title}」不能早于 ${slot.date} ${slot.start_time} 执行，由 ${event.date} ${event.start_time ?? ''}-${event.end_time ?? ''} 调整为 ${slot.date} ${slot.start_time}-${slot.end_time}。`,
            }),
          );
          removeEvent(event.id);
          addEvent({
            id: event.id,
            title: event.title,
            date: slot.date,
            start_time: slot.start_time,
            end_time: slot.end_time,
            all_day: 0,
            task_id: depId,
          });
          if (depTask.due_date && compareDates(depTask.due_date, slot.date) < 0) {
            changes.push(
              makeChange({
                changeId: `delay_cascade_defer:${depId}`,
                task: depTask,
                action: 'defer',
                target_date: slot.date,
                before: { date: slot.date, start_time: null, end_time: null, due_date: depTask.due_date },
                after: { date: slot.date, start_time: null, end_time: null, due_date: slot.date },
                minutesDelta: null,
                reason: '截止日期与联动顺延日程对齐',
                impact: `截止日期由 ${depTask.due_date} 调整为 ${slot.date}。`,
              }),
            );
          }
          movedAny = true;
        }
      }
      if (!movedAny) break;
    }
  };

  if (input.trigger === 'urgent_insert' && task) {
    const duration = task.estimated_minutes ?? DEFAULT_TASK_MINUTES;
    const existingFuture = eventState
      .filter(
        (event) =>
          event.task_id === task.id &&
          compareDates(event.date, weekHorizonStart) >= 0 &&
          compareDates(event.date, context.weekEnd) <= 0 &&
          !isEventElapsedToday(event, context.today, context.nowMinutes),
      )
      .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
    detected = {
      task_id: task.id,
      title: task.title,
      estimated_minutes: duration,
      due_date: task.due_date,
      already_scheduled: existingFuture.length > 0,
    };
    if (existingFuture.length > 0) {
      const existing = existingFuture[0]!;
      nextActions.push({
        id: 'urgent_already_scheduled',
        title: '紧急任务已有日程',
        text: `「${task.title}」已在 ${existing.date} ${existing.start_time ?? ''}-${existing.end_time ?? ''} 安排，无需重复插入。`,
        related_task_ids: [task.id],
      });
    } else {
      const dependency = dependencyNotBefore(context, task.id, eventState);
      if (dependency.missing !== null) {
        const missing = typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.title;
        nextActions.push({
          id: 'urgent_insert_dependency',
          title: '先完成前置任务',
          text: `「${task.title}」依赖「${missing}」，需先为其安排日程或完成后再插入。`,
          related_task_ids: [task.id],
        });
      }
      const slot = dependency.missing === null
        ? findFreeSlot({
            ...freeSlotParams,
            startDate: weekHorizonStart,
            endDate: context.weekEnd,
            duration,
            events: weekEvents(),
            dueDate: task.due_date,
            notBefore: dependency.constraint,
          })
        : null;
      if (slot) {
        changes.push(
          makeChange({
            changeId: 'urgent_insert_schedule',
            task: task,
            action: 'schedule',
            date: slot.date,
            start_time: slot.start_time,
            end_time: slot.end_time,
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: slot.date, start_time: slot.start_time, end_time: slot.end_time, due_date: task.due_date },
            minutesDelta: duration,
            reason: '紧急插入到本周最早可用空档',
            impact: `占用 ${slot.date} ${slot.start_time}-${slot.end_time} 共 ${duration} 分钟，已避开固定日程并保留每日机动余量。`,
          }),
        );
        addEvent({
          id: `preview:${task.id}:${slot.date}:${slot.start_time}`,
          title: task.title,
          date: slot.date,
          start_time: slot.start_time,
          end_time: slot.end_time,
          all_day: 0,
          task_id: task.id,
        });
        nextActions.push({
          id: 'urgent_insert_confirm',
          title: '确认插入并通知相关人',
          text: `确认后将「${task.title}」安排到 ${slot.date} ${slot.start_time}-${slot.end_time}，若有变更请重新重排。`,
          related_task_ids: [task.id],
        });
      } else {
        overload = true;
        changes.push(
          makeChange({
            changeId: 'urgent_insert_defer',
            task: task,
            action: 'defer',
            target_date: nextMonday,
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: null, start_time: null, end_time: null, due_date: nextMonday },
            minutesDelta: duration,
            reason: '本周可用空档不足',
            impact: `本周剩余可分配时间不足以容纳 ${duration} 分钟紧急任务，建议将截止日顺延到 ${nextMonday}，或拆分任务后再插入。`,
          }),
        );
        nextActions.push({
          id: 'urgent_split_task',
          title: '拆分紧急任务或调整固定日程',
          text: '本周已无满足估时的空档，可把任务拆成更小步骤分次插入，或调整可协商的固定日程后重新重排。',
          related_task_ids: [task.id],
        });
      }
    }
  }

  if (input.trigger === 'timeout' && task) {
    const duration = task.estimated_minutes ?? DEFAULT_TASK_MINUTES;
    const nowEndedEvent = eventState.find(
      (event) =>
        event.task_id === task.id &&
        event.date === context.today &&
        event.end_time !== null &&
        timeToMinutes(event.end_time) <= context.nowMinutes,
    );
    const overdue = task.due_date !== null && compareDates(task.due_date, context.today) < 0;
    const timeoutDetected = task.status === 'todo' && !task.cancelled_at && (overdue || Boolean(nowEndedEvent));
    detected = {
      task_id: task.id,
      title: task.title,
      overdue_due_date: overdue ? task.due_date : null,
      timed_out_today: Boolean(nowEndedEvent),
      estimated_minutes: duration,
    };
    if (task.status === 'done') {
      nextActions.push({
        id: 'timeout_task_done',
        title: '任务已完成',
        text: '该任务已完成，无需超时重排。',
        related_task_ids: [task.id],
      });
    } else if (!timeoutDetected) {
      nextActions.push({
        id: 'timeout_not_detected',
        title: '未检测到超时',
        text: '该任务尚未到期且今日日程未超时，暂不需要重排。',
        related_task_ids: [task.id],
      });
    } else {
      // 只有确实需要排期的 todo 任务才校验活动委派
      assertTaskSchedulable(context, task.id);
      const movableFuture = eventState
        .filter(
          (event) =>
            event.task_id === task.id &&
            isEventMovable(event, context.today, context.nowMinutes),
        )
        .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
      const reference = movableFuture[0];
      const dependency = dependencyNotBefore(context, task.id, eventState, undefined, reference?.id);
      const slot = dependency.missing === null
        ? findFreeSlot({
            ...freeSlotParams,
            startDate: weekHorizonStart,
            endDate: context.weekEnd,
            duration,
            events: eventState.filter((event) => event.id !== reference?.id),
            notBefore: dependency.constraint,
          })
        : null;
      if (slot) {
        if (reference) {
          changes.push(
            makeChange({
              changeId: 'timeout_move',
              task: task,
              action: 'move',
              eventId: reference.id,
              date: slot.date,
              start_time: slot.start_time,
              end_time: slot.end_time,
              before: {
                date: reference.date,
                start_time: reference.start_time,
                end_time: reference.end_time,
                due_date: task.due_date,
              },
              after: {
                date: slot.date,
                start_time: slot.start_time,
                end_time: slot.end_time,
                due_date: task.due_date,
              },
              minutesDelta: 0,
              reason: '超时后顺延到下一可用时段',
              impact: `原日程 ${reference.date} ${reference.start_time ?? ''}-${reference.end_time ?? ''} 调整为 ${slot.date} ${slot.start_time}-${slot.end_time}，固定日程不受影响。`,
            }),
          );
          removeEvent(reference.id);
          addEvent({
            id: reference.id,
            title: task.title,
            date: slot.date,
            start_time: slot.start_time,
            end_time: slot.end_time,
            all_day: 0,
            task_id: task.id,
          });
          cascadeDependents(task.id);
        } else {
          changes.push(
            makeChange({
              changeId: 'timeout_schedule',
              task: task,
              action: 'schedule',
              date: slot.date,
              start_time: slot.start_time,
              end_time: slot.end_time,
              before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
              after: { date: slot.date, start_time: slot.start_time, end_time: slot.end_time, due_date: task.due_date },
              minutesDelta: duration,
              reason: '超时后安排下一可执行时段',
              impact: `新增 ${slot.date} ${slot.start_time}-${slot.end_time} 共 ${duration} 分钟，避开固定日程与过去时段。`,
            }),
          );
          addEvent({
            id: `preview:${task.id}:${slot.date}:${slot.start_time}`,
            title: task.title,
            date: slot.date,
            start_time: slot.start_time,
            end_time: slot.end_time,
            all_day: 0,
            task_id: task.id,
          });
        }
        if (task.due_date && compareDates(task.due_date, slot.date) < 0) {
          changes.push(
            makeChange({
              changeId: 'timeout_defer_due',
              task: task,
              action: 'defer',
              target_date: slot.date,
              before: { date: slot.date, start_time: null, end_time: null, due_date: task.due_date },
              after: { date: slot.date, start_time: null, end_time: null, due_date: slot.date },
              minutesDelta: null,
              reason: '截止日期已过，与下一执行时段对齐',
              impact: `截止日期由 ${task.due_date} 更新为 ${slot.date}。`,
            }),
          );
        }
      } else {
        overload = true;
        deferredMinutes += duration;
        changes.push(
          makeChange({
            changeId: 'timeout_defer',
            task: task,
            action: 'defer',
            target_date: nextMonday,
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: null, start_time: null, end_time: null, due_date: nextMonday },
            minutesDelta: duration,
            reason: '本周无可用空档',
            impact: `本周剩余可分配时间不足以安排 ${duration} 分钟，建议将截止日顺延到 ${nextMonday}。`,
          }),
        );
      }
      nextActions.push({
        id: 'timeout_review_estimate',
        title: '复盘估时偏差',
        text: `复核「${task.title}」的预估 ${duration} 分钟是否偏小，必要时拆分任务或调整里程碑。`,
        related_task_ids: [task.id],
      });
    }
  }

  if (input.trigger === 'early_completion' && task) {
    const completed = task.status === 'done' && !task.cancelled_at;
    const futureMovable = eventState
      .filter(
        (event) =>
          event.task_id === task.id && isEventMovable(event, context.today, context.nowMinutes),
      )
      .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
    detected = {
      task_id: task.id,
      title: task.title,
      completed,
      completed_at: task.completed_at,
      due_date: task.due_date,
      early: completed && task.due_date !== null && task.completed_at !== null
        ? compareDates(localDate(task.completed_at, OFFSET_MINUTES) ?? context.today, task.due_date) < 0
        : false,
      future_event_ids: futureMovable.map((event) => event.id),
    };
    if (!completed) {
      nextActions.push({
        id: 'early_not_completed',
        title: '任务尚未完成',
        text: '提前完成重排仅在任务完成后建议，请先完成任务或标记状态。',
        related_task_ids: [task.id],
      });
    } else if (futureMovable.length === 0) {
      nextActions.push({
        id: 'early_no_future_event',
        title: '没有可释放的未来日程',
        text: '该任务没有未来日程可释放；可把其他待办提前到当前空档。',
        related_task_ids: [task.id],
      });
    } else {
      for (const event of futureMovable) {
        const minutes = eventDurationMinutes(event);
        reclaimed += minutes;
        changes.push(
          makeChange({
            changeId: `early_release:${event.id}`,
            task: task,
            action: 'release',
            eventId: event.id,
            before: {
              date: event.date,
              start_time: event.start_time,
              end_time: event.end_time,
              due_date: task.due_date,
            },
            after: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            minutesDelta: -minutes,
            reason: '任务提前完成，释放未来日程',
            impact: `释放 ${event.date} ${event.start_time ?? ''}-${event.end_time ?? ''} 共 ${minutes} 分钟，可用于推进其他任务。`,
          }),
        );
      }
      const releasedSlots = futureMovable.map((event) => ({
        date: event.date,
        start: event.start_time ? timeToMinutes(event.start_time) : 0,
        end: event.end_time ? timeToMinutes(event.end_time) : 0,
      }));
      for (const event of futureMovable) removeEvent(event.id);
      // 找到的下一个待推进候选任务
      const candidate = context.tasks
        .filter(
          (row) =>
            row.id !== task.id &&
            row.status === 'todo' &&
            !row.cancelled_at &&
            !context.delegatedTaskIds.has(row.id) &&
            row.due_date !== null &&
            compareDates(row.due_date, context.weekEnd) <= 0,
        )
        .map((row) => ({
          task: row,
          score:
            (PRIORITY_SCORE[row.priority] ?? 20) +
            (row.due_date && compareDates(row.due_date, context.today) < 0 ? 20 : 10),
        }))
        .sort(
          (a, b) =>
            b.score - a.score ||
            (a.task.due_date ?? '9999-12-31').localeCompare(b.task.due_date ?? '9999-12-31') ||
            a.task.created_at.localeCompare(b.task.created_at) ||
            a.task.id.localeCompare(b.task.id),
        )[0];
      if (candidate) {
        const duration = candidate.task.estimated_minutes ?? DEFAULT_TASK_MINUTES;
        const dependency = dependencyNotBefore(context, candidate.task.id, eventState);
        const slot = dependency.missing === null
          ? findFreeSlot({
              ...freeSlotParams,
              startDate: weekHorizonStart,
              endDate: context.weekEnd,
              duration,
              events: weekEvents(),
              notBefore: dependency.constraint,
            })
          : null;
        if (slot) {
          changes.push(
            makeChange({
              changeId: `early_pull:${candidate.task.id}`,
              task: candidate.task,
              action: 'schedule',
              date: slot.date,
              start_time: slot.start_time,
              end_time: slot.end_time,
              before: { date: null, start_time: null, end_time: null, due_date: candidate.task.due_date },
              after: {
                date: slot.date,
                start_time: slot.start_time,
                end_time: slot.end_time,
                due_date: candidate.task.due_date,
              },
              minutesDelta: duration,
              reason: '利用提前完成释放的时间推进下一任务',
              impact: `把「${candidate.task.title}」提前安排到 ${slot.date} ${slot.start_time}-${slot.end_time}（${duration} 分钟）。`,
            }),
          );
          addEvent({
            id: `preview:${candidate.task.id}:${slot.date}:${slot.start_time}`,
            title: candidate.task.title,
            date: slot.date,
            start_time: slot.start_time,
            end_time: slot.end_time,
            all_day: 0,
            task_id: candidate.task.id,
          });
        }
      }
      void releasedSlots;
      nextActions.push({
        id: 'early_update_milestone',
        title: '检查关联里程碑与目标进度',
        text: '任务提前完成后，如属于目标里程碑，请确认是否可提前达成或调整后续安排。',
        related_task_ids: [task.id],
      });
    }
  }

  if (input.trigger === 'consecutive_delay' && task) {
    const delays = detectConsecutiveDelays(context, task.id);
    const duration = task.estimated_minutes ?? DEFAULT_TASK_MINUTES;
    detected = {
      task_id: task.id,
      title: task.title,
      consecutive_delays: delays.count,
      delay_dates: delays.dates,
      due_date: task.due_date,
    };
    if (task.status === 'done' || task.cancelled_at) {
      nextActions.push({
        id: 'delay_task_closed',
        title: '任务已结束',
        text: '该任务已完成或已取消，无需继续延期处理。',
        related_task_ids: [task.id],
      });
    } else if (context.delegatedTaskIds.has(task.id)) {
      nextActions.push({
        id: 'delay_task_delegated',
        title: '任务已交给 AI 执行',
        text: '该任务由 AI 委派执行，不参与个人日程重排与截止日延期。',
        related_task_ids: [task.id],
      });
    } else {
      const movableFuture = eventState
        .filter(
          (event) =>
            event.task_id === task.id && isEventMovable(event, context.today, context.nowMinutes),
        )
        .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
      const reference = movableFuture[0];
      const dependency = dependencyNotBefore(context, task.id, eventState, undefined, reference?.id);
      const nextWeekSlot = dependency.missing === null
        ? findFreeSlot({
            ...freeSlotParams,
            startDate: nextMonday,
            endDate: nextWeekEnd,
            duration,
            events: eventState.filter((event) => event.id !== reference?.id),
            notBefore: dependency.constraint,
          })
        : null;
      if (reference && nextWeekSlot) {
        deferredMinutes += duration;
        changes.push(
          makeChange({
            changeId: 'delay_move_next_week',
            task: task,
            action: 'move',
            eventId: reference.id,
            date: nextWeekSlot.date,
            start_time: nextWeekSlot.start_time,
            end_time: nextWeekSlot.end_time,
            before: {
              date: reference.date,
              start_time: reference.start_time,
              end_time: reference.end_time,
              due_date: task.due_date,
            },
            after: {
              date: nextWeekSlot.date,
              start_time: nextWeekSlot.start_time,
              end_time: nextWeekSlot.end_time,
              due_date: task.due_date,
            },
            minutesDelta: 0,
            reason: `连续延期 ${delays.count} 次，顺延到下周`,
            impact: `从 ${reference.date} 移至 ${nextWeekSlot.date} ${nextWeekSlot.start_time}-${nextWeekSlot.end_time}，释放本周 ${duration} 分钟容量。`,
          }),
        );
        removeEvent(reference.id);
        addEvent({
          id: reference.id,
          title: task.title,
          date: nextWeekSlot.date,
          start_time: nextWeekSlot.start_time,
          end_time: nextWeekSlot.end_time,
          all_day: 0,
          task_id: task.id,
        });
        if (task.due_date && compareDates(task.due_date, nextWeekSlot.date) < 0) {
          changes.push(
            makeChange({
              changeId: 'delay_defer_due',
              task: task,
              action: 'defer',
              target_date: nextWeekSlot.date,
              before: { date: nextWeekSlot.date, start_time: null, end_time: null, due_date: task.due_date },
              after: { date: nextWeekSlot.date, start_time: null, end_time: null, due_date: nextWeekSlot.date },
              minutesDelta: null,
              reason: '截止日期与顺延日程对齐',
              impact: `截止日期由 ${task.due_date} 调整为 ${nextWeekSlot.date}。`,
            }),
          );
        }
        cascadeDependents(task.id);
      } else if (nextWeekSlot) {
        deferredMinutes += duration;
        changes.push(
          makeChange({
            changeId: 'delay_defer_next_week',
            task: task,
            action: 'defer',
            target_date: nextWeekSlot.date,
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: nextWeekSlot.date, start_time: null, end_time: null, due_date: nextWeekSlot.date },
            minutesDelta: duration,
            reason: `连续延期 ${delays.count} 次，截止日顺延到下周`,
            impact: `截止日期由 ${task.due_date ?? '未设置'} 调整为 ${nextWeekSlot.date}，释放本周 ${duration} 分钟容量。`,
          }),
        );
        nextActions.push({
          id: 'delay_confirm_scope',
          title: '确认是否缩小范围或拆分',
          text: `「${task.title}」已连续延期 ${delays.count} 次，建议与相关人确认是否可以缩小范围、拆分任务或调整目标。`,
          related_task_ids: [task.id],
        });
      } else {
        overload = true;
        changes.push(
          makeChange({
            changeId: 'delay_keep',
            task: task,
            action: 'keep',
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            minutesDelta: null,
            reason: '下周也没有可用空档',
            impact: '维持当前安排，需要人工确认是否取消或降低优先级。',
          }),
        );
        nextActions.push({
          id: 'delay_reconsider',
          title: '重新评估任务优先级',
          text: `「${task.title}」连续延期 ${delays.count} 次且下周无可用空档，建议与目标负责人确认是否取消、缩小范围或新增时间。`,
          related_task_ids: [task.id],
        });
      }
    }
  }

  if (input.trigger === 'week_unreachable') {
    const candidates = context.tasks
      .filter(
        (row) =>
          row.status === 'todo' &&
          !row.cancelled_at &&
          !context.delegatedTaskIds.has(row.id) &&
          row.due_date !== null &&
          compareDates(row.due_date, context.weekEnd) <= 0,
      )
      .sort(
        (a, b) =>
          (PRIORITY_SCORE[a.priority] ?? 20) - (PRIORITY_SCORE[b.priority] ?? 20) ||
          (b.due_date ?? '').localeCompare(a.due_date ?? '') ||
          b.created_at.localeCompare(a.created_at) ||
          a.id.localeCompare(b.id),
      );
    // 已排在本周工作时段内的时长已从容量扣除，待排工作量按任务抵扣这部分，避免重复计量
    const pendingMinutes = new Map<string, number>();
    for (const row of candidates) {
      const estimated = row.estimated_minutes ?? DEFAULT_TASK_MINUTES;
      const scheduled = taskScheduledMinutesWithinWeek(context, eventState, row.id);
      pendingMinutes.set(row.id, Math.max(0, estimated - scheduled));
    }
    const workloadMinutes = candidates.reduce((sum, row) => sum + (pendingMinutes.get(row.id) ?? 0), 0);
    const remainingAllocatable = [...dayStates.values()]
      .filter((day) => !day.is_past && compareDates(day.date, context.today) >= 0)
      .reduce((sum, day) => sum + day.allocatable_minutes, 0);
    const unreachable = workloadMinutes > remainingAllocatable;
    const batchTruncatedRef = { value: false };
    let remainingCandidateCount = 0;
    detected = {
      workload_minutes: workloadMinutes,
      remaining_allocatable_minutes: remainingAllocatable,
      overload_minutes: Math.max(0, workloadMinutes - remainingAllocatable),
      unreachable,
      candidate_task_ids: candidates.map((row) => row.id),
    };
    if (!unreachable) {
      nextActions.push({
        id: 'week_reachable',
        title: '本周容量可以覆盖到期任务',
        text: `本周剩余可分配 ${remainingAllocatable} 分钟，可覆盖到期任务待排 ${workloadMinutes} 分钟，无需延后。`,
        related_task_ids: [],
      });
    } else {
      overload = true;
      let needToDefer = workloadMinutes - remainingAllocatable;
      for (let index = 0; index < candidates.length; index += 1) {
        if (needToDefer <= 0) break;
        const row = candidates[index]!;
        const pending = pendingMinutes.get(row.id) ?? 0;
        // 本周已排满的任务没有待排工作量，不需要延后
        if (pending <= 0) continue;
        const movableWithinWeek = eventState
          .filter(
            (event) =>
              event.task_id === row.id &&
              compareDates(event.date, context.weekStart) >= 0 &&
              compareDates(event.date, context.weekEnd) <= 0 &&
              isEventMovable(event, context.today, context.nowMinutes),
          )
          .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
        const reference = movableWithinWeek[0];
        const duration = reference ? eventDurationMinutes(reference) || pending : pending;
        // 本项需要生成的变更数：移动时可能还要同步截止日
        let neededChanges = 1;
        if (reference) {
          const dependencyPreview = dependencyNotBefore(context, row.id, eventState, undefined, reference.id);
          if (dependencyPreview.missing === null) {
            const previewSlot = findFreeSlot({
              ...freeSlotParams,
              startDate: nextMonday,
              endDate: nextWeekEnd,
              duration,
              events: eventState.filter((event) => event.id !== reference.id),
              notBefore: dependencyPreview.constraint,
            });
            if (previewSlot && row.due_date && compareDates(row.due_date, previewSlot.date) < 0) neededChanges = 2;
          }
        }
        if (changes.length + neededChanges > REPLAN_MAX_CHANGES) {
          batchTruncatedRef.value = true;
          for (let rest = index; rest < candidates.length; rest += 1) {
            if ((pendingMinutes.get(candidates[rest]!.id) ?? 0) > 0) remainingCandidateCount += 1;
          }
          break;
        }
        const dependency = dependencyNotBefore(context, row.id, eventState, undefined, reference?.id);
        const nextWeekSlot = dependency.missing === null
          ? findFreeSlot({
              ...freeSlotParams,
              startDate: nextMonday,
              endDate: nextWeekEnd,
              duration,
              events: eventState.filter((event) => event.id !== reference?.id),
              notBefore: dependency.constraint,
            })
          : null;
        if (reference && nextWeekSlot) {
          changes.push(
            makeChange({
              changeId: `unreachable_move:${row.id}`,
              task: row,
              action: 'move',
              eventId: reference.id,
              date: nextWeekSlot.date,
              start_time: nextWeekSlot.start_time,
              end_time: nextWeekSlot.end_time,
              before: {
                date: reference.date,
                start_time: reference.start_time,
                end_time: reference.end_time,
                due_date: row.due_date,
              },
              after: {
                date: nextWeekSlot.date,
                start_time: nextWeekSlot.start_time,
                end_time: nextWeekSlot.end_time,
                due_date: row.due_date,
              },
              minutesDelta: 0,
              reason: '本周超出可分配容量，延后到下周',
              impact: `从 ${reference.date} 移到 ${nextWeekSlot.date} ${nextWeekSlot.start_time}-${nextWeekSlot.end_time}，为本周释放 ${duration} 分钟。`,
            }),
          );
          removeEvent(reference.id);
          addEvent({
            id: reference.id,
            title: row.title,
            date: nextWeekSlot.date,
            start_time: nextWeekSlot.start_time,
            end_time: nextWeekSlot.end_time,
            all_day: 0,
            task_id: row.id,
          });
          // 日程已移出本周，截止日需同步顺延到新日程日期，否则再次预览仍会要求延期
          if (row.due_date && compareDates(row.due_date, nextWeekSlot.date) < 0) {
            changes.push(
              makeChange({
                changeId: `unreachable_defer:${row.id}`,
                task: row,
                action: 'defer',
                target_date: nextWeekSlot.date,
                before: { date: nextWeekSlot.date, start_time: null, end_time: null, due_date: row.due_date },
                after: { date: nextWeekSlot.date, start_time: null, end_time: null, due_date: nextWeekSlot.date },
                minutesDelta: null,
                reason: '本周超出可分配容量，日程移至下周并同步截止日',
                impact: `截止日期由 ${row.due_date} 调整为 ${nextWeekSlot.date}。`,
              }),
            );
          }
          deferredMinutes += duration;
          needToDefer -= duration;
          cascadeDependents(row.id);
        } else if (reference) {
          changes.push(
            makeChange({
              changeId: `unreachable_release:${row.id}`,
              task: row,
              action: 'release',
              eventId: reference.id,
              before: {
                date: reference.date,
                start_time: reference.start_time,
                end_time: reference.end_time,
                due_date: row.due_date,
              },
              after: { date: null, start_time: null, end_time: null, due_date: row.due_date },
              minutesDelta: -duration,
              reason: '本周超出可分配容量，释放日程并延后截止日',
              impact: `释放 ${reference.date} ${reference.start_time ?? ''}-${reference.end_time ?? ''} 共 ${duration} 分钟。`,
            }),
          );
          removeEvent(reference.id);
          reclaimed += duration;
          // 未完成前置失去唯一日程时，提示其仍需时长的后继，确认阶段会复核是否可保留
          const blockedDependents = findDependentTaskIds(context, row.id).filter((depId) => {
            const dependency = dependencyNotBefore(context, depId, eventState);
            return dependency.missing !== null;
          });
          if (blockedDependents.length > 0) {
            nextActions.push({
              id: 'unreachable_release_blocked_dependents',
              title: '释放日程后后继失去前置日程',
              text: `「${row.title}」释放后，后继任务 ${blockedDependents
                .map((depId) => `「${context.taskById.get(depId)?.title ?? depId}」`)
                .join('、')} 需要的日程已不存在，请改为移至下周或一并调整后继，否则确认时会整体回滚。`,
              related_task_ids: blockedDependents,
            });
          }
          changes.push(
            makeChange({
              changeId: `unreachable_defer:${row.id}`,
              task: row,
              action: 'defer',
              target_date: nextMonday,
              before: { date: null, start_time: null, end_time: null, due_date: row.due_date },
              after: { date: null, start_time: null, end_time: null, due_date: nextMonday },
              minutesDelta: pending,
              reason: '本周超出可分配容量，截止日延后到下周',
              impact: `截止日期由 ${row.due_date} 调整为 ${nextMonday}。`,
            }),
          );
          deferredMinutes += pending;
          needToDefer -= pending;
        } else {
          changes.push(
            makeChange({
              changeId: `unreachable_defer:${row.id}`,
              task: row,
              action: 'defer',
              target_date: nextMonday,
              before: { date: null, start_time: null, end_time: null, due_date: row.due_date },
              after: { date: null, start_time: null, end_time: null, due_date: nextMonday },
              minutesDelta: pending,
              reason: '本周超出可分配容量，截止日延后到下周',
              impact: `截止日期由 ${row.due_date} 调整为 ${nextMonday}，减轻本周 ${pending} 分钟负荷。`,
            }),
          );
          deferredMinutes += pending;
          needToDefer -= pending;
        }
      }
      detected = {
        ...detected,
        batch_truncated: batchTruncatedRef.value,
        remaining_candidate_count: remainingCandidateCount,
      };
      if (batchTruncatedRef.value) {
        nextActions.push({
          id: 'unreachable_batch_limit',
          title: '超出单批应用上限',
          text: `本次仅生成前 ${REPLAN_MAX_CHANGES} 项变更以符合单批应用上限，确认应用后再次预览可处理剩余 ${remainingCandidateCount} 项。`,
          related_task_ids: [],
        });
      }
      nextActions.push({
        id: 'unreachable_confirm',
        title: '确认延后项或调整固定日程',
        text: `本周超出可分配容量 ${workloadMinutes - remainingAllocatable} 分钟，建议确认延后低优先级任务，或调整可协商日程后重新规划。`,
        related_task_ids: candidates.map((row) => row.id),
      });
    }
  }

  const preview: ReplanPreviewResponse = {
    week_start: context.weekStart,
    week_end: context.weekEnd,
    today: context.today,
    baseline_version: baselineVersion,
    trigger: input.trigger,
    detected,
    changes,
    preserved,
    next_actions: nextActions,
    summary: summaryFromState({
      context,
      dayStates,
      events: eventState,
      extra: { reclaimed_minutes: roundTo(reclaimed, 1), deferred_minutes: deferredMinutes, overload },
    }),
  };
  return preview;
}

export async function previewReplan(
  db: Db,
  input: ReplanPreviewRequest,
  nowMs: number = Date.now(),
): Promise<ReplanPreviewResponse> {
  return withPlanPreview(db, async (tx) => {
    const { today, minutesNow } = nowParts(nowMs);
    const weekStart = input.week_start ?? mondayOf(today);
    requireMondayOrThrow(weekStart);
    const weekEnd = addDays(weekStart, WEEK_DAYS - 1);
    const bufferRatio = resolveBufferRatio(input.buffer_ratio);
    const context = await loadWeekContext(tx, {
      weekStart,
      weekEnd,
      today,
      nowMinutes: minutesNow,
      bufferRatio,
    });
    const dayStates = dayStatesForWeek(context);
    const baselineVersion = await computeBaselineVersion(tx, weekStart, weekEnd);
    return buildReplanPreviewInternal(tx, context, dayStates, baselineVersion, {
      trigger: input.trigger,
      ...(input.task_id !== undefined ? { taskId: input.task_id } : {}),
      weekStart,
    });
  });
}

export async function applyReplan(
  db: Db,
  input: ReplanApplyInput,
  clock: PlanClock = Date.now,
): Promise<ReplanApplyResult> {
  return withPlanWrite(db, async (tx) => {
    const existing = await findApplicationByKey(tx, input.idempotency_key);
    if (existing) {
      if (existing.kind !== 'replan') {
        throw AppError.conflict('幂等键已被其他计划使用', { idempotency_key: input.idempotency_key });
      }
      const stored = parseJsonColumn<ReplanApplyResult>(existing.result_json, {} as ReplanApplyResult);
      return { ...stored, deduplicated: true };
    }

    const nowMs = typeof clock === 'function' ? clock() : clock;
    const { today, minutesNow } = nowParts(nowMs);
    const weekStart = input.week_start ?? mondayOf(today);
    requireMondayOrThrow(weekStart);
    const weekEnd = addDays(weekStart, WEEK_DAYS - 1);
    const bufferRatio = DEFAULT_BUFFER_RATIO;
    const context = await loadWeekContext(tx, {
      weekStart,
      weekEnd,
      today,
      nowMinutes: minutesNow,
      bufferRatio,
    });
    const dayStates = dayStatesForWeek(context);
    const currentBaseline = await computeBaselineVersion(tx, weekStart, weekEnd);
    if (input.baseline_version !== currentBaseline) {
      throw AppError.conflict('业务数据已发生变化，请重新获取重排预览', {
        expected: input.baseline_version,
        current: currentBaseline,
      });
    }
    const preview = buildReplanPreviewInternal(tx, context, dayStates, currentBaseline, {
      trigger: input.trigger,
      ...(input.changes[0]?.task_id !== undefined ? { taskId: input.changes[0].task_id } : {}),
      weekStart,
    });
    const stamp = isoAt(nowMs);

    const events = context.events.map((row) => ({ ...row }));
    const createdEvents: Event[] = [];
    const movedEvents: Event[] = [];
    const releasedEventIds: string[] = [];
    const deferredTasks: ReplanApplyResult['applied']['deferred_tasks'] = [];
    const keptTaskIds: string[] = [];
    const deduplicatedItems: Array<{ task_id: string; date: string; reason: string }> = [];
    const appliedChanges: ReplanChange[] = [];
    const affectedTaskIds = new Set<string>();
    let releasedMinutes = 0;

    const findTask = async (taskId: string): Promise<TaskRow> => {
      const row = await tx.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(taskId);
      if (!row) throw AppError.notFound('任务');
      return row;
    };
    const assertSchedulable = (target: TaskRow): void => {
      if (target.status !== 'todo' || target.cancelled_at) {
        throw AppError.conflict(`任务「${target.title}」已完成或已取消，无法安排日程`);
      }
      if (context.delegatedTaskIds.has(target.id)) {
        throw AppError.conflict(`任务「${target.title}」已交给 AI 执行，不可安排日程`);
      }
    };

    // 手动确认时也不能把后继排到前置结束之前
    const assertDependencyOrder = (taskId: string, date: string, startTime: string, ignoreEventId?: string): void => {
      const liveEvents = events.map(toEventLike);
      const dependency = dependencyNotBefore(context, taskId, liveEvents, undefined, ignoreEventId ?? null);
      if (dependency.missing !== null) {
        const missing = typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.title;
        throw AppError.conflict(`需先为前置任务「${missing}」安排日程`, { task_id: taskId });
      }
      const start = timeToMinutes(startTime);
      if (
        dependency.constraint &&
        (date < dependency.constraint.date ||
          (date === dependency.constraint.date && start < dependency.constraint.minutes))
      ) {
        throw AppError.conflict(`前置任务到 ${dependency.constraint.date} ${minutesToTime(dependency.constraint.minutes)} 才结束，不能排到更早的 ${date} ${startTime}`, {
          task_id: taskId,
          date,
          start_time: startTime,
        });
      }
    };

    const ensureNoOverlap = (      date: string,
      start: number,
      end: number,
      excludeEventId: string | null,
      taskTitle: string,
      taskId: string,
    ): void => {
      const dayEvents = events.filter((event) => event.date === date && event.id !== excludeEventId);
      if (dayEvents.some((event) => isAllDay(toEventLike(event)))) {
        throw AppError.conflict(`「${date}」存在全天或固定日程，无法安排「${taskTitle}」`, {
          date,
          task_id: taskId,
        });
      }
      const conflict = dayEvents.find(
        (event) =>
          event.start_time &&
          event.end_time &&
          intervalOverlap(
            { start, end },
            { start: timeToMinutes(event.start_time), end: timeToMinutes(event.end_time) },
          ),
      );
      if (conflict) {
        throw AppError.conflict(`「${taskTitle}」与现有日程「${conflict.title}」时间冲突`, {
          date,
          task_id: taskId,
          conflicting_event_id: conflict.id,
        });
      }
    };

    for (const change of input.changes) {
      const task = await findTask(change.task_id);
      if (change.action === 'keep') {
        keptTaskIds.push(task.id);
        appliedChanges.push(
          makeChange({
            changeId: change.change_id ?? `apply_keep:${task.id}`,
            task,
            action: 'keep',
            before: { due_date: task.due_date },
            after: { due_date: task.due_date },
            reason: change.reason ?? '保留当前安排',
            impact: change.impact ?? '不做改动',
          }),
        );
        continue;
      }
      if (change.action === 'defer') {
        if (task.status !== 'todo' || task.cancelled_at) {
          throw AppError.conflict(`任务「${task.title}」已完成或已取消，无法延期`);
        }
        if (context.delegatedTaskIds.has(task.id)) {
          throw AppError.conflict(`任务「${task.title}」已交给 AI 执行，不可延后个人截止日期`);
        }
        const targetDate = change.target_date;
        if (!targetDate) throw AppError.badRequest('defer 需要 target_date');
        if (compareDates(targetDate, today) < 0) {
          throw AppError.conflict('不能将任务延期到过去日期', { target_date: targetDate });
        }
        await tx
          .prepare('UPDATE tasks SET due_date = @due_date, updated_at = @updated_at WHERE id = @id')
          .run({ id: task.id, due_date: targetDate, updated_at: stamp });
        deferredTasks.push({
          task_id: task.id,
          title: task.title,
          previous_due_date: task.due_date,
          due_date: targetDate,
        });
        appliedChanges.push(
          makeChange({
            changeId: change.change_id ?? `apply_defer:${task.id}`,
            task,
            action: 'defer',
            target_date: targetDate,
            before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            after: { date: null, start_time: null, end_time: null, due_date: targetDate },
            ...(change.reason ? { reason: change.reason } : { reason: '延后任务截止日期' }),
            ...(change.impact ? { impact: change.impact } : { impact: `截止日期由 ${task.due_date ?? '未设置'} 调整为 ${targetDate}` }),
          }),
        );
        continue;
      }
      if (change.action === 'release') {
        const eventId = change.event_id;
        if (!eventId) throw AppError.badRequest('release 需要 event_id');
        const index = events.findIndex((event) => event.id === eventId);
        if (index < 0) throw AppError.notFound('日程');
        const event = events[index]!;
        const like = toEventLike(event);
        if (isFixedEvent(like)) {
          throw AppError.conflict('固定日程受保护，不能释放', { event_id: eventId });
        }
        if (event.task_id !== task.id) {
          throw AppError.conflict('日程与任务不匹配，无法释放', { event_id: eventId, task_id: task.id });
        }
        if (!isEventMovable(like, today, minutesNow)) {
          throw AppError.conflict('过去日程受保护，不能释放', { event_id: eventId, date: event.date });
        }
        await tx.prepare('DELETE FROM events WHERE id = ?').run(eventId);
        events.splice(index, 1);
        releasedEventIds.push(eventId);
        affectedTaskIds.add(task.id);
        releasedMinutes += eventDurationMinutes(like);
        appliedChanges.push(
          makeChange({
            changeId: change.change_id ?? `apply_release:${eventId}`,
            task,
            action: 'release',
            eventId,
            before: {
              date: event.date,
              start_time: event.start_time,
              end_time: event.end_time,
              due_date: task.due_date,
            },
            after: { date: null, start_time: null, end_time: null, due_date: task.due_date },
            minutesDelta: -eventDurationMinutes(like),
            reason: change.reason ?? '释放未来日程',
            impact: change.impact ?? `释放 ${event.date} ${event.start_time ?? ''}-${event.end_time ?? ''}`,
          }),
        );
        continue;
      }
      if (change.action === 'move') {
        const eventId = change.event_id;
        if (!eventId) throw AppError.badRequest('move 需要 event_id');
        const index = events.findIndex((event) => event.id === eventId);
        if (index < 0) throw AppError.notFound('日程');
        const event = events[index]!;
        const like = toEventLike(event);
        if (isFixedEvent(like)) {
          throw AppError.conflict('固定日程受保护，不能移动', { event_id: eventId });
        }
        if (event.task_id !== task.id) {
          throw AppError.conflict('日程与任务不匹配，无法移动', { event_id: eventId, task_id: task.id });
        }
        if (!change.date || !change.start_time || !change.end_time) {
          throw AppError.badRequest('move 需要 date、start_time 与 end_time');
        }
        if (!isEventMovable(like, today, minutesNow)) {
          throw AppError.conflict('过去日程受保护，不能移动', { event_id: eventId, date: event.date });
        }
        assertFutureSlot(change.date, change.start_time, today, minutesNow);
        assertDependencyOrder(task.id, change.date, change.start_time, eventId);
        const start = timeToMinutes(change.start_time);
        const end = timeToMinutes(change.end_time);
        if (end <= start) throw AppError.badRequest('结束时间必须晚于开始时间');
        ensureNoOverlap(change.date, start, end, eventId, task.title, task.id);
        await tx
          .prepare(
            'UPDATE events SET date = @date, start_time = @start_time, end_time = @end_time, updated_at = @updated_at WHERE id = @id',
          )
          .run({
            id: eventId,
            date: change.date,
            start_time: change.start_time,
            end_time: change.end_time,
            updated_at: stamp,
          });
        const updated = { ...event, date: change.date, start_time: change.start_time, end_time: change.end_time, updated_at: stamp };
        events[index] = updated;
        affectedTaskIds.add(task.id);
        movedEvents.push({
          id: updated.id,
          title: updated.title,
          date: updated.date,
          start_time: updated.start_time,
          end_time: updated.end_time,
          all_day: false,
          color: updated.color,
          note: updated.note,
          task_id: updated.task_id,
          created_at: updated.created_at,
          updated_at: updated.updated_at,
        });
        appliedChanges.push(
          makeChange({
            changeId: change.change_id ?? `apply_move:${eventId}`,
            task,
            action: 'move',
            eventId,
            date: change.date,
            start_time: change.start_time,
            end_time: change.end_time,
            before: {
              date: event.date,
              start_time: event.start_time,
              end_time: event.end_time,
              due_date: task.due_date,
            },
            after: {
              date: change.date,
              start_time: change.start_time,
              end_time: change.end_time,
              due_date: task.due_date,
            },
            minutesDelta: 0,
            reason: change.reason ?? '重排日程时间',
            impact: change.impact ?? `由 ${event.date} ${event.start_time ?? ''}-${event.end_time ?? ''} 调整为 ${change.date} ${change.start_time}-${change.end_time}`,
          }),
        );
        continue;
      }
      // schedule
      if (!change.date || !change.start_time || !change.end_time) {
        throw AppError.badRequest('schedule 需要 date、start_time 与 end_time');
      }
      assertSchedulable(task);
      assertFutureSlot(change.date, change.start_time, today, minutesNow);
      assertDependencyOrder(task.id, change.date, change.start_time);
      // 当日只要还有任一未结束的同任务事件（全天事件算占用）就视为已有安排，避免写入第三条重复日程
      if (hasUnfinishedEventOnDate(events.map(toEventLike), task.id, change.date, today, minutesNow)) {
        deduplicatedItems.push({
          task_id: task.id,
          date: change.date,
          reason: '当日已有该任务日程，跳过避免重复',
        });
        continue;
      }
      const start = timeToMinutes(change.start_time);
      const end = timeToMinutes(change.end_time);
      if (end <= start) throw AppError.badRequest('结束时间必须晚于开始时间');
      ensureNoOverlap(
        change.date,
        start,
        end,
        null,
        task.title,
        task.id,
      );
      const eventId = randomUUID();
      const created: Event = {
        id: eventId,
        title: task.title,
        date: change.date,
        start_time: change.start_time,
        end_time: change.end_time,
        all_day: false,
        color: '',
        note: '重排',
        task_id: task.id,
        created_at: stamp,
        updated_at: stamp,
      };
      await tx
        .prepare(
          `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
           VALUES (@id, @title, @date, @start_time, @end_time, 0, @color, @note, @task_id, @created_at, @updated_at)`,
        )
        .run({
          id: created.id,
          title: created.title,
          date: created.date,
          start_time: created.start_time,
          end_time: created.end_time,
          color: created.color,
          note: created.note,
          task_id: created.task_id,
          created_at: stamp,
          updated_at: stamp,
        });
      events.push({
        id: eventId,
        title: task.title,
        date: change.date,
        start_time: change.start_time,
        end_time: change.end_time,
        all_day: 0,
        color: '',
        note: '重排',
        task_id: task.id,
        created_at: stamp,
        updated_at: stamp,
      });
      createdEvents.push(created);
      affectedTaskIds.add(task.id);
      appliedChanges.push(
        makeChange({
          changeId: change.change_id ?? `apply_schedule:${task.id}:${change.date}`,
          task,
          action: 'schedule',
          date: change.date,
          start_time: change.start_time,
          end_time: change.end_time,
          before: { date: null, start_time: null, end_time: null, due_date: task.due_date },
          after: {
            date: change.date,
            start_time: change.start_time,
            end_time: change.end_time,
            due_date: task.due_date,
          },
          minutesDelta: end - start,
          reason: change.reason ?? '重排安排日程',
          impact: change.impact ?? `安排在 ${change.date} ${change.start_time}-${change.end_time}`,
        }),
      );
    }

    // 按最终日程复核受影响任务及其后继的依赖顺序：移动/释放/新建导致后继早于前置或失去必要前置时整批回滚
    const liveEvents = events.map(toEventLike);
    const checkedTasks = new Set<string>();
    for (const affectedId of affectedTaskIds) {
      const chain = [affectedId, ...findDependentTaskIds(context, affectedId)];
      for (const taskId of chain) {
        if (checkedTasks.has(taskId)) continue;
        checkedTasks.add(taskId);
        const dependency = dependencyNotBefore(context, taskId, liveEvents);
        if (dependency.missing !== null) {
          const missing = typeof dependency.missing === 'string' ? dependency.missing : dependency.missing.title;
          throw AppError.conflict(`需先为前置任务「${missing}」安排日程`, { task_id: taskId });
        }
        if (!dependency.constraint) continue;
        const taskEvents = liveEvents
          .filter(
            (event) =>
              event.task_id === taskId &&
              !isEventElapsedToday(event, today, minutesNow) &&
              compareDates(event.date, today) >= 0,
          )
          .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
        const earliest = taskEvents[0];
        if (!earliest) continue;
        const earliestStart = earliest.start_time ? timeToMinutes(earliest.start_time) : 0;
        if (
          compareDates(earliest.date, dependency.constraint.date) < 0 ||
          (earliest.date === dependency.constraint.date && earliestStart < dependency.constraint.minutes)
        ) {
          const title = context.taskById.get(taskId)?.title ?? taskId;
          throw AppError.conflict(
            `前置任务到 ${dependency.constraint.date} ${minutesToTime(dependency.constraint.minutes)} 才结束，不能把「${title}」排到更早的 ${earliest.date} ${earliest.start_time ?? ''}`,
            {
              task_id: taskId,
              date: earliest.date,
              start_time: earliest.start_time,
              dependency_date: dependency.constraint.date,
              dependency_end_time: minutesToTime(dependency.constraint.minutes),
            },
          );
        }
      }
    }

    // 汇总按事务内实际写入与最终日程重算，只确认部分变更时不会保留未确认的预览收益
    const finalEventLikes = events.map(toEventLike);
    const summary = summaryFromState({
      context,
      dayStates,
      events: finalEventLikes,
      extra: {
        reclaimed_minutes: roundTo(releasedMinutes, 1),
        deferred_minutes: deltaMinutesFromDeferred(deferredTasks, context),
        overload: preview.summary.overload,
      },
    });

    const result: ReplanApplyResult = {
      ...preview,
      changes: appliedChanges,
      summary,
      applied: {
        created_events: createdEvents,
        moved_events: movedEvents,
        released_event_ids: releasedEventIds,
        deferred_tasks: deferredTasks,
        kept_task_ids: keptTaskIds,
        deduplicated_items: deduplicatedItems,
      },
      deduplicated: false,
      applied_at: stamp,
    };
    await tx
      .prepare(
        `INSERT INTO weekly_plan_applications (id, plan_id, week_start, kind, trigger, idempotency_key, result_json, created_at)
         VALUES (?, NULL, ?, 'replan', ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        weekStart,
        input.trigger,
        input.idempotency_key,
        JSON.stringify(result),
        stamp,
      );
    return result;
  });
}

function deltaMinutesFromDeferred(
  deferredTasks: ReplanApplyResult['applied']['deferred_tasks'],
  context: WeekContext,
): number {
  let total = 0;
  for (const item of deferredTasks) {
    const task = context.taskById.get(item.task_id);
    total += task?.estimated_minutes ?? DEFAULT_TASK_MINUTES;
  }
  return total;
}
