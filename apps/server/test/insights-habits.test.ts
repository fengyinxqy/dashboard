import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db';
import { listHabitsWithStats } from '../src/services/habits';
import { getInsightsPeriod } from '../src/services/insights/compute';
import {
  computeHabitInsights,
  enumerateDatesUtc,
  weekdayOfUtc,
} from '../../web/src/modules/insights/habits/engine';
import {
  HABIT_ACCEPTANCE_FIXTURE,
  HABIT_ACCEPTANCE_OPTIONS,
  HABIT_FIXTURE_TODAY,
  HABIT_QUOTA_LEDGER_FIXTURE,
  buildQuotaLedgerOptions,
} from '../../web/src/modules/insights/habits/fixtures';
import type { HabitInsightInput, HabitInsightItem, Weekday } from '../../web/src/modules/insights/habits/types';

function getItem(items: HabitInsightItem[], id: string): HabitInsightItem {
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error(`habit item not found: ${id}`);
  return found;
}

/** 独立复算校验：验证每个习惯的当前/历史连续区间与整体汇总均与明细完全一致 */
function assertRecomputable(
  habits: readonly HabitInsightInput[],
  result: ReturnType<typeof computeHabitInsights>,
): void {
  const inputById = new Map(habits.map((h) => [h.id, h]));

  // 1. 整体完成率可由活跃习惯分子/分母直接求和复算
  const activeItems = result.items.filter((item) => !item.archived);
  expect(result.summary.active_habits_count).toBe(activeItems.length);
  expect(result.summary.archived_habits_count).toBe(result.items.length - activeItems.length);

  if (!result.meta.has_recorded_days) {
    expect(result.summary.overall_rate.value).toBeNull();
    expect(result.summary.overall_rate.null_reason).toBe('no_recorded_days');
  } else {
    const sumDone = activeItems.reduce((acc, item) => acc + (item.done_in_window ?? 0), 0);
    const sumDue = activeItems.reduce((acc, item) => acc + (item.due_in_window ?? 0), 0);
    expect(result.summary.overall_rate.numerator).toBe(sumDone);
    expect(result.summary.overall_rate.denominator).toBe(sumDue);
    if (sumDue === 0) {
      expect(result.summary.overall_rate.value).toBeNull();
      expect(result.summary.overall_rate.null_reason).toBe('no_due_days');
    } else {
      const expectedPct = Math.round(((sumDone / sumDue) * 100 + Number.EPSILON) * 10) / 10;
      expect(result.summary.overall_rate.value).toBe(expectedPct);
    }
  }

  // 2. 每个习惯的当前连续与历史最长连续区间均可由去重后打卡集合逐日复算
  for (const item of result.items) {
    const raw = inputById.get(item.id)!;
    const uniqueCheckins = new Set(raw.checkins.filter((d) => d <= result.meta.today));

    expect(item.streak.current).toBe(item.streak.current_dates.length);
    expect(item.streak.longest).toBe(item.streak.longest_dates.length);
    expect(item.streak.longest).toBeGreaterThanOrEqual(item.streak.current);

    if (item.streak.current > 0) {
      expect(item.streak.current_start).toBe(item.streak.current_dates[0]);
      expect(item.streak.current_end).toBe(item.streak.current_dates[item.streak.current_dates.length - 1]);
    } else {
      expect(item.streak.current_start).toBeNull();
      expect(item.streak.current_end).toBeNull();
    }

    if (item.streak.longest > 0) {
      expect(item.streak.longest_start).toBe(item.streak.longest_dates[0]);
      expect(item.streak.longest_end).toBe(item.streak.longest_dates[item.streak.longest_dates.length - 1]);
    } else {
      expect(item.streak.longest_start).toBeNull();
      expect(item.streak.longest_end).toBeNull();
    }

    for (const date of [...item.streak.current_dates, ...item.streak.longest_dates]) {
      expect(uniqueCheckins.has(date), `${item.id} 连续纪录中的 ${date} 必须在打卡集合中`).toBe(true);
      if (item.mode === 'scheduled_weekdays' && item.scheduled_weekdays) {
        expect(item.scheduled_weekdays.includes(weekdayOfUtc(date))).toBe(true);
      }
    }

    // 3. 审计字段与主统计一致
    if (item.mode === 'scheduled_weekdays' && result.meta.has_recorded_days) {
      expect(item.audit.done_due_dates.length).toBe(item.done_in_window);
      expect(item.audit.settled_due_dates.length).toBe(item.due_in_window);
      expect(item.audit.missed_due_dates.length).toBe(item.missed_in_window);
      expect(item.audit.done_due_dates.length + item.audit.missed_due_dates.length).toBe(
        item.audit.settled_due_dates.length,
      );
    }
  }
}

