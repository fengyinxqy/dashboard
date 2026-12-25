import {
  INSIGHTS_CUSTOM_MAX_DAYS,
  type InsightsComparisonReason,
  type InsightsDayFact,
  type InsightsDayState,
  type InsightsDelta,
  type InsightsPeriodKey,
  type InsightsPeriodQuery,
  type InsightsPeriodResponse,
  type InsightsRate,
  type InsightsReviewStatus,
} from '@dashboard/shared';

export type HeatmapMetric = 'overall' | 'focus' | 'tasks' | 'habits';

export type HeatmapCellVisualState =
  | 'pad'
  | 'future'
  | 'missing'
  | 'zero'
  | 'l1'
  | 'l2'
  | 'l3'
  | 'l4';

export interface HeatmapCell {
  pad: boolean;
  date: string | null;
  dayState: InsightsDayState | null;
  visualState: HeatmapCellVisualState;
  metricValue: number | null;
  isLeapDay: boolean;
  fact: InsightsDayFact | null;
  ariaLabel: string;
}

export interface AnnualHeatmapGrid {
  year: number;
  isLeapYear: boolean;
  leapDayDate: string | null;
  totalDays: number;
  weeksCount: number;
  monthLabels: string[];
  weeks: HeatmapCell[][];
  counts: {
    recorded: number;
    active: number;
    zero: number;
    missing: number;
    future: number;
  };
  dayMap: Map<string, HeatmapCell>;
}

export type MilestoneKind =
  | 'max_focus_day'
  | 'max_tasks_day'
  | 'longest_active_streak'
  | 'max_habit_day'
  | 'leap_day_record';

