// v1.4 前端适配层本地类型。
// 与父单 ARIE-75 的 packages/shared/src/goals-v14.ts 契约保持一致；
// 待 ARIE-75 合入后可由该文件直接替换为 `import type { ... } from '@dashboard/shared'`。

export type GoalPeriodType = 'year' | 'quarter' | 'month' | 'custom';
export type GoalStatus = 'active' | 'paused' | 'completed' | 'archived';
export type GoalPriority = 'low' | 'medium' | 'high';
export type GoalProgressMode = 'task_completion' | 'custom_value';
export type GoalLinkTargetType = 'task' | 'habit' | 'ai_delegation';

export const GOAL_PERIOD_TYPES: readonly GoalPeriodType[] = ['year', 'quarter', 'month', 'custom'];
export const GOAL_STATUSES: readonly GoalStatus[] = ['active', 'paused', 'completed', 'archived'];
export const GOAL_PRIORITIES: readonly GoalPriority[] = ['low', 'medium', 'high'];
export const GOAL_PROGRESS_MODES: readonly GoalProgressMode[] = ['task_completion', 'custom_value'];
export const GOAL_LINK_TARGET_TYPES: readonly GoalLinkTargetType[] = [
  'task',
  'habit',
  'ai_delegation',
];

export const GOAL_CUSTOM_VALUE_MAX = 1_000_000_000_000;
export const GOAL_CUSTOM_UNIT_MAX_LENGTH = 20;
export const GOAL_PERIOD_MAX_DAYS = 3660;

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

export interface GoalMilestoneCreateInput {
  title: string;
  due_date?: string | null;
  sort_order?: number;
}

export interface GoalMilestoneUpdateInput {
  title?: string;
  due_date?: string | null;
  sort_order?: number;
  status?: 'pending' | 'done';
}

export interface GoalLinkCreateInput {
  target_type: GoalLinkTargetType;
  target_id: string;
}

export interface GoalCreateInput {
  title: string;
  description?: string;
  period_type: GoalPeriodType;
  period_start: string;
  period_end?: string;
  deadline?: string | null;
  priority?: GoalPriority;
  progress_mode?: GoalProgressMode;
  custom_value?: number | null;
  custom_target?: number | null;
  custom_unit?: string;
  milestones?: GoalMilestoneCreateInput[];
  links?: GoalLinkCreateInput[];
}

export type GoalUpdateInput = Partial<
  Pick<
    GoalCreateInput,
    | 'title'
    | 'description'
    | 'period_type'
    | 'period_start'
    | 'deadline'
    | 'priority'
    | 'progress_mode'
    | 'custom_value'
    | 'custom_target'
    | 'custom_unit'
  >
> & { period_end?: string | null };

