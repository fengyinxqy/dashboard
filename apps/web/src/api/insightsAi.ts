import type { InsightsAiDelegationsResponse, InsightsPeriodQuery } from '@dashboard/shared';
import { buildQuery, request } from './client';

/**
 * AI 委派效率洞察（ARIE-46）。
 * 独立于 ARIE-42 的 /api/insights/period，便于与页面入口/注册（ARIE-43）解耦。
 */
export function fetchInsightsAiDelegations(
  query: InsightsPeriodQuery,
  signal?: AbortSignal,
): Promise<InsightsAiDelegationsResponse> {
  const qs = buildQuery({
    period: query.period,
    start: query.start,
    end: query.end,
  });
  return request<InsightsAiDelegationsResponse>(`/api/insights/ai-delegations${qs}`, { signal });
}
