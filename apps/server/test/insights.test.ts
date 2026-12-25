import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  insightsPeriodQuerySchema,
  type InsightsCoverage,
  type InsightsDayFact,
  type InsightsDelta,
  type InsightsPeriod,
  type InsightsPeriodDeltas,
  type InsightsPeriodDetails,
  type InsightsPeriodFacts,
  type InsightsPeriodQuery,
  type InsightsRate,
  type InsightsReviewStatus,
} from '@dashboard/shared';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { addDays, compareDates } from '../src/dates';
import { getInsightsPeriod } from '../src/services/insights/compute';
import { enumerateDates } from '../src/services/insights/time';

interface ScenarioFixture {
  today: string;
  tables: Record<string, Record<string, unknown>[]>;
}

type ScenarioName = 'cross_year' | 'leap_day' | 'timezone_boundary';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/insights-query-fixture.json', import.meta.url), 'utf8'),
) as { scenarios: Record<ScenarioName, ScenarioFixture> };

type NumericDayKey = Exclude<keyof InsightsDayFact, 'date' | 'state' | 'review_status'>;

const NUMERIC_DAY_KEYS: NumericDayKey[] = [
  'tasks_planned',
  'tasks_completed',
  'planned_minutes_total',
  'task_focus_minutes',
  'standalone_focus_minutes',
  'focus_minutes_total',
  'tasks_without_time',
  'habit_checkins_raw',
];

const DELTA_KEYS = [
  'tasks_completed_days',
  'tasks_planned_days',
  'task_completion_rate',
  'unique_tasks_planned',
  'unique_tasks_completed',
  'unique_task_completion_rate',
  'planned_task_minutes',
  'focus_minutes_total',
  'focus_ratio',
  'tasks_without_time',
  'time_recorded_rate',
  'habit_quota_rate',
  'habit_checkins',
  'ai_archived_deliveries',
  'ai_cycle_median_minutes',
  'deferred_task_days',
  'cancelled_task_days',
  'review_final_rate',
  'review_any_rate',
] as const;

type DeltaKey = (typeof DELTA_KEYS)[number];
type DeltaUnit = InsightsDelta['unit'];

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function expectRate(rate: InsightsRate, numerator: number, denominator: number, digits = 1): void {
  expect(rate.unit).toBe('percent');
  expect(rate.numerator).toBe(numerator);
  expect(rate.denominator).toBe(denominator);
  if (denominator === 0) {
    expect(rate.value).toBeNull();
    expect(rate.null_reason).toBe('zero_denominator');
    return;
  }
  expect(rate.null_reason).toBeUndefined();
  expect(rate.value).toBe(roundTo((numerator / denominator) * 100, digits));
}

function expectUnknownRate(rate: InsightsRate): void {
  expect(rate).toEqual({
    numerator: null,
    denominator: null,
    value: null,
    unit: 'percent',
    null_reason: 'no_recorded_days',
  });
}

/** 无已记录日窗口：全部计数/时长为 null、比率为 no_recorded_days、各详情块未知 */
function expectUnknownWindow(input: {
  facts: InsightsPeriodFacts;
  details: InsightsPeriodDetails;
}): void {
  const { facts, details } = input;
  expect(facts.recorded_days).toBe(0);
  expect(facts.unknown_reason).toBe('no_recorded_days');
  for (const key of [
    'tasks_planned_days',
    'tasks_completed_days',
    'unique_tasks_planned',
    'unique_tasks_completed',
    'planned_task_minutes',
    'task_focus_minutes',
    'standalone_focus_minutes',
    'focus_minutes_total',
    'tasks_without_time',
    'habit_checkins',
    'deferred_task_days',
    'cancelled_task_days',
  ] as const) {
    expect(facts[key], key).toBeNull();
  }
  expectUnknownRate(facts.task_completion_rate);
  expectUnknownRate(facts.unique_task_completion_rate);
  expectUnknownRate(facts.focus_ratio);
  expectUnknownRate(facts.time_recorded_rate);
  expect(facts.habit_quota).toEqual({
    done: null,
    expected: null,
    rate: {
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: 'no_recorded_days',
    },
    weeks: [],
    unknown_reason: 'no_recorded_days',
  });
  expect(facts.ai).toEqual({
    archived_deliveries: null,
    archived_ids: [],
    cycle_samples: [],
    cycle_median_minutes: null,
    returned_events: null,
    returned_ids: [],
    unknown_reason: 'no_recorded_days',
  });
  expect(facts.review).toEqual({
    recorded_days: 0,
    final_days: null,
    draft_days: null,
    skipped_days: null,
    no_review_days: null,
    final_rate: {
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: 'no_recorded_days',
    },
    any_rate: {
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: 'no_recorded_days',
    },
    unknown_reason: 'no_recorded_days',
  });
  expect(details).toEqual({
    deferred_ids: [],
    cancelled_pairs: [],
    carryover_cancel_pairs: [],
    direct_cancel_pairs: [],
    unique_planned_task_ids: [],
    unique_completed_task_ids: [],
    unknown_reason: 'no_recorded_days',
  });
}

function getDay(days: InsightsDayFact[], date: string): InsightsDayFact {
  const day = days.find((item) => item.date === date);
  if (!day) throw new Error(`fixture day not found: ${date}`);
  return day;
}

/** 由明细复算汇总，验证「汇总可由明细复算」与「缺失与零分开」 */
function checkWindow(input: {
  facts: InsightsPeriodFacts;
  days: InsightsDayFact[];
  details: InsightsPeriodDetails;
  coverage: InsightsCoverage;
}): void {
  const { facts, days, details, coverage } = input;

  expect(coverage.start).toBe(days[0]?.date ?? null);
  expect(coverage.end).toBe(days[days.length - 1]?.date ?? null);
  expect(coverage.total_days).toBe(days.length);
  for (const day of days) {
    expect(coverage.day_states[day.date]).toBe(day.state);
  }

  for (const day of days.filter((item) => item.state !== 'recorded')) {
    for (const key of NUMERIC_DAY_KEYS) {
      expect(day[key], `${day.date}.${key} 应为 null`).toBeNull();
    }
    expect(day.review_status).toBeNull();
  }

  const recorded = days.filter((item) => item.state === 'recorded');
  for (const day of recorded) {
    for (const key of NUMERIC_DAY_KEYS) {
      expect(typeof day[key], `${day.date}.${key} 应为数值`).toBe('number');
    }
    expect(day.review_status).not.toBeNull();
    expect(day.task_focus_minutes! + day.standalone_focus_minutes!).toBe(day.focus_minutes_total);
  }
  expect([...recorded.map((item) => item.date)]).toEqual(coverage.recorded_days);

  if (facts.unknown_reason === 'no_recorded_days') {
    expect(recorded).toHaveLength(0);
    expectUnknownWindow({ facts, details });
    return;
  }
  expect(facts.unknown_reason).toBeNull();
  expect(details.unknown_reason).toBeNull();
  expect(facts.habit_quota.unknown_reason).toBeNull();
  expect(facts.ai.unknown_reason).toBeNull();
  expect(facts.review.unknown_reason).toBeNull();

  const sum = (key: NumericDayKey): number => recorded.reduce((acc, day) => acc + (day[key] ?? 0), 0);

  expect(facts.recorded_days).toBe(recorded.length);
  expect(facts.tasks_planned_days).toBe(sum('tasks_planned'));
  expect(facts.tasks_completed_days).toBe(sum('tasks_completed'));
  expect(facts.planned_task_minutes).toBe(sum('planned_minutes_total'));
  expect(facts.task_focus_minutes).toBe(sum('task_focus_minutes'));
  expect(facts.standalone_focus_minutes).toBe(sum('standalone_focus_minutes'));
  expect(facts.focus_minutes_total).toBe(sum('focus_minutes_total'));
  expect(facts.focus_minutes_total).toBe(facts.task_focus_minutes! + facts.standalone_focus_minutes!);
  expect(facts.tasks_without_time).toBe(sum('tasks_without_time'));
  expect(facts.habit_checkins).toBe(sum('habit_checkins_raw'));

  expectRate(facts.task_completion_rate, facts.tasks_completed_days!, facts.tasks_planned_days!);
  expectRate(facts.unique_task_completion_rate, facts.unique_tasks_completed!, facts.unique_tasks_planned!);
  expectRate(facts.focus_ratio, facts.focus_minutes_total!, facts.planned_task_minutes!, 0);
  expectRate(
    facts.time_recorded_rate,
    facts.tasks_planned_days! - facts.tasks_without_time!,
    facts.tasks_planned_days!,
  );

  expect([...details.unique_planned_task_ids].sort()).toEqual(details.unique_planned_task_ids);
  expect(new Set(details.unique_planned_task_ids).size).toBe(details.unique_planned_task_ids.length);
  expect([...details.unique_completed_task_ids].sort()).toEqual(details.unique_completed_task_ids);
  expect(new Set(details.unique_completed_task_ids).size).toBe(details.unique_completed_task_ids.length);
  expect(facts.unique_tasks_planned).toBe(details.unique_planned_task_ids.length);
  expect(facts.unique_tasks_completed).toBe(details.unique_completed_task_ids.length);

  expect([...details.deferred_ids].sort()).toEqual(details.deferred_ids);
  expect(new Set(details.deferred_ids).size).toBe(details.deferred_ids.length);
  expect(facts.deferred_task_days).toBe(details.deferred_ids.length);

  const cancelledPairs = new Set(details.cancelled_pairs);
  expect(cancelledPairs.size).toBe(details.cancelled_pairs.length);
  expect([...details.cancelled_pairs].sort()).toEqual(details.cancelled_pairs);
  for (const pair of [...details.carryover_cancel_pairs, ...details.direct_cancel_pairs]) {
    expect(cancelledPairs.has(pair)).toBe(true);
  }
  const cancelUnion = new Set([...details.carryover_cancel_pairs, ...details.direct_cancel_pairs]);
  expect(cancelUnion.size).toBe(cancelledPairs.size);
  for (const pair of details.cancelled_pairs) {
    expect(pair).toMatch(/^[^|]+\|\d{4}-\d{2}-\d{2}$/);
  }
  expect(facts.cancelled_task_days).toBe(cancelledPairs.size);

  const reviewCounts: Record<InsightsReviewStatus, number> = { final: 0, draft: 0, skipped: 0, no_review: 0 };
  for (const day of recorded) {
    reviewCounts[day.review_status as InsightsReviewStatus] += 1;
  }
  expect(facts.review).toMatchObject({
    recorded_days: recorded.length,
    final_days: reviewCounts.final,
    draft_days: reviewCounts.draft,
    skipped_days: reviewCounts.skipped,
    no_review_days: reviewCounts.no_review,
  });
  expectRate(facts.review.final_rate, reviewCounts.final, recorded.length);
  expectRate(facts.review.any_rate, reviewCounts.final + reviewCounts.draft + reviewCounts.skipped, recorded.length);

  let quotaDone = 0;
  let quotaExpected = 0;
  for (const week of facts.habit_quota.weeks) {
    expect(week.done).toBe(week.habits.reduce((total, habit) => total + habit.counted, 0));
    expect(week.expected).toBe(week.habits.reduce((total, habit) => total + habit.expected, 0));
    for (const habit of week.habits) {
      expect(habit.expected).toBe(Math.min(habit.target_days_per_week, habit.active_days));
      expect(habit.counted).toBe(Math.min(habit.raw_done, habit.expected));
    }
    for (const date of week.active_recorded_days) {
      expect(date >= week.segment_start && date <= week.segment_end).toBe(true);
      expect(coverage.day_states[date]).toBe('recorded');
    }
    quotaDone += week.done;
    quotaExpected += week.expected;
  }
  expect(facts.habit_quota.done).toBe(quotaDone);
  expect(facts.habit_quota.expected).toBe(quotaExpected);
  expectRate(facts.habit_quota.rate, quotaDone, quotaExpected);
  expect(facts.habit_checkins!).toBeGreaterThanOrEqual(quotaDone);

  const { ai } = facts;
  expect(ai.archived_ids.length).toBe(ai.archived_deliveries!);
  expect([...ai.archived_ids].sort()).toEqual(ai.archived_ids);
  expect(new Set(ai.archived_ids).size).toBe(ai.archived_ids.length);
  expect(ai.returned_ids.length).toBe(ai.returned_events!);
  expect([...ai.returned_ids].sort()).toEqual(ai.returned_ids);
  expect(new Set(ai.returned_ids).size).toBe(ai.returned_ids.length);
  expect(ai.cycle_samples.length).toBeLessThanOrEqual(ai.archived_deliveries!);
  expect([...ai.cycle_samples].sort((a, b) => a - b)).toEqual(ai.cycle_samples);
  if (ai.cycle_samples.length === 0) {
    expect(ai.cycle_median_minutes).toBeNull();
  } else {
    const sorted = ai.cycle_samples;
    const mid = Math.floor(sorted.length / 2);
    const rawMedian =
      sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    expect(ai.cycle_median_minutes).toBe(roundTo(rawMedian, 1));
  }
}

