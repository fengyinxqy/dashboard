import type { InsightsPeriodQuery, InsightsTimeExecutionResponse } from '@dashboard/shared';
import { buildQuery, request } from '@/api/client';

export function fetchInsightsTimeExecution(
  query: InsightsPeriodQuery,
  signal?: AbortSignal,
): Promise<InsightsTimeExecutionResponse> {
  const qs = buildQuery({
    period: query.period,
    start: query.period === 'custom' ? query.start : undefined,
    end: query.period === 'custom' ? query.end : undefined,
  });
  return request<InsightsTimeExecutionResponse>(`/api/insights/time-execution${qs}`, { signal });
}
