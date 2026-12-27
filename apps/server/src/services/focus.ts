import type { FocusInterval } from '@dashboard/shared';
import type { Db } from '../db';
import { parseJsonColumn, type FocusSessionRow } from '../db/mappers';
import { dayBoundsMs, formatLocalDate } from '../dates';

interface ResolvedInterval {
  start: number;
  end: number;
}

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
    if (last && item.start <= last.end) {
      last.end = Math.max(last.end, item.end);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

/** 解析一次专注会话的有效区间；缺省时回退到 started_at/ended_at（或计划时长） */
export function resolveSessionIntervals(row: FocusSessionRow): ResolvedInterval[] {
  const parsed = parseIntervals(row.intervals);
  const raw: ResolvedInterval[] = [];
  if (parsed.length > 0) {
    for (const interval of parsed) {
      const start = Date.parse(interval.start_at);
      const end = Date.parse(interval.end_at);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) raw.push({ start, end });
    }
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

interface DayOverlap {
  date: string;
  ms: number;
}

/** 把一次会话的实际分钟数按各自然日的时间占比分配，余数按最大余数法补齐 */
export function allocateMinutesByDay(totalMinutes: number, overlaps: DayOverlap[]): Map<string, number> {
  const result = new Map<string, number>();
  const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
  if (totalMinutes <= 0 || totalMs <= 0) return result;

  const rows = overlaps.map((item) => {
    const numerator = totalMinutes * item.ms;
    const floor = Math.floor(numerator / totalMs);
    return { date: item.date, floor, remainder: numerator % totalMs };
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

export interface FocusDayAllocation {
  date: string;
  total_minutes: number;
  task_minutes: Map<string, number>;
  standalone_minutes: number;
  completed_sessions: number;
  getTaskMinutes(taskId: string): number | undefined;
}

/** 按本地自然日统计有效专注：跨天会话按区间切分，多个区间取并集避免重复计时 */
export async function getFocusForDate(db: Db, date: string): Promise<FocusDayAllocation> {
  const { start: dayStart, end: dayEnd } = dayBoundsMs(date);
  const rows = await db
    .prepare<FocusSessionRow>(
      `SELECT * FROM focus_sessions WHERE status = 'completed' AND mode = 'focus' ORDER BY started_at ASC`,
    )
    .all();

  const taskMinutes = new Map<string, number>();
  let standaloneMinutes = 0;
  let completedSessions = 0;

  for (const row of rows) {
    if (row.actual_minutes === 0 && row.task_id && isWithinDay(row.started_at, date)) {
      if (!taskMinutes.has(row.task_id)) taskMinutes.set(row.task_id, 0);
      continue;
    }
    const intervals = resolveSessionIntervals(row);
    if (intervals.length === 0) continue;

    const byDay = new Map<string, number>();
    for (const interval of intervals) {
      let cursor = interval.start;
      while (cursor < interval.end) {
        const localDate = formatLocalDate(new Date(cursor));
        const bounds = dayBoundsMs(localDate);
        const segmentEnd = Math.min(interval.end, bounds.end);
        const overlapMs = segmentEnd - Math.max(cursor, bounds.start);
        if (overlapMs > 0) {
          byDay.set(localDate, (byDay.get(localDate) ?? 0) + overlapMs);
        }
        cursor = segmentEnd;
      }
    }
    const overlaps = [...byDay.entries()].map(([dateKey, ms]) => ({ date: dateKey, ms }));
    const totalMs = overlaps.reduce((sum, item) => sum + item.ms, 0);
    if (totalMs <= 0) continue;
    const totalMinutes = row.actual_minutes ?? Math.round(totalMs / 60_000);
    const allocation = allocateMinutesByDay(totalMinutes, overlaps);
    const minutes = allocation.get(date) ?? 0;
    if (minutes <= 0) continue;

    completedSessions += 1;
    if (row.task_id) {
      taskMinutes.set(row.task_id, (taskMinutes.get(row.task_id) ?? 0) + minutes);
    } else {
      standaloneMinutes += minutes;
    }
  }

  const totalMinutes = standaloneMinutes + [...taskMinutes.values()].reduce((sum, value) => sum + value, 0);
  return {
    date,
    total_minutes: totalMinutes,
    task_minutes: taskMinutes,
    standalone_minutes: standaloneMinutes,
    completed_sessions: completedSessions,
    getTaskMinutes: (taskId: string) => taskMinutes.get(taskId),
  };
}

export function isWithinDay(iso: string | null, date: string): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  const bounds = dayBoundsMs(date);
  return ms >= bounds.start && ms < bounds.end;
}
