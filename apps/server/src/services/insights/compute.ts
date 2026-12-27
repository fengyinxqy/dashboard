import {
  INSIGHTS_CUSTOM_MAX_DAYS,
  INSIGHTS_OFFSET_MINUTES,
  INSIGHTS_TIMEZONE,
  type FocusInterval,
  type InsightsAiWindow,
  type InsightsComparisonReason,
  type InsightsComparisonReasonCode,
  type InsightsComparisonRule,
  type InsightsCoverage,
  type InsightsDayFact,
  type InsightsDayState,
  type InsightsDelta,
  type InsightsHabitQuota,
  type InsightsHabitQuotaWeek,
  type InsightsHabitQuotaWeekHabit,
  type InsightsPeriod,
  type InsightsPeriodComparison,
  type InsightsPeriodDeltas,
  type InsightsPeriodDetails,
  type InsightsPeriodFacts,
  type InsightsPeriodKey,
  type InsightsPeriodQuery,
  type InsightsPeriodResponse,
  type InsightsPreviousWindow,
  type InsightsRate,
  type InsightsReviewStats,
  type InsightsReviewStatus,
  type Task,
} from '@dashboard/shared';
import type { Db } from '../../db';
import {
  mapTask,
  parseJsonColumn,
  type AiDelegationRow,
  type CarryoverRow,
  type DailyReviewRow,
  type DailyPlanRow,
  type EventRow,
  type FocusSessionRow,
  type HabitCheckinRow,
  type HabitRow,
  type TaskRow,
} from '../../db/mappers';
import { addDays, compareDates, daysBetween, timeToMinutes } from '../../dates';
import { AppError } from '../../errors';
import { loadInsightsSource, type InsightsSource, type TaskSnapshotRow } from './source';
import {
  MAX_ENUM_DAYS,
  dayStartMs,
  enumerateDates,
  isWithinLocalDay,
  localDate,
  localDateFromMs,
  maxDate,
  median,
  minDate,
  mondayOf,
  roundTo,
  sundayOf,
  toMs,
} from './time';

interface ResolvedInterval {
  start: number;
  end: number;
}

interface DayOverlap {
  date: string;
  ms: number;
}

interface FocusDayAllocation {
  task_minutes: Map<string, number>;
  standalone_minutes: number;
  completed_sessions: number;
  total_minutes: number;
}

interface CanonicalDay {
  tasks_planned: number;
  tasks_completed: number;
  planned_minutes_total: number;
  actual_task_focus_minutes: number;
  standalone_focus_minutes: number;
  focus_minutes_total: number;
  tasks_without_time: number;
  completed_task_ids: string[];
  planned_task_ids: string[];
}

interface DayRecord {
  state: InsightsDayState;
  review_status: InsightsReviewStatus | null;
  canonical: CanonicalDay | null;
}

interface WindowResult {
  facts: InsightsPeriodFacts;
  days: InsightsDayFact[];
  details: InsightsPeriodDetails;
}

interface DeferredAndCancelled {
  deferred_task_days: number;
  deferred_ids: string[];
  cancelled_task_days: number;
  cancelled_pairs: string[];
  carryover_cancel_pairs: string[];
  direct_cancel_pairs: string[];
}

export interface InsightsEngineOptions {
  /** 业务日（YYYY-MM-DD）；默认按固定偏移从 nowMs 推导 */
  today?: string;
  /** 业务日固定偏移，默认东八区 +480 */
  offsetMinutes?: number;
  nowMs?: number;
}

// ---------- 专注会话（与 services/focus.ts 同口径，但日期切片按固定偏移） ----------

function parseIntervals(raw: string | null): FocusInterval[] {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (!Array.isArray(parsed)) return [];
  const result: FocusInterval[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.start_at === 'string' && typeof record.end_at === 'string') {
      result.push({ start_at: record.start_at, end_at: record.end_at });
    }
  }
  return result;
}

function mergeIntervals(intervals: ResolvedInterval[]): ResolvedInterval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: ResolvedInterval[] = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else merged.push({ ...item });
  }
  return merged;
}

