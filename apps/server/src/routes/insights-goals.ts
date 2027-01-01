import type { FastifyInstance } from 'fastify';
import { goalInsightsQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { getGoalInsights } from '../services/goal-insights';
import { parseOrThrow } from '../validate';

export function registerInsightsGoalRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  app.get('/api/insights/goals', async (request) => {
    const query = parseOrThrow(goalInsightsQuerySchema, request.query);
    const nowMs = ctx.now ? ctx.now() : Date.now();
    return { data: await getGoalInsights(db, query, { nowMs }) };
  });
}
