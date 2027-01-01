import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import { exportPayloadSchema, importQuerySchema, type ExportPayload } from '@dashboard/shared';
import type { AppContext } from '../context';
import { todayLocal } from '../dates';
import { withTransaction } from '../db';
import type { Db } from '../db/types';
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

/**
 * replace 模式下会被清空、但导出 JSON 不包含的数据表。
 * 这些表里有数据时，replace 会静默丢失历史，需要拒绝并引导用户改用 merge。
 */
const REPLACE_ONLY_TABLES: Array<{ table: string; label: string }> = [
  { table: 'ai_delegations', label: 'AI 委派记录' },
  { table: 'ai_delegation_feedback', label: 'AI 委派反馈' },
  { table: 'ai_delegation_attachments', label: 'AI 委派附件' },
  { table: 'daily_plans', label: '每日计划' },
  { table: 'daily_plan_carryovers', label: '结转记录' },
  { table: 'daily_task_snapshots', label: '任务快照' },
  { table: 'daily_reviews', label: '每日复盘' },
  { table: 'schedule_suggestions', label: '日程建议' },
  { table: 'weekly_reports', label: '周报' },
  { table: 'goals', label: '目标' },
  { table: 'goal_milestones', label: '目标里程碑' },
  { table: 'goal_links', label: '目标关联' },
  { table: 'task_dependencies', label: '任务依赖' },
  { table: 'weekly_plans', label: '周计划' },
  { table: 'weekly_plan_applications', label: '周计划应用记录' },
  { table: 'goal_decomposition_applications', label: '目标拆解应用记录' },
];

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, dataDir } = ctx;

  /** 在指定连接或事务上检查 replace 是否会静默丢失导出 JSON 未覆盖的历史表，发现记录时抛出 409 CONFLICT */
  async function assertReplaceSafe(executor: Db): Promise<void> {
    const losses: string[] = [];
    for (const { table, label } of REPLACE_ONLY_TABLES) {
      const row = await executor.prepare<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).get();
      if (row && Number(row.count) > 0) losses.push(label);
    }
    if (losses.length > 0) {
      throw AppError.conflict(
        `当前数据库包含备份文件未覆盖的数据（${losses.join('、')}），覆盖恢复会永久丢失这些记录。请改用「合并导入」保留它们。`,
        { tables: losses },
      );
    }
  }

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

    // 事务外预检：已知冲突在创建快照前直接返回 409，避免多余 pre-import 快照挤掉保留的 7 份备份
    if (query.mode === 'replace') {
      await assertReplaceSafe(db);
    }

    // 预检通过后再执行快照（VACUUM INTO 无法在事务内执行）；结果按真实情况返回（PostgreSQL 无快照时为 null）
    const snapshotPath =
      query.mode === 'replace' ? await createSnapshot(db, dataDir, 'pre-import') : null;

    try {
      await withTransaction(db, async (tx) => {
        // 事务内复核：防止预检与开启事务之间并发写入未覆盖历史数据
        if (query.mode === 'replace') {
          await assertReplaceSafe(tx);
        }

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

        // replace 只清空导出 JSON 覆盖的表；未覆盖的历史表（每日计划、复盘、AI 委派等）一律不删，
        // 且事务内已确认这些表为空才走到这里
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
      meta: {
        // 按真实结果返回：SQLite 模式为快照文件名（dashboard-pre-import-*.db），PostgreSQL 模式为 null
        snapshot_created: snapshotPath !== null,
        ...(snapshotPath ? { snapshot_file: path.basename(snapshotPath) } : {}),
      },
    };
  });
}
