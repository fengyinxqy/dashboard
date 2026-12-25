import {
  INSIGHTS_TIMEZONE,
  type AiDelegationStatus,
  type InsightsAiCurrentStatus,
  type InsightsAiCycle,
  type InsightsAiDelegationItem,
  type InsightsAiDelegationsPeriod,
  type InsightsAiDelegationsResponse,
  type InsightsAiEventBucket,
  type InsightsAiPolicy,
  type InsightsPeriodQuery,
} from '@dashboard/shared';
import type { Db } from '../../db';
import type { AiDelegationRow } from '../../db/mappers';
import { InsightsEngine, type InsightsEngineOptions } from './compute';
import { loadInsightsSource, type InsightsSource } from './source';
import { localDate, median, roundTo, toMs } from './time';

const AI_STATUSES: AiDelegationStatus[] = [
  'awaiting_pickup',
  'running',
  'needs_user',
  'pending_acceptance',
  'archived',
  'failed',
  'cancelled',
];

const AI_POLICY: InsightsAiPolicy = {
  ai_time_excluded_from_personal_focus: true,
  retry_dedup_key: 'request_id',
  event_date_basis: 'event_local_date',
  cycle_basis: 'dispatched_to_archived',
  missing_timestamps_not_estimated: true,
  inaccessible_filtered_before_aggregation: true,
};

interface CycleResult {
  minutes: number | null;
  reason: InsightsAiDelegationItem['cycle_unavailable_reason'];
}

function computeCycle(row: AiDelegationRow): CycleResult {
  if (row.status !== 'archived') return { minutes: null, reason: 'not_archived' };
  if (!row.archived_at) return { minutes: null, reason: 'missing_archived_at' };
  if (!row.dispatched_at) return { minutes: null, reason: 'missing_dispatched_at' };
  const archivedMs = toMs(row.archived_at);
  const dispatchedMs = toMs(row.dispatched_at);
  if (archivedMs === null || dispatchedMs === null || archivedMs < dispatchedMs) {
    return { minutes: null, reason: 'invalid_timestamps' };
  }
  return { minutes: roundTo((archivedMs - dispatchedMs) / 60_000, 1), reason: null };
}

function buildItem(row: AiDelegationRow, offsetMinutes: number): InsightsAiDelegationItem {
  const cycle = computeCycle(row);
  const attempts = Number(row.attempts) || 0;
  return {
    id: row.id,
    request_id: row.request_id,
    title: row.title,
    status: row.status,
    attempts,
    retried: attempts > 1,
    created_at: row.created_at,
    dispatched_at: row.dispatched_at,
    archived_at: row.archived_at,
    returned_to_self_at: row.returned_to_self_at,
    returned: row.returned_to_self_at !== null,
    event_dates: {
      delegated: localDate(row.created_at, offsetMinutes),
      dispatched: localDate(row.dispatched_at, offsetMinutes),
      archived: row.status === 'archived' ? localDate(row.archived_at, offsetMinutes) : null,
      returned: localDate(row.returned_to_self_at, offsetMinutes),
      first_delivered: null,
      pending_acceptance: null,
    },
    cycle_minutes: cycle.minutes,
    cycle_unavailable_reason: cycle.reason,
    cycle_basis: cycle.minutes === null ? null : 'dispatched_to_archived',
  };
}

function inWindow(date: string | null, start: string, end: string): boolean {
  return date !== null && date >= start && date <= end;
}

function latestInWindow(item: InsightsAiDelegationItem, start: string, end: string): string {
  const dates = [item.event_dates.delegated, item.event_dates.archived, item.event_dates.returned]
    .filter((date): date is string => inWindow(date, start, end))
    .sort();
  return dates[dates.length - 1] ?? '';
}

function buildItems(
  rows: AiDelegationRow[],
  start: string,
  end: string,
  offsetMinutes: number,
): InsightsAiDelegationItem[] {
  const items = rows
    .map((row) => buildItem(row, offsetMinutes))
    .filter((item) =>
      [item.event_dates.delegated, item.event_dates.archived, item.event_dates.returned].some((date) =>
        inWindow(date, start, end),
      ),
    );
  items.sort((a, b) => {
    const latest = latestInWindow(b, start, end).localeCompare(latestInWindow(a, start, end));
    return latest !== 0 ? latest : a.id.localeCompare(b.id);
  });
  return items;
}

function buildCurrentStatus(
  rows: AiDelegationRow[],
  today: string,
  offsetMinutes: number,
): InsightsAiCurrentStatus {
  const byStatus = Object.fromEntries(AI_STATUSES.map((status) => [status, 0])) as Record<
    AiDelegationStatus,
    number
  >;
  for (const row of rows) {
    if (row.status in byStatus) byStatus[row.status] += 1;
  }
  const toItem = (row: AiDelegationRow) => buildItem(row, offsetMinutes);
  const byUpdatedDesc = (a: AiDelegationRow, b: AiDelegationRow) =>
    b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id);
  const pendingAcceptance = rows
    .filter((row) => row.status === 'pending_acceptance' && row.archived_at === null)
    .sort(byUpdatedDesc);
  const failedNotReturned = rows
    .filter((row) => row.status === 'failed' && row.returned_to_self_at === null)
    .sort(byUpdatedDesc);
  const cancelledNotReturned = rows
    .filter((row) => row.status === 'cancelled' && row.returned_to_self_at === null)
    .sort(byUpdatedDesc);
  const returned = rows
    .filter((row) => row.returned_to_self_at !== null)
    .sort(
      (a, b) =>
        (b.returned_to_self_at ?? '').localeCompare(a.returned_to_self_at ?? '') ||
        a.id.localeCompare(b.id),
    );
  return {
    as_of: today,
    accessible_count: rows.length,
    by_status: byStatus,
    pending_acceptance: pendingAcceptance.map(toItem),
    failed_not_returned: failedNotReturned.map(toItem),
    cancelled_not_returned: cancelledNotReturned.map(toItem),
    returned: returned.map(toItem),
  };
}

