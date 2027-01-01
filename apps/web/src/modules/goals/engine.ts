import type {
  DecompositionDraftTask,
  Goal,
  GoalDecompositionDraft,
  GoalInsightsRate,
  GoalPeriodType,
  GoalPriority,
  GoalProgressNullReason,
  GoalStatus,
  ReplanApplyInput,
  ReplanChange,
  ReplanPreviewResponse,
  ReplanTrigger,
  WeeklyPlan,
  WeeklyPlanAllocation,
  WeeklyPlanApplyInput,
  WeeklyPlanDailyFocus,
  WeeklyPlanDayCapacity,
  WeeklyPlanFixedEvent,
  WeeklyPlanStatus,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- 标签 ----------

export const GOAL_PERIOD_LABELS: Record<GoalPeriodType, string> = {
  year: '年度',
  quarter: '季度',
  month: '月度',
  custom: '自定义',
};

export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  archived: '已归档',
};

export const GOAL_PRIORITY_LABELS: Record<GoalPriority, string> = {
  high: '高优先级',
  medium: '中优先级',
  low: '低优先级',
};

export const GOAL_PRIORITY_SHORT: Record<GoalPriority, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

export const GOAL_NULL_REASON_LABELS: Record<GoalProgressNullReason, string> = {
  no_linked_tasks: '暂无关联任务，无法按完成率计算',
  custom_target_missing: '尚未填写目标值',
};

export const REPLAN_TRIGGER_LABELS: Record<ReplanTrigger, string> = {
  urgent_insert: '紧急插入',
  timeout: '任务超时未完成',
  early_completion: '提前完成',
  consecutive_delay: '连续延期',
  week_unreachable: '本周目标不可达',
};

export const REPLAN_TRIGGER_HINTS: Record<ReplanTrigger, string> = {
  urgent_insert: '选择需要紧急插入的已有任务，预览本周排程调整。',
  timeout: '选择已超时未完成的任务，预览释放或顺延安排。',
  early_completion: '选择提前完成的任务，释放后续占用并查看下一步建议。',
  consecutive_delay: '选择连续延期的任务，预览重排或延期方案。',
  week_unreachable: '本周剩余容量不足以完成既定重点时，预览减负或延期方案。',
};

export const REPLAN_TRIGGER_NEEDS_TASK: Record<ReplanTrigger, boolean> = {
  urgent_insert: true,
  timeout: true,
  early_completion: true,
  consecutive_delay: true,
  week_unreachable: false,
};

const REPLAN_ACTION_LABELS: Record<ReplanChange['action'], string> = {
  schedule: '新排入',
  move: '改期/改时',
  release: '释放时段',
  defer: '延期',
  keep: '保持不变',
};

const WEEKLY_PLAN_STATUS_LABELS: Record<WeeklyPlanStatus, string> = {
  preview: '预览草稿',
  confirmed: '已确认',
  superseded: '已被新版本替代',
};

export function formatGoalStatus(status: GoalStatus): string {
  return GOAL_STATUS_LABELS[status];
}

export function formatWeeklyPlanStatus(status: WeeklyPlanStatus): string {
  return WEEKLY_PLAN_STATUS_LABELS[status];
}

export function formatReplanAction(action: ReplanChange['action']): string {
  return REPLAN_ACTION_LABELS[action];
}

// ---------- 日期 ----------

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseYmd(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split('-').map(Number) as [number, number, number];
  return [y, m, d];
}

function utcDayNumber(dateStr: string): number {
  const [y, m, d] = parseYmd(dateStr);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  dt.setUTCHours(0, 0, 0, 0);
  return Math.round(dt.getTime() / DAY_MS);
}

function daysInclusive(start: string, end: string): number {
  return utcDayNumber(end) - utcDayNumber(start) + 1;
}

