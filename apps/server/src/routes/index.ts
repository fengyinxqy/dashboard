import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { registerAiDelegationRoutes } from './ai-delegations';
import { registerCountdownRoutes } from './countdowns';
import { registerDailyPlanRoutes } from './daily-plans';
import { registerDailyReviewRoutes } from './daily-reviews';
import { registerDashboardRoutes } from './dashboard';
import { registerEventRoutes } from './events';
import { registerFeatureRequestRoutes } from './feature-requests';
import { registerFocusRoutes } from './focus';
import { registerHabitRoutes } from './habits';
import { registerInsightsRoutes } from './insights';
import { registerInsightsTimeExecutionRoutes } from './insights-time-execution';
import { registerInsightsWeeklyReportRoutes } from './insights-weekly-report';
import { registerLinkRoutes } from './links';
import { registerNoteRoutes } from './notes';
import { registerSearchRoutes } from './search';
import { registerSystemRoutes } from './system';
import { registerTaskRoutes } from './tasks';

export function registerRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerSystemRoutes(app, ctx);
  registerDashboardRoutes(app, ctx);
  registerDailyPlanRoutes(app, ctx);
  registerDailyReviewRoutes(app, ctx);
  registerAiDelegationRoutes(app, ctx);
  registerTaskRoutes(app, ctx);
  registerHabitRoutes(app, ctx);
  registerFocusRoutes(app, ctx);
  registerInsightsRoutes(app, ctx);
  registerInsightsTimeExecutionRoutes(app, ctx);
  registerInsightsWeeklyReportRoutes(app, ctx);
  registerNoteRoutes(app, ctx);
  registerEventRoutes(app, ctx);
  registerCountdownRoutes(app, ctx);
  registerLinkRoutes(app, ctx);
  registerFeatureRequestRoutes(app, ctx);
  registerSearchRoutes(app, ctx);
}
