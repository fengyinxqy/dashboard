import type { FastifyInstance } from 'fastify';
import { aiModelConfigSaveSchema } from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  clearAiModelConfig,
  getAiModelConfigView,
  saveAiModelConfig,
} from '../services/insights/ai-config';
import { resolveDashboardUserId } from '../services/insights/weekly-report';
import { parseOrThrow } from '../validate';

export function registerInsightsAiConfigRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/insights/ai-config', async (request) => {
    const userId = resolveDashboardUserId(request.headers);
    return { data: await getAiModelConfigView(db, userId) };
  });

  app.put('/api/insights/ai-config', async (request) => {
    const input = parseOrThrow(aiModelConfigSaveSchema, request.body ?? {});
    const userId = resolveDashboardUserId(request.headers);
    return {
      data: await saveAiModelConfig({
        db,
        userId,
        input,
        env: ctx.aiConfigEnv,
        policy: ctx.aiSecurityPolicy,
      }),
    };
  });

  app.delete('/api/insights/ai-config', async (request) => {
    const userId = resolveDashboardUserId(request.headers);
    return { data: await clearAiModelConfig(db, userId) };
  });
}
