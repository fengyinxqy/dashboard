import { z } from 'zod';
import { dateSchema } from './schemas';

// ---------- 查询参数契约 ----------

/** 洞察业务日固定按东八区（Asia/Shanghai）换算，不依赖运行机器 TZ */
export const INSIGHTS_OFFSET_MINUTES = 480;
export const INSIGHTS_TIMEZONE = 'Asia/Shanghai';
export const INSIGHTS_CUSTOM_MAX_DAYS = 366;

export const insightsPeriodKeySchema = z.enum(['this_week', 'last_7d', 'last_30d', 'custom']);
export type InsightsPeriodKey = z.infer<typeof insightsPeriodKeySchema>;

const DAY_MS = 24 * 60 * 60 * 1000;

function calendarDaysInclusive(start: string, end: string): number {
  const [sy, sm, sd] = start.split('-').map(Number) as [number, number, number];
  const [ey, em, ed] = end.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / DAY_MS) + 1;
}

export const insightsPeriodQuerySchema = z
  .object({
    period: insightsPeriodKeySchema.default('this_week'),
    start: dateSchema.optional(),
    end: dateSchema.optional(),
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
    if (calendarDaysInclusive(value.start, value.end) > INSIGHTS_CUSTOM_MAX_DAYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end'],
        message: `自定义区间最长 ${INSIGHTS_CUSTOM_MAX_DAYS} 天`,
      });
    }
  });

export type InsightsPeriodQuery = z.infer<typeof insightsPeriodQuerySchema>;

// ---------- 响应契约 ----------

export type InsightsDayState = 'future' | 'before_coverage' | 'unrecorded' | 'recorded';
export type InsightsReviewStatus = 'final' | 'draft' | 'skipped' | 'no_review';
/** 窗口内无任何已记录日：该窗口是“未知”，不是“全为零” */
export type InsightsUnknownReason = 'no_recorded_days';

/**
 * 比率：
 * - 分母为 0 时 value=null 且 null_reason=zero_denominator，不输出 0%
 * - 窗口无已记录日时 numerator/denominator/value 均为 null 且 null_reason=no_recorded_days
 */
export interface InsightsRate {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  unit: 'percent';
  null_reason?: 'zero_denominator' | InsightsUnknownReason;
}

export interface InsightsDelta {
  current: number | null;
  previous: number | null;
  delta: number | null;
  unit: 'count' | 'minutes' | 'percentage_points';
  null_reason?: 'missing_value';
}

export interface InsightsCoverage {
  start: string | null;
  end: string | null;
  total_days: number;
  recorded_days: string[];
  unrecorded_days: string[];
  before_coverage_days: string[];
  future_days: string[];
  day_states: Record<string, InsightsDayState>;
}

/** 逐日事实：非 recorded 日的数值字段一律为 null（未知不记作零） */
export interface InsightsDayFact {
  date: string;
  state: InsightsDayState;
  review_status: InsightsReviewStatus | null;
  tasks_planned: number | null;
  tasks_completed: number | null;
  planned_minutes_total: number | null;
  task_focus_minutes: number | null;
  standalone_focus_minutes: number | null;
  focus_minutes_total: number | null;
  tasks_without_time: number | null;
  habit_checkins_raw: number | null;
}

export interface InsightsHabitQuotaWeekHabit {
  habit_id: string;
  target_days_per_week: number;
  active_days: number;
  expected: number;
  raw_done: number;
  counted: number;
}

export interface InsightsHabitQuotaWeek {
  week_start: string;
  week_end: string;
  segment_start: string;
  segment_end: string;
  active_recorded_days: string[];
  expected: number;
  done: number;
  habits: InsightsHabitQuotaWeekHabit[];
}

export interface InsightsHabitQuota {
  done: number | null;
  expected: number | null;
  rate: InsightsRate;
  weeks: InsightsHabitQuotaWeek[];
  unknown_reason: InsightsUnknownReason | null;
}

export interface InsightsAiWindow {
  archived_deliveries: number | null;
  archived_ids: string[];
  cycle_samples: number[];
  cycle_median_minutes: number | null;
  returned_events: number | null;
  returned_ids: string[];
  unknown_reason: InsightsUnknownReason | null;
}

