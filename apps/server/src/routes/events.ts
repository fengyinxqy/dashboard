import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eventCreateSchema, eventListQuerySchema, eventUpdateSchema, idParamSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { nowIso, todayLocal } from '../dates';
import { withTransaction, type Db } from '../db';
import { mapEvent, mapTask, type EventRow, type TaskRow } from '../db/mappers';
import { parseOrThrow } from '../validate';

function normalizeTimes(allDay: boolean, startTime: string | null, endTime: string | null): { start_time: string | null; end_time: string | null } {
  if (allDay) return { start_time: null, end_time: null };
  if (!startTime || !endTime) throw AppError.badRequest('非全天日程需填写开始与结束时间');
  if (endTime <= startTime) throw AppError.badRequest('结束时间必须晚于开始时间');
  return { start_time: startTime, end_time: endTime };
}

export function registerEventRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/events', async (request) => {
    const query = parseOrThrow(eventListQuerySchema, request.query);
    if (query.from && query.to && query.from > query.to) {
      throw AppError.badRequest('from 不能晚于 to');
    }
    const where: string[] = [];
    const params: Record<string, string | number | null> = {};
    if (query.from) {
      where.push('date >= @from');
      params.from = query.from;
    }
    if (query.to) {
      where.push('date <= @to');
      params.to = query.to;
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const stmt = db.prepare<EventRow>(
      `SELECT * FROM events${whereSql} ORDER BY date ASC, all_day DESC, start_time ASC, created_at ASC`,
    );
    const rows = Object.keys(params).length ? await stmt.all(params) : await stmt.all();
    return { data: rows.map(mapEvent) };
  });

  app.post('/api/events', async (request, reply) => {
    const body = parseOrThrow(eventCreateSchema, request.body ?? {});
    const allDay = body.all_day ?? false;
    const { start_time, end_time } = normalizeTimes(allDay, body.start_time ?? null, body.end_time ?? null);
    const id = randomUUID();
    const now = nowIso();
    const syncToTask = body.sync_to_task ?? false;
    const linkedTaskId = body.task_id ?? null;
    if (syncToTask && linkedTaskId) {
      throw AppError.badRequest('sync_to_task 与 task_id 不能同时使用');
    }
    if (linkedTaskId) {
      const task = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(linkedTaskId);
      if (!task) throw AppError.badRequest('关联任务不存在');
      if (task.cancelled_at) throw AppError.badRequest('无法关联已取消的任务');
    }
    const taskId = syncToTask ? randomUUID() : null;

    const insertAll = async (executor: Db) => {
      await executor
        .prepare(
          `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
           VALUES (@id, @title, @date, @start_time, @end_time, @all_day, @color, @note, @task_id, @created_at, @updated_at)`,
        )
        .run({
          id,
          title: body.title,
          date: body.date,
          start_time,
          end_time,
          all_day: allDay ? 1 : 0,
          color: body.color ?? '',
          note: body.note ?? '',
          task_id: linkedTaskId,
          created_at: now,
          updated_at: now,
        });
      if (taskId) {
        await executor
          .prepare(
            `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes, completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at)
             VALUES (@id, @title, @description, 'todo', 'medium', 0, @due_date, 0, NULL, NULL, NULL, NULL, @source_event_id, @created_at, @updated_at)`,
          )
          .run({
            id: taskId,
            title: body.title,
            description: body.note ?? '',
            due_date: body.date,
            source_event_id: id,
            created_at: now,
            updated_at: now,
          });
        await executor.prepare('UPDATE events SET task_id = ? WHERE id = ?').run(taskId, id);
      }
    };

    await withTransaction(db, (tx) => insertAll(tx));

    const row = await db.prepare<EventRow>('SELECT * FROM events WHERE id = ?').get(id);
    if (!taskId) {
      return reply.code(201).send({ data: mapEvent(row!) });
    }
    const taskRow = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(taskId);
    return reply.code(201).send({ data: mapEvent(row!), meta: { synced_task: mapTask(taskRow!) } });
  });

  app.patch('/api/events/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(eventUpdateSchema, request.body ?? {});
    const existing = await db.prepare<EventRow>('SELECT * FROM events WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('日程');

    if (existing.date < todayLocal()) {
      const changedLockedField =
        (body.title !== undefined && body.title !== existing.title) ||
        (body.date !== undefined && body.date !== existing.date) ||
        (body.all_day !== undefined && body.all_day !== (existing.all_day === 1)) ||
        (body.start_time !== undefined && body.start_time !== existing.start_time) ||
        (body.end_time !== undefined && body.end_time !== existing.end_time);
      if (changedLockedField) {
        throw AppError.badRequest('今天之前的日程仅允许编辑备注和颜色');
      }
    }

    const allDay = body.all_day ?? existing.all_day === 1;
    const rawStart = body.start_time !== undefined ? body.start_time : existing.start_time;
    const rawEnd = body.end_time !== undefined ? body.end_time : existing.end_time;
    const { start_time, end_time } = normalizeTimes(allDay, rawStart, rawEnd);

    await db
      .prepare(
        `UPDATE events SET title = @title, date = @date, start_time = @start_time, end_time = @end_time,
           all_day = @all_day, color = @color, note = @note, updated_at = @updated_at WHERE id = @id`,
      )
      .run({
        id,
        title: body.title ?? existing.title,
        date: body.date ?? existing.date,
        start_time,
        end_time,
        all_day: allDay ? 1 : 0,
        color: body.color ?? existing.color,
        note: body.note ?? existing.note,
        updated_at: nowIso(),
      });
    const row = await db.prepare<EventRow>('SELECT * FROM events WHERE id = ?').get(id);
    return { data: mapEvent(row!) };
  });

  app.delete('/api/events/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM events WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('日程');
    return reply.code(204).send();
  });
}