function checkDeltas(facts: InsightsPeriodFacts, previous: InsightsPeriodFacts, deltas: InsightsPeriodDeltas): void {
  expect(Object.keys(deltas).sort()).toEqual([...DELTA_KEYS].sort());
  const mapping: Record<DeltaKey, [number | null, number | null, DeltaUnit]> = {
    tasks_completed_days: [facts.tasks_completed_days, previous.tasks_completed_days, 'count'],
    tasks_planned_days: [facts.tasks_planned_days, previous.tasks_planned_days, 'count'],
    task_completion_rate: [facts.task_completion_rate.value, previous.task_completion_rate.value, 'percentage_points'],
    unique_tasks_planned: [facts.unique_tasks_planned, previous.unique_tasks_planned, 'count'],
    unique_tasks_completed: [facts.unique_tasks_completed, previous.unique_tasks_completed, 'count'],
    unique_task_completion_rate: [
      facts.unique_task_completion_rate.value,
      previous.unique_task_completion_rate.value,
      'percentage_points',
    ],
    planned_task_minutes: [facts.planned_task_minutes, previous.planned_task_minutes, 'minutes'],
    focus_minutes_total: [facts.focus_minutes_total, previous.focus_minutes_total, 'minutes'],
    focus_ratio: [facts.focus_ratio.value, previous.focus_ratio.value, 'percentage_points'],
    tasks_without_time: [facts.tasks_without_time, previous.tasks_without_time, 'count'],
    time_recorded_rate: [facts.time_recorded_rate.value, previous.time_recorded_rate.value, 'percentage_points'],
    habit_quota_rate: [facts.habit_quota.rate.value, previous.habit_quota.rate.value, 'percentage_points'],
    habit_checkins: [facts.habit_checkins, previous.habit_checkins, 'count'],
    ai_archived_deliveries: [facts.ai.archived_deliveries, previous.ai.archived_deliveries, 'count'],
    ai_cycle_median_minutes: [facts.ai.cycle_median_minutes, previous.ai.cycle_median_minutes, 'minutes'],
    deferred_task_days: [facts.deferred_task_days, previous.deferred_task_days, 'count'],
    cancelled_task_days: [facts.cancelled_task_days, previous.cancelled_task_days, 'count'],
    review_final_rate: [facts.review.final_rate.value, previous.review.final_rate.value, 'percentage_points'],
    review_any_rate: [facts.review.any_rate.value, previous.review.any_rate.value, 'percentage_points'],
  };
  for (const key of DELTA_KEYS) {
    const [current, prev, unit] = mapping[key];
    const entry = deltas[key];
    expect(entry.current, key).toBe(current);
    expect(entry.previous, key).toBe(prev);
    expect(entry.unit, key).toBe(unit);
    if (current === null || prev === null) {
      expect(entry.delta, key).toBeNull();
      expect(entry.null_reason, key).toBe('missing_value');
    } else {
      expect(entry.delta, key).toBe(roundTo(current - prev, 1));
      expect(entry.null_reason, key).toBeUndefined();
    }
  }
}

async function seedTables(db: Db, tables: Record<string, Record<string, unknown>[]>): Promise<void> {
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map((column) => {
        const value = row[column];
        return value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
      });
      await db
        .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...values);
    }
  }
}

interface ServiceEnv {
  db: Db;
  dataDir: string;
  today: string;
  cleanup(): Promise<void>;
}

