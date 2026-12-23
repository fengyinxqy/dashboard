const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function isPastDate(ymd: string, todayYmd: string = formatLocalDate()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  return ymd < todayYmd;
}

export function parseLocalDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(ymd: string, delta: number): string {
  const dt = parseLocalDate(ymd);
  dt.setDate(dt.getDate() + delta);
  return formatLocalDate(dt);
}

export function getWeekdayLabel(ymd: string): string {
  return WEEKDAY_CN[parseLocalDate(ymd).getDay()] ?? '';
}

export function formatChineseDateFull(ymd: string): string {
  const dt = parseLocalDate(ymd);
  return `${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月 ${dt.getDate()} 日 · ${WEEKDAY_CN[dt.getDay()]}`;
}

export function formatShortDate(ymd: string): string {
  const dt = parseLocalDate(ymd);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

export function getRecentDates(count: number, endDate: string = formatLocalDate()): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    result.push(addDays(endDate, -i));
  }
  return result;
}

export function getWeekDates(anchorYmd: string): string[] {
  const dt = parseLocalDate(anchorYmd);
  const day = dt.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const monday = addDays(anchorYmd, mondayOffset);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function minutesToTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return formatLocalDate(new Date(iso));
}

export function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早安';
  if (hour < 14) return '午安';
  if (hour < 18) return '下午好';
  return '晚上好';
}
