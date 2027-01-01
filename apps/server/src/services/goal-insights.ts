import {
  INSIGHTS_CUSTOM_MAX_DAYS,
  INSIGHTS_OFFSET_MINUTES,
  INSIGHTS_TIMEZONE,
  type GoalInsightGoalItem,
  type GoalInsightStalledItem,
  type GoalInsightsQuery,
  type GoalInsightsResponse,
  type GoalStatus,
  type InsightsPeriodKey,
  type InsightsRate,
  type WeeklyPlanSuggestion,
} from '@dashboard/shared';
import type { Db } from '../db';
import {
  parseJsonColumn,
  type AiDelegationRow,
  type DailyPlanRow,
  type FocusSessionRow,
  type HabitCheckinRow,
  type TaskRow,
} from '../db/mappers';
import { addDays, compareDates, daysBetween } from '../dates';
import { AppError } from '../errors';
import { resolveSessionIntervals } from './insights/compute';
import {
  dayEndMs,
  dayStartMs,
  localDate,
  localDateFromMs,
  minDate,
  mondayOf,
  roundTo,
} from './insights/time';
import { listGoals, type GoalLinkRow, type GoalMilestoneRow, type GoalRow } from './goals';

export interface GoalInsightsOptions {
  nowMs?: number;
}

export interface GoalInsightsWindow {
  key: InsightsPeriodKey;
  label: string;
  start: string;
  calendar_end: string;
  today: string;
}

const PERIOD_LABELS: Record<InsightsPeriodKey, string> = {
  this_week: '本周（自然周，周一至周日）',
  last_7d: '近 7 天（滚动窗口）',
  last_30d: '近 30 天（滚动窗口）',
  custom: '自定义区间',
};

function percentRate(numerator: number, denominator: number): InsightsRate {
  if (denominator <= 0) {
    return { numerator: 0, denominator: 0, value: null, unit: 'percent', null_reason: 'zero_denominator' };
  }
  return {
    numerator: roundTo(numerator, 1),
    denominator: roundTo(denominator, 1),
    value: roundTo((numerator / denominator) * 100, 1),
    unit: 'percent',
  };
}

function resolveWindow(query: GoalInsightsQuery, today: string): GoalInsightsWindow {
  switch (query.period) {
    case 'this_week': {
      const start = mondayOf(today);
      return {
        key: 'this_week',
        label: PERIOD_LABELS.this_week,
        start,
        calendar_end: addDays(start, 6),
        today,
      };
    }
    case 'last_7d':
      return {
        key: 'last_7d',
        label: PERIOD_LABELS.last_7d,
        start: addDays(today, -6),
        calendar_end: today,
        today,
      };
    case 'last_30d':
      return {
        key: 'last_30d',
        label: PERIOD_LABELS.last_30d,
        start: addDays(today, -29),
        calendar_end: today,
        today,
      };
    case 'custom': {
      if (!query.start || !query.end) throw AppError.badRequest('自定义区间需要 start 和 end');
      if (compareDates(query.start, query.end) > 0) throw AppError.badRequest('start 不能晚于 end');
      if (daysBetween(query.start, query.end) + 1 > INSIGHTS_CUSTOM_MAX_DAYS) {
        throw AppError.badRequest(`自定义区间最长 ${INSIGHTS_CUSTOM_MAX_DAYS} 天`);
      }
      return { key: 'custom', label: PERIOD_LABELS.custom, start: query.start, calendar_end: query.end, today };
    }
  }
}

function parseFocusIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const parsed = parseJsonColumn<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

interface UnionInterval {
  start: number;
  end: number;
}

function unionMs(intervals: UnionInterval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let currentStart = sorted[0]!.start;
  let currentEnd = sorted[0]!.end;
  for (let index = 1; index < sorted.length; index += 1) {
    const item = sorted[index]!;
    if (item.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, item.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = item.start;
      currentEnd = item.end;
    }
  }
  total += currentEnd - currentStart;
  return total;
}

function clipIntervals(
  rows: FocusSessionRow[],
  windowStartMs: number,
  windowEndMs: number,
  predicate?: (row: FocusSessionRow) => boolean,
): UnionInterval[] {
  const clipped: UnionInterval[] = [];
  for (const row of rows) {
    if (row.status !== 'completed' || row.mode !== 'focus') continue;
    if (predicate && !predicate(row)) continue;
    for (const interval of resolveSessionIntervals(row)) {
      const start = Math.max(interval.start, windowStartMs);
      const end = Math.min(interval.end, windowEndMs);
      if (end > start) clipped.push({ start, end });
    }
  }
  return clipped;
}

