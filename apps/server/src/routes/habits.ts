import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  habitCreateSchema,
  habitDateParamSchema,
  habitListQuerySchema,
  habitUpdateSchema,
  idParamSchema,
  type HabitCheckinResult,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { addDays, nowIso, todayLocal } from '../dates';
import { mapHabit, type HabitRow } from '../db/mappers';
import { computeStreak, listHabitsWithStats, loadHabitDates } from '../services/habits';
import { parseOrThrow } from '../validate';

export function registerHabitRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/habits', async (request) => {
    const query = parseOrThrow(habitListQuerySchema, request.query);
    const today = todayLocal();
    const to = query.to ?? today;
    const from = query.from ?? addDays(to, -29);
    if (from > to) throw AppError.badRequest('from 不能晚于 to');
    const habits = await listHabitsWithStats(db, {
      from,
      to,
      includeArchived: query.include_archived ?? false,
      today,
    });
    return { data: habits };
  });

  app.post('/api/habits', async (request, reply) => {
    const body = parseOrThrow(habitCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO habits (id, name, icon, color, target_days_per_week, archived, sort_order, created_at, updated_at)
         VALUES (@id, @name, @icon, @color, @target_days_per_week, @archived, @sort_order, @created_at, @updated_at)`,
      )
      .run({
        id,
        name: body.name,
        icon: body.icon ?? '',
        color: body.color ?? '',
        target_days_per_week: body.target_days_per_week ?? 7,
        archived: body.archived ? 1 : 0,
        sort_order: body.sort_order ?? 0,
        created_at: now,
        updated_at: now,
      });
    const row = await db.prepare<HabitRow>('SELECT * FROM habits WHERE id = ?').get(id);
    return reply.code(201).send({ data: mapHabit(row!) });
  });

  app.patch('/api/habits/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(habitUpdateSchema, request.body ?? {});
    const existing = await db.prepare<HabitRow>('SELECT * FROM habits WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('习惯');

    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id };
    if (body.name !== undefined) {
      sets.push('name = @name');
      params.name = body.name;
    }
    if (body.icon !== undefined) {
      sets.push('icon = @icon');
      params.icon = body.icon;
    }
    if (body.color !== undefined) {
      sets.push('color = @color');
      params.color = body.color;
    }
    if (body.target_days_per_week !== undefined) {
      sets.push('target_days_per_week = @target_days_per_week');
      params.target_days_per_week = body.target_days_per_week;
    }
    if (body.archived !== undefined) {
      sets.push('archived = @archived');
      params.archived = body.archived ? 1 : 0;
    }
    if (body.sort_order !== undefined) {
      sets.push('sort_order = @sort_order');
      params.sort_order = body.sort_order;
    }
    if (sets.length === 0) return { data: mapHabit(existing) };

    sets.push('updated_at = @updated_at');
    params.updated_at = nowIso();
    await db.prepare(`UPDATE habits SET ${sets.join(', ')} WHERE id = @id`).run(params);
    const row = await db.prepare<HabitRow>('SELECT * FROM habits WHERE id = ?').get(id);
    return { data: mapHabit(row!) };
  });

  app.delete('/api/habits/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM habits WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('习惯');
    return reply.code(204).send();
  });

  app.put('/api/habits/:id/checkins/:date', async (request) => {
    const { id, date } = parseOrThrow(habitDateParamSchema, request.params);
    const today = todayLocal();
    if (date > today) throw AppError.badRequest('不能为未来日期打卡');
    const habit = await db.prepare('SELECT id FROM habits WHERE id = ?').get(id);
    if (!habit) throw AppError.notFound('习惯');

    await db
      .prepare('INSERT OR IGNORE INTO habit_checkins (habit_id, date, created_at) VALUES (?, ?, ?)')
      .run(id, date, nowIso());
    const streak = computeStreak(await loadHabitDates(db, id), today);
    const data: HabitCheckinResult = { habit_id: id, date, checked: true, streak };
    return { data };
  });

  app.delete('/api/habits/:id/checkins/:date', async (request) => {
    const { id, date } = parseOrThrow(habitDateParamSchema, request.params);
    const habit = await db.prepare('SELECT id FROM habits WHERE id = ?').get(id);
    if (!habit) throw AppError.notFound('习惯');

    await db.prepare('DELETE FROM habit_checkins WHERE habit_id = ? AND date = ?').run(id, date);
    const streak = computeStreak(await loadHabitDates(db, id), todayLocal());
    const data: HabitCheckinResult = { habit_id: id, date, checked: false, streak };
    return { data };
  });
}
