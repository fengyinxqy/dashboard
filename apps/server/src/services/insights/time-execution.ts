import {
  INSIGHTS_TIMEZONE,
  type DailyReviewTask,
  type InsightsBacklogItem,
  type InsightsBacklogReason,
  type InsightsComparisonReason,
  type InsightsFocusSlot,
  type InsightsFocusSlotKey,
  type InsightsPeriodQuery,
  type InsightsRate,
  type InsightsTaskExecutionRow,
  type InsightsTaskFocusSplit,
  type InsightsTaskPlannedSegment,
  type InsightsTimeExecutionDay,
  type InsightsTimeExecutionResponse,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from '@dashboard/shared';
import type { Db } from '../../db';
import {
  mapTask,
  parseJsonColumn,
  type CarryoverRow,
  type EventRow,
  type FocusSessionRow,
  type TaskRow,
} from '../../db/mappers';
import { daysBetween, timeToMinutes } from '../../dates';
import { InsightsEngine, resolveSessionIntervals, type InsightsEngineOptions } from './compute';
import { loadInsightsSource, type InsightsSource } from './source';
import { dayStartMs, isWithinLocalDay, localDateFromMs, roundTo, toMs } from './time';

interface SlotDefinition {
  key: InsightsFocusSlotKey;
  label: string;
  range: string;
  startMin: number;
  endMin: number;
}

const FOCUS_SLOTS: readonly SlotDefinition[] = [
  { key: 'dawn', label: '凌晨', range: '00:00–06:00', startMin: 0, endMin: 360 },
  { key: 'early_morning', label: '清晨', range: '06:00–09:00', startMin: 360, endMin: 540 },
  { key: 'morning', label: '上午', range: '09:00–12:00', startMin: 540, endMin: 720 },
  { key: 'midday', label: '午间', range: '12:00–14:00', startMin: 720, endMin: 840 },
  { key: 'afternoon', label: '下午', range: '14:00–18:00', startMin: 840, endMin: 1080 },
  { key: 'evening', label: '晚间', range: '18:00–22:00', startMin: 1080, endMin: 1320 },
  { key: 'late_night', label: '深夜', range: '22:00–24:00', startMin: 1320, endMin: 1440 },
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_RANGE_THRESHOLD_DAYS = 14;
const UNKNOWN_REASON = 'no_recorded_days' as const;

const METHODOLOGY_NOTES: string[] = [
  '同一任务的多段排期自动合并去重，列表中仅出现一次。',
  '有效专注已自动剔除暂停时长，仅统计个人主动专注（不含 AI 委派耗时）。',
  '跨午夜专注会话按东八区自然日 [00:00, 24:00) 比例拆分并取整分配。',
  '未开启专注计时的任务显示「未计时」，不计入节省时长，未知不记作 0。',
];

function computeRate(numerator: number, denominator: number, digits = 1): InsightsRate {
  if (!denominator) {
    return { numerator, denominator, value: null, unit: 'percent', null_reason: 'zero_denominator' };
  }
  return { numerator, denominator, value: roundTo((numerator / denominator) * 100, digits), unit: 'percent' };
}

function unknownRate(): InsightsRate {
  return {
    numerator: null,
    denominator: null,
    value: null,
    unit: 'percent',
    null_reason: UNKNOWN_REASON,
  };
}

interface WeightedItem<K extends string> {
  key: K;
  weight: number;
}

function allocateInteger<K extends string>(total: number, items: WeightedItem<K>[]): Map<K, number> {
  const result = new Map<K, number>();
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (total <= 0 || totalWeight <= 0) return result;
  const rows = items.map((item) => {
    const numerator = total * item.weight;
    return { key: item.key, floor: Math.floor(numerator / totalWeight), remainder: numerator % totalWeight };
  });
  let remaining = total - rows.reduce((sum, row) => sum + row.floor, 0);
  const order = [...rows].sort((a, b) => b.remainder - a.remainder || a.key.localeCompare(b.key));
  for (const row of order) {
    if (remaining <= 0) break;
    row.floor += 1;
    remaining -= 1;
  }
  for (const row of rows) {
    if (row.floor > 0) result.set(row.key, (result.get(row.key) ?? 0) + row.floor);
  }
  return result;
}

interface MinuteInterval {
  start: number;
  end: number;
}

function unionMinutes(intervals: MinuteInterval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let curStart = sorted[0]!.start;
  let curEnd = sorted[0]!.end;
  for (let i = 1; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (item.start <= curEnd) curEnd = Math.max(curEnd, item.end);
    else {
      total += curEnd - curStart;
      curStart = item.start;
      curEnd = item.end;
    }
  }
  total += curEnd - curStart;
  return total;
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

function parseSnapshotComparisons(
  raw: string | null,
  taskById: Map<string, TaskRow>,
): DailyReviewTask[] | null {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.task_comparisons)) return null;
  const rows: DailyReviewTask[] = [];
  for (const item of record.task_comparisons) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.task_id !== 'string') continue;
    const dbRow = taskById.get(obj.task_id);
    const title = typeof obj.title === 'string' ? obj.title : (dbRow?.title ?? obj.task_id);
    const planned = typeof obj.planned_minutes === 'number' && Number.isFinite(obj.planned_minutes) ? obj.planned_minutes : null;
    const actual = typeof obj.actual_minutes === 'number' && Number.isFinite(obj.actual_minutes) ? obj.actual_minutes : null;
    rows.push({
      task_id: obj.task_id,
      title,
      status: (obj.status === 'done' || obj.status === 'cancelled'
        ? obj.status
        : (dbRow?.status ?? (obj.completed === true ? 'done' : 'todo'))) as TaskStatus,
      completed: obj.completed === true,
      completed_at: typeof obj.completed_at === 'string' ? obj.completed_at : (dbRow?.completed_at ?? null),
      due_date: typeof obj.due_date === 'string' ? obj.due_date : (dbRow?.due_date ?? null),
      priority: (obj.priority === 'high' || obj.priority === 'low'
        ? obj.priority
        : (dbRow?.priority ?? 'medium')) as TaskPriority,
      planned_minutes: planned,
      actual_minutes: actual,
      planned_recorded: obj.planned_recorded === true || planned !== null,
      actual_recorded: obj.actual_recorded === true || actual !== null,
      is_ai_delegated: obj.is_ai_delegated === true,
    });
  }
  return rows;
}

