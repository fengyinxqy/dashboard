import type { FastifyInstance } from 'fastify';
import {
  idParamSchema,
  replanApplySchema,
  replanPreviewRequestSchema,
  weeklyPlanApplySchema,
  weeklyPlanListQuerySchema,
  weeklyPlanPreviewRequestSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { parseOrThrow } from '../validate';
import {
  applyReplan,
  applyWeeklyPlan,
  createWeeklyPlanPreview,
  getWeeklyPlan,
  listWeeklyPlans,
  previewReplan,
} from '../services/weekly-plans';

export function registerWeeklyPlanRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const nowMs = (): number => (ctx.now ? ctx.now() : Date.now());

  app.get('/api/weekly-plans', async (request) => {
    const query = parseOrThrow(weeklyPlanListQuerySchema, request.query);
    const result = await listWeeklyPlans(db, query);
    return { data: result.items, meta: { total: result.total } };
  });

  app.post('/api/weekly-plans/preview', async (request, reply) => {
    const body = parseOrThrow(weeklyPlanPreviewRequestSchema, request.body ?? {});
    const data = await createWeeklyPlanPreview(db, body, nowMs());
    return reply.code(201).send({ data });
  });

  app.post('/api/weekly-plans/replan/preview', async (request) => {
    const body = parseOrThrow(replanPreviewRequestSchema, request.body ?? {});
    return { data: await previewReplan(db, body, nowMs()) };
  });

  app.post('/api/weekly-plans/replan/apply', async (request) => {
    const body = parseOrThrow(replanApplySchema, request.body ?? {});
    return { data: await applyReplan(db, body, nowMs()) };
  });

  app.get('/api/weekly-plans/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await getWeeklyPlan(db, id) };
  });

  app.post('/api/weekly-plans/:id/apply', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(weeklyPlanApplySchema, request.body ?? {});
    return { data: await applyWeeklyPlan(db, id, body, nowMs()) };
  });
}
