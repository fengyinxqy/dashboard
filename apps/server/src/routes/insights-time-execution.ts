import type { FastifyInstance } from 'fastify';
import { insightsPeriodQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { getInsightsTimeExecution } from '../services/insights/time-execution';
import { parseOrThrow } from '../validate';

export function registerInsightsTimeExecutionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/insights/time-execution', async (request) => {
    const query = parseOrThrow(insightsPeriodQuerySchema, request.query);
    return { data: await getInsightsTimeExecution(db, query) };
  });
}
