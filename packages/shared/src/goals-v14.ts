import { z } from 'zod';
import { dateSchema, idSchema, timeSchema, titleSchema, type Event, type Task } from './schemas';
import type { InsightsPeriodKey, InsightsRate } from './insights';

// ============================================================
// 个人工作台 v1.4（ARIE-75）— 目标、周规划、动态重排、洞察与拆解契约
// ============================================================

export const GOAL_PERIOD_TYPES = ['year', 'quarter', 'month', 'custom'] as const;
export const GOAL_STATUSES = ['active', 'paused', 'completed', 'archived'] as const;
export const GOAL_PRIORITIES = ['low', 'medium', 'high'] as const;
export const GOAL_PROGRESS_MODES = ['task_completion', 'custom_value'] as const;
export const GOAL_LINK_TARGET_TYPES = ['task', 'habit', 'ai_delegation'] as const;

export const goalPeriodTypeSchema = z.enum(GOAL_PERIOD_TYPES);
export const goalStatusSchema = z.enum(GOAL_STATUSES);
export const goalPrioritySchema = z.enum(GOAL_PRIORITIES);
export const goalProgressModeSchema = z.enum(GOAL_PROGRESS_MODES);
export const goalLinkTargetTypeSchema = z.enum(GOAL_LINK_TARGET_TYPES);

export type GoalPeriodType = (typeof GOAL_PERIOD_TYPES)[number];
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export type GoalPriority = (typeof GOAL_PRIORITIES)[number];
export type GoalProgressMode = (typeof GOAL_PROGRESS_MODES)[number];
export type GoalLinkTargetType = (typeof GOAL_LINK_TARGET_TYPES)[number];

export const GOAL_CUSTOM_VALUE_MAX = 1_000_000_000_000;
export const GOAL_CUSTOM_UNIT_MAX_LENGTH = 20;
export const GOAL_PERIOD_MAX_DAYS = 3660;

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDayNumber(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number) as [number, number, number];
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  dt.setUTCHours(0, 0, 0, 0);
  return Math.round(dt.getTime() / DAY_MS);
}

function daysInclusive(start: string, end: string): number {
  return utcDayNumber(end) - utcDayNumber(start) + 1;
}

/** 周起始日必须是周一（ISO 周） */
export function isMondayDate(date: string): boolean {
  return new Date(utcDayNumber(date) * DAY_MS).getUTCDay() === 1;
}

function validTimeRange(start: string, end: string): boolean {
  const [sh, sm] = start.split(':').map(Number) as [number, number];
  const [eh, em] = end.split(':').map(Number) as [number, number];
  return eh * 60 + em > sh * 60 + sm;
}

// ---------- 目标周期规则 ----------

