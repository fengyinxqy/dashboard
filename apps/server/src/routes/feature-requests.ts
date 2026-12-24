import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import {
  featureRequestAttachmentParamSchema,
  featureRequestCreateSchema,
  featureRequestListQuerySchema,
  idParamSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { withTransaction } from '../db';
import { nowIso } from '../dates';
import { AppError } from '../errors';
import type { FeatureRequestRow } from '../db/mappers';
import {
  decodeAttachments,
  resolveFeatureRequestAttachmentFile,
  saveFeatureRequestAttachments,
} from '../services/feature-request-attachments';
import { FeatureRequestService } from '../services/feature-requests';
import { parseOrThrow } from '../validate';

export function registerFeatureRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const service = new FeatureRequestService(db, ctx.dispatcher, ctx.dataDir);

  app.get('/api/feature-requests', async (request) => {
    const query = parseOrThrow(featureRequestListQuerySchema, request.query);
    const where: string[] = [];
    const params: Record<string, string | number> = {};
    if (query.status) {
      where.push('status = @status');
      params.status = query.status;
    }
    const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
    const total = await db
      .prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM feature_requests${whereSql}`)
      .get(params);
    const rows = await db
      .prepare<FeatureRequestRow>(
        `SELECT * FROM feature_requests${whereSql} ORDER BY created_at DESC, id ASC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: query.limit, offset: query.offset });
    const data = await Promise.all(rows.map((row) => service.entity(row)));
    return { data, meta: { total: total?.total ?? 0 } };
  });

  app.post('/api/feature-requests', async (request, reply) => {
    const body = parseOrThrow(featureRequestCreateSchema, request.body ?? {});
    const attachments = decodeAttachments(body.attachments);
    const id = randomUUID();
    const now = nowIso();
    await withTransaction(db, async (tx) => {
      await tx
        .prepare(
          `INSERT INTO feature_requests (id, title, description, status, issue_id, issue_identifier, error, attempts, created_at, updated_at, claimed_at)
           VALUES (@id, @title, @description, 'pending', NULL, NULL, NULL, 0, @created_at, @updated_at, NULL)`,
        )
        .run({
          id,
          title: body.title,
          description: body.description ?? '',
          created_at: now,
          updated_at: now,
        });
      await saveFeatureRequestAttachments(tx, ctx.dataDir, id, attachments);
    });
    const dispatched = await service.dispatch(id);
    return reply.code(201).send({ data: dispatched });
  });

  app.get('/api/feature-requests/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await service.get(id) };
  });

  app.get('/api/feature-requests/:id/attachments/:attachmentId', async (request, reply) => {
    const { id, attachmentId } = parseOrThrow(featureRequestAttachmentParamSchema, request.params);
    const file = await resolveFeatureRequestAttachmentFile(db, ctx.dataDir, id, attachmentId);
    if (!file) throw AppError.notFound('附件');
    const data = readFileSync(file.filePath);
    return reply
      .header('Content-Type', file.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=3600')
      .send(data);
  });

  app.post('/api/feature-requests/:id/retry', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const existing = await service.get(id);
    if (existing.status === 'claimed') {
      throw AppError.conflict('需求已被领取，无需重试');
    }
    return { data: await service.dispatch(id) };
  });

  app.delete('/api/feature-requests/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    await service.remove(id);
    return reply.code(204).send();
  });
}
