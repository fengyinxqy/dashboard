import type {
  HabitWithStats,
  InsightsDayState,
  InsightsPeriodResponse,
} from '@dashboard/shared';
import { buildQuery, request } from '@/api/client';
import { api } from '@/api/endpoints';
import { addDaysUtc, computeHabitInsights, parseDateOrIsoToLocalYmd } from './engine';
import type {
  HabitInsightInput,
  HabitInsightsComputeOptions,
  HabitInsightsQuery,
  HabitInsightsResult,
} from './types';

const COMPARISON_REASON_LABELS: Record<string, string> = {
  empty_current_window: '当前区间为空，不比较',
  current_before_coverage: '当前区间早于历史覆盖起点，不比较',
  current_unrecorded: '当前区间含未记录日，不比较',
  previous_before_coverage: '上期早于历史覆盖起点，不比较',
  previous_unrecorded: '上期含未记录日，不比较',
  previous_future: '上期含未来日期，不比较',
  current_no_recorded_days: '当前区间无已记录日，不比较',
  previous_no_recorded_days: '上期无已记录日，不比较',
};

function mergePeriodDayStates(periodResponse: InsightsPeriodResponse): Record<string, InsightsDayState> {
  const merged: Record<string, InsightsDayState> = {};
  if (periodResponse.period.comparison.previous) {
    Object.assign(merged, periodResponse.period.comparison.previous.coverage.day_states);
  }
  Object.assign(merged, periodResponse.period.coverage.day_states);
  for (const futureDate of periodResponse.period.coverage.future_days) {
    merged[futureDate] = 'future';
  }
  return merged;
}

function formatComparisonBlockReason(periodResponse: InsightsPeriodResponse): string | null {
  if (periodResponse.period.comparison.eligible) return null;
  const first = periodResponse.period.comparison.reasons[0];
  if (!first) return '上期数据不完整，暂不比较';
  return COMPARISON_REASON_LABELS[first.code] ?? '上期数据不完整，暂不比较';
}

export function mapHabitWithStatsToInput(habit: HabitWithStats): HabitInsightInput {
  return {
    id: habit.id,
    name: habit.name,
    icon: habit.icon,
    color: habit.color,
    target_days_per_week: habit.target_days_per_week,
    scheduled_weekdays: null,
    archived: habit.archived,
    archived_at: null,
    created_at: habit.created_at,
    sort_order: habit.sort_order,
    checkins: habit.checkins,
  };
}

/**
 * 将后端 /api/habits 与 /api/insights/period 响应组合为 HabitInsightsResult。
 * 允许父页面（如 ARIE-43 / ARIE-48）直接传入已拉取的 periodResponse，避免重复请求。
 */
export function computeHabitInsightsFromApiPayload(
  habits: readonly HabitWithStats[],
  periodResponse: InsightsPeriodResponse,
  query: HabitInsightsQuery,
): HabitInsightsResult {
  const inputs = habits.map(mapHabitWithStatsToInput);
  const options: HabitInsightsComputeOptions = {
    today: periodResponse.meta.today,
    offset_minutes: periodResponse.meta.offset_minutes,
    coverage_start: periodResponse.coverage_start,
    day_states: mergePeriodDayStates(periodResponse),
    comparison_eligible: periodResponse.period.comparison.eligible,
    comparison_block_reason: formatComparisonBlockReason(periodResponse),
  };
  return computeHabitInsights(inputs, query, options);
}

function doesPeriodResponseMatchQuery(
  response: InsightsPeriodResponse | null | undefined,
  query: HabitInsightsQuery,
): response is InsightsPeriodResponse {
  if (!response) return false;
  if (response.period.key !== query.period) return false;
  if (query.period === 'custom') {
    if (query.start && response.period.start !== query.start) return false;
    if (query.end && response.period.calendar_end !== query.end) return false;
  }
  return true;
}

/**
 * 只读拉取习惯洞察所需数据（不改动共享 endpoints.ts，直接复用底层 request 与 api.listHabits）。
 * 拉取足够长的历史打卡范围（自 coverage_start 或至少 366 天前至 today），确保当前与历史最长连续纪录可完整复算。
 */
export async function loadHabitInsightsFromApi(
  query: HabitInsightsQuery,
  existingPeriodResponse?: InsightsPeriodResponse | null,
  signal?: AbortSignal,
): Promise<HabitInsightsResult> {
  const matchedExisting = doesPeriodResponseMatchQuery(existingPeriodResponse, query)
    ? existingPeriodResponse
    : null;

  const periodResponse =
    matchedExisting ??
    (await request<InsightsPeriodResponse>(
      `/api/insights/period${buildQuery({
        period: query.period,
        start: query.period === 'custom' ? query.start : undefined,
        end: query.period === 'custom' ? query.end : undefined,
      })}`,
      signal ? { signal } : undefined,
    ));

  const today = periodResponse.meta.today;
  const fallbackFrom = addDaysUtc(today, -365);
  const candidates = [fallbackFrom];
  if (periodResponse.coverage_start) candidates.push(periodResponse.coverage_start);
  if (periodResponse.period.start) candidates.push(periodResponse.period.start);
  if (periodResponse.period.comparison.previous?.start) {
    candidates.push(periodResponse.period.comparison.previous.start);
  }
  const from = candidates.reduce((earliest, cur) => (cur < earliest ? cur : earliest), fallbackFrom);
  const to = today;

  const habits = await api.listHabits(
    {
      from,
      to,
      include_archived: true,
    },
    signal,
  );

  // 如果存在更早创建的习惯且 coverage_start 缺失，补齐至习惯最早创建日（只做一次保护）
  const earliestCreated = habits
    .map((h) => parseDateOrIsoToLocalYmd(h.created_at, periodResponse.meta.offset_minutes))
    .filter((d): d is string => d !== null)
    .reduce<string | null>((min, cur) => (!min || cur < min ? cur : min), null);

  if (earliestCreated && earliestCreated < from) {
    const fullHabits = await api.listHabits(
      {
        from: earliestCreated,
        to,
        include_archived: true,
      },
      signal,
    );
    return computeHabitInsightsFromApiPayload(fullHabits, periodResponse, query);
  }

  return computeHabitInsightsFromApiPayload(habits, periodResponse, query);
}