export function resolveSessionIntervals(row: FocusSessionRow): ResolvedInterval[] {
  const parsed = parseIntervals(row.intervals);
  const raw: ResolvedInterval[] = [];
  for (const interval of parsed) {
    const start = Date.parse(interval.start_at);
    const end = Date.parse(interval.end_at);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) raw.push({ start, end });
  }
  if (raw.length === 0) {
    const start = Date.parse(row.started_at);
    if (!Number.isFinite(start)) return [];
    let end: number;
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

function sessionOverlapByDay(intervals: ResolvedInterval[], offsetMinutes: number): Map<string, number> {
  const byDay = new Map<string, number>();
  const dayMs = 24 * 60 * 60 * 1000;
  for (const interval of intervals) {
    let cursor = interval.start;
    while (cursor < interval.end) {
      const dateKey = localDateFromMs(cursor, offsetMinutes);
      const boundsStart = dayStartMs(dateKey, offsetMinutes);
      const segmentEnd = Math.min(interval.end, boundsStart + dayMs);
      const overlapMs = segmentEnd - Math.max(cursor, boundsStart);
      if (overlapMs > 0) byDay.set(dateKey, (byDay.get(dateKey) ?? 0) + overlapMs);
      if (segmentEnd <= cursor) break;
      cursor = segmentEnd;
    }
  }
  return byDay;
}

function allocateMinutesByDay(totalMinutes: number, overlaps: DayOverlap[]): Map<string, number> {
  const result = new Map<string, number>();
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

function buildFocusAllocations(rows: FocusSessionRow[], offsetMinutes: number): Map<string, FocusDayAllocation> {
  const result = new Map<string, FocusDayAllocation>();
  const completed = rows
    .filter((row) => row.status === 'completed' && row.mode === 'focus')
    .sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));
  for (const row of completed) {
    if (row.actual_minutes === 0 && row.task_id) {
      const key = localDate(row.started_at, offsetMinutes);
      if (!key) continue;
      const rec = result.get(key) ?? { task_minutes: new Map<string, number>(), standalone_minutes: 0, completed_sessions: 0, total_minutes: 0 };
      if (!rec.task_minutes.has(row.task_id)) rec.task_minutes.set(row.task_id, 0);
      result.set(key, rec);
      continue;
    }
    const intervals = resolveSessionIntervals(row);
    if (intervals.length === 0) continue;
    const byDay = sessionOverlapByDay(intervals, offsetMinutes);
    const overlaps = [...byDay.entries()].map(([date, ms]) => ({ date, ms }));
    const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
    if (totalMs <= 0) continue;
    const totalMinutes = row.actual_minutes ?? Math.round(totalMs / 60_000);
    const allocation = allocateMinutesByDay(totalMinutes, overlaps);
    for (const [dateKey, minutes] of allocation) {
      if (minutes <= 0) continue;
      let rec = result.get(dateKey);
      if (!rec) {
        rec = { task_minutes: new Map(), standalone_minutes: 0, completed_sessions: 0, total_minutes: 0 };
        result.set(dateKey, rec);
      }
      rec.completed_sessions += 1;
      if (row.task_id) rec.task_minutes.set(row.task_id, (rec.task_minutes.get(row.task_id) ?? 0) + minutes);
      else rec.standalone_minutes += minutes;
    }
  }
  for (const rec of result.values()) {
    rec.total_minutes = rec.standalone_minutes + [...rec.task_minutes.values()].reduce((sum, value) => sum + value, 0);
  }
  return result;
}

// ---------- 日视图（镜像 daily-reviews.ts computeLiveReviewSummary） ----------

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
    if (item.start <= currentEnd) currentEnd = Math.max(currentEnd, item.end);
    else {
      total += currentEnd - currentStart;
      currentStart = item.start;
      currentEnd = item.end;
    }
  }
  total += currentEnd - currentStart;
  return total;
}

function plannedMinutesByTask(dayEvents: EventRow[]): Map<string, number> {
  const intervalsByTask = new Map<string, MinuteInterval[]>();
  for (const event of dayEvents) {
    if (!event.task_id || event.all_day === 1 || !event.start_time || !event.end_time) continue;
    const start = timeToMinutes(event.start_time);
    const end = timeToMinutes(event.end_time);
    if (end <= start) continue;
    const list = intervalsByTask.get(event.task_id) ?? [];
    list.push({ start, end });
    intervalsByTask.set(event.task_id, list);
  }
  const result = new Map<string, number>();
  for (const [taskId, list] of intervalsByTask) {
    const minutes = unionMinutes(list);
    if (minutes > 0) result.set(taskId, minutes);
  }
  return result;
}

function parseTaskSnapshot(raw: string | null | undefined): Task | null {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.title !== 'string') return null;
  return parsed as Task;
}

function parseFocusIds(raw: string | null): string[] {
  const parsed = parseJsonColumn<unknown>(raw, []);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
}

function parseSnapshotComparisons(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null);
}

function canonicalFromSnapshot(snapshot: Record<string, unknown>): CanonicalDay {
  const comparisonsRaw = Array.isArray(snapshot.task_comparisons) ? snapshot.task_comparisons : [];
  const comparisons = parseSnapshotComparisons(snapshot.task_comparisons);
  const completedIds = Array.isArray(snapshot.completed_tasks)
    ? snapshot.completed_tasks
        .map((item) =>
          typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>).id === 'string'
            ? ((item as Record<string, unknown>).id as string)
            : null,
        )
        .filter((id): id is string => id !== null)
    : comparisons
        .filter((item) => item.completed === true && typeof item.task_id === 'string')
        .map((item) => item.task_id as string);
  const plannedIds = comparisons
    .map((item) => item.task_id)
    .filter((id): id is string => typeof id === 'string');
  const numOrZero = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return {
    tasks_planned: comparisonsRaw.length,
    tasks_completed: completedIds.length,
    planned_minutes_total: numOrZero(snapshot.planned_minutes_total),
    actual_task_focus_minutes: numOrZero(snapshot.actual_focus_minutes_total),
    standalone_focus_minutes: numOrZero(snapshot.standalone_focus_minutes),
    focus_minutes_total: numOrZero(snapshot.focus_minutes_total),
    tasks_without_time: numOrZero(snapshot.tasks_without_time),
    completed_task_ids: completedIds,
    planned_task_ids: plannedIds,
  };
}

// ---------- 数值工具 ----------

function rate(numerator: number, denominator: number, digits = 1): InsightsRate {
  if (!denominator) {
    return { numerator, denominator, value: null, unit: 'percent', null_reason: 'zero_denominator' };
  }
  return { numerator, denominator, value: roundTo((numerator / denominator) * 100, digits), unit: 'percent' };
}

function ratioPercent(numerator: number, denominator: number, digits = 0): InsightsRate {
  return rate(numerator, denominator, digits);
}

