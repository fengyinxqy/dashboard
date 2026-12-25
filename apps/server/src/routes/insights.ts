import type { FastifyInstance } from 'fastify';
import { insightsPeriodQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { getInsightsPeriod } from '../services/insights/compute';
import { parseOrThrow } from '../validate';

export function registerInsightsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/insights/period', async (request) => {
    const query = parseOrThrow(insightsPeriodQuerySchema, request.query);
    return { data: await getInsightsPeriod(db, query) };
  });
}
