import { addDays, compareDates, dateToUtcDay, utcDayToDate } from '../../dates';

/**
 * 洞察专用日期工具：业务日按固定偏移（默认 UTC+8）换算，结果与宿主 TZ 无关。
 * 业务日期字段（YYYY-MM-DD）本身即本地自然日，不做二次换算；时间戳字段为 UTC ISO-8601。
 *
 * 日期运算统一按 UTC 日序与固定四位年份格式进行，避免年份位数不一致时的字符串比较错误，
 * 以及四位年份上界（9999-12-31）再加一天产生的五位年份导致枚举失控。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 单次日期枚举的默认硬上限，超限直接放弃枚举，保证任何调用都只有有限步循环 */
export const MAX_ENUM_DAYS = 3660;

export function toMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function localDateFromMs(ms: number, offsetMinutes: number): string {
  const dt = new Date(ms + offsetMinutes * 60_000);
  if (!Number.isFinite(dt.getTime())) return '';
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function localDate(iso: string | null | undefined, offsetMinutes: number): string | null {
  const ms = toMs(iso);
  return ms === null ? null : localDateFromMs(ms, offsetMinutes);
}

export function dayStartMs(date: string, offsetMinutes: number): number {
  return dateToUtcDay(date) * DAY_MS - offsetMinutes * 60_000;
}

export function dayEndMs(date: string, offsetMinutes: number): number {
  return dayStartMs(date, offsetMinutes) + DAY_MS;
}

export function isWithinLocalDay(iso: string | null | undefined, date: string, offsetMinutes: number): boolean {
  const ms = toMs(iso);
  if (ms === null) return false;
  const start = dayStartMs(date, offsetMinutes);
  return ms >= start && ms < start + DAY_MS;
}

export function mondayOf(date: string): string {
  const day = dateToUtcDay(date);
  const dow = new Date(day * DAY_MS).getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  return utcDayToDate(day + diff);
}

export function sundayOf(date: string): string {
  return addDays(mondayOf(date), 6);
}

/**
 * 按 UTC 日序有界枚举闭区间日期；超长或倒置区间返回空数组。
 * 结果统一为四位补零格式（如上期回推到 0098-12-31）。
 */
export function enumerateDates(
  start: string | null | undefined,
  end: string | null | undefined,
  maxDays: number = MAX_ENUM_DAYS,
): string[] {
  if (!start || !end) return [];
  const startDay = dateToUtcDay(start);
  const endDay = dateToUtcDay(end);
  if (!Number.isFinite(startDay) || !Number.isFinite(endDay) || startDay > endDay) return [];
  const count = endDay - startDay + 1;
  if (!Number.isFinite(count) || count > maxDays) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push(utcDayToDate(startDay + i));
  return out;
}

export function minDate(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return compareDates(a, b) <= 0 ? a : b;
}

export function maxDate(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return compareDates(a, b) >= 0 ? a : b;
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