const UNKNOWN_REASON = 'no_recorded_days' as const;

function unknownRate(): InsightsRate {
  return {
    numerator: null,
    denominator: null,
    value: null,
    unit: 'percent',
    null_reason: UNKNOWN_REASON,
  };
}

function emptyAi(): InsightsAiWindow {
  return {
    archived_deliveries: 0,
    archived_ids: [],
    cycle_samples: [],
    cycle_median_minutes: null,
    returned_events: 0,
    returned_ids: [],
    unknown_reason: null,
  };
}

function emptyHabitQuota(): InsightsHabitQuota {
  return { done: 0, expected: 0, rate: rate(0, 0), weeks: [], unknown_reason: null };
}

function emptyDeferred(): DeferredAndCancelled {
  return {
    deferred_task_days: 0,
    deferred_ids: [],
    cancelled_task_days: 0,
    cancelled_pairs: [],
    carryover_cancel_pairs: [],
    direct_cancel_pairs: [],
  };
}

// ---------- 引擎 ----------

export class InsightsEngine {
  readonly offsetMinutes: number;
  readonly today: string;
  readonly coverageStart: string | null;
  readonly coverageEnd: string | null;

  private readonly source: InsightsSource;
  private readonly recordedSet = new Set<string>();
  private readonly focusByDate: Map<string, FocusDayAllocation>;
  private readonly taskById: Map<string, TaskRow>;
  private readonly planByDate: Map<string, DailyPlanRow>;
  private readonly reviewByDate: Map<string, DailyReviewRow>;
  private readonly eventsByDate: Map<string, EventRow[]>;
  private readonly carryoversByDate: Map<string, CarryoverRow[]>;
  private readonly snapshotsByDate: Map<string, TaskSnapshotRow[]>;
  private readonly dueTasksByDate: Map<string, TaskRow[]>;
  private readonly doneTasksByLocalDate: Map<string, TaskRow[]>;
  private readonly legacyFocusIds: string[];
  private readonly activeHabits: HabitRow[];
  private readonly habitCheckinDatesByHabit: Map<string, Set<string>>;
  private readonly rawCheckinByDate: Map<string, number>;
  private readonly delegatedTaskIds: Set<string>;
  private readonly dayCache = new Map<string, DayRecord>();