export interface GoalPeriodResolution {
  ok: boolean;
  period_start: string;
  period_end: string;
  error: string | null;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function formatDate(y: number, m: number, d: number): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * 周期边界规则：
 * - year：period_start 必须为 YYYY-01-01，缺省 period_end 为 YYYY-12-31
 * - quarter：period_start 必须为季度首日（01/04/07/10 月 1 日），缺省 period_end 为季度末日
 * - month：period_start 必须为当月 1 日，缺省 period_end 为当月最后一天
 * - custom：必须同时提供 period_start / period_end，跨度不超过 3660 天
 */
export function resolveGoalPeriod(input: {
  period_type: GoalPeriodType;
  period_start: string;
  period_end?: string | null;
}): GoalPeriodResolution {
  const { period_type, period_start } = input;
  const providedEnd = input.period_end ?? null;
  const parts = period_start.split('-').map(Number) as [number, number, number];
  const [y, m, d] = parts;

  if (period_type === 'custom') {
    if (!providedEnd) {
      return { ok: false, period_start, period_end: '', error: '自定义周期需要提供 period_end' };
    }
    if (providedEnd < period_start) {
      return { ok: false, period_start, period_end: providedEnd, error: '周期结束日期不能早于开始日期' };
    }
    if (daysInclusive(period_start, providedEnd) > GOAL_PERIOD_MAX_DAYS) {
      return { ok: false, period_start, period_end: providedEnd, error: `自定义周期最长 ${GOAL_PERIOD_MAX_DAYS} 天` };
    }
    return { ok: true, period_start, period_end: providedEnd, error: null };
  }

  if (period_type === 'year') {
    if (m !== 1 || d !== 1) {
      return { ok: false, period_start, period_end: '', error: '年度目标开始日期必须为 YYYY-01-01' };
    }
    const expectedEnd = formatDate(y, 12, 31);
    if (providedEnd && providedEnd !== expectedEnd) {
      return { ok: false, period_start, period_end: expectedEnd, error: `年度目标结束日期必须为 ${expectedEnd}` };
    }
    return { ok: true, period_start, period_end: expectedEnd, error: null };
  }

  if (period_type === 'quarter') {
    if (d !== 1 || m % 3 !== 1) {
      return { ok: false, period_start, period_end: '', error: '季度目标开始日期必须为季度首日（1/4/7/10 月 1 日）' };
    }
    const endMonth = m + 2;
    const expectedEnd = formatDate(y, endMonth, lastDayOfMonth(y, endMonth));
    if (providedEnd && providedEnd !== expectedEnd) {
      return { ok: false, period_start, period_end: expectedEnd, error: `季度目标结束日期必须为 ${expectedEnd}` };
    }
    return { ok: true, period_start, period_end: expectedEnd, error: null };
  }

  // month
  if (d !== 1) {
    return { ok: false, period_start, period_end: '', error: '月度目标开始日期必须为当月 1 日' };
  }
  const expectedEnd = formatDate(y, m, lastDayOfMonth(y, m));
  if (providedEnd && providedEnd !== expectedEnd) {
    return { ok: false, period_start, period_end: expectedEnd, error: `月度目标结束日期必须为 ${expectedEnd}` };
  }
  return { ok: true, period_start, period_end: expectedEnd, error: null };
}

export function validateDeadlineInPeriod(input: {
  period_start: string;
  period_end: string;
  deadline?: string | null;
}): string | null {
  const deadline = input.deadline ?? null;
  if (!deadline) return null;
  if (deadline < input.period_start || deadline > input.period_end) {
    return '截止日期必须位于目标周期内';
  }
  return null;
}

// ---------- 目标实体 ----------

export type GoalProgressNullReason = 'no_linked_tasks' | 'custom_target_missing';

export interface GoalTaskSummary {
  total: number;
  done: number;
  todo: number;
  cancelled: number;
}

export interface GoalMilestoneSummary {
  total: number;
  done: number;
  pending: number;
  next_due_date: string | null;
}

export interface GoalLinkTargetSummary {
  exists: boolean;
  title: string;
  status: string | null;
  due_date: string | null;
  estimated_minutes: number | null;
  detail: string | null;
}

export interface GoalLink {
  id: string;
  goal_id: string;
  target_type: GoalLinkTargetType;
  target_id: string;
  created_at: string;
  target: GoalLinkTargetSummary;
}

export interface GoalMilestone {
  id: string;
  goal_id: string;
  title: string;
  due_date: string | null;
  status: 'pending' | 'done';
  sort_order: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Goal {
  id: string;
  title: string;
  description: string;
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  deadline: string | null;
  effective_deadline: string;
  priority: GoalPriority;
  status: GoalStatus;
  progress_mode: GoalProgressMode;
  custom_value: number | null;
  custom_target: number | null;
  custom_unit: string;
  progress_percent: number | null;
  progress_null_reason: GoalProgressNullReason | null;
  completed_at: string | null;
  completed_early: boolean;
  paused_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  linked_tasks: GoalTaskSummary;
  linked_milestones: GoalMilestoneSummary;
  invested_minutes: number;
  invested_focus_sessions: number;
  habit_checkin_count: number;
  ai_delegation_count: number;
  links: GoalLink[];
}

export interface GoalDetail extends Goal {
  milestones: GoalMilestone[];
}

const customValueSchema = z.number().finite().min(0).max(GOAL_CUSTOM_VALUE_MAX).nullable().optional();
const customTargetSchema = z.number().finite().positive().max(GOAL_CUSTOM_VALUE_MAX).nullable().optional();

export const goalMilestoneCreateSchema = z
  .object({
    title: titleSchema,
    due_date: dateSchema.nullable().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const goalMilestoneUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    due_date: dateSchema.nullable().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
    status: z.enum(['pending', 'done']).optional(),
  })
  .strict();

export const goalLinkCreateSchema = z
  .object({
    target_type: goalLinkTargetTypeSchema,
    target_id: idSchema,
  })
  .strict();

export const goalCreateSchema = z
  .object({
    title: titleSchema,
    description: z.string().max(20_000).optional(),
    period_type: goalPeriodTypeSchema,
    period_start: dateSchema,
    period_end: dateSchema.optional(),
    deadline: dateSchema.nullable().optional(),
    priority: goalPrioritySchema.optional(),
    progress_mode: goalProgressModeSchema.optional(),
    custom_value: customValueSchema,
    custom_target: customTargetSchema,
    custom_unit: z.string().trim().max(GOAL_CUSTOM_UNIT_MAX_LENGTH).optional(),
    milestones: z.array(goalMilestoneCreateSchema).max(50).optional(),
    links: z.array(goalLinkCreateSchema).max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.progress_mode === 'custom_value' && (value.custom_target === null || value.custom_target === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['custom_target'],
        message: '自定义数值进度需要填写大于 0 的目标值 custom_target',
      });
    }
  });