export interface InsightsReviewStats {
  recorded_days: number;
  final_days: number | null;
  draft_days: number | null;
  skipped_days: number | null;
  no_review_days: number | null;
  final_rate: InsightsRate;
  any_rate: InsightsRate;
  unknown_reason: InsightsUnknownReason | null;
}

export interface InsightsPeriodFacts {
  recorded_days: number;
  unknown_reason: InsightsUnknownReason | null;
  tasks_planned_days: number | null;
  tasks_completed_days: number | null;
  task_completion_rate: InsightsRate;
  unique_tasks_planned: number | null;
  unique_tasks_completed: number | null;
  unique_task_completion_rate: InsightsRate;
  planned_task_minutes: number | null;
  task_focus_minutes: number | null;
  standalone_focus_minutes: number | null;
  focus_minutes_total: number | null;
  focus_ratio: InsightsRate;
  tasks_without_time: number | null;
  time_recorded_rate: InsightsRate;
  habit_checkins: number | null;
  habit_quota: InsightsHabitQuota;
  ai: InsightsAiWindow;
  deferred_task_days: number | null;
  cancelled_task_days: number | null;
  review: InsightsReviewStats;
}

export interface InsightsPeriodDetails {
  deferred_ids: string[];
  cancelled_pairs: string[];
  carryover_cancel_pairs: string[];
  direct_cancel_pairs: string[];
  unique_planned_task_ids: string[];
  unique_completed_task_ids: string[];
  unknown_reason: InsightsUnknownReason | null;
}

export interface InsightsPeriodDeltas {
  tasks_completed_days: InsightsDelta;
  tasks_planned_days: InsightsDelta;
  task_completion_rate: InsightsDelta;
  unique_tasks_planned: InsightsDelta;
  unique_tasks_completed: InsightsDelta;
  unique_task_completion_rate: InsightsDelta;
  planned_task_minutes: InsightsDelta;
  focus_minutes_total: InsightsDelta;
  focus_ratio: InsightsDelta;
  tasks_without_time: InsightsDelta;
  time_recorded_rate: InsightsDelta;
  habit_quota_rate: InsightsDelta;
  habit_checkins: InsightsDelta;
  ai_archived_deliveries: InsightsDelta;
  ai_cycle_median_minutes: InsightsDelta;
  deferred_task_days: InsightsDelta;
  cancelled_task_days: InsightsDelta;
  review_final_rate: InsightsDelta;
  review_any_rate: InsightsDelta;
}

export type InsightsComparisonRule = 'previous_same_weekdays' | 'previous_equal_length_window';

export type InsightsComparisonReasonCode =
  | 'empty_current_window'
  | 'current_before_coverage'
  | 'current_unrecorded'
  | 'previous_before_coverage'
  | 'previous_unrecorded'
  | 'previous_future'
  | 'current_no_recorded_days'
  | 'previous_no_recorded_days';

export interface InsightsComparisonReason {
  code: InsightsComparisonReasonCode;
  dates: string[];
}

export interface InsightsPreviousWindow {
  start: string;
  end: string;
  coverage: InsightsCoverage;
  facts: InsightsPeriodFacts;
  days: InsightsDayFact[];
  details: InsightsPeriodDetails;
}

export interface InsightsPeriodComparison {
  eligible: boolean;
  rule: InsightsComparisonRule;
  previous: InsightsPreviousWindow | null;
  reasons: InsightsComparisonReason[];
  deltas: InsightsPeriodDeltas | null;
}

export interface InsightsPeriod {
  key: InsightsPeriodKey;
  label: string;
  start: string;
  effective_end: string;
  calendar_end: string;
  status: 'in_progress' | 'completed';
  coverage: InsightsCoverage;
  facts: InsightsPeriodFacts;
  comparison: InsightsPeriodComparison;
  days: InsightsDayFact[];
  details: InsightsPeriodDetails;
}

export interface InsightsPeriodResponse {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
  };
  coverage_start: string | null;
  coverage_end: string | null;
  period: InsightsPeriod;
}