function formatYmd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isValidYmd(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = parseYmd(dateStr);
  if (y < 1970 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  return d <= lastDayOfMonth(y, m);
}

export function isMondayDate(dateStr: string): boolean {
  return new Date(utcDayNumber(dateStr) * DAY_MS).getUTCDay() === 1;
}

export function getMondayOf(dateStr: string): string {
  const dt = new Date(utcDayNumber(dateStr) * DAY_MS);
  const day = dt.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  return formatYmdFromDayNumber(utcDayNumber(dateStr) + offset);
}

export function getSundayOf(monday: string): string {
  return formatYmdFromDayNumber(utcDayNumber(monday) + 6);
}

export function addYmdDays(dateStr: string, delta: number): string {
  return formatYmdFromDayNumber(utcDayNumber(dateStr) + delta);
}

function formatYmdFromDayNumber(dayNumber: number): string {
  const dt = new Date(dayNumber * DAY_MS);
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function getWeekDateList(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addYmdDays(monday, i));
}

/** 业务日期统一按后端约定 UTC+8 计算，避免非东八区跨日时段生成错误默认周/周期。 */
export const BUSINESS_UTC_OFFSET_MINUTES = 480;

export function getBusinessToday(nowMs: number = Date.now()): string {
  const shifted = new Date(nowMs + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
  return formatYmd(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/** 业务当前分钟数（UTC+8，00:00 起算），与后端 assertFutureSlot 的 minutesNow 对齐。 */
export function getBusinessNowMinutes(nowMs: number = Date.now()): number {
  const shifted = new Date(nowMs + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

// ---------- 目标周期 ----------

export interface GoalPeriodResolution {
  ok: boolean;
  period_start: string;
  period_end: string;
  error: string | null;
}

/**
 * 与 ARIE-75 契约 resolveGoalPeriod 保持同一规则：
 * year 必须 01-01；quarter 必须季度首日；month 必须当月 1 日；custom 必填结束日期且跨度 <= 3660 天。
 */
export function resolveGoalPeriod(input: {
  period_type: GoalPeriodType;
  period_start: string;
  period_end?: string | null;
}): GoalPeriodResolution {
  const { period_type, period_start } = input;
  const providedEnd = input.period_end?.trim() ? input.period_end : null;
  if (!isValidYmd(period_start)) {
    return { ok: false, period_start, period_end: '', error: '开始日期格式需为 YYYY-MM-DD' };
  }
  if (providedEnd !== null && !isValidYmd(providedEnd)) {
    return { ok: false, period_start, period_end: '', error: '结束日期格式需为 YYYY-MM-DD' };
  }
  const [y, m, d] = parseYmd(period_start);

  if (period_type === 'custom') {
    if (!providedEnd) {
      return { ok: false, period_start, period_end: '', error: '自定义周期需要提供结束日期' };
    }
    if (providedEnd < period_start) {
      return {
        ok: false,
        period_start,
        period_end: providedEnd,
        error: '周期结束日期不能早于开始日期',
      };
    }
    if (daysInclusive(period_start, providedEnd) > 3660) {
      return { ok: false, period_start, period_end: providedEnd, error: '自定义周期最长 3660 天' };
    }
    return { ok: true, period_start, period_end: providedEnd, error: null };
  }

  if (period_type === 'year') {
    if (m !== 1 || d !== 1) {
      return {
        ok: false,
        period_start,
        period_end: '',
        error: '年度目标开始日期必须为 YYYY-01-01',
      };
    }
    const expectedEnd = formatYmd(y, 12, 31);
    if (providedEnd !== null && providedEnd !== expectedEnd) {
      return {
        ok: false,
        period_start,
        period_end: expectedEnd,
        error: `年度目标结束日期必须为 ${expectedEnd}`,
      };
    }
    return { ok: true, period_start, period_end: expectedEnd, error: null };
  }

  if (period_type === 'quarter') {
    if (d !== 1 || m % 3 !== 1) {
      return {
        ok: false,
        period_start,
        period_end: '',
        error: '季度目标开始日期必须为季度首日（1/4/7/10 月 1 日）',
      };
    }
    const endMonth = m + 2;
    const expectedEnd = formatYmd(y, endMonth, lastDayOfMonth(y, endMonth));
    if (providedEnd !== null && providedEnd !== expectedEnd) {
      return {
        ok: false,
        period_start,
        period_end: expectedEnd,
        error: `季度目标结束日期必须为 ${expectedEnd}`,
      };
    }
    return { ok: true, period_start, period_end: expectedEnd, error: null };
  }

  if (d !== 1) {
    return {
      ok: false,
      period_start,
      period_end: '',
      error: '月度目标开始日期必须为当月 1 日',
    };
  }
  const expectedEnd = formatYmd(y, m, lastDayOfMonth(y, m));
  if (providedEnd !== null && providedEnd !== expectedEnd) {
    return {
      ok: false,
      period_start,
      period_end: expectedEnd,
      error: `月度目标结束日期必须为 ${expectedEnd}`,
    };
  }
  return { ok: true, period_start, period_end: expectedEnd, error: null };
}

export function validateDeadlineInPeriod(input: {
  period_start: string;
  period_end: string;
  deadline?: string | null;
}): string | null {
  const deadline = input.deadline?.trim() ? input.deadline : null;
  if (!deadline) return null;
  if (!isValidYmd(deadline)) return '截止日期格式需为 YYYY-MM-DD';
  if (deadline < input.period_start || deadline > input.period_end) {
    return '截止日期必须位于目标周期内';
  }
  return null;
}

export interface PeriodPreset {
  type: GoalPeriodType;
  label: string;
  start: string;
  end: string;
}

/** 以给定日期所在自然年/季/月生成默认周期，供新建目标与自然语言拆解复用 */
export function buildPeriodPresets(today: string): PeriodPreset[] {
  const [y, m] = parseYmd(today);
  const quarterStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
  const quarterEndMonth = quarterStartMonth + 2;
  return [
    {
      type: 'year',
      label: `${y} 年度`,
      start: formatYmd(y, 1, 1),
      end: formatYmd(y, 12, 31),
    },
    {
      type: 'quarter',
      label: `${y} Q${Math.floor((m - 1) / 3) + 1}`,
      start: formatYmd(y, quarterStartMonth, 1),
      end: formatYmd(y, quarterEndMonth, lastDayOfMonth(y, quarterEndMonth)),
    },
    {
      type: 'month',
      label: `${y} 年 ${m} 月`,
      start: formatYmd(y, m, 1),
      end: formatYmd(y, m, lastDayOfMonth(y, m)),
    },
    {
      type: 'custom',
      label: '自定义区间',
      start: today,
      end: addYmdDays(today, 29),
    },
  ];
}

// ---------- 目标进度展示 ----------

export function formatGoalProgress(goal: Pick<
  Goal,
  'progress_mode' | 'progress_percent' | 'progress_null_reason' | 'custom_value' | 'custom_target' | 'custom_unit'
>): { percent: number | null; text: string; nullReasonText: string | null } {
  if (goal.progress_mode === 'custom_value') {
    const unit = goal.custom_unit || '';
    const value = goal.custom_value ?? 0;
    const target = goal.custom_target ?? 0;
    if (goal.progress_null_reason) {
      return {
        percent: null,
        text: target > 0 ? `${value} / ${target}${unit}` : '未设置目标值',
        nullReasonText: GOAL_NULL_REASON_LABELS[goal.progress_null_reason],
      };
    }
    const percent = goal.progress_percent;
    return {
      percent,
      text: `${value} / ${target}${unit}${percent === null ? '' : ` · ${percent}%`}`,
      nullReasonText: null,
    };
  }
  if (goal.progress_null_reason) {
    return {
      percent: null,
      text: '—',
      nullReasonText: GOAL_NULL_REASON_LABELS[goal.progress_null_reason],
    };
  }
  const percent = goal.progress_percent;
  return {
    percent,
    text: percent === null ? '—' : `${percent}%`,
    nullReasonText: null,
  };
}

export function clampPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export interface WeeklyGoalOverview {
  items: Goal[];
  averagePercent: number | null;
  totalInvestedMinutes: number;
  milestonesDone: number;
  milestonesTotal: number;
}

/** 今日/本周进展：取与本周有交集且仍在推进（active / paused）的目标 */
export function computeWeeklyGoalOverview(
  goals: readonly Goal[],
  weekStart: string,
  weekEnd: string = getSundayOf(weekStart),
): WeeklyGoalOverview {
  const items = goals
    .filter(
      (g) =>
        (g.status === 'active' || g.status === 'paused') &&
        g.period_start <= weekEnd &&
        g.effective_deadline >= weekStart,
    )
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));

  const percentValues = items
    .map((g) => g.progress_percent)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const averagePercent =
    percentValues.length > 0
      ? Math.round(percentValues.reduce((sum, v) => sum + v, 0) / percentValues.length)
      : null;

  return {
    items,
    averagePercent,
    totalInvestedMinutes: items.reduce((sum, g) => sum + g.invested_minutes, 0),
    milestonesDone: items.reduce((sum, g) => sum + g.linked_milestones.done, 0),
    milestonesTotal: items.reduce((sum, g) => sum + g.linked_milestones.total, 0),
  };
}

export function priorityRank(priority: GoalPriority): number {
  return priority === 'high' ? 0 : priority === 'medium' ? 1 : 2;
}

// ---------- 周规划本地编辑 ----------

export function parseTimeToMinutes(hhmm: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function formatMinutesAsTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

export function formatDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—';
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const hours = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${hours}h` : `${hours}h${rest}m`;
}

export function cloneAllocations(plan: Pick<WeeklyPlan, 'allocations'>): WeeklyPlanAllocation[] {
  return plan.allocations.map((a) => ({ ...a }));
}

export interface AllocationEditResult {
  ok: boolean;
  allocations: WeeklyPlanAllocation[];
  error: string | null;
}

export interface AllocationEditOptions {
  today: string;
  weekStart: string;
  weekEnd: string;
  /** 当天已开始的时段（UTC+8 当前分钟数）不可再安排，未提供时仅按日期校验。 */
  nowMinutes?: number;
  fixedEvents?: readonly WeeklyPlanFixedEvent[];
}

export function focusTaskIdsForDate(
  allocations: readonly WeeklyPlanAllocation[],
  date: string,
): string[] {
  const ids = allocations
    .filter((a) => a.date === date && a.is_focus)
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
    .map((a) => a.task_id);
  return Array.from(new Set(ids));
}

function focusLimitError(
  allocations: readonly WeeklyPlanAllocation[],
  target: WeeklyPlanAllocation,
): string | null {
  if (!target.is_focus) return null;
  const ids = new Set(
    allocations
      .filter(
        (a) =>
          a.date === target.date &&
          a.is_focus &&
          a.allocation_id !== target.allocation_id,
      )
      .map((a) => a.task_id),
  );
  ids.add(target.task_id);
  if (ids.size > 3) {
    return `${target.date} 最多选择 3 个重点任务，请先取消其他重点后再调整`;
  }
  return null;
}

/** 摘要里的 fixed_events 同时包含已排任务日程（fixed=false），只有全天或非任务日程才在展示层标为固定日程。 */
export function isFixedEventBlocking(ev: WeeklyPlanFixedEvent): boolean {
  return ev.fixed !== false;
}

/**
 * 冲突校验覆盖预览 fixed_events 中的全部事件（固定日程 + 已有任务日程）：
 * 服务端 apply 会与当日全部现有 events 判重叠，仅排除 fixed=false 会让前端放行、确认后才 409。
 */
export function findFixedEventOverlap(
  fixedEvents: readonly WeeklyPlanFixedEvent[] | undefined,
  date: string,
  startTime: string,
  endTime: string,
): WeeklyPlanFixedEvent | null {
  if (!fixedEvents || fixedEvents.length === 0) return null;
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);
  if (start === null || end === null || end <= start) return null;
  for (const ev of fixedEvents) {
    if (ev.date !== date) continue;
    if (ev.all_day || !ev.start_time || !ev.end_time) return ev;
    const evStart = parseTimeToMinutes(ev.start_time);
    const evEnd = parseTimeToMinutes(ev.end_time);
    if (evStart === null || evEnd === null) return ev;
    if (start < evEnd && evStart < end) return ev;
  }
  return null;
}

export function describeFixedEventConflict(ev: WeeklyPlanFixedEvent): string {
  const range = ev.all_day || !ev.start_time || !ev.end_time ? '全天' : `${ev.start_time}-${ev.end_time}`;
  const label = isFixedEventBlocking(ev) ? '固定日程' : '已有日程';
  return `${label}「${ev.title}」（${ev.date} ${range}）`;
}

export function moveAllocationToDate(
  allocations: readonly WeeklyPlanAllocation[],
  allocationId: string,
  targetDate: string,
  options: AllocationEditOptions,
): AllocationEditResult {
  const next = allocations.map((a) => ({ ...a, date: a.date }));
  const target = next.find((a) => a.allocation_id === allocationId);
  if (!target) {
    return { ok: false, allocations: next, error: '未找到要移动的排程项' };
  }
  if (targetDate < options.weekStart || targetDate > options.weekEnd) {
    return { ok: false, allocations: next, error: '只能移动到本周范围内' };
  }
  if (targetDate < options.today) {
    return { ok: false, allocations: next, error: '不能移动到已过去的日期' };
  }
  if (target.date < options.today && target.date !== targetDate) {
    return { ok: false, allocations: next, error: '已过去的排程不可修改' };
  }
  if (target.date === targetDate) {
    return { ok: true, allocations: next, error: null };
  }
  if (targetDate === options.today && options.nowMinutes !== undefined) {
    const targetStart = parseTimeToMinutes(target.start_time);
    if (targetStart !== null && targetStart < options.nowMinutes) {
      return {
        ok: false,
        allocations: allocations.map((a) => ({ ...a })),
        error: `不能移动到已开始的时段（当前 ${formatMinutesAsTime(options.nowMinutes)}）`,
      };
    }
  }
  target.date = targetDate;
  const focusError = focusLimitError(next, target);
  if (focusError) {
    return { ok: false, allocations: allocations.map((a) => ({ ...a })), error: focusError };
  }
  const fixedConflict = findFixedEventOverlap(
    options.fixedEvents,
    target.date,
    target.start_time,
    target.end_time,
  );
  if (fixedConflict) {
    return {
      ok: false,
      allocations: allocations.map((a) => ({ ...a })),
      error: `目标时段与${describeFixedEventConflict(fixedConflict)}冲突，无法移动到该日期`,
    };
  }
  const conflict = findOverlap(next, target);
  if (conflict) {
    return {
      ok: false,
      allocations: allocations.map((a) => ({ ...a })),
      error: `目标时段与「${conflict.title}」重叠（${conflict.start_time}-${conflict.end_time}）`,
    };
  }
  return { ok: true, allocations: next, error: null };
}

export function updateAllocationTime(
  allocations: readonly WeeklyPlanAllocation[],
  allocationId: string,
  date: string,
  startTime: string,
  endTime: string,
  options: AllocationEditOptions & { workStart?: string; workEnd?: string },
): AllocationEditResult {
  const next = allocations.map((a) => ({ ...a }));
  const target = next.find((a) => a.allocation_id === allocationId);
  if (!target) {
    return { ok: false, allocations: next, error: '未找到要调整的排程项' };
  }
  if (date < options.weekStart || date > options.weekEnd) {
    return { ok: false, allocations: next, error: '只能调整到本周范围内' };
  }
  if (date < options.today) {
    return { ok: false, allocations: next, error: '不能调整到已过去的日期' };
  }
  if (target.date < options.today) {
    return { ok: false, allocations: next, error: '已过去的排程不可修改' };
  }
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);
  if (start === null || end === null) {
    return { ok: false, allocations: next, error: '时间格式需为 HH:mm' };
  }
  if (end <= start) {
    return { ok: false, allocations: next, error: '结束时间必须晚于开始时间' };
  }
  if (date === options.today && options.nowMinutes !== undefined && start < options.nowMinutes) {
    return {
      ok: false,
      allocations: allocations.map((a) => ({ ...a })),
      error: `不能安排到今天已开始的时段（当前 ${formatMinutesAsTime(options.nowMinutes)}）`,
    };
  }
  if (options.workStart && options.workEnd) {
    const ws = parseTimeToMinutes(options.workStart);
    const we = parseTimeToMinutes(options.workEnd);
    if (ws !== null && we !== null && (start < ws || end > we)) {
      return {
        ok: false,
        allocations: allocations.map((a) => ({ ...a })),
        error: `时间需在每日可工作时段 ${options.workStart}-${options.workEnd} 内`,
      };
    }
  }
  target.date = date;
  target.start_time = startTime;
  target.end_time = endTime;
  target.minutes = end - start;
  const focusError = focusLimitError(next, target);
  if (focusError) {
    return { ok: false, allocations: allocations.map((a) => ({ ...a })), error: focusError };
  }
  const fixedConflict = findFixedEventOverlap(options.fixedEvents, target.date, startTime, endTime);
  if (fixedConflict) {
    return {
      ok: false,
      allocations: allocations.map((a) => ({ ...a })),
      error: `与${describeFixedEventConflict(fixedConflict)}时段重叠`,
    };
  }
  const conflict = findOverlap(next, target);
  if (conflict) {
    return {
      ok: false,
      allocations: allocations.map((a) => ({ ...a })),
      error: `与「${conflict.title}」时段重叠（${conflict.start_time}-${conflict.end_time}）`,
    };
  }
  return { ok: true, allocations: next, error: null };
}

export function findOverlap(
  allocations: readonly WeeklyPlanAllocation[],
  target: WeeklyPlanAllocation,
): WeeklyPlanAllocation | null {
  const start = parseTimeToMinutes(target.start_time);
  const end = parseTimeToMinutes(target.end_time);
  if (start === null || end === null) return null;
  for (const other of allocations) {
    if (other.allocation_id === target.allocation_id) continue;
    if (other.date !== target.date) continue;
    const oStart = parseTimeToMinutes(other.start_time);
    const oEnd = parseTimeToMinutes(other.end_time);
    if (oStart === null || oEnd === null) continue;
    if (start < oEnd && oStart < end) return other;
  }
  return null;
}

export interface DayLoad {
  date: string;
  capacity: WeeklyPlanDayCapacity | null;
  allocatedMinutes: number;
  fixedMinutes: number;
  allocatableMinutes: number;
  overMinutes: number;
  isPast: boolean;
  allocations: WeeklyPlanAllocation[];
}

export function computeDayLoads(
  plan: Pick<WeeklyPlan, 'summary'>,
  allocations: readonly WeeklyPlanAllocation[],
  weekDateList: readonly string[],
): DayLoad[] {
  const capacityMap = new Map(plan.summary.daily_capacity.map((c) => [c.date, c]));
  return weekDateList.map((date) => {
    const capacity = capacityMap.get(date) ?? null;
    const dayAllocations = allocations
      .filter((a) => a.date === date)
      .sort((a, b) => (a.start_time < b.start_time ? -1 : a.start_time > b.start_time ? 1 : 0));
    const allocatedMinutes = dayAllocations.reduce((sum, a) => sum + a.minutes, 0);
    const allocatable = capacity?.allocatable_minutes ?? 0;
    return {
      date,
      capacity,
      allocatedMinutes,
      fixedMinutes: capacity?.fixed_minutes ?? 0,
      allocatableMinutes: allocatable,
      overMinutes: Math.max(0, allocatedMinutes - allocatable),
      isPast: capacity?.is_past ?? false,
      allocations: dayAllocations,
    };
  });
}

export interface WeeklyEditValidation {
  errors: string[];
  warnings: string[];
  overload: boolean;
}

export function validateWeeklyPlanEdits(
  plan: WeeklyPlan,
  allocations: readonly WeeklyPlanAllocation[],
  dailyFocus: readonly WeeklyPlanDailyFocus[],
  today: string,
  nowMinutes?: number,
): WeeklyEditValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const weekDates = getWeekDateList(plan.week_start);
  const weekStart = weekDates[0]!;
  const weekEnd = weekDates[6]!;
  const capacityMap = new Map(plan.summary.daily_capacity.map((c) => [c.date, c]));

  if (plan.allocations.length > 0 && allocations.length === 0) {
    errors.push('已移除全部排程：至少保留 1 项排程后再确认应用；关闭弹窗不会写入任何日程');
  }

  const pairKeys = new Set<string>();
  const sorted = [...allocations].sort((a, b) =>
    a.date === b.date ? a.start_time.localeCompare(b.start_time) : a.date.localeCompare(b.date),
  );

  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i]!;
    if (a.date < weekStart || a.date > weekEnd) {
      errors.push(`「${a.title}」的日期 ${a.date} 不在本周范围内`);
      continue;
    }
    if (a.date < today) {
      errors.push(`无法修改已过去日期 ${a.date} 的排程`);
    }
    const pairKey = `${a.task_id}|${a.date}`;
    if (pairKeys.has(pairKey)) {
      errors.push(`同一任务在 ${a.date} 被安排了多次：「${a.title}」`);
    }
    pairKeys.add(pairKey);

    const start = parseTimeToMinutes(a.start_time);
    const end = parseTimeToMinutes(a.end_time);
    if (start === null || end === null || end <= start) {
      errors.push(`「${a.title}」${a.date} 的时间范围无效（${a.start_time}-${a.end_time}）`);
      continue;
    }
    if (nowMinutes !== undefined && a.date === today && start < nowMinutes) {
      errors.push(
        `「${a.title}」安排在今天已开始的时段（${a.start_time}），请调整到 ${formatMinutesAsTime(nowMinutes)} 之后`,
      );
    }
    const fixedConflict = findFixedEventOverlap(
      plan.summary.fixed_events,
      a.date,
      a.start_time,
      a.end_time,
    );
    if (fixedConflict) {
      errors.push(`「${a.title}」与${describeFixedEventConflict(fixedConflict)}时间冲突`);
    }
    const cap = capacityMap.get(a.date);
    if (cap) {
      const workStart = parseTimeToMinutes(cap.work_start);
      const workEnd = parseTimeToMinutes(cap.work_end);
      if (workStart !== null && workEnd !== null && (start < workStart || end > workEnd)) {
        errors.push(
          `「${a.title}」${a.date} 超出可工作时段 ${cap.work_start}-${cap.work_end}`,
        );
      }
    }
    const next = sorted[i + 1];
    if (next && next.date === a.date) {
      const nextStart = parseTimeToMinutes(next.start_time);
      if (nextStart !== null && nextStart < end) {
        errors.push(`「${a.title}」与「${next.title}」在 ${a.date} 时间重叠`);
      }
    }
  }

  const knownTaskIds = new Set<string>(allocations.map((a) => a.task_id));
  for (const item of plan.focus_items) knownTaskIds.add(item.task_id);

  const seenFocusDates = new Set<string>();
  for (const row of dailyFocus) {
    if (seenFocusDates.has(row.date)) {
      errors.push(`${row.date} 的每日重点重复配置`);
    }
    seenFocusDates.add(row.date);
    if (row.date < weekStart || row.date > weekEnd) {
      errors.push(`每日重点日期 ${row.date} 不在本周范围内`);
    }
    if (row.focus_task_ids.length > 3) {
      errors.push(`${row.date} 最多选择 3 个重点任务`);
    }
    if (new Set(row.focus_task_ids).size !== row.focus_task_ids.length) {
      errors.push(`${row.date} 的重点任务不能重复`);
    }
    for (const taskId of row.focus_task_ids) {
      if (!knownTaskIds.has(taskId)) {
        errors.push(`${row.date} 选择了不在本周计划中的重点任务`);
      }
    }
  }

  let overload = false;
  for (const date of weekDates) {
    const cap = capacityMap.get(date);
    if (!cap) continue;
    const dayAllocations = allocations.filter((a) => a.date === date);
    const total = dayAllocations.reduce((sum, a) => sum + a.minutes, 0);
    if (total > cap.allocatable_minutes) {
      overload = true;
      warnings.push(
        `${date} 已排 ${total} 分钟，超出可用机动上限 ${cap.allocatable_minutes} 分钟（超载 ${
          total - cap.allocatable_minutes
        } 分钟）`,
      );
    }
  }

  if (overload) {
    warnings.push('确认应用前请核对超载日期的安排，或先移动/延后部分任务。');
  }

  return { errors, warnings, overload };
}

export interface AllocationDiffEntry {
  allocation_id: string;
  task_id: string;
  title: string;
  kind: 'added' | 'removed' | 'moved' | 'time_changed' | 'focus_changed';
  before: string;
  after: string;
}

export interface WeeklyAllocationDiff {
  entries: AllocationDiffEntry[];
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

function describeAllocation(a: Pick<WeeklyPlanAllocation, 'date' | 'start_time' | 'end_time'>): string {
  return `${a.date} ${a.start_time}-${a.end_time}`;
}

export function diffAllocations(
  baseline: readonly WeeklyPlanAllocation[],
  edited: readonly WeeklyPlanAllocation[],
  baselineFocus?: readonly WeeklyPlanDailyFocus[],
  editedFocus?: readonly WeeklyPlanDailyFocus[],
): WeeklyAllocationDiff {
  const baseMap = new Map(baseline.map((a) => [a.allocation_id, a]));
  const editMap = new Map(edited.map((a) => [a.allocation_id, a]));
  const entries: AllocationDiffEntry[] = [];

  for (const item of edited) {
    const before = baseMap.get(item.allocation_id);
    if (!before) {
      entries.push({
        allocation_id: item.allocation_id,
        task_id: item.task_id,
        title: item.title,
        kind: 'added',
        before: '未排入',
        after: describeAllocation(item),
      });
      continue;
    }
    if (before.date !== item.date) {
      entries.push({
        allocation_id: item.allocation_id,
        task_id: item.task_id,
        title: item.title,
        kind: 'moved',
        before: describeAllocation(before),
        after: describeAllocation(item),
      });
    } else if (before.start_time !== item.start_time || before.end_time !== item.end_time) {
      entries.push({
        allocation_id: item.allocation_id,
        task_id: item.task_id,
        title: item.title,
        kind: 'time_changed',
        before: describeAllocation(before),
        after: describeAllocation(item),
      });
    }
  }
  for (const item of baseline) {
    if (!editMap.has(item.allocation_id)) {
      entries.push({
        allocation_id: item.allocation_id,
        task_id: item.task_id,
        title: item.title,
        kind: 'removed',
        before: describeAllocation(item),
        after: '移除排程',
      });
    }
  }

  if (baselineFocus && editedFocus) {
    const baseFocusMap = new Map(baselineFocus.map((f) => [f.date, f.focus_task_ids]));
    for (const row of editedFocus) {
      const beforeIds = baseFocusMap.get(row.date) ?? [];
      if (beforeIds.join(',') !== row.focus_task_ids.join(',')) {
        entries.push({
          allocation_id: `focus-${row.date}`,
          task_id: '',
          title: `${row.date} 每日重点`,
          kind: 'focus_changed',
          before: beforeIds.length > 0 ? beforeIds.join('、') : '未设置',
          after: row.focus_task_ids.length > 0 ? row.focus_task_ids.join('、') : '未设置',
        });
      }
    }
  }

  const addedCount = entries.filter((e) => e.kind === 'added').length;
  const removedCount = entries.filter((e) => e.kind === 'removed').length;
  const changedCount = entries.length - addedCount - removedCount;
  return {
    entries,
    hasChanges: entries.length > 0,
    addedCount,
    removedCount,
    changedCount,
  };
}

export function deriveDailyFocusFromAllocations(
  allocations: readonly WeeklyPlanAllocation[],
  weekDateList: readonly string[],
): WeeklyPlanDailyFocus[] {
  // 不在此处静默截断：超过 3 项交由 toggle/move/validate 明确报错，避免界面与写入集合不一致。
  return weekDateList.map((date) => ({
    date,
    focus_task_ids: focusTaskIdsForDate(allocations, date),
  }));
}

export function toggleAllocationFocus(
  allocations: readonly WeeklyPlanAllocation[],
  allocationId: string,
  weekDateList: readonly string[],
): { ok: boolean; allocations: WeeklyPlanAllocation[]; error: string | null } {
  const next = allocations.map((a) => ({ ...a }));
  const target = next.find((a) => a.allocation_id === allocationId);
  if (!target) return { ok: false, allocations: next, error: '未找到排程项' };
  if (target.is_focus) {
    target.is_focus = false;
    return { ok: true, allocations: next, error: null };
  }
  const dayFocusIds = new Set(
    next.filter((a) => a.date === target.date && a.is_focus).map((a) => a.task_id),
  );
  if (dayFocusIds.size >= 3 && !dayFocusIds.has(target.task_id)) {
    return { ok: false, allocations: next, error: `${target.date} 最多选择 3 个重点任务` };
  }
  target.is_focus = true;
  void weekDateList;
  return { ok: true, allocations: next, error: null };
}

/** 轻量稳定哈希：同一排程内容在刷新/重复点击后得到同一幂等键 */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ code, 0x85ebca6b) + i) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function buildWeeklyApplyInput(
  plan: WeeklyPlan,
  edited: readonly WeeklyPlanAllocation[],
  dailyFocus?: readonly WeeklyPlanDailyFocus[],
): WeeklyPlanApplyInput {
  const items = [...edited]
    .sort((a, b) =>
      a.date === b.date
        ? a.start_time.localeCompare(b.start_time)
        : a.date.localeCompare(b.date),
    )
    .map((a) => ({
      task_id: a.task_id,
      date: a.date,
      start_time: a.start_time,
      end_time: a.end_time,
    }));
  const focus = dailyFocus
    ? dailyFocus.map((row) => ({ date: row.date, focus_task_ids: [...row.focus_task_ids] }))
    : deriveDailyFocusFromAllocations(edited, getWeekDateList(plan.week_start));
  if (items.length === 0 && plan.allocations.length > 0) {
    // 后端 items 为 min(1).optional()，省略 items 会被服务端回填为原始推荐排程；
    // 全部移除时不能通过省略表达清空，必须由 UI 阻止确认应用。
    throw new Error('已移除全部排程，无法应用；请至少保留 1 项排程，或关闭弹窗不写入日程');
  }
  const payloadForHash = JSON.stringify({
    baseline: plan.baseline_version,
    week: plan.week_start,
    items,
    daily_focus: focus,
  });
  return {
    baseline_version: plan.baseline_version,
    idempotency_key: `weekly-${plan.week_start}-${stableHash(payloadForHash)}`,
    ...(items.length > 0 ? { items } : {}),
    daily_focus: focus,
    write_events: true,
    write_daily_plans: true,
  };
}

// ---------- 动态重排 ----------

export function buildReplanApplyInput(preview: ReplanPreviewResponse): ReplanApplyInput {
  const changes = preview.changes.map((change) => ({
    ...change,
  }));
  const payloadForHash = JSON.stringify({
    baseline: preview.baseline_version,
    trigger: preview.trigger,
    week: preview.week_start,
    changes: changes.map((c) => ({
      action: c.action,
      task_id: c.task_id,
      event_id: c.event_id,
      date: c.date ?? null,
      start_time: c.start_time ?? null,
      end_time: c.end_time ?? null,
      target_date: c.target_date ?? null,
    })),
  });
  return {
    week_start: preview.week_start,
    trigger: preview.trigger,
    baseline_version: preview.baseline_version,
    idempotency_key: `replan-${preview.week_start}-${preview.trigger}-${stableHash(payloadForHash)}`,
    changes,
  };
}

export interface ReplanChangeSummary {
  total: number;
  scheduleCount: number;
  moveCount: number;
  releaseCount: number;
  deferCount: number;
  keepCount: number;
  minutesDelta: number;
}

export function summarizeReplanChanges(changes: readonly ReplanChange[]): ReplanChangeSummary {
  const summary: ReplanChangeSummary = {
    total: changes.length,
    scheduleCount: 0,
    moveCount: 0,
    releaseCount: 0,
    deferCount: 0,
    keepCount: 0,
    minutesDelta: 0,
  };
  for (const c of changes) {
    if (c.action === 'schedule') summary.scheduleCount += 1;
    else if (c.action === 'move') summary.moveCount += 1;
    else if (c.action === 'release') summary.releaseCount += 1;
    else if (c.action === 'defer') summary.deferCount += 1;
    else summary.keepCount += 1;
    summary.minutesDelta += c.minutes_delta ?? 0;
  }
  return summary;
}

export function describeReplanBefore(change: ReplanChange): string {
  const parts: string[] = [];
  if (change.before.date) {
    parts.push(
      change.before.start_time && change.before.end_time
        ? `${change.before.date} ${change.before.start_time}-${change.before.end_time}`
        : change.before.date,
    );
  }
  if (change.before.due_date) parts.push(`截止 ${change.before.due_date}`);
  return parts.length > 0 ? parts.join(' · ') : '未安排';
}

export function describeReplanAfter(change: ReplanChange): string {
  const parts: string[] = [];
  if (change.after.date) {
    parts.push(
      change.after.start_time && change.after.end_time
        ? `${change.after.date} ${change.after.start_time}-${change.after.end_time}`
        : change.after.date,
    );
  }
  if (change.after.due_date) parts.push(`截止 ${change.after.due_date}`);
  return parts.length > 0 ? parts.join(' · ') : '保持不变';
}

// ---------- 自然语言拆解 ----------

export interface DecompositionValidation {
  ok: boolean;
  errors: string[];
}

export function makeTempId(prefix: 'm' | 't', existing: Iterable<string>): string {
  const used = new Set(existing);
  let i = used.size + 1;
  while (used.has(`${prefix}${i}`)) i += 1;
  return `${prefix}${i}`;
}

export function recalcFirstWeekTotal(draft: GoalDecompositionDraft): GoalDecompositionDraft {
  const total = draft.first_week_plan.items.reduce((sum, item) => sum + (item.suggested_minutes || 0), 0);
  return {
    ...draft,
    first_week_plan: { ...draft.first_week_plan, total_minutes: total },
  };
}

export function validateDecompositionDraft(draft: GoalDecompositionDraft): DecompositionValidation {
  const errors: string[] = [];
  if (!draft.goal.title.trim()) errors.push('目标标题不能为空');
  if (draft.goal.title.trim().length > 200) errors.push('目标标题不能超过 200 字');

  const period = resolveGoalPeriod({
    period_type: draft.goal.period_type,
    period_start: draft.goal.period_start,
    period_end: draft.goal.period_end,
  });
  if (!period.ok) {
    errors.push(period.error ?? '目标周期无效');
  } else {
    const deadlineError = validateDeadlineInPeriod({
      period_start: period.period_start,
      period_end: period.period_end,
      deadline: draft.goal.deadline,
    });
    if (deadlineError) errors.push(deadlineError);
  }
  if (draft.goal.progress_mode === 'custom_value') {
    if (draft.goal.custom_target === null || draft.goal.custom_target <= 0) {
      errors.push('自定义数值进度需要填写大于 0 的目标值');
    }
  }

  if (draft.tasks.length === 0) errors.push('至少需要保留 1 个任务');
  if (draft.tasks.length > 100) errors.push('任务数量不能超过 100 个');
  if (draft.milestones.length > 50) errors.push('里程碑数量不能超过 50 个');

  const taskIds = new Set<string>();
  for (const task of draft.tasks) {
    if (!task.temp_id.trim()) errors.push('任务缺少临时编号');
    if (taskIds.has(task.temp_id)) errors.push(`任务临时编号重复：${task.temp_id}`);
    taskIds.add(task.temp_id);
    if (!task.title.trim()) errors.push(`任务 ${task.temp_id} 缺少标题`);
    if (!Number.isInteger(task.estimated_minutes) || task.estimated_minutes < 5 || task.estimated_minutes > 1440) {
      errors.push(`任务「${task.title || task.temp_id}」估时需在 5-1440 分钟之间`);
    }
  }

  const milestoneIds = new Set<string>();
  for (const ms of draft.milestones) {
    if (!ms.temp_id.trim()) errors.push('里程碑缺少临时编号');
    if (milestoneIds.has(ms.temp_id) || taskIds.has(ms.temp_id)) {
      errors.push(`里程碑临时编号重复：${ms.temp_id}`);
    }
    milestoneIds.add(ms.temp_id);
    if (!ms.title.trim()) errors.push(`里程碑 ${ms.temp_id} 缺少标题`);
  }

  for (const task of draft.tasks) {
    for (const dep of task.depends_on) {
      if (dep === task.temp_id) {
        errors.push(`任务「${task.title || task.temp_id}」不能依赖自身`);
      } else if (!taskIds.has(dep)) {
        errors.push(`任务「${task.title || task.temp_id}」依赖了不存在的任务 ${dep}`);
      }
    }
  }
  if (hasDependencyCycle(draft.tasks)) {
    errors.push('任务依赖不能形成环');
  }

  if (draft.first_week_plan.week_end < draft.first_week_plan.week_start) {
    errors.push('首周结束日期不能早于开始日期');
  }
  for (const item of draft.first_week_plan.items) {
    if (!taskIds.has(item.temp_id)) {
      errors.push(`首周计划引用了不存在的任务 ${item.temp_id}`);
    }
    if (!Number.isInteger(item.suggested_minutes) || item.suggested_minutes < 5 || item.suggested_minutes > 1440) {
      errors.push('首周计划单项时长需在 5-1440 分钟之间');
    }
  }

  return { ok: errors.length === 0, errors };
}

export function hasDependencyCycle(tasks: readonly Pick<DecompositionDraftTask, 'temp_id' | 'depends_on'>[]): boolean {
  const depMap = new Map(tasks.map((task) => [task.temp_id, task.depends_on]));
  const state = new Map<string, 0 | 1 | 2>();
  let hasCycle = false;
  const visit = (id: string): void => {
    const current = state.get(id) ?? 0;
    if (current === 1) {
      hasCycle = true;
      return;
    }
    if (current === 2) return;
    state.set(id, 1);
    for (const dep of depMap.get(id) ?? []) visit(dep);
    state.set(id, 2);
  };
  for (const task of tasks) visit(task.temp_id);
  return hasCycle;
}

export function buildDecompositionApplyKey(draft: GoalDecompositionDraft): string {
  return `decompose-${stableHash(JSON.stringify(draft))}`;
}

// ---------- 洞察格式化 ----------

export function formatRatePercent(rate: GoalInsightsRate | null | undefined): string {
  if (!rate || rate.value === null) {
    if (rate?.null_reason === 'zero_denominator') return '—（分母为 0）';
    if (rate?.null_reason === 'no_recorded_days') return '—（无记录）';
    return '—';
  }
  // 服务端 InsightsRate.value 已是百分比数值（0-100，保留 1 位小数）
  return `${Math.round(rate.value * 10) / 10}%`;
}

export function formatRateFraction(rate: GoalInsightsRate | null | undefined): string {
  if (!rate || rate.numerator === null || rate.denominator === null) return '暂不可计算';
  return `${rate.numerator} / ${rate.denominator}`;
}