describe('ARIE-45 习惯达成与连续打卡记录引擎', () => {
  it('本周固定验收样例：完整覆盖每周指定日期、非应打卡日、重复打卡去重、漏签、今日未结束与归档习惯', () => {
    const result = computeHabitInsights(
      HABIT_ACCEPTANCE_FIXTURE,
      { period: 'this_week', calendar_mode: '14d' },
      HABIT_ACCEPTANCE_OPTIONS,
    );

    expect(result.meta.today).toBe(HABIT_FIXTURE_TODAY);
    expect(result.meta.window_start).toBe('2026-12-21');
    expect(result.meta.window_effective_end).toBe('2026-12-25');
    expect(result.meta.window_calendar_end).toBe('2026-12-27');
    expect(result.meta.period_status).toBe('in_progress');
    expect(result.meta.previous_start).toBe('2026-12-14');
    expect(result.meta.previous_end).toBe('2026-12-18');

    // 1. 每日习惯 + 重复打卡去重（12-23 重复 3 条 -> 计 1 次，剔除 2 条）
    const dailyPlan = getItem(result.items, 'h-daily-plan');
    expect(dailyPlan.done_in_window).toBe(5);
    expect(dailyPlan.due_in_window).toBe(5);
    expect(dailyPlan.rate.value).toBe(100);
    expect(dailyPlan.deduped_duplicates_in_window).toBe(2);
    expect(dailyPlan.audit.duplicate_dates).toEqual([
      { date: '2026-12-23', raw_count: 3, deduped_count: 2 },
    ]);
    // 12-16 ~ 12-25 当前连续 10 天；11-28 ~ 12-13 历史最长 16 天
    expect(dailyPlan.streak.current).toBe(10);
    expect(dailyPlan.streak.current_start).toBe('2026-12-16');
    expect(dailyPlan.streak.current_end).toBe('2026-12-25');
    expect(dailyPlan.streak.longest).toBe(16);
    expect(dailyPlan.streak.longest_start).toBe('2026-11-28');
    expect(dailyPlan.streak.longest_end).toBe('2026-12-13');
    // 上周同期 12-14..12-18 完成 3/5 = 60.0% -> 本周 100.0% = +40.0pp
    expect(dailyPlan.stage_progress.status).toBe('improved');
    expect(dailyPlan.stage_progress.delta_pp).toBe(40);
    const dupCell = dailyPlan.calendar.find((c) => c.date === '2026-12-23')!;
    expect(dupCell.state).toBe('done');
    expect(dupCell.raw_checkin_count).toBe(3);
    expect(dupCell.duplicate_deduped).toBe(2);

    // 2. 每周指定日期（一/三/四/六）+ 非应打卡日（二/五/日）+ 周一漏签 + 非应打卡日加练打卡
    const workout = getItem(result.items, 'h-workout');
    expect(workout.done_in_window).toBe(2); // 12-23(三), 12-24(四)
    expect(workout.due_in_window).toBe(3); // 12-21(一 漏签), 12-23(三), 12-24(四)
    expect(workout.missed_in_window).toBe(1);
    expect(workout.rest_done_in_window).toBe(1); // 12-22(二) 加练不计入分母/不虚增完成率
    expect(workout.rate.value).toBe(66.7);
    expect(workout.streak.current).toBe(2);
    expect(workout.streak.current_start).toBe('2026-12-23');
    expect(workout.streak.current_end).toBe('2026-12-24');
    expect(workout.streak.longest).toBe(8);
    expect(workout.streak.longest_start).toBe('2026-12-07');
    expect(workout.streak.longest_end).toBe('2026-12-19');
    expect(workout.stage_progress.status).toBe('declined');
    expect(workout.stage_progress.delta_pp).toBe(-33.3);
    expect(workout.calendar.find((c) => c.date === '2026-12-21')?.state).toBe('missed');
    expect(workout.calendar.find((c) => c.date === '2026-12-22')?.state).toBe('rest_done');
    expect(workout.calendar.find((c) => c.date === '2026-12-25')?.state).toBe('rest');
    expect(workout.calendar.find((c) => c.date === '2026-12-26')?.state).toBe('future');

    // 3. 工作日习惯 + 今日未结束（12-25 周五尚未打卡 -> pending_today，不计漏签、不中断连续 9 次）
    const review = getItem(result.items, 'h-evening-review');
    expect(review.done_in_window).toBe(4);
    expect(review.due_in_window).toBe(4);
    expect(review.missed_in_window).toBe(0);
    expect(review.pending_today_in_window).toBe(1);
    expect(review.rate.value).toBe(100);
    expect(review.streak.today_pending).toBe(true);
    expect(review.streak.current).toBe(9);
    expect(review.streak.current_start).toBe('2026-12-14');
    expect(review.streak.current_end).toBe('2026-12-24');
    expect(review.streak.longest).toBe(9);
    expect(review.calendar.find((c) => c.date === '2026-12-25')?.state).toBe('pending_today');

    // 4. 仅周日活跃习惯：本周（周一至周五）无应打卡日 -> 不显示虚假 0% 或 100%
    const sunday = getItem(result.items, 'h-sunday-reading');
    expect(sunday.done_in_window).toBe(0);
    expect(sunday.due_in_window).toBe(0);
    expect(sunday.rate.value).toBeNull();
    expect(sunday.rate.null_reason).toBe('no_due_days');
    expect(sunday.streak.current).toBe(3); // 12-06, 12-13, 12-20 连续 3 个周日
    expect(sunday.stage_progress.status).toBe('unavailable');

    // 5. 已归档习惯（2026-12-18 归档）：不计入当期分母，保留历史最长纪录 5 次与日历历史打卡
    const archived = getItem(result.items, 'h-archived-podcast');
    expect(archived.archived).toBe(true);
    expect(archived.done_in_window).toBe(0);
    expect(archived.due_in_window).toBe(0);
    expect(archived.rate.value).toBeNull();
    expect(archived.rate.null_reason).toBe('no_due_days');
    expect(archived.streak.current).toBe(0);
    expect(archived.streak.longest).toBe(5);
    expect(archived.streak.longest_start).toBe('2026-12-03');
    expect(archived.streak.longest_end).toBe('2026-12-17');
    expect(archived.calendar.find((c) => c.date === '2026-12-17')?.state).toBe('done');
    expect(archived.calendar.find((c) => c.date === '2026-12-21')?.state).toBe('archived_inactive');

    // 整体汇总：活跃习惯合计 (5 + 2 + 4 + 0) / (5 + 3 + 4 + 0) = 11 / 12 = 91.7%
    // 上周同期活跃合计 (3 + 3 + 5 + 0) / (5 + 3 + 5 + 0) = 11 / 13 = 84.6% -> +7.1pp
    expect(result.summary.overall_rate.numerator).toBe(11);
    expect(result.summary.overall_rate.denominator).toBe(12);
    expect(result.summary.overall_rate.value).toBe(91.7);
    expect(result.summary.stage_progress.status).toBe('improved');
    expect(result.summary.stage_progress.delta_pp).toBe(7.1);
    expect(result.summary.pending_today_count).toBe(1);
    expect(result.summary.deduped_duplicates_in_window).toBe(2);

    assertRecomputable(HABIT_ACCEPTANCE_FIXTURE, result);
  });

  it('切换近 7 天窗口：仅周日习惯自动纳入 12-20 应打卡日并正确计算 100%', () => {
    const result = computeHabitInsights(
      HABIT_ACCEPTANCE_FIXTURE,
      { period: 'last_7d', calendar_mode: 'period' },
      HABIT_ACCEPTANCE_OPTIONS,
    );

    const sunday = getItem(result.items, 'h-sunday-reading');
    expect(sunday.done_in_window).toBe(1);
    expect(sunday.due_in_window).toBe(1);
    expect(sunday.rate.value).toBe(100);
    expect(sunday.stage_progress.status).toBe('flat'); // 上 7 天 12-12..12-18 含 12-13 同样 1/1 = 100%

    assertRecomputable(HABIT_ACCEPTANCE_FIXTURE, result);
  });

  it('归档前历史自定义区间：已归档习惯在归档前仍可回看并准确复算当时完成率', () => {
    const result = computeHabitInsights(
      HABIT_ACCEPTANCE_FIXTURE,
      { period: 'custom', start: '2026-12-07', end: '2026-12-17', calendar_mode: 'period' },
      HABIT_ACCEPTANCE_OPTIONS,
    );

    const archived = getItem(result.items, 'h-archived-podcast');
    // 12-07(一), 12-10(四), 12-14(一), 12-17(四) 全部在 12-18 归档前且已打卡
    expect(archived.done_in_window).toBe(4);
    expect(archived.due_in_window).toBe(4);
    expect(archived.rate.value).toBe(100);
    // 即使在历史区间，已归档习惯也不计入活跃总体汇总分母
    assertRecomputable(HABIT_ACCEPTANCE_FIXTURE, result);
  });

  it('今日为本区间唯一应打卡日且尚未结束：不显示虚假 0%，并保持连续纪录不断档', () => {
    const habits: HabitInsightInput[] = [
      {
        id: 'h-monday',
        name: '周一复盘启动',
        target_days_per_week: 1,
        scheduled_weekdays: [1] as Weekday[],
        archived: false,
        created_at: '2026-12-01T00:00:00.000Z',
        checkins: ['2026-12-07', '2026-12-14'], // 连续 2 个周一；今天 2026-12-21 周一尚未打卡
      },
    ];

    const result = computeHabitInsights(
      habits,
      { period: 'this_week' },
      { today: '2026-12-21', coverage_start: '2026-12-01' },
    );

    const item = getItem(result.items, 'h-monday');
    expect(item.due_in_window).toBe(0);
    expect(item.pending_today_in_window).toBe(1);
    expect(item.missed_in_window).toBe(0);
    expect(item.rate.value).toBeNull();
    expect(item.rate.null_reason).toBe('no_due_days');
    expect(item.streak.current).toBe(2);
    expect(item.streak.today_pending).toBe(true);
    expect(result.summary.overall_rate.value).toBeNull();
    expect(result.summary.overall_rate.null_reason).toBe('no_due_days');
  });

  it('无已记录日窗口（早于覆盖起点）：返回未知 null 而非 0 或 0%，并禁用阶段对比', () => {
    const result = computeHabitInsights(
      HABIT_ACCEPTANCE_FIXTURE,
      { period: 'custom', start: '2026-11-01', end: '2026-11-07' },
      HABIT_ACCEPTANCE_OPTIONS,
    );

    expect(result.meta.has_recorded_days).toBe(false);
    expect(result.summary.overall_rate).toEqual({
      numerator: null,
      denominator: null,
      value: null,
      unit: 'percent',
      null_reason: 'no_recorded_days',
    });
    expect(result.summary.stage_progress.status).toBe('unavailable');
    for (const item of result.items) {
      expect(item.rate.value).toBeNull();
      expect(item.rate.null_reason).toBe('no_recorded_days');
      expect(item.done_in_window).toBeNull();
      expect(item.due_in_window).toBeNull();
    }
  });

  it('每周目标配额模式（兼容现有真实库 G5）：与 ARIE-40/42 sample-ledger habit_quota 完全一致', () => {
    const options = buildQuotaLedgerOptions();

    const thisWeek = computeHabitInsights(
      HABIT_QUOTA_LEDGER_FIXTURE,
      { period: 'this_week' },
      options,
    );
    // ARIE-40 字典 3.3：H1 5/5 + H2 3/3 + H4 1/2 = 9/10 = 90.0%，H3 已归档排除
    expect(thisWeek.summary.overall_rate.numerator).toBe(9);
    expect(thisWeek.summary.overall_rate.denominator).toBe(10);
    expect(thisWeek.summary.overall_rate.value).toBe(90);
    expect(thisWeek.schema_notices.length).toBeGreaterThanOrEqual(2);

    const h1 = getItem(thisWeek.items, 'H1');
    expect(h1.mode).toBe('weekly_quota');
    expect(h1.streak.current).toBe(5);
    expect(h1.streak.longest).toBe(5);
    expect(h1.streak.weekly_quota_current).toBe(1);
    expect(h1.streak.weekly_quota_longest).toBe(1);

    const h3 = getItem(thisWeek.items, 'H3');
    expect(h3.archived).toBe(true);
    expect(h3.rate.value).toBeNull();
    expect(h3.rate.null_reason).toBe('archived_excluded');
    expect(h3.streak.current).toBe(0);
    expect(h3.streak.longest).toBe(1); // 12-15、12-17 非连续自然日，历史最长 1 天

    // last_7d（12-19..12-25，12-19 unrecorded）：ARIE-40 字典 3.3 -> 9/12 = 75.0%
    const last7d = computeHabitInsights(
      HABIT_QUOTA_LEDGER_FIXTURE,
      { period: 'last_7d' },
      { ...options, comparison_eligible: false, comparison_block_reason: '当前区间含未记录日，不比较' },
    );
    expect(last7d.summary.overall_rate.numerator).toBe(9);
    expect(last7d.summary.overall_rate.denominator).toBe(12);
    expect(last7d.summary.overall_rate.value).toBe(75);
    expect(last7d.summary.stage_progress.status).toBe('unavailable');

    assertRecomputable(HABIT_QUOTA_LEDGER_FIXTURE, thisWeek);
    assertRecomputable(HABIT_QUOTA_LEDGER_FIXTURE, last7d);
  });

  it('闰日（2024-02-29 周四）与未来打卡过滤：日期、星期与连续纪录准确无漂移', () => {
    const habits: HabitInsightInput[] = [
      {
        id: 'h-leap',
        name: '周二/周四代码复盘',
        target_days_per_week: 2,
        scheduled_weekdays: [2, 4] as Weekday[],
        archived: false,
        created_at: '2024-02-20T00:00:00.000Z',
        // 含一条非法未来打卡 2024-03-05，引擎必须忽略
        checkins: ['2024-02-20', '2024-02-22', '2024-02-27', '2024-02-29', '2024-03-05'],
      },
    ];

    const result = computeHabitInsights(
      habits,
      { period: 'custom', start: '2024-02-26', end: '2024-03-01', calendar_mode: 'period' },
      { today: '2024-03-01', coverage_start: '2024-02-20' },
    );

    const leap = getItem(result.items, 'h-leap');
    expect(weekdayOfUtc('2024-02-29')).toBe(4);
    expect(leap.done_in_window).toBe(2);
    expect(leap.due_in_window).toBe(2);
    expect(leap.rate.value).toBe(100);
    expect(leap.streak.current).toBe(4);
    expect(leap.streak.current_dates).toEqual([
      '2024-02-20',
      '2024-02-22',
      '2024-02-27',
      '2024-02-29',
    ]);
    const leapCell = leap.calendar.find((c) => c.date === '2024-02-29')!;
    expect(leapCell.state).toBe('done');
    expect(leapCell.weekday_label).toBe('周四');
    // 确认未来日期未污染记录
    expect(enumerateDatesUtc(leap.calendar_start, leap.calendar_end).length % 7).toBe(0);

    assertRecomputable(habits, result);
  });

  describe('与 ARIE-42 后端统计查询接口（SQLite 实库）口径一致', () => {
    let tmpDir: string | null = null;
    let db: Db | null = null;

    afterEach(async () => {
      if (db) {
        await db.close();
        db = null;
      }
      if (tmpDir) {
        rmSync(tmpDir, { recursive: true, force: true });
        tmpDir = null;
      }
    });

    it('cross_year 场景下 /api/habits + /api/insights/period 计算结果与后端 habit_quota 逐项一致', async () => {
      tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-arie45-'));
      db = await openDb(path.join(tmpDir, 'test.db'));

      const rawFixture = JSON.parse(
        readFileSync(new URL('./fixtures/insights-query-fixture.json', import.meta.url), 'utf8'),
      ) as {
        scenarios: {
          cross_year: {
            today: string;
            tables: Record<string, Record<string, unknown>[]>;
          };
        };
      };
      const scenario = rawFixture.scenarios.cross_year;
      const insertOrder = [
        'tasks',
        'events',
        'habits',
        'habit_checkins',
        'focus_sessions',
        'daily_plans',
        'daily_task_snapshots',
        'daily_plan_carryovers',
        'daily_reviews',
        'schedule_suggestions',
        'ai_delegations',
        'ai_delegation_feedback',
      ];
      for (const table of insertOrder) {
        for (const row of scenario.tables[table] ?? []) {
          const cols = Object.keys(row);
          const placeholders = cols.map(() => '?').join(', ');
          await db
            .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`)
            .run(
              ...cols.map((col) => {
                const value = row[col];
                if (value === undefined || value === null) return null;
                if (typeof value === 'boolean') return value ? 1 : 0;
                if (typeof value === 'object') return JSON.stringify(value);
                return value as string | number;
              }),
            );
        }
      }

      const periodRes = await getInsightsPeriod(
        db,
        { period: 'this_week' },
        { today: scenario.today },
      );
      const apiHabits = await listHabitsWithStats(db, {
        from: '2024-01-01',
        to: scenario.today,
        includeArchived: true,
        today: scenario.today,
      });

      const mergedDayStates = {
        ...(periodRes.period.comparison.previous?.coverage.day_states ?? {}),
        ...periodRes.period.coverage.day_states,
      };
      const habitInsights = computeHabitInsights(
        apiHabits.map((h) => ({
          id: h.id,
          name: h.name,
          icon: h.icon,
          color: h.color,
          target_days_per_week: h.target_days_per_week,
          scheduled_weekdays: null,
          archived: h.archived,
          archived_at: null,
          created_at: h.created_at,
          sort_order: h.sort_order,
          checkins: h.checkins,
        })),
        { period: 'this_week', calendar_mode: '14d' },
        {
          today: periodRes.meta.today,
          offset_minutes: periodRes.meta.offset_minutes,
          coverage_start: periodRes.coverage_start,
          day_states: mergedDayStates,
          comparison_eligible: periodRes.period.comparison.eligible,
        },
      );

      // 与 ARIE-42 getInsightsPeriod 的 habit_quota 与 habit_quota_rate 环比严格一致
      expect(habitInsights.summary.overall_rate.numerator).toBe(
        periodRes.period.facts.habit_quota.done,
      );
      expect(habitInsights.summary.overall_rate.denominator).toBe(
        periodRes.period.facts.habit_quota.expected,
      );
      expect(habitInsights.summary.overall_rate.value).toBe(
        periodRes.period.facts.habit_quota.rate.value,
      );
      expect(habitInsights.summary.stage_progress.delta_pp).toBe(
        periodRes.period.comparison.deltas?.habit_quota_rate.delta,
      );
      expect(habitInsights.summary.unique_checkins_in_window).toBe(
        periodRes.period.facts.habit_checkins,
      );
    });
  });
});
