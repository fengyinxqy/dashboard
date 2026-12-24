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
import { listHabitsWithStats } from '../services/habits';
import { attachTags } from '../services/notes';
import { parseOrThrow } from '../validate';

export function registerDashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/dashboard/today', async (request) => {
    const query = parseOrThrow(dashboardQuerySchema, request.query);
    const date = query.date ?? todayLocal();
    const { start, end } = dayRangeUtc(date);

    const focusTasks = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE status = 'todo' AND is_today_focus = 1
         ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at ASC`,
      )
      .all();

    const todayTasks = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE status = 'todo' AND (due_date <= ? OR is_today_focus = 1)
         ORDER BY is_today_focus DESC, due_date IS NULL ASC, due_date ASC, created_at DESC`,
      )
      .all(date);

    const todayCompleted = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE status = 'done' AND completed_at >= ? AND completed_at < ?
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

    const focusSummary = await db
      .prepare<{ completed_sessions: number; focus_minutes: number }>(
        `SELECT COUNT(*) AS completed_sessions, COALESCE(SUM(COALESCE(actual_minutes, planned_minutes)), 0) AS focus_minutes
         FROM focus_sessions WHERE status = 'completed' AND mode = 'focus' AND started_at >= ? AND started_at < ?`,
      )
      .get(start, end);

    const data: DashboardToday = {
      date,
      date_start: start,
      date_end: end,
      focus_tasks: focusTasks.map(mapTask),
      today_tasks: todayTasks.map(mapTask),
      today_completed: todayCompleted.map(mapTask),
      habits,
      events: events.map(mapEvent),
      countdowns: countdownRows.map((row) => mapCountdownWithDays(row, daysBetween(date, row.target_date))),
      recent_notes: await attachTags(db, recentNoteRows),
      link_groups: linkGroups,
      ungrouped_links: ungroupedLinks,
      focus_summary: focusSummary ?? { completed_sessions: 0, focus_minutes: 0 },
    };
    return { data };
  });
}
