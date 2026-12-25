import type { FastifyInstance } from 'fastify';
import { dailyDateParamSchema, dailyReviewUpdateSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { getDailyReview, updateDailyReview } from '../services/daily-reviews';
import { parseOrThrow } from '../validate';

export function registerDailyReviewRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/daily-reviews/:date', async (request) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    return { data: await getDailyReview(db, date) };
  });

  app.put('/api/daily-reviews/:date', async (request) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    const body = parseOrThrow(dailyReviewUpdateSchema, request.body ?? {});
    return { data: await updateDailyReview(db, date, body) };
  });
}