export interface VerifiableMilestone {
  id: string;
  kind: MilestoneKind;
  title: string;
  valueText: string;
  numericValue: number;
  date: string;
  rangeStart?: string;
  rangeEnd?: string;
  metaText: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const MONTH_LABELS = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
] as const;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isValidYmd(ymd: string): boolean {
  if (!DATE_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function calendarDaysInclusive(start: string, end: string): number {
  const [sy, sm, sd] = start.split('-').map(Number) as [number, number, number];
  const [ey, em, ed] = end.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / DAY_MS) + 1;
}

export function addUtcDays(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function getUtcWeekdayIndex(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function getWeekdayCn(ymd: string): string {
  return WEEKDAY_CN[getUtcWeekdayIndex(ymd)] ?? '';
}

export function validateCustomDateRange(start: string, end: string): string | null {
  if (!start || !end) return '请选择完整的开始和结束日期';
  if (!isValidYmd(start) || !isValidYmd(end)) return '日期格式无效，应为 YYYY-MM-DD';
  if (start > end) return '开始日期不能晚于结束日期';
  const span = calendarDaysInclusive(start, end);
  if (span > INSIGHTS_CUSTOM_MAX_DAYS) {
    return `自定义区间最长支持 ${INSIGHTS_CUSTOM_MAX_DAYS} 天（当前选择了 ${span} 天）`;
  }
  return null;
}

export function buildInsightsPeriodQuery(
  periodKey: InsightsPeriodKey,
  customStart?: string,
  customEnd?: string,
): InsightsPeriodQuery {
  if (periodKey === 'custom') {
    return {
      period: 'custom',
      start: customStart,
      end: customEnd,
    };
  }
  return { period: periodKey };
}

export function buildInsightsRequestKey(query: InsightsPeriodQuery): string {
  if (query.period === 'custom') {
    return `custom:${query.start ?? ''}:${query.end ?? ''}`;
  }
  return query.period;
}

export function formatDurationMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const rounded = Math.round(minutes);
  if (rounded === 0) return '0m';
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return `${sign}${m}m`;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${m}m`;
}

export function formatRatePercent(
  rate: InsightsRate | null | undefined,
  options?: { digits?: number },
): string {
  if (!rate || rate.value === null || rate.value === undefined) return '—';
  const value =
    options?.digits !== undefined
      ? Number(rate.value.toFixed(options.digits))
      : rate.value;
  return `${value}%`;
}

export function describeRateNullReason(rate: InsightsRate | null | undefined): string {
  if (!rate || rate.value !== null) return '';
  if (rate.null_reason === 'zero_denominator') return '当前区间无分母（不记为 0%）';
  if (rate.null_reason === 'no_recorded_days') return '区间无已记录日（未知）';
  return '暂无可计算比率';
}

export interface FormattedDelta {
  text: string;
  tone: 'up' | 'down' | 'flat';
}

export function formatDeltaText(
  delta: InsightsDelta | null | undefined,
  options?: { invertSentiment?: boolean; suffix?: string },
): FormattedDelta {
  if (!delta) {
    return { text: '暂不可环比', tone: 'flat' };
  }
  if (delta.delta === null) {
    return { text: '缺对比样本', tone: 'flat' };
  }
  const value = delta.delta;
  const suffix = options?.suffix ?? ' vs 上期';
  if (value === 0) {
    return { text: `持平${suffix}`, tone: 'flat' };
  }

  const isGood = options?.invertSentiment ? value < 0 : value > 0;
  const tone: 'up' | 'down' = isGood ? 'up' : 'down';
  const sign = value > 0 ? '+' : '-';
  const abs = Math.abs(value);

  if (delta.unit === 'minutes') {
    if (options?.invertSentiment) {
      return {
        text: `${value < 0 ? '提速 ' : '放慢 '}${formatDurationMinutes(abs)}${suffix}`,
        tone,
      };
    }
    return { text: `${sign}${formatDurationMinutes(abs)}${suffix}`, tone };
  }
  if (delta.unit === 'percentage_points') {
    const clean = Number(abs.toFixed(1));
    return { text: `${sign}${clean}pp${suffix}`, tone };
  }
  const cleanCount = Number(abs.toFixed(1));
  return { text: `${sign}${cleanCount}${suffix}`, tone };
}

const REASON_LABELS: Record<InsightsComparisonReason['code'], string> = {
  empty_current_window: '当前区间无有效日期',
  current_before_coverage: '当前区间含历史起点前日期',
  current_unrecorded: '当前区间含未记录日',
  previous_before_coverage: '上期含历史起点前日期',
  previous_unrecorded: '上期含未记录日',
  previous_future: '上期包含未来日期',
  current_no_recorded_days: '当前区间无已记录日',
  previous_no_recorded_days: '上期无已记录日',
};

export function describeComparisonReasons(reasons: InsightsComparisonReason[]): string {
  if (!reasons.length) return '可与上期对比';
  const parts: string[] = [];
  for (const reason of reasons) {
    const base = REASON_LABELS[reason.code] ?? reason.code;
    if (!parts.includes(base)) {
      parts.push(reason.dates.length > 0 ? `${base}（${reason.dates.length} 天）` : base);
    }
    if (parts.length >= 2) break;
  }
  return parts.join('；');
}

export function describeDayState(state: InsightsDayState): {
  label: string;
  shortLabel: string;
  description: string;
} {
  switch (state) {
    case 'future':
      return {
        label: '未来日期',
        shortLabel: '未来',
        description: '尚未到达该日期，不参与统计分母与环比计算。',
      };
    case 'before_coverage':
      return {
        label: '早于记录起点',
        shortLabel: '缺失',
        description: '该日期早于本地最早有记录日，属于历史未知范围（不记作 0）。',
      };
    case 'unrecorded':
      return {
        label: '当日无记录',
        shortLabel: '缺失',
        description: '该日期没有计划、专注、打卡或复盘记录，严格按未知处理（不记作 0）。',
      };
    case 'recorded':
      return {
        label: '已记录',
        shortLabel: '已记录',
        description: '该日期存在本地工作台记录，数值可追溯复算。',
      };
  }
}

export function describeReviewStatus(status: InsightsReviewStatus | null): string {
  switch (status) {
    case 'final':
      return '已完成复盘';
    case 'draft':
      return '复盘草稿';
    case 'skipped':
      return '已跳过复盘';
    case 'no_review':
      return '未写复盘';
    default:
      return '—';
  }
}

export function getAvailableHeatmapYears(
  today: string,
  coverageStart: string | null,
): number[] {
  const todayYear = Number(today.slice(0, 4)) || new Date().getFullYear();
  const coverageYear = coverageStart ? Number(coverageStart.slice(0, 4)) : todayYear;
  const minYear = Math.min(todayYear - 2, Number.isFinite(coverageYear) ? coverageYear : todayYear);

  const years = new Set<number>();
  for (let y = todayYear; y >= minYear; y -= 1) {
    years.add(y);
  }
  // Ensure the most recent leap year <= todayYear is selectable for leap-day verification
  let recentLeap = todayYear;
  while (recentLeap > 1970 && !isLeapYear(recentLeap)) {
    recentLeap -= 1;
  }
  if (recentLeap >= 1970) {
    years.add(recentLeap);
  }

  return [...years].sort((a, b) => b - a);
}

export function computeMetricValue(fact: InsightsDayFact, metric: HeatmapMetric): number | null {
  if (fact.state !== 'recorded') return null;
  const focus = fact.focus_minutes_total ?? 0;
  const tasks = fact.tasks_completed ?? 0;
  const habits = fact.habit_checkins_raw ?? 0;
  switch (metric) {
    case 'focus':
      return focus;
    case 'tasks':
      return tasks;
    case 'habits':
      return habits;
    case 'overall':
      return focus + tasks * 25 + habits * 20;
  }
}

export function mapMetricToVisualState(
  metric: HeatmapMetric,
  value: number,
): 'zero' | 'l1' | 'l2' | 'l3' | 'l4' {
  if (value <= 0) return 'zero';
  switch (metric) {
    case 'focus':
      if (value < 45) return 'l1';
      if (value < 120) return 'l2';
      if (value < 200) return 'l3';
      return 'l4';
    case 'tasks':
      if (value === 1) return 'l1';
      if (value === 2) return 'l2';
      if (value <= 4) return 'l3';
      return 'l4';
    case 'habits':
      if (value === 1) return 'l1';
      if (value === 2) return 'l2';
      if (value === 3) return 'l3';
      return 'l4';
    case 'overall':
      if (value < 90) return 'l1';
      if (value < 180) return 'l2';
      if (value < 270) return 'l3';
      return 'l4';
  }
}

export function buildAnnualHeatmapGrid(
  year: number,
  response: InsightsPeriodResponse | null,
  metric: HeatmapMetric,
  fallbackToday?: string,
): AnnualHeatmapGrid {
  const leap = isLeapYear(year);
  const totalDays = leap ? 366 : 365;
  const leapDayDate = leap ? `${year}-02-29` : null;
  const today = response?.meta.today ?? fallbackToday ?? '9999-12-31';

  const factByDate = new Map<string, InsightsDayFact>();
  if (response) {
    for (const day of response.period.days) {
      factByDate.set(day.date, day);
    }
  }
  const futureSet = new Set<string>(response?.period.coverage.future_days ?? []);

  const jan1 = `${year}-01-01`;
  // Monday = 0 .. Sunday = 6
  const startOffset = (getUtcWeekdayIndex(jan1) + 6) % 7;

  const flatCells: HeatmapCell[] = [];
  for (let i = 0; i < startOffset; i += 1) {
    flatCells.push({
      pad: true,
      date: null,
      dayState: null,
      visualState: 'pad',
      metricValue: null,
      isLeapDay: false,
      fact: null,
      ariaLabel: '',
    });
  }

  const dayMap = new Map<string, HeatmapCell>();
  const counts = {
    recorded: 0,
    active: 0,
    zero: 0,
    missing: 0,
    future: 0,
  };

  for (let offset = 0; offset < totalDays; offset += 1) {
    const date = addUtcDays(jan1, offset);
    const fact = factByDate.get(date) ?? null;
    const isLeap = date === leapDayDate;

    let dayState: InsightsDayState;
    if (fact) {
      dayState = fact.state;
    } else if (futureSet.has(date) || date > today) {
      dayState = 'future';
    } else if (!response?.coverage_start || date < response.coverage_start) {
      dayState = 'before_coverage';
    } else {
      dayState = 'unrecorded';
    }

    let visualState: HeatmapCellVisualState;
    let metricValue: number | null = null;
    let ariaDetail: string;

    if (dayState === 'future') {
      visualState = 'future';
      counts.future += 1;
      ariaDetail = '未来日期（不参与统计）';
    } else if (dayState === 'before_coverage' || dayState === 'unrecorded') {
      visualState = 'missing';
      counts.missing += 1;
      ariaDetail = dayState === 'before_coverage' ? '早于记录起点（缺失，未记作 0）' : '无记录（缺失，未记作 0）';
    } else {
      counts.recorded += 1;
      metricValue = fact ? computeMetricValue(fact, metric) : 0;
      const numeric = metricValue ?? 0;
      visualState = mapMetricToVisualState(metric, numeric);
      if (visualState === 'zero') {
        counts.zero += 1;
      } else {
        counts.active += 1;
      }
      const focusText = formatDurationMinutes(fact?.focus_minutes_total ?? 0);
      const tasksText = fact?.tasks_completed ?? 0;
      const habitText = fact?.habit_checkins_raw ?? 0;
      ariaDetail = `已记录：专注 ${focusText}，完成任务 ${tasksText} 项，习惯打卡 ${habitText} 次`;
    }

    const leapTag = isLeap ? '（闰日）' : '';
    const cell: HeatmapCell = {
      pad: false,
      date,
      dayState,
      visualState,
      metricValue,
      isLeapDay: isLeap,
      fact,
      ariaLabel: `${date} ${getWeekdayCn(date)}${leapTag}：${ariaDetail}`,
    };

    flatCells.push(cell);
    dayMap.set(date, cell);
  }

  const weeks: HeatmapCell[][] = [];
  for (let i = 0; i < flatCells.length; i += 7) {
    const slice = flatCells.slice(i, i + 7);
    while (slice.length < 7) {
      slice.push({
        pad: true,
        date: null,
        dayState: null,
        visualState: 'pad',
        metricValue: null,
        isLeapDay: false,
        fact: null,
        ariaLabel: '',
      });
    }
    weeks.push(slice);
  }

  const monthLabels: string[] = new Array<string>(weeks.length).fill('');
  let lastMonth = -1;
  weeks.forEach((week, weekIdx) => {
    const firstReal = week.find((cell) => !cell.pad && cell.date);
    if (!firstReal?.date) return;
    const monthIndex = Number(firstReal.date.slice(5, 7)) - 1;
    if (monthIndex !== lastMonth && monthIndex >= 0 && monthIndex < 12) {
      monthLabels[weekIdx] = MONTH_LABELS[monthIndex] ?? '';
      lastMonth = monthIndex;
    }
  });

  return {
    year,
    isLeapYear: leap,
    leapDayDate,
    totalDays,
    weeksCount: weeks.length,
    monthLabels,
    weeks,
    counts,
    dayMap,
  };
}

function isDayActive(day: InsightsDayFact): boolean {
  if (day.state !== 'recorded') return false;
  return (
    (day.focus_minutes_total ?? 0) > 0 ||
    (day.tasks_completed ?? 0) > 0 ||
    (day.habit_checkins_raw ?? 0) > 0
  );
}

export function computeVerifiableMilestones(
  yearResponse: InsightsPeriodResponse | null,
  year: number,
): VerifiableMilestone[] {
  if (!yearResponse || yearResponse.period.facts.unknown_reason === 'no_recorded_days') {
    return [];
  }
  const recordedDays = yearResponse.period.days.filter((day) => day.state === 'recorded');
  if (recordedDays.length === 0) return [];

  const milestones: VerifiableMilestone[] = [];

  // 1. Single-day highest personal effective focus (excludes AI)
  let bestFocusDay: InsightsDayFact | null = null;
  for (const day of recordedDays) {
    const focus = day.focus_minutes_total ?? 0;
    if (focus <= 0) continue;
    if (
      !bestFocusDay ||
      focus > (bestFocusDay.focus_minutes_total ?? 0) ||
      (focus === (bestFocusDay.focus_minutes_total ?? 0) && day.date > bestFocusDay.date)
    ) {
      bestFocusDay = day;
    }
  }
  if (bestFocusDay && (bestFocusDay.focus_minutes_total ?? 0) > 0) {
    const total = bestFocusDay.focus_minutes_total ?? 0;
    const taskPart = bestFocusDay.task_focus_minutes ?? 0;
    const standalonePart = bestFocusDay.standalone_focus_minutes ?? 0;
    milestones.push({
      id: `max-focus-${year}-${bestFocusDay.date}`,
      kind: 'max_focus_day',
      title: `${year} 年单日最高有效专注`,
      valueText: formatDurationMinutes(total),
      numericValue: total,
      date: bestFocusDay.date,
      metaText: `${bestFocusDay.date} · 任务专注 ${formatDurationMinutes(taskPart)} + 独立 ${formatDurationMinutes(standalonePart)}`,
    });
  }

  // 2. Single-day most tasks completed
  let bestTasksDay: InsightsDayFact | null = null;
  for (const day of recordedDays) {
    const done = day.tasks_completed ?? 0;
    if (done <= 0) continue;
    const bestDone = bestTasksDay?.tasks_completed ?? 0;
    if (
      !bestTasksDay ||
      done > bestDone ||
      (done === bestDone &&
        ((day.focus_minutes_total ?? 0) > (bestTasksDay.focus_minutes_total ?? 0) ||
          ((day.focus_minutes_total ?? 0) === (bestTasksDay.focus_minutes_total ?? 0) &&
            day.date > bestTasksDay.date)))
    ) {
      bestTasksDay = day;
    }
  }
  if (bestTasksDay && (bestTasksDay.tasks_completed ?? 0) > 0) {
    const done = bestTasksDay.tasks_completed ?? 0;
    const planned = bestTasksDay.tasks_planned ?? 0;
    milestones.push({
      id: `max-tasks-${year}-${bestTasksDay.date}`,
      kind: 'max_tasks_day',
      title: `${year} 年单日最多完成任务`,
      valueText: `${done} 项`,
      numericValue: done,
      date: bestTasksDay.date,
      metaText: `${bestTasksDay.date} · 计划 ${planned} 项 · 专注 ${formatDurationMinutes(bestTasksDay.focus_minutes_total ?? 0)}`,
    });
  }

  // 3. Longest consecutive active recorded streak in the year
  let bestStreakLen = 0;
  let bestStreakStart = '';
  let bestStreakEnd = '';
  let curLen = 0;
  let curStart = '';
  let prevDate = '';

  for (const day of recordedDays) {
    if (!isDayActive(day)) {
      curLen = 0;
      curStart = '';
      prevDate = '';
      continue;
    }
    if (curLen > 0 && prevDate && addUtcDays(prevDate, 1) === day.date) {
      curLen += 1;
    } else {
      curLen = 1;
      curStart = day.date;
    }
    prevDate = day.date;
    if (curLen > bestStreakLen || (curLen === bestStreakLen && day.date > bestStreakEnd)) {
      bestStreakLen = curLen;
      bestStreakStart = curStart;
      bestStreakEnd = day.date;
    }
  }
  if (bestStreakLen > 0 && bestStreakEnd) {
    milestones.push({
      id: `longest-streak-${year}-${bestStreakStart}-${bestStreakEnd}`,
      kind: 'longest_active_streak',
      title: `${year} 年最长连续活跃记录`,
      valueText: `${bestStreakLen} 天`,
      numericValue: bestStreakLen,
      date: bestStreakEnd,
      rangeStart: bestStreakStart,
      rangeEnd: bestStreakEnd,
      metaText:
        bestStreakLen === 1
          ? `${bestStreakEnd}（点击查看当日明细）`
          : `${bestStreakStart} 至 ${bestStreakEnd}`,
    });
  }

  // 4. Single-day most habit checkins
  let bestHabitDay: InsightsDayFact | null = null;
  for (const day of recordedDays) {
    const checkins = day.habit_checkins_raw ?? 0;
    if (checkins <= 0) continue;
    const prevBest = bestHabitDay?.habit_checkins_raw ?? 0;
    if (!bestHabitDay || checkins > prevBest || (checkins === prevBest && day.date > bestHabitDay.date)) {
      bestHabitDay = day;
    }
  }
  if (bestHabitDay && (bestHabitDay.habit_checkins_raw ?? 0) > 0) {
    const count = bestHabitDay.habit_checkins_raw ?? 0;
    milestones.push({
      id: `max-habits-${year}-${bestHabitDay.date}`,
      kind: 'max_habit_day',
      title: `${year} 年单日最多习惯打卡`,
      valueText: `${count} 次`,
      numericValue: count,
      date: bestHabitDay.date,
      metaText: `${bestHabitDay.date} · 复盘状态：${describeReviewStatus(bestHabitDay.review_status)}`,
    });
  }

  // 5. Leap-day verifiable archive record (when viewing a leap year with recorded 02-29)
  if (isLeapYear(year)) {
    const leapDate = `${year}-02-29`;
    const leapFact = recordedDays.find((d) => d.date === leapDate);
    if (leapFact) {
      const focus = leapFact.focus_minutes_total ?? 0;
      const done = leapFact.tasks_completed ?? 0;
      const checkins = leapFact.habit_checkins_raw ?? 0;
      milestones.push({
        id: `leap-day-${leapDate}`,
        kind: 'leap_day_record',
        title: `闰日档案（${leapDate}）`,
        valueText: focus > 0 ? formatDurationMinutes(focus) : `${done} 项`,
        numericValue: focus > 0 ? focus : done,
        date: leapDate,
        metaText: `完成 ${done} 项 · 专注 ${formatDurationMinutes(focus)} · 打卡 ${checkins} 次`,
      });
    }
  }

  return milestones;
}
