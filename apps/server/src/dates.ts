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

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = parseDateParts(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** 返回 to - from 的天数差 */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parseDateParts(from);
  const [ty, tm, td] = parseDateParts(to);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / DAY_MS);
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
