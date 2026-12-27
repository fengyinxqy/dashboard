import type { FastifyInstance } from 'fastify';
import { dashboardQuerySchema, type DashboardToday, type LinkGroupWithLinks } from '@dashboard/shared';
import type { AppContext } from '../context';
import { dayRangeUtc, daysBetween, todayLocal } from '../dates';
import {
  mapCountdownWithDays,
  mapEvent,
  mapLink,
  mapLinkGroup,
  mapTask,
  type CountdownRow,
  type EventRow,
  type LinkGroupRow,
  type LinkRow,
  type NoteRow,
  type TaskRow,
} from '../db/mappers';
import { getAiDelegationSummary, listDashboardDelegations } from '../services/ai-delegations';
import { getDailyPlanDashboardSummary, getEffectiveFocusTasks } from '../services/daily-plans';
import { getFocusForDate } from '../services/focus';
import { listHabitsWithStats } from '../services/habits';
import { attachTags } from '../services/notes';
import { parseOrThrow } from '../validate';

export function registerDashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/dashboard/today', async (request) => {
    const query = parseOrThrow(dashboardQuerySchema, request.query);
    const date = query.date ?? todayLocal();
    const { start, end } = dayRangeUtc(date);

    const focusTasks = await getEffectiveFocusTasks(db, date);

    const todayTasks = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE status = 'todo' AND cancelled_at IS NULL AND (due_date <= ? OR is_today_focus = 1)
         ORDER BY is_today_focus DESC, due_date IS NULL ASC, due_date ASC, created_at DESC`,
      )
      .all(date);

    const todayCompleted = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE status = 'done' AND cancelled_at IS NULL AND completed_at >= ? AND completed_at < ?
         ORDER BY completed_at DESC`,
      )
      .all(start, end);

    const habits = await listHabitsWithStats(db, { from: date, to: date, includeArchived: false, today: date });

    const events = await db
      .prepare<EventRow>('SELECT * FROM events WHERE date = ? ORDER BY all_day DESC, start_time ASC, created_at ASC')
      .all(date);

    const countdownRows = await db
      .prepare<CountdownRow>('SELECT * FROM countdowns WHERE pinned = 1 ORDER BY target_date ASC, created_at ASC')
      .all();

    const recentNoteRows = await db
      .prepare<NoteRow>('SELECT * FROM notes WHERE archived = 0 ORDER BY pinned DESC, updated_at DESC LIMIT 4')
      .all();

    const groupRows = await db
      .prepare<LinkGroupRow>('SELECT * FROM link_groups ORDER BY sort_order ASC, created_at ASC')
      .all();
    const linkRows = await db
      .prepare<LinkRow>('SELECT * FROM links ORDER BY sort_order ASC, created_at ASC')
      .all();
    const linksByGroup = new Map<string, ReturnType<typeof mapLink>[]>();
    const ungroupedLinks: ReturnType<typeof mapLink>[] = [];
    for (const row of linkRows) {
      if (row.group_id) {
        const list = linksByGroup.get(row.group_id) ?? [];
        list.push(mapLink(row));
        linksByGroup.set(row.group_id, list);
      } else {
        ungroupedLinks.push(mapLink(row));
      }
    }
    const linkGroups: LinkGroupWithLinks[] = groupRows.map((group) => ({
      ...mapLinkGroup(group),
      links: linksByGroup.get(group.id) ?? [],
    }));

    const focusAllocation = await getFocusForDate(db, date);
    const dailyPlan = await getDailyPlanDashboardSummary(db, date);
    const aiDelegations = await listDashboardDelegations(db);
    const aiDelegationsSummary = await getAiDelegationSummary(db);

    const data: DashboardToday = {
      date,
      date_start: start,
      date_end: end,
      focus_tasks: focusTasks,
      task_focus_minutes: Object.fromEntries(focusAllocation.task_minutes),
      today_tasks: todayTasks.map(mapTask),
      today_completed: todayCompleted.map(mapTask),
      habits,
      events: events.map(mapEvent),
      countdowns: countdownRows.map((row) => mapCountdownWithDays(row, daysBetween(date, row.target_date))),
      recent_notes: await attachTags(db, recentNoteRows),
      link_groups: linkGroups,
      ungrouped_links: ungroupedLinks,
      focus_summary: {
        completed_sessions: focusAllocation.completed_sessions,
        focus_minutes: focusAllocation.total_minutes,
      },
      daily_plan: dailyPlan,
      ai_delegations: aiDelegations,
      ai_delegations_summary: aiDelegationsSummary,
    };
    return { data };
  });
}
