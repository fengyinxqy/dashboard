import type { FastifyInstance } from 'fastify';
import {
  aiDelegationArchiveSchema,
  aiDelegationAttachmentParamSchema,
  aiDelegationCreateSchema,
  aiDelegationFeedbackCreateSchema,
  aiDelegationListQuerySchema,
  aiDelegationPreviewSchema,
  aiDelegationSyncSchema,
  idParamSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import {
  addAiDelegationFeedback,
  archiveAiDelegation,
  createAiDelegation,
  getAiDelegationDetail,
  listAiDelegations,
  previewAiDelegation,
  retryAiDelegation,
  returnAiDelegationToSelf,
  syncDelegations,
} from '../services/ai-delegations';
import { resolveAiDelegationAttachment } from '../services/ai-delegation-attachments';
import { parseOrThrow } from '../validate';

export function registerAiDelegationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, bridge, dataDir } = ctx;

  app.post('/api/ai-delegations/preview', async (request) => {
    const body = parseOrThrow(aiDelegationPreviewSchema, request.body ?? {});
    return { data: await previewAiDelegation(db, bridge, body) };
  });

  app.post('/api/ai-delegations', async (request, reply) => {
    const body = parseOrThrow(aiDelegationCreateSchema, request.body ?? {});
    const result = await createAiDelegation(db, bridge, body, dataDir);
    return reply.code(result.created ? 201 : 200).send({
      data: result.delegation,
      meta: { created: result.created },
    });
  });

  app.get('/api/ai-delegations', async (request) => {
    const query = parseOrThrow(aiDelegationListQuerySchema, request.query);
    const result = await listAiDelegations(db, query);
    return {
      data: result.items,
      meta: {
        total: result.total,
        limit: query.limit,
        offset: query.offset,
        counts: result.counts,
      },
    };
  });

  app.post('/api/ai-delegations/sync', async (request) => {
    const body = parseOrThrow(aiDelegationSyncSchema, request.body ?? {});
    return { data: await syncDelegations(db, bridge, { ids: body.ids }) };
  });

  app.get('/api/ai-delegations/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await getAiDelegationDetail(db, id) };
  });

  app.get('/api/ai-delegations/:id/attachments/:attachmentId', async (request, reply) => {
    const { id, attachmentId } = parseOrThrow(aiDelegationAttachmentParamSchema, request.params);
    const file = await resolveAiDelegationAttachment(db, dataDir, id, attachmentId);
    if (!file) throw AppError.notFound('附件');
    return reply
      .header('Content-Type', file.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=3600')
      .send(file.bytes);
  });

  app.post('/api/ai-delegations/:id/archive', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(aiDelegationArchiveSchema, request.body ?? {});
    return { data: await archiveAiDelegation(db, id, body) };
  });

  app.post('/api/ai-delegations/:id/return', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await returnAiDelegationToSelf(db, id) };
  });

  app.post('/api/ai-delegations/:id/retry', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await retryAiDelegation(db, bridge, id, dataDir) };
  });

  app.post('/api/ai-delegations/:id/feedback', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(aiDelegationFeedbackCreateSchema, request.body ?? {});
    const result = await addAiDelegationFeedback(db, bridge, id, body);
    return reply.code(result.created ? 201 : 200).send({
      data: result.feedback,
      meta: { created: result.created },
    });
  });
}
