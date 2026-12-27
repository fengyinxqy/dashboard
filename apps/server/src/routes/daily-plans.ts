import type { FastifyInstance } from 'fastify';
import {
  carryoverApplySchema,
  carryoverUndoParamSchema,
  dailyDateParamSchema,
  dailyPlanUpdateSchema,
  dailySuggestionParamSchema,
  scheduleSuggestionConfirmSchema,
  scheduleSuggestionCreateSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  applyCarryover,
  confirmScheduleSuggestion,
  createScheduleSuggestion,
  getDailyPlanResponse,
  undoCarryover,
  updateDailyPlan,
} from '../services/daily-plans';
import { resolveDashboardUserId } from '../services/insights/weekly-report';
import { parseOrThrow } from '../validate';

export function registerDailyPlanRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/daily-plans/:date', async (request) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    return { data: await getDailyPlanResponse(db, date) };
  });

  app.put('/api/daily-plans/:date', async (request) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    const body = parseOrThrow(dailyPlanUpdateSchema, request.body ?? {});
    return { data: await updateDailyPlan(db, date, body) };
  });

  app.post('/api/daily-plans/:date/carryover', async (request) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    const body = parseOrThrow(carryoverApplySchema, request.body ?? {});
    return { data: await applyCarryover(db, date, body.items) };
  });

  app.delete('/api/daily-plans/:date/carryover/:taskId', async (request) => {
    const { date, taskId } = parseOrThrow(carryoverUndoParamSchema, request.params);
    return { data: await undoCarryover(db, date, taskId) };
  });

  app.post('/api/daily-plans/:date/suggestions', async (request, reply) => {
    const { date } = parseOrThrow(dailyDateParamSchema, request.params);
    const body = parseOrThrow(scheduleSuggestionCreateSchema, request.body ?? {});
    const data = await createScheduleSuggestion(db, date, body, new Date(), async () => {
      if (ctx.weeklyAiChannel !== undefined) return ctx.weeklyAiChannel;
      return ctx.weeklyAiChannelResolver?.(resolveDashboardUserId(request.headers));
    });
    return reply.code(201).send({ data });
  });

  app.post('/api/daily-plans/:date/suggestions/:suggestionId/confirm', async (request) => {
    const { date, suggestionId } = parseOrThrow(dailySuggestionParamSchema, request.params);
    const body = parseOrThrow(scheduleSuggestionConfirmSchema, request.body ?? {});
    return { data: await confirmScheduleSuggestion(db, date, suggestionId, body) };
  });
}
