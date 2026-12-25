import {
  INSIGHTS_CUSTOM_MAX_DAYS,
  INSIGHTS_OFFSET_MINUTES,
  INSIGHTS_TIMEZONE,
  type InsightsDayState,
  type InsightsPeriodKey,
} from '@dashboard/shared';
import type {
  HabitAuditBreakdown,
  HabitCalendarCell,
  HabitCalendarDayState,
  HabitInsightInput,
  HabitInsightItem,
  HabitInsightRate,
  HabitInsightsComputeOptions,
  HabitInsightsQuery,
  HabitInsightsResult,
  HabitRateNullReason,
  HabitScheduleMode,
  HabitStageProgress,
  HabitStreakHighlight,
  HabitStreakRecord,
  Weekday,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const WEEKDAY_SHORT: Record<Weekday, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

const WEEKDAY_CHAR: Record<Weekday, string> = {
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
  7: '日',
};

// ---------- 纯 UTC 确定性日期工具（与宿主 TZ 无关） ----------

export function isValidYmd(value: string): boolean {
  if (!YMD_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function localDateFromMs(ms: number, offsetMinutes = INSIGHTS_OFFSET_MINUTES): string {
  return new Date(ms + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function parseDateOrIsoToLocalYmd(
  input: string | null | undefined,
  offsetMinutes = INSIGHTS_OFFSET_MINUTES,
): string | null {
  if (!input) return null;
  if (isValidYmd(input)) return input;
  const ms = Date.parse(input);
  if (!Number.isFinite(ms)) return null;
  return localDateFromMs(ms, offsetMinutes);
}

function ymdToUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

export function addDaysUtc(ymd: string, delta: number): string {
  return new Date(ymdToUtcMs(ymd) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function diffDaysUtc(start: string, end: string): number {
  return Math.round((ymdToUtcMs(end) - ymdToUtcMs(start)) / DAY_MS);
}

export function enumerateDatesUtc(start: string, end: string): string[] {
  if (start > end) return [];
  const total = diffDaysUtc(start, end) + 1;
  const result: string[] = [];
  for (let i = 0; i < total; i += 1) {
    result.push(addDaysUtc(start, i));
  }
  return result;
}

export function weekdayOfUtc(ymd: string): Weekday {
  const day = new Date(ymdToUtcMs(ymd)).getUTCDay();
  return (day === 0 ? 7 : day) as Weekday;
}

export function mondayOfUtc(ymd: string): string {
  return addDaysUtc(ymd, -(weekdayOfUtc(ymd) - 1));
}

export function sundayOfUtc(ymd: string): string {
  return addDaysUtc(mondayOfUtc(ymd), 6);
}

function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

function roundTo(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

// ---------- 口径与标签 ----------

function normalizeScheduledWeekdays(raw?: readonly Weekday[] | null): Weekday[] | null {
  if (!raw || raw.length === 0) return null;
  const set = new Set<Weekday>();
  for (const item of raw) {
    if (item >= 1 && item <= 7 && Number.isInteger(item)) {
      set.add(item as Weekday);
    }
  }
  if (set.size === 0) return null;
  return [...set].sort((a, b) => a - b);
}

export function formatScheduleLabel(
  mode: HabitScheduleMode,
  scheduledWeekdays: Weekday[] | null,
  targetDaysPerWeek: number,
  archived: boolean,
): string {
  let base: string;
  if (mode === 'scheduled_weekdays' && scheduledWeekdays) {
    if (scheduledWeekdays.length === 7) {
      base = '每日';
    } else if (
      scheduledWeekdays.length === 5 &&
      scheduledWeekdays[0] === 1 &&
      scheduledWeekdays[4] === 5
    ) {
      base = '工作日（周一至周五）';
    } else if (scheduledWeekdays.length === 2 && scheduledWeekdays[0] === 6 && scheduledWeekdays[1] === 7) {
      base = '周末（周六/周日）';
    } else if (scheduledWeekdays.length === 1) {
      base = `仅${WEEKDAY_SHORT[scheduledWeekdays[0]!]}`;
    } else {
      base = `每周${scheduledWeekdays.map((d) => WEEKDAY_CHAR[d]).join('/')}`;
    }
  } else {
    base = targetDaysPerWeek === 7 ? '每周目标 7 天' : `每周目标 ${targetDaysPerWeek} 天（配额）`;
  }
  return archived ? `${base} · 已归档` : base;
}

function makeRate(
  numerator: number,
  denominator: number,
  zeroReason: HabitRateNullReason = 'no_due_days',
): HabitInsightRate {
  if (denominator <= 0) {
    return {
      numerator,
      denominator: 0,
      value: null,
      unit: 'percent',
      null_reason: zeroReason,
    };
  }
  return {
    numerator,
    denominator,
    value: roundTo((numerator / denominator) * 100, 1),
    unit: 'percent',
  };
}

function makeUnknownRate(reason: HabitRateNullReason): HabitInsightRate {
  return {
    numerator: null,
    denominator: null,
    value: null,
    unit: 'percent',
    null_reason: reason,
  };
}

// ---------- 周期解析 ----------

interface ResolvedPeriodSpec {
  key: InsightsPeriodKey;
  label: string;
  start: string;
  effective_end: string;
  calendar_end: string;
  status: 'in_progress' | 'completed';
  comparison_rule: 'previous_same_weekdays' | 'previous_equal_length_window';
  previous_start: string | null;
  previous_end: string | null;
}

function resolvePeriodSpec(query: HabitInsightsQuery, today: string): ResolvedPeriodSpec {
  let start: string;
  let calendarEnd: string;
  let label: string;
  let sameWeekdaysPrevious = false;

  switch (query.period) {
    case 'this_week':
      start = mondayOfUtc(today);
      calendarEnd = sundayOfUtc(today);
      label = '本周（自然周，周一至周日）';
      sameWeekdaysPrevious = true;
      break;
    case 'last_7d':
      start = addDaysUtc(today, -6);
      calendarEnd = today;
      label = '近 7 天（滚动窗口）';
      break;
    case 'last_30d':
      start = addDaysUtc(today, -29);
      calendarEnd = today;
      label = '近 30 天（滚动窗口）';
      break;
    case 'custom': {
      const rawStart = query.start && isValidYmd(query.start) ? query.start : addDaysUtc(today, -6);
      const rawEnd = query.end && isValidYmd(query.end) ? query.end : today;
      start = minDate(rawStart, rawEnd);
      calendarEnd = maxDate(rawStart, rawEnd);
      if (diffDaysUtc(start, calendarEnd) + 1 > INSIGHTS_CUSTOM_MAX_DAYS) {
        calendarEnd = addDaysUtc(start, INSIGHTS_CUSTOM_MAX_DAYS - 1);
      }
      label = '自定义区间';
      break;
    }
  }

  const effectiveEnd = minDate(calendarEnd, today);
  const effectiveDates = start <= effectiveEnd ? enumerateDatesUtc(start, effectiveEnd) : [];
  let previousStart: string | null = null;
  let previousEnd: string | null = null;
  if (effectiveDates.length > 0) {
    if (sameWeekdaysPrevious) {
      previousStart = addDaysUtc(start, -7);
      previousEnd = addDaysUtc(effectiveEnd, -7);
    } else {
      previousEnd = addDaysUtc(start, -1);
      previousStart = addDaysUtc(previousEnd, -(effectiveDates.length - 1));
    }
  }

  return {
    key: query.period,
    label,
    start,
    effective_end: effectiveEnd,
    calendar_end: calendarEnd,
    status: calendarEnd > today ? 'in_progress' : 'completed',
    comparison_rule: sameWeekdaysPrevious ? 'previous_same_weekdays' : 'previous_equal_length_window',
    previous_start: previousStart,
    previous_end: previousEnd,
  };
}

// ---------- 重复打卡去重 ----------

interface DedupedCheckins {
  uniqueSet: Set<string>;
  sortedDates: string[];
  rawCountByDate: Map<string, number>;
  totalDuplicates: number;
}

function dedupeCheckins(rawCheckins: readonly string[], today: string): DedupedCheckins {
  const rawCountByDate = new Map<string, number>();
  const uniqueSet = new Set<string>();
  let totalDuplicates = 0;

  for (const item of rawCheckins) {
    if (!isValidYmd(item) || item > today) continue;
    const prev = rawCountByDate.get(item) ?? 0;
    rawCountByDate.set(item, prev + 1);
    if (prev >= 1) {
      totalDuplicates += 1;
    } else {
      uniqueSet.add(item);
    }
  }

  const sortedDates = [...uniqueSet].sort();
  return { uniqueSet, sortedDates, rawCountByDate, totalDuplicates };
}

// ---------- 单日状态判定 ----------

function resolveCoverageState(
  date: string,
  today: string,
  coverageStart: string | null,
  dayStates?: Record<string, InsightsDayState>,
): InsightsDayState {
  if (date > today) return 'future';
  const explicit = dayStates?.[date];
  if (explicit) return explicit;
  if (coverageStart && date < coverageStart) return 'before_coverage';
  return 'recorded';
}

function classifyHabitDay(params: {
  date: string;
  today: string;
  createdDate: string;
  archived: boolean;
  archivedDate: string | null;
  mode: HabitScheduleMode;
  scheduledSet: Set<Weekday> | null;
  checked: boolean;
  coverageState: InsightsDayState;
}): { state: HabitCalendarDayState; isDueDay: boolean; note: string } {
  const {
    date,
    today,
    createdDate,
    archived,
    archivedDate,
    mode,
    scheduledSet,
    checked,
    coverageState,
  } = params;

  if (date > today || coverageState === 'future') {
    return { state: 'future', isDueDay: false, note: '未来日期，不计入应打卡统计' };
  }

  if (coverageState === 'before_coverage') {
    return { state: 'before_coverage', isDueDay: false, note: '早于历史覆盖起点，不计入分母' };
  }

  if (date < createdDate && !checked) {
    return { state: 'before_coverage', isDueDay: false, note: '习惯创建前，不计应打卡日' };
  }

  if (archived && (archivedDate === null || date >= archivedDate)) {
    if (checked) {
      return {
        state: 'done',
        isDueDay: false,
        note: archivedDate
          ? '归档后留存的历史打卡记录（不计入活跃目标）'
          : '已归档习惯历史打卡（保留历史记录，不计入当前达成率）',
      };
    }
    return {
      state: 'archived_inactive',
      isDueDay: false,
      note: archivedDate ? `已于 ${archivedDate} 归档，非应打卡日` : '已归档习惯，不计入应打卡日',
    };
  }

  if (coverageState === 'unrecorded' && !checked) {
    return { state: 'unrecorded', isDueDay: false, note: '当日无系统记录（未知，不记作漏签或 0）' };
  }

  if (mode === 'scheduled_weekdays' && scheduledSet) {
    const isDue = scheduledSet.has(weekdayOfUtc(date));
    if (!isDue) {
      if (checked) {
        return {
          state: 'rest_done',
          isDueDay: false,
          note: '非应打卡日额外打卡（记录事实，不计入应打卡分母）',
        };
      }
      return { state: 'rest', isDueDay: false, note: '非应打卡日（休息日，不中断连续纪录）' };
    }
    if (checked) {
      return { state: 'done', isDueDay: true, note: '应打卡日已完成打卡' };
    }
    if (date === today) {
      return {
        state: 'pending_today',
        isDueDay: true,
        note: '今日尚未结束，待打卡（不计为漏签、不中断当前连续）',
      };
    }
    return { state: 'missed', isDueDay: true, note: '应打卡日未打卡（漏签）' };
  }

  // weekly_quota 模式（无具体星期计划）
  if (checked) {
    return { state: 'done', isDueDay: true, note: '已完成打卡（计入本周目标配额）' };
  }
  if (date === today) {
    return {
      state: 'pending_today',
      isDueDay: true,
      note: '今日尚未结束，待打卡（不中断当前连续纪录）',
    };
  }
  return { state: 'rest', isDueDay: false, note: '未打卡（按自然周目标配额统计，不单独标漏签）' };
}

// ---------- 连续纪录计算（可复算） ----------

function computeScheduledStreaks(params: {
  scheduledSet: Set<Weekday>;
  uniqueSet: Set<string>;
  sortedDates: string[];
  createdDate: string;
  archived: boolean;
  archivedDate: string | null;
  today: string;
}): HabitStreakRecord {
  const { scheduledSet, uniqueSet, sortedDates, createdDate, archived, archivedDate, today } = params;

  const firstHistoryDate = sortedDates[0] ? minDate(createdDate, sortedDates[0]) : createdDate;
  let lastHistoryDate: string;
  if (archived) {
    if (archivedDate) {
      lastHistoryDate = minDate(addDaysUtc(archivedDate, -1), today);
    } else if (sortedDates.length > 0) {
      lastHistoryDate = minDate(sortedDates[sortedDates.length - 1]!, today);
    } else {
      lastHistoryDate = addDaysUtc(firstHistoryDate, -1);
    }
  } else {
    lastHistoryDate = today;
  }

  const dueDates: string[] = [];
  if (firstHistoryDate <= lastHistoryDate) {
    for (const date of enumerateDatesUtc(firstHistoryDate, lastHistoryDate)) {
      if (scheduledSet.has(weekdayOfUtc(date))) {
        dueDates.push(date);
      }
    }
  }

  // 历史最长连续（按应打卡日序列，非应打卡日自然跳过）
  let longestDates: string[] = [];
  let runDates: string[] = [];
  for (const date of dueDates) {
    if (uniqueSet.has(date)) {
      runDates.push(date);
      if (runDates.length > longestDates.length) {
        longestDates = [...runDates];
      }
    } else if (date === today && !archived) {
      // 今日未结束，不视为中断
      break;
    } else {
      runDates = [];
    }
  }

  // 当前连续（归档习惯当前连续为 0；活跃习惯如今日为应打卡日且未打卡则标记 today_pending 并从上一应打卡日回溯）
  let todayPending = false;
  const currentDates: string[] = [];
  if (!archived && dueDates.length > 0) {
    let idx = dueDates.length - 1;
    if (dueDates[idx] === today && !uniqueSet.has(today)) {
      todayPending = true;
      idx -= 1;
    }
    while (idx >= 0 && uniqueSet.has(dueDates[idx]!)) {
      currentDates.push(dueDates[idx]!);
      idx -= 1;
    }
    currentDates.reverse();
  }

  return {
    unit: 'due_days',
    current: currentDates.length,
    current_start: currentDates[0] ?? null,
    current_end: currentDates[currentDates.length - 1] ?? null,
    current_dates: currentDates,
    longest: longestDates.length,
    longest_start: longestDates[0] ?? null,
    longest_end: longestDates[longestDates.length - 1] ?? null,
    longest_dates: longestDates,
    today_pending: todayPending,
    weekly_quota_current: null,
    weekly_quota_longest: null,
  };
}

function computeQuotaStreaks(params: {
  targetDaysPerWeek: number;
  uniqueSet: Set<string>;
  sortedDates: string[];
  createdDate: string;
  archived: boolean;
  today: string;
  coverageStart: string | null;
  dayStates?: Record<string, InsightsDayState>;
}): HabitStreakRecord {
  const {
    targetDaysPerWeek,
    uniqueSet,
    sortedDates,
    createdDate,
    archived,
    today,
    coverageStart,
    dayStates,
  } = params;

  // 日连续最长纪录（连续自然日）
  let longestDates: string[] = [];
  let runDates: string[] = [];
  for (const date of sortedDates) {
    if (runDates.length === 0) {
      runDates = [date];
    } else {
      const prev = runDates[runDates.length - 1]!;
      if (diffDaysUtc(prev, date) === 1) {
        runDates.push(date);
      } else {
        runDates = [date];
      }
    }
    if (runDates.length > longestDates.length) {
      longestDates = [...runDates];
    }
  }

  // 日连续当前纪录（ARIE-40 3.3 & habits.ts: 今天已打卡从今天起算，否则从昨天起算）
  const todayPending = !archived && !uniqueSet.has(today);
  const currentDates: string[] = [];
  if (!archived) {
    let cursor = uniqueSet.has(today) ? today : addDaysUtc(today, -1);
    while (uniqueSet.has(cursor)) {
      currentDates.push(cursor);
      cursor = addDaysUtc(cursor, -1);
    }
    currentDates.reverse();
  }

  // 周配额连续（ARIE-40 3.3：expected=0 中性；当前周未达标不中断）
  let weeklyCurrent = 0;
  let weeklyLongest = 0;
  const startWeek = mondayOfUtc(sortedDates[0] ? minDate(createdDate, sortedDates[0]) : createdDate);
  const endWeek = mondayOfUtc(today);
  const weekResults: Array<{ weekStart: string; expected: number; met: boolean; isCurrentWeek: boolean }> = [];

  for (let weekStart = startWeek; weekStart <= endWeek; weekStart = addDaysUtc(weekStart, 7)) {
    const weekEnd = addDaysUtc(weekStart, 6);
    const activeEnd = minDate(weekEnd, today);
    const activeDates = enumerateDatesUtc(weekStart, activeEnd).filter((d) => {
      if (d < createdDate || d > today) return false;
      return resolveCoverageState(d, today, coverageStart, dayStates) === 'recorded';
    });
    const expected = Math.min(targetDaysPerWeek, activeDates.length);
    let rawDone = 0;
    for (const d of sortedDates) {
      if (d >= weekStart && d <= activeEnd && d >= createdDate) rawDone += 1;
    }
    weekResults.push({
      weekStart,
      expected,
      met: expected > 0 && rawDone >= expected,
      isCurrentWeek: weekStart === endWeek,
    });
  }

  let weekRun = 0;
  for (const wk of weekResults) {
    if (wk.expected === 0) continue;
    if (wk.met) {
      weekRun += 1;
      if (weekRun > weeklyLongest) weeklyLongest = weekRun;
    } else if (!wk.isCurrentWeek) {
      weekRun = 0;
    }
  }

  if (!archived) {
    for (let i = weekResults.length - 1; i >= 0; i -= 1) {
      const wk = weekResults[i]!;
      if (wk.expected === 0) continue;
      if (wk.isCurrentWeek && !wk.met) continue;
      if (wk.met) weeklyCurrent += 1;
      else break;
    }
  }

  return {
    unit: 'days',
    current: currentDates.length,
    current_start: currentDates[0] ?? null,
    current_end: currentDates[currentDates.length - 1] ?? null,
    current_dates: currentDates,
    longest: longestDates.length,
    longest_start: longestDates[0] ?? null,
    longest_end: longestDates[longestDates.length - 1] ?? null,
    longest_dates: longestDates,
    today_pending: todayPending,
    weekly_quota_current: weeklyCurrent,
    weekly_quota_longest: weeklyLongest,
  };
}

// ---------- 窗口单习惯指标计算 ----------

interface WindowHabitEval {
  rate: HabitInsightRate;
  done: number | null;
  due: number | null;
  missed: number;
  pendingToday: number;
  restDone: number;
  settledDueDates: string[];
  doneDueDates: string[];
  missedDueDates: string[];
  pendingTodayDate: string | null;
  restDoneDates: string[];
}

function evaluateHabitWindow(params: {
  habit: HabitInsightInput;
  mode: HabitScheduleMode;
  scheduledSet: Set<Weekday> | null;
  createdDate: string;
  archivedDate: string | null;
  uniqueSet: Set<string>;
  start: string;
  effectiveEnd: string;
  today: string;
  coverageStart: string | null;
  dayStates?: Record<string, InsightsDayState>;
  hasRecordedDays: boolean;
}): WindowHabitEval {
  const {
    habit,
    mode,
    scheduledSet,
    createdDate,
    archivedDate,
    uniqueSet,
    start,
    effectiveEnd,
    today,
    coverageStart,
    dayStates,
    hasRecordedDays,
  } = params;

  if (!hasRecordedDays || start > effectiveEnd) {
    return {
      rate: makeUnknownRate('no_recorded_days'),
      done: null,
      due: null,
      missed: 0,
      pendingToday: 0,
      restDone: 0,
      settledDueDates: [],
      doneDueDates: [],
      missedDueDates: [],
      pendingTodayDate: null,
      restDoneDates: [],
    };
  }

  const dates = enumerateDatesUtc(start, effectiveEnd);

  if (mode === 'scheduled_weekdays' && scheduledSet) {
    const settledDueDates: string[] = [];
    const doneDueDates: string[] = [];
    const missedDueDates: string[] = [];
    const restDoneDates: string[] = [];
    let pendingTodayDate: string | null = null;

    for (const date of dates) {
      const coverageState = resolveCoverageState(date, today, coverageStart, dayStates);
      const classified = classifyHabitDay({
        date,
        today,
        createdDate,
        archived: habit.archived,
        archivedDate,
        mode,
        scheduledSet,
        checked: uniqueSet.has(date),
        coverageState,
      });

      if (classified.state === 'done' && classified.isDueDay) {
        settledDueDates.push(date);
        doneDueDates.push(date);
      } else if (classified.state === 'missed') {
        settledDueDates.push(date);
        missedDueDates.push(date);
      } else if (classified.state === 'pending_today') {
        pendingTodayDate = date;
      } else if (classified.state === 'rest_done') {
        restDoneDates.push(date);
      }
    }

    const zeroReason: HabitRateNullReason =
      habit.archived && archivedDate === null ? 'archived_excluded' : 'no_due_days';
    return {
      rate: makeRate(doneDueDates.length, settledDueDates.length, zeroReason),
      done: doneDueDates.length,
      due: settledDueDates.length,
      missed: missedDueDates.length,
      pendingToday: pendingTodayDate ? 1 : 0,
      restDone: restDoneDates.length,
      settledDueDates,
      doneDueDates,
      missedDueDates,
      pendingTodayDate,
      restDoneDates,
    };
  }

  // weekly_quota 模式（对齐 ARIE-40 3.3 & ARIE-42 computeHabitQuota）
  if (habit.archived) {
    return {
      rate: makeRate(0, 0, 'archived_excluded'),
      done: 0,
      due: 0,
      missed: 0,
      pendingToday: 0,
      restDone: 0,
      settledDueDates: [],
      doneDueDates: [],
      missedDueDates: [],
      pendingTodayDate: null,
      restDoneDates: [],
    };
  }

  let totalExpected = 0;
  let totalDone = 0;
  const doneDueDates: string[] = [];
  const settledDueDates: string[] = [];
  const endMonday = mondayOfUtc(effectiveEnd);

  for (let weekStart = mondayOfUtc(start); weekStart <= endMonday; weekStart = addDaysUtc(weekStart, 7)) {
    const weekEnd = addDaysUtc(weekStart, 6);
    const segStart = maxDate(weekStart, start);
    const segEnd = minDate(weekEnd, effectiveEnd);
    const activeDates = enumerateDatesUtc(segStart, segEnd).filter((d) => {
      if (d < createdDate || d > today) return false;
      return resolveCoverageState(d, today, coverageStart, dayStates) === 'recorded';
    });
    const expected = Math.min(habit.target_days_per_week, activeDates.length);
    if (expected <= 0) continue;

    const weekChecked = activeDates.filter((d) => uniqueSet.has(d));
    const counted = Math.min(weekChecked.length, expected);
    totalExpected += expected;
    totalDone += counted;
    for (const d of activeDates) settledDueDates.push(d);
    for (const d of weekChecked.slice(0, counted)) doneDueDates.push(d);
  }

  const pendingTodayDate =
    dates.includes(today) && !uniqueSet.has(today) && today >= createdDate ? today : null;

  return {
    rate: makeRate(totalDone, totalExpected, 'no_due_days'),
    done: totalDone,
    due: totalExpected,
    missed: 0,
    pendingToday: pendingTodayDate ? 1 : 0,
    restDone: 0,
    settledDueDates,
    doneDueDates,
    missedDueDates: [],
    pendingTodayDate,
    restDoneDates: [],
  };
}

// ---------- 阶段进步 ----------

function buildStageProgress(params: {
  currentRate: HabitInsightRate;
  previousRate: HabitInsightRate | null;
  previousStart: string | null;
  previousEnd: string | null;
  archived: boolean;
  archivedDate: string | null;
  comparisonEligible: boolean;
  comparisonBlockReason: string | null;
  comparisonRule: 'previous_same_weekdays' | 'previous_equal_length_window';
}): HabitStageProgress {
  const {
    currentRate,
    previousRate,
    previousStart,
    previousEnd,
    archived,
    archivedDate,
    comparisonEligible,
    comparisonBlockReason,
    comparisonRule,
  } = params;

  const baseCompareLabel = comparisonRule === 'previous_same_weekdays' ? '较上周同期' : '较上期';

  if (archived && archivedDate === null) {
    return {
      status: 'unavailable',
      delta_pp: null,
      current_rate: currentRate.value,
      previous_rate: null,
      previous_numerator: null,
      previous_denominator: null,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: '已归档，不计入阶段对比',
      unavailable_reason: 'archived_excluded',
    };
  }

  if (!comparisonEligible) {
    return {
      status: 'unavailable',
      delta_pp: null,
      current_rate: currentRate.value,
      previous_rate: previousRate?.value ?? null,
      previous_numerator: previousRate?.numerator ?? null,
      previous_denominator: previousRate?.denominator ?? null,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: comparisonBlockReason || '上期记录不完整，不比较',
      unavailable_reason: 'comparison_ineligible',
    };
  }

  if (currentRate.value === null) {
    const reasonText =
      currentRate.null_reason === 'no_recorded_days'
        ? '当前区间无记录'
        : '本区间无应打卡日';
    return {
      status: 'unavailable',
      delta_pp: null,
      current_rate: null,
      previous_rate: previousRate?.value ?? null,
      previous_numerator: previousRate?.numerator ?? null,
      previous_denominator: previousRate?.denominator ?? null,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: reasonText,
      unavailable_reason: currentRate.null_reason ?? 'no_due_days',
    };
  }

  if (!previousRate || previousRate.value === null) {
    return {
      status: 'unavailable',
      delta_pp: null,
      current_rate: currentRate.value,
      previous_rate: null,
      previous_numerator: previousRate?.numerator ?? null,
      previous_denominator: previousRate?.denominator ?? null,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: '上期无应打卡日，暂不比较',
      unavailable_reason: previousRate?.null_reason ?? 'no_previous_due_days',
    };
  }

  const delta = roundTo(currentRate.value - previousRate.value, 1);
  if (delta > 0) {
    return {
      status: 'improved',
      delta_pp: delta,
      current_rate: currentRate.value,
      previous_rate: previousRate.value,
      previous_numerator: previousRate.numerator,
      previous_denominator: previousRate.denominator,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: `+${delta.toFixed(1)}pp ${baseCompareLabel}`,
    };
  }
  if (delta < 0) {
    return {
      status: 'declined',
      delta_pp: delta,
      current_rate: currentRate.value,
      previous_rate: previousRate.value,
      previous_numerator: previousRate.numerator,
      previous_denominator: previousRate.denominator,
      previous_start: previousStart,
      previous_end: previousEnd,
      summary_text: `${delta.toFixed(1)}pp ${baseCompareLabel}`,
    };
  }
  return {
    status: 'flat',
    delta_pp: 0,
    current_rate: currentRate.value,
    previous_rate: previousRate.value,
    previous_numerator: previousRate.numerator,
    previous_denominator: previousRate.denominator,
    previous_start: previousStart,
    previous_end: previousEnd,
    summary_text: `持平${baseCompareLabel}`,
  };
}

// ---------- 主计算入口 ----------

export function computeHabitInsights(
  habits: readonly HabitInsightInput[],
  query: HabitInsightsQuery,
  options: HabitInsightsComputeOptions = {},
): HabitInsightsResult {
  const offsetMinutes = options.offset_minutes ?? INSIGHTS_OFFSET_MINUTES;
  const today = options.today ?? localDateFromMs(Date.now(), offsetMinutes);
  const spec = resolvePeriodSpec(query, today);
  const coverageStart = options.coverage_start ?? null;
  const dayStates = options.day_states;

  const effectiveDates =
    spec.start <= spec.effective_end ? enumerateDatesUtc(spec.start, spec.effective_end) : [];
  const hasRecordedDays =
    effectiveDates.length > 0 &&
    effectiveDates.some((d) => resolveCoverageState(d, today, coverageStart, dayStates) === 'recorded');

  const prevEffectiveDates =
    spec.previous_start && spec.previous_end
      ? enumerateDatesUtc(spec.previous_start, spec.previous_end)
      : [];
  const prevHasRecordedDays =
    prevEffectiveDates.length > 0 &&
    prevEffectiveDates.some((d) => resolveCoverageState(d, today, coverageStart, dayStates) === 'recorded');

  const comparisonEligible =
    (options.comparison_eligible ?? true) && hasRecordedDays && prevHasRecordedDays;
  const comparisonBlockReason =
    options.comparison_block_reason ??
    (!hasRecordedDays
      ? '当前区间无历史记录'
      : !prevHasRecordedDays
        ? '上期无历史记录，不比较'
        : null);

  // 决定日历窗口（始终对齐到周一~周日整周，方便按星期回看）
  const calMode = query.calendar_mode ?? '14d';
  let calendarEnd = spec.calendar_end;
  let calendarStart: string;
  if (calMode === '28d') {
    calendarEnd = sundayOfUtc(minDate(spec.calendar_end, today));
    calendarStart = mondayOfUtc(addDaysUtc(calendarEnd, -27));
  } else if (calMode === 'period') {
    calendarStart = mondayOfUtc(spec.start);
    calendarEnd = sundayOfUtc(spec.calendar_end);
  } else {
    calendarEnd = sundayOfUtc(minDate(spec.calendar_end, today));
    calendarStart = mondayOfUtc(addDaysUtc(calendarEnd, -13));
  }
  const calendarDates = enumerateDatesUtc(calendarStart, calendarEnd);

  const sortedHabits = [...habits].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );

  let usedQuotaFallback = false;
  let hasArchivedWithoutDate = false;
  let totalActiveDone = 0;
  let totalActiveDue = 0;
  let prevTotalActiveDone = 0;
  let prevTotalActiveDue = 0;
  let activeHabitsCount = 0;
  let archivedHabitsCount = 0;
  let pendingTodayCount = 0;
  let missedTotalInWindow = 0;
  let uniqueCheckinsTotalInWindow = 0;
  let dedupedDuplicatesTotalInWindow = 0;
  let bestCurrentStreak: HabitStreakHighlight | null = null;
  let bestLongestStreak: HabitStreakHighlight | null = null;

  const items: HabitInsightItem[] = sortedHabits.map((habit) => {
    const scheduledWeekdays = normalizeScheduledWeekdays(habit.scheduled_weekdays);
    const mode: HabitScheduleMode = scheduledWeekdays ? 'scheduled_weekdays' : 'weekly_quota';
    const scheduledSet = scheduledWeekdays ? new Set<Weekday>(scheduledWeekdays) : null;
    if (mode === 'weekly_quota') usedQuotaFallback = true;

    const createdDate = parseDateOrIsoToLocalYmd(habit.created_at, offsetMinutes) ?? spec.start;
    const archivedDate = parseDateOrIsoToLocalYmd(habit.archived_at, offsetMinutes);
    if (habit.archived) {
      archivedHabitsCount += 1;
      if (archivedDate === null) hasArchivedWithoutDate = true;
    } else {
      activeHabitsCount += 1;
    }

    const deduped = dedupeCheckins(habit.checkins, today);

    const curEval = evaluateHabitWindow({
      habit,
      mode,
      scheduledSet,
      createdDate,
      archivedDate,
      uniqueSet: deduped.uniqueSet,
      start: spec.start,
      effectiveEnd: spec.effective_end,
      today,
      coverageStart,
      dayStates,
      hasRecordedDays,
    });

    const prevEval =
      spec.previous_start && spec.previous_end
        ? evaluateHabitWindow({
            habit,
            mode,
            scheduledSet,
            createdDate,
            archivedDate,
            uniqueSet: deduped.uniqueSet,
            start: spec.previous_start,
            effectiveEnd: spec.previous_end,
            today,
            coverageStart,
            dayStates,
            hasRecordedDays: prevHasRecordedDays,
          })
        : null;

    const streak =
      mode === 'scheduled_weekdays' && scheduledSet
        ? computeScheduledStreaks({
            scheduledSet,
            uniqueSet: deduped.uniqueSet,
            sortedDates: deduped.sortedDates,
            createdDate,
            archived: habit.archived,
            archivedDate,
            today,
          })
        : computeQuotaStreaks({
            targetDaysPerWeek: habit.target_days_per_week,
            uniqueSet: deduped.uniqueSet,
            sortedDates: deduped.sortedDates,
            createdDate,
            archived: habit.archived,
            today,
            coverageStart,
            dayStates,
          });

    const stageProgress = buildStageProgress({
      currentRate: curEval.rate,
      previousRate: prevEval?.rate ?? null,
      previousStart: spec.previous_start,
      previousEnd: spec.previous_end,
      archived: habit.archived,
      archivedDate,
      comparisonEligible,
      comparisonBlockReason,
      comparisonRule: spec.comparison_rule,
    });

    // 窗口内去重后打卡数 & 剔除的重复打卡数
    let uniqueInWindow = 0;
    let duplicatesInWindow = 0;
    const duplicateDates: Array<{ date: string; raw_count: number; deduped_count: number }> = [];
    for (const date of effectiveDates) {
      const rawCount = deduped.rawCountByDate.get(date) ?? 0;
      if (rawCount >= 1) uniqueInWindow += 1;
      if (rawCount > 1) {
        const extra = rawCount - 1;
        duplicatesInWindow += extra;
        duplicateDates.push({ date, raw_count: rawCount, deduped_count: extra });
      }
    }

    // 汇总活跃习惯（已归档习惯不参与当期整体完成率分母，但保留原始打卡统计与历史最长纪录）
    uniqueCheckinsTotalInWindow += uniqueInWindow;
    dedupedDuplicatesTotalInWindow += duplicatesInWindow;
    if (!habit.archived) {
      if (curEval.done !== null && curEval.due !== null) {
        totalActiveDone += curEval.done;
        totalActiveDue += curEval.due;
      }
      if (prevEval && prevEval.done !== null && prevEval.due !== null) {
        prevTotalActiveDone += prevEval.done;
        prevTotalActiveDue += prevEval.due;
      }
      pendingTodayCount += curEval.pendingToday;
      missedTotalInWindow += curEval.missed;

      if (
        streak.current > 0 &&
        (!bestCurrentStreak || streak.current > bestCurrentStreak.value)
      ) {
        bestCurrentStreak = {
          habit_id: habit.id,
          habit_name: habit.name,
          value: streak.current,
          unit: streak.unit,
          start: streak.current_start,
          end: streak.current_end,
          archived: false,
        };
      }
    }

    if (
      streak.longest > 0 &&
      (!bestLongestStreak || streak.longest > bestLongestStreak.value)
    ) {
      bestLongestStreak = {
        habit_id: habit.id,
        habit_name: habit.name,
        value: streak.longest,
        unit: streak.unit,
        start: streak.longest_start,
        end: streak.longest_end,
        archived: habit.archived,
      };
    }

    // 日历构建
    const calendar: HabitCalendarCell[] = calendarDates.map((date) => {
      const rawCount = deduped.rawCountByDate.get(date) ?? 0;
      const checked = rawCount >= 1;
      const duplicateDeduped = Math.max(0, rawCount - 1);
      const coverageState = resolveCoverageState(date, today, coverageStart, dayStates);
      const classified = classifyHabitDay({
        date,
        today,
        createdDate,
        archived: habit.archived,
        archivedDate,
        mode,
        scheduledSet,
        checked,
        coverageState,
      });
      const weekday = weekdayOfUtc(date);
      const note =
        duplicateDeduped > 0
          ? `${classified.note}（检测到同日 ${rawCount} 条打卡，已自动去重为 1 次）`
          : classified.note;

      return {
        date,
        weekday,
        weekday_label: WEEKDAY_SHORT[weekday],
        state: classified.state,
        checked,
        raw_checkin_count: rawCount,
        duplicate_deduped: duplicateDeduped,
        is_due_day: classified.isDueDay,
        is_today: date === today,
        in_selected_period: date >= spec.start && date <= spec.calendar_end,
        note,
      };
    });

    const scheduleLabel = formatScheduleLabel(
      mode,
      scheduledWeekdays,
      habit.target_days_per_week,
      habit.archived,
    );

    const formula = !hasRecordedDays
      ? '当前窗口无已记录日，结果记为未知（不补零）'
      : habit.archived && archivedDate === null
        ? '已归档习惯不参与当前应打卡分母，完整保留历史打卡与最长纪录'
        : mode === 'scheduled_weekdays'
          ? curEval.due === 0
            ? curEval.pendingToday > 0
              ? '本区间仅含今日未截止应打卡日，暂不计算完成率'
              : '本区间无已结算应打卡日，不显示虚假百分比'
            : `完成率 = 已完成应打卡日(${curEval.done}) / 已结算应打卡日(${curEval.due}) = ${curEval.rate.value}%${curEval.pendingToday > 0 ? '（今日待打卡暂未计入分母）' : ''}`
          : curEval.due === 0
            ? '本区间无有效配额分母，不显示虚假百分比'
            : `配额完成率 = 计入配额(${curEval.done}) / 周目标配额(${curEval.due}) = ${curEval.rate.value}%`;

    const audit: HabitAuditBreakdown = {
      formula,
      window_start: spec.start,
      window_effective_end: spec.effective_end,
      settled_due_dates: curEval.settledDueDates,
      done_due_dates: curEval.doneDueDates,
      missed_due_dates: curEval.missedDueDates,
      pending_today_date: curEval.pendingTodayDate,
      rest_done_dates: curEval.restDoneDates,
      duplicate_dates: duplicateDates,
      archived_note: habit.archived
        ? archivedDate
          ? `已于 ${archivedDate} 归档；归档前历史应打卡与最长纪录均保留可复算`
          : '已归档（当前库无归档时间字段，不计入当期完成率，保留历史打卡与最长纪录）'
        : null,
    };

    return {
      id: habit.id,
      name: habit.name,
      icon: habit.icon ?? '',
      color: habit.color || '#0F766E',
      archived: habit.archived,
      archived_date: archivedDate,
      created_date: createdDate,
      mode,
      scheduled_weekdays: scheduledWeekdays,
      target_days_per_week: habit.target_days_per_week,
      schedule_label: scheduleLabel,
      rate: curEval.rate,
      done_in_window: curEval.done,
      due_in_window: curEval.due,
      missed_in_window: curEval.missed,
      pending_today_in_window: curEval.pendingToday,
      rest_done_in_window: curEval.restDone,
      unique_checkins_in_window: uniqueInWindow,
      deduped_duplicates_in_window: duplicatesInWindow,
      deduped_duplicates_total: deduped.totalDuplicates,
      streak,
      stage_progress: stageProgress,
      calendar_start: calendarStart,
      calendar_end: calendarEnd,
      calendar,
      audit,
    };
  });

  const overallRate = !hasRecordedDays
    ? makeUnknownRate('no_recorded_days')
    : makeRate(totalActiveDone, totalActiveDue, 'no_due_days');

  const prevOverallRate =
    spec.previous_start && spec.previous_end
      ? !prevHasRecordedDays
        ? makeUnknownRate('no_recorded_days')
        : makeRate(prevTotalActiveDone, prevTotalActiveDue, 'no_due_days')
      : null;

  const overallStageProgress = buildStageProgress({
    currentRate: overallRate,
    previousRate: prevOverallRate,
    previousStart: spec.previous_start,
    previousEnd: spec.previous_end,
    archived: false,
    archivedDate: null,
    comparisonEligible,
    comparisonBlockReason,
    comparisonRule: spec.comparison_rule,
  });

  const schemaNotices: string[] = [];
  if (usedQuotaFallback) {
    schemaNotices.push(
      '部分或全部习惯来自当前每周目标天数配额（target_days_per_week），尚未配置具体星期计划；已按 ARIE-40 自然周配额口径计算，历史按当前目标回溯。',
    );
  }
  if (hasArchivedWithoutDate) {
    schemaNotices.push(
      '已归档习惯在现有表结构中缺少归档日期（archived_at），不计入当期达成率分母，完整保留历史打卡与最长纪录。',
    );
  }
  if (dedupedDuplicatesTotalInWindow > 0) {
    schemaNotices.push(
      `本区间检测到 ${dedupedDuplicatesTotalInWindow} 条同日重复打卡记录，已按 (习惯, 日期) 去重仅计 1 次。`,
    );
  }

  return {
    meta: {
      today,
      timezone: INSIGHTS_TIMEZONE,
      offset_minutes: offsetMinutes,
      period_key: spec.key,
      period_label: spec.label,
      window_start: spec.start,
      window_effective_end: spec.effective_end,
      window_calendar_end: spec.calendar_end,
      previous_start: spec.previous_start,
      previous_end: spec.previous_end,
      comparison_rule: spec.comparison_rule,
      period_status: spec.status,
      has_recorded_days: hasRecordedDays,
    },
    summary: {
      overall_rate: overallRate,
      stage_progress: overallStageProgress,
      active_habits_count: activeHabitsCount,
      archived_habits_count: archivedHabitsCount,
      pending_today_count: pendingTodayCount,
      missed_total_in_window: missedTotalInWindow,
      unique_checkins_in_window: uniqueCheckinsTotalInWindow,
      deduped_duplicates_in_window: dedupedDuplicatesTotalInWindow,
      best_current_streak: bestCurrentStreak,
      best_longest_streak: bestLongestStreak,
    },
    schema_notices: schemaNotices,
    items,
  };
}