export type GoalCreateInput = z.infer<typeof goalCreateSchema>;

export const goalUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    description: z.string().max(20_000).optional(),
    period_type: goalPeriodTypeSchema.optional(),
    period_start: dateSchema.optional(),
    period_end: dateSchema.nullable().optional(),
    deadline: dateSchema.nullable().optional(),
    priority: goalPrioritySchema.optional(),
    progress_mode: goalProgressModeSchema.optional(),
    custom_value: customValueSchema,
    custom_target: customTargetSchema,
    custom_unit: z.string().trim().max(GOAL_CUSTOM_UNIT_MAX_LENGTH).optional(),
  })
  .strict();

export type GoalUpdateInput = z.infer<typeof goalUpdateSchema>;

export const goalListQuerySchema = z
  .object({
    status: goalStatusSchema.optional(),
    period_type: goalPeriodTypeSchema.optional(),
    priority: goalPrioritySchema.optional(),
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const goalListResponseMetaSchema = z.object({ total: z.number().int().nonnegative() });

// ---------- 周规划 ----------

export const WEEKLY_PLAN_STATUSES = ['preview', 'confirmed', 'superseded'] as const;
export type WeeklyPlanStatus = (typeof WEEKLY_PLAN_STATUSES)[number];

export const WEEKLY_PLAN_DEFAULT_WORK_START = '09:00';
export const WEEKLY_PLAN_DEFAULT_WORK_END = '18:00';
export const WEEKLY_PLAN_DEFAULT_BUFFER_RATIO = 0.2;
export const WEEKLY_PLAN_SOURCE_KINDS = ['task'] as const;
export const WEEKLY_PLAN_DEFERRED_REASONS = [
  'overload',
  'dependency',
  'delegated',
  'already_scheduled',
] as const;
export type WeeklyPlanDeferredReason = (typeof WEEKLY_PLAN_DEFERRED_REASONS)[number];

export interface WeeklyPlanLeftoverItem {
  task_id: string;
  title: string;
  due_date: string | null;
  original_date: string;
  estimated_minutes: number;
  reason: string;
}

export interface WeeklyPlanDueGoal {
  goal_id: string;
  title: string;
  priority: GoalPriority;
  effective_deadline: string;
  progress_percent: number | null;
  is_overdue: boolean;
  days_left: number;
  reason: string;
}

export interface WeeklyPlanDueMilestone {
  goal_id: string;
  milestone_id: string;
  goal_title: string;
  title: string;
  due_date: string;
  is_overdue: boolean;
  reason: string;
}

export interface WeeklyPlanFixedEvent {
  event_id: string;
  title: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
  task_id: string | null;
  minutes: number;
  /** fixed = all_day 或非任务关联日程；可由重排调整的仅限非固定且未过期的任务日程 */
  fixed: boolean;
}

export interface WeeklyPlanDayCapacity {
  date: string;
  work_start: string;
  work_end: string;
  fixed_minutes: number;
  available_minutes: number;
  buffer_minutes: number;
  allocatable_minutes: number;
  is_past: boolean;
}

export interface WeeklyPlanFocusItem {
  item_id: string;
  task_id: string;
  title: string;
  goal_id: string | null;
  goal_title: string | null;
  priority: GoalPriority;
  reason: string;
  estimated_minutes: number;
  due_date: string | null;
}

export interface WeeklyPlanAllocation {
  allocation_id: string;
  date: string;
  start_time: string;
  end_time: string;
  minutes: number;
  task_id: string;
  title: string;
  goal_id: string | null;
  goal_title: string | null;
  is_focus: boolean;
  reason: string;
}

export interface WeeklyPlanDeferredItem {
  item_id: string;
  task_id: string;
  title: string;
  goal_id: string | null;
  estimated_minutes: number;
  /** 已释放或未安排的任务预估分钟数 */
  reason: WeeklyPlanDeferredReason;
  reason_text: string;
  suggested_date: string | null;
  impact: string;
}

export interface WeeklyPlanSuggestion {
  id: string;
  action: string;
  title: string;
  text: string;
  evidence: Array<{ metric: string; value: number | null; unit: string }>;
  priority: 'high' | 'medium' | 'low';
}

export interface WeeklyPlan {
  id: string;
  week_start: string;
  week_end: string;
  status: WeeklyPlanStatus;
  method: 'local';
  baseline_version: string;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  summary: {
    previous_week_leftovers: {
      count: number;
      minutes: number;
      items: WeeklyPlanLeftoverItem[];
    };
    due_goals: WeeklyPlanDueGoal[];
    due_milestones: WeeklyPlanDueMilestone[];
    fixed_events: WeeklyPlanFixedEvent[];
    daily_capacity: WeeklyPlanDayCapacity[];
    totals: {
      available_minutes: number;
      buffer_minutes: number;
      allocatable_minutes: number;
      planned_minutes: number;
      unallocated_minutes: number;
    };
  };
  focus_items: WeeklyPlanFocusItem[];
  allocations: WeeklyPlanAllocation[];
  deferred: WeeklyPlanDeferredItem[];
  previous_week_suggestions: WeeklyPlanSuggestion[];
  notes: string[];
}

export const weeklyPlanPreviewRequestSchema = z
  .object({
    week_start: dateSchema.optional(),
    work_start: timeSchema.optional(),
    work_end: timeSchema.optional(),
    buffer_ratio: z.number().finite().min(0).max(0.5).optional(),
    include_previous_suggestions: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.week_start && !isMondayDate(value.week_start)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['week_start'], message: 'week_start 必须为周一' });
    }
    if (value.work_start && value.work_end && !validTimeRange(value.work_start, value.work_end)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['work_end'], message: '工作结束时间必须晚于开始时间' });
    }
  });

