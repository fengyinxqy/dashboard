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

/** 只读加载洞察所需的 12 张业务表（个人工作台数据量级下整表读取可保证口径一致） */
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
  const aiDelegations = await db.prepare<AiDelegationRow>('SELECT * FROM ai_delegations').all();
  const aiFeedback = await db.prepare<AiDelegationFeedbackRow>('SELECT * FROM ai_delegation_feedback').all();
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
