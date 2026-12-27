import type { FastifyInstance } from 'fastify';
import { exportPayloadSchema, importQuerySchema, type ExportPayload } from '@dashboard/shared';
import type { AppContext } from '../context';
import { todayLocal } from '../dates';
import { withTransaction } from '../db';
import { createSnapshot } from '../db/backup';
import {
  mapCountdown,
  mapEvent,
  mapFocusSession,
  mapHabit,
  mapLink,
  mapLinkGroup,
  mapTask,
  type CountdownRow,
  type EventRow,
  type FocusSessionRow,
  type HabitCheckinRow,
  type HabitRow,
  type LinkGroupRow,
  type LinkRow,
  type NoteRow,
  type TaskRow,
} from '../db/mappers';
import { attachTags } from '../services/notes';
import { AppError } from '../errors';
import { parseOrThrow } from '../validate';

const flag = (value: boolean): number => (value ? 1 : 0);

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, dataDir } = ctx;

  app.get('/api/health', async () => ({ data: { status: 'ok' } }));

  app.get('/api/export', async (_request, reply) => {
    const taskRows = await db.prepare<TaskRow>('SELECT * FROM tasks ORDER BY created_at ASC').all();
    const habitRows = await db.prepare<HabitRow>('SELECT * FROM habits ORDER BY created_at ASC').all();
    const checkinRows = await db
      .prepare<HabitCheckinRow>('SELECT habit_id, date, created_at FROM habit_checkins ORDER BY habit_id ASC, date ASC')
      .all();
    const focusRows = await db
      .prepare<FocusSessionRow>('SELECT * FROM focus_sessions ORDER BY started_at ASC')
      .all();
    const noteRows = await db.prepare<NoteRow>('SELECT * FROM notes ORDER BY created_at ASC').all();
    const eventRows = await db
      .prepare<EventRow>('SELECT * FROM events ORDER BY date ASC, start_time ASC')
      .all();
    const countdownRows = await db
      .prepare<CountdownRow>('SELECT * FROM countdowns ORDER BY target_date ASC')
      .all();
    const groupRows = await db.prepare<LinkGroupRow>('SELECT * FROM link_groups ORDER BY sort_order ASC').all();
    const linkRows = await db.prepare<LinkRow>('SELECT * FROM links ORDER BY sort_order ASC').all();

    const payload: ExportPayload = {
      version: 1,
      exported_at: new Date().toISOString(),
      data: {
        tasks: taskRows.map(mapTask),
        habits: habitRows.map(mapHabit),
        habit_checkins: checkinRows.map((row) => ({ ...row })),
        focus_sessions: focusRows.map(mapFocusSession),
        notes: await attachTags(db, noteRows),
        events: eventRows.map(mapEvent),
        countdowns: countdownRows.map(mapCountdown),
        link_groups: groupRows.map(mapLinkGroup),
        links: linkRows.map(mapLink),
      },
    };
    return reply
      .header('content-disposition', `attachment; filename="dashboard-export-${todayLocal()}.json"`)
      .send(payload);
  });

  app.post('/api/import', async (request) => {
    const query = parseOrThrow(importQuerySchema, request.query);
    const payload = parseOrThrow(exportPayloadSchema, request.body);
    const data = payload.data;

    if (query.mode === 'replace') {
      await createSnapshot(db, dataDir, 'pre-import');
    }

    try {
      await withTransaction(db, async (tx) => {
        const upsertNote = tx.prepare(
          `INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
             pinned = excluded.pinned, archived = excluded.archived, created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const deleteNoteTags = tx.prepare('DELETE FROM note_tags WHERE note_id = ?');
        const insertNoteTag = tx.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)');
        const upsertTask = tx.prepare(
          `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes, completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, status = excluded.status,
             priority = excluded.priority, is_today_focus = excluded.is_today_focus, due_date = excluded.due_date,
             sort_order = excluded.sort_order, estimated_minutes = excluded.estimated_minutes,
             completed_at = excluded.completed_at, cancelled_at = excluded.cancelled_at,
             source_note_id = excluded.source_note_id, source_event_id = excluded.source_event_id,
             created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const upsertHabit = tx.prepare(
          `INSERT INTO habits (id, name, icon, color, target_days_per_week, archived, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, color = excluded.color,
             target_days_per_week = excluded.target_days_per_week, archived = excluded.archived,
             sort_order = excluded.sort_order, created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const upsertCheckin = tx.prepare(
          `INSERT INTO habit_checkins (habit_id, date, created_at) VALUES (?, ?, ?)
           ON CONFLICT(habit_id, date) DO UPDATE SET created_at = excluded.created_at`,
        );
        const upsertFocus = tx.prepare(
          `INSERT INTO focus_sessions (id, task_id, mode, planned_minutes, actual_minutes, status, started_at, ended_at, intervals, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, mode = excluded.mode,
             planned_minutes = excluded.planned_minutes, actual_minutes = excluded.actual_minutes, status = excluded.status,
             started_at = excluded.started_at, ended_at = excluded.ended_at, intervals = excluded.intervals,
             created_at = excluded.created_at`,
        );
        const upsertEvent = tx.prepare(
          `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET title = excluded.title, date = excluded.date, start_time = excluded.start_time,
             end_time = excluded.end_time, all_day = excluded.all_day, color = excluded.color, note = excluded.note,
             created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const updateEventTaskId = tx.prepare('UPDATE events SET task_id = ? WHERE id = ?');
        const upsertCountdown = tx.prepare(
          `INSERT INTO countdowns (id, title, target_date, pinned, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET title = excluded.title, target_date = excluded.target_date,
             pinned = excluded.pinned, created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const upsertGroup = tx.prepare(
          `INSERT INTO link_groups (id, name, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order,
             created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );
        const upsertLink = tx.prepare(
          `INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, title = excluded.title, url = excluded.url,
             icon = excluded.icon, description = excluded.description, sort_order = excluded.sort_order,
             created_at = excluded.created_at, updated_at = excluded.updated_at`,
        );

        if (query.mode === 'replace') {
          for (const table of [
            'weekly_reports',
            'ai_delegation_feedback',
            'ai_delegation_attachments',
            'ai_delegations',
            'schedule_suggestions',
            'daily_reviews',
            'daily_task_snapshots',
            'daily_plan_carryovers',
            'daily_plans',
            'links',
            'link_groups',
            'focus_sessions',
            'habit_checkins',
            'habits',
            'tasks',
            'note_tags',
            'notes',
            'events',
            'countdowns',
          ]) {
            await tx.exec(`DELETE FROM ${table}`);
          }
        }

        for (const note of data.notes) {
          await upsertNote.run(
            note.id,
            note.title,
            note.content,
            flag(note.pinned),
            flag(note.archived),
            note.created_at,
            note.updated_at,
          );
          await deleteNoteTags.run(note.id);
          for (const tag of new Set(note.tags)) await insertNoteTag.run(note.id, tag);
        }
        // 外键约束要求先写入被引用方：notes/events 先于 tasks，tasks 先于 focus_sessions；
        // events.task_id 与 tasks.source_event_id 互相引用，先写入 events（task_id 留空）再回填
        for (const event of data.events) {
          await upsertEvent.run(
            event.id,
            event.title,
            event.date,
            event.start_time,
            event.end_time,
            flag(event.all_day),
            event.color,
            event.note,
            event.created_at,
            event.updated_at,
          );
        }
        for (const task of data.tasks) {
          const dbStatus = task.status === 'done' && !task.cancelled_at ? 'done' : 'todo';
          const cancelledAt = task.cancelled_at ?? (task.status === 'cancelled' ? task.updated_at : null);
          await upsertTask.run(
            task.id,
            task.title,
            task.description,
            dbStatus,
            task.priority,
            flag(task.is_today_focus),
            task.due_date,
            task.sort_order,
            task.estimated_minutes ?? null,
            task.completed_at,
            cancelledAt,
            task.source_note_id,
            task.source_event_id,
            task.created_at,
            task.updated_at,
          );
        }
        for (const event of data.events) {
          await updateEventTaskId.run(event.task_id ?? null, event.id);
        }
        for (const session of data.focus_sessions) {
          await upsertFocus.run(
            session.id,
            session.task_id,
            session.mode,
            session.planned_minutes,
            session.actual_minutes,
            session.status,
            session.started_at,
            session.ended_at,
            session.intervals ? JSON.stringify(session.intervals) : null,
            session.created_at,
          );
        }
        for (const habit of data.habits) {
          await upsertHabit.run(
            habit.id,
            habit.name,
            habit.icon,
            habit.color,
            habit.target_days_per_week,
            flag(habit.archived),
            habit.sort_order,
            habit.created_at,
            habit.updated_at,
          );
        }
        for (const checkin of data.habit_checkins) {
          await upsertCheckin.run(checkin.habit_id, checkin.date, checkin.created_at);
        }
        for (const countdown of data.countdowns) {
          await upsertCountdown.run(
            countdown.id,
            countdown.title,
            countdown.target_date,
            flag(countdown.pinned),
            countdown.created_at,
            countdown.updated_at,
          );
        }
        for (const group of data.link_groups) {
          await upsertGroup.run(group.id, group.name, group.sort_order, group.created_at, group.updated_at);
        }
        for (const link of data.links) {
          await upsertLink.run(
            link.id,
            link.group_id,
            link.title,
            link.url,
            link.icon,
            link.description,
            link.sort_order,
            link.created_at,
            link.updated_at,
          );
        }
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw AppError.badRequest(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    }

    return {
      data: {
        mode: query.mode,
        counts: {
          tasks: data.tasks.length,
          habits: data.habits.length,
          habit_checkins: data.habit_checkins.length,
          focus_sessions: data.focus_sessions.length,
          notes: data.notes.length,
          events: data.events.length,
          countdowns: data.countdowns.length,
          link_groups: data.link_groups.length,
          links: data.links.length,
        },
      },
    };
  });
}