export type WeeklyPlanPreviewRequest = z.infer<typeof weeklyPlanPreviewRequestSchema>;

export const weeklyPlanListQuerySchema = z
  .object({
    week_start: dateSchema.optional(),
    status: z.enum(WEEKLY_PLAN_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const weeklyPlanApplyItemSchema = z
  .object({
    task_id: idSchema,
    date: dateSchema,
    start_time: timeSchema,
    end_time: timeSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!validTimeRange(value.start_time, value.end_time)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end_time'], message: '结束时间必须晚于开始时间' });
    }
  });

export const weeklyPlanDailyFocusSchema = z
  .object({
    date: dateSchema,
    focus_task_ids: z
      .array(idSchema)
      .max(3, '每日最多选择 3 个专注任务')
      .refine((ids) => new Set(ids).size === ids.length, '专注任务不能重复'),
  })
  .strict();

export const weeklyPlanApplySchema = z
  .object({
    baseline_version: z.string().regex(/^[a-f0-9]{64}$/, 'baseline_version 格式非法'),
    idempotency_key: z.string().trim().min(1).max(128),
    items: z
      .array(weeklyPlanApplyItemSchema)
      .min(1)
      .max(100)
      .refine(
        (items) => new Set(items.map((item) => `${item.task_id}|${item.date}`)).size === items.length,
        '同一任务同一天只能安排一次',
      )
      .optional(),
    daily_focus: z
      .array(weeklyPlanDailyFocusSchema)
      .max(7)
      .refine((rows) => new Set(rows.map((row) => row.date)).size === rows.length, 'daily_focus 日期不能重复')
      .optional(),
    write_events: z.boolean().optional(),
    write_daily_plans: z.boolean().optional(),
  })
  .strict();

export type WeeklyPlanApplyInput = z.infer<typeof weeklyPlanApplySchema>;

export interface WeeklyPlanDailyPlanResult {
  date: string;
  focus_task_ids: string[];
  created: boolean;
  previous_focus_task_ids: string[] | null;
  deduplicated: boolean;
}

export interface WeeklyPlanApplyResult {
  plan: WeeklyPlan;
  created_events: Event[];
  deduplicated_items: Array<{ task_id: string; date: string; reason: string }>;
  daily_plans: WeeklyPlanDailyPlanResult[];
  deduplicated: boolean;
  applied_at: string;
}

// ---------- 动态重排 ----------

export const REPLAN_TRIGGERS = [
  'urgent_insert',
  'timeout',
  'early_completion',
  'consecutive_delay',
  'week_unreachable',
] as const;
export type ReplanTrigger = (typeof REPLAN_TRIGGERS)[number];

export const replanTriggerSchema = z.enum(REPLAN_TRIGGERS);

export const replanPreviewRequestSchema = z
  .object({
    week_start: dateSchema.optional(),
    trigger: replanTriggerSchema,
    task_id: idSchema.optional(),
    buffer_ratio: z.number().finite().min(0).max(0.5).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.week_start && !isMondayDate(value.week_start)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['week_start'], message: 'week_start 必须为周一' });
    }
    if (value.trigger !== 'week_unreachable' && !value.task_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task_id'],
        message: '该触发条件需要提供 task_id',
      });
    }
  });

