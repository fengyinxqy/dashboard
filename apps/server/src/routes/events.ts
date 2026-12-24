import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eventCreateSchema, eventListQuerySchema, eventUpdateSchema, idParamSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { nowIso } from '../dates';
import { withTransaction } from '../db';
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
    const stmt = db.prepare(`SELECT * FROM events${whereSql} ORDER BY date ASC, all_day DESC, start_time ASC, created_at ASC`);
    const rows = (Object.keys(params).length ? stmt.all(params) : stmt.all()) as unknown as EventRow[];
    return { data: rows.map(mapEvent) };
  });

  app.post('/api/events', async (request, reply) => {
    const body = parseOrThrow(eventCreateSchema, request.body ?? {});
    const allDay = body.all_day ?? false;
    const { start_time, end_time } = normalizeTimes(allDay, body.start_time ?? null, body.end_time ?? null);
    const id = randomUUID();
    const now = nowIso();
    const syncToTask = body.sync_to_task ?? false;
    const taskId = syncToTask ? randomUUID() : null;

    const insertAll = () => {
      db.prepare(
        `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, created_at, updated_at)
         VALUES (@id, @title, @date, @start_time, @end_time, @all_day, @color, @note, @created_at, @updated_at)`,
      ).run({
        id,
        title: body.title,
        date: body.date,
        start_time,
        end_time,
        all_day: allDay ? 1 : 0,
        color: body.color ?? '',
        note: body.note ?? '',
        created_at: now,
        updated_at: now,
      });
      if (taskId) {
        db.prepare(
          `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, completed_at, source_note_id, source_event_id, created_at, updated_at)
           VALUES (@id, @title, @description, 'todo', 'medium', 0, @due_date, 0, NULL, NULL, @source_event_id, @created_at, @updated_at)`,
        ).run({
          id: taskId,
          title: body.title,
          description: body.note ?? '',
          due_date: body.date,
          source_event_id: id,
          created_at: now,
          updated_at: now,
        });
      }
    };

    if (taskId) {
      withTransaction(db, insertAll);
    } else {
      insertAll();
    }

    const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as unknown as EventRow;
    if (!taskId) {
      return reply.code(201).send({ data: mapEvent(row) });
    }
    const taskRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as unknown as TaskRow;
    return reply.code(201).send({ data: mapEvent(row), meta: { synced_task: mapTask(taskRow) } });
  });

  app.patch('/api/events/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(eventUpdateSchema, request.body ?? {});
    const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as unknown as EventRow | undefined;
    if (!existing) throw AppError.notFound('日程');

    const allDay = body.all_day ?? existing.all_day === 1;
    const rawStart = body.start_time !== undefined ? body.start_time : existing.start_time;
    const rawEnd = body.end_time !== undefined ? body.end_time : existing.end_time;
    const { start_time, end_time } = normalizeTimes(allDay, rawStart, rawEnd);

    db.prepare(
      `UPDATE events SET title = @title, date = @date, start_time = @start_time, end_time = @end_time,
         all_day = @all_day, color = @color, note = @note, updated_at = @updated_at WHERE id = @id`,
    ).run({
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
    const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as unknown as EventRow;
    return { data: mapEvent(row) };
  });

  app.delete('/api/events/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = db.prepare('DELETE FROM events WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('日程');
    return reply.code(204).send();
  });
}
