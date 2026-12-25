import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const insightsDir = fileURLToPath(new URL('../../../docs/insights/', import.meta.url));
const recomputeScript = `${insightsDir}recompute.mjs`;
const validateScript = `${insightsDir}validate-fixture.mjs`;

function runNode(script: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`script failed (${result.status}): ${script}\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function runJson<T>(script: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env): T {
  return JSON.parse(runNode(script, args, env)) as T;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function fact(period: Json) {
  return period.facts;
}

function withMutatedLedger(mutate: (ledger: Json) => void, run: (ledgerFile: string) => void): void {
  const dir = mkdtempSync(join(insightsDir, '.tmp-regression-'));
  try {
    const ledger = JSON.parse(readFileSync(join(insightsDir, 'sample-ledger.json'), 'utf8')) as Json;
    mutate(ledger);
    const ledgerFile = join(dir, 'ledger.json');
    writeFileSync(ledgerFile, JSON.stringify(ledger), 'utf8');
    run(ledgerFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('insights sample ledger recompute (ARIE-40)', () => {
  const output = runJson<Json>(recomputeScript, ['--json']);
  const periods = output.periods;

  it('produces identical output regardless of host TZ', () => {
    const utc = runNode(recomputeScript, ['--json'], { ...process.env, TZ: 'UTC' });
    const la = runNode(recomputeScript, ['--json'], { ...process.env, TZ: 'America/Los_Angeles' });
    expect(la).toBe(utc);
    expect(la).toBe(runNode(recomputeScript, ['--json'], { ...process.env, TZ: 'Asia/Shanghai' }));
  });

  it('reports coverage start, recorded days and the unrecorded gap', () => {
    expect(output.meta.today).toBe('2026-12-25');
    expect(output.coverage.coverage_start).toBe('2026-12-14');
    expect(output.coverage.coverage_end).toBe('2026-12-25');
    expect(output.coverage.recorded_days).toHaveLength(11);
    expect(output.coverage.unrecorded_days).toEqual(['2026-12-19']);
    expect(output.days['2026-12-19'].state).toBe('unrecorded');
    expect(output.days['2026-12-19'].canonical).toBeNull();
  });

  it('computes this week as an in-progress natural week with same-weekday baseline', () => {
    const week = periods.this_week;
    const f = fact(week);
    expect(week.start).toBe('2026-12-21');
    expect(week.effective_end).toBe('2026-12-25');
    expect(week.calendar_end).toBe('2026-12-27');
    expect(week.status).toBe('in_progress');
    expect(week.coverage.future_days).toEqual(['2026-12-26', '2026-12-27']);

    expect(f.tasks_planned_days).toBe(10);
    expect(f.tasks_completed_days).toBe(6);
    expect(f.task_completion_rate.value).toBe(60);
    expect(f.unique_tasks_planned).toBe(8);
    expect(f.unique_tasks_completed).toBe(6);
    expect(f.unique_task_completion_rate.value).toBe(75);
    expect(f.planned_task_minutes).toBe(270);
    expect(f.task_focus_minutes).toBe(240);
    expect(f.standalone_focus_minutes).toBe(40);
    expect(f.focus_minutes_total).toBe(280);
    expect(f.focus_ratio.value).toBe(104);
    expect(f.tasks_without_time).toBe(4);
    expect(f.time_recorded_rate.value).toBe(60);
    expect(f.habit_checkins).toBe(9);
    expect(f.habit_quota.done).toBe(9);
    expect(f.habit_quota.expected).toBe(10);
    expect(f.habit_quota.rate.value).toBe(90);
    expect(f.ai.archived_deliveries).toBe(4);
    expect(f.ai.cycle_samples).toEqual([16, 20, 22, 24]);
    expect(f.ai.cycle_median_minutes).toBe(21);
    expect(f.ai).not.toHaveProperty('excluded_inaccessible');
    expect(f.ai.returned_events).toBe(1);
    expect(f.deferred_task_days).toBe(1);
    expect(f.cancelled_task_days).toBe(2);
    expect(f.review.final_days).toBe(3);
    expect(f.review.recorded_days).toBe(5);
    expect(f.review.final_rate.value).toBe(60);
    expect(f.review.any_rate.value).toBe(60);

    expect(week.comparison.eligible).toBe(true);
    expect(week.comparison.previous.start).toBe('2026-12-14');
    expect(week.comparison.previous.end).toBe('2026-12-18');
    expect(week.comparison.deltas.tasks_completed_days.delta).toBe(5);
    expect(week.comparison.deltas.task_completion_rate.delta).toBe(-40);
    expect(week.comparison.deltas.focus_minutes_total.delta).toBe(210);
    expect(week.comparison.deltas.ai_archived_deliveries.delta).toBe(3);
    expect(week.comparison.deltas.ai_cycle_median_minutes.delta).toBe(-4);
    expect(week.comparison.deltas.review_final_rate.delta).toBe(60);
  });

  it('computes last 7 days, last 30 days and custom windows with their coverage', () => {
    const last7 = periods.last_7d;
    expect(last7.start).toBe('2026-12-19');
    expect(last7.status).toBe('completed');
    expect(last7.coverage.recorded_days).toHaveLength(6);
    expect(fact(last7).habit_quota.done).toBe(9);
    expect(fact(last7).habit_quota.expected).toBe(12);
    expect(fact(last7).habit_quota.rate.value).toBe(75);
    expect(fact(last7).review.final_rate.value).toBe(50);
    expect(fact(last7).review.any_rate.value).toBe(66.7);
    expect(last7.comparison.eligible).toBe(false);
    expect(last7.comparison.deltas).toBeNull();
    expect(last7.comparison.reasons.map((r: Json) => r.code)).toEqual([
      'current_unrecorded',
      'previous_before_coverage',
    ]);

    const last30 = periods.last_30d;
    expect(last30.start).toBe('2026-11-26');
    expect(last30.coverage.recorded_days).toHaveLength(11);
    expect(fact(last30).tasks_planned_days).toBe(11);
    expect(fact(last30).tasks_completed_days).toBe(7);
    expect(fact(last30).task_completion_rate.value).toBe(63.6);
    expect(fact(last30).unique_task_completion_rate.value).toBe(77.8);
    expect(fact(last30).planned_task_minutes).toBe(330);
    expect(fact(last30).task_focus_minutes).toBe(285);
    expect(fact(last30).standalone_focus_minutes).toBe(65);
    expect(fact(last30).focus_minutes_total).toBe(350);
    expect(fact(last30).focus_ratio.value).toBe(106);
    expect(fact(last30).habit_quota.expected).toBe(18);
    expect(fact(last30).habit_quota.rate.value).toBe(83.3);
    expect(fact(last30).ai.cycle_median_minutes).toBe(22);
    expect(fact(last30).review.final_rate.value).toBe(27.3);
    expect(fact(last30).review.any_rate.value).toBe(45.5);
    expect(last30.comparison.eligible).toBe(false);

    const custom = periods.custom;
    expect(custom.start).toBe('2026-12-15');
    expect(custom.calendar_end).toBe('2026-12-17');
    expect(custom.effective_end).toBe('2026-12-17');
    expect(custom.coverage.recorded_days).toHaveLength(3);
    expect(fact(custom).tasks_planned_days).toBe(0);
    expect(fact(custom).task_completion_rate).toEqual({
      numerator: 0,
      denominator: 0,
      value: null,
      unit: 'percent',
      null_reason: 'zero_denominator',
    });
    expect(fact(custom).unique_task_completion_rate.value).toBeNull();
    expect(fact(custom).focus_minutes_total).toBe(25);
    expect(fact(custom).focus_ratio.value).toBeNull();
    expect(fact(custom).focus_ratio.null_reason).toBe('zero_denominator');
    expect(fact(custom).time_recorded_rate.value).toBeNull();
    expect(fact(custom).habit_quota.rate.value).toBe(83.3);
    expect(fact(custom).review.final_rate.value).toBe(0);
    expect(custom.comparison.reasons.map((r: Json) => r.code)).toEqual(['previous_before_coverage']);
  });

  it('keeps AI current state as-of query time separate from period metrics', () => {
    expect(output.ai_current.as_of).toBe('2026-12-25');
    expect(output.ai_current.accessible_count).toBe(8);
    expect(output.ai_current).not.toHaveProperty('inaccessible_count');
    expect(output.ai_current.pending_acceptance).toEqual({ count: 1, ids: ['A5'] });
    expect(output.ai_current.failed_not_returned).toEqual({ count: 1, ids: ['A9'] });
    expect(output.ai_current.cancelled_not_returned).toEqual({ count: 0, ids: [] });
    expect(output.ai_current.returned).toEqual({ count: 1, ids: ['A6'] });
    expect(output.ai_current.by_status).toEqual({
      archived: 5,
      pending_acceptance: 1,
      cancelled: 1,
      failed: 1,
    });
    expect(output.coverage.table_counts.ai_delegations).toBe(8);
    expect(output.coverage.table_counts.ai_delegation_feedback).toBe(1);
    expect(output.coverage.sources.ai_delegations.row_count).toBe(8);
    expect(JSON.stringify(output)).not.toContain('A7');
  });

  it('builds the yearly heatmap with four states and weighted values', () => {
    const heat = output.heatmap;
    expect(heat.year).toBe(2026);
    expect(heat.total_days).toBe(365);
    expect(heat.counts).toEqual({ future: 6, before_coverage: 347, unrecorded: 1, recorded: 11 });
    expect(heat.max_value).toBe(185);
    expect(heat.max_dates).toEqual(['2026-12-23']);

    expect(heat.days['2026-12-19']).toEqual({ state: 'unrecorded', value: null, components: null });
    expect(heat.days['2026-12-26']).toEqual({ state: 'future', value: null, components: null });
    expect(heat.days['2026-12-13'].state).toBe('before_coverage');
    expect(heat.days['2026-12-14'].value).toBe(0);
    expect(heat.days['2026-12-15'].value).toBe(48);
    expect(heat.days['2026-12-16'].value).toBe(57);
    expect(heat.days['2026-12-17'].value).toBe(60);
    expect(heat.days['2026-12-18'].value).toBe(90);
    expect(heat.days['2026-12-20'].value).toBe(0);
    expect(heat.days['2026-12-21'].value).toBe(145);
    expect(heat.days['2026-12-22'].value).toBe(180);
    expect(heat.days['2026-12-23'].value).toBe(185);
    expect(heat.days['2026-12-24'].value).toBe(60);
    expect(heat.days['2026-12-25'].value).toBe(40);
  });

  it('computes growth milestones from canonical daily values', () => {
    const m = output.milestones;
    expect(m.scope).toEqual({ start: '2026-12-14', end: '2026-12-25', recorded_days: 11 });
    expect(m.best_focus_day).toEqual({ date: '2026-12-22', value: 115 });
    expect(m.best_task_day).toEqual({ date: '2026-12-21', value: 2 });
    expect(m.best_planned_day).toEqual({ date: '2026-12-23', value: 120 });
    expect(m.best_ai_archive_day).toEqual({ date: '2026-12-17', value: 1 });
    expect(m.habit_streaks_daily.best.habit_id).toBe('H1');
    expect(m.habit_streaks_daily.best.longest_days).toBe(5);
    expect(m.habit_streaks_daily.best.current_days).toBe(5);
  });

  it('documents boundary cases: cross-midnight, reschedule, cancel dedupe, drift', () => {
    const b = output.boundary_cases;
    expect(b.cross_midnight_focus).toEqual([
      {
        session_id: 'F9',
        total_minutes: 25,
        overlap_minutes: { '2026-12-15': 10, '2026-12-16': 20 },
        allocated_minutes: { '2026-12-15': 8, '2026-12-16': 17 },
      },
    ]);
    expect(b.cross_week_ai_archive).toEqual([
      {
        id: 'A1',
        dispatched_local_date: '2026-12-20',
        archived_local_date: '2026-12-21',
        dispatched_week_start: '2026-12-14',
        archived_week_start: '2026-12-21',
        cycle_minutes: 20,
      },
    ]);
    expect(b.reschedule).toEqual([
      {
        carryover_id: 'C2',
        task_id: 'T12',
        date: '2026-12-22',
        previous_due_date: null,
        target_date: '2026-12-22',
        snapshot_due_date: null,
      },
    ]);
    expect(b.cancel.carryover_cancel_pairs).toEqual(['T6|2026-12-22']);
    expect(b.cancel.direct_cancel_pairs).toEqual(['T6|2026-12-22', 'T7|2026-12-22']);
    expect(b.cancel.deduped_pairs).toEqual(['T6|2026-12-22', 'T7|2026-12-22']);
    expect(b.unrecorded_days).toEqual(['2026-12-19']);
    expect(b.week_in_progress).toEqual({
      calendar_start: '2026-12-21',
      calendar_end: '2026-12-27',
      effective_end: '2026-12-25',
      future_days: ['2026-12-26', '2026-12-27'],
      previous_comparable: { start: '2026-12-14', end: '2026-12-18' },
    });
    expect(b.zero_denominators.map((z: Json) => z.metric)).toEqual([
      'task_completion_rate',
      'unique_task_completion_rate',
      'focus_ratio',
      'time_recorded_rate',
    ]);
    expect(b.snapshot_drift).toHaveLength(1);
    expect(b.snapshot_drift[0].date).toBe('2026-12-21');
    expect(b.snapshot_drift[0].drift).toEqual([
      { field: 'tasks_planned', snapshot: 2, live: 1 },
      { field: 'tasks_completed', snapshot: 2, live: 1 },
      { field: 'tasks_without_time', snapshot: 1, live: 0 },
      { field: 'completed_task_ids', snapshot: ['T1', 'T5'], live: ['T1'] },
    ]);
  });
});

describe('insights review regressions (ARIE-40)', () => {
  const baseline = runJson<Json>(recomputeScript, ['--json']);
  const baselineSql = runJson<Json>(validateScript, ['--json']);

  it('does not treat a pure event edit timestamp as a recorded day', () => {
    withMutatedLedger(
      (ledger) => {
        const event = ledger.tables.events.find((row: Json) => row.id === 'E5');
        // 12-19 12:00 Asia/Shanghai；仅编辑旧日程，不产生任何活动记录
        event.updated_at = '2026-12-19T04:00:00Z';
      },
      (ledgerFile) => {
        const mutated = runJson<Json>(recomputeScript, ['--json', '--ledger', ledgerFile]);
        expect(mutated.coverage.coverage_start).toBe('2026-12-14');
        expect(mutated.coverage.recorded_days).toHaveLength(11);
        expect(mutated.coverage.unrecorded_days).toEqual(['2026-12-19']);
        expect(mutated.days['2026-12-19'].state).toBe('unrecorded');
        expect(mutated.periods.this_week.comparison.eligible).toBe(true);
        expect(mutated.periods.this_week.facts.habit_quota).toEqual(baseline.periods.this_week.facts.habit_quota);
        expect(mutated.periods.last_7d.coverage.recorded_days).toHaveLength(6);
        expect(mutated.periods.last_7d.facts.habit_quota.expected).toBe(12);
        expect(mutated.periods.last_7d.comparison.eligible).toBe(false);
        expect(mutated).toEqual(baseline);

        const mutatedSql = runJson<Json>(validateScript, ['--json', '--ledger', ledgerFile]);
        expect(mutatedSql.ok).toBe(true);
        expect(mutatedSql.queries).toEqual(baselineSql.queries);
        expect(mutatedSql.queries.daily_record_markers).toHaveLength(11);
        expect(mutatedSql.queries.daily_record_markers.find((row: Json) => row.record_date === '2026-12-19')).toBeUndefined();
        expect(mutatedSql.queries.coverage_gap_days.filter((row: Json) => row.state === 'unrecorded')).toEqual([
          { record_date: '2026-12-19', state: 'unrecorded' },
        ]);
      },
    );
  });

  it('returns null with reason for windows without recorded days while keeping recorded zeros', () => {
    const before = runJson<Json>(recomputeScript, [
      '--json',
      '--custom-start',
      '2026-12-01',
      '--custom-end',
      '2026-12-07',
    ]);
    const custom = before.periods.custom;
    expect(custom.coverage.recorded_days).toEqual([]);
    expect(custom.coverage.before_coverage_days).toHaveLength(7);
    const f = custom.facts;
    expect(f.recorded_days).toBe(0);
    expect(f.unknown_reason).toBe('no_recorded_days');
    expect(f.tasks_planned_days).toBeNull();
    expect(f.tasks_completed_days).toBeNull();
    expect(f.unique_tasks_planned).toBeNull();
    expect(f.unique_tasks_completed).toBeNull();
    expect(f.planned_task_minutes).toBeNull();
    expect(f.task_focus_minutes).toBeNull();
    expect(f.standalone_focus_minutes).toBeNull();
    expect(f.focus_minutes_total).toBeNull();
    expect(f.tasks_without_time).toBeNull();
    expect(f.habit_checkins).toBeNull();
    expect(f.deferred_task_days).toBeNull();
    expect(f.cancelled_task_days).toBeNull();
    const unknownRate = {
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: 'no_recorded_days',
    };
    expect(f.task_completion_rate).toEqual(unknownRate);
    expect(f.unique_task_completion_rate).toEqual(unknownRate);
    expect(f.focus_ratio).toEqual(unknownRate);
    expect(f.time_recorded_rate).toEqual(unknownRate);
    expect(f.habit_quota.done).toBeNull();
    expect(f.habit_quota.expected).toBeNull();
    expect(f.habit_quota.rate).toEqual(unknownRate);
    expect(f.habit_quota.weeks).toEqual([]);
    expect(f.habit_quota.unknown_reason).toBe('no_recorded_days');
    expect(f.ai.archived_deliveries).toBeNull();
    expect(f.ai.cycle_median_minutes).toBeNull();
    expect(f.ai.returned_events).toBeNull();
    expect(f.ai.unknown_reason).toBe('no_recorded_days');
    expect(f.review.final_days).toBeNull();
    expect(f.review.final_rate).toEqual(unknownRate);
    expect(f.review.any_rate).toEqual(unknownRate);
    expect(f.review.unknown_reason).toBe('no_recorded_days');

    expect(custom.comparison.eligible).toBe(false);
    expect(custom.comparison.deltas).toBeNull();
    expect(custom.comparison.previous.facts.unknown_reason).toBe('no_recorded_days');
    expect(custom.comparison.reasons.map((r: Json) => r.code)).toEqual([
      'current_before_coverage',
      'previous_before_coverage',
      'current_no_recorded_days',
      'previous_no_recorded_days',
    ]);
    expect(before.boundary_cases.zero_denominators).toEqual([]);
    expect(before.boundary_cases.unknown_windows).toEqual([
      { period: 'custom', reason: 'no_recorded_days', recorded_days: 0 },
    ]);

    // 已记录但实际为零的日期：仍返回 0，不误判为未知
    const zeroDay = runJson<Json>(recomputeScript, [
      '--json',
      '--custom-start',
      '2026-12-20',
      '--custom-end',
      '2026-12-20',
    ]).periods.custom;
    expect(zeroDay.coverage.recorded_days).toEqual(['2026-12-20']);
    expect(zeroDay.facts.unknown_reason).toBeNull();
    expect(zeroDay.facts.tasks_planned_days).toBe(0);
    expect(zeroDay.facts.tasks_completed_days).toBe(0);
    expect(zeroDay.facts.focus_minutes_total).toBe(0);
    expect(zeroDay.facts.habit_checkins).toBe(0);
    expect(zeroDay.facts.review.final_days).toBe(0);
    expect(zeroDay.facts.review.final_rate.value).toBe(0);
    expect(zeroDay.facts.task_completion_rate.value).toBeNull();
    expect(zeroDay.facts.task_completion_rate.null_reason).toBe('zero_denominator');
    expect(zeroDay.facts.habit_quota.unknown_reason).toBeNull();
  });

  it('filters inaccessible AI delegations and linked feedback before coverage and user summaries', () => {
    withMutatedLedger(
      (ledger) => {
        const a7 = ledger.tables.ai_delegations.find((row: Json) => row.id === 'A7');
        a7.created_at = '2026-12-13T02:59:00Z';
        a7.dispatched_at = '2026-12-13T03:00:00Z';
        a7.archived_at = '2026-12-13T04:00:00Z';
        a7.updated_at = '2026-12-13T04:00:00Z';
        a7.remote_updated_at = '2026-12-13T03:50:00Z';
        ledger.tables.ai_delegation_feedback.push({
          id: 'FB2',
          delegation_id: 'A7',
          request_id: 'req-fb-2',
          content: '不可访问委派的关联反馈',
          remote_comment_id: 'comment-2',
          created_at: '2026-12-19T04:00:00Z',
        });
      },
      (ledgerFile) => {
        const mutated = runJson<Json>(recomputeScript, ['--json', '--ledger', ledgerFile]);
        expect(mutated.coverage.coverage_start).toBe('2026-12-14');
        expect(mutated.coverage.recorded_days).toHaveLength(11);
        expect(mutated.coverage.unrecorded_days).toEqual(['2026-12-19']);
        expect(mutated.days['2026-12-13']).toBeUndefined();
        expect(mutated.periods.last_7d.coverage.recorded_days).toHaveLength(6);
        expect(mutated.periods.this_week.facts).toEqual(baseline.periods.this_week.facts);
        expect(mutated.coverage.table_counts.ai_delegations).toBe(8);
        expect(mutated.coverage.table_counts.ai_delegation_feedback).toBe(1);
        expect(mutated.coverage.sources.ai_delegations.row_count).toBe(8);
        expect(mutated.coverage.sources.ai_delegation_feedback.row_count).toBe(1);
        expect(mutated.ai_current.accessible_count).toBe(8);
        expect(mutated.ai_current).not.toHaveProperty('inaccessible_count');
        const text = JSON.stringify(mutated);
        expect(text).not.toContain('A7');
        expect(text).not.toContain('FB2');

        const mutatedSql = runJson<Json>(validateScript, ['--json', '--ledger', ledgerFile]);
        expect(mutatedSql.ok).toBe(true);
        expect(mutatedSql.queries.coverage_gap_days).toHaveLength(12);
        expect(mutatedSql.queries.coverage_gap_days[0].record_date).toBe('2026-12-14');
        expect(mutatedSql.queries.coverage_gap_days.filter((row: Json) => row.state === 'unrecorded')).toEqual([
          { record_date: '2026-12-19', state: 'unrecorded' },
        ]);
        expect(mutatedSql.queries.daily_record_markers.find((row: Json) => row.record_date === '2026-12-13')).toBeUndefined();
        expect(mutatedSql.queries.daily_record_markers.find((row: Json) => row.record_date === '2026-12-19')).toBeUndefined();
        expect(mutatedSql.queries.earliest_dates_by_source.find((row: Json) => row.source === 'ai_delegations')).toEqual({
          source: 'ai_delegations',
          earliest: '2026-12-17',
          latest: '2026-12-24',
        });
        expect(
          mutatedSql.queries.earliest_dates_by_source.find((row: Json) => row.source === 'ai_delegation_feedback'),
        ).toEqual({
          source: 'ai_delegation_feedback',
          earliest: '2026-12-22',
          latest: '2026-12-22',
        });
      },
    );
  });
});

describe('insights fixture schema validation and coverage audit (ARIE-40)', () => {
  const result = runJson<Json>(validateScript, ['--json']);

  it('applies the real migrations 001/004/007 and inserts every fixture row', () => {
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.unknown_columns).toEqual([]);
    expect(result.schema.migrations).toEqual(['001_init.sql', '004_task_source_event.sql', '007_v11_daily_planning_ai.sql']);
    expect(result.fixture.inserted_row_counts).toEqual({
      tasks: 11,
      events: 9,
      habits: 4,
      habit_checkins: 17,
      focus_sessions: 11,
      daily_plans: 5,
      daily_task_snapshots: 2,
      daily_plan_carryovers: 2,
      daily_reviews: 5,
      schedule_suggestions: 0,
      ai_delegations: 9,
      ai_delegation_feedback: 1,
    });
    expect(result.fixture.mismatches).toEqual([]);
    expect(result.integrity.foreign_key_violations).toEqual([]);
    expect(result.integrity.integrity_check).toEqual([{ integrity_check: 'ok' }]);
  });

  it('runs all audit queries and surfaces audit-table gaps', () => {
    expect(result.errors).toEqual([]);
    expect(result.schema.audit_tables_present).toEqual([]);
    expect(Array.isArray(result.schema.columns)).toBe(true);
    expect(result.schema.columns.length).toBeGreaterThan(100);

    const queries = result.queries;
    for (const [name, rows] of Object.entries(queries)) {
      expect(rows, `query ${name}`).not.toBeNull();
    }

    const gapDays = queries.coverage_gap_days;
    expect(gapDays).toHaveLength(12);
    expect(gapDays.filter((row: Json) => row.state === 'unrecorded')).toEqual([
      { record_date: '2026-12-19', state: 'unrecorded' },
    ]);
    expect(queries.daily_record_markers).toHaveLength(11);
    expect(queries.daily_record_markers.find((row: Json) => row.record_date === '2026-12-22').source_count).toBe(10);

    expect(queries.table_row_counts.find((row: Json) => row.table_name === 'tasks').row_count).toBe(11);
    expect(queries.table_row_counts.find((row: Json) => row.table_name === 'ai_delegations').row_count).toBe(9);

    expect(queries.review_status_counts).toEqual([
      { status: 'draft', total: 2, skipped: 2, with_snapshot: 2 },
      { status: 'final', total: 3, skipped: 0, with_snapshot: 3 },
    ]);
    expect(queries.review_snapshot_overwrites).toEqual([
      { total_reviews: 5, updated_after_create: 3, final_updated_after_create: 3 },
    ]);
    expect(queries.habit_schema_summary).toEqual([
      { total_habits: 4, archived_habits: 1, min_target_per_week: 2, max_target_per_week: 5 },
    ]);
    expect(queries.habit_checkin_by_archive).toEqual([
      { archived: 0, habits: 3, checkins: 15, earliest_checkin: '2026-12-15', latest_checkin: '2026-12-25' },
      { archived: 1, habits: 1, checkins: 2, earliest_checkin: '2026-12-15', latest_checkin: '2026-12-17' },
    ]);
    expect(queries.carryover_action_counts).toEqual([
      { action: 'cancel', total: 1, earliest: '2026-12-22', latest: '2026-12-22' },
      { action: 'move', total: 1, earliest: '2026-12-22', latest: '2026-12-22' },
    ]);
    expect(queries.ai_archive_cycle_stats).toEqual([
      { archived_accessible: 5, min_cycle_minutes: 16, max_cycle_minutes: 25 },
    ]);
    expect(queries.ai_timestamp_coverage).toEqual([
      { total: 9, missing_dispatched: 0, archived_without_timestamp: 0, failed_or_cancelled_not_returned: 1 },
    ]);
  });
});