export interface GoalListQuery {
  status?: GoalStatus;
  period_type?: GoalPeriodType;
  priority?: GoalPriority;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface GoalListResult {
  data: Goal[];
  total: number;
}

// ---------- 周规划 ----------

export type WeeklyPlanStatus = 'preview' | 'confirmed' | 'superseded';
export type WeeklyPlanDeferredReason =
  | 'overload'
  | 'dependency'
  | 'delegated'
  | 'already_scheduled';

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

export interface WeeklyPlanPreviewRequest {
  week_start?: string;
  work_start?: string;
  work_end?: string;
  buffer_ratio?: number;
  include_previous_suggestions?: boolean;
}

export interface WeeklyPlanApplyItem {
  task_id: string;
  date: string;
  start_time: string;
  end_time: string;
}

export interface WeeklyPlanDailyFocus {
  date: string;
  focus_task_ids: string[];
}

export interface WeeklyPlanApplyInput {
  baseline_version: string;
  idempotency_key: string;
  items?: WeeklyPlanApplyItem[];
  daily_focus?: WeeklyPlanDailyFocus[];
  write_events?: boolean;
  write_daily_plans?: boolean;
}

export interface WeeklyPlanDailyPlanResult {
  date: string;
  focus_task_ids: string[];
  created: boolean;
  previous_focus_task_ids: string[] | null;
  deduplicated: boolean;
}

export interface WeeklyPlanApplyResult {
  plan: WeeklyPlan;
  created_events: Array<Record<string, unknown>>;
  deduplicated_items: Array<{ task_id: string; date: string; reason: string }>;
  daily_plans: WeeklyPlanDailyPlanResult[];
  deduplicated: boolean;
  applied_at: string;
}

// ---------- 动态重排 ----------

export type ReplanTrigger =
  | 'urgent_insert'
  | 'timeout'
  | 'early_completion'
  | 'consecutive_delay'
  | 'week_unreachable';

export const REPLAN_TRIGGERS: readonly ReplanTrigger[] = [
  'urgent_insert',
  'timeout',
  'early_completion',
  'consecutive_delay',
  'week_unreachable',
];

export type ReplanAction = 'schedule' | 'move' | 'release' | 'defer' | 'keep';

export interface ReplanPreviewRequest {
  week_start?: string;
  trigger: ReplanTrigger;
  task_id?: string;
  buffer_ratio?: number;
}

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

export interface ReplanApplyInput {
  week_start?: string;
  trigger: ReplanTrigger;
  baseline_version: string;
  idempotency_key: string;
  changes: ReplanChange[];
}

export interface ReplanApplyResult extends ReplanPreviewResponse {
  applied: {
    created_events: Array<Record<string, unknown>>;
    moved_events: Array<Record<string, unknown>>;
    released_event_ids: string[];
    deferred_tasks: Array<{
      task_id: string;
      title: string;
      previous_due_date: string | null;
      due_date: string;
    }>;
    kept_task_ids: string[];
    deduplicated_items: Array<{ task_id: string; date: string; reason: string }>;
  };
  deduplicated: boolean;
  applied_at: string;
}

// ---------- 目标洞察 ----------

export interface GoalInsightsRate {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  unit: 'percent';
  null_reason?: 'zero_denominator' | 'no_recorded_days';
}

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
    key: 'this_week' | 'last_7d' | 'last_30d' | 'custom';
    label: string;
    start: string;
    effective_end: string;
    calendar_end: string;
    status: 'in_progress' | 'completed';
  };
  metrics: {
    goal_completion: {
      rate: GoalInsightsRate;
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
      core_share: GoalInsightsRate;
      non_goal_share: GoalInsightsRate;
      policy: {
        dedupe: 'union_intervals';
        core_scope: 'goal_linked_non_archived';
        timezone: 'Asia/Shanghai';
      };
    };
    plan_execution: {
      rate: GoalInsightsRate;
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

export interface DecompositionDraftGoal {
  title: string;
  description: string;
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  deadline: string | null;
  priority: GoalPriority;
  progress_mode: GoalProgressMode;
  custom_value: number | null;
  custom_target: number | null;
  custom_unit: string;
}

export interface DecompositionDraftMilestone {
  temp_id: string;
  title: string;
  due_date: string | null;
  sort_order: number;
}

export interface DecompositionDraftTask {
  temp_id: string;
  title: string;
  description: string;
  estimated_minutes: number;
  priority: GoalPriority;
  due_date: string | null;
  depends_on: string[];
  delegatable: boolean;
  delegate_hint: string | null;
  first_week: boolean;
}

export interface DecompositionFirstWeekPlanItem {
  temp_id: string;
  date: string;
  suggested_minutes: number;
}

export interface DecompositionFirstWeekPlan {
  week_start: string;
  week_end: string;
  items: DecompositionFirstWeekPlanItem[];
  total_minutes: number;
  note: string;
}

export interface GoalDecompositionDraft {
  goal: DecompositionDraftGoal;
  milestones: DecompositionDraftMilestone[];
  tasks: DecompositionDraftTask[];
  first_week_plan: DecompositionFirstWeekPlan;
}

export interface GoalDecomposePreviewInput {
  text: string;
  use_ai?: boolean;
  period_type?: GoalPeriodType;
  period_start?: string;
  period_end?: string;
  deadline?: string | null;
  priority?: GoalPriority;
  week_start?: string;
}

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

export interface GoalDecomposeApplyInput {
  draft: GoalDecompositionDraft;
  idempotency_key?: string;
}

export interface GoalDecomposeApplyResponse {
  goal: GoalDetail;
  milestones: GoalMilestone[];
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    due_date: string | null;
    estimated_minutes: number | null;
    temp_id: string;
    depends_on_task_ids: string[];
  }>;
  dependencies: Array<{ task_id: string; depends_on_task_id: string }>;
  first_week_plan: GoalDecompositionDraft['first_week_plan'];
  delegatable_task_ids: string[];
  deduplicated: boolean;
}
