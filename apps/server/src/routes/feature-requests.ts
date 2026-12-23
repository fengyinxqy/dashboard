import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  featureRequestCreateSchema,
  featureRequestListQuerySchema,
  idParamSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { nowIso } from '../dates';
import { AppError } from '../errors';
import { mapFeatureRequest, type FeatureRequestRow } from '../db/mappers';
import { FeatureRequestService } from '../services/feature-requests';
import { parseOrThrow } from '../validate';

export function registerFeatureRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const service = new FeatureRequestService(db, ctx.dispatcher);

  app.get('/api/feature-requests', async (request) => {
    const query = parseOrThrow(featureRequestListQuerySchema, request.query);
    const where: string[] = [];
    const params: Record<string, string | number> = {};
    if (query.status) {
      where.push('status = @status');
      params.status = query.status;
    }
    const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM feature_requests${whereSql}`).get(params) as {
      total: number;
    };
    const rows = db
      .prepare(`SELECT * FROM feature_requests${whereSql} ORDER BY created_at DESC, id ASC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: query.limit, offset: query.offset }) as unknown as FeatureRequestRow[];
    return { data: rows.map(mapFeatureRequest), meta: { total: total.total } };
  });

  app.post('/api/feature-requests', async (request, reply) => {
    const body = parseOrThrow(featureRequestCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    db.prepare(
      `INSERT INTO feature_requests (id, title, description, status, issue_id, issue_identifier, error, attempts, created_at, updated_at, claimed_at)
       VALUES (@id, @title, @description, 'pending', NULL, NULL, NULL, 0, @created_at, @updated_at, NULL)`,
    ).run({
      id,
      title: body.title,
      description: body.description ?? '',
      created_at: now,
      updated_at: now,
    });
    const dispatched = await service.dispatch(id);
    return reply.code(201).send({ data: dispatched });
  });

  app.get('/api/feature-requests/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: service.get(id) };
  });

  app.post('/api/feature-requests/:id/retry', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const existing = service.get(id);
    if (existing.status === 'claimed') {
      throw AppError.conflict('需求已被领取，无需重试');
    }
    return { data: await service.dispatch(id) };
  });

  app.delete('/api/feature-requests/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = db.prepare('DELETE FROM feature_requests WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('需求');
    return reply.code(204).send();
  });
}
