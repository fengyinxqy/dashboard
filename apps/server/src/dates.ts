const DAY_MS = 24 * 60 * 60 * 1000;

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayLocal(now: Date = new Date()): string {
  return formatLocalDate(now);
}

function parseDateParts(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split('-').map(Number);
  return [y ?? 0, m ?? 0, d ?? 0];
}

/**
 * 构造 UTC 零点日期。`Date.UTC` 会把 0~99 年映射到 1900~1999，
 * 这里统一用 setUTCFullYear，保证四位年份（含 0098、0099 等上期回推边界）计算正确。
 */
function utcDate(year: number, month: number, day: number): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  dt.setUTCHours(0, 0, 0, 0);
  return dt;
}

function formatUtcDate(dt: Date): string {
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = parseDateParts(dateStr);
  return formatUtcDate(utcDate(y, m, d + days));
}

/** 日期对应的 UTC 日序号（以 1970-01-01 为 0，可为负），用于不做字符串比较的有界日期运算 */
export function dateToUtcDay(dateStr: string): number {
  const [y, m, d] = parseDateParts(dateStr);
  return Math.round(utcDate(y, m, d).getTime() / DAY_MS);
}

export function utcDayToDate(dayNumber: number): string {
  return formatUtcDate(new Date(dayNumber * DAY_MS));
}

/** 比较两个 YYYY-MM-DD 日期（按真实日序，避免五位年份按字符串比较出错） */
export function compareDates(a: string, b: string): number {
  const diff = dateToUtcDay(a) - dateToUtcDay(b);
  return diff === 0 ? 0 : diff < 0 ? -1 : 1;
}

/** 返回 to - from 的天数差 */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parseDateParts(from);
  const [ty, tm, td] = parseDateParts(to);
  return Math.round((utcDate(ty, tm, td).getTime() - utcDate(fy, fm, fd).getTime()) / DAY_MS);
}

/** 本地日期当日 [00:00, 次日 00:00) 对应的 UTC ISO 字符串区间 */
export function dayRangeUtc(dateStr: string): { start: string; end: string } {
  const [y, m, d] = parseDateParts(dateStr);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** 本地日期当日 [00:00, 次日 00:00) 的毫秒时间戳区间 */
export function dayBoundsMs(dateStr: string): { start: number; end: number } {
  const [y, m, d] = parseDateParts(dateStr);
  return {
    start: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
    end: new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime(),
  };
}

/** 本地日期 + HH:mm 对应的毫秒时间戳 */
export function localDateTimeMs(dateStr: string, time: string): number {
  const [y, m, d] = parseDateParts(dateStr);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh ?? 0, mm ?? 0, 0, 0).getTime();
}

/** "HH:mm" → 当日分钟数 */
export function timeToMinutes(time: string): number {
  const [hh, mm] = time.split(':').map(Number);
  return (hh ?? 0) * 60 + (mm ?? 0);
}

/** 当日分钟数 → "HH:mm"（超过 24:00 时截断到 23:59，仅用于展示窗口内时间） */
export function minutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** 当前本地时间距当日 00:00 的分钟数 */
export function localMinutesNow(now: Date = new Date()): number {
  return now.getHours() * 60 + now.getMinutes();
}