  constructor(source: InsightsSource, options: InsightsEngineOptions = {}) {
    this.source = source;
    this.offsetMinutes = options.offsetMinutes ?? INSIGHTS_OFFSET_MINUTES;
    this.today = options.today ?? localDateFromMs(options.nowMs ?? Date.now(), this.offsetMinutes);
    this.focusByDate = buildFocusAllocations(source.focusSessions, this.offsetMinutes);

    this.taskById = new Map(source.tasks.map((row) => [row.id, row]));
    this.planByDate = new Map(source.dailyPlans.map((row) => [row.date, row]));
    this.reviewByDate = new Map(source.dailyReviews.map((row) => [row.date, row]));

    this.eventsByDate = groupBy(source.events, (row) => row.date);
    for (const list of this.eventsByDate.values()) {
      list.sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.id.localeCompare(b.id));
    }
    this.carryoversByDate = groupBy(source.carryovers, (row) => row.date);
    for (const list of this.carryoversByDate.values()) {
      list.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
    }
    this.snapshotsByDate = groupBy(source.taskSnapshots, (row) => row.date);
    this.dueTasksByDate = groupBy(
      source.tasks.filter((row) => row.due_date !== null),
      (row) => row.due_date as string,
    );
    for (const list of this.dueTasksByDate.values()) {
      list.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));
    }
    this.doneTasksByLocalDate = new Map();
    for (const row of source.tasks) {
      if (row.status !== 'done' || row.cancelled_at) continue;
      const date = localDate(row.completed_at, this.offsetMinutes);
      if (!date) continue;
      const list = this.doneTasksByLocalDate.get(date) ?? [];
      list.push(row);
      this.doneTasksByLocalDate.set(date, list);
    }
    for (const list of this.doneTasksByLocalDate.values()) {
      list.sort(
        (a, b) =>
          (a.completed_at ?? '').localeCompare(b.completed_at ?? '') ||
          (a.created_at ?? '').localeCompare(b.created_at ?? '') ||
          a.id.localeCompare(b.id),
      );
    }
    this.legacyFocusIds = source.tasks
      .filter((row) => row.status === 'todo' && !row.cancelled_at && row.is_today_focus === 1)
      .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id))
      .map((row) => row.id);

    this.activeHabits = source.habits
      .filter((habit) => Number(habit.archived) !== 1)
      .sort(
        (a, b) =>
          (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
          (a.created_at ?? '').localeCompare(b.created_at ?? '') ||
          a.id.localeCompare(b.id),
      );

    this.habitCheckinDatesByHabit = new Map();
    const seenCheckinKeys = new Set<string>();
    this.rawCheckinByDate = new Map();
    for (const checkin of source.habitCheckins) {
      const dates = this.habitCheckinDatesByHabit.get(checkin.habit_id) ?? new Set<string>();
      dates.add(checkin.date);
      this.habitCheckinDatesByHabit.set(checkin.habit_id, dates);
      const key = `${checkin.habit_id}|${checkin.date}`;
      if (seenCheckinKeys.has(key)) continue;
      seenCheckinKeys.add(key);
      this.rawCheckinByDate.set(checkin.date, (this.rawCheckinByDate.get(checkin.date) ?? 0) + 1);
    }

    this.delegatedTaskIds = new Set(
      source.aiDelegations
        .filter((row) => row.source_task_id !== null && row.source_task_id !== undefined)
        .map((row) => row.source_task_id as string),
    );

    this.collectRecordedDates();
    const recordedDaysUpToToday = [...this.recordedSet]
      .filter((date) => compareDates(date, this.today) <= 0)
      .sort(compareDates);
    this.coverageStart = recordedDaysUpToToday[0] ?? null;
    this.coverageEnd = recordedDaysUpToToday[recordedDaysUpToToday.length - 1] ?? null;
  }

  // ---------- 记录覆盖 ----------

  private addDate(date: unknown): void {
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) this.recordedSet.add(date);
  }

  private addIso(iso: string | null | undefined): void {
    const date = localDate(iso, this.offsetMinutes);
    if (date) this.recordedSet.add(date);
  }

  private addIntervalDays(startMs: number, endMs: number): void {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
    const startDate = localDateFromMs(startMs, this.offsetMinutes);
    const endDate = localDateFromMs(endMs - 1, this.offsetMinutes);
    for (const date of enumerateDates(startDate, endDate, MAX_ENUM_DAYS)) this.recordedSet.add(date);
  }

  private collectRecordedDates(): void {
    const source = this.source;
    for (const plan of source.dailyPlans) this.addDate(plan.date);
    for (const review of source.dailyReviews) this.addDate(review.date);
    for (const carryover of source.carryovers) {
      this.addDate(carryover.date);
    }
    for (const snapshot of source.taskSnapshots) {
      this.addDate(snapshot.date);
    }
    for (const event of source.events) {
      this.addDate(event.date);
      this.addIso(event.created_at);
    }
    for (const checkin of source.habitCheckins) {
      this.addDate(checkin.date);
    }
    for (const task of source.tasks) {
      this.addIso(task.created_at);
      this.addIso(task.completed_at);
      this.addIso(task.cancelled_at);
    }
    for (const session of source.focusSessions) {
      this.addIso(session.started_at);
      this.addIso(session.ended_at);
      for (const interval of parseIntervals(session.intervals)) {
        const start = toMs(interval.start_at);
        const end = toMs(interval.end_at);
        if (start !== null && end !== null && end > start) this.addIntervalDays(start, end);
      }
      for (const interval of resolveSessionIntervals(session)) this.addIntervalDays(interval.start, interval.end);
    }
    for (const delegation of source.aiDelegations) {
      this.addIso(delegation.created_at);
      this.addIso(delegation.dispatched_at);
      this.addIso(delegation.archived_at);
      this.addIso(delegation.returned_to_self_at);
    }
    for (const feedback of source.aiFeedback) this.addIso(feedback.created_at);
    for (const suggestion of source.scheduleSuggestions) {
      this.addDate(suggestion.plan_date);
      this.addIso(suggestion.created_at);
      this.addIso(suggestion.confirmed_at);
    }
  }

  dayState(date: string): InsightsDayState {
    if (compareDates(date, this.today) > 0) return 'future';
    if (!this.coverageStart || compareDates(date, this.coverageStart) < 0) return 'before_coverage';
    return this.recordedSet.has(date) ? 'recorded' : 'unrecorded';
  }

  // ---------- 日记录 ----------

  private computeLiveDay(date: string): CanonicalDay {
    const planRow = this.planByDate.get(date);
    const focusIds =
      planRow && planRow.focus_task_ids !== null && planRow.focus_task_ids !== undefined
        ? parseFocusIds(planRow.focus_task_ids)
        : this.legacyFocusIds;

    const dayEvents = this.eventsByDate.get(date) ?? [];
    const allocation: FocusDayAllocation = this.focusByDate.get(date) ?? {
      task_minutes: new Map(),
      standalone_minutes: 0,
      completed_sessions: 0,
      total_minutes: 0,
    };
    const carryoverRows = this.carryoversByDate.get(date) ?? [];

    const snapshotByTask = new Map<string, Task>();
    for (const row of this.snapshotsByDate.get(date) ?? []) {
      const snapshot = parseTaskSnapshot(row.snapshot_json);
      if (snapshot) snapshotByTask.set(row.task_id, snapshot);
    }
    for (const row of carryoverRows) {
      const snapshot = parseTaskSnapshot(row.task_snapshot);
      if (snapshot && !snapshotByTask.has(row.task_id)) snapshotByTask.set(row.task_id, snapshot);
    }

    const dueRows = (this.dueTasksByDate.get(date) ?? []).filter((row) => !row.cancelled_at);
    const completedInDay = this.doneTasksByLocalDate.get(date) ?? [];

    const taskIds = new Set<string>();
    for (const id of focusIds) taskIds.add(id);
    for (const event of dayEvents) if (event.task_id) taskIds.add(event.task_id);
    for (const id of allocation.task_minutes.keys()) taskIds.add(id);
    for (const row of dueRows) taskIds.add(row.id);
    for (const row of completedInDay) taskIds.add(row.id);
    for (const row of carryoverRows) taskIds.add(row.task_id);
    for (const id of snapshotByTask.keys()) taskIds.add(id);

    const dbTasks = new Map<string, Task>();
    for (const id of taskIds) {
      const row = this.taskById.get(id);
      if (row) dbTasks.set(id, mapTask(row));
    }

    const movedTaskIds = new Set(carryoverRows.filter((row) => row.action === 'move' && row.target_date !== date).map((row) => row.task_id));
    const taskList: Task[] = [];
    for (const id of taskIds) {
      const movedLater = (dbTasks.get(id)?.due_date ?? '') > date && snapshotByTask.has(id);
      const task = movedTaskIds.has(id) || movedLater
        ? (snapshotByTask.get(id) ?? dbTasks.get(id))
        : (dbTasks.get(id) ?? snapshotByTask.get(id));
      if (!task) continue;
      if (task.status === 'cancelled') continue;
      taskList.push(task);
    }

    const plannedMap = plannedMinutesByTask(dayEvents);
    const focusRank = new Map(focusIds.map((id, index) => [id, index]));
    taskList.sort((a, b) => {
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

    let tasksCompleted = 0;
    let plannedTotal = 0;
    let actualTaskTotal = 0;
    let tasksWithoutTime = 0;
    const completedTaskIds: string[] = [];
    for (const task of taskList) {
      const planned = plannedMap.get(task.id) ?? null;
      const actual = allocation.task_minutes.get(task.id) ?? null;
      if (planned !== null) plannedTotal += planned;
      if (actual !== null) actualTaskTotal += actual;
      if (planned === null && actual === null) tasksWithoutTime += 1;
      const completed = task.status === 'done' && isWithinLocalDay(task.completed_at, date, this.offsetMinutes);
      if (completed) {
        tasksCompleted += 1;
        completedTaskIds.push(task.id);
      }
    }

    return {
      tasks_planned: taskList.length,
      tasks_completed: tasksCompleted,
      planned_minutes_total: plannedTotal,
      actual_task_focus_minutes: actualTaskTotal,
      standalone_focus_minutes: allocation.standalone_minutes,
      focus_minutes_total: actualTaskTotal + allocation.standalone_minutes,
      tasks_without_time: tasksWithoutTime,
      completed_task_ids: completedTaskIds,
      planned_task_ids: taskList.map((task) => task.id),
    };
  }

  private getDayRecord(date: string): DayRecord {
    const cached = this.dayCache.get(date);
    if (cached) return cached;
    const state = this.dayState(date);
    if (state !== 'recorded') {
      const rec: DayRecord = { state, review_status: null, canonical: null };
      this.dayCache.set(date, rec);
      return rec;
    }
    let canonical = this.computeLiveDay(date);
    let reviewStatus: InsightsReviewStatus = 'no_review';
    const reviewRow = this.reviewByDate.get(date);
    if (reviewRow) {
      reviewStatus = reviewRow.skipped_at ? 'skipped' : reviewRow.status;
      const parsed = parseJsonColumn<unknown>(reviewRow.snapshot_json, null);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        canonical = canonicalFromSnapshot(parsed as Record<string, unknown>);
      }
    }
    const rec: DayRecord = { state, review_status: reviewStatus, canonical };
    this.dayCache.set(date, rec);
    return rec;
  }

  // ---------- 指标聚合 ----------

  private summarizeCoverage(dates: string[], futureDates: string[] = []): InsightsCoverage {
    const dayStates: Record<string, InsightsDayState> = {};
    const recorded: string[] = [];
    const unrecorded: string[] = [];
    const beforeCoverage: string[] = [];
    for (const date of dates) {
      const state = this.dayState(date);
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

  private weeksIntersecting(start: string, end: string): string[] {
    const weeks: string[] = [];
    if (compareDates(start, end) > 0) return weeks;
    const endMonday = mondayOf(end);
    let cursor = mondayOf(start);
    while (compareDates(cursor, endMonday) <= 0) {
      weeks.push(cursor);
      cursor = addDays(cursor, 7);
    }
    return weeks;
  }

  private computeHabitQuota(start: string, end: string): InsightsHabitQuota {
    const weeks: InsightsHabitQuotaWeek[] = [];
    let totalExpected = 0;
    let totalDone = 0;
    for (const weekStart of this.weeksIntersecting(start, end)) {
      const weekEnd = addDays(weekStart, 6);
      const segStart = maxDate(weekStart, start) as string;
      const segEnd = minDate(weekEnd, end) as string;
      const activeDates = enumerateDates(segStart, segEnd, 7).filter(
        (date) => compareDates(date, this.today) <= 0 && this.recordedSet.has(date),
      );
      const habitRows: InsightsHabitQuotaWeekHabit[] = [];
      for (const habit of this.activeHabits) {
        const createdDate = localDate(habit.created_at, this.offsetMinutes) ?? segStart;
        const activeDays = activeDates.filter((date) => compareDates(date, createdDate) >= 0).length;
        const expected = Math.min(Number(habit.target_days_per_week), activeDays);
        if (expected <= 0) continue;
        const allDates = this.habitCheckinDatesByHabit.get(habit.id) ?? new Set<string>();
        let rawDone = 0;
        for (const date of allDates) {
          if (compareDates(date, segStart) < 0 || compareDates(date, segEnd) > 0) continue;
          if (compareDates(date, createdDate) < 0 || compareDates(date, this.today) > 0) continue;
          rawDone += 1;
        }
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
    return {
      done: totalDone,
      expected: totalExpected,
      rate: rate(totalDone, totalExpected),
      weeks,
      unknown_reason: null,
    };
  }

  private computeAiWindow(start: string, end: string): InsightsAiWindow {
    const archived: AiDelegationRow[] = [];
    for (const row of this.source.aiDelegations) {
      if (row.status !== 'archived' || !row.archived_at) continue;
      const date = localDate(row.archived_at, this.offsetMinutes);
      if (!date || date < start || date > end) continue;
      archived.push(row);
    }
    const cycles: number[] = [];
    for (const row of archived) {
      const archivedMs = toMs(row.archived_at);
      const dispatchedMs = toMs(row.dispatched_at);
      if (archivedMs === null || dispatchedMs === null || archivedMs < dispatchedMs) continue;
      cycles.push(roundTo((archivedMs - dispatchedMs) / 60_000, 1));
    }
    cycles.sort((a, b) => a - b);
    const returned: AiDelegationRow[] = [];
    for (const row of this.source.aiDelegations) {
      if (!row.returned_to_self_at) continue;
      const date = localDate(row.returned_to_self_at, this.offsetMinutes);
      if (!date || date < start || date > end) continue;
      returned.push(row);
    }
    const medianValue = median(cycles);
    return {
      archived_deliveries: archived.length,
      archived_ids: archived.map((row) => row.id).sort(),
      cycle_samples: cycles,
      cycle_median_minutes: medianValue === null ? null : roundTo(medianValue, 1),
      returned_events: returned.length,
      returned_ids: returned.map((row) => row.id).sort(),
      unknown_reason: null,
    };
  }

  private computeDeferredAndCancelled(start: string, end: string): DeferredAndCancelled {
    const deferred = this.source.carryovers.filter(
      (row) => row.date >= start && row.date <= end && (row.action === 'move' || row.action === 'keep'),
    );
    const cancelledPairs = new Set<string>();
    const carryoverCancelPairs: string[] = [];
    for (const row of this.source.carryovers) {
      if (row.date < start || row.date > end || row.action !== 'cancel') continue;
      const pair = `${row.task_id}|${row.date}`;
      cancelledPairs.add(pair);
      carryoverCancelPairs.push(pair);
    }
    const directCancelPairs: string[] = [];
    for (const task of this.source.tasks) {
      if (!task.cancelled_at) continue;
      const date = localDate(task.cancelled_at, this.offsetMinutes);
      if (!date || date < start || date > end) continue;
      const pair = `${task.id}|${date}`;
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

  private computeReviewStats(recordedDates: string[]): InsightsReviewStats {
    const counts: Record<InsightsReviewStatus, number> = { final: 0, draft: 0, skipped: 0, no_review: 0 };
    for (const date of recordedDates) {
      const status = this.getDayRecord(date).review_status ?? 'no_review';
      counts[status] += 1;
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
      unknown_reason: null,
    };
  }

  private rawCheckinCount(start: string, end: string): number {
    let total = 0;
    for (const [date, count] of this.rawCheckinByDate) {
      if (date >= start && date <= end) total += count;
    }
    return total;
  }

  private buildWindow(effectiveDates: string[]): WindowResult {
    const recordedDates = effectiveDates.filter((date) => this.dayState(date) === 'recorded');
    const days: InsightsDayFact[] = effectiveDates.map((date) => {
      const rec = this.getDayRecord(date);
      if (!rec.canonical) {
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
      const canonical = rec.canonical;
      return {
        date,
        state: 'recorded',
        review_status: rec.review_status,
        tasks_planned: canonical.tasks_planned,
        tasks_completed: canonical.tasks_completed,
        planned_minutes_total: canonical.planned_minutes_total,
        task_focus_minutes: canonical.actual_task_focus_minutes,
        standalone_focus_minutes: canonical.standalone_focus_minutes,
        focus_minutes_total: canonical.focus_minutes_total,
        tasks_without_time: canonical.tasks_without_time,
        habit_checkins_raw: this.rawCheckinByDate.get(date) ?? 0,
      };
    });

    // 窗口内没有任何已记录日：该区间是“未知”，不是“全为零”。
    // 所有累计指标返回 null + unknown_reason，比率返回 null_reason='no_recorded_days'；
    // 已记录但实际为零的日期仍走下方正常路径并保留 0。
    if (recordedDates.length === 0) {
      return {
        facts: {
          recorded_days: 0,
          unknown_reason: UNKNOWN_REASON,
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
          habit_quota: { done: null, expected: null, rate: unknownRate(), weeks: [], unknown_reason: UNKNOWN_REASON },
          ai: {
            archived_deliveries: null,
            archived_ids: [],
            cycle_samples: [],
            cycle_median_minutes: null,
            returned_events: null,
            returned_ids: [],
            unknown_reason: UNKNOWN_REASON,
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
            unknown_reason: UNKNOWN_REASON,
          },
        },
        days,
        details: {
          deferred_ids: [],
          cancelled_pairs: [],
          carryover_cancel_pairs: [],
          direct_cancel_pairs: [],
          unique_planned_task_ids: [],
          unique_completed_task_ids: [],
          unknown_reason: UNKNOWN_REASON,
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
    const uniquePlanned = new Set<string>();
    const uniqueCompleted = new Set<string>();
    for (const date of recordedDates) {
      const canonical = this.getDayRecord(date).canonical!;
      tasksPlannedDays += canonical.tasks_planned;
      tasksCompletedDays += canonical.tasks_completed;
      plannedTaskMinutes += canonical.planned_minutes_total;
      taskFocusMinutes += canonical.actual_task_focus_minutes;
      standaloneFocusMinutes += canonical.standalone_focus_minutes;
      focusMinutesTotal += canonical.focus_minutes_total;
      tasksWithoutTime += canonical.tasks_without_time;
      for (const id of canonical.planned_task_ids) uniquePlanned.add(id);
      for (const id of canonical.completed_task_ids) uniqueCompleted.add(id);
    }

    const start = effectiveDates[0] ?? null;
    const end = effectiveDates[effectiveDates.length - 1] ?? null;
    const ai = start && end ? this.computeAiWindow(start, end) : emptyAi();
    const deferredAndCancelled =
      start && end ? this.computeDeferredAndCancelled(start, end) : emptyDeferred();
    const habitQuota = start && end ? this.computeHabitQuota(start, end) : emptyHabitQuota();
    const rawCheckins = start && end ? this.rawCheckinCount(start, end) : 0;

    const facts: InsightsPeriodFacts = {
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
      habit_quota: habitQuota,
      ai,
      deferred_task_days: deferredAndCancelled.deferred_task_days,
      cancelled_task_days: deferredAndCancelled.cancelled_task_days,
      review: this.computeReviewStats(recordedDates),
    };

    const details: InsightsPeriodDetails = {
      deferred_ids: deferredAndCancelled.deferred_ids,
      cancelled_pairs: deferredAndCancelled.cancelled_pairs,
      carryover_cancel_pairs: deferredAndCancelled.carryover_cancel_pairs,
      direct_cancel_pairs: deferredAndCancelled.direct_cancel_pairs,
      unique_planned_task_ids: [...uniquePlanned].sort(),
      unique_completed_task_ids: [...uniqueCompleted].sort(),
      unknown_reason: null,
    };

    return { facts, days, details };
  }

  // ---------- 环比 ----------

  private deltaEntry(current: number | null, previous: number | null, unit: InsightsDelta['unit']): InsightsDelta {
    const entry: InsightsDelta = { current, previous, delta: null, unit };
    if (current === null || previous === null) {
      entry.null_reason = 'missing_value';
      return entry;
    }
    entry.delta = roundTo(current - previous, 1);
    return entry;
  }

  private buildDeltas(current: InsightsPeriodFacts, previous: InsightsPeriodFacts): InsightsPeriodDeltas {
    const rateValue = (value: InsightsRate | null | undefined): number | null => (value ? value.value : null);
    return {
      tasks_completed_days: this.deltaEntry(current.tasks_completed_days, previous.tasks_completed_days, 'count'),
      tasks_planned_days: this.deltaEntry(current.tasks_planned_days, previous.tasks_planned_days, 'count'),
      task_completion_rate: this.deltaEntry(
        rateValue(current.task_completion_rate),
        rateValue(previous.task_completion_rate),
        'percentage_points',
      ),
      unique_tasks_planned: this.deltaEntry(current.unique_tasks_planned, previous.unique_tasks_planned, 'count'),
      unique_tasks_completed: this.deltaEntry(current.unique_tasks_completed, previous.unique_tasks_completed, 'count'),
      unique_task_completion_rate: this.deltaEntry(
        rateValue(current.unique_task_completion_rate),
        rateValue(previous.unique_task_completion_rate),
        'percentage_points',
      ),
      planned_task_minutes: this.deltaEntry(current.planned_task_minutes, previous.planned_task_minutes, 'minutes'),
      focus_minutes_total: this.deltaEntry(current.focus_minutes_total, previous.focus_minutes_total, 'minutes'),
      focus_ratio: this.deltaEntry(rateValue(current.focus_ratio), rateValue(previous.focus_ratio), 'percentage_points'),
      tasks_without_time: this.deltaEntry(current.tasks_without_time, previous.tasks_without_time, 'count'),
      time_recorded_rate: this.deltaEntry(
        rateValue(current.time_recorded_rate),
        rateValue(previous.time_recorded_rate),
        'percentage_points',
      ),
      habit_quota_rate: this.deltaEntry(
        rateValue(current.habit_quota.rate),
        rateValue(previous.habit_quota.rate),
        'percentage_points',
      ),
      habit_checkins: this.deltaEntry(current.habit_checkins, previous.habit_checkins, 'count'),
      ai_archived_deliveries: this.deltaEntry(current.ai.archived_deliveries, previous.ai.archived_deliveries, 'count'),
      ai_cycle_median_minutes: this.deltaEntry(
        current.ai.cycle_median_minutes,
        previous.ai.cycle_median_minutes,
        'minutes',
      ),
      deferred_task_days: this.deltaEntry(current.deferred_task_days, previous.deferred_task_days, 'count'),
      cancelled_task_days: this.deltaEntry(current.cancelled_task_days, previous.cancelled_task_days, 'count'),
      review_final_rate: this.deltaEntry(
        rateValue(current.review.final_rate),
        rateValue(previous.review.final_rate),
        'percentage_points',
      ),
      review_any_rate: this.deltaEntry(
        rateValue(current.review.any_rate),
        rateValue(previous.review.any_rate),
        'percentage_points',
      ),
    };
  }

  private buildComparison(input: {
    currentDates: string[];
    effectiveEnd: string;
    sameWeekdaysPrevious: boolean;
    currentFacts: InsightsPeriodFacts;
  }): InsightsPeriodComparison {
    const { currentDates, effectiveEnd, sameWeekdaysPrevious, currentFacts } = input;
    const rule: InsightsComparisonRule = sameWeekdaysPrevious
      ? 'previous_same_weekdays'
      : 'previous_equal_length_window';
    if (currentDates.length === 0) {
      return {
        eligible: false,
        rule,
        previous: null,
        reasons: [{ code: 'empty_current_window', dates: [] }],
        deltas: null,
      };
    }
    const start = currentDates[0]!;
    let prevStart: string;
    let prevEnd: string;
    if (sameWeekdaysPrevious) {
      prevStart = addDays(start, -7);
      prevEnd = addDays(effectiveEnd, -7);
    } else {
      const length = currentDates.length;
      prevEnd = addDays(start, -1);
      prevStart = addDays(prevEnd, -(length - 1));
    }
    const prevDates = enumerateDates(prevStart, prevEnd, currentDates.length);
    const reasons: InsightsComparisonReason[] = [];
    this.pushReason(reasons, 'current_before_coverage', currentDates.filter((d) => this.dayState(d) === 'before_coverage'));
    this.pushReason(reasons, 'current_unrecorded', currentDates.filter((d) => this.dayState(d) === 'unrecorded'));
    this.pushReason(reasons, 'previous_before_coverage', prevDates.filter((d) => this.dayState(d) === 'before_coverage'));
    this.pushReason(reasons, 'previous_unrecorded', prevDates.filter((d) => this.dayState(d) === 'unrecorded'));
    this.pushReason(reasons, 'previous_future', prevDates.filter((d) => this.dayState(d) === 'future'));
    const prevWindow = this.buildWindow(prevDates);
    if (currentFacts.unknown_reason) reasons.push({ code: 'current_no_recorded_days', dates: [] });
    if (prevWindow.facts.unknown_reason) reasons.push({ code: 'previous_no_recorded_days', dates: [] });
    const eligible = reasons.length === 0;
    const previous: InsightsPreviousWindow = {
      start: prevStart,
      end: prevEnd,
      coverage: this.summarizeCoverage(prevDates),
      facts: prevWindow.facts,
      days: prevWindow.days,
      details: prevWindow.details,
    };
    return {
      eligible,
      rule,
      previous,
      reasons,
      deltas: eligible ? this.buildDeltas(currentFacts, prevWindow.facts) : null,
    };
  }

  private pushReason(reasons: InsightsComparisonReason[], code: InsightsComparisonReasonCode, dates: string[]): void {
    if (dates.length > 0) reasons.push({ code, dates });
  }

  // ---------- 周期 ----------

  private buildPeriod(input: {
    key: InsightsPeriodKey;
    label: string;
    start: string;
    calendarEnd: string;
    sameWeekdaysPrevious: boolean;
  }): InsightsPeriod {
    const { key, label, start, calendarEnd, sameWeekdaysPrevious } = input;
    const effectiveEnd = minDate(calendarEnd, this.today) as string;
    const calendarDates = enumerateDates(start, calendarEnd, INSIGHTS_CUSTOM_MAX_DAYS);
    const effectiveDates = calendarDates.filter((date) => compareDates(date, this.today) <= 0);
    const futureDates = calendarDates.filter((date) => compareDates(date, this.today) > 0);
    const coverage = this.summarizeCoverage(effectiveDates, futureDates);
    const window = this.buildWindow(effectiveDates);
    const comparison = this.buildComparison({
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

  buildPeriodForQuery(query: InsightsPeriodQuery): InsightsPeriod {
    switch (query.period) {
      case 'this_week':
        return this.buildPeriod({
          key: 'this_week',
          label: '本周（自然周，周一至周日）',
          start: mondayOf(this.today),
          calendarEnd: minDate(sundayOf(this.today), '9999-12-31') as string,
          sameWeekdaysPrevious: true,
        });
      case 'last_7d':
        return this.buildPeriod({
          key: 'last_7d',
          label: '近 7 天（滚动窗口）',
          start: addDays(this.today, -6),
          calendarEnd: this.today,
          sameWeekdaysPrevious: false,
        });
      case 'last_30d':
        return this.buildPeriod({
          key: 'last_30d',
          label: '近 30 天（滚动窗口）',
          start: addDays(this.today, -29),
          calendarEnd: this.today,
          sameWeekdaysPrevious: false,
        });
      case 'custom': {
        if (!query.start || !query.end) {
          throw AppError.badRequest('自定义区间需要 start 和 end');
        }
        if (compareDates(query.start, query.end) > 0) {
          throw AppError.badRequest('start 不能晚于 end');
        }
        if (daysBetween(query.start, query.end) + 1 > INSIGHTS_CUSTOM_MAX_DAYS) {
          throw AppError.badRequest(`自定义区间最长 ${INSIGHTS_CUSTOM_MAX_DAYS} 天`);
        }
        return this.buildPeriod({
          key: 'custom',
          label: '自定义区间',
          start: query.start,
          calendarEnd: query.end,
          sameWeekdaysPrevious: false,
        });
      }
    }
  }
}

function groupBy<T>(rows: T[], keyFn: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyFn(row);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return map;
}

export async function getInsightsPeriod(
  db: Db,
  query: InsightsPeriodQuery,
  options: InsightsEngineOptions = {},
): Promise<InsightsPeriodResponse> {
  const source = await loadInsightsSource(db);
  const engine = new InsightsEngine(source, options);
  const period = engine.buildPeriodForQuery(query);
  return {
    meta: {
      today: engine.today,
      timezone: INSIGHTS_TIMEZONE,
      offset_minutes: engine.offsetMinutes,
    },
    coverage_start: engine.coverageStart,
    coverage_end: engine.coverageEnd,
    period,
  };
}
