import type { Db } from '../../db';
import type {
  AiDelegationFeedbackRow,
  AiDelegationRow,
  CarryoverRow,
  DailyPlanRow,
  DailyReviewRow,
  EventRow,
  FocusSessionRow,
  HabitCheckinRow,
  HabitRow,
  ScheduleSuggestionRow,
  TaskRow,
} from '../../db/mappers';

export interface TaskSnapshotRow {
  date: string;
  task_id: string;
  snapshot_json: string;
  captured_at: string;
}

export interface InsightsSource {
  tasks: TaskRow[];
  events: EventRow[];
  focusSessions: FocusSessionRow[];
  habits: HabitRow[];
  habitCheckins: HabitCheckinRow[];
  dailyPlans: DailyPlanRow[];
  carryovers: CarryoverRow[];
  taskSnapshots: TaskSnapshotRow[];
  dailyReviews: DailyReviewRow[];
  scheduleSuggestions: ScheduleSuggestionRow[];
  aiDelegations: AiDelegationRow[];
  aiFeedback: AiDelegationFeedbackRow[];
}

/**
 * 只读加载洞察所需的 12 张业务表（个人工作台数据量级下整表读取可保证口径一致）。
 * 不可访问（accessible != 1）的 AI 委派及其关联 feedback 在加载阶段即过滤，
 * 不参与覆盖日期、任务归属或任何用户侧汇总，也不在响应中暴露 ID 或数量。
 */
export async function loadInsightsSource(db: Db): Promise<InsightsSource> {
  const tasks = await db.prepare<TaskRow>('SELECT * FROM tasks').all();
  const events = await db.prepare<EventRow>('SELECT * FROM events').all();
  const focusSessions = await db.prepare<FocusSessionRow>('SELECT * FROM focus_sessions').all();
  const habits = await db.prepare<HabitRow>('SELECT * FROM habits').all();
  const habitCheckins = await db.prepare<HabitCheckinRow>('SELECT * FROM habit_checkins').all();
  const dailyPlans = await db.prepare<DailyPlanRow>('SELECT * FROM daily_plans').all();
  const carryovers = await db.prepare<CarryoverRow>('SELECT * FROM daily_plan_carryovers').all();
  const taskSnapshots = await db.prepare<TaskSnapshotRow>('SELECT * FROM daily_task_snapshots').all();
  const dailyReviews = await db.prepare<DailyReviewRow>('SELECT * FROM daily_reviews').all();
  const scheduleSuggestions = await db.prepare<ScheduleSuggestionRow>('SELECT * FROM schedule_suggestions').all();
  const allDelegations = await db.prepare<AiDelegationRow>('SELECT * FROM ai_delegations').all();
  const aiDelegations = allDelegations.filter((row) => Number(row.accessible) === 1);
  const accessibleDelegationIds = new Set(aiDelegations.map((row) => row.id));
  const allFeedback = await db.prepare<AiDelegationFeedbackRow>('SELECT * FROM ai_delegation_feedback').all();
  const aiFeedback = allFeedback.filter((row) => accessibleDelegationIds.has(row.delegation_id));
  return {
    tasks,
    events,
    focusSessions,
    habits,
    habitCheckins,
    dailyPlans,
    carryovers,
    taskSnapshots,
    dailyReviews,
    scheduleSuggestions,
    aiDelegations,
    aiFeedback,
  };
}