function nextWeekOf(effectiveEnd: string): { week_start: string; week_end: string } {
  const weekStart = addDays(mondayOf(effectiveEnd), 7);
  return { week_start: weekStart, week_end: addDays(weekStart, 6) };
}

interface SuggestionInput {
  goalCompletion: GoalInsightsResponse['metrics']['goal_completion'];
  investment: GoalInsightsResponse['metrics']['investment'];
  planExecution: GoalInsightsResponse['metrics']['plan_execution'];
  stalled: GoalInsightsResponse['stalled_goals'];
  aiCompleted: GoalInsightsResponse['ai_completed'];
  activeGoalCount: number;
  nextWeek: { week_start: string; week_end: string };
}

function buildNextWeekSuggestions(input: SuggestionInput): WeeklyPlanSuggestion[] {
  const { goalCompletion, investment, planExecution, stalled, aiCompleted, nextWeek } = input;
  const suggestions: Array<WeeklyPlanSuggestion & { rank: number }> = [];

  if (goalCompletion.goals_due > 0 || goalCompletion.goals_overdue > 0) {
    const dueText =
      goalCompletion.goals_due > 0
        ? `上周有 ${goalCompletion.goals_due} 个到期目标，按期完成 ${goalCompletion.goals_completed_on_time} 个${
            goalCompletion.goals_overdue > 0 ? `，仍有 ${goalCompletion.goals_overdue} 个逾期未完成` : ''
          }。`
        : `当前有 ${goalCompletion.goals_overdue} 个逾期未完成的目标。`;
    suggestions.push({
      id: `v14:goal_due:${nextWeek.week_start}`,
      action: 'focus_due_goals',
      title: '聚焦到期目标',
      text: `${dueText}下周排程优先为这些目标预留时间。`,
      evidence: [
        { metric: 'goals_due', value: goalCompletion.goals_due, unit: 'count' },
        { metric: 'goals_completed_on_time', value: goalCompletion.goals_completed_on_time, unit: 'count' },
        { metric: 'goals_overdue', value: goalCompletion.goals_overdue, unit: 'count' },
      ],
      priority: goalCompletion.goals_overdue > 0 ? 'high' : 'medium',
      rank: 0,
    });
  }

  if (stalled.count > 0) {
    suggestions.push({
      id: `v14:stalled:${nextWeek.week_start}`,
      action: 'restart_stalled_goals',
      title: '重启停滞目标',
      text: `有 ${stalled.count} 个进行中的目标超过 ${stalled.stall_days} 天没有进展，下周为它们安排最小的下一步行动。`,
      evidence: [{ metric: 'stalled_goals', value: stalled.count, unit: 'count' }],
      priority: stalled.count >= 2 ? 'high' : 'medium',
      rank: 1,
    });
  }

  if (
    investment.total_focus_minutes > 0 &&
    investment.non_goal_share.value !== null &&
    investment.non_goal_share.value >= 50
  ) {
    suggestions.push({
      id: `v14:non_goal:${nextWeek.week_start}`,
      action: 'protect_goal_time',
      title: '提高目标投入占比',
      text: `上周非目标专注占比 ${investment.non_goal_share.value}%，目标相关核心投入 ${investment.core_focus_minutes} 分钟。下周优先保障核心目标的专注时段。`,
      evidence: [
        { metric: 'non_goal_share', value: investment.non_goal_share.value, unit: 'percent' },
        { metric: 'core_focus_minutes', value: investment.core_focus_minutes, unit: 'minutes' },
        { metric: 'total_focus_minutes', value: investment.total_focus_minutes, unit: 'minutes' },
      ],
      priority: 'medium',
      rank: 2,
    });
  }

  if (
    planExecution.planned_items > 0 &&
    planExecution.rate.value !== null &&
    planExecution.rate.value < 60
  ) {
    suggestions.push({
      id: `v14:plan_execution:${nextWeek.week_start}`,
      action: 'tighten_plan',
      title: '收敛每日计划粒度',
      text: `上周每日计划执行率 ${planExecution.rate.value}%（${planExecution.completed_items}/${planExecution.planned_items}），下周每天最多安排 3 个可完成重点。`,
      evidence: [
        { metric: 'plan_execution_rate', value: planExecution.rate.value, unit: 'percent' },
        { metric: 'plan_execution_completed', value: planExecution.completed_items, unit: 'count' },
        { metric: 'plan_execution_planned', value: planExecution.planned_items, unit: 'count' },
      ],
      priority: 'medium',
      rank: 3,
    });
  }

  if (aiCompleted.count > 0) {
    suggestions.push({
      id: `v14:ai_completed:${nextWeek.week_start}`,
      action: 'review_ai_completions',
      title: '复盘 AI 完成项',
      text: `上周有 ${aiCompleted.count} 项 AI 委派完成${
        aiCompleted.goal_linked_count > 0 ? `，其中 ${aiCompleted.goal_linked_count} 项关联目标` : ''
      }，下周验收后把成果转入下一步任务。`,
      evidence: [
        { metric: 'ai_completed_count', value: aiCompleted.count, unit: 'count' },
        { metric: 'ai_completed_goal_linked', value: aiCompleted.goal_linked_count, unit: 'count' },
      ],
      priority: 'low',
      rank: 4,
    });
  }

  if (suggestions.length === 0) {
    suggestions.push({
      id: `v14:keep_rhythm:${nextWeek.week_start}`,
      action: 'keep_goal_rhythm',
      title: input.activeGoalCount > 0 ? '保持目标推进节奏' : '设定下周重点目标',
      text:
        input.activeGoalCount > 0
          ? '上周没有到期或停滞目标，下周继续保持节奏推进进行中的目标。'
          : '当前没有进行中的目标，下周先设定 1–3 个可衡量的重点目标。',
      evidence: [{ metric: 'active_goals', value: input.activeGoalCount, unit: 'count' }],
      priority: 'low',
      rank: 5,
    });
  }

  const priorityOrder = { high: 0, medium: 1, low: 2 } as const;
  return suggestions
    .sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.rank - b.rank)
    .slice(0, 4)
    .map(({ rank: _rank, ...rest }) => rest);
}

