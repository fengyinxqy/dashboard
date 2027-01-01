import type { FastifyInstance } from 'fastify';
import { goalDecomposeApplySchema, goalDecomposePreviewSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import { resolveDashboardUserId, type WeeklyAiChannel } from '../services/insights/weekly-report';
import { applyGoalDecomposition, previewGoalDecomposition } from '../services/goal-decompose';
import { parseOrThrow } from '../validate';

/** 与周报 AI 一致：固定注入优先（含显式 null 禁用），否则按受信用户解析已保存模型配置 */
async function resolveChannel(ctx: AppContext, userId: string): Promise<WeeklyAiChannel | null> {
  if (ctx.weeklyAiChannel !== undefined) return ctx.weeklyAiChannel;
  if (ctx.weeklyAiChannelResolver) return ctx.weeklyAiChannelResolver(userId);
  return null;
}

export function registerGoalDecomposeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const nowMs = (): number => (ctx.now ? ctx.now() : Date.now());

  app.post('/api/goals/decompose/preview', async (request) => {
    const body = parseOrThrow(goalDecomposePreviewSchema, request.body ?? {});
    const userId = resolveDashboardUserId(request.headers);
    let channel: WeeklyAiChannel | null = null;
    let channelError: unknown;
    if (body.use_ai !== false) {
      try {
        channel = await resolveChannel(ctx, userId);
      } catch (error) {
        channelError = error;
      }
    }
    return {
      data: await previewGoalDecomposition(db, body, { nowMs: nowMs(), channel, channelError }),
    };
  });

  app.post('/api/goals/decompose/apply', async (request) => {
    const body = parseOrThrow(goalDecomposeApplySchema, request.body ?? {});
    return { data: await applyGoalDecomposition(db, body, nowMs()) };
  });
}