export type ReplanPreviewRequest = z.infer<typeof replanPreviewRequestSchema>;

export const REPLAN_ACTIONS = ['schedule', 'move', 'release', 'defer', 'keep'] as const;
export type ReplanAction = (typeof REPLAN_ACTIONS)[number];

/** 重排变更项：预览返回结果可直接传入 apply（多余展示字段会被忽略语义） */
export const replanApplyChangeSchema = z
  .object({
    action: z.enum(REPLAN_ACTIONS),
    task_id: idSchema,
    event_id: idSchema.nullable().optional(),
    date: dateSchema.optional(),
    start_time: timeSchema.optional(),
    end_time: timeSchema.optional(),
    target_date: dateSchema.optional(),
    // 以下为预览展示字段，apply 时可选透传
    change_id: z.string().optional(),
    title: z.string().optional(),
    before: z.unknown().optional(),
    after: z.unknown().optional(),
    minutes_delta: z.number().nullable().optional(),
    reason: z.string().optional(),
    impact: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === 'schedule' || value.action === 'move') {
      if (!value.date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['date'], message: `${value.action} 需要 date` });
      }
      if (!value.start_time || !value.end_time) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['start_time'],
          message: `${value.action} 需要 start_time 与 end_time`,
        });
      } else if (!validTimeRange(value.start_time, value.end_time)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end_time'], message: '结束时间必须晚于开始时间' });
      }
    }
    if (value.action === 'move' && !value.event_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['event_id'], message: 'move 需要 event_id' });
    }
    if (value.action === 'release' && !value.event_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['event_id'], message: 'release 需要 event_id' });
    }
    if (value.action === 'defer' && !value.target_date) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['target_date'], message: 'defer 需要 target_date' });
    }
  });

export type ReplanApplyChange = z.infer<typeof replanApplyChangeSchema>;

export const REPLAN_MAX_CHANGES = 100;

export const replanApplySchema = z
  .object({
    week_start: dateSchema.optional(),
    trigger: replanTriggerSchema,
    baseline_version: z.string().regex(/^[a-f0-9]{64}$/, 'baseline_version 格式非法'),
    idempotency_key: z.string().trim().min(1).max(128),
    changes: z.array(replanApplyChangeSchema).max(REPLAN_MAX_CHANGES),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.week_start && !isMondayDate(value.week_start)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['week_start'], message: 'week_start 必须为周一' });
    }
  });