async function setupService(scenarioName: ScenarioName): Promise<ServiceEnv> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'insights-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  const scenario = fixture.scenarios[scenarioName];
  await seedTables(db, scenario.tables);
  return {
    db,
    dataDir,
    today: scenario.today,
    async cleanup() {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

describe('洞察周期查询（跨年固定测试数据）', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService('cross_year');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  function query(input: InsightsPeriodQuery) {
    return getInsightsPeriod(env.db, input, { today: env.today });
  }

  it('本周对上周同期：自然周、快照优先、环比可用', async () => {
    const res = await query({ period: 'this_week' });
    expect(res.meta).toEqual({ today: '2025-01-02', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(res.coverage_start).toBe('2024-12-14');
    expect(res.coverage_end).toBe('2025-01-02');

    const period = res.period;
    expect(period).toMatchObject({
      key: 'this_week',
      label: '本周（自然周，周一至周日）',
      start: '2024-12-30',
      effective_end: '2025-01-02',
      calendar_end: '2025-01-05',
      status: 'in_progress',
    });
    expect(period.coverage.total_days).toBe(4);
    expect(period.coverage.recorded_days).toEqual([
      '2024-12-30',
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
    ]);
    expect(period.coverage.future_days).toEqual(['2025-01-03', '2025-01-04', '2025-01-05']);
    expect(period.days.map((day) => day.date)).toEqual([
      '2024-12-30',
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
    ]);

    // 12-31 存在 daily_reviews.snapshot_json，应优先于实时重算（实时为 90 分钟 / 3 分钟专注）
    expect(getDay(period.days, '2024-12-31')).toEqual({
      date: '2024-12-31',
      state: 'recorded',
      review_status: 'draft',
      tasks_planned: 2,
      tasks_completed: 1,
      planned_minutes_total: 60,
      task_focus_minutes: 10,
      standalone_focus_minutes: 0,
      focus_minutes_total: 10,
      tasks_without_time: 0,
      habit_checkins_raw: 0,
    });

    expect(period.facts).toMatchObject({
      recorded_days: 4,
      tasks_planned_days: 6,
      tasks_completed_days: 2,
      unique_tasks_planned: 4,
      unique_tasks_completed: 2,
      planned_task_minutes: 180,
      task_focus_minutes: 32,
      standalone_focus_minutes: 30,
      focus_minutes_total: 62,
      tasks_without_time: 1,
      habit_checkins: 3,
      deferred_task_days: 1,
      cancelled_task_days: 2,
    });
    expect(period.facts.task_completion_rate).toEqual({
      numerator: 2,
      denominator: 6,
      value: 33.3,
      unit: 'percent',
    });
    expect(period.facts.unique_task_completion_rate).toEqual({
      numerator: 2,
      denominator: 4,
      value: 50,
      unit: 'percent',
    });
    expect(period.facts.focus_ratio).toEqual({ numerator: 62, denominator: 180, value: 34, unit: 'percent' });
    expect(period.facts.time_recorded_rate).toEqual({
      numerator: 5,
      denominator: 6,
      value: 83.3,
      unit: 'percent',
    });
    expect(period.facts.habit_quota).toEqual({
      done: 2,
      expected: 3,
      rate: { numerator: 2, denominator: 3, value: 66.7, unit: 'percent' },
      weeks: [
        {
          week_start: '2024-12-30',
          week_end: '2025-01-05',
          segment_start: '2024-12-30',
          segment_end: '2025-01-02',
          active_recorded_days: ['2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02'],
          expected: 3,
          done: 2,
          habits: [
            {
              habit_id: 'h1',
              target_days_per_week: 3,
              active_days: 4,
              expected: 3,
              raw_done: 2,
              counted: 2,
            },
          ],
        },
      ],
      unknown_reason: null,
    });
    // 不可访问（accessible=0）的委派与反馈在加载阶段过滤，不计数、不暴露 ID
    expect(period.facts.ai).toEqual({
      archived_deliveries: 3,
      archived_ids: ['a1', 'a2', 'a7'],
      cycle_samples: [20, 22],
      cycle_median_minutes: 21,
      returned_events: 1,
      returned_ids: ['a5'],
      unknown_reason: null,
    });
    expect(JSON.stringify(res)).not.toContain('a3-secret');
    expect(JSON.stringify(res)).not.toContain('a6-secret');
    expect(JSON.stringify(res)).not.toContain('fb-secret');
    expect(period.facts.review).toMatchObject({
      recorded_days: 4,
      final_days: 1,
      draft_days: 1,
      skipped_days: 1,
      no_review_days: 1,
      final_rate: { numerator: 1, denominator: 4, value: 25, unit: 'percent' },
      any_rate: { numerator: 3, denominator: 4, value: 75, unit: 'percent' },
    });
    expect(period.details).toEqual({
      deferred_ids: ['c2'],
      cancelled_pairs: ['t8|2025-01-02', 't9|2025-01-02'],
      carryover_cancel_pairs: ['t8|2025-01-02'],
      direct_cancel_pairs: ['t8|2025-01-02', 't9|2025-01-02'],
      unique_planned_task_ids: ['t1', 't2', 't3', 't4'],
      unique_completed_task_ids: ['t1', 't2'],
      unknown_reason: null,
    });

    expect(period.comparison).toMatchObject({ eligible: true, rule: 'previous_same_weekdays', reasons: [] });
    const previous = period.comparison.previous;
    expect(previous).not.toBeNull();
    expect(previous!).toMatchObject({ start: '2024-12-23', end: '2024-12-26' });
    expect(previous!.coverage.recorded_days).toEqual([
      '2024-12-23',
      '2024-12-24',
      '2024-12-25',
      '2024-12-26',
    ]);
    expect(previous!.facts).toMatchObject({
      recorded_days: 4,
      tasks_planned_days: 3,
      tasks_completed_days: 1,
      unique_tasks_planned: 3,
      unique_tasks_completed: 1,
      planned_task_minutes: 60,
      task_focus_minutes: 40,
      standalone_focus_minutes: 0,
      focus_minutes_total: 40,
      tasks_without_time: 2,
      habit_checkins: 1,
      deferred_task_days: 1,
      cancelled_task_days: 0,
      task_completion_rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      focus_ratio: { numerator: 40, denominator: 60, value: 67, unit: 'percent' },
      time_recorded_rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      habit_quota: {
        done: 1,
        expected: 3,
        rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
        weeks: [
          {
            week_start: '2024-12-23',
            week_end: '2024-12-29',
            segment_start: '2024-12-23',
            segment_end: '2024-12-26',
            active_recorded_days: ['2024-12-23', '2024-12-24', '2024-12-25', '2024-12-26'],
            expected: 3,
            done: 1,
            habits: [
              {
                habit_id: 'h1',
                target_days_per_week: 3,
                active_days: 4,
                expected: 3,
                raw_done: 1,
                counted: 1,
              },
            ],
          },
        ],
      },
      ai: {
        archived_deliveries: 1,
        archived_ids: ['a4'],
        cycle_samples: [16],
        cycle_median_minutes: 16,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
      review: {
        recorded_days: 4,
        final_days: 2,
        draft_days: 1,
        skipped_days: 1,
        no_review_days: 0,
        final_rate: { numerator: 2, denominator: 4, value: 50, unit: 'percent' },
        any_rate: { numerator: 4, denominator: 4, value: 100, unit: 'percent' },
      },
    });
    expect(previous!.details).toEqual({
      deferred_ids: ['c1'],
      cancelled_pairs: [],
      carryover_cancel_pairs: [],
      direct_cancel_pairs: [],
      unique_planned_task_ids: ['t5', 't6', 't7'],
      unique_completed_task_ids: ['t5'],
      unknown_reason: null,
    });

    const deltas = period.comparison.deltas!;
    expect(deltas).toMatchObject({
      tasks_completed_days: { current: 2, previous: 1, delta: 1, unit: 'count' },
      tasks_planned_days: { current: 6, previous: 3, delta: 3, unit: 'count' },
      task_completion_rate: { current: 33.3, previous: 33.3, delta: 0, unit: 'percentage_points' },
      unique_tasks_planned: { current: 4, previous: 3, delta: 1, unit: 'count' },
      unique_tasks_completed: { current: 2, previous: 1, delta: 1, unit: 'count' },
      unique_task_completion_rate: { current: 50, previous: 33.3, delta: 16.7, unit: 'percentage_points' },
      planned_task_minutes: { current: 180, previous: 60, delta: 120, unit: 'minutes' },
      focus_minutes_total: { current: 62, previous: 40, delta: 22, unit: 'minutes' },
      focus_ratio: { current: 34, previous: 67, delta: -33, unit: 'percentage_points' },
      tasks_without_time: { current: 1, previous: 2, delta: -1, unit: 'count' },
      time_recorded_rate: { current: 83.3, previous: 33.3, delta: 50, unit: 'percentage_points' },
      habit_quota_rate: { current: 66.7, previous: 33.3, delta: 33.4, unit: 'percentage_points' },
      habit_checkins: { current: 3, previous: 1, delta: 2, unit: 'count' },
      ai_archived_deliveries: { current: 3, previous: 1, delta: 2, unit: 'count' },
      ai_cycle_median_minutes: { current: 21, previous: 16, delta: 5, unit: 'minutes' },
      deferred_task_days: { current: 1, previous: 1, delta: 0, unit: 'count' },
      cancelled_task_days: { current: 2, previous: 0, delta: 2, unit: 'count' },
      review_final_rate: { current: 25, previous: 50, delta: -25, unit: 'percentage_points' },
      review_any_rate: { current: 75, previous: 100, delta: -25, unit: 'percentage_points' },
    });
    checkDeltas(period.facts, previous!.facts, deltas);
  });

  it('近 7 天：滚动窗口与等长上期', async () => {
    const res = await query({ period: 'last_7d' });
    const period = res.period;
    expect(period).toMatchObject({
      key: 'last_7d',
      label: '近 7 天（滚动窗口）',
      start: '2024-12-27',
      effective_end: '2025-01-02',
      calendar_end: '2025-01-02',
      status: 'completed',
    });
    expect(period.coverage.recorded_days).toHaveLength(7);
    // 已记录但无业务数据的日子是 0，不是 null
    expect(getDay(period.days, '2024-12-27')).toMatchObject({
      state: 'recorded',
      review_status: 'no_review',
      tasks_planned: 0,
      tasks_completed: 0,
      planned_minutes_total: 0,
      focus_minutes_total: 0,
      habit_checkins_raw: 1,
    });
    expect(period.facts).toMatchObject({
      recorded_days: 7,
      tasks_planned_days: 6,
      tasks_completed_days: 2,
      planned_task_minutes: 180,
      focus_minutes_total: 62,
      habit_checkins: 4,
      deferred_task_days: 1,
      cancelled_task_days: 2,
    });
    expect(period.facts.habit_quota).toMatchObject({
      done: 3,
      expected: 6,
      rate: { numerator: 3, denominator: 6, value: 50, unit: 'percent' },
    });
    expect(period.facts.ai).toMatchObject({
      archived_deliveries: 3,
      cycle_samples: [20, 22],
      cycle_median_minutes: 21,
      returned_events: 1,
      unknown_reason: null,
    });
    expect(period.facts.review).toMatchObject({
      recorded_days: 7,
      final_days: 1,
      draft_days: 1,
      skipped_days: 1,
      no_review_days: 4,
      final_rate: { numerator: 1, denominator: 7, value: 14.3, unit: 'percent' },
      any_rate: { numerator: 3, denominator: 7, value: 42.9, unit: 'percent' },
    });

    expect(period.comparison).toMatchObject({
      eligible: true,
      rule: 'previous_equal_length_window',
      reasons: [],
    });
    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-12-20', end: '2024-12-26' });
    expect(previous.facts).toMatchObject({
      recorded_days: 7,
      tasks_planned_days: 3,
      tasks_completed_days: 1,
      planned_task_minutes: 60,
      focus_minutes_total: 40,
      tasks_without_time: 2,
      habit_checkins: 1,
      deferred_task_days: 1,
      habit_quota: {
        done: 1,
        expected: 6,
        rate: { numerator: 1, denominator: 6, value: 16.7, unit: 'percent' },
      },
      review: {
        recorded_days: 7,
        final_days: 2,
        draft_days: 1,
        skipped_days: 1,
        no_review_days: 3,
        final_rate: { numerator: 2, denominator: 7, value: 28.6, unit: 'percent' },
        any_rate: { numerator: 4, denominator: 7, value: 57.1, unit: 'percent' },
      },
    });
    expect(period.comparison.deltas).toMatchObject({
      habit_quota_rate: { current: 50, previous: 16.7, delta: 33.3, unit: 'percentage_points' },
      habit_checkins: { current: 4, previous: 1, delta: 3, unit: 'count' },
      review_final_rate: { current: 14.3, previous: 28.6, delta: -14.3, unit: 'percentage_points' },
      review_any_rate: { current: 42.9, previous: 57.1, delta: -14.2, unit: 'percentage_points' },
    });
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
    checkDeltas(period.facts, previous.facts, period.comparison.deltas!);
  });

  it('近 30 天：覆盖前/未记录日与不可比原因，缺失不等于零', async () => {
    const res = await query({ period: 'last_30d' });
    const period = res.period;
    expect(period).toMatchObject({
      key: 'last_30d',
      label: '近 30 天（滚动窗口）',
      start: '2024-12-04',
      effective_end: '2025-01-02',
      calendar_end: '2025-01-02',
      status: 'completed',
    });
    expect(period.coverage.total_days).toBe(30);
    expect(period.coverage.recorded_days).toHaveLength(19);
    expect(period.coverage.unrecorded_days).toEqual(['2024-12-15']);
    expect(period.coverage.before_coverage_days).toEqual([
      '2024-12-04',
      '2024-12-05',
      '2024-12-06',
      '2024-12-07',
      '2024-12-08',
      '2024-12-09',
      '2024-12-10',
      '2024-12-11',
      '2024-12-12',
      '2024-12-13',
    ]);
    expect(period.coverage.future_days).toEqual([]);
    expect(getDay(period.days, '2024-12-04').state).toBe('before_coverage');
    expect(getDay(period.days, '2024-12-15').state).toBe('unrecorded');
    expect(getDay(period.days, '2024-12-14').state).toBe('recorded');
    // 记录日为 0、未记录/覆盖前为 null
    expect(getDay(period.days, '2024-12-14').tasks_planned).toBe(0);
    expect(getDay(period.days, '2024-12-15').tasks_planned).toBeNull();
    expect(getDay(period.days, '2024-12-04').tasks_planned).toBeNull();

    expect(period.facts).toMatchObject({
      recorded_days: 19,
      tasks_planned_days: 9,
      tasks_completed_days: 3,
      unique_tasks_planned: 7,
      unique_tasks_completed: 3,
      planned_task_minutes: 240,
      task_focus_minutes: 72,
      standalone_focus_minutes: 30,
      focus_minutes_total: 102,
      tasks_without_time: 3,
      habit_checkins: 5,
      deferred_task_days: 2,
      cancelled_task_days: 2,
      task_completion_rate: { numerator: 3, denominator: 9, value: 33.3, unit: 'percent' },
      unique_task_completion_rate: { numerator: 3, denominator: 7, value: 42.9, unit: 'percent' },
      focus_ratio: { numerator: 102, denominator: 240, value: 43, unit: 'percent' },
      time_recorded_rate: { numerator: 6, denominator: 9, value: 66.7, unit: 'percent' },
      habit_quota: {
        done: 4,
        expected: 10,
        rate: { numerator: 4, denominator: 10, value: 40, unit: 'percent' },
      },
      ai: {
        archived_deliveries: 4,
        archived_ids: ['a1', 'a2', 'a4', 'a7'],
        cycle_samples: [16, 20, 22],
        cycle_median_minutes: 20,
        returned_events: 1,
        returned_ids: ['a5'],
        unknown_reason: null,
      },
      review: {
        recorded_days: 19,
        final_days: 3,
        draft_days: 2,
        skipped_days: 2,
        no_review_days: 12,
        final_rate: { numerator: 3, denominator: 19, value: 15.8, unit: 'percent' },
        any_rate: { numerator: 7, denominator: 19, value: 36.8, unit: 'percent' },
      },
    });
    expect(period.facts.habit_quota.weeks.map((week) => [week.week_start, week.done, week.expected])).toEqual([
      ['2024-12-09', 0, 1],
      ['2024-12-16', 0, 3],
      ['2024-12-23', 2, 3],
      ['2024-12-30', 2, 3],
    ]);

    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.rule).toBe('previous_equal_length_window');
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.reasons.map((item) => item.code)).toEqual([
      'current_before_coverage',
      'current_unrecorded',
      'previous_before_coverage',
      'previous_no_recorded_days',
    ]);
    const reasons = Object.fromEntries(period.comparison.reasons.map((item) => [item.code, item.dates]));
    expect(reasons.current_before_coverage).toHaveLength(10);
    expect(reasons.current_before_coverage?.[0]).toBe('2024-12-04');
    expect(reasons.current_before_coverage?.[9]).toBe('2024-12-13');
    expect(reasons.current_unrecorded).toEqual(['2024-12-15']);
    expect(reasons.previous_before_coverage).toHaveLength(30);

    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-11-04', end: '2024-12-03' });
    expect(previous.coverage.total_days).toBe(30);
    expect(previous.coverage.recorded_days).toEqual([]);
    // 上期窗口完全早于覆盖起点、没有任何已记录日：未知，不是全零
    expectUnknownWindow({ facts: previous.facts, details: previous.details });
    expect(previous.days).toHaveLength(30);
    expect(previous.days.every((day) => day.state === 'before_coverage')).toBe(true);
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
  });

  it('自定义区间：跨年三天，上期为等长区间', async () => {
    const res = await query({ period: 'custom', start: '2024-12-31', end: '2025-01-02' });
    const period = res.period;
    expect(period).toMatchObject({
      key: 'custom',
      label: '自定义区间',
      start: '2024-12-31',
      effective_end: '2025-01-02',
      calendar_end: '2025-01-02',
      status: 'completed',
    });
    expect(period.days.map((day) => day.date)).toEqual(['2024-12-31', '2025-01-01', '2025-01-02']);
    expect(period.facts).toMatchObject({
      recorded_days: 3,
      tasks_planned_days: 5,
      tasks_completed_days: 1,
      unique_tasks_planned: 3,
      unique_tasks_completed: 1,
      planned_task_minutes: 120,
      task_focus_minutes: 32,
      standalone_focus_minutes: 30,
      focus_minutes_total: 62,
      focus_ratio: { numerator: 62, denominator: 120, value: 52, unit: 'percent' },
      tasks_without_time: 1,
      time_recorded_rate: { numerator: 4, denominator: 5, value: 80, unit: 'percent' },
      habit_checkins: 1,
      habit_quota: {
        done: 1,
        expected: 3,
        rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      },
      ai: {
        archived_deliveries: 2,
        archived_ids: ['a2', 'a7'],
        cycle_samples: [22],
        cycle_median_minutes: 22,
        returned_events: 1,
        returned_ids: ['a5'],
        unknown_reason: null,
      },
      deferred_task_days: 1,
      cancelled_task_days: 2,
      review: {
        recorded_days: 3,
        final_days: 0,
        draft_days: 1,
        skipped_days: 1,
        no_review_days: 1,
        final_rate: { numerator: 0, denominator: 3, value: 0, unit: 'percent' },
        any_rate: { numerator: 2, denominator: 3, value: 66.7, unit: 'percent' },
      },
    });
    expect(period.details).toEqual({
      deferred_ids: ['c2'],
      cancelled_pairs: ['t8|2025-01-02', 't9|2025-01-02'],
      carryover_cancel_pairs: ['t8|2025-01-02'],
      direct_cancel_pairs: ['t8|2025-01-02', 't9|2025-01-02'],
      unique_planned_task_ids: ['t2', 't3', 't4'],
      unique_completed_task_ids: ['t2'],
      unknown_reason: null,
    });

    expect(period.comparison).toMatchObject({
      eligible: true,
      rule: 'previous_equal_length_window',
      reasons: [],
    });
    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-12-28', end: '2024-12-30' });
    expect(previous.facts).toMatchObject({
      recorded_days: 3,
      tasks_planned_days: 1,
      tasks_completed_days: 1,
      task_completion_rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      planned_task_minutes: 60,
      focus_minutes_total: 0,
      // 分母非零、分子为零 → 0，而非 null
      focus_ratio: { numerator: 0, denominator: 60, value: 0, unit: 'percent' },
      tasks_without_time: 0,
      time_recorded_rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      habit_checkins: 2,
      habit_quota: {
        done: 1,
        expected: 3,
        rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      },
      ai: {
        archived_deliveries: 1,
        archived_ids: ['a1'],
        cycle_samples: [20],
        cycle_median_minutes: 20,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
      review: {
        recorded_days: 3,
        final_days: 1,
        draft_days: 0,
        skipped_days: 0,
        no_review_days: 2,
        final_rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
        any_rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      },
    });
    expect(period.comparison.deltas).toMatchObject({
      tasks_completed_days: { current: 1, previous: 1, delta: 0, unit: 'count' },
      tasks_planned_days: { current: 5, previous: 1, delta: 4, unit: 'count' },
      task_completion_rate: { current: 20, previous: 100, delta: -80, unit: 'percentage_points' },
      unique_tasks_planned: { current: 3, previous: 1, delta: 2, unit: 'count' },
      unique_tasks_completed: { current: 1, previous: 1, delta: 0, unit: 'count' },
      unique_task_completion_rate: { current: 33.3, previous: 100, delta: -66.7, unit: 'percentage_points' },
      planned_task_minutes: { current: 120, previous: 60, delta: 60, unit: 'minutes' },
      focus_minutes_total: { current: 62, previous: 0, delta: 62, unit: 'minutes' },
      focus_ratio: { current: 52, previous: 0, delta: 52, unit: 'percentage_points' },
      tasks_without_time: { current: 1, previous: 0, delta: 1, unit: 'count' },
      time_recorded_rate: { current: 80, previous: 100, delta: -20, unit: 'percentage_points' },
      habit_quota_rate: { current: 33.3, previous: 33.3, delta: 0, unit: 'percentage_points' },
      habit_checkins: { current: 1, previous: 2, delta: -1, unit: 'count' },
      ai_archived_deliveries: { current: 2, previous: 1, delta: 1, unit: 'count' },
      ai_cycle_median_minutes: { current: 22, previous: 20, delta: 2, unit: 'minutes' },
      deferred_task_days: { current: 1, previous: 0, delta: 1, unit: 'count' },
      cancelled_task_days: { current: 2, previous: 0, delta: 2, unit: 'count' },
      review_final_rate: { current: 0, previous: 33.3, delta: -33.3, unit: 'percentage_points' },
      review_any_rate: { current: 66.7, previous: 33.3, delta: 33.4, unit: 'percentage_points' },
    });
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
    checkDeltas(period.facts, previous.facts, period.comparison.deltas!);
  });

  it('汇总可由明细复算（含上期窗口）', async () => {
    const queries: InsightsPeriodQuery[] = [
      { period: 'this_week' },
      { period: 'last_7d' },
      { period: 'last_30d' },
      { period: 'custom', start: '2024-12-31', end: '2025-01-02' },
      { period: 'custom', start: '2024-12-14', end: '2024-12-31' },
    ];
    for (const input of queries) {
      const res = await query(input);
      const period: InsightsPeriod = res.period;
      checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
      const previous = period.comparison.previous;
      if (previous) {
        checkWindow({
          facts: previous.facts,
          days: previous.days,
          details: previous.details,
          coverage: previous.coverage,
        });
        if (period.comparison.eligible) {
          checkDeltas(period.facts, previous.facts, period.comparison.deltas!);
        } else {
          expect(period.comparison.deltas).toBeNull();
        }
      }
    }
  });

  it('缺失与零分开：未记录/覆盖前为 null，记录日为 0，上期无已记录日为未知', async () => {
    const res = await query({ period: 'last_30d' });
    const period = res.period;
    const unrecorded = getDay(period.days, '2024-12-15');
    const beforeCoverage = getDay(period.days, '2024-12-04');
    const recordedZero = getDay(period.days, '2024-12-16');
    for (const day of [unrecorded, beforeCoverage]) {
      expect(day.state).not.toBe('recorded');
      for (const key of NUMERIC_DAY_KEYS) expect(day[key]).toBeNull();
      expect(day.review_status).toBeNull();
    }
    expect(recordedZero.state).toBe('recorded');
    for (const key of NUMERIC_DAY_KEYS) expect(typeof recordedZero[key]).toBe('number');
    expect(recordedZero.review_status).toBe('no_review');

    // 上期窗口（11-04~12-03）完全早于覆盖起点：没有任何已记录日 → 未知，计数为 null 而非 0
    const previous = period.comparison.previous!;
    expect(previous.facts.unknown_reason).toBe('no_recorded_days');
    expect(previous.facts.tasks_completed_days).toBeNull();
    expectUnknownRate(previous.facts.task_completion_rate);
  });

  it('纯编辑时间不产生已记录日：仅改旧日程 updated_at 到未记录日，结果不变', async () => {
    const before = await query({ period: 'last_30d' });
    expect(before.coverage_start).toBe('2024-12-14');
    expect(before.period.coverage.unrecorded_days).toEqual(['2024-12-15']);
    expect(getDay(before.period.days, '2024-12-15').state).toBe('unrecorded');

    // e1 日程日期为 2024-12-30、创建于 2024-12-16；仅把纯编辑时间 updated_at 改到未记录日 12-15
    const updated = await env.db
      .prepare('UPDATE events SET updated_at = ? WHERE id = ?')
      .run('2024-12-15T04:00:00Z', 'e1');
    expect(updated.changes).toBe(1);

    const after = await query({ period: 'last_30d' });
    expect(after).toEqual(before);
    expect(after.coverage_start).toBe('2024-12-14');
    expect(after.period.coverage.unrecorded_days).toEqual(['2024-12-15']);
    expect(getDay(after.period.days, '2024-12-15').state).toBe('unrecorded');
  });

  it('不可访问 AI 委派及反馈前置过滤：移到未记录日不改变覆盖与结果，输出不含其 ID 或数量', async () => {
    const before = await query({ period: 'last_30d' });
    expect(before.coverage_start).toBe('2024-12-14');
    expect(before.period.coverage.unrecorded_days).toEqual(['2024-12-15']);

    // 把不可访问（accessible=0）的归档/退回委派及其反馈移到原本未记录的 2024-12-15
    await env.db
      .prepare(
        'UPDATE ai_delegations SET created_at = ?, dispatched_at = ?, archived_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        '2024-12-15T01:00:00Z',
        '2024-12-15T01:00:00Z',
        '2024-12-15T01:15:00Z',
        '2024-12-15T01:15:00Z',
        'a3-secret',
      );
    await env.db
      .prepare('UPDATE ai_delegations SET created_at = ?, returned_to_self_at = ?, updated_at = ? WHERE id = ?')
      .run('2024-12-15T02:00:00Z', '2024-12-15T02:30:00Z', '2024-12-15T02:30:00Z', 'a6-secret');
    await env.db
      .prepare('UPDATE ai_delegation_feedback SET created_at = ? WHERE id = ?')
      .run('2024-12-15T04:00:00Z', 'fb-secret');

    const after = await query({ period: 'last_30d' });
    expect(after).toEqual(before);
    expect(after.coverage_start).toBe('2024-12-14');
    expect(after.period.coverage.unrecorded_days).toEqual(['2024-12-15']);
    expect(getDay(after.period.days, '2024-12-15').state).toBe('unrecorded');

    const serialized = JSON.stringify(after);
    expect(serialized).not.toContain('a3-secret');
    expect(serialized).not.toContain('a6-secret');
    expect(serialized).not.toContain('fb-secret');
    expect(serialized).not.toContain('excluded_inaccessible');
  });

  it('完全早于覆盖起点的自定义区间：未知而非全零', async () => {
    const res = await query({ period: 'custom', start: '2024-12-01', end: '2024-12-07' });
    expect(res.coverage_start).toBe('2024-12-14');
    const period = res.period;
    const dates = [
      '2024-12-01',
      '2024-12-02',
      '2024-12-03',
      '2024-12-04',
      '2024-12-05',
      '2024-12-06',
      '2024-12-07',
    ];
    expect(period.days.map((day) => day.date)).toEqual(dates);
    expect(period.coverage.recorded_days).toEqual([]);
    expect(period.coverage.before_coverage_days).toEqual(dates);
    expect(period.coverage.unrecorded_days).toEqual([]);
    for (const day of period.days) {
      expect(day.state).toBe('before_coverage');
      for (const key of NUMERIC_DAY_KEYS) expect(day[key]).toBeNull();
    }
    expectUnknownWindow({ facts: period.facts, details: period.details });

    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.rule).toBe('previous_equal_length_window');
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.reasons).toEqual([
      { code: 'current_before_coverage', dates },
      {
        code: 'previous_before_coverage',
        dates: [
          '2024-11-24',
          '2024-11-25',
          '2024-11-26',
          '2024-11-27',
          '2024-11-28',
          '2024-11-29',
          '2024-11-30',
        ],
      },
      { code: 'current_no_recorded_days', dates: [] },
      { code: 'previous_no_recorded_days', dates: [] },
    ]);
    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-11-24', end: '2024-11-30' });
    expectUnknownWindow({ facts: previous.facts, details: previous.details });
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
  });

  it('单个已记录零值日保留 0：零分母比率为 null，配额与复盘分母为 1', async () => {
    const res = await query({ period: 'custom', start: '2024-12-16', end: '2024-12-16' });
    const period = res.period;
    expect(period.coverage.recorded_days).toEqual(['2024-12-16']);
    expect(getDay(period.days, '2024-12-16')).toEqual({
      date: '2024-12-16',
      state: 'recorded',
      review_status: 'no_review',
      tasks_planned: 0,
      tasks_completed: 0,
      planned_minutes_total: 0,
      task_focus_minutes: 0,
      standalone_focus_minutes: 0,
      focus_minutes_total: 0,
      tasks_without_time: 0,
      habit_checkins_raw: 0,
    });
    expect(period.facts.unknown_reason).toBeNull();
    expect(period.facts.recorded_days).toBe(1);
    expect(period.facts).toMatchObject({
      tasks_planned_days: 0,
      tasks_completed_days: 0,
      unique_tasks_planned: 0,
      unique_tasks_completed: 0,
      planned_task_minutes: 0,
      task_focus_minutes: 0,
      standalone_focus_minutes: 0,
      focus_minutes_total: 0,
      tasks_without_time: 0,
      habit_checkins: 0,
      deferred_task_days: 0,
      cancelled_task_days: 0,
      task_completion_rate: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      unique_task_completion_rate: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      focus_ratio: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      time_recorded_rate: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      habit_quota: {
        done: 0,
        expected: 1,
        rate: { numerator: 0, denominator: 1, value: 0, unit: 'percent' },
        weeks: [
          {
            week_start: '2024-12-16',
            week_end: '2024-12-22',
            segment_start: '2024-12-16',
            segment_end: '2024-12-16',
            active_recorded_days: ['2024-12-16'],
            expected: 1,
            done: 0,
            habits: [
              {
                habit_id: 'h1',
                target_days_per_week: 3,
                active_days: 1,
                expected: 1,
                raw_done: 0,
                counted: 0,
              },
            ],
          },
        ],
        unknown_reason: null,
      },
      ai: {
        archived_deliveries: 0,
        archived_ids: [],
        cycle_samples: [],
        cycle_median_minutes: null,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
      review: {
        recorded_days: 1,
        final_days: 0,
        draft_days: 0,
        skipped_days: 0,
        no_review_days: 1,
        final_rate: { numerator: 0, denominator: 1, value: 0, unit: 'percent' },
        any_rate: { numerator: 0, denominator: 1, value: 0, unit: 'percent' },
        unknown_reason: null,
      },
    });
    expect(period.details).toEqual({
      deferred_ids: [],
      cancelled_pairs: [],
      carryover_cancel_pairs: [],
      direct_cancel_pairs: [],
      unique_planned_task_ids: [],
      unique_completed_task_ids: [],
      unknown_reason: null,
    });

    // 上期 2024-12-15 未记录 → 无已记录日，不可比
    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.reasons).toEqual([
      { code: 'previous_unrecorded', dates: ['2024-12-15'] },
      { code: 'previous_no_recorded_days', dates: [] },
    ]);
    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-12-15', end: '2024-12-15' });
    expectUnknownWindow({ facts: previous.facts, details: previous.details });
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
  });
});

describe('洞察周期查询（闰日固定测试数据）', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService('leap_day');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  function query(input: InsightsPeriodQuery) {
    return getInsightsPeriod(env.db, input, { today: env.today });
  }

  it('本周含闰日，上期因覆盖前不可比', async () => {
    const res = await query({ period: 'this_week' });
    expect(res.meta).toEqual({ today: '2024-03-01', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(res.coverage_start).toBe('2024-02-26');
    expect(res.coverage_end).toBe('2024-03-01');
    const period = res.period;
    expect(period).toMatchObject({
      key: 'this_week',
      start: '2024-02-26',
      effective_end: '2024-03-01',
      calendar_end: '2024-03-03',
      status: 'in_progress',
    });
    expect(period.coverage.recorded_days).toEqual([
      '2024-02-26',
      '2024-02-27',
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
    ]);
    expect(period.coverage.future_days).toEqual(['2024-03-02', '2024-03-03']);
    expect(getDay(period.days, '2024-02-29')).toEqual({
      date: '2024-02-29',
      state: 'recorded',
      review_status: 'final',
      tasks_planned: 1,
      tasks_completed: 1,
      planned_minutes_total: 60,
      task_focus_minutes: 40,
      standalone_focus_minutes: 0,
      focus_minutes_total: 40,
      tasks_without_time: 0,
      habit_checkins_raw: 1,
    });
    expect(period.facts).toMatchObject({
      recorded_days: 5,
      tasks_planned_days: 2,
      tasks_completed_days: 1,
      unique_tasks_planned: 2,
      unique_tasks_completed: 1,
      planned_task_minutes: 60,
      task_focus_minutes: 40,
      standalone_focus_minutes: 0,
      focus_minutes_total: 40,
      focus_ratio: { numerator: 40, denominator: 60, value: 67, unit: 'percent' },
      tasks_without_time: 1,
      time_recorded_rate: { numerator: 1, denominator: 2, value: 50, unit: 'percent' },
      habit_checkins: 1,
      habit_quota: {
        done: 1,
        expected: 2,
        rate: { numerator: 1, denominator: 2, value: 50, unit: 'percent' },
      },
      ai: {
        archived_deliveries: 1,
        archived_ids: ['al1'],
        cycle_samples: [10],
        cycle_median_minutes: 10,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
      review: {
        recorded_days: 5,
        final_days: 1,
        draft_days: 0,
        skipped_days: 0,
        no_review_days: 4,
        final_rate: { numerator: 1, denominator: 5, value: 20, unit: 'percent' },
        any_rate: { numerator: 1, denominator: 5, value: 20, unit: 'percent' },
      },
    });
    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.rule).toBe('previous_same_weekdays');
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.reasons).toEqual([
      {
        code: 'previous_before_coverage',
        dates: ['2024-02-19', '2024-02-20', '2024-02-21', '2024-02-22', '2024-02-23'],
      },
      { code: 'previous_no_recorded_days', dates: [] },
    ]);
    const previous = period.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-02-19', end: '2024-02-23' });
    expectUnknownWindow({ facts: previous.facts, details: previous.details });
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
  });

  it('自定义区间以闰日为起点与终点', async () => {
    const startAtLeap = await query({ period: 'custom', start: '2024-02-29', end: '2024-03-01' });
    const p = startAtLeap.period;
    expect(p.days.map((day) => day.date)).toEqual(['2024-02-29', '2024-03-01']);
    expect(p.facts).toMatchObject({
      recorded_days: 2,
      tasks_planned_days: 2,
      tasks_completed_days: 1,
      planned_task_minutes: 60,
      focus_minutes_total: 40,
      tasks_without_time: 1,
      habit_checkins: 1,
      habit_quota: { done: 1, expected: 2, rate: { value: 50 } },
      ai: { archived_deliveries: 1, cycle_median_minutes: 10 },
      review: { recorded_days: 2, final_days: 1, no_review_days: 1 },
    });
    expect(p.comparison).toMatchObject({
      eligible: true,
      rule: 'previous_equal_length_window',
      reasons: [],
    });
    const previous = p.comparison.previous!;
    expect(previous).toMatchObject({ start: '2024-02-27', end: '2024-02-28' });
    expect(previous.facts).toMatchObject({
      recorded_days: 2,
      tasks_planned_days: 0,
      tasks_completed_days: 0,
      task_completion_rate: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      focus_ratio: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
      ai: { archived_deliveries: 0, cycle_samples: [], cycle_median_minutes: null },
    });
    // 上期比率为 null（零分母）→ delta 为 null（missing_value），而不是当作 0 相减
    expect(p.comparison.deltas).toMatchObject({
      tasks_completed_days: { current: 1, previous: 0, delta: 1, unit: 'count' },
      tasks_planned_days: { current: 2, previous: 0, delta: 2, unit: 'count' },
      task_completion_rate: {
        current: 50,
        previous: null,
        delta: null,
        unit: 'percentage_points',
        null_reason: 'missing_value',
      },
      unique_task_completion_rate: {
        current: 50,
        previous: null,
        delta: null,
        unit: 'percentage_points',
        null_reason: 'missing_value',
      },
      planned_task_minutes: { current: 60, previous: 0, delta: 60, unit: 'minutes' },
      focus_minutes_total: { current: 40, previous: 0, delta: 40, unit: 'minutes' },
      focus_ratio: {
        current: 67,
        previous: null,
        delta: null,
        unit: 'percentage_points',
        null_reason: 'missing_value',
      },
      time_recorded_rate: {
        current: 50,
        previous: null,
        delta: null,
        unit: 'percentage_points',
        null_reason: 'missing_value',
      },
      habit_quota_rate: { current: 50, previous: 0, delta: 50, unit: 'percentage_points' },
      habit_checkins: { current: 1, previous: 0, delta: 1, unit: 'count' },
      ai_archived_deliveries: { current: 1, previous: 0, delta: 1, unit: 'count' },
      ai_cycle_median_minutes: {
        current: 10,
        previous: null,
        delta: null,
        unit: 'minutes',
        null_reason: 'missing_value',
      },
      review_final_rate: { current: 50, previous: 0, delta: 50, unit: 'percentage_points' },
      review_any_rate: { current: 50, previous: 0, delta: 50, unit: 'percentage_points' },
    });
    checkWindow({ facts: p.facts, days: p.days, details: p.details, coverage: p.coverage });
    checkWindow({
      facts: previous.facts,
      days: previous.days,
      details: previous.details,
      coverage: previous.coverage,
    });
    checkDeltas(p.facts, previous.facts, p.comparison.deltas!);

    const endAtLeap = await query({ period: 'custom', start: '2024-02-28', end: '2024-02-29' });
    const q = endAtLeap.period;
    expect(q.days.map((day) => day.date)).toEqual(['2024-02-28', '2024-02-29']);
    expect(q.facts).toMatchObject({
      recorded_days: 2,
      tasks_planned_days: 1,
      tasks_completed_days: 1,
      task_completion_rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      planned_task_minutes: 60,
      focus_minutes_total: 40,
      focus_ratio: { numerator: 40, denominator: 60, value: 67, unit: 'percent' },
      tasks_without_time: 0,
      time_recorded_rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      habit_quota: { done: 1, expected: 2, rate: { value: 50 } },
      review: { recorded_days: 2, final_days: 1, no_review_days: 1 },
    });
    expect(q.comparison.previous).toMatchObject({ start: '2024-02-26', end: '2024-02-27' });
    expect(q.comparison.eligible).toBe(true);
    expect(q.comparison.deltas).toMatchObject({
      task_completion_rate: {
        current: 100,
        previous: null,
        delta: null,
        unit: 'percentage_points',
        null_reason: 'missing_value',
      },
    });
    checkWindow({ facts: q.facts, days: q.days, details: q.details, coverage: q.coverage });
    checkDeltas(q.facts, q.comparison.previous!.facts, q.comparison.deltas!);
  });

  it('近 30 天跨越闰月仍为 30 天', async () => {
    const res = await query({ period: 'last_30d' });
    const period = res.period;
    expect(period).toMatchObject({ start: '2024-02-01', effective_end: '2024-03-01', calendar_end: '2024-03-01' });
    expect(period.coverage.total_days).toBe(30);
    expect(period.coverage.before_coverage_days).toHaveLength(25);
    expect(period.coverage.recorded_days).toEqual([
      '2024-02-26',
      '2024-02-27',
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
    ]);
    expect(period.coverage.day_states['2024-02-29']).toBe('recorded');
    expect(period.facts.recorded_days).toBe(5);
    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.previous).toMatchObject({ start: '2024-01-02', end: '2024-01-31' });
    expect(period.comparison.reasons.map((item) => item.code)).toEqual([
      'current_before_coverage',
      'previous_before_coverage',
      'previous_no_recorded_days',
    ]);
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
    checkWindow({
      facts: period.comparison.previous!.facts,
      days: period.comparison.previous!.days,
      details: period.comparison.previous!.details,
      coverage: period.comparison.previous!.coverage,
    });
  });
});

