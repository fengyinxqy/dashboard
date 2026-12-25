import { addDays } from '../../dates';

/**
 * 洞察专用日期工具：业务日按固定偏移（默认 UTC+8）换算，结果与宿主 TZ 无关。
 * 业务日期字段（YYYY-MM-DD）本身即本地自然日，不做二次换算；时间戳字段为 UTC ISO-8601。
 */

export function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function localDateFromMs(ms: number, offsetMinutes: number): string {
  return new Date(ms + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function localDate(iso: string | null | undefined, offsetMinutes: number): string | null {
  const ms = toMs(iso);
  return ms === null ? null : localDateFromMs(ms, offsetMinutes);
}

export function dayStartMs(date: string, offsetMinutes: number): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) - offsetMinutes * 60_000;
}

export function dayEndMs(date: string, offsetMinutes: number): number {
  return dayStartMs(date, offsetMinutes) + 24 * 60 * 60 * 1000;
}

export function isWithinLocalDay(iso: string | null | undefined, date: string, offsetMinutes: number): boolean {
  const ms = toMs(iso);
  if (ms === null) return false;
  const start = dayStartMs(date, offsetMinutes);
  return ms >= start && ms < start + 24 * 60 * 60 * 1000;
}

export function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDays(date, diff);
}

export function sundayOf(date: string): string {
  return addDays(mondayOf(date), 6);
}

export function enumerateDates(start: string | null | undefined, end: string | null | undefined): string[] {
  if (!start || !end || start > end) return [];
  const out: string[] = [];
  let cursor = start;
  while (cursor <= end) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

export function minDate(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a <= b ? a : b;
}

export function maxDate(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a >= b ? a : b;
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