export async function computeGoalInsights(
  db: Db,
  window: GoalInsightsWindow,
  stallDays: number,
): Promise<GoalInsightsResponse> {
  const offset = INSIGHTS_OFFSET_MINUTES;
  const effectiveEnd = minDate(window.calendar_end, window.today) as string;
  const status: 'in_progress' | 'completed' =
    compareDates(window.calendar_end, window.today) > 0 ? 'in_progress' : 'completed';

  const goalRows = await db.prepare<GoalRow>('SELECT * FROM goals').all();
  const milestoneRows = await db.prepare<GoalMilestoneRow>('SELECT * FROM goal_milestones').all();
  const linkRows = await db.prepare<GoalLinkRow>('SELECT * FROM goal_links').all();
  const taskRows = await db.prepare<TaskRow>('SELECT * FROM tasks').all();
  const focusRows = await db.prepare<FocusSessionRow>('SELECT * FROM focus_sessions').all();
  const planRows = await db.prepare<DailyPlanRow>('SELECT * FROM daily_plans').all();
  const delegationRows = await db.prepare<AiDelegationRow>('SELECT * FROM ai_delegations').all();
  const checkinRows = await db.prepare<HabitCheckinRow>('SELECT * FROM habit_checkins').all();

  const taskById = new Map(taskRows.map((row) => [row.id, row]));
  const goalById = new Map(goalRows.map((row) => [row.id, row]));
  const nonArchivedGoalIds = new Set(goalRows.filter((row) => row.status !== 'archived').map((row) => row.id));
  const linksByGoal = new Map<string, GoalLinkRow[]>();
  const linkByTarget = new Map<string, GoalLinkRow>();
  for (const link of linkRows) {
    const list = linksByGoal.get(link.goal_id) ?? [];
    list.push(link);
    linksByGoal.set(link.goal_id, list);
    linkByTarget.set(`${link.target_type}:${link.target_id}`, link);
  }
  const milestonesByGoal = new Map<string, GoalMilestoneRow[]>();
  for (const milestone of milestoneRows) {
    const list = milestonesByGoal.get(milestone.goal_id) ?? [];
    list.push(milestone);
    milestonesByGoal.set(milestone.goal_id, list);
  }
  const coreTaskIds = new Set<string>();
  for (const link of linkRows) {
    if (link.target_type === 'task' && nonArchivedGoalIds.has(link.goal_id)) coreTaskIds.add(link.target_id);
  }

  // ---------- 目标完成率 ----------
  const goalsDue = goalRows
    .filter((row) => row.status !== 'archived')
    .filter((row) => {
      const deadline = row.deadline ?? row.period_end;
      return compareDates(deadline, window.start) >= 0 && compareDates(deadline, effectiveEnd) <= 0;
    });
  const goalIdsDue: string[] = [];
  const goalIdsCompleted: string[] = [];
  const goalIdsCompletedOnTime: string[] = [];
  const goalIdsOverdue: string[] = [];
  for (const row of goalsDue) {
    const deadline = row.deadline ?? row.period_end;
    goalIdsDue.push(row.id);
    if (row.status === 'completed') {
      goalIdsCompleted.push(row.id);
      const completedDate = localDate(row.completed_at, offset);
      if (completedDate && compareDates(completedDate, deadline) <= 0) {
        goalIdsCompletedOnTime.push(row.id);
      }
    }
  }
  for (const row of goalRows) {
    if (row.status !== 'active' && row.status !== 'paused') continue;
    const deadline = row.deadline ?? row.period_end;
    if (compareDates(deadline, window.today) < 0) goalIdsOverdue.push(row.id);
  }
  const goalCompletion = {
    rate: percentRate(goalIdsCompletedOnTime.length, goalIdsDue.length),
    goals_due: goalIdsDue.length,
    goals_completed: goalIdsCompleted.length,
    goals_completed_on_time: goalIdsCompletedOnTime.length,
    goals_overdue: goalIdsOverdue.length,
    goal_ids_due: goalIdsDue.sort(),
    goal_ids_completed: goalIdsCompleted.sort(),
    goal_ids_completed_on_time: goalIdsCompletedOnTime.sort(),
    goal_ids_overdue: goalIdsOverdue.sort(),
  };

  // ---------- 核心投入 / 非目标占比（区间并集去重） ----------
  const windowStartMs = dayStartMs(window.start, offset);
  const windowEndMs = dayEndMs(effectiveEnd, offset);
  const allIntervals = clipIntervals(focusRows, windowStartMs, windowEndMs);
  const totalMs = unionMs(allIntervals);
  const coreIntervals = clipIntervals(focusRows, windowStartMs, windowEndMs, (row) =>
    row.task_id !== null && coreTaskIds.has(row.task_id),
  );
  const coreMs = unionMs(coreIntervals);
  const nonGoalMs = Math.max(0, totalMs - coreMs);
  const totalFocusMinutes = roundTo(totalMs / 60_000, 1);
  const coreFocusMinutes = roundTo(coreMs / 60_000, 1);
  const nonGoalFocusMinutes = roundTo(nonGoalMs / 60_000, 1);
  const investment = {
    total_focus_minutes: totalFocusMinutes,
    core_focus_minutes: coreFocusMinutes,
    non_goal_focus_minutes: nonGoalFocusMinutes,
    core_share: totalFocusMinutes > 0 ? percentRate(coreFocusMinutes, totalFocusMinutes) : percentRate(0, 0),
    non_goal_share: totalFocusMinutes > 0 ? percentRate(nonGoalFocusMinutes, totalFocusMinutes) : percentRate(0, 0),
    policy: {
      dedupe: 'union_intervals' as const,
      core_scope: 'goal_linked_non_archived' as const,
      timezone: 'Asia/Shanghai' as const,
    },
  };

  // ---------- 计划执行率（daily_plans focus_task_ids） ----------
  const plannedPairs: string[] = [];
  const completedPairs: string[] = [];
  const seenPairs = new Set<string>();
  for (const plan of planRows) {
    if (plan.skipped_at !== null) continue;
    if (compareDates(plan.date, window.start) < 0) continue;
    if (compareDates(plan.date, effectiveEnd) > 0) continue;
    if (compareDates(plan.date, window.today) > 0) continue;
    for (const taskId of parseFocusIds(plan.focus_task_ids)) {
      const pair = `${plan.date}|${taskId}`;
      if (seenPairs.has(pair)) continue;
      seenPairs.add(pair);
      plannedPairs.push(pair);
      const task = taskById.get(taskId);
      if (!task || task.cancelled_at || task.status !== 'done' || !task.completed_at) continue;
      const completedDate = localDate(task.completed_at, offset);
      if (completedDate && compareDates(completedDate, plan.date) <= 0) completedPairs.push(pair);
    }
  }
  plannedPairs.sort();
  completedPairs.sort();
  const planExecution = {
    rate: percentRate(completedPairs.length, plannedPairs.length),
    planned_items: plannedPairs.length,
    completed_items: completedPairs.length,
    planned_pairs: plannedPairs,
    completed_pairs: completedPairs,
    policy: {
      source: 'daily_plan_focus_task_ids' as const,
      completed_basis: 'completed_by_planned_day_end' as const,
    },
  };

  // ---------- 停滞目标 ----------
  const focusDatesByTask = new Map<string, string[]>();
  for (const session of focusRows) {
    if (session.status !== 'completed' || session.mode !== 'focus' || !session.task_id) continue;
    const date = localDate(session.started_at, offset);
    if (!date) continue;
    const list = focusDatesByTask.get(session.task_id) ?? [];
    list.push(date);
    focusDatesByTask.set(session.task_id, list);
  }
  const checkinDatesByHabit = new Map<string, string[]>();
  for (const checkin of checkinRows) {
    const list = checkinDatesByHabit.get(checkin.habit_id) ?? [];
    list.push(checkin.date);
    checkinDatesByHabit.set(checkin.habit_id, list);
  }
  const stalledItems: GoalInsightStalledItem[] = [];
  for (const goal of goalRows) {
    if (goal.status !== 'active' || compareDates(goal.deadline ?? goal.period_end, window.today) < 0) continue;
    const dates: string[] = [];
    const createdDate = localDate(goal.created_at, offset);
    if (createdDate) dates.push(createdDate);
    const updatedDate = localDate(goal.updated_at, offset);
    if (updatedDate) dates.push(updatedDate);
    for (const link of linksByGoal.get(goal.id) ?? []) {
      if (link.target_type === 'task') {
        const task = taskById.get(link.target_id);
        if (task?.completed_at) {
          const date = localDate(task.completed_at, offset);
          if (date) dates.push(date);
        }
        for (const date of focusDatesByTask.get(link.target_id) ?? []) dates.push(date);
      } else if (link.target_type === 'habit') {
        for (const date of checkinDatesByHabit.get(link.target_id) ?? []) dates.push(date);
      }
    }
    for (const milestone of milestonesByGoal.get(goal.id) ?? []) {
      if (milestone.completed_at) {
        const date = localDate(milestone.completed_at, offset);
        if (date) dates.push(date);
      }
    }
    const pastDates = dates.filter((date) => compareDates(date, window.today) <= 0);
    const lastActivityDate = pastDates.length > 0 ? (pastDates.sort(compareDates).at(-1) as string) : createdDate ?? window.today;
    const daysSince = daysBetween(lastActivityDate, window.today);
    if (daysSince < stallDays) continue;
    const goalProgress = computeGoalProgress(goal, linksByGoal.get(goal.id) ?? [], taskById);
    stalledItems.push({
      goal_id: goal.id,
      title: goal.title,
      priority: goal.priority,
      progress_percent: goalProgress,
      effective_deadline: goal.deadline ?? goal.period_end,
      days_since_activity: daysSince,
      last_activity_date: lastActivityDate,
      reason: `已连续 ${daysSince} 天没有目标更新、关联任务完成、专注投入、习惯打卡或里程碑完成记录`,
    });
  }
  stalledItems.sort((a, b) => b.days_since_activity - a.days_since_activity || a.goal_id.localeCompare(b.goal_id));
  const stalled = { stall_days: stallDays, count: stalledItems.length, items: stalledItems };

  // ---------- AI 完成量 ----------
  const aiCompletedIds: string[] = [];
  const aiGoalLinkedIds: string[] = [];
  for (const row of delegationRows) {
    if (Number(row.accessible) !== 1) continue;
    if (row.status !== 'archived' || !row.archived_at) continue;
    const date = localDate(row.archived_at, offset);
    if (!date || compareDates(date, window.start) < 0 || compareDates(date, effectiveEnd) > 0) continue;
    aiCompletedIds.push(row.id);
    if (row.source_task_id && coreTaskIds.has(row.source_task_id)) aiGoalLinkedIds.push(row.id);
  }
  aiCompletedIds.sort();
  aiGoalLinkedIds.sort();
  const aiCompleted = {
    count: aiCompletedIds.length,
    goal_linked_count: aiGoalLinkedIds.length,
    ids: aiCompletedIds,
    goal_linked_ids: aiGoalLinkedIds,
    policy: {
      accessible_only: true as const,
      basis: 'archived_at' as const,
      goal_linked_scope: 'goal_linked_non_archived' as const,
    },
  };

  // ---------- 目标列表（查询时过滤归档并读完全部分页，避免 500 条静默截断） ----------
  const goalItems: GoalInsightGoalItem[] = [];
  const pageSize = 500;
  let pageOffset = 0;
  while (true) {
    const page = await listGoals(db, { exclude_archived: true, limit: pageSize, offset: pageOffset });
    for (const item of page.items) {
      if (item.status === 'archived') continue;
      const goal = goalById.get(item.id);
      if (!goal) continue;
      const taskIds = (linksByGoal.get(goal.id) ?? [])
        .filter((link) => link.target_type === 'task')
        .map((link) => link.target_id);
      const taskIdSet = new Set(taskIds);
      const goalCoreMs = unionMs(
        clipIntervals(focusRows, windowStartMs, windowEndMs, (row) =>
          row.task_id !== null && taskIdSet.has(row.task_id),
        ),
      );
      goalItems.push({
        goal_id: item.id,
        title: item.title,
        status: item.status as GoalStatus,
        period_type: item.period_type,
        period_start: item.period_start,
        period_end: item.period_end,
        effective_deadline: item.effective_deadline,
        progress_percent: item.progress_percent,
        invested_minutes: item.invested_minutes,
        core_focus_minutes: roundTo(goalCoreMs / 60_000, 1),
      });
    }
    pageOffset += page.items.length;
    if (page.items.length < pageSize || pageOffset >= page.total) break;
  }
  goalItems.sort(
    (a, b) => compareDates(a.effective_deadline, b.effective_deadline) || a.goal_id.localeCompare(b.goal_id),
  );

  const nextWeek = nextWeekOf(effectiveEnd);
  const activeGoalCount = goalRows.filter((row) => row.status === 'active').length;
  const nextWeekSuggestions = buildNextWeekSuggestions({
    goalCompletion,
    investment,
    planExecution,
    stalled,
    aiCompleted,
    activeGoalCount,
    nextWeek,
  });

  return {
    meta: { today: window.today, timezone: INSIGHTS_TIMEZONE, offset_minutes: offset },
    period: {
      key: window.key,
      label: window.label,
      start: window.start,
      effective_end: effectiveEnd,
      calendar_end: window.calendar_end,
      status,
    },
    metrics: {
      goal_completion: goalCompletion,
      investment,
      plan_execution: planExecution,
    },
    stalled_goals: stalled,
    ai_completed: aiCompleted,
    goals: goalItems,
    next_week_suggestions: {
      week_start: nextWeek.week_start,
      week_end: nextWeek.week_end,
      suggestions: nextWeekSuggestions,
    },
    policy: {
      timezone: 'Asia/Shanghai',
      offset_minutes: offset,
      business_date_fields: 'local_calendar_date',
    },
  };
}

