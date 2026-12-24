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
    const taskRows = db.prepare('SELECT * FROM tasks ORDER BY created_at ASC').all() as unknown as TaskRow[];
    const habitRows = db.prepare('SELECT * FROM habits ORDER BY created_at ASC').all() as unknown as HabitRow[];
    const checkinRows = db
      .prepare('SELECT habit_id, date, created_at FROM habit_checkins ORDER BY habit_id ASC, date ASC')
      .all() as unknown as HabitCheckinRow[];
    const focusRows = db.prepare('SELECT * FROM focus_sessions ORDER BY started_at ASC').all() as unknown as FocusSessionRow[];
    const noteRows = db.prepare('SELECT * FROM notes ORDER BY created_at ASC').all() as unknown as NoteRow[];
    const eventRows = db.prepare('SELECT * FROM events ORDER BY date ASC, start_time ASC').all() as unknown as EventRow[];
    const countdownRows = db.prepare('SELECT * FROM countdowns ORDER BY target_date ASC').all() as unknown as CountdownRow[];
    const groupRows = db.prepare('SELECT * FROM link_groups ORDER BY sort_order ASC').all() as unknown as LinkGroupRow[];
    const linkRows = db.prepare('SELECT * FROM links ORDER BY sort_order ASC').all() as unknown as LinkRow[];

    const payload: ExportPayload = {
      version: 1,
      exported_at: new Date().toISOString(),
      data: {
        tasks: taskRows.map(mapTask),
        habits: habitRows.map(mapHabit),
        habit_checkins: checkinRows.map((row) => ({ ...row })),
        focus_sessions: focusRows.map(mapFocusSession),
        notes: attachTags(db, noteRows),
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
      createSnapshot(db, dataDir, 'pre-import');
    }

    const upsertNote = db.prepare(
      `INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
         pinned = excluded.pinned, archived = excluded.archived, created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const deleteNoteTags = db.prepare('DELETE FROM note_tags WHERE note_id = ?');
    const insertNoteTag = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)');
    const upsertTask = db.prepare(
      `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, completed_at, source_note_id, source_event_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, status = excluded.status,
         priority = excluded.priority, is_today_focus = excluded.is_today_focus, due_date = excluded.due_date,
         sort_order = excluded.sort_order, completed_at = excluded.completed_at, source_note_id = excluded.source_note_id,
         source_event_id = excluded.source_event_id, created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const upsertHabit = db.prepare(
      `INSERT INTO habits (id, name, icon, color, target_days_per_week, archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, color = excluded.color,
         target_days_per_week = excluded.target_days_per_week, archived = excluded.archived,
         sort_order = excluded.sort_order, created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const upsertCheckin = db.prepare(
      `INSERT INTO habit_checkins (habit_id, date, created_at) VALUES (?, ?, ?)
       ON CONFLICT(habit_id, date) DO UPDATE SET created_at = excluded.created_at`,
    );
    const upsertFocus = db.prepare(
      `INSERT INTO focus_sessions (id, task_id, mode, planned_minutes, actual_minutes, status, started_at, ended_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, mode = excluded.mode,
         planned_minutes = excluded.planned_minutes, actual_minutes = excluded.actual_minutes, status = excluded.status,
         started_at = excluded.started_at, ended_at = excluded.ended_at, created_at = excluded.created_at`,
    );
    const upsertEvent = db.prepare(
      `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, date = excluded.date, start_time = excluded.start_time,
         end_time = excluded.end_time, all_day = excluded.all_day, color = excluded.color, note = excluded.note,
         created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const upsertCountdown = db.prepare(
      `INSERT INTO countdowns (id, title, target_date, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, target_date = excluded.target_date,
         pinned = excluded.pinned, created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const upsertGroup = db.prepare(
      `INSERT INTO link_groups (id, name, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order,
         created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    const upsertLink = db.prepare(
      `INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, title = excluded.title, url = excluded.url,
         icon = excluded.icon, description = excluded.description, sort_order = excluded.sort_order,
         created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );

    try {
      withTransaction(db, () => {
        if (query.mode === 'replace') {
          for (const table of [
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
            db.exec(`DELETE FROM ${table}`);
          }
        }

        for (const note of data.notes) {
          upsertNote.run(
            note.id,
            note.title,
            note.content,
            flag(note.pinned),
            flag(note.archived),
            note.created_at,
            note.updated_at,
          );
          deleteNoteTags.run(note.id);
          for (const tag of new Set(note.tags)) insertNoteTag.run(note.id, tag);
        }
        for (const habit of data.habits) {
          upsertHabit.run(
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
          upsertCheckin.run(checkin.habit_id, checkin.date, checkin.created_at);
        }
        for (const session of data.focus_sessions) {
          upsertFocus.run(
            session.id,
            session.task_id,
            session.mode,
            session.planned_minutes,
            session.actual_minutes,
            session.status,
            session.started_at,
            session.ended_at,
            session.created_at,
          );
        }
        for (const event of data.events) {
          upsertEvent.run(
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
        // 任务可能引用 events(source_event_id)，外键约束要求先写入日程再写入任务
        for (const task of data.tasks) {
          upsertTask.run(
            task.id,
            task.title,
            task.description,
            task.status,
            task.priority,
            flag(task.is_today_focus),
            task.due_date,
            task.sort_order,
            task.completed_at,
            task.source_note_id,
            task.source_event_id,
            task.created_at,
            task.updated_at,
          );
        }
        for (const countdown of data.countdowns) {
          upsertCountdown.run(
            countdown.id,
            countdown.title,
            countdown.target_date,
            flag(countdown.pinned),
            countdown.created_at,
            countdown.updated_at,
          );
        }
        for (const group of data.link_groups) {
          upsertGroup.run(group.id, group.name, group.sort_order, group.created_at, group.updated_at);
        }
        for (const link of data.links) {
          upsertLink.run(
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