export type ReplanApplyInput = z.infer<typeof replanApplySchema>;

export interface ReplanChange {
  change_id: string;
  action: ReplanAction;
  task_id: string;
  event_id: string | null;
  title: string;
  before: {
    event_id: string | null;
    date: string | null;
    start_time: string | null;
    end_time: string | null;
    due_date: string | null;
  };
  after: {
    date: string | null;
    start_time: string | null;
    end_time: string | null;
    due_date: string | null;
  };
  minutes_delta: number | null;
  reason: string;
  impact: string;
  date?: string;
  start_time?: string;
  end_time?: string;
  target_date?: string;
}

export interface ReplanPreserved {
  fixed_events: WeeklyPlanFixedEvent[];
  past_dates: string[];
  note: string;
}

export interface ReplanNextAction {
  id: string;
  title: string;
  text: string;
  related_task_ids: string[];
}

export interface ReplanPreviewResponse {
  week_start: string;
  week_end: string;
  today: string;
  baseline_version: string;
  trigger: ReplanTrigger;
  detected: Record<string, unknown>;
  changes: ReplanChange[];
  preserved: ReplanPreserved;
  next_actions: ReplanNextAction[];
  summary: {
    available_minutes: number;
    allocated_minutes: number;
    reclaimed_minutes: number;
    deferred_minutes: number;
    overload: boolean;
  };
}

export interface ReplanApplyResult extends ReplanPreviewResponse {
  applied: {
    created_events: Event[];
    moved_events: Event[];
    released_event_ids: string[];
    deferred_tasks: Array<{ task_id: string; title: string; previous_due_date: string | null; due_date: string }>;
    kept_task_ids: string[];
    deduplicated_items: Array<{ task_id: string; date: string; reason: string }>;
  };
  deduplicated: boolean;
  applied_at: string;
}

// ---------- 目标洞察（P1） ----------

export const goalInsightsQuerySchema = z
  .object({
    period: z.enum(['this_week', 'last_7d', 'last_30d', 'custom']).default('this_week'),
    start: dateSchema.optional(),
    end: dateSchema.optional(),
    stall_days: z.coerce.number().int().min(1).max(365).default(7),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.period !== 'custom') {
      if (value.start !== undefined || value.end !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['start'],
          message: '仅 period=custom 时支持 start/end 参数',
        });
      }
      return;
    }
    if (!value.start) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['start'], message: '自定义区间需要 start' });
    }
    if (!value.end) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end'], message: '自定义区间需要 end' });
    }
    if (!value.start || !value.end) return;
    if (value.start > value.end) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end'], message: 'start 不能晚于 end' });
      return;
    }
    if (daysInclusive(value.start, value.end) > 366) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end'], message: '自定义区间最长 366 天' });
    }
  });

export type GoalInsightsQuery = z.infer<typeof goalInsightsQuerySchema>;

export interface GoalInsightGoalItem {
  goal_id: string;
  title: string;
  status: GoalStatus;
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  effective_deadline: string;
  progress_percent: number | null;
  invested_minutes: number;
  core_focus_minutes: number;
}

export interface GoalInsightStalledItem {
  goal_id: string;
  title: string;
  priority: GoalPriority;
  progress_percent: number | null;
  effective_deadline: string;
  days_since_activity: number;
  last_activity_date: string;
  reason: string;
}