function computeGoalProgress(
  goal: GoalRow,
  links: GoalLinkRow[],
  taskById: Map<string, TaskRow>,
): number | null {
  if (goal.progress_mode === 'custom_value') {
    if (goal.custom_target === null || goal.custom_target <= 0) return null;
    const value = goal.custom_value ?? 0;
    return roundTo(Math.min(1, Math.max(0, value / goal.custom_target)) * 100, 1);
  }
  let done = 0;
  let todo = 0;
  for (const link of links) {
    if (link.target_type !== 'task') continue;
    const task = taskById.get(link.target_id);
    if (!task || task.cancelled_at) continue;
    if (task.status === 'done') done += 1;
    else todo += 1;
  }
  if (done + todo === 0) return null;
  return roundTo((done / (done + todo)) * 100, 1);
}

export async function getGoalInsights(
  db: Db,
  query: GoalInsightsQuery,
  options: GoalInsightsOptions = {},
): Promise<GoalInsightsResponse> {
  const nowMs = options.nowMs ?? Date.now();
  const today = localDateFromMs(nowMs, INSIGHTS_OFFSET_MINUTES);
  const window = resolveWindow(query, today);
  return computeGoalInsights(db, window, query.stall_days);
}

/** 供周计划预览复用：根据上周窗口生成供下周使用的建议 */
export async function getPreviousWeekSuggestions(
  db: Db,
  weekStart: string,
  nowMs: number,
  stallDays = 7,
): Promise<WeeklyPlanSuggestion[]> {
  const previousStart = addDays(weekStart, -7);
  const previousEnd = addDays(weekStart, -1);
  const today = localDateFromMs(nowMs, INSIGHTS_OFFSET_MINUTES);
  const asOf = minDate(today, previousEnd) as string;
  const response = await computeGoalInsights(
    db,
    {
      key: 'custom',
      label: '上周',
      start: previousStart,
      calendar_end: previousEnd,
      today: asOf,
    },
    stallDays,
  );
  return response.next_week_suggestions.suggestions;
}
