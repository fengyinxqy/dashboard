import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { countdownCreateSchema, countdownListQuerySchema, countdownUpdateSchema, idParamSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { daysBetween, nowIso, todayLocal } from '../dates';
import { mapCountdownWithDays, type CountdownRow } from '../db/mappers';
import { parseOrThrow } from '../validate';

export function registerCountdownRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const withDays = (row: CountdownRow) => mapCountdownWithDays(row, daysBetween(todayLocal(), row.target_date));

  app.get('/api/countdowns', async (request) => {
    const query = parseOrThrow(countdownListQuerySchema, request.query);
    const whereSql = query.pinned !== undefined ? ' WHERE pinned = ?' : '';
    const stmt = db.prepare<CountdownRow>(
      `SELECT * FROM countdowns${whereSql} ORDER BY pinned DESC, target_date ASC, created_at ASC`,
    );
    const rows = query.pinned !== undefined ? await stmt.all(query.pinned ? 1 : 0) : await stmt.all();
    return { data: rows.map(withDays) };
  });

  app.post('/api/countdowns', async (request, reply) => {
    const body = parseOrThrow(countdownCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO countdowns (id, title, target_date, pinned, created_at, updated_at)
         VALUES (@id, @title, @target_date, @pinned, @created_at, @updated_at)`,
      )
      .run({
        id,
        title: body.title,
        target_date: body.target_date,
        pinned: body.pinned ? 1 : 0,
        created_at: now,
        updated_at: now,
      });
    const row = await db.prepare<CountdownRow>('SELECT * FROM countdowns WHERE id = ?').get(id);
    return reply.code(201).send({ data: withDays(row!) });
  });

  app.patch('/api/countdowns/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(countdownUpdateSchema, request.body ?? {});
    const existing = await db.prepare<CountdownRow>('SELECT * FROM countdowns WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('倒计时');

    await db
      .prepare(
        `UPDATE countdowns SET title = @title, target_date = @target_date, pinned = @pinned, updated_at = @updated_at WHERE id = @id`,
      )
      .run({
        id,
        title: body.title ?? existing.title,
        target_date: body.target_date ?? existing.target_date,
        pinned: body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned,
        updated_at: nowIso(),
      });
    const row = await db.prepare<CountdownRow>('SELECT * FROM countdowns WHERE id = ?').get(id);
    return { data: withDays(row!) };
  });

  app.delete('/api/countdowns/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM countdowns WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('倒计时');
    return reply.code(204).send();
  });
}