export interface GoalInsightsResponse {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
  };
  period: {
    key: InsightsPeriodKey;
    label: string;
    start: string;
    effective_end: string;
    calendar_end: string;
    status: 'in_progress' | 'completed';
  };
  metrics: {
    goal_completion: {
      rate: InsightsRate;
      goals_due: number;
      goals_completed: number;
      goals_completed_on_time: number;
      goals_overdue: number;
      goal_ids_due: string[];
      goal_ids_completed: string[];
      goal_ids_completed_on_time: string[];
      goal_ids_overdue: string[];
    };
    investment: {
      total_focus_minutes: number;
      core_focus_minutes: number;
      non_goal_focus_minutes: number;
      core_share: InsightsRate;
      non_goal_share: InsightsRate;
      policy: {
        dedupe: 'union_intervals';
        core_scope: 'goal_linked_non_archived';
        timezone: 'Asia/Shanghai';
      };
    };
    plan_execution: {
      rate: InsightsRate;
      planned_items: number;
      completed_items: number;
      planned_pairs: string[];
      completed_pairs: string[];
      policy: {
        source: 'daily_plan_focus_task_ids';
        completed_basis: 'completed_by_planned_day_end';
      };
    };
  };
  stalled_goals: {
    stall_days: number;
    count: number;
    items: GoalInsightStalledItem[];
  };
  ai_completed: {
    count: number;
    goal_linked_count: number;
    ids: string[];
    goal_linked_ids: string[];
    policy: {
      accessible_only: true;
      basis: 'archived_at';
      goal_linked_scope: 'goal_linked_non_archived';
    };
  };
  goals: GoalInsightGoalItem[];
  next_week_suggestions: {
    week_start: string;
    week_end: string;
    suggestions: WeeklyPlanSuggestion[];
  };
  policy: {
    timezone: 'Asia/Shanghai';
    offset_minutes: number;
    business_date_fields: 'local_calendar_date';
  };
}

// ---------- 自然语言拆解 ----------

export const DECOMPOSE_DEFAULT_TASK_MINUTES = 30;

export const decompositionDraftGoalSchema = z
  .object({
    title: titleSchema,
    description: z.string().max(20_000).default(''),
    period_type: goalPeriodTypeSchema,
    period_start: dateSchema,
    period_end: dateSchema,
    deadline: dateSchema.nullable().default(null),
    priority: goalPrioritySchema,
    progress_mode: goalProgressModeSchema.default('task_completion'),
    custom_value: z.number().finite().min(0).max(GOAL_CUSTOM_VALUE_MAX).nullable().default(null),
    custom_target: z.number().finite().positive().max(GOAL_CUSTOM_VALUE_MAX).nullable().default(null),
    custom_unit: z.string().trim().max(GOAL_CUSTOM_UNIT_MAX_LENGTH).default(''),
  })
  .strict();

const tempIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/, 'temp_id 仅支持字母、数字、下划线与连字符');

export const decompositionDraftMilestoneSchema = z
  .object({
    temp_id: tempIdSchema,
    title: titleSchema,
    due_date: dateSchema.nullable(),
    sort_order: z.number().int().min(0).max(10_000),
  })
  .strict();

export const decompositionDraftTaskSchema = z
  .object({
    temp_id: tempIdSchema,
    title: titleSchema,
    description: z.string().max(20_000).default(''),
    estimated_minutes: z.number().int().min(5).max(1440),
    priority: goalPrioritySchema,
    due_date: dateSchema.nullable(),
    depends_on: z.array(tempIdSchema).max(20).default([]),
    delegatable: z.boolean().default(false),
    delegate_hint: z.string().max(500).nullable().default(null),
    first_week: z.boolean().default(false),
  })
  .strict();

export const decompositionFirstWeekPlanItemSchema = z
  .object({
    temp_id: tempIdSchema,
    date: dateSchema,
    suggested_minutes: z.number().int().min(5).max(1440),
  })
  .strict();

export const decompositionFirstWeekPlanSchema = z
  .object({
    week_start: dateSchema,
    week_end: dateSchema,
    items: z.array(decompositionFirstWeekPlanItemSchema).max(50),
    total_minutes: z.number().int().min(0).max(100_000),
    note: z.string().max(1000).default(''),
  })
  .strict();

