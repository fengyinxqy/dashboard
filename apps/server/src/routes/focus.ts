import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { focusSessionCreateSchema, focusSessionListQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { dayRangeUtc, nowIso } from '../dates';
import { mapFocusSession, type FocusSessionRow } from '../db/mappers';
import { parseOrThrow } from '../validate';

export function registerFocusRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/focus-sessions', async (request) => {
    const query = parseOrThrow(focusSessionListQuerySchema, request.query);
    const where: string[] = [];
    const params: Record<string, string | number | null> = {};
    if (query.from) {
      where.push('(started_at >= @range_start OR (ended_at IS NOT NULL AND ended_at >= @range_start))');
      params.range_start = dayRangeUtc(query.from).start;
    }
    if (query.to) {
      where.push('started_at < @range_end');
      params.range_end = dayRangeUtc(query.to).end;
    }
    if (query.task_id) {
      where.push('task_id = @task_id');
      params.task_id = query.task_id;
    }
    if (query.mode) {
      where.push('mode = @mode');
      params.mode = query.mode;
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const countStmt = db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM focus_sessions${whereSql}`);
    const total = Object.keys(params).length ? await countStmt.get(params) : await countStmt.get();
    const rows = await db
      .prepare<FocusSessionRow>(
        `SELECT * FROM focus_sessions${whereSql} ORDER BY started_at DESC, id ASC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: query.limit, offset: query.offset });
    return { data: rows.map(mapFocusSession), meta: { total: total?.total ?? 0 } };
  });

  app.post('/api/focus-sessions', async (request, reply) => {
    const body = parseOrThrow(focusSessionCreateSchema, request.body ?? {});
    if (body.task_id) {
      const task = await db.prepare('SELECT id FROM tasks WHERE id = ?').get(body.task_id);
      if (!task) throw AppError.badRequest('关联任务不存在');
    }
    const endedAt = body.ended_at ?? nowIso();
    if (Date.parse(endedAt) < Date.parse(body.started_at)) {
      throw AppError.badRequest('ended_at 不能早于 started_at');
    }
    if (body.intervals) {
      for (const interval of body.intervals) {
        const start = Date.parse(interval.start_at);
        const end = Date.parse(interval.end_at);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
          throw AppError.badRequest('专注区间结束时间必须晚于开始时间');
        }
      }
    }
    const normalizedIntervals = body.intervals
      ? [...body.intervals].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))
      : null;

    const id = body.session_id ?? randomUUID();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO focus_sessions (id, task_id, mode, planned_minutes, actual_minutes, status, started_at, ended_at, intervals, created_at)
         VALUES (@id, @task_id, @mode, @planned_minutes, @actual_minutes, @status, @started_at, @ended_at, @intervals, @created_at) ON CONFLICT(id) DO NOTHING`,
      )
      .run({
        id,
        task_id: body.task_id ?? null,
        mode: body.mode,
        planned_minutes: body.planned_minutes,
        actual_minutes: body.actual_minutes ?? null,
        status: body.status,
        started_at: body.started_at,
        ended_at: endedAt,
        intervals: normalizedIntervals ? JSON.stringify(normalizedIntervals) : null,
        created_at: now,
      });
    const row = await db.prepare<FocusSessionRow>('SELECT * FROM focus_sessions WHERE id = ?').get(id);
    if (row?.started_at !== body.started_at || row.task_id !== (body.task_id ?? null)) {
      throw AppError.conflict('本次计时已关联其他记录');
    }
    return reply.code(201).send({ data: mapFocusSession(row!) });
  });
}
