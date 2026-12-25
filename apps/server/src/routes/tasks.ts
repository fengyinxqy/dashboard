import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { idParamSchema, taskCreateSchema, taskListQuerySchema, taskUpdateSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { nowIso, todayLocal } from '../dates';
import { mapTask, type TaskRow } from '../db/mappers';
import { likeContains, parseOrThrow } from '../validate';

export function registerTaskRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/tasks', async (request) => {
    const query = parseOrThrow(taskListQuerySchema, request.query);
    const date = query.date ?? todayLocal();
    const where: string[] = [];
    const params: Record<string, string | number | null> = {};

    if (query.scope === 'today') {
      where.push('status = @scope_status AND cancelled_at IS NULL AND (due_date <= @date OR is_today_focus = 1)');
      params.scope_status = 'todo';
      params.date = date;
    } else if (query.scope === 'todo') {
      where.push("status = 'todo' AND cancelled_at IS NULL");
    } else if (query.scope === 'done') {
      where.push("status = 'done'");
    }

    if (query.priority) {
      where.push('priority = @priority');
      params.priority = query.priority;
    }
    if (query.is_today_focus !== undefined) {
      where.push('is_today_focus = @is_today_focus');
      params.is_today_focus = query.is_today_focus ? 1 : 0;
    }
    if (query.due_from) {
      where.push('due_date >= @due_from');
      params.due_from = query.due_from;
    }
    if (query.due_to) {
      where.push('due_date <= @due_to');
      params.due_to = query.due_to;
    }
    if (query.q) {
      where.push("(title LIKE @q ESCAPE '\\' OR description LIKE @q ESCAPE '\\')");
      params.q = likeContains(query.q);
    }

    const dir = query.order === 'asc' ? 'ASC' : 'DESC';
    const orderBy: Record<typeof query.sort, string> = {
      due_date: `due_date IS NULL ASC, due_date ${dir}`,
      priority: `CASE priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END ${dir}`,
      created_at: `created_at ${dir}`,
      sort_order: `sort_order ${dir}`,
    };
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const countStmt = db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks${whereSql}`);
    const total = Object.keys(params).length ? await countStmt.get(params) : await countStmt.get();

    const rows = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks${whereSql} ORDER BY ${orderBy[query.sort]}, id ASC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: query.limit, offset: query.offset });

    return { data: rows.map(mapTask), meta: { total: total?.total ?? 0 } };
  });

  app.post('/api/tasks', async (request, reply) => {
    const body = parseOrThrow(taskCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    const requestedStatus = body.status ?? 'todo';
    const status = requestedStatus === 'done' ? 'done' : 'todo';
    await db
      .prepare(
        `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes, completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at)
         VALUES (@id, @title, @description, @status, @priority, @is_today_focus, @due_date, @sort_order, @estimated_minutes, @completed_at, @cancelled_at, NULL, NULL, @created_at, @updated_at)`,
      )
      .run({
        id,
        title: body.title,
        description: body.description ?? '',
        status,
        priority: body.priority ?? 'medium',
        is_today_focus: body.is_today_focus ? 1 : 0,
        due_date: body.due_date ?? null,
        sort_order: body.sort_order ?? 0,
        estimated_minutes: body.estimated_minutes ?? null,
        completed_at: requestedStatus === 'done' ? now : null,
        cancelled_at: requestedStatus === 'cancelled' ? now : null,
        created_at: now,
        updated_at: now,
      });
    const row = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(id);
    return reply.code(201).send({ data: mapTask(row!) });
  });

  app.patch('/api/tasks/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(taskUpdateSchema, request.body ?? {});
    const existing = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('任务');

    const now = nowIso();
    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id };

    if (body.title !== undefined) {
      sets.push('title = @title');
      params.title = body.title;
    }
    if (body.description !== undefined) {
      sets.push('description = @description');
      params.description = body.description;
    }
    if (body.priority !== undefined) {
      sets.push('priority = @priority');
      params.priority = body.priority;
    }
    if (body.is_today_focus !== undefined) {
      sets.push('is_today_focus = @is_today_focus');
      params.is_today_focus = body.is_today_focus ? 1 : 0;
    }
    if (body.due_date !== undefined) {
      sets.push('due_date = @due_date');
      params.due_date = body.due_date;
    }
    if (body.sort_order !== undefined) {
      sets.push('sort_order = @sort_order');
      params.sort_order = body.sort_order;
    }
    if (body.estimated_minutes !== undefined) {
      sets.push('estimated_minutes = @estimated_minutes');
      params.estimated_minutes = body.estimated_minutes;
    }
    if (body.status !== undefined) {
      if (body.status === 'cancelled') {
        sets.push("status = 'todo'", 'completed_at = NULL');
        if (!existing.cancelled_at) {
          sets.push('cancelled_at = @cancelled_at');
          params.cancelled_at = now;
        }
      } else {
        sets.push('status = @status');
        params.status = body.status;
        sets.push('cancelled_at = NULL');
        if (body.status === 'done' && existing.status !== 'done') {
          sets.push('completed_at = @completed_at');
          params.completed_at = now;
        } else if (body.status === 'todo' && existing.status === 'done') {
          sets.push('completed_at = NULL');
        }
      }
    }

    if (sets.length === 0) {
      return { data: mapTask(existing) };
    }
    sets.push('updated_at = @updated_at');
    params.updated_at = now;
    await db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = @id`).run(params);
    const row = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(id);
    return { data: mapTask(row!) };
  });

  app.delete('/api/tasks/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('任务');
    return reply.code(204).send();
  });
}