function formatDateListBrief(dates: string[]): string {
  if (dates.length === 0) return '';
  if (dates.length <= 3) return dates.join('、');
  return `${dates[0]} ~ ${dates[dates.length - 1]}（共 ${dates.length} 天）`;
}

function summarizeComparisonDisabled(
  reasons: InsightsComparisonReason[],
  coverageStart: string | null,
): string | null {
  if (reasons.length === 0) return null;
  const parts: string[] = [];
  for (const reason of reasons) {
    switch (reason.code) {
      case 'empty_current_window':
        parts.push('当前区间为空，无有效统计日期');
        break;
      case 'current_no_recorded_days':
        parts.push('当前区间无任何已记录日期');
        break;
      case 'previous_no_recorded_days':
        parts.push(
          coverageStart
            ? `上期对照区间无历史记录（最早可统计日期 ${coverageStart}）`
            : '上期对照区间无历史记录',
        );
        break;
      case 'current_before_coverage':
        parts.push(`当前区间包含早于覆盖起点的日期（${formatDateListBrief(reason.dates)}）`);
        break;
      case 'current_unrecorded':
        parts.push(`当前区间存在未记录日（${formatDateListBrief(reason.dates)}）`);
        break;
      case 'previous_before_coverage':
        parts.push(
          coverageStart
            ? `上期存在早于覆盖起点 ${coverageStart} 的日期（${formatDateListBrief(reason.dates)}）`
            : `上期存在无覆盖日期（${formatDateListBrief(reason.dates)}）`,
        );
        break;
      case 'previous_unrecorded':
        parts.push(`上期存在未记录日（${formatDateListBrief(reason.dates)}）`);
        break;
      case 'previous_future':
        parts.push(`上期包含未来日期（${formatDateListBrief(reason.dates)}）`);
        break;
    }
  }
  return `已禁用环比趋势：${parts.join('；')}。`;
}

interface AnalyzedFocusSession {
  row: FocusSessionRow;
  totalMinutes: number;
  pauseMinutes: number;
  dayAllocations: Map<string, number>;
  dayPauseAllocations: Map<string, number>;
  daySlotAllocations: Map<string, Map<InsightsFocusSlotKey, number>>;
  isCrossMidnight: boolean;
}

function analyzeCompletedFocusSessions(
  rows: FocusSessionRow[],
  offsetMinutes: number,
): AnalyzedFocusSession[] {
  const completed = rows
    .filter((row) => row.status === 'completed' && row.mode === 'focus')
    .sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? '') || a.id.localeCompare(b.id));

  const analyzed: AnalyzedFocusSession[] = [];

  for (const row of completed) {
    const intervals = resolveSessionIntervals(row);
    if (intervals.length === 0) continue;

    // 1. 按东八区自然日切分各有效区间并计算每日重叠毫秒与各时段重叠毫秒
    const dayOverlapMs = new Map<string, number>();
    const daySlotMs = new Map<string, Map<InsightsFocusSlotKey, number>>();

    for (const interval of intervals) {
      let cursor = interval.start;
      while (cursor < interval.end) {
        const dateKey = localDateFromMs(cursor, offsetMinutes);
        const boundsStart = dayStartMs(dateKey, offsetMinutes);
        const boundsEnd = boundsStart + DAY_MS;
        const segStart = Math.max(cursor, boundsStart);
        const segEnd = Math.min(interval.end, boundsEnd);
        const overlapMs = segEnd - segStart;
        if (overlapMs > 0) {
          dayOverlapMs.set(dateKey, (dayOverlapMs.get(dateKey) ?? 0) + overlapMs);
          let slotMap = daySlotMs.get(dateKey);
          if (!slotMap) {
            slotMap = new Map<InsightsFocusSlotKey, number>();
            daySlotMs.set(dateKey, slotMap);
          }
          for (const slot of FOCUS_SLOTS) {
            const slotStart = boundsStart + slot.startMin * 60_000;
            const slotEnd = boundsStart + slot.endMin * 60_000;
            const sOverlap = Math.min(segEnd, slotEnd) - Math.max(segStart, slotStart);
            if (sOverlap > 0) {
              slotMap.set(slot.key, (slotMap.get(slot.key) ?? 0) + sOverlap);
            }
          }
        }
        if (segEnd <= cursor) break;
        cursor = segEnd;
      }
    }

    const dayEntries: WeightedItem<string>[] = [...dayOverlapMs.entries()].map(([key, weight]) => ({
      key,
      weight,
    }));
    const totalEffectiveMs = dayEntries.reduce((sum, item) => sum + item.weight, 0);
    if (totalEffectiveMs <= 0) continue;

    const totalMinutes = row.actual_minutes ?? Math.round(totalEffectiveMs / 60_000);
    if (totalMinutes <= 0) continue;

    // 2. 暂停剔除时长：墙钟跨度 - 有效专注时长（至少为 0）
    const startedMs = toMs(row.started_at);
    const endedMs = toMs(row.ended_at);
    const firstStart = intervals[0]!.start;
    const lastEnd = intervals[intervals.length - 1]!.end;
    const spanStart = startedMs !== null ? Math.min(startedMs, firstStart) : firstStart;
    const spanEnd = endedMs !== null ? Math.max(endedMs, lastEnd) : lastEnd;
    const spanMinutes = Math.round(Math.max(totalEffectiveMs, spanEnd - spanStart) / 60_000);
    const pauseMinutes = Math.max(0, spanMinutes - totalMinutes);

    // 3. 跨日最大余数法整数分配（与 compute.ts 完全一致）
    const dayAllocations = allocateInteger(totalMinutes, dayEntries);
    const dayPauseAllocations = allocateInteger(pauseMinutes, dayEntries);
    const daySlotAllocations = new Map<string, Map<InsightsFocusSlotKey, number>>();

    for (const [dateKey, dayMin] of dayAllocations) {
      const slotMap = daySlotMs.get(dateKey);
      if (!slotMap || dayMin <= 0) continue;
      const slotItems: WeightedItem<InsightsFocusSlotKey>[] = [...slotMap.entries()].map(
        ([key, weight]) => ({ key, weight }),
      );
      daySlotAllocations.set(dateKey, allocateInteger(dayMin, slotItems));
    }

    analyzed.push({
      row,
      totalMinutes,
      pauseMinutes,
      dayAllocations,
      dayPauseAllocations,
      daySlotAllocations,
      isCrossMidnight: dayEntries.length > 1,
    });
  }

  return analyzed;
}

