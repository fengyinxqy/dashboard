import { z } from 'zod';
import { dateSchema } from './schemas';
import type {
  InsightsComparisonReason,
  InsightsComparisonRule,
  InsightsPeriod,
} from './insights';

// ---------- 查询与请求契约 ----------

/** 少于 3 个已记录日视为样本不足：不生成 AI 解读，保留基础周报 */
export const WEEKLY_AI_MIN_RECORDED_DAYS = 3;
export const WEEKLY_SUGGESTION_MIN = 1;
export const WEEKLY_SUGGESTION_MAX = 3;

export const weeklyReportQuerySchema = z.object({ week_start: dateSchema.optional() }).strict();
export type WeeklyReportQuery = z.infer<typeof weeklyReportQuerySchema>;

export const weeklyReportAiRequestSchema = z.object({ week_start: dateSchema.optional() }).strict();
export type WeeklyReportAiRequest = z.infer<typeof weeklyReportAiRequestSchema>;

// ---------- 聚合指标目录 ----------

export const WEEKLY_METRIC_KEYS = [
  'recorded_days',
  'tasks_planned_days',
  'tasks_completed_days',
  'task_completion_rate',
  'unique_tasks_planned',
  'unique_tasks_completed',
  'unique_task_completion_rate',
  'planned_task_minutes',
  'task_focus_minutes',
  'standalone_focus_minutes',
  'focus_minutes_total',
  'focus_ratio',
  'tasks_without_time',
  'time_recorded_rate',
  'habit_checkins',
  'habit_quota_done',
  'habit_quota_expected',
  'habit_quota_rate',
  'ai_archived_deliveries',
  'ai_cycle_median_minutes',
  'ai_returned_events',
  'deferred_task_days',
  'cancelled_task_days',
  'review_final_days',
  'review_draft_days',
  'review_skipped_days',
  'review_no_review_days',
  'review_pending_days',
  'review_final_rate',
  'review_any_rate',
] as const;

export type WeeklyMetricKey = (typeof WEEKLY_METRIC_KEYS)[number];

export type WeeklyReportMetricUnit = 'count' | 'minutes' | 'percent';
export type WeeklyReportDeltaUnit = 'count' | 'minutes' | 'percentage_points';

export interface WeeklyReportInterval {
  start: string;
  end: string;
}

/**
 * 指标证据快照：每条周报条目与 AI 建议都通过它暴露比较区间、指标与数值。
 * 缺失值一律为 null 并带 null_reason，不把未知写成 0。
 */
export interface WeeklyReportMetricSnapshot {
  metric: WeeklyMetricKey;
  label: string;
  unit: WeeklyReportMetricUnit;
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  null_reason: string | null;
  current_interval: WeeklyReportInterval;
  previous_interval: WeeklyReportInterval | null;
  previous_value: number | null;
  previous_null_reason: string | null;
  delta: number | null;
  delta_unit: WeeklyReportDeltaUnit | null;
}

export interface WeeklyReportHighlight {
  key: string;
  title: string;
  text: string;
  evidence: WeeklyReportMetricSnapshot[];
}

export interface WeeklyReportSections {
  achievements: WeeklyReportMetricSnapshot[];
  changes: {
    eligible: boolean;
    rule: InsightsComparisonRule;
    previous_interval: WeeklyReportInterval | null;
    reasons: InsightsComparisonReason[];
    deltas: WeeklyReportMetricSnapshot[];
    note: string | null;
  };
  growth_highlights: WeeklyReportHighlight[];
  leftovers: WeeklyReportMetricSnapshot[];
}

// ---------- AI 解读契约 ----------

export type WeeklyAiStatus =
  | 'not_generated'
  | 'no_authorization'
  | 'insufficient_data'
  | 'offline'
  | 'validation_failed'
  | 'generated';

export interface WeeklyReportSuggestion {
  id: string;
  title: string;
  text: string;
  evidence: WeeklyReportMetricSnapshot[];
}

export interface WeeklyReportAiState {
  status: WeeklyAiStatus;
  message: string;
  channel: {
    configured: boolean;
    name: string | null;
  };
  generated_at: string | null;
  from_cache: boolean;
  suggestions: WeeklyReportSuggestion[];
  validation: {
    passed: boolean;
    issues: string[];
  } | null;
}

export interface WeeklyReportResponse {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
  };
  week: {
    week_start: string;
    week_end: string;
    effective_end: string;
    status: 'in_progress' | 'completed';
    is_current_week: boolean;
    label: string;
  };
  coverage_start: string | null;
  coverage_end: string | null;
  input_digest: string;
  sections: WeeklyReportSections;
  period: InsightsPeriod;
  ai: WeeklyReportAiState;
}