describe('洞察周期查询（固定 UTC+8 业务日）', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService('timezone_boundary');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('UTC 16:00 之后完成的任务归属次日（东八区），且零分子与零分母区分', async () => {
    const res = await getInsightsPeriod(env.db, { period: 'this_week' }, { today: env.today });
    const period = res.period;
    expect(period.start).toBe('2024-12-30');
    expect(period.effective_end).toBe('2025-01-01');
    expect(period.calendar_end).toBe('2025-01-05');
    expect(period.coverage.future_days).toEqual(['2025-01-02', '2025-01-03', '2025-01-04', '2025-01-05']);
    // 2024-12-31T17:00:00Z 在东八区是 2025-01-01 01:00，不得记在 12-31
    expect(getDay(period.days, '2024-12-31')).toMatchObject({
      state: 'recorded',
      tasks_planned: 0,
      tasks_completed: 0,
      tasks_without_time: 0,
    });
    expect(getDay(period.days, '2025-01-01')).toMatchObject({
      state: 'recorded',
      tasks_planned: 1,
      tasks_completed: 1,
      planned_minutes_total: 0,
      tasks_without_time: 1,
    });
    expect(period.facts).toMatchObject({
      recorded_days: 3,
      tasks_planned_days: 1,
      tasks_completed_days: 1,
      unique_tasks_planned: 1,
      unique_tasks_completed: 1,
      task_completion_rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      planned_task_minutes: 0,
      focus_minutes_total: 0,
      // 分母为 0 → null
      focus_ratio: { numerator: 0, denominator: 0, value: null, unit: 'percent', null_reason: 'zero_denominator' },
      tasks_without_time: 1,
      // 分母非零、分子为 0 → 0
      time_recorded_rate: { numerator: 0, denominator: 1, value: 0, unit: 'percent' },
      habit_quota: {
        done: 0,
        expected: 0,
        rate: { numerator: 0, denominator: 0, value: null, unit: 'percent', null_reason: 'zero_denominator' },
        weeks: [],
      },
      ai: {
        archived_deliveries: 0,
        archived_ids: [],
        cycle_samples: [],
        cycle_median_minutes: null,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
    });
    expect(period.comparison.eligible).toBe(false);
    expect(period.comparison.deltas).toBeNull();
    expect(period.comparison.reasons).toEqual([
      {
        code: 'previous_before_coverage',
        dates: ['2024-12-23', '2024-12-24', '2024-12-25'],
      },
      { code: 'previous_no_recorded_days', dates: [] },
    ]);
    checkWindow({ facts: period.facts, days: period.days, details: period.details, coverage: period.coverage });
  });

  it('未传 today 时按 nowMs + 固定 +480 分钟推导业务日', async () => {
    const beforeMidnight = await getInsightsPeriod(
      env.db,
      { period: 'this_week' },
      { nowMs: Date.parse('2024-12-31T15:59:59Z') },
    );
    expect(beforeMidnight.meta.today).toBe('2024-12-31');
    expect(beforeMidnight.coverage_start).toBe('2024-12-30');
    expect(beforeMidnight.coverage_end).toBe('2024-12-31');
    expect(beforeMidnight.period.effective_end).toBe('2024-12-31');
    expect(beforeMidnight.period.coverage.future_days).toEqual([
      '2025-01-01',
      '2025-01-02',
      '2025-01-03',
      '2025-01-04',
      '2025-01-05',
    ]);
    expect(beforeMidnight.period.facts.tasks_planned_days).toBe(0);

    const atMidnight = await getInsightsPeriod(
      env.db,
      { period: 'this_week' },
      { nowMs: Date.parse('2024-12-31T16:00:00Z') },
    );
    expect(atMidnight.meta.today).toBe('2025-01-01');
    expect(atMidnight.coverage_end).toBe('2025-01-01');
    expect(atMidnight.period.effective_end).toBe('2025-01-01');
    expect(atMidnight.period.facts.tasks_planned_days).toBe(1);
    expect(atMidnight.period.facts.tasks_completed_days).toBe(1);
  });
});

