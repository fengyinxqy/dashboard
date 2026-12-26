import type {
  InsightsComparisonReason,
  InsightsComparisonRule,
  InsightsCoverage,
  InsightsDayState,
  InsightsDelta,
  InsightsPeriodKey,
  InsightsRate,
  InsightsReviewStatus,
  InsightsUnknownReason,
} from './insights';
import type { TaskPriority, TaskStatus } from './schemas';

export type InsightsFocusSlotKey =
  | 'dawn'
  | 'early_morning'
  | 'morning'
  | 'midday'
  | 'afternoon'
  | 'evening'
  | 'late_night';

export interface InsightsFocusSlot {
  key: InsightsFocusSlotKey;
  label: string;
  range: string;
  minutes: number | null;
  session_count: number | null;
  share_percent: number | null;
}

export interface InsightsFocusSlotsSummary {
  unknown_reason: InsightsUnknownReason | null;
  total_minutes: number | null;
  slot_allocated_minutes: number | null;
  snapshot_drift_minutes: number;
  slots: InsightsFocusSlot[];
}

export interface InsightsTimeExecutionDay {
  date: string;
  state: InsightsDayState;
  review_status: InsightsReviewStatus | null;
  planned_minutes_total: number | null;
  task_focus_minutes: number | null;
  standalone_focus_minutes: number | null;
  focus_minutes_total: number | null;
  tasks_planned: number | null;
  tasks_completed: number | null;
  tasks_without_time: number | null;
  deferred_count: number | null;
  cross_midnight_focus_minutes: number | null;
}

export interface InsightsTaskPlannedSegment {
  event_id: string;
  date: string;
  start_time: string;
  end_time: string;
  minutes: number;
}

export interface InsightsTaskFocusSplit {
  session_id: string;
  date: string;
  minutes: number;
  in_window: boolean;
}

export interface InsightsTaskExecutionRow {
  task_id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  completed_at: string | null;
  completed_in_window: boolean;
  is_ai_delegated: boolean;
  exists_in_db: boolean;
  source_snapshot_only: boolean;
  planned_minutes: number | null;
  planned_segments_count: number;
  planned_segments: InsightsTaskPlannedSegment[];
  focus_minutes: number | null;
  focus_sessions_count: number;
  pause_minutes: number;
  cross_midnight_split: boolean;
  cross_midnight_allocations: InsightsTaskFocusSplit[];
  untimed: boolean;
  /** 仅当计划时长与有效专注时长均存在且 > 0 时计算；未计时返回 null（不算节省） */
  variance_minutes: number | null;
  /** 未计时或无计划时长时返回 null，严禁把未计时记作节省 */
  saved_minutes: number | null;
  deferred_count: number;
  deferred_dates: string[];
  is_backlog: boolean;
  overdue_days: number | null;
  dates: string[];
  notes: string[];
}

export type InsightsBacklogReason = 'overdue' | 'deferred' | 'overdue_and_deferred';

export interface InsightsBacklogItem {
  task_id: string;
  title: string;
  priority: TaskPriority;
  due_date: string | null;
  overdue_days: number | null;
  deferred_count_in_window: number;
  deferred_count_total: number;
  last_deferred_date: string | null;
  reason: InsightsBacklogReason;
}

export interface InsightsBacklogSummary {
  deferred_task_days: number | null;
  cancelled_task_days: number | null;
  overdue_count: number;
  deferred_uncompleted_count: number;
  backlog_count: number;
  items: InsightsBacklogItem[];
}

export interface InsightsTimeExecutionDeltas {
  planned_task_minutes: InsightsDelta;
  focus_minutes_total: InsightsDelta;
  focus_ratio: InsightsDelta;
  task_completion_rate: InsightsDelta;
  unique_task_completion_rate: InsightsDelta;
  deferred_task_days: InsightsDelta;
  time_recorded_rate: InsightsDelta;
}

export interface InsightsTimeExecutionTrend {
  daily_trend_enabled: boolean;
  daily_trend_disabled_reason: string | null;
  comparison_enabled: boolean;
  comparison_rule: InsightsComparisonRule;
  comparison_disabled_reasons: InsightsComparisonReason[];
  comparison_disabled_summary: string | null;
  deltas: InsightsTimeExecutionDeltas | null;
  long_range_trend_required: boolean;
  long_range_trend_enabled: boolean;
  long_range_trend_disabled_reason: string | null;
}

export interface InsightsTimeExecutionSummary {
  recorded_days: number;
  unknown_reason: InsightsUnknownReason | null;
  planned_task_minutes: number | null;
  task_focus_minutes: number | null;
  standalone_focus_minutes: number | null;
  focus_minutes_total: number | null;
  focus_ratio: InsightsRate;
  pause_excluded_minutes: number | null;
  tasks_planned_days: number | null;
  tasks_completed_days: number | null;
  task_completion_rate: InsightsRate;
  unique_tasks_planned: number | null;
  unique_tasks_completed: number | null;
  unique_task_completion_rate: InsightsRate;
  tasks_without_time: number | null;
  /** 窗口内未开启专注计时的去重任务总数（与 focus_timing_coverage_rate 的未覆盖数和「未计时」筛选一致；无已记录日返回 null） */
  untimed_tasks: number | null;
  /** untimed_tasks 的子集：仅计有排期时长或周期内已完成的未计时去重任务（无已记录日返回 null） */
  untimed_planned_tasks: number | null;
  time_recorded_rate: InsightsRate;
  focus_timing_coverage_rate: InsightsRate;
  deferred_task_days: number | null;
  cancelled_task_days: number | null;
  backlog_count: number;
  overdue_count: number;
}

export interface InsightsCoverageExplanation {
  recorded_days: number;
  total_days: number;
  date_coverage_rate: InsightsRate;
  unrecorded_days: string[];
  before_coverage_days: string[];
  future_days: string[];
  coverage_start: string | null;
  time_recorded_rate: InsightsRate;
  focus_timing_coverage_rate: InsightsRate;
  tasks_without_time: number | null;
  /** 窗口内未开启专注计时的去重任务总数（与「未计时」筛选一致；无已记录日返回 null） */
  untimed_tasks: number | null;
  /** untimed_tasks 的子集：仅计有排期时长或周期内已完成的未计时去重任务（无已记录日返回 null） */
  untimed_planned_tasks: number | null;
  rules_notes: string[];
}

export interface InsightsTimeExecutionResponse {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
  };
  coverage_start: string | null;
  coverage_end: string | null;
  period: {
    key: InsightsPeriodKey;
    label: string;
    start: string;
    effective_end: string;
    calendar_end: string;
    status: 'in_progress' | 'completed';
    coverage: InsightsCoverage;
  };
  summary: InsightsTimeExecutionSummary;
  trend: InsightsTimeExecutionTrend;
  daily_series: InsightsTimeExecutionDay[];
  focus_slots: InsightsFocusSlotsSummary;
  tasks: InsightsTaskExecutionRow[];
  backlog: InsightsBacklogSummary;
  coverage_explanation: InsightsCoverageExplanation;
}
