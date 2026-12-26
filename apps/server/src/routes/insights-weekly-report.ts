import type { FastifyInstance } from 'fastify';
import { weeklyReportAiRequestSchema, weeklyReportQuerySchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  generateWeeklyReportAi,
  getWeeklyReport,
  resolveDashboardUserId,
  type WeeklyAiChannel,
} from '../services/insights/weekly-report';
import { parseOrThrow } from '../validate';

/** 固定注入优先（含显式 null 禁用），否则按受信用户解析其各自保存的模型配置 */
async function resolveChannel(ctx: AppContext, userId: string): Promise<WeeklyAiChannel | null> {
  if (ctx.weeklyAiChannel !== undefined) return ctx.weeklyAiChannel;
  if (ctx.weeklyAiChannelResolver) return ctx.weeklyAiChannelResolver(userId);
  return null;
}

export function registerInsightsWeeklyReportRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/insights/weekly-report', async (request) => {
    const query = parseOrThrow(weeklyReportQuerySchema, request.query);
    const userId = resolveDashboardUserId(request.headers);
    return {
      data: await getWeeklyReport(db, {
        userId,
        query,
        channel: await resolveChannel(ctx, userId),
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
        channel: await resolveChannel(ctx, userId),
        nowMs: ctx.now ? ctx.now() : undefined,
      }),
    };
  });
}
