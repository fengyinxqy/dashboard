import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  goalCreateSchema,
  goalLinkCreateSchema,
  goalListQuerySchema,
  goalMilestoneCreateSchema,
  goalMilestoneUpdateSchema,
  goalUpdateSchema,
  idParamSchema,
  idSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  addGoalLink,
  addGoalMilestone,
  archiveGoal,
  completeGoal,
  createGoal,
  deleteGoalMilestone,
  getGoalDetail,
  listGoals,
  pauseGoal,
  removeGoalLink,
  resumeGoal,
  updateGoal,
  updateGoalMilestone,
} from '../services/goals';
import { parseOrThrow } from '../validate';

const goalMilestoneParamSchema = z.object({ id: idSchema, milestoneId: idSchema }).strict();
const goalLinkParamSchema = z.object({ id: idSchema, linkId: idSchema }).strict();

export function registerGoalRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const nowMs = (): number => (ctx.now ? ctx.now() : Date.now());

  app.get('/api/goals', async (request) => {
    const query = parseOrThrow(goalListQuerySchema, request.query);
    const result = await listGoals(db, query);
    return { data: result.items, meta: { total: result.total } };
  });

  app.post('/api/goals', async (request, reply) => {
    const body = parseOrThrow(goalCreateSchema, request.body ?? {});
    const data = await createGoal(db, body, nowMs());
    return reply.code(201).send({ data });
  });

  app.get('/api/goals/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await getGoalDetail(db, id) };
  });

  app.patch('/api/goals/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(goalUpdateSchema, request.body ?? {});
    return { data: await updateGoal(db, id, body, nowMs()) };
  });

  app.post('/api/goals/:id/pause', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await pauseGoal(db, id, nowMs()) };
  });

  app.post('/api/goals/:id/resume', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await resumeGoal(db, id, nowMs()) };
  });

  app.post('/api/goals/:id/complete', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await completeGoal(db, id, nowMs()) };
  });

  app.post('/api/goals/:id/archive', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    return { data: await archiveGoal(db, id, nowMs()) };
  });

  app.post('/api/goals/:id/milestones', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(goalMilestoneCreateSchema, request.body ?? {});
    const data = await addGoalMilestone(db, id, body, nowMs());
    return reply.code(201).send({ data });
  });

  app.patch('/api/goals/:id/milestones/:milestoneId', async (request) => {
    const { id, milestoneId } = parseOrThrow(goalMilestoneParamSchema, request.params);
    const body = parseOrThrow(goalMilestoneUpdateSchema, request.body ?? {});
    return { data: await updateGoalMilestone(db, id, milestoneId, body, nowMs()) };
  });

  app.delete('/api/goals/:id/milestones/:milestoneId', async (request) => {
    const { id, milestoneId } = parseOrThrow(goalMilestoneParamSchema, request.params);
    return { data: await deleteGoalMilestone(db, id, milestoneId, nowMs()) };
  });

  app.post('/api/goals/:id/links', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(goalLinkCreateSchema, request.body ?? {});
    const data = await addGoalLink(db, id, body, nowMs());
    return reply.code(201).send({ data });
  });

  app.delete('/api/goals/:id/links/:linkId', async (request) => {
    const { id, linkId } = parseOrThrow(goalLinkParamSchema, request.params);
    return { data: await removeGoalLink(db, id, linkId, nowMs()) };
  });
}