describe('GET /api/insights/period', () => {
  let app: FastifyInstance;
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService('cross_year');
    app = buildApp({ db: env.db, dataDir: env.dataDir, dispatcher: null });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await env.cleanup();
  });

  async function call(url: string) {
    const res = await app.inject({ method: 'GET', url });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  it('返回字段契约与固定测试数据结果', async () => {
    const res = await call('/api/insights/period?period=custom&start=2024-12-31&end=2025-01-02');
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    const data = res.body.data;
    expect(data.meta).toMatchObject({ timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(data.meta.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(data.coverage_start).toBe('2024-12-14');
    expect(data.coverage_end).toBe('2025-01-02');
    expect(data.period).toMatchObject({
      key: 'custom',
      label: '自定义区间',
      start: '2024-12-31',
      effective_end: '2025-01-02',
      calendar_end: '2025-01-02',
      status: 'completed',
    });
    expect(data.period.days.map((day: InsightsDayFact) => day.date)).toEqual([
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
    ]);
    expect(data.period.facts).toMatchObject({
      recorded_days: 3,
      tasks_planned_days: 5,
      tasks_completed_days: 1,
      planned_task_minutes: 120,
      focus_minutes_total: 62,
      habit_checkins: 1,
      deferred_task_days: 1,
      cancelled_task_days: 2,
    });
    expect(data.period.facts.ai).toEqual({
      archived_deliveries: 2,
      archived_ids: ['a2', 'a7'],
      cycle_samples: [22],
      cycle_median_minutes: 22,
      returned_events: 1,
      returned_ids: ['a5'],
      unknown_reason: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('a3-secret');
    expect(JSON.stringify(res.body)).not.toContain('a6-secret');
    expect(JSON.stringify(res.body)).not.toContain('fb-secret');
    expect(data.period.comparison).toMatchObject({
      eligible: true,
      rule: 'previous_equal_length_window',
      previous: { start: '2024-12-28', end: '2024-12-30' },
    });
    expect(Object.keys(data.period.comparison.deltas)).toHaveLength(19);
    checkWindow({
      facts: data.period.facts,
      days: data.period.days,
      details: data.period.details,
      coverage: data.period.coverage,
    });
    checkDeltas(data.period.facts, data.period.comparison.previous.facts, data.period.comparison.deltas);
  });

  it('不带参数时默认 this_week', async () => {
    const res = await call('/api/insights/period');
    expect(res.status).toBe(200);
    expect(res.body.data.period.key).toBe('this_week');
    expect(res.body.data.meta).toMatchObject({ timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(res.body.data.coverage_start).toBe('2024-12-14');
    expect(res.body.data.coverage_end).toBe('2025-01-02');
  });

  it('拒绝非法参数：非自定义带 start、缺 end、区间倒置、超 366 天、未知周期', async () => {
    const cases: string[] = [
      '/api/insights/period?period=this_week&start=2024-12-30',
      '/api/insights/period?period=last_7d&end=2025-01-02',
      '/api/insights/period?period=custom&start=2024-12-31',
      '/api/insights/period?period=custom&end=2025-01-02',
      '/api/insights/period?period=custom&start=2025-01-03&end=2025-01-02',
      '/api/insights/period?period=custom&start=2024-01-01&end=2025-01-01',
      '/api/insights/period?period=unknown',
      '/api/insights/period?period=this_week&extra=1',
    ];
    for (const url of cases) {
      const res = await call(url);
      expect(res.status, url).toBe(400);
      expect(res.body.error.code, url).toBe('VALIDATION_ERROR');
    }
  });

  it('自定义区间最长 366 天（含闰年 2024 全年 366 天）', async () => {
    const ok = await call('/api/insights/period?period=custom&start=2024-01-01&end=2024-12-31');
    expect(ok.status).toBe(200);
    expect(ok.body.data.period.coverage.total_days).toBe(366);
    expect(ok.body.data.period.comparison.eligible).toBe(false);
    expect(ok.body.data.period.comparison.deltas).toBeNull();

    const tooLong = await call('/api/insights/period?period=custom&start=2024-01-01&end=2025-01-01');
    expect(tooLong.status).toBe(400);
  });

  it('自定义区间首尾年份与单日终点：返回准确天数，非法年份 400，不产生五位年份', async () => {
    const firstYear = await call('/api/insights/period?period=custom&start=0999-01-01&end=0999-01-02');
    expect(firstYear.status).toBe(200);
    expect(firstYear.body.data.period.days.map((day: InsightsDayFact) => day.date)).toEqual([
      '0999-01-01',
      '0999-01-02',
    ]);
    expect(firstYear.body.data.period.coverage.total_days).toBe(2);
    expect(firstYear.body.data.period.comparison.previous).toMatchObject({
      start: '0998-12-30',
      end: '0998-12-31',
    });
    expect(firstYear.body.data.period.comparison.previous.days).toHaveLength(2);

    const lastYear = await call('/api/insights/period?period=custom&start=9999-12-30&end=9999-12-31');
    expect(lastYear.status).toBe(200);
    expect(lastYear.body.data.period.calendar_end).toBe('9999-12-31');
    expect(lastYear.body.data.period.days).toEqual([]);
    expect(lastYear.body.data.period.coverage.future_days).toEqual(['9999-12-30', '9999-12-31']);
    expect(JSON.stringify(lastYear.body)).not.toContain('10000-');

    for (const url of [
      '/api/insights/period?period=custom&start=0099-12-31&end=0100-01-01',
      '/api/insights/period?period=custom&start=0100-01-01&end=9999-12-31',
      '/api/insights/period?period=custom&start=10000-01-01&end=10000-01-02',
    ]) {
      const res = await call(url);
      expect(res.status, url).toBe(400);
      expect(res.body.error.code, url).toBe('VALIDATION_ERROR');
    }
  });
});

describe('洞察日期边界与枚举有界性', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService('cross_year');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  function query(input: InsightsPeriodQuery, today = env.today) {
    return getInsightsPeriod(env.db, input, { today });
  }

  it('enumerateDates 按 UTC 日序返回准确天数，跨位年份与超限区间均有界', () => {
    expect(enumerateDates('0999-01-01', '0999-01-02')).toEqual(['0999-01-01', '0999-01-02']);
    expect(enumerateDates('0999-12-31', '1000-01-01')).toEqual(['0999-12-31', '1000-01-01']);
    expect(enumerateDates('0999-12-31', '0999-12-31')).toEqual(['0999-12-31']);
    expect(enumerateDates('9999-12-30', '9999-12-31')).toEqual(['9999-12-30', '9999-12-31']);
    expect(enumerateDates('2024-01-01', '2024-12-31')).toHaveLength(366);
    expect(enumerateDates('0100-01-01', '0101-01-01')).toHaveLength(366);
    expect(enumerateDates('1000-01-01', '9999-12-31')).toEqual([]);
    expect(enumerateDates('2024-01-02', '2024-01-01')).toEqual([]);
    expect(addDays('0999-01-01', 1)).toBe('0999-01-02');
    expect(addDays('0100-01-01', -1)).toBe('0099-12-31');
    expect(compareDates('0999-12-31', '1000-01-01')).toBe(-1);
  });

  it('0999-01-01 ~ 0999-01-02 返回准确 2 天（复审复现用例）', async () => {
    const res = await query({ period: 'custom', start: '0999-01-01', end: '0999-01-02' });
    expect(res.period.calendar_end).toBe('0999-01-02');
    expect(res.period.coverage.total_days).toBe(2);
    expect(res.period.days.map((day) => day.date)).toEqual(['0999-01-01', '0999-01-02']);
    expect(res.period.days.every((day) => day.state === 'before_coverage')).toBe(true);
    expect(res.period.comparison.previous).toMatchObject({ start: '0998-12-30', end: '0998-12-31' });
    expect(res.period.comparison.previous?.days.map((day) => day.date)).toEqual(['0998-12-30', '0998-12-31']);
    expect(res.period.comparison.reasons.map((reason) => reason.code)).toEqual([
      'current_before_coverage',
      'previous_before_coverage',
      'current_no_recorded_days',
      'previous_no_recorded_days',
    ]);
  });

  it('首年边界 0100-01-01 单日：上期回推到 0099-12-31 保留四位格式', async () => {
    const res = await query({ period: 'custom', start: '0100-01-01', end: '0100-01-01' });
    expect(res.period.days.map((day) => day.date)).toEqual(['0100-01-01']);
    expect(res.period.comparison.previous).toMatchObject({ start: '0099-12-31', end: '0099-12-31' });
    expect(res.period.comparison.previous?.days.map((day) => day.date)).toEqual(['0099-12-31']);
    expect(res.period.comparison.previous?.coverage.day_states['0099-12-31']).toBe('before_coverage');
  });

  it('上期跨年份位数：1000-01-01 ~ 1000-01-02 回推 0999-12-30 ~ 0999-12-31', async () => {
    const res = await query({ period: 'custom', start: '1000-01-01', end: '1000-01-02' });
    expect(res.period.days.map((day) => day.date)).toEqual(['1000-01-01', '1000-01-02']);
    expect(res.period.comparison.previous).toMatchObject({ start: '0999-12-30', end: '0999-12-31' });
    expect(res.period.comparison.previous?.days.map((day) => day.date)).toEqual(['0999-12-30', '0999-12-31']);
  });

  it('上期跨到三位数年份：0100 全年 366 天回推至 0098-12-31，首尾天数一致', async () => {
    const res = await query({ period: 'custom', start: '0100-01-01', end: '0101-01-01' });
    expect(res.period.coverage.total_days).toBe(366);
    expect(res.period.days).toHaveLength(366);
    expect(res.period.days[0]?.date).toBe('0100-01-01');
    expect(res.period.days[365]?.date).toBe('0101-01-01');
    expect(res.period.comparison.previous).toMatchObject({ start: '0098-12-31', end: '0099-12-31' });
    expect(res.period.comparison.previous?.days).toHaveLength(366);
    expect(res.period.comparison.previous?.days[0]?.date).toBe('0098-12-31');
    expect(res.period.comparison.previous?.days[365]?.date).toBe('0099-12-31');
  });

  it('末年边界与单日终点 9999-12-31：枚举有界且不出现五位年份', async () => {
    const range = await query({ period: 'custom', start: '9999-12-30', end: '9999-12-31' }, '9999-12-31');
    expect(range.meta.today).toBe('9999-12-31');
    expect(range.period.calendar_end).toBe('9999-12-31');
    expect(range.period.coverage.total_days).toBe(2);
    expect(range.period.coverage.future_days).toEqual([]);
    expect(range.period.days.map((day) => day.date)).toEqual(['9999-12-30', '9999-12-31']);
    expect(range.period.days.every((day) => day.state === 'unrecorded')).toBe(true);
    expect(range.period.comparison.previous).toMatchObject({ start: '9999-12-28', end: '9999-12-29' });
    expect(range.period.comparison.previous?.days.map((day) => day.date)).toEqual([
      '9999-12-28',
      '9999-12-29',
    ]);
    expect(JSON.stringify(range)).not.toContain('10000-');

    const single = await query({ period: 'custom', start: '9999-12-31', end: '9999-12-31' }, '9999-12-31');
    expect(single.period.coverage.total_days).toBe(1);
    expect(single.period.days.map((day) => day.date)).toEqual(['9999-12-31']);
    expect(single.period.comparison.previous).toMatchObject({ start: '9999-12-30', end: '9999-12-30' });
    expect(single.period.comparison.previous?.days.map((day) => day.date)).toEqual(['9999-12-30']);
    expect(JSON.stringify(single)).not.toContain('10000-');
  });

  it('this_week 位于四位年份上界时截断到 9999-12-31 且枚举有界', async () => {
    const res = await query({ period: 'this_week' }, '9999-12-31');
    expect(res.period.start).toBe('9999-12-27');
    expect(res.period.calendar_end).toBe('9999-12-31');
    expect(res.period.effective_end).toBe('9999-12-31');
    expect(res.period.coverage.total_days).toBe(5);
    expect(res.period.coverage.future_days).toEqual([]);
    expect(res.period.days.map((day) => day.date)).toEqual([
      '9999-12-27',
      '9999-12-28',
      '9999-12-29',
      '9999-12-30',
      '9999-12-31',
    ]);
    expect(JSON.stringify(res)).not.toContain('10000-');
  });

  it('this_week 位于首年边界时跨到 0099 年并保持四位格式', async () => {
    const res = await query({ period: 'this_week' }, '0100-01-01');
    expect(res.period.start).toBe('0099-12-28');
    expect(res.period.calendar_end).toBe('0100-01-03');
    expect(res.period.effective_end).toBe('0100-01-01');
    expect(res.period.coverage.total_days).toBe(5);
    expect(res.period.coverage.future_days).toEqual(['0100-01-02', '0100-01-03']);
    expect(res.period.days.map((day) => day.date)).toEqual([
      '0099-12-28',
      '0099-12-29',
      '0099-12-30',
      '0099-12-31',
      '0100-01-01',
    ]);
    expect(res.period.comparison.previous).toMatchObject({ start: '0099-12-21', end: '0099-12-25' });
    expect(JSON.stringify(res)).not.toContain('10000-');
  });
});

describe('洞察查询参数 zod 契约', () => {
  it('默认 this_week，自定义需成对且 start <= end', () => {
    const defaults = insightsPeriodQuerySchema.parse({});
    expect(defaults).toEqual({ period: 'this_week' });
    expect(insightsPeriodQuerySchema.safeParse({ period: 'last_7d' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'last_30d' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2024-12-31', end: '2025-01-02' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'this_week', start: '2024-12-30' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'last_7d', end: '2025-01-02' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2024-12-31' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', end: '2025-01-02' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2025-01-03', end: '2025-01-02' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2024-01-01', end: '2025-01-01' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2024-01-01', end: '2024-12-31' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'this_week', extra: '1' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '2024/12/31', end: '2025-01-02' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '0999-01-01', end: '0999-01-02' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '0100-01-01', end: '0100-01-02' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '9999-12-30', end: '9999-12-31' }).success).toBe(true);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '0099-12-31', end: '0100-01-01' }).success).toBe(false);
    expect(insightsPeriodQuerySchema.safeParse({ period: 'custom', start: '10000-01-01', end: '10000-01-02' }).success).toBe(false);
  });
});
