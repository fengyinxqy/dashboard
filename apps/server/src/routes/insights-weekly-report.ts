import type { FastifyInstance } from 'fastify';
import { weeklyReportAiRequestSchema, weeklyReportQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  generateWeeklyReportAi,
  getWeeklyReport,
  resolveDashboardUserId,
} from '../services/insights/weekly-report';
import { parseOrThrow } from '../validate';

export function registerInsightsWeeklyReportRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/insights/weekly-report', async (request) => {
    const query = parseOrThrow(weeklyReportQuerySchema, request.query);
    const userId = resolveDashboardUserId(request.headers);
    return {
      data: await getWeeklyReport(db, {
        userId,
        query,
        channel: ctx.weeklyAiChannel ?? null,
        nowMs: ctx.now ? ctx.now() : undefined,
      }),
    };
  });

  app.post('/api/insights/weekly-report/ai', async (request) => {
    const query = parseOrThrow(weeklyReportAiRequestSchema, request.body ?? {});
    const userId = resolveDashboardUserId(request.headers);
    return {
      data: await generateWeeklyReportAi(db, {
        userId,
        query,
        channel: ctx.weeklyAiChannel ?? null,
        nowMs: ctx.now ? ctx.now() : undefined,
      }),
    };
  });
}