interface TaskAccumulator {
  task_id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  completed_at: string | null;
  completed_in_window: boolean;
  is_ai_delegated: boolean;
  exists_in_db: boolean;
  seen_live_day: boolean;
  seen_snapshot_day: boolean;
  planned_minutes: number | null;
  planned_segments: InsightsTaskPlannedSegment[];
  focus_minutes: number | null;
  focus_session_ids: Set<string>;
  pause_minutes: number;
  cross_midnight_split: boolean;
  cross_midnight_allocations: InsightsTaskFocusSplit[];
  deferred_dates: Set<string>;
  deferred_count: number;
  dates: Set<string>;
}

function buildBacklogSummary(
  source: InsightsSource,
  today: string,
  windowStart: string,
  windowEnd: string,
  deferredTaskDays: number | null,
  cancelledTaskDays: number | null,
): {
  summary: {
    deferred_task_days: number | null;
    cancelled_task_days: number | null;
    overdue_count: number;
    deferred_uncompleted_count: number;
    backlog_count: number;
    items: InsightsBacklogItem[];
  };
  backlogTaskIds: Set<string>;
  overdueDaysByTask: Map<string, number>;
} {
  const allDeferredByTask = new Map<string, { total: number; inWindow: number; lastDate: string | null }>();
  for (const c of source.carryovers) {
    if (c.action !== 'move' && c.action !== 'keep') continue;
    const rec = allDeferredByTask.get(c.task_id) ?? { total: 0, inWindow: 0, lastDate: null };
    rec.total += 1;
    if (c.date >= windowStart && c.date <= windowEnd) rec.inWindow += 1;
    if (!rec.lastDate || c.date > rec.lastDate) rec.lastDate = c.date;
    allDeferredByTask.set(c.task_id, rec);
  }

  const items: InsightsBacklogItem[] = [];
  const backlogTaskIds = new Set<string>();
  const overdueDaysByTask = new Map<string, number>();
  let overdueCount = 0;
  let deferredUncompletedCount = 0;

  for (const row of source.tasks) {
    if (row.status !== 'todo' || row.cancelled_at) continue;
    const isOverdue = Boolean(row.due_date && row.due_date < today);
    const overdueDays = isOverdue && row.due_date ? daysBetween(row.due_date, today) : null;
    const def = allDeferredByTask.get(row.id);
    const hasDeferred = Boolean(def && def.total > 0);
    if (!isOverdue && !hasDeferred) continue;

    if (isOverdue && overdueDays !== null) {
      overdueCount += 1;
      overdueDaysByTask.set(row.id, overdueDays);
    }
    if (hasDeferred) deferredUncompletedCount += 1;
    backlogTaskIds.add(row.id);

    const reason: InsightsBacklogReason =
      isOverdue && hasDeferred ? 'overdue_and_deferred' : isOverdue ? 'overdue' : 'deferred';

    items.push({
      task_id: row.id,
      title: row.title,
      priority: row.priority,
      due_date: row.due_date,
      overdue_days: overdueDays,
      deferred_count_in_window: def?.inWindow ?? 0,
      deferred_count_total: def?.total ?? 0,
      last_deferred_date: def?.lastDate ?? null,
      reason,
    });
  }

  items.sort((a, b) => {
    const oa = a.overdue_days ?? -1;
    const ob = b.overdue_days ?? -1;
    if (ob !== oa) return ob - oa;
    if (b.deferred_count_total !== a.deferred_count_total) {
      return b.deferred_count_total - a.deferred_count_total;
    }
    const da = a.due_date ?? '9999-12-31';
    const dbDate = b.due_date ?? '9999-12-31';
    if (da !== dbDate) return da.localeCompare(dbDate);
    return a.task_id.localeCompare(b.task_id);
  });

  return {
    summary: {
      deferred_task_days: deferredTaskDays,
      cancelled_task_days: cancelledTaskDays,
      overdue_count: overdueCount,
      deferred_uncompleted_count: deferredUncompletedCount,
      backlog_count: items.length,
      items,
    },
    backlogTaskIds,
    overdueDaysByTask,
  };
}