export const goalDecompositionDraftSchema = z
  .object({
    goal: decompositionDraftGoalSchema,
    milestones: z.array(decompositionDraftMilestoneSchema).max(50),
    tasks: z.array(decompositionDraftTaskSchema).min(1).max(100),
    first_week_plan: decompositionFirstWeekPlanSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const period = resolveGoalPeriod({
      period_type: value.goal.period_type,
      period_start: value.goal.period_start,
      period_end: value.goal.period_end,
    });
    if (!period.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['goal', 'period_start'], message: period.error ?? '周期无效' });
    } else {
      const deadlineError = validateDeadlineInPeriod({
        period_start: period.period_start,
        period_end: period.period_end,
        deadline: value.goal.deadline,
      });
      if (deadlineError) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['goal', 'deadline'], message: deadlineError });
      }
    }
    if (value.goal.progress_mode === 'custom_value' && value.goal.custom_target === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['goal', 'custom_target'],
        message: '自定义数值进度需要填写大于 0 的目标值 custom_target',
      });
    }
    if (value.first_week_plan.week_end < value.first_week_plan.week_start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['first_week_plan', 'week_end'],
        message: '首周结束日期不能早于开始日期',
      });
    }
    const taskIds = new Set<string>();
    for (const task of value.tasks) {
      if (taskIds.has(task.temp_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tasks'],
          message: `任务 temp_id 重复：${task.temp_id}`,
        });
      }
      taskIds.add(task.temp_id);
    }
    const milestoneIds = new Set<string>();
    for (const milestone of value.milestones) {
      if (milestoneIds.has(milestone.temp_id) || taskIds.has(milestone.temp_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['milestones'],
          message: `里程碑 temp_id 重复：${milestone.temp_id}`,
        });
      }
      milestoneIds.add(milestone.temp_id);
    }
    for (const task of value.tasks) {
      const seenDeps = new Set<string>();
      for (const dep of task.depends_on) {
        if (seenDeps.has(dep)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tasks'],
            message: `任务 ${task.temp_id} 存在重复的前置依赖 ${dep}`,
          });
        }
        seenDeps.add(dep);
        if (dep === task.temp_id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tasks'],
            message: `任务 ${task.temp_id} 不能依赖自身`,
          });
        } else if (!taskIds.has(dep)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tasks'],
            message: `任务 ${task.temp_id} 依赖了不存在的任务 ${dep}`,
          });
        }
      }
    }
    // 依赖环检测（Kahn / DFS）
    const depMap = new Map(value.tasks.map((task) => [task.temp_id, task.depends_on]));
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
    for (const task of value.tasks) visit(task.temp_id);
    if (hasCycle) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tasks'], message: '任务依赖不能形成环' });
    }
    for (const item of value.first_week_plan.items) {
      if (!taskIds.has(item.temp_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['first_week_plan', 'items'],
          message: `首周计划引用了不存在的任务 ${item.temp_id}`,
        });
      }
    }
  });

export type GoalDecompositionDraft = z.infer<typeof goalDecompositionDraftSchema>;

export const goalDecomposePreviewSchema = z
  .object({
    text: z.string().trim().min(1, '请输入要拆解的目标描述').max(5000),
    use_ai: z.boolean().optional(),
    period_type: goalPeriodTypeSchema.optional(),
    period_start: dateSchema.optional(),
    period_end: dateSchema.optional(),
    deadline: dateSchema.nullable().optional(),
    priority: goalPrioritySchema.optional(),
    week_start: dateSchema.optional(),
  })
  .strict();

export type GoalDecomposePreviewInput = z.infer<typeof goalDecomposePreviewSchema>;

export const goalDecomposeApplySchema = z
  .object({
    draft: goalDecompositionDraftSchema,
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

export type GoalDecomposeApplyInput = z.infer<typeof goalDecomposeApplySchema>;

export interface GoalDecomposeAiState {
  requested: boolean;
  status: 'not_requested' | 'no_authorization' | 'used' | 'fallback';
  message: string | null;
}

export interface GoalDecomposePreviewResponse {
  method: 'local' | 'ai' | 'fallback';
  ai: GoalDecomposeAiState;
  draft: GoalDecompositionDraft;
  warnings: string[];
}

export interface GoalDecomposeApplyResponse {
  goal: GoalDetail;
  milestones: GoalMilestone[];
  tasks: Array<Task & { temp_id: string; depends_on_task_ids: string[] }>;
  dependencies: Array<{ task_id: string; depends_on_task_id: string }>;
  first_week_plan: GoalDecompositionDraft['first_week_plan'];
  delegatable_task_ids: string[];
  deduplicated: boolean;
}

// ---------- 迁移/旧数据约束（文档化常量，供前端与测试引用） ----------

export const V14_STORAGE_TABLES = [
  'goals',
  'goal_milestones',
  'goal_links',
  'task_dependencies',
  'weekly_plans',
  'weekly_plan_applications',
  'goal_decomposition_applications',
] as const;
