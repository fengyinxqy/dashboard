import type {
  HabitWithStats,
  InsightsDayState,
  InsightsPeriodKey,
  InsightsPeriodResponse,
} from '@dashboard/shared';

/** 星期编号：1 = 周一 ... 7 = 周日 */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** 习惯口径模式：每周指定星期 vs 现有真实库每周目标天数配额 */
export type HabitScheduleMode = 'scheduled_weekdays' | 'weekly_quota';

/** 单日打卡日历九态 */
export type HabitCalendarDayState =
  | 'done'
  | 'missed'
  | 'rest'
  | 'rest_done'
  | 'pending_today'
  | 'archived_inactive'
  | 'unrecorded'
  | 'before_coverage'
  | 'future';

export type HabitRateNullReason =
  | 'no_due_days'
  | 'no_recorded_days'
  | 'archived_excluded';

export interface HabitInsightRate {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  unit: 'percent';
  null_reason?: HabitRateNullReason;
}

/**
 * 习惯洞察输入模型。
 * - 兼容现有真实库 HabitWithStats（无 scheduled_weekdays / archived_at，按 weekly_quota 回退）
 * - 支持每周指定日期 scheduled_weekdays（1=周一..7=周日）与 archived_at（精确归档日期）
 * - checkins 允许传入未去重数组，引擎会按 (habit_id, date) 去重并记录剔除的重复次数
 */
export interface HabitInsightInput {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  target_days_per_week: number;
  /** 指定每周应打卡星期（1=周一 .. 7=周日）；缺省或为空时回退至每周目标天数配额模式 */
  scheduled_weekdays?: readonly Weekday[] | null;
  archived: boolean;
  /** 可选归档日期（YYYY-MM-DD 或 ISO 时间戳）；缺省时按 ARIE-40 G5 仅保留历史打卡与最长纪录 */
  archived_at?: string | null;
  /** 创建日期（YYYY-MM-DD 或 ISO 时间戳） */
  created_at: string;
  sort_order?: number;
  /** 打卡日期列表（YYYY-MM-DD，可含重复项以验证去重） */
  checkins: readonly string[];
}

export interface HabitInsightsQuery {
  period: InsightsPeriodKey;
  start?: string;
  end?: string;
  /** 日历回看天数：默认 14 天，支持切换 28 天或跟随当前周期 */
  calendar_mode?: '14d' | '28d' | 'period';
}

export interface HabitInsightsComputeOptions {
  /** 业务今日 YYYY-MM-DD（固定 UTC+8，默认从当前时间换算） */
  today?: string;
  /** 固定时区偏移分钟，默认 480（Asia/Shanghai） */
  offset_minutes?: number;
  /** 覆盖起点（来自 /api/insights/period，缺省时由习惯与打卡历史推导） */
  coverage_start?: string | null;
  /** 按日覆盖四态（来自 /api/insights/period） */
  day_states?: Record<string, InsightsDayState>;
  /** 外部统计接口的环比资格（false 时同步禁用整体与单习惯环比） */
  comparison_eligible?: boolean;
  /** 外部不可比原因提示 */
  comparison_block_reason?: string | null;
}

export interface HabitStreakRecord {
  unit: 'due_days' | 'days';
  current: number;
  current_start: string | null;
  current_end: string | null;
  current_dates: string[];
  longest: number;
  longest_start: string | null;
  longest_end: string | null;
  longest_dates: string[];
  today_pending: boolean;
  /** 配额模式下的自然周连续达标周数（ARIE-40 3.3） */
  weekly_quota_current: number | null;
  weekly_quota_longest: number | null;
}

export interface HabitStageProgress {
  status: 'improved' | 'declined' | 'flat' | 'unavailable';
  delta_pp: number | null;
  current_rate: number | null;
  previous_rate: number | null;
  previous_numerator: number | null;
  previous_denominator: number | null;
  previous_start: string | null;
  previous_end: string | null;
  summary_text: string;
  unavailable_reason?: string;
}

export interface HabitCalendarCell {
  date: string;
  weekday: Weekday;
  weekday_label: string;
  state: HabitCalendarDayState;
  checked: boolean;
  raw_checkin_count: number;
  duplicate_deduped: number;
  is_due_day: boolean;
  is_today: boolean;
  in_selected_period: boolean;
  note: string;
}

export interface HabitAuditBreakdown {
  formula: string;
  window_start: string;
  window_effective_end: string;
  settled_due_dates: string[];
  done_due_dates: string[];
  missed_due_dates: string[];
  pending_today_date: string | null;
  rest_done_dates: string[];
  duplicate_dates: Array<{ date: string; raw_count: number; deduped_count: number }>;
  archived_note: string | null;
}

export interface HabitInsightItem {
  id: string;
  name: string;
  icon: string;
  color: string;
  archived: boolean;
  archived_date: string | null;
  created_date: string;
  mode: HabitScheduleMode;
  scheduled_weekdays: Weekday[] | null;
  target_days_per_week: number;
  schedule_label: string;
  rate: HabitInsightRate;
  /** 窗口内应打卡完成天数（配额模式为计入配额的打卡数） */
  done_in_window: number | null;
  /** 窗口内已结算应打卡天数（不含今日未截止；配额模式为预期配额） */
  due_in_window: number | null;
  /** 窗口内漏签天数（指定星期模式） */
  missed_in_window: number;
  /** 窗口内今日待打卡天数（0 或 1，不计入漏签） */
  pending_today_in_window: number;
  /** 窗口内非应打卡日额外打卡次数 */
  rest_done_in_window: number;
  /** 窗口内去重后的有效打卡天数（含非应打卡日加练与历史打卡） */
  unique_checkins_in_window: number;
  /** 窗口内剔除的重复打卡条目数 */
  deduped_duplicates_in_window: number;
  /** 全历史剔除的重复打卡条目数 */
  deduped_duplicates_total: number;
  streak: HabitStreakRecord;
  stage_progress: HabitStageProgress;
  calendar_start: string;
  calendar_end: string;
  calendar: HabitCalendarCell[];
  audit: HabitAuditBreakdown;
}

export interface HabitStreakHighlight {
  habit_id: string;
  habit_name: string;
  value: number;
  unit: 'due_days' | 'days';
  start: string | null;
  end: string | null;
  archived: boolean;
}

export interface HabitInsightsResult {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
    period_key: InsightsPeriodKey;
    period_label: string;
    window_start: string;
    window_effective_end: string;
    window_calendar_end: string;
    previous_start: string | null;
    previous_end: string | null;
    comparison_rule: 'previous_same_weekdays' | 'previous_equal_length_window';
    period_status: 'in_progress' | 'completed';
    has_recorded_days: boolean;
  };
  summary: {
    overall_rate: HabitInsightRate;
    stage_progress: HabitStageProgress;
    active_habits_count: number;
    archived_habits_count: number;
    pending_today_count: number;
    missed_total_in_window: number;
    unique_checkins_in_window: number;
    deduped_duplicates_in_window: number;
    best_current_streak: HabitStreakHighlight | null;
    best_longest_streak: HabitStreakHighlight | null;
  };
  schema_notices: string[];
  items: HabitInsightItem[];
}

export type HabitWithStatsSource = HabitWithStats;
export type InsightsPeriodResponseSource = InsightsPeriodResponse;