function unknownEventBucket(
  timestampAvailable: boolean,
  unavailableReason: InsightsAiEventBucket['unavailable_reason'],
): InsightsAiEventBucket {
  return {
    count: null,
    ids: [],
    timestamp_available: timestampAvailable,
    unavailable_reason: unavailableReason,
  };
}

function eventBucket(ids: string[]): InsightsAiEventBucket {
  const sorted = [...ids].sort();
  return { count: sorted.length, ids: sorted, timestamp_available: true, unavailable_reason: null };
}

interface EventsAndCycle {
  events: InsightsAiDelegationsResponse['events'];
  cycle: InsightsAiCycle;
}

function buildEventsAndCycle(
  rows: AiDelegationRow[],
  start: string,
  end: string,
  offsetMinutes: number,
  unknown: boolean,
): EventsAndCycle {
  const firstDelivered = unknownEventBucket(false, 'first_delivery_timestamp_missing');
  const pendingAcceptanceEvent = unknownEventBucket(false, 'pending_acceptance_timestamp_missing');
  if (unknown) {
    return {
      events: {
        delegated: unknownEventBucket(true, null),
        first_delivered: firstDelivered,
        pending_acceptance: pendingAcceptanceEvent,
        archived: unknownEventBucket(true, null),
        returned: unknownEventBucket(true, null),
      },
      cycle: {
        samples: [],
        sample_count: null,
        median_minutes: null,
        skipped_ids: [],
        unknown_reason: 'no_recorded_days',
        basis: 'dispatched_to_archived',
      },
    };
  }

  const delegatedIds: string[] = [];
  const archivedRows: AiDelegationRow[] = [];
  const returnedIds: string[] = [];
  for (const row of rows) {
    const created = localDate(row.created_at, offsetMinutes);
    if (inWindow(created, start, end)) delegatedIds.push(row.id);
    const archived = row.status === 'archived' ? localDate(row.archived_at, offsetMinutes) : null;
    if (inWindow(archived, start, end)) archivedRows.push(row);
    const returned = localDate(row.returned_to_self_at, offsetMinutes);
    if (inWindow(returned, start, end)) returnedIds.push(row.id);
  }

  const samples: number[] = [];
  const skippedIds: string[] = [];
  for (const row of archivedRows) {
    const { minutes } = computeCycle(row);
    if (minutes === null) skippedIds.push(row.id);
    else samples.push(minutes);
  }
  samples.sort((a, b) => a - b);
  skippedIds.sort();
  const medianValue = median(samples);

  return {
    events: {
      delegated: eventBucket(delegatedIds),
      first_delivered: firstDelivered,
      pending_acceptance: pendingAcceptanceEvent,
      archived: eventBucket(archivedRows.map((row) => row.id)),
      returned: eventBucket(returnedIds),
    },
    cycle: {
      samples,
      sample_count: samples.length,
      median_minutes: medianValue === null ? null : roundTo(medianValue, 1),
      skipped_ids: skippedIds,
      unknown_reason: null,
      basis: 'dispatched_to_archived',
    },
  };
}

function buildPeriodInfo(
  engine: InsightsEngine,
  query: InsightsPeriodQuery,
): InsightsAiDelegationsPeriod {
  const period = engine.buildPeriodForQuery(query);
  return {
    key: period.key,
    label: period.label,
    start: period.start,
    effective_end: period.effective_end,
    calendar_end: period.calendar_end,
    status: period.status,
    recorded_days: period.coverage.recorded_days.length,
    coverage: period.coverage,
    unknown_reason: period.facts.unknown_reason,
  };
}

export function buildAiDelegationsResponse(
  source: InsightsSource,
  query: InsightsPeriodQuery,
  options: InsightsEngineOptions = {},
): InsightsAiDelegationsResponse {
  const engine = new InsightsEngine(source, options);
  const period = buildPeriodInfo(engine, query);
  const unknown = period.unknown_reason === 'no_recorded_days';
  const rows = source.aiDelegations;
  const { events, cycle } = buildEventsAndCycle(
    rows,
    period.start,
    period.effective_end,
    engine.offsetMinutes,
    unknown,
  );
  return {
    meta: {
      today: engine.today,
      timezone: INSIGHTS_TIMEZONE,
      offset_minutes: engine.offsetMinutes,
    },
    coverage_start: engine.coverageStart,
    coverage_end: engine.coverageEnd,
    period,
    events,
    cycle,
    current_status: buildCurrentStatus(rows, engine.today, engine.offsetMinutes),
    items: unknown ? [] : buildItems(rows, period.start, period.effective_end, engine.offsetMinutes),
    policy: AI_POLICY,
  };
}

export async function getInsightsAiDelegations(
  db: Db,
  query: InsightsPeriodQuery,
  options: InsightsEngineOptions = {},
): Promise<InsightsAiDelegationsResponse> {
  const source = await loadInsightsSource(db);
  return buildAiDelegationsResponse(source, query, options);
}