export function buildInsightsTimeExecutionFromSource(
  source: InsightsSource,
  query: InsightsPeriodQuery,
  options: InsightsEngineOptions = {},
): InsightsTimeExecutionResponse {
  const engine = new InsightsEngine(source, options);
  const period = engine.buildPeriodForQuery(query);
  const recordedSet = new Set(period.coverage.recorded_days);
  const isUnknownWindow = period.facts.unknown_reason === UNKNOWN_REASON;

  // 索引表
  const taskById = new Map<string, TaskRow>(source.tasks.map((row) => [row.id, row]));
  const planByDate = new Map(source.dailyPlans.map((row) => [row.date, row]));
  const reviewByDate = new Map(source.dailyReviews.map((row) => [row.date, row]));

  const eventsByDate = new Map<string, EventRow[]>();
  for (const ev of source.events) {
    const list = eventsByDate.get(ev.date) ?? [];
    list.push(ev);
    eventsByDate.set(ev.date, list);
  }
  for (const list of eventsByDate.values()) {
    list.sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.id.localeCompare(b.id));
  }

  const carryoversByDate = new Map<string, CarryoverRow[]>();
  for (const c of source.carryovers) {
    const list = carryoversByDate.get(c.date) ?? [];
    list.push(c);
    carryoversByDate.set(c.date, list);
  }

  const snapshotsByDate = new Map<string, Map<string, Task>>();
  for (const row of source.taskSnapshots) {
    const parsed = parseTaskSnapshot(row.snapshot_json);
    if (!parsed) continue;
    let map = snapshotsByDate.get(row.date);
    if (!map) {
      map = new Map<string, Task>();
      snapshotsByDate.set(row.date, map);
    }
    map.set(row.task_id, parsed);
  }

  const dueTasksByDate = new Map<string, TaskRow[]>();
  const doneTasksByLocalDate = new Map<string, TaskRow[]>();
  for (const row of source.tasks) {
    if (row.due_date && !row.cancelled_at) {
      const list = dueTasksByDate.get(row.due_date) ?? [];
      list.push(row);
      dueTasksByDate.set(row.due_date, list);
    }
    if (row.status === 'done' && !row.cancelled_at && row.completed_at) {
      const completedMs = toMs(row.completed_at);
      if (completedMs !== null) {
        const localDay = localDateFromMs(completedMs, engine.offsetMinutes);
        const list = doneTasksByLocalDate.get(localDay) ?? [];
        list.push(row);
        doneTasksByLocalDate.set(localDay, list);
      }
    }
  }

  const legacyFocusIds = source.tasks
    .filter((row) => row.status === 'todo' && !row.cancelled_at && row.is_today_focus === 1)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id))
    .map((row) => row.id);

  // 仅基于已前置过滤的可访问 AI 委派判定标记，防止不可访问记录泄露
  const accessibleDelegatedTaskIds = new Set(
    source.aiDelegations
      .filter((row) => row.source_task_id !== null && row.source_task_id !== undefined)
      .map((row) => row.source_task_id as string),
  );

  // 分析全部已完成个人专注会话
  const analyzedSessions = analyzeCompletedFocusSessions(source.focusSessions, engine.offsetMinutes);

  // 按日/任务/时段汇总
  const dayFocusByTask = new Map<string, Map<string, number>>();
  for (const row of source.focusSessions) {
    if (row.mode !== 'focus' || row.status !== 'completed' || row.actual_minutes !== 0 || !row.task_id) continue;
    const start = toMs(row.started_at);
    if (start === null) continue;
    const date = localDateFromMs(start, engine.offsetMinutes);
    const tasks = dayFocusByTask.get(date) ?? new Map<string, number>();
    tasks.set(row.task_id, 0);
    dayFocusByTask.set(date, tasks);
  }
  const dayCrossMidnightMinutes = new Map<string, number>();
  const slotMinutes = new Map<InsightsFocusSlotKey, number>();
  const slotSessions = new Map<InsightsFocusSlotKey, Set<string>>();
  for (const slot of FOCUS_SLOTS) {
    slotMinutes.set(slot.key, 0);
    slotSessions.set(slot.key, new Set<string>());
  }

  const taskSessionsInWindow = new Map<
    string,
    {
      sessionIds: Set<string>;
      pauseMinutes: number;
      crossMidnight: boolean;
      crossMidnightSplits: InsightsTaskFocusSplit[];
    }
  >();

  let totalPauseExcludedInWindow = 0;

  for (const session of analyzedSessions) {
    for (const [dateKey, mins] of session.dayAllocations) {
      if (mins <= 0) continue;

      if (session.row.task_id) {
        let taskMap = dayFocusByTask.get(dateKey);
        if (!taskMap) {
          taskMap = new Map<string, number>();
          dayFocusByTask.set(dateKey, taskMap);
        }
        taskMap.set(session.row.task_id, (taskMap.get(session.row.task_id) ?? 0) + mins);
      }

      if (!recordedSet.has(dateKey)) continue;

      if (session.isCrossMidnight) {
        dayCrossMidnightMinutes.set(dateKey, (dayCrossMidnightMinutes.get(dateKey) ?? 0) + mins);
      }

      const dayPause = session.dayPauseAllocations.get(dateKey) ?? 0;
      totalPauseExcludedInWindow += dayPause;

      const daySlots = session.daySlotAllocations.get(dateKey);
      if (daySlots) {
        for (const [slotKey, slotMin] of daySlots) {
          if (slotMin <= 0) continue;
          slotMinutes.set(slotKey, (slotMinutes.get(slotKey) ?? 0) + slotMin);
          slotSessions.get(slotKey)!.add(session.row.id);
        }
      }

      if (session.row.task_id) {
        const rec = taskSessionsInWindow.get(session.row.task_id) ?? {
          sessionIds: new Set<string>(),
          pauseMinutes: 0,
          crossMidnight: false,
          crossMidnightSplits: [],
        };
        const isNewSessionForTask = !rec.sessionIds.has(session.row.id);
        rec.sessionIds.add(session.row.id);
        rec.pauseMinutes += dayPause;
        if (session.isCrossMidnight && isNewSessionForTask) {
          rec.crossMidnight = true;
          for (const [splitDate, splitMin] of session.dayAllocations) {
            if (splitMin <= 0) continue;
            rec.crossMidnightSplits.push({
              session_id: session.row.id,
              date: splitDate,
              minutes: splitMin,
              in_window: recordedSet.has(splitDate),
            });
          }
        }
        taskSessionsInWindow.set(session.row.task_id, rec);
      }
    }
  }

  // 当前积压快照 + 窗口延期统计
  const backlogResult = buildBacklogSummary(
    source,
    engine.today,
    period.start,
    period.effective_end,
    period.facts.deferred_task_days,
    period.facts.cancelled_task_days,
  );

  // 逐日趋势序列
  const deferredCountByDate = new Map<string, number>();
  for (const date of period.coverage.recorded_days) {
    const count = (carryoversByDate.get(date) ?? []).filter(
      (c) => c.action === 'move' || c.action === 'keep',
    ).length;
    deferredCountByDate.set(date, count);
  }

  const dailySeries: InsightsTimeExecutionDay[] = period.days.map((day) => {
    if (day.state !== 'recorded') {
      return {
        date: day.date,
        state: day.state,
        review_status: null,
        planned_minutes_total: null,
        task_focus_minutes: null,
        standalone_focus_minutes: null,
        focus_minutes_total: null,
        tasks_planned: null,
        tasks_completed: null,
        tasks_without_time: null,
        deferred_count: null,
        cross_midnight_focus_minutes: null,
      };
    }
    return {
      date: day.date,
      state: 'recorded',
      review_status: day.review_status,
      planned_minutes_total: day.planned_minutes_total,
      task_focus_minutes: day.task_focus_minutes,
      standalone_focus_minutes: day.standalone_focus_minutes,
      focus_minutes_total: day.focus_minutes_total,
      tasks_planned: day.tasks_planned,
      tasks_completed: day.tasks_completed,
      tasks_without_time: day.tasks_without_time,
      deferred_count: deferredCountByDate.get(day.date) ?? 0,
      cross_midnight_focus_minutes: dayCrossMidnightMinutes.get(day.date) ?? 0,
    };
  });

  // 汇总关联任务明细（按 task_id 去重，同一任务多段排期只列一次）
  const taskAccMap = new Map<string, TaskAccumulator>();

  const getOrCreateAcc = (base: {
    task_id: string;
    title: string;
    status: TaskStatus;
    priority: TaskPriority;
    due_date: string | null;
    completed_at: string | null;
  }): TaskAccumulator => {
    const existing = taskAccMap.get(base.task_id);
    if (existing) {
      // 以当前 DB 实时元数据为准，快照兜底
      const dbRow = taskById.get(base.task_id);
      if (dbRow) {
        existing.title = dbRow.title;
        existing.status = dbRow.status;
        existing.priority = dbRow.priority;
        existing.due_date = dbRow.due_date;
        existing.completed_at = dbRow.completed_at;
        existing.exists_in_db = true;
      }
      return existing;
    }
    const dbRow = taskById.get(base.task_id);
    const acc: TaskAccumulator = {
      task_id: base.task_id,
      title: dbRow?.title ?? base.title,
      status: dbRow?.status ?? base.status,
      priority: dbRow?.priority ?? base.priority,
      due_date: dbRow ? dbRow.due_date : base.due_date,
      completed_at: dbRow ? dbRow.completed_at : base.completed_at,
      completed_in_window: false,
      is_ai_delegated: accessibleDelegatedTaskIds.has(base.task_id),
      exists_in_db: Boolean(dbRow),
      seen_live_day: false,
      seen_snapshot_day: false,
      planned_minutes: null,
      planned_segments: [],
      focus_minutes: null,
      focus_session_ids: new Set<string>(),
      pause_minutes: 0,
      cross_midnight_split: false,
      cross_midnight_allocations: [],
      deferred_dates: new Set<string>(),
      deferred_count: 0,
      dates: new Set<string>(),
    };
    taskAccMap.set(base.task_id, acc);
    return acc;
  };

  for (const date of period.coverage.recorded_days) {
    const dayEvents = eventsByDate.get(date) ?? [];
    const daySegmentsByTask = new Map<string, InsightsTaskPlannedSegment[]>();
    const dayIntervalsByTask = new Map<string, MinuteInterval[]>();

    for (const ev of dayEvents) {
      if (!ev.task_id || ev.all_day === 1 || !ev.start_time || !ev.end_time) continue;
      const start = timeToMinutes(ev.start_time);
      const end = timeToMinutes(ev.end_time);
      if (end <= start) continue;
      const segs = daySegmentsByTask.get(ev.task_id) ?? [];
      segs.push({
        event_id: ev.id,
        date,
        start_time: ev.start_time,
        end_time: ev.end_time,
        minutes: end - start,
      });
      daySegmentsByTask.set(ev.task_id, segs);
      const ivs = dayIntervalsByTask.get(ev.task_id) ?? [];
      ivs.push({ start, end });
      dayIntervalsByTask.set(ev.task_id, ivs);
    }

    const dayCarryovers = carryoversByDate.get(date) ?? [];
    const deferredInDay = new Map<string, number>();
    for (const c of dayCarryovers) {
      if (c.action === 'move' || c.action === 'keep') {
        deferredInDay.set(c.task_id, (deferredInDay.get(c.task_id) ?? 0) + 1);
      }
    }

    const reviewRow = reviewByDate.get(date);
    const snapshotComparisons = reviewRow
      ? parseSnapshotComparisons(reviewRow.snapshot_json, taskById)
      : null;

    if (snapshotComparisons) {
      for (const comp of snapshotComparisons) {
        const acc = getOrCreateAcc({
          task_id: comp.task_id,
          title: comp.title,
          status: comp.status,
          priority: comp.priority,
          due_date: comp.due_date,
          completed_at: comp.completed_at,
        });
        acc.seen_snapshot_day = true;
        acc.dates.add(date);
        if (comp.completed) acc.completed_in_window = true;
        if (comp.planned_minutes !== null && comp.planned_minutes > 0) {
          acc.planned_minutes = (acc.planned_minutes ?? 0) + comp.planned_minutes;
        }
        if (comp.actual_minutes !== null && comp.actual_minutes >= 0) {
          acc.focus_minutes = (acc.focus_minutes ?? 0) + comp.actual_minutes;
        }
        const segs = daySegmentsByTask.get(comp.task_id);
        if (segs) acc.planned_segments.push(...segs);
        const defCount = deferredInDay.get(comp.task_id) ?? 0;
        if (defCount > 0) {
          acc.deferred_count += defCount;
          acc.deferred_dates.add(date);
        }
      }
      continue;
    }

    // 实时重算日（与 computeLiveDay 同源）
    const planRow = planByDate.get(date);
    const focusIds =
      planRow && planRow.focus_task_ids !== null && planRow.focus_task_ids !== undefined
        ? parseFocusIds(planRow.focus_task_ids)
        : legacyFocusIds;

    const snapshotMap = new Map<string, Task>(snapshotsByDate.get(date) ?? []);
    for (const c of dayCarryovers) {
      const snap = parseTaskSnapshot(c.task_snapshot);
      if (snap && !snapshotMap.has(c.task_id)) snapshotMap.set(c.task_id, snap);
    }

    const dayFocusMap = dayFocusByTask.get(date) ?? new Map<string, number>();
    const dueRows = dueTasksByDate.get(date) ?? [];
    const completedInDay = doneTasksByLocalDate.get(date) ?? [];

    const taskIds = new Set<string>();
    for (const id of focusIds) taskIds.add(id);
    for (const ev of dayEvents) if (ev.task_id) taskIds.add(ev.task_id);
    for (const id of dayFocusMap.keys()) taskIds.add(id);
    for (const row of dueRows) taskIds.add(row.id);
    for (const row of completedInDay) taskIds.add(row.id);
    for (const c of dayCarryovers) taskIds.add(c.task_id);
    for (const id of snapshotMap.keys()) taskIds.add(id);

    const movedTaskIds = new Set(dayCarryovers.filter((c) => c.action === 'move' && c.target_date !== date).map((c) => c.task_id));

    for (const id of taskIds) {
      const dbRow = taskById.get(id);
      const dbTask = dbRow ? mapTask(dbRow) : undefined;
      const movedLater = (dbTask?.due_date ?? '') > date && snapshotMap.has(id);
      const task = movedTaskIds.has(id) || movedLater
        ? (snapshotMap.get(id) ?? dbTask)
        : (dbTask ?? snapshotMap.get(id));
      if (!task || task.status === 'cancelled') continue;

      const acc = getOrCreateAcc({
        task_id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        due_date: task.due_date,
        completed_at: task.completed_at,
      });
      acc.seen_live_day = true;
      acc.dates.add(date);

      if (task.status === 'done' && isWithinLocalDay(task.completed_at, date, engine.offsetMinutes)) {
        acc.completed_in_window = true;
      }

      const ivs = dayIntervalsByTask.get(id);
      const plannedUnion = ivs ? unionMinutes(ivs) : 0;
      if (plannedUnion > 0) {
        acc.planned_minutes = (acc.planned_minutes ?? 0) + plannedUnion;
      }
      const segs = daySegmentsByTask.get(id);
      if (segs) acc.planned_segments.push(...segs);

      const actual = dayFocusMap.get(id) ?? null;
      if (actual !== null && actual >= 0) {
        acc.focus_minutes = (acc.focus_minutes ?? 0) + actual;
      }

      const defCount = deferredInDay.get(id) ?? 0;
      if (defCount > 0) {
        acc.deferred_count += defCount;
        acc.deferred_dates.add(date);
      }
    }
  }

  // 合并任务级专注会话元信息（暂停剔除、跨午夜拆分）
  for (const [taskId, meta] of taskSessionsInWindow) {
    const acc = taskAccMap.get(taskId);
    if (!acc) continue;
    acc.focus_session_ids = meta.sessionIds;
    acc.pause_minutes = meta.pauseMinutes;
    acc.cross_midnight_split = meta.crossMidnight;
    acc.cross_midnight_allocations = [...meta.crossMidnightSplits].sort(
      (a, b) => a.date.localeCompare(b.date) || a.session_id.localeCompare(b.session_id),
    );
  }

  const tasks: InsightsTaskExecutionRow[] = [];
  let untimedTasks = 0;
  let untimedPlannedTasks = 0;
  let timedTasksCount = 0;

  for (const acc of taskAccMap.values()) {
    const plannedMinutes = acc.planned_minutes;
    const focusMinutes = acc.focus_minutes;
    const untimed = focusMinutes === null;
    if (untimed) {
      untimedTasks += 1;
    } else {
      timedTasksCount += 1;
    }
    if (untimed && ((plannedMinutes !== null && plannedMinutes > 0) || acc.completed_in_window)) {
      untimedPlannedTasks += 1;
    }

    // 关键口径：未计时不算节省（仅当计划时长 > 0 且有效专注 > 0 时才计算偏差/节省）
    const hasComparableTimes =
      plannedMinutes !== null && plannedMinutes > 0 && focusMinutes !== null && focusMinutes > 0;
    const varianceMinutes = hasComparableTimes ? focusMinutes - plannedMinutes : null;
    const savedMinutes =
      varianceMinutes === null ? null : varianceMinutes < 0 ? Math.abs(varianceMinutes) : 0;

    const isBacklog = backlogResult.backlogTaskIds.has(acc.task_id);
    const overdueDays = backlogResult.overdueDaysByTask.get(acc.task_id) ?? null;

    const notes: string[] = [];
    if (acc.planned_segments.length >= 2) {
      notes.push(`${acc.planned_segments.length} 段排期已合并去重（仅列 1 次）`);
    }
    if (acc.pause_minutes > 0) {
      notes.push(`暂停 ${acc.pause_minutes}m 已剔除`);
    }
    if (acc.cross_midnight_split) {
      notes.push('跨午夜专注已按东八区自然日拆分');
    }
    if (untimed) {
      notes.push(
        plannedMinutes !== null && plannedMinutes > 0
          ? '未计时，不计入节省时长'
          : '无计划且未计时',
      );
    }
    if (acc.deferred_count > 0) {
      notes.push(`周期内延期 ${acc.deferred_count} 次`);
    }
    if (isBacklog) {
      notes.push(overdueDays !== null ? `当前积压（已逾期 ${overdueDays} 天）` : '当前积压未完成');
    }
    if (!acc.exists_in_db) {
      notes.push('原任务已删除，当前展示历史复盘快照');
    }

    const sortedDates = [...acc.dates].sort();
    const sortedDeferredDates = [...acc.deferred_dates].sort();
    const sortedSegments = [...acc.planned_segments].sort(
      (a, b) => a.date.localeCompare(b.date) || a.start_time.localeCompare(b.start_time),
    );

    tasks.push({
      task_id: acc.task_id,
      title: acc.title,
      status: acc.status,
      priority: acc.priority,
      due_date: acc.due_date,
      completed_at: acc.completed_at,
      completed_in_window: acc.completed_in_window,
      is_ai_delegated: acc.is_ai_delegated,
      exists_in_db: acc.exists_in_db,
      source_snapshot_only: acc.seen_snapshot_day && !acc.seen_live_day,
      planned_minutes: plannedMinutes,
      planned_segments_count: sortedSegments.length,
      planned_segments: sortedSegments,
      focus_minutes: focusMinutes,
      focus_sessions_count: acc.focus_session_ids.size,
      pause_minutes: acc.pause_minutes,
      cross_midnight_split: acc.cross_midnight_split,
      cross_midnight_allocations: acc.cross_midnight_allocations,
      untimed,
      variance_minutes: varianceMinutes,
      saved_minutes: savedMinutes,
      deferred_count: acc.deferred_count,
      deferred_dates: sortedDeferredDates,
      is_backlog: isBacklog,
      overdue_days: overdueDays,
      dates: sortedDates,
      notes,
    });
  }

  tasks.sort((a, b) => {
    const scoreA = Math.max(a.planned_minutes ?? 0, a.focus_minutes ?? 0);
    const scoreB = Math.max(b.planned_minutes ?? 0, b.focus_minutes ?? 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    if (b.deferred_count !== a.deferred_count) return b.deferred_count - a.deferred_count;
    const latestA = a.dates[a.dates.length - 1] ?? '';
    const latestB = b.dates[b.dates.length - 1] ?? '';
    if (latestB !== latestA) return latestB.localeCompare(latestA);
    return a.task_id.localeCompare(b.task_id);
  });

  // 专注时段分布
  const slotAllocatedTotal = [...slotMinutes.values()].reduce((sum, v) => sum + v, 0);
  const canonicalFocusTotal = period.facts.focus_minutes_total;
  const focusSlots: InsightsFocusSlot[] = FOCUS_SLOTS.map((slot) => {
    if (isUnknownWindow) {
      return {
        key: slot.key,
        label: slot.label,
        range: slot.range,
        minutes: null,
        session_count: null,
        share_percent: null,
      };
    }
    const mins = slotMinutes.get(slot.key) ?? 0;
    const count = slotSessions.get(slot.key)?.size ?? 0;
    return {
      key: slot.key,
      label: slot.label,
      range: slot.range,
      minutes: mins,
      session_count: count,
      share_percent: slotAllocatedTotal > 0 ? roundTo((mins / slotAllocatedTotal) * 100, 1) : null,
    };
  });

  // 趋势可用性与禁用原因（历史不足时禁用对应趋势并说明原因）
  const recordedDaysCount = period.coverage.recorded_days.length;
  const dailyTrendEnabled = recordedDaysCount >= 2;
  const dailyTrendDisabledReason = dailyTrendEnabled
    ? null
    : recordedDaysCount === 0
      ? engine.coverageStart
        ? `所选区间无已记录数据（历史记录始于 ${engine.coverageStart}），已禁用每日趋势。`
        : '暂无历史记录，已禁用每日趋势。'
      : `当前区间仅有 ${recordedDaysCount} 个已记录日，不足 2 天，暂不绘制每日趋势。`;

  const longRangeRequired =
    period.key === 'last_30d' || period.coverage.total_days >= LONG_RANGE_THRESHOLD_DAYS;
  const longRangeEnabled = recordedDaysCount >= LONG_RANGE_THRESHOLD_DAYS;
  const longRangeDisabledReason =
    longRangeRequired && !longRangeEnabled
      ? `长周期趋势至少需要 ${LONG_RANGE_THRESHOLD_DAYS} 个已记录日（当前仅 ${recordedDaysCount} 天${
          engine.coverageStart ? `，历史始于 ${engine.coverageStart}` : ''
        }），已禁用长周期趋势结论。`
      : null;

  const comparisonDeltas = period.comparison.deltas
    ? {
        planned_task_minutes: period.comparison.deltas.planned_task_minutes,
        focus_minutes_total: period.comparison.deltas.focus_minutes_total,
        focus_ratio: period.comparison.deltas.focus_ratio,
        task_completion_rate: period.comparison.deltas.task_completion_rate,
        unique_task_completion_rate: period.comparison.deltas.unique_task_completion_rate,
        deferred_task_days: period.comparison.deltas.deferred_task_days,
        time_recorded_rate: period.comparison.deltas.time_recorded_rate,
      }
    : null;

  const focusTimingCoverageRate: InsightsRate = isUnknownWindow
    ? unknownRate()
    : computeRate(timedTasksCount, tasks.length);

  const dateCoverageRate: InsightsRate =
    period.coverage.total_days === 0
      ? computeRate(0, 0)
      : computeRate(recordedDaysCount, period.coverage.total_days);

  return {
    meta: {
      today: engine.today,
      timezone: INSIGHTS_TIMEZONE,
      offset_minutes: engine.offsetMinutes,
    },
    coverage_start: engine.coverageStart,
    coverage_end: engine.coverageEnd,
    period: {
      key: period.key,
      label: period.label,
      start: period.start,
      effective_end: period.effective_end,
      calendar_end: period.calendar_end,
      status: period.status,
      coverage: period.coverage,
    },
    summary: {
      recorded_days: period.facts.recorded_days,
      unknown_reason: period.facts.unknown_reason,
      planned_task_minutes: period.facts.planned_task_minutes,
      task_focus_minutes: period.facts.task_focus_minutes,
      standalone_focus_minutes: period.facts.standalone_focus_minutes,
      focus_minutes_total: period.facts.focus_minutes_total,
      focus_ratio: period.facts.focus_ratio,
      pause_excluded_minutes: isUnknownWindow ? null : totalPauseExcludedInWindow,
      tasks_planned_days: period.facts.tasks_planned_days,
      tasks_completed_days: period.facts.tasks_completed_days,
      task_completion_rate: period.facts.task_completion_rate,
      unique_tasks_planned: period.facts.unique_tasks_planned,
      unique_tasks_completed: period.facts.unique_tasks_completed,
      unique_task_completion_rate: period.facts.unique_task_completion_rate,
      tasks_without_time: period.facts.tasks_without_time,
      untimed_tasks: isUnknownWindow ? null : untimedTasks,
      untimed_planned_tasks: isUnknownWindow ? null : untimedPlannedTasks,
      time_recorded_rate: period.facts.time_recorded_rate,
      focus_timing_coverage_rate: focusTimingCoverageRate,
      deferred_task_days: period.facts.deferred_task_days,
      cancelled_task_days: period.facts.cancelled_task_days,
      backlog_count: backlogResult.summary.backlog_count,
      overdue_count: backlogResult.summary.overdue_count,
    },
    trend: {
      daily_trend_enabled: dailyTrendEnabled,
      daily_trend_disabled_reason: dailyTrendDisabledReason,
      comparison_enabled: period.comparison.eligible,
      comparison_rule: period.comparison.rule,
      comparison_disabled_reasons: period.comparison.reasons,
      comparison_disabled_summary: summarizeComparisonDisabled(
        period.comparison.reasons,
        engine.coverageStart,
      ),
      deltas: comparisonDeltas,
      long_range_trend_required: longRangeRequired,
      long_range_trend_enabled: longRangeEnabled,
      long_range_trend_disabled_reason: longRangeDisabledReason,
    },
    daily_series: dailySeries,
    focus_slots: {
      unknown_reason: isUnknownWindow ? UNKNOWN_REASON : null,
      total_minutes: canonicalFocusTotal,
      slot_allocated_minutes: isUnknownWindow ? null : slotAllocatedTotal,
      snapshot_drift_minutes:
        isUnknownWindow || canonicalFocusTotal === null
          ? 0
          : canonicalFocusTotal - slotAllocatedTotal,
      slots: focusSlots,
    },
    tasks: isUnknownWindow ? [] : tasks,
    backlog: backlogResult.summary,
    coverage_explanation: {
      recorded_days: recordedDaysCount,
      total_days: period.coverage.total_days,
      date_coverage_rate: dateCoverageRate,
      unrecorded_days: period.coverage.unrecorded_days,
      before_coverage_days: period.coverage.before_coverage_days,
      future_days: period.coverage.future_days,
      coverage_start: engine.coverageStart,
      time_recorded_rate: period.facts.time_recorded_rate,
      focus_timing_coverage_rate: focusTimingCoverageRate,
      tasks_without_time: period.facts.tasks_without_time,
      untimed_tasks: isUnknownWindow ? null : untimedTasks,
      untimed_planned_tasks: isUnknownWindow ? null : untimedPlannedTasks,
      rules_notes: METHODOLOGY_NOTES,
    },
  };
}

export async function getInsightsTimeExecution(
  db: Db,
  query: InsightsPeriodQuery,
  options: InsightsEngineOptions = {},
): Promise<InsightsTimeExecutionResponse> {
  const source = await loadInsightsSource(db);
  return buildInsightsTimeExecutionFromSource(source, query, options);
}
