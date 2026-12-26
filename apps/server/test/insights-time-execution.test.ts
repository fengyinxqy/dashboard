import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { getInsightsPeriod } from '../src/services/insights/compute';
import { getInsightsTimeExecution } from '../src/services/insights/time-execution';
import {
  formatDuration,
  formatRate,
  formatTaskVariance,
  formatUntimedTasksCoverageGap,
  formatUntimedTasksSummary,
  resolveUntimedTasksStats,
} from '../../web/src/modules/insights/time-execution/formatters';
import { TIME_EXECUTION_FIXTURES } from '../../web/src/modules/insights/time-execution/fixtures';

interface ScenarioFixture {
  today: string;
  tables: Record<string, Record<string, unknown>[]>;
}

const queryFixture = JSON.parse(
  readFileSync(new URL('./fixtures/insights-query-fixture.json', import.meta.url), 'utf8'),
) as { scenarios: Record<'cross_year' | 'leap_day' | 'timezone_boundary', ScenarioFixture> };

const arie40Ledger = JSON.parse(
  readFileSync(new URL('../../../docs/insights/sample-ledger.json', import.meta.url), 'utf8'),
) as { meta: { today: string }; tables: Record<string, Record<string, unknown>[]> };

async function seedTable(db: Db, table: string, rows: Record<string, unknown>[]): Promise<void> {
  for (const row of rows) {
    const cols = Object.keys(row);
    const placeholders = cols.map(() => '?').join(', ');
    const values = cols.map((c) => {
      const value = row[c];
      return value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
    });
    await db
      .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`)
      .run(...values);
  }
}

async function seedScenario(db: Db, scenario: ScenarioFixture): Promise<void> {
  const order = [
    'tasks',
    'habits',
    'habit_checkins',
    'events',
    'focus_sessions',
    'daily_plans',
    'daily_plan_carryovers',
    'daily_task_snapshots',
    'daily_reviews',
    'schedule_suggestions',
    'ai_delegations',
    'ai_delegation_feedback',
  ];
  for (const table of order) {
    const rows = scenario.tables[table];
    if (rows && rows.length > 0) {
      await seedTable(db, table, rows);
    }
  }
}

describe('ARIE-44 洞察 05 时间投入与任务执行分析', () => {
  let tmpDir: string;
  let db: Db;
  let app: FastifyInstance;

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-arie44-'));
    db = await openDb(path.join(tmpDir, 'test.db'));
    app = buildApp({ db, dataDir: tmpDir, dispatcher: null });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('验收核心：同一任务两段共 60m、专注 40m 只列一次，暂停剔除，跨日拆分，未计时不算节省', async () => {
    const createdAt = '2026-12-21T01:00:00.000Z';
    // 1. 任务 A：两段排期 09:00-09:30 + 14:00-14:30 = 60m；有效专注 40m（含 8m 暂停）
    await seedTable(db, 'tasks', [
      {
        id: 't-dedup',
        title: '重构时间线碰撞检测',
        description: '',
        status: 'done',
        priority: 'high',
        is_today_focus: 1,
        due_date: '2026-12-21',
        sort_order: 0,
        estimated_minutes: 60,
        completed_at: '2026-12-21T07:00:00.000Z',
        cancelled_at: null,
        source_note_id: null,
        source_event_id: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      // 2. 任务 B：跨午夜专注 23:40–00:15（东八区 12-22 20m + 12-23 15m）
      {
        id: 't-cross',
        title: '编写契约单测',
        description: '',
        status: 'done',
        priority: 'medium',
        is_today_focus: 0,
        due_date: '2026-12-22',
        sort_order: 1,
        estimated_minutes: 45,
        completed_at: '2026-12-23T01:00:00.000Z',
        cancelled_at: null,
        source_note_id: null,
        source_event_id: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      // 3. 任务 C：已完成、计划 45m、未计时 → 严禁算作节省
      {
        id: 't-untimed',
        title: '整理周会纪要（未计时）',
        description: '',
        status: 'done',
        priority: 'low',
        is_today_focus: 0,
        due_date: '2026-12-23',
        sort_order: 2,
        estimated_minutes: 45,
        completed_at: '2026-12-23T08:00:00.000Z',
        cancelled_at: null,
        source_note_id: null,
        source_event_id: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      // 4. 任务 D：已延期且逾期积压
      {
        id: 't-backlog',
        title: '补齐覆盖率回归用例',
        description: '',
        status: 'todo',
        priority: 'high',
        is_today_focus: 0,
        due_date: '2026-12-21',
        sort_order: 3,
        estimated_minutes: 30,
        completed_at: null,
        cancelled_at: null,
        source_note_id: null,
        source_event_id: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
    ]);

    await seedTable(db, 'daily_plans', [
      {
        date: '2026-12-21',
        work_start: '09:00',
        work_end: '18:00',
        focus_task_ids: JSON.stringify(['t-dedup', 't-backlog']),
        skipped_at: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
      {
        date: '2026-12-22',
        work_start: '09:00',
        work_end: '18:00',
        focus_task_ids: JSON.stringify(['t-cross']),
        skipped_at: null,
        created_at: '2026-12-22T01:00:00.000Z',
        updated_at: '2026-12-22T01:00:00.000Z',
      },
      {
        date: '2026-12-23',
        work_start: '09:00',
        work_end: '18:00',
        focus_task_ids: JSON.stringify(['t-untimed']),
        skipped_at: null,
        created_at: '2026-12-23T01:00:00.000Z',
        updated_at: '2026-12-23T01:00:00.000Z',
      },
    ]);

    await seedTable(db, 'events', [
      {
        id: 'ev-a1',
        title: '碰撞检测-上段',
        date: '2026-12-21',
        start_time: '09:00',
        end_time: '09:30',
        all_day: 0,
        color: '#0f766e',
        note: '',
        task_id: 't-dedup',
        created_at: createdAt,
        updated_at: createdAt,
      },
      {
        id: 'ev-a2',
        title: '碰撞检测-下段',
        date: '2026-12-21',
        start_time: '14:00',
        end_time: '14:30',
        all_day: 0,
        color: '#0f766e',
        note: '',
        task_id: 't-dedup',
        created_at: createdAt,
        updated_at: createdAt,
      },
      {
        id: 'ev-c1',
        title: '周会纪要',
        date: '2026-12-23',
        start_time: '15:00',
        end_time: '15:45',
        all_day: 0,
        color: '#0f766e',
        note: '',
        task_id: 't-untimed',
        created_at: '2026-12-23T01:00:00.000Z',
        updated_at: '2026-12-23T01:00:00.000Z',
      },
    ]);

    await seedTable(db, 'focus_sessions', [
      // 暂停剔除：10:00-10:20 (20m) + 暂停 8m + 10:28-10:48 (20m) => 有效 40m，暂停 8m
      {
        id: 'fs-dedup',
        task_id: 't-dedup',
        mode: 'focus',
        planned_minutes: 45,
        actual_minutes: null,
        status: 'completed',
        started_at: '2026-12-21T02:00:00.000Z', // UTC+8 10:00
        ended_at: '2026-12-21T02:48:00.000Z',   // UTC+8 10:48
        intervals: JSON.stringify([
          { start_at: '2026-12-21T02:00:00.000Z', end_at: '2026-12-21T02:20:00.000Z' },
          { start_at: '2026-12-21T02:28:00.000Z', end_at: '2026-12-21T02:48:00.000Z' },
        ]),
        created_at: '2026-12-21T02:48:00.000Z',
      },
      // 跨午夜：UTC+8 2026-12-22 23:40 -> 2026-12-23 00:15 => 20m on 12-22, 15m on 12-23
      {
        id: 'fs-cross',
        task_id: 't-cross',
        mode: 'focus',
        planned_minutes: 35,
        actual_minutes: 35,
        status: 'completed',
        started_at: '2026-12-22T15:40:00.000Z',
        ended_at: '2026-12-22T16:15:00.000Z',
        intervals: JSON.stringify([
          { start_at: '2026-12-22T15:40:00.000Z', end_at: '2026-12-22T16:15:00.000Z' },
        ]),
        created_at: '2026-12-22T16:15:00.000Z',
      },
      // 休息/放弃会话不计入有效专注
      {
        id: 'fs-break',
        task_id: 't-dedup',
        mode: 'break',
        planned_minutes: 10,
        actual_minutes: 10,
        status: 'completed',
        started_at: '2026-12-21T03:00:00.000Z',
        ended_at: '2026-12-21T03:10:00.000Z',
        intervals: null,
        created_at: '2026-12-21T03:10:00.000Z',
      },
      {
        id: 'fs-abandoned',
        task_id: 't-untimed',
        mode: 'focus',
        planned_minutes: 25,
        actual_minutes: 12,
        status: 'abandoned',
        started_at: '2026-12-23T06:00:00.000Z',
        ended_at: '2026-12-23T06:12:00.000Z',
        intervals: null,
        created_at: '2026-12-23T06:12:00.000Z',
      },
    ]);

    await seedTable(db, 'daily_plan_carryovers', [
      {
        id: 'co-1',
        date: '2026-12-21',
        task_id: 't-backlog',
        action: 'keep',
        target_date: null,
        previous_due_date: '2026-12-21',
        task_snapshot: JSON.stringify({
          id: 't-backlog',
          title: '补齐覆盖率回归用例',
          description: '',
          status: 'todo',
          priority: 'high',
          is_today_focus: false,
          due_date: '2026-12-21',
          sort_order: 3,
          estimated_minutes: 30,
          completed_at: null,
          cancelled_at: null,
          source_note_id: null,
          source_event_id: null,
          created_at: createdAt,
          updated_at: createdAt,
        }),
        created_at: '2026-12-21T13:00:00.000Z',
      },
    ]);

    // 不可访问 AI 委派不得泄露且耗时不计入个人专注
    await seedTable(db, 'ai_delegations', [
      {
        id: 'ai-secret-44',
        request_id: 'req-secret-44',
        source_task_id: 't-dedup',
        title: '私密委派',
        description: '',
        expected_deliverable: '',
        project_id: null,
        assignee_id: null,
        assignee_type: null,
        status: 'archived',
        accessible: 0,
        dispatched_at: '2026-12-21T04:00:00.000Z',
        archived_at: '2026-12-21T05:00:00.000Z',
        returned_to_self_at: null,
        created_at: '2026-12-21T04:00:00.000Z',
        updated_at: '2026-12-21T05:00:00.000Z',
      },
    ]);

    const res = await getInsightsTimeExecution(
      db,
      { period: 'this_week' },
      { today: '2026-12-23' },
    );
    const periodRes = await getInsightsPeriod(db, { period: 'this_week' }, { today: '2026-12-23' });

    // 1. 同一任务两段共 60m、专注 40m 只列一次，暂停 8m 已剔除
    const dedupRows = res.tasks.filter((t) => t.task_id === 't-dedup');
    expect(dedupRows).toHaveLength(1);
    const dedup = dedupRows[0]!;
    expect(dedup.planned_minutes).toBe(60);
    expect(dedup.planned_segments_count).toBe(2);
    expect(dedup.planned_segments).toHaveLength(2);
    expect(dedup.focus_minutes).toBe(40);
    expect(dedup.pause_minutes).toBe(8);
    expect(dedup.untimed).toBe(false);
    expect(dedup.variance_minutes).toBe(-20);
    expect(dedup.saved_minutes).toBe(20);
    expect(dedup.is_ai_delegated).toBe(false); // 不可访问委派不暴露标记

    // 2. 跨日拆分（东八区 12-22 20m + 12-23 15m）
    const cross = res.tasks.find((t) => t.task_id === 't-cross')!;
    expect(cross.focus_minutes).toBe(35);
    expect(cross.cross_midnight_split).toBe(true);
    expect(cross.cross_midnight_allocations).toEqual([
      { session_id: 'fs-cross', date: '2026-12-22', minutes: 20, in_window: true },
      { session_id: 'fs-cross', date: '2026-12-23', minutes: 15, in_window: true },
    ]);
    const day22 = res.daily_series.find((d) => d.date === '2026-12-22')!;
    const day23 = res.daily_series.find((d) => d.date === '2026-12-23')!;
    expect(day22.focus_minutes_total).toBe(20);
    expect(day22.cross_midnight_focus_minutes).toBe(20);
    expect(day23.focus_minutes_total).toBe(15);
    expect(day23.cross_midnight_focus_minutes).toBe(15);

    // 时段分布与个人总专注严格核账（40m 上午 + 20m 深夜 + 15m 凌晨 = 75m，不含 AI 60m 与暂停 8m）
    const slotMap = new Map(res.focus_slots.slots.map((s) => [s.key, s.minutes]));
    expect(slotMap.get('morning')).toBe(40);
    expect(slotMap.get('late_night')).toBe(20);
    expect(slotMap.get('dawn')).toBe(15);
    expect(res.focus_slots.slot_allocated_minutes).toBe(75);
    expect(res.summary.focus_minutes_total).toBe(75);
    expect(res.summary.pause_excluded_minutes).toBe(8);

    // 3. 未计时不算节省（计划 45m 且已完成，但 abandoned 会话不计入有效专注）
    const untimed = res.tasks.find((t) => t.task_id === 't-untimed')!;
    expect(untimed.planned_minutes).toBe(45);
    expect(untimed.focus_minutes).toBeNull();
    expect(untimed.untimed).toBe(true);
    expect(untimed.variance_minutes).toBeNull();
    expect(untimed.saved_minutes).toBeNull();
    expect(formatTaskVariance(untimed).text).toBe('未计时（不算节省）');

    // 4. 延期与当前积压
    expect(res.backlog.deferred_task_days).toBe(1);
    expect(res.backlog.overdue_count).toBe(1);
    expect(res.backlog.backlog_count).toBe(1);
    expect(res.backlog.items[0]).toMatchObject({
      task_id: 't-backlog',
      overdue_days: 2,
      deferred_count_in_window: 1,
      reason: 'overdue_and_deferred',
    });

    // 5. 隐私隔离：响应 JSON 不含不可访问 AI 记录 ID
    expect(JSON.stringify(res)).not.toContain('ai-secret-44');

    // 6. 与 GET /api/insights/period 完全核账一致
    expect(res.summary.planned_task_minutes).toBe(periodRes.period.facts.planned_task_minutes);
    expect(res.summary.task_focus_minutes).toBe(periodRes.period.facts.task_focus_minutes);
    expect(res.summary.standalone_focus_minutes).toBe(periodRes.period.facts.standalone_focus_minutes);
    expect(res.summary.focus_minutes_total).toBe(periodRes.period.facts.focus_minutes_total);
    expect(res.summary.task_completion_rate).toEqual(periodRes.period.facts.task_completion_rate);
    expect(res.summary.unique_task_completion_rate).toEqual(
      periodRes.period.facts.unique_task_completion_rate,
    );
    expect(res.tasks.length).toBe(res.summary.unique_tasks_planned);
    expect(res.tasks.reduce((sum, t) => sum + (t.planned_minutes ?? 0), 0)).toBe(
      res.summary.planned_task_minutes,
    );
    expect(res.tasks.reduce((sum, t) => sum + (t.focus_minutes ?? 0), 0)).toBe(
      res.summary.task_focus_minutes,
    );
  });

  it('历史不足时禁用对应趋势并明确说明原因（单日 / 长周期不足 14 天 / 无已记录日未知窗口）', async () => {
    const createdAt = '2026-12-25T02:00:00.000Z';
    await seedTable(db, 'daily_plans', [
      {
        date: '2026-12-25',
        work_start: '09:00',
        work_end: '18:00',
        focus_task_ids: JSON.stringify([]),
        skipped_at: null,
        created_at: createdAt,
        updated_at: createdAt,
      },
    ]);

    // 场景 A：仅 1 个已记录日 → 禁用每日趋势 & 禁用环比
    const singleDay = await getInsightsTimeExecution(
      db,
      { period: 'custom', start: '2026-12-25', end: '2026-12-25' },
      { today: '2026-12-25' },
    );
    expect(singleDay.trend.daily_trend_enabled).toBe(false);
    expect(singleDay.trend.daily_trend_disabled_reason).toContain('不足 2 天');
    expect(singleDay.trend.comparison_enabled).toBe(false);
    expect(singleDay.trend.deltas).toBeNull();
    expect(singleDay.trend.comparison_disabled_summary).toContain('已禁用环比趋势');
    expect(singleDay.summary.task_completion_rate.value).toBeNull();
    expect(singleDay.summary.task_completion_rate.null_reason).toBe('zero_denominator');

    // 场景 B：近 30 天仅 1 天有记录 → 禁用长周期趋势与环比
    const last30 = await getInsightsTimeExecution(
      db,
      { period: 'last_30d' },
      { today: '2026-12-25' },
    );
    expect(last30.trend.long_range_trend_required).toBe(true);
    expect(last30.trend.long_range_trend_enabled).toBe(false);
    expect(last30.trend.long_range_trend_disabled_reason).toContain('14 个已记录日');
    expect(last30.trend.comparison_enabled).toBe(false);
    expect(last30.coverage_explanation.before_coverage_days.length).toBe(29);

    // 场景 C：完全早于覆盖起点（无已记录日）→ 未知语义，严禁输出 0 / 0%
    const unknown = await getInsightsTimeExecution(
      db,
      { period: 'custom', start: '2026-12-01', end: '2026-12-07' },
      { today: '2026-12-25' },
    );
    expect(unknown.summary.unknown_reason).toBe('no_recorded_days');
    expect(unknown.summary.planned_task_minutes).toBeNull();
    expect(unknown.summary.focus_minutes_total).toBeNull();
    expect(unknown.summary.pause_excluded_minutes).toBeNull();
    expect(unknown.summary.task_completion_rate.null_reason).toBe('no_recorded_days');
    expect(unknown.focus_slots.unknown_reason).toBe('no_recorded_days');
    expect(unknown.focus_slots.total_minutes).toBeNull();
    expect(unknown.focus_slots.slots.every((s) => s.minutes === null)).toBe(true);
    expect(unknown.tasks).toEqual([]);
    expect(unknown.trend.daily_trend_enabled).toBe(false);
    expect(unknown.trend.comparison_enabled).toBe(false);
  });

  it('使用 ARIE-42 cross_year 固定测试数据时与 /api/insights/period 完全对齐', async () => {
    const scenario = queryFixture.scenarios.cross_year;
    await seedScenario(db, scenario);

    for (const query of [
      { period: 'this_week' as const },
      { period: 'last_7d' as const },
      { period: 'last_30d' as const },
      { period: 'custom' as const, start: '2024-12-01', end: '2024-12-07' },
      { period: 'custom' as const, start: '2024-12-16', end: '2024-12-16' },
    ]) {
      const pRes = await getInsightsPeriod(db, query, { today: scenario.today });
      const tRes = await getInsightsTimeExecution(db, query, { today: scenario.today });

      expect(tRes.summary.recorded_days).toBe(pRes.period.facts.recorded_days);
      expect(tRes.summary.unknown_reason).toBe(pRes.period.facts.unknown_reason);
      expect(tRes.summary.planned_task_minutes).toBe(pRes.period.facts.planned_task_minutes);
      expect(tRes.summary.task_focus_minutes).toBe(pRes.period.facts.task_focus_minutes);
      expect(tRes.summary.standalone_focus_minutes).toBe(pRes.period.facts.standalone_focus_minutes);
      expect(tRes.summary.focus_minutes_total).toBe(pRes.period.facts.focus_minutes_total);
      expect(tRes.summary.focus_ratio).toEqual(pRes.period.facts.focus_ratio);
      expect(tRes.summary.task_completion_rate).toEqual(pRes.period.facts.task_completion_rate);
      expect(tRes.summary.unique_task_completion_rate).toEqual(
        pRes.period.facts.unique_task_completion_rate,
      );
      expect(tRes.summary.time_recorded_rate).toEqual(pRes.period.facts.time_recorded_rate);
      expect(tRes.summary.deferred_task_days).toBe(pRes.period.facts.deferred_task_days);
      expect(tRes.summary.cancelled_task_days).toBe(pRes.period.facts.cancelled_task_days);
      expect(tRes.trend.comparison_enabled).toBe(pRes.period.comparison.eligible);

      // 不泄露不可访问 AI ID
      const serialized = JSON.stringify(tRes);
      expect(serialized).not.toContain('a3-secret');
      expect(serialized).not.toContain('a6-secret');
      expect(serialized).not.toContain('fb-secret');

      if (tRes.summary.unknown_reason === null) {
        expect(tRes.tasks.length).toBe(tRes.summary.unique_tasks_planned);
        // 含 2024-12-31 精简快照（未存单任务分钟拆分）时任务明细仅汇总可归因项；不含精简快照日时严格相等
        const includesCompactSnapshot = tRes.period.coverage.recorded_days.includes('2024-12-31');
        if (!includesCompactSnapshot) {
          expect(tRes.tasks.reduce((s, item) => s + (item.planned_minutes ?? 0), 0)).toBe(
            tRes.summary.planned_task_minutes,
          );
          expect(tRes.tasks.reduce((s, item) => s + (item.focus_minutes ?? 0), 0)).toBe(
            tRes.summary.task_focus_minutes,
          );
        }
      }
    }
  });

  it('HTTP 接口 GET /api/insights/time-execution 参数校验与响应结构', async () => {
    const okRes = await app.inject({
      method: 'GET',
      url: '/api/insights/time-execution?period=this_week',
    });
    expect(okRes.statusCode).toBe(200);
    const okBody = okRes.json() as { data: { period: { key: string }; summary: { unknown_reason: string | null } } };
    expect(okBody.data.period.key).toBe('this_week');
    expect(okBody.data.summary.unknown_reason).toBe('no_recorded_days');

    const badRes = await app.inject({
      method: 'GET',
      url: '/api/insights/time-execution?period=this_week&start=2026-12-01',
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('前端格式化工具与固定样例数据自洽（零分母、未知态、未计时不算节省）', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(95)).toBe('1h 35m');

    expect(
      formatRate({ numerator: 0, denominator: 0, value: null, unit: 'percent', null_reason: 'zero_denominator' }),
    ).toEqual({ text: '—', hint: '无分母（不显示 0%）', isNull: true });
    expect(
      formatRate({ numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }),
    ).toEqual({ text: '—', hint: '暂无已记录数据', isNull: true });
    expect(formatRate({ numerator: 0, denominator: 3, value: 0, unit: 'percent' })).toEqual({
      text: '0%',
      hint: '0 / 3',
      isNull: false,
    });

    // 核验前端标准固定样例：同一任务 60m/40m 去重、未计时不算节省、时段总和对齐
    const std = TIME_EXECUTION_FIXTURES.standard;
    expect(std.summary.untimed_tasks).toBe(3);
    expect(std.summary.untimed_planned_tasks).toBe(2);
    expect(std.coverage_explanation.untimed_tasks).toBe(3);
    expect(std.tasks.filter((t) => t.untimed)).toHaveLength(3);
    const mergeTask = std.tasks.find((t) => t.task_id === 'task-merge-60-40')!;
    expect(mergeTask.planned_minutes).toBe(60);
    expect(mergeTask.planned_segments_count).toBe(2);
    expect(mergeTask.focus_minutes).toBe(40);
    expect(mergeTask.pause_minutes).toBe(8);
    expect(formatTaskVariance(mergeTask).text).toBe('节省 20m');

    const untimedTask = std.tasks.find((t) => t.task_id === 'task-untimed-done')!;
    expect(untimedTask.untimed).toBe(true);
    expect(untimedTask.saved_minutes).toBeNull();
    expect(formatTaskVariance(untimedTask).text).toBe('未计时（不算节省）');

    const slotSum = std.focus_slots.slots.reduce((sum, s) => sum + (s.minutes ?? 0), 0);
    expect(slotSum).toBe(std.summary.focus_minutes_total);

    const unk = TIME_EXECUTION_FIXTURES.unknown_window;
    expect(unk.summary.unknown_reason).toBe('no_recorded_days');
    expect(unk.summary.untimed_tasks).toBeNull();
    expect(unk.coverage_explanation.untimed_tasks).toBeNull();
    expect(unk.trend.daily_trend_enabled).toBe(false);
  });

  it('ARIE-50 回归：ARIE-40 样例账本未计时总数（3 项）与有排期/已完成子集（1 项）统一口径且处理零值与缺失', async () => {
    await seedScenario(db, { today: arie40Ledger.meta.today, tables: arie40Ledger.tables });

    // 1. 本周（2026-12-21 ~ 12-25）：覆盖 5/8，未计时共 3 项，有排期或期内已完成子集 1 项
    const week = await getInsightsTimeExecution(
      db,
      { period: 'this_week' },
      { today: '2026-12-25' },
    );
    expect(week.summary.focus_timing_coverage_rate).toEqual({
      numerator: 5,
      denominator: 8,
      value: 62.5,
      unit: 'percent',
    });
    expect(week.tasks).toHaveLength(8);
    expect(week.tasks.filter((t) => t.untimed)).toHaveLength(3);
    expect(week.summary.untimed_tasks).toBe(3);
    expect(week.coverage_explanation.untimed_tasks).toBe(3);
    // 保留原字段语义：untimed_planned_tasks 仅计有排期或期内已完成的子集（T5），tasks_without_time 保持任务日口径（4）
    expect(week.summary.untimed_planned_tasks).toBe(1);
    expect(week.coverage_explanation.untimed_planned_tasks).toBe(1);
    expect(week.summary.tasks_without_time).toBe(4);

    const weekStats = resolveUntimedTasksStats({
      untimedTasks: week.summary.untimed_tasks,
      untimedPlannedTasks: week.summary.untimed_planned_tasks,
      focusTimingCoverageRate: week.summary.focus_timing_coverage_rate,
    });
    expect(weekStats).toEqual({
      isMissing: false,
      isZeroDenominator: false,
      totalUntimed: 3,
      plannedOrCompletedUntimed: 1,
    });
    expect(formatUntimedTasksSummary(weekStats)).toBe(
      '未计时 3 项，其中有排期或期内已完成 1 项',
    );
    expect(formatUntimedTasksCoverageGap(weekStats)).toBe(
      '未计时任务共 3 项（其中有排期或期内已完成 1 项，均未计入节省时长）',
    );

    // 2. 零分母窗口（12-15 ~ 12-17：有记录但无任务）→ 不误展示 0 项未计时缺口
    const zeroDenom = await getInsightsTimeExecution(
      db,
      { period: 'custom', start: '2026-12-15', end: '2026-12-17' },
      { today: '2026-12-25' },
    );
    expect(zeroDenom.summary.focus_timing_coverage_rate.null_reason).toBe('zero_denominator');
    expect(zeroDenom.summary.untimed_tasks).toBe(0);
    expect(zeroDenom.summary.untimed_planned_tasks).toBe(0);
    const zeroDenomStats = resolveUntimedTasksStats({
      untimedTasks: zeroDenom.summary.untimed_tasks,
      untimedPlannedTasks: zeroDenom.summary.untimed_planned_tasks,
      focusTimingCoverageRate: zeroDenom.summary.focus_timing_coverage_rate,
    });
    expect(formatUntimedTasksSummary(zeroDenomStats)).toBeNull();
    expect(formatUntimedTasksCoverageGap(zeroDenomStats)).toBeNull();

    // 3. 缺失 / 无已记录日窗口（12-01 ~ 12-07）→ 严格为 null，不得按 0 展示
    const missing = await getInsightsTimeExecution(
      db,
      { period: 'custom', start: '2026-12-01', end: '2026-12-07' },
      { today: '2026-12-25' },
    );
    expect(missing.summary.untimed_tasks).toBeNull();
    expect(missing.summary.untimed_planned_tasks).toBeNull();
    expect(missing.coverage_explanation.untimed_tasks).toBeNull();
    expect(missing.coverage_explanation.untimed_planned_tasks).toBeNull();
    const missingStats = resolveUntimedTasksStats({
      untimedTasks: missing.summary.untimed_tasks,
      untimedPlannedTasks: missing.summary.untimed_planned_tasks,
      focusTimingCoverageRate: missing.summary.focus_timing_coverage_rate,
    });
    expect(missingStats.isMissing).toBe(true);
    expect(formatUntimedTasksSummary(missingStats)).toBeNull();
    expect(formatUntimedTasksCoverageGap(missingStats)).toBeNull();

    // 4. 全部已计时（零值，如 12-18 仅 T9 且有 45m 专注）→ 明确显示「未计时 0 项」，底部无缺口提示
    const allTimed = await getInsightsTimeExecution(
      db,
      { period: 'custom', start: '2026-12-18', end: '2026-12-18' },
      { today: '2026-12-25' },
    );
    expect(allTimed.summary.focus_timing_coverage_rate).toEqual({
      numerator: 1,
      denominator: 1,
      value: 100,
      unit: 'percent',
    });
    expect(allTimed.summary.untimed_tasks).toBe(0);
    expect(allTimed.summary.untimed_planned_tasks).toBe(0);
    const allTimedStats = resolveUntimedTasksStats({
      untimedTasks: allTimed.summary.untimed_tasks,
      untimedPlannedTasks: allTimed.summary.untimed_planned_tasks,
      focusTimingCoverageRate: allTimed.summary.focus_timing_coverage_rate,
    });
    expect(formatUntimedTasksSummary(allTimedStats)).toBe('未计时 0 项');
    expect(formatUntimedTasksCoverageGap(allTimedStats)).toBeNull();
  });
});
