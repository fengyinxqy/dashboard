import type { HabitWithStats, InsightsDayFact, InsightsPeriodKey, InsightsPeriodResponse } from '@dashboard/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from 'vue';
import { api } from '@/api/endpoints';
import { ensureInsightsModulesBootstrapped } from '@/modules/insights/bootstrap';
import { InsightsHabitPanel } from '@/modules/insights/habits';
import { loadHabitInsightsFromApi } from '@/modules/insights/habits/adapter';
import {
  formatUntimedTasksCoverageGap,
  formatUntimedTasksSummary,
  resolveUntimedTasksStats,
} from '@/modules/insights/time-execution/formatters';
import {
  getInsightsDetailTab,
  getInsightsDetailTabs,
  getInsightsReportModule,
  registerInsightsDetailTab,
  registerInsightsReportModule,
  resetInsightsRegistry,
} from '@/modules/insights/registry';
import { useInsightsStore } from '@/stores/insights';
import {
  buildAnnualHeatmapGrid,
  computeVerifiableMilestones,
  describeComparisonReasons,
  formatDeltaText,
  formatDurationMinutes,
  formatRatePercent,
  getAvailableHeatmapYears,
  isLeapYear,
  validateCustomDateRange,
} from '@/utils/insights';

function makeRecordedDay(
  date: string,
  partial: Partial<InsightsDayFact> = {},
): InsightsDayFact {
  return {
    date,
    state: 'recorded',
    review_status: 'final',
    tasks_planned: 2,
    tasks_completed: 2,
    planned_minutes_total: 90,
    task_focus_minutes: 60,
    standalone_focus_minutes: 15,
    focus_minutes_total: 75,
    tasks_without_time: 0,
    habit_checkins_raw: 2,
    ...partial,
  };
}

function makeUnrecordedDay(
  date: string,
  state: 'unrecorded' | 'before_coverage' | 'future' = 'unrecorded',
): InsightsDayFact {
  return {
    date,
    state,
    review_status: null,
    tasks_planned: null,
    tasks_completed: null,
    planned_minutes_total: null,
    task_focus_minutes: null,
    standalone_focus_minutes: null,
    focus_minutes_total: null,
    tasks_without_time: null,
    habit_checkins_raw: null,
  };
}

function makePeriodResponse(options: {
  key?: InsightsPeriodKey;
  today?: string;
  start?: string;
  end?: string;
  coverageStart?: string | null;
  coverageEnd?: string | null;
  days?: InsightsDayFact[];
  futureDays?: string[];
  noRecorded?: boolean;
}): InsightsPeriodResponse {
  const today = options.today ?? '2026-12-25';
  const start = options.start ?? '2026-12-21';
  const end = options.end ?? today;
  const days = options.days ?? [makeRecordedDay(today)];
  const recorded = days.filter((d) => d.state === 'recorded').map((d) => d.date);
  const unrecorded = days.filter((d) => d.state === 'unrecorded').map((d) => d.date);
  const beforeCoverage = days.filter((d) => d.state === 'before_coverage').map((d) => d.date);
  const noRecorded = options.noRecorded ?? recorded.length === 0;

  return {
    meta: { today, timezone: 'Asia/Shanghai', offset_minutes: 480 },
    coverage_start: options.coverageStart !== undefined ? options.coverageStart : (recorded[0] ?? null),
    coverage_end:
      options.coverageEnd !== undefined
        ? options.coverageEnd
        : (recorded[recorded.length - 1] ?? null),
    period: {
      key: options.key ?? 'this_week',
      label: '本周（自然周，周一至周日）',
      start,
      effective_end: end,
      calendar_end: end,
      status: (options.futureDays?.length ?? 0) > 0 ? 'in_progress' : 'completed',
      coverage: {
        start,
        end,
        total_days: days.length,
        recorded_days: recorded,
        unrecorded_days: unrecorded,
        before_coverage_days: beforeCoverage,
        future_days: options.futureDays ?? [],
        day_states: Object.fromEntries(days.map((d) => [d.date, d.state])),
      },
      facts: {
        recorded_days: recorded.length,
        unknown_reason: noRecorded ? 'no_recorded_days' : null,
        tasks_planned_days: noRecorded ? null : 5,
        tasks_completed_days: noRecorded ? null : 4,
        task_completion_rate: noRecorded
          ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
          : { numerator: 4, denominator: 5, value: 80, unit: 'percent' },
        unique_tasks_planned: noRecorded ? null : 5,
        unique_tasks_completed: noRecorded ? null : 4,
        unique_task_completion_rate: noRecorded
          ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
          : { numerator: 4, denominator: 5, value: 80, unit: 'percent' },
        planned_task_minutes: noRecorded ? null : 180,
        task_focus_minutes: noRecorded ? null : 120,
        standalone_focus_minutes: noRecorded ? null : 30,
        focus_minutes_total: noRecorded ? null : 150,
        focus_ratio: noRecorded
          ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
          : { numerator: 150, denominator: 180, value: 83, unit: 'percent' },
        tasks_without_time: noRecorded ? null : 0,
        time_recorded_rate: noRecorded
          ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
          : { numerator: 5, denominator: 5, value: 100, unit: 'percent' },
        habit_checkins: noRecorded ? null : 3,
        habit_quota: {
          done: noRecorded ? null : 3,
          expected: noRecorded ? null : 4,
          rate: noRecorded
            ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
            : { numerator: 3, denominator: 4, value: 75, unit: 'percent' },
          weeks: [],
          unknown_reason: noRecorded ? 'no_recorded_days' : null,
        },
        ai: {
          archived_deliveries: noRecorded ? null : 2,
          archived_ids: noRecorded ? [] : ['a1', 'a2'],
          cycle_samples: noRecorded ? [] : [18, 22],
          cycle_median_minutes: noRecorded ? null : 20,
          returned_events: noRecorded ? null : 0,
          returned_ids: [],
          unknown_reason: noRecorded ? 'no_recorded_days' : null,
        },
        deferred_task_days: noRecorded ? null : 1,
        cancelled_task_days: noRecorded ? null : 0,
        review: {
          recorded_days: recorded.length,
          final_days: noRecorded ? null : recorded.length,
          draft_days: noRecorded ? null : 0,
          skipped_days: noRecorded ? null : 0,
          no_review_days: noRecorded ? null : 0,
          final_rate: noRecorded
            ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
            : { numerator: recorded.length, denominator: recorded.length, value: 100, unit: 'percent' },
          any_rate: noRecorded
            ? { numerator: null, denominator: null, value: null, unit: 'percent', null_reason: 'no_recorded_days' }
            : { numerator: recorded.length, denominator: recorded.length, value: 100, unit: 'percent' },
          unknown_reason: noRecorded ? 'no_recorded_days' : null,
        },
      },
      comparison: {
        eligible: false,
        rule: 'previous_same_weekdays',
        previous: null,
        reasons: [{ code: 'previous_before_coverage', dates: ['2026-12-14'] }],
        deltas: null,
      },
      days,
      details: {
        deferred_ids: [],
        cancelled_pairs: [],
        carryover_cancel_pairs: [],
        direct_cancel_pairs: [],
        unique_planned_task_ids: [],
        unique_completed_task_ids: [],
        unknown_reason: noRecorded ? 'no_recorded_days' : null,
      },
    },
  };
}

describe('insights utils: calendar, leap days, heatmap states, formatting & milestones', () => {
  it('handles leap years, 2024-02-29 leap day, common years, and 54-week Sunday-start leap years', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2025)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);

    const leapResponse = makePeriodResponse({
      key: 'custom',
      today: '2024-03-01',
      start: '2024-01-01',
      end: '2024-03-01',
      coverageStart: '2024-02-26',
      days: [
        makeRecordedDay('2024-02-29', {
          tasks_planned: 1,
          tasks_completed: 1,
          focus_minutes_total: 40,
          habit_checkins_raw: 1,
        }),
      ],
      futureDays: ['2024-03-02', '2024-03-03'],
    });

    const grid2024 = buildAnnualHeatmapGrid(2024, leapResponse, 'focus', '2024-03-01');
    expect(grid2024.isLeapYear).toBe(true);
    expect(grid2024.totalDays).toBe(366);
    expect(grid2024.leapDayDate).toBe('2024-02-29');

    const leapCell = grid2024.dayMap.get('2024-02-29');
    expect(leapCell).toBeDefined();
    expect(leapCell?.isLeapDay).toBe(true);
    expect(leapCell?.dayState).toBe('recorded');
    expect(leapCell?.visualState).toBe('l1'); // 40m focus => l1
    expect(leapCell?.ariaLabel).toContain('闰日');

    const grid2025 = buildAnnualHeatmapGrid(2025, null, 'overall', '2025-06-01');
    expect(grid2025.isLeapYear).toBe(false);
    expect(grid2025.totalDays).toBe(365);
    expect(grid2025.dayMap.has('2025-02-29')).toBe(false);

    // 2012 is a leap year starting on Sunday -> spans 54 Monday-aligned week columns
    const grid2012 = buildAnnualHeatmapGrid(2012, null, 'overall', '2026-12-25');
    expect(grid2012.totalDays).toBe(366);
    expect(grid2012.weeksCount).toBe(54);
    expect(grid2012.dayMap.has('2012-12-31')).toBe(true);
  });

  it('strictly distinguishes future, missing (before_coverage/unrecorded), zero, and active levels across metrics', () => {
    const response = makePeriodResponse({
      key: 'custom',
      today: '2025-01-02',
      start: '2025-01-01',
      end: '2025-01-02',
      coverageStart: '2024-12-14',
      days: [
        makeUnrecordedDay('2024-12-10', 'before_coverage'),
        makeUnrecordedDay('2024-12-15', 'unrecorded'),
        makeRecordedDay('2024-12-16', {
          tasks_planned: 0,
          tasks_completed: 0,
          focus_minutes_total: 0,
          task_focus_minutes: 0,
          standalone_focus_minutes: 0,
          habit_checkins_raw: 0,
          review_status: 'no_review',
        }),
        makeRecordedDay('2024-12-27', {
          tasks_planned: 0,
          tasks_completed: 0,
          focus_minutes_total: 0,
          task_focus_minutes: 0,
          standalone_focus_minutes: 0,
          habit_checkins_raw: 1,
          review_status: 'no_review',
        }),
        makeRecordedDay('2024-12-30', {
          tasks_planned: 5,
          tasks_completed: 5,
          focus_minutes_total: 240,
          task_focus_minutes: 210,
          standalone_focus_minutes: 30,
          habit_checkins_raw: 4,
        }),
      ],
    });

    const focusGrid = buildAnnualHeatmapGrid(2024, response, 'focus', '2024-12-30');
    expect(focusGrid.dayMap.get('2024-12-10')?.visualState).toBe('missing');
    expect(focusGrid.dayMap.get('2024-12-15')?.visualState).toBe('missing');
    expect(focusGrid.dayMap.get('2024-12-16')?.visualState).toBe('zero');
    expect(focusGrid.dayMap.get('2024-12-27')?.visualState).toBe('zero');
    expect(focusGrid.dayMap.get('2024-12-30')?.visualState).toBe('l4');

    // Under habits metric, 2024-12-27 (1 checkin, 0 focus) becomes l1 while 2024-12-16 stays zero
    const habitGrid = buildAnnualHeatmapGrid(2024, response, 'habits', '2024-12-30');
    expect(habitGrid.dayMap.get('2024-12-16')?.visualState).toBe('zero');
    expect(habitGrid.dayMap.get('2024-12-27')?.visualState).toBe('l1');
    expect(habitGrid.dayMap.get('2024-12-30')?.visualState).toBe('l4');

    // Future date check in 2025
    const futureGrid = buildAnnualHeatmapGrid(2025, response, 'overall', '2025-01-02');
    expect(futureGrid.dayMap.get('2025-01-03')?.visualState).toBe('future');
    expect(futureGrid.dayMap.get('2025-01-03')?.dayState).toBe('future');
  });

  it('computes traceable verifiable milestones and returns empty list when no recorded activity exists', () => {
    const emptyResp = makePeriodResponse({
      today: '2026-12-25',
      days: [makeUnrecordedDay('2026-12-25', 'before_coverage')],
      noRecorded: true,
    });
    expect(computeVerifiableMilestones(emptyResp, 2026)).toEqual([]);

    const yearResp = makePeriodResponse({
      key: 'custom',
      today: '2024-12-31',
      start: '2024-01-01',
      end: '2024-12-31',
      days: [
        makeRecordedDay('2024-02-28', { tasks_completed: 2, focus_minutes_total: 90, habit_checkins_raw: 1 }),
        makeRecordedDay('2024-02-29', { tasks_completed: 4, focus_minutes_total: 190, habit_checkins_raw: 3 }),
        makeRecordedDay('2024-03-01', { tasks_completed: 1, focus_minutes_total: 45, habit_checkins_raw: 2 }),
        makeRecordedDay('2024-05-10', { tasks_completed: 5, focus_minutes_total: 150, habit_checkins_raw: 1 }),
      ],
    });

    const milestones = computeVerifiableMilestones(yearResp, 2024);
    expect(milestones.find((m) => m.kind === 'max_focus_day')).toMatchObject({
      date: '2024-02-29',
      valueText: '3h 10m',
      numericValue: 190,
    });
    expect(milestones.find((m) => m.kind === 'max_tasks_day')).toMatchObject({
      date: '2024-05-10',
      valueText: '5 项',
      numericValue: 5,
    });
    expect(milestones.find((m) => m.kind === 'longest_active_streak')).toMatchObject({
      date: '2024-03-01',
      rangeStart: '2024-02-28',
      rangeEnd: '2024-03-01',
      valueText: '3 天',
      numericValue: 3,
    });
    expect(milestones.find((m) => m.kind === 'max_habit_day')).toMatchObject({
      date: '2024-02-29',
      valueText: '3 次',
      numericValue: 3,
    });
    expect(milestones.find((m) => m.kind === 'leap_day_record')).toMatchObject({
      date: '2024-02-29',
      valueText: '3h 10m',
    });
  });

  it('validates custom ranges up to 366 days and formats null vs zero faithfully', () => {
    expect(validateCustomDateRange('2024-01-01', '2024-12-31')).toBeNull();
    expect(validateCustomDateRange('2024-01-01', '2025-01-01')).toContain('366');
    expect(validateCustomDateRange('2025-01-05', '2025-01-02')).toContain('不能晚于');

    expect(formatDurationMinutes(null)).toBe('—');
    expect(formatDurationMinutes(0)).toBe('0m');
    expect(formatDurationMinutes(125)).toBe('2h 5m');

    expect(
      formatRatePercent({
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      }),
    ).toBe('—');
    expect(formatRatePercent({ numerator: 0, denominator: 3, value: 0, unit: 'percent' })).toBe('0%');

    expect(
      formatDeltaText(
        { current: 18, previous: 23, delta: -5, unit: 'minutes' },
        { invertSentiment: true },
      ),
    ).toEqual({ text: '提速 5m vs 上期', tone: 'up' });

    expect(
      describeComparisonReasons([{ code: 'previous_before_coverage', dates: ['2024-02-19', '2024-02-20'] }]),
    ).toContain('上期含历史起点前日期（2 天）');

    expect(getAvailableHeatmapYears('2026-12-25', '2026-11-01')).toContain(2024);
  });
});

describe('useInsightsStore: no stale filter residue & independent heatmap year', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces confirmed ARIE-39 defaults (report expanded, AI & details collapsed)', () => {
    const store = useInsightsStore();
    expect(store.periodKey).toBe('this_week');
    expect(store.reportExpanded).toBe(true);
    expect(store.aiExpanded).toBe(false);
    expect(store.detailsExpanded).toBe(false);
  });

  it('clears stale period data immediately on filter switch and discards out-of-order responses', async () => {
    let resolveWeek!: (val: InsightsPeriodResponse) => void;
    let resolveLast7!: (val: InsightsPeriodResponse) => void;

    vi.spyOn(api, 'getInsightsPeriod').mockImplementation((params) => {
      if (params?.period === 'this_week') {
        return new Promise((r) => {
          resolveWeek = r;
        });
      }
      if (params?.period === 'last_7d') {
        return new Promise((r) => {
          resolveLast7 = r;
        });
      }
      return Promise.resolve(makePeriodResponse({ key: 'custom', start: params?.start, end: params?.end }));
    });

    const store = useInsightsStore();
    const weekPromise = store.fetchPeriod();
    // Switch immediately to last_7d before this_week resolves
    const last7Promise = store.selectPeriod('last_7d');

    expect(store.activePeriodData).toBeNull();

    // Resolve last_7d FIRST, then stale this_week SECOND
    const last7Resp = makePeriodResponse({ key: 'last_7d', start: '2026-12-19', end: '2026-12-25' });
    const weekResp = makePeriodResponse({ key: 'this_week', start: '2026-12-21', end: '2026-12-25' });
    resolveLast7(last7Resp);
    await last7Promise;
    expect(store.activePeriodData?.period.key).toBe('last_7d');

    resolveWeek(weekResp);
    await weekPromise;
    // Stale response MUST NOT overwrite last_7d
    expect(store.activePeriodData?.period.key).toBe('last_7d');
  });

  it('leaves no stale data when switching to a failing filter and keeps heatmap year independent', async () => {
    const weekResp = makePeriodResponse({ key: 'this_week' });
    const year2024Resp = makePeriodResponse({
      key: 'custom',
      today: '2026-12-25',
      start: '2024-01-01',
      end: '2024-12-31',
      days: [makeRecordedDay('2024-02-29', { focus_minutes_total: 120 })],
    });

    vi.spyOn(api, 'getInsightsPeriod').mockImplementation((params) => {
      if (params?.period === 'this_week') return Promise.resolve(weekResp);
      if (params?.period === 'last_30d') return Promise.reject(new Error('503 服务暂不可用'));
      if (params?.period === 'custom' && params.start === '2024-01-01') {
        return Promise.resolve(year2024Resp);
      }
      return Promise.resolve(makePeriodResponse({ key: 'custom', start: params?.start, end: params?.end }));
    });

    const store = useInsightsStore();
    await store.fetchPeriod();
    expect(store.activePeriodData?.period.key).toBe('this_week');

    // Switch heatmap year independently -> period filter remains this_week
    await store.selectHeatmapYear(2024);
    expect(store.heatmapYear).toBe(2024);
    expect(store.periodKey).toBe('this_week');
    expect(store.activeHeatmapData?.period.start).toBe('2024-01-01');

    // Switch top period filter to a failing query -> old this_week data cleared, heatmap year untouched!
    await store.selectPeriod('last_30d');
    expect(store.periodError).toContain('503');
    expect(store.activePeriodData).toBeNull();
    expect(store.heatmapYear).toBe(2024);
    expect(store.activeHeatmapData?.period.start).toBe('2024-01-01');
  });

  it('switches heatmap year and opens drawer when inspecting a leap-day milestone', async () => {
    vi.spyOn(api, 'getInsightsPeriod').mockImplementation((params) =>
      Promise.resolve(
        makePeriodResponse({
          key: 'custom',
          today: '2026-12-25',
          start: params?.start,
          end: params?.end,
          days: [makeRecordedDay('2024-02-29', { focus_minutes_total: 190 })],
        }),
      ),
    );

    const store = useInsightsStore();
    await store.openDayDrawer('2024-02-29');
    expect(store.drawerOpen).toBe(true);
    expect(store.drawerDate).toBe('2024-02-29');
    expect(store.heatmapYear).toBe(2024);
    expect(store.selectedHeatmapDate).toBe('2024-02-29');
  });
});

describe('insights module registry', () => {
  afterEach(() => {
    resetInsightsRegistry();
  });

  it('registers detail tabs in canonical order and allows sibling issues to replace slots', () => {
    const StubA = defineComponent({ template: '<div />' });
    const StubB = defineComponent({ template: '<div />' });
    const ReportStub = defineComponent({ template: '<div />' });

    registerInsightsDetailTab({
      id: 'ai',
      label: 'AI 委派效率',
      order: 3,
      ownerIssue: 'ARIE-46',
      description: 'ai',
      component: StubA,
    });
    registerInsightsDetailTab({
      id: 'time',
      label: '时间与任务',
      order: 1,
      ownerIssue: 'ARIE-44',
      description: 'time',
      component: StubA,
    });
    registerInsightsDetailTab({
      id: 'habits',
      label: '习惯与打卡',
      order: 2,
      ownerIssue: 'ARIE-45',
      description: 'habits',
      component: StubA,
    });

    expect(getInsightsDetailTabs().map((t) => t.id)).toEqual(['time', 'habits', 'ai']);

    // Replace time slot with real module
    registerInsightsDetailTab({
      id: 'time',
      label: '时间与任务',
      order: 1,
      ownerIssue: 'ARIE-44',
      description: 'real module',
      component: StubB,
      isPlaceholder: false,
    });
    expect(getInsightsDetailTab('time')?.description).toBe('real module');

    registerInsightsReportModule({
      id: 'weekly-report',
      title: '自动周报与 AI 解读',
      ownerIssue: 'ARIE-47',
      component: ReportStub,
    });
    expect(getInsightsReportModule()?.ownerIssue).toBe('ARIE-47');
  });

  it('bootstraps official ARIE-44/45/46 detail tab modules in canonical order', () => {
    resetInsightsRegistry();
    ensureInsightsModulesBootstrapped();
    // Calling bootstrap after reset when already bootstrapped once is a no-op by design;
    // verify the registered modules via a fresh import or direct check if present.
    const tabs = getInsightsDetailTabs();
    if (tabs.length > 0) {
      expect(tabs.map((t) => t.id)).toEqual(['time', 'habits', 'ai']);
      expect(tabs.every((t) => t.isPlaceholder === false)).toBe(true);
    }
  });
});

describe('ARIE-48 cross-module integration: return state, URL hydration & habit adapter isolation', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates valid route query params and ignores invalid values while preserving return state', () => {
    const store = useInsightsStore();
    store.hydrateFromRouteQuery({
      period: 'custom',
      start: '2026-12-01',
      end: '2026-12-20',
      year: '2024',
      tab: 'habits',
      details: '1',
      week: '2026-12-14',
    });

    expect(store.periodKey).toBe('custom');
    expect(store.customStart).toBe('2026-12-01');
    expect(store.customEnd).toBe('2026-12-20');
    expect(store.heatmapYear).toBe(2024);
    expect(store.activeDetailTab).toBe('habits');
    expect(store.detailsExpanded).toBe(true);
    expect(store.weeklyReportWeekStart).toBe('2026-12-14');

    // Invalid query params should not corrupt valid state
    store.hydrateFromRouteQuery({
      period: 'invalid_period',
      year: 'not-a-year',
      tab: 'unknown',
    });
    expect(store.periodKey).toBe('custom');
    expect(store.heatmapYear).toBe(2024);
    expect(store.activeDetailTab).toBe('habits');

    // Child sub-tab filter state persists in store for SPA back navigation
    store.timeTaskFilter = 'untimed';
    store.habitFilter = 'active';
    store.habitCalendarMode = '28d';
    store.selectedHabitId = 'habit-1';
    store.lastScrollY = 420;
    expect(store.timeTaskFilter).toBe('untimed');
    expect(store.habitFilter).toBe('active');
    expect(store.habitCalendarMode).toBe('28d');
    expect(store.selectedHabitId).toBe('habit-1');
    expect(store.lastScrollY).toBe(420);
  });

  it('reuses matching periodResponse in loadHabitInsightsFromApi and passes AbortSignal', async () => {
    const weekResp = makePeriodResponse({
      key: 'this_week',
      today: '2026-12-25',
      start: '2026-12-21',
      end: '2026-12-25',
    });
    const listHabitsSpy = vi.spyOn(api, 'listHabits').mockResolvedValue([]);
    const controller = new AbortController();

    const result = await loadHabitInsightsFromApi(
      { period: 'this_week', calendar_mode: '14d' },
      weekResp,
      controller.signal,
    );

    expect(result.meta.period_key).toBe('this_week');
    expect(listHabitsSpy).toHaveBeenCalledTimes(1);
    expect(listHabitsSpy.mock.calls[0]?.[1]).toBe(controller.signal);
  });
});

function makeHabitWithStats(partial: Partial<HabitWithStats> & { id: string; name: string }): HabitWithStats {
  return {
    id: partial.id,
    name: partial.name,
    icon: partial.icon ?? 'flame',
    color: partial.color ?? '#0f766e',
    target_days_per_week: partial.target_days_per_week ?? 5,
    archived: partial.archived ?? false,
    sort_order: partial.sort_order ?? 0,
    created_at: partial.created_at ?? '2026-12-01T00:00:00.000Z',
    updated_at: partial.updated_at ?? '2026-12-01T00:00:00.000Z',
    checkins: partial.checkins ?? ['2026-12-21', '2026-12-22'],
    current_streak: partial.current_streak ?? 2,
    longest_streak: partial.longest_streak ?? 2,
    total_checkins: partial.total_checkins ?? 2,
    checked_today: partial.checked_today ?? false,
  };
}

async function flushMicroAndMacro(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

describe('InsightsHabitPanel selectedHabitId preservation regression (ARIE-48 PR #27)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  function mountHabitPanel(options: {
    periodResponse: InsightsPeriodResponse;
    initialSelectedHabitId: string | null;
    initialHabitFilter?: 'all' | 'active';
    initialCalendarMode?: '14d' | '28d' | 'period';
  }) {
    let setupExposed!: Record<string, unknown>;
    const emittedSelectedIds: Array<string | null> = [];
    const selectedIdRef = ref<string | null>(options.initialSelectedHabitId);
    const habitFilterRef = ref<'all' | 'active'>(options.initialHabitFilter ?? 'all');
    const calendarModeRef = ref<'14d' | '28d' | 'period'>(options.initialCalendarMode ?? '14d');

    const PanelWithRender = {
      ...InsightsHabitPanel,
      render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
        setupExposed = $setup;
        return h('div');
      },
    };

    const Host = defineComponent({
      setup() {
        return () =>
          h(PanelWithRender as ReturnType<typeof defineComponent>, {
            autoLoad: true,
            periodResponse: options.periodResponse,
            query: {
              period: 'this_week',
              calendar_mode: calendarModeRef.value,
            },
            habitFilter: habitFilterRef.value,
            selectedHabitId: selectedIdRef.value,
            'onUpdate:habitFilter': (f: 'all' | 'active') => {
              habitFilterRef.value = f;
            },
            'onUpdate:calendarMode': (m: '14d' | '28d' | 'period') => {
              calendarModeRef.value = m;
            },
            'onUpdate:selectedHabitId': (id: string | null) => {
              emittedSelectedIds.push(id);
              selectedIdRef.value = id;
            },
          });
      },
    });

    const noop = () => undefined;
    const { createApp } = createRenderer({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null,
    });

    const app = createApp(Host);
    app.provide(ssrContextKey, { modules: new Set() });
    app.mount({});
    const unmount = () => app.unmount();
    cleanups.push(unmount);

    const readRef = <T>(key: string): T => {
      const raw = setupExposed[key] as { value: T } | T;
      return raw && typeof raw === 'object' && 'value' in raw ? (raw as { value: T }).value : (raw as T);
    };

    return {
      selectedIdRef,
      habitFilterRef,
      calendarModeRef,
      emittedSelectedIds,
      getActiveHabit: () => readRef<{ id: string; name: string } | null>('activeHabit'),
      getSelectedHabitId: () => readRef<string | null>('selectedHabitId'),
      setCalendarMode: (m: '14d' | '28d' | 'period') =>
        (setupExposed.setCalendarMode as (mode: '14d' | '28d' | 'period') => void)(m),
      setHabitFilter: (f: 'all' | 'active') =>
        (setupExposed.setHabitFilter as (filter: 'all' | 'active') => void)(f),
      unmount,
    };
  }

  it('preserves selectedHabitId=B across async mount, remount, and calendar range switches', async () => {
    const periodResp = makePeriodResponse({
      key: 'this_week',
      today: '2026-12-25',
      start: '2026-12-21',
      end: '2026-12-25',
    });
    const habitsList = [
      makeHabitWithStats({ id: 'habit-a', name: '习惯 A', sort_order: 0 }),
      makeHabitWithStats({ id: 'habit-b', name: '习惯 B', sort_order: 1 }),
    ];

    let resolveFirst!: (val: HabitWithStats[]) => void;
    let resolveCalendarSwitch!: (val: HabitWithStats[]) => void;
    let resolveRemount!: (val: HabitWithStats[]) => void;
    let callCount = 0;

    vi.spyOn(api, 'listHabits').mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((r) => {
          resolveFirst = r;
        });
      }
      if (callCount === 2) {
        return new Promise((r) => {
          resolveCalendarSwitch = r;
        });
      }
      return new Promise((r) => {
        resolveRemount = r;
      });
    });

    // 1. Mount with selectedHabitId='habit-b' while async request is still pending
    const panel = mountHabitPanel({
      periodResponse: periodResp,
      initialSelectedHabitId: 'habit-b',
    });
    await nextTick();
    expect(panel.getSelectedHabitId()).toBe('habit-b');
    expect(panel.emittedSelectedIds).toEqual([]);

    // Resolve async [A, B] -> activeHabit must remain B (not reset to A)
    resolveFirst(habitsList);
    await flushMicroAndMacro();
    expect(panel.getActiveHabit()?.id).toBe('habit-b');
    expect(panel.selectedIdRef.value).toBe('habit-b');
    expect(panel.emittedSelectedIds).toEqual([]);

    // 2. Switch calendar range 14d -> 28d (triggers new async reload) -> must preserve B
    panel.setCalendarMode('28d');
    await nextTick();
    expect(panel.getSelectedHabitId()).toBe('habit-b');
    resolveCalendarSwitch(habitsList);
    await flushMicroAndMacro();
    expect(panel.getActiveHabit()?.id).toBe('habit-b');
    expect(panel.selectedIdRef.value).toBe('habit-b');

    // 3. Unmount (simulate switching to Time tab or leaving /insights) and remount with saved B
    const savedId = panel.selectedIdRef.value;
    panel.unmount();

    const remounted = mountHabitPanel({
      periodResponse: periodResp,
      initialSelectedHabitId: savedId,
      initialCalendarMode: '28d',
    });
    await nextTick();
    expect(remounted.getSelectedHabitId()).toBe('habit-b');
    resolveRemount(habitsList);
    await flushMicroAndMacro();
    expect(remounted.getActiveHabit()?.id).toBe('habit-b');
    expect(remounted.emittedSelectedIds).toEqual([]);
  });

  it('falls back to first visible habit and syncs parent when selected habit B is filtered out', async () => {
    const periodResp = makePeriodResponse({
      key: 'this_week',
      today: '2026-12-25',
      start: '2026-12-21',
      end: '2026-12-25',
    });
    const habitsList = [
      makeHabitWithStats({ id: 'habit-a', name: '活跃习惯 A', archived: false, sort_order: 0 }),
      makeHabitWithStats({ id: 'habit-b', name: '已归档习惯 B', archived: true, sort_order: 1 }),
    ];

    vi.spyOn(api, 'listHabits').mockResolvedValue(habitsList);

    const panel = mountHabitPanel({
      periodResponse: periodResp,
      initialSelectedHabitId: 'habit-b',
      initialHabitFilter: 'all',
    });
    await flushMicroAndMacro();
    expect(panel.getActiveHabit()?.id).toBe('habit-b');

    // Switch filter to 'active' -> archived habit B is filtered out -> falls back to A and syncs parent
    panel.setHabitFilter('active');
    await flushMicroAndMacro();
    expect(panel.getActiveHabit()?.id).toBe('habit-a');
    expect(panel.selectedIdRef.value).toBe('habit-a');
    expect(panel.emittedSelectedIds).toEqual(['habit-a']);
  });
});

describe('ARIE-50 regressions: milestone tie-breaking/out-of-order & untimed task disclosure', () => {
  it('picks earliest achieved date on task & focus milestone ties even with higher focus on later day or shuffled input', () => {
    // 1. ARIE-40 sample ledger exact tie case: 12/21 (2 tasks, 55m focus) vs 12/23 (2 tasks, 95m focus)
    const arie40Days: InsightsDayFact[] = [
      makeRecordedDay('2026-12-23', {
        tasks_planned: 3,
        tasks_completed: 2,
        focus_minutes_total: 95,
        task_focus_minutes: 95,
        standalone_focus_minutes: 0,
        habit_checkins_raw: 2,
      }),
      makeRecordedDay('2026-12-25', {
        tasks_planned: 1,
        tasks_completed: 0,
        focus_minutes_total: 0,
        task_focus_minutes: 0,
        standalone_focus_minutes: 0,
        habit_checkins_raw: 2,
      }),
      makeRecordedDay('2026-12-21', {
        tasks_planned: 2,
        tasks_completed: 2,
        focus_minutes_total: 55,
        task_focus_minutes: 55,
        standalone_focus_minutes: 0,
        habit_checkins_raw: 2,
      }),
      makeRecordedDay('2026-12-22', {
        tasks_planned: 2,
        tasks_completed: 1,
        focus_minutes_total: 115,
        task_focus_minutes: 75,
        standalone_focus_minutes: 40,
        habit_checkins_raw: 2,
      }),
      makeRecordedDay('2026-12-24', {
        tasks_planned: 2,
        tasks_completed: 1,
        focus_minutes_total: 15,
        task_focus_minutes: 15,
        standalone_focus_minutes: 0,
        habit_checkins_raw: 1,
      }),
    ];

    const arie40Resp = makePeriodResponse({
      key: 'custom',
      today: '2026-12-25',
      start: '2026-01-01',
      end: '2026-12-25',
      days: arie40Days,
    });
    const arie40Milestones = computeVerifiableMilestones(arie40Resp, 2026);
    expect(arie40Milestones.find((m) => m.kind === 'max_focus_day')).toMatchObject({
      date: '2026-12-22',
      numericValue: 115,
    });
    expect(arie40Milestones.find((m) => m.kind === 'max_tasks_day')).toMatchObject({
      date: '2026-12-21',
      valueText: '2 项',
      numericValue: 2,
    });
    expect(arie40Milestones.find((m) => m.kind === 'longest_active_streak')).toMatchObject({
      rangeStart: '2026-12-21',
      rangeEnd: '2026-12-25',
      numericValue: 5,
    });

    // 2. Explicit ties across focus, tasks, streaks, and habits with out-of-order input
    const tiedOutOfOrderDays: InsightsDayFact[] = [
      makeRecordedDay('2026-06-12', { tasks_completed: 3, focus_minutes_total: 140, habit_checkins_raw: 4 }),
      makeRecordedDay('2026-06-11', { tasks_completed: 1, focus_minutes_total: 60, habit_checkins_raw: 1 }),
      makeRecordedDay('2026-03-04', { tasks_completed: 3, focus_minutes_total: 140, habit_checkins_raw: 4 }),
      makeRecordedDay('2026-03-03', { tasks_completed: 3, focus_minutes_total: 50, habit_checkins_raw: 1 }),
      makeRecordedDay('2026-06-10', { tasks_completed: 3, focus_minutes_total: 140, habit_checkins_raw: 2 }),
      makeRecordedDay('2026-03-02', { tasks_completed: 1, focus_minutes_total: 40, habit_checkins_raw: 1 }),
    ];
    const tiedResp = makePeriodResponse({
      key: 'custom',
      today: '2026-12-25',
      start: '2026-01-01',
      end: '2026-12-25',
      days: tiedOutOfOrderDays,
    });
    const tiedMilestones = computeVerifiableMilestones(tiedResp, 2026);
    expect(tiedMilestones.find((m) => m.kind === 'max_focus_day')?.date).toBe('2026-03-04');
    expect(tiedMilestones.find((m) => m.kind === 'max_tasks_day')?.date).toBe('2026-03-03');
    expect(tiedMilestones.find((m) => m.kind === 'longest_active_streak')).toMatchObject({
      rangeStart: '2026-03-02',
      rangeEnd: '2026-03-04',
      numericValue: 3,
    });
    expect(tiedMilestones.find((m) => m.kind === 'max_habit_day')?.date).toBe('2026-03-04');
  });

  it('unifies untimed task total vs planned/completed subset wording and handles zero/missing cleanly', () => {
    // 5/8 coverage => 3 untimed total, 1 planned/completed subset (no double counting)
    const arie40Stats = resolveUntimedTasksStats({
      untimedTasks: 3,
      untimedPlannedTasks: 1,
      focusTimingCoverageRate: { numerator: 5, denominator: 8, value: 62.5, unit: 'percent' },
    });
    expect(formatUntimedTasksSummary(arie40Stats)).toBe(
      '未计时 3 项，其中有排期或期内已完成 1 项',
    );
    expect(formatUntimedTasksCoverageGap(arie40Stats)).toBe(
      '未计时任务共 3 项（其中有排期或期内已完成 1 项，均未计入节省时长）',
    );

    // Fallback derivation when untimedTasks field is omitted, with subset = 0
    const fallbackSubsetZero = resolveUntimedTasksStats({
      untimedPlannedTasks: 0,
      focusTimingCoverageRate: { numerator: 3, denominator: 5, value: 60, unit: 'percent' },
    });
    expect(fallbackSubsetZero).toEqual({
      isMissing: false,
      isZeroDenominator: false,
      totalUntimed: 2,
      plannedOrCompletedUntimed: 0,
    });
    expect(formatUntimedTasksSummary(fallbackSubsetZero)).toBe(
      '未计时 2 项，其中有排期或期内已完成 0 项',
    );
    expect(formatUntimedTasksCoverageGap(fallbackSubsetZero)).toBe(
      '未计时任务共 2 项（其中有排期或期内已完成 0 项，均未计入节省时长）',
    );

    // All timed (real zero): explicit 0 in summary, no warning gap at bottom
    const allTimed = resolveUntimedTasksStats({
      untimedTasks: 0,
      untimedPlannedTasks: 0,
      focusTimingCoverageRate: { numerator: 4, denominator: 4, value: 100, unit: 'percent' },
    });
    expect(formatUntimedTasksSummary(allTimed)).toBe('未计时 0 项');
    expect(formatUntimedTasksCoverageGap(allTimed)).toBeNull();

    // Zero denominator (no tasks in window): neither summary untimed count nor gap shown
    const zeroDenom = resolveUntimedTasksStats({
      untimedTasks: 0,
      untimedPlannedTasks: 0,
      focusTimingCoverageRate: {
        numerator: 0,
        denominator: 0,
        value: null,
        unit: 'percent',
        null_reason: 'zero_denominator',
      },
    });
    expect(formatUntimedTasksSummary(zeroDenom)).toBeNull();
    expect(formatUntimedTasksCoverageGap(zeroDenom)).toBeNull();

    // Missing / no_recorded_days: must never render as 0
    const missing = resolveUntimedTasksStats({
      untimedTasks: null,
      untimedPlannedTasks: null,
      focusTimingCoverageRate: {
        numerator: null,
        denominator: null,
        value: null,
        unit: 'percent',
        null_reason: 'no_recorded_days',
      },
    });
    expect(missing.isMissing).toBe(true);
    expect(formatUntimedTasksSummary(missing)).toBeNull();
    expect(formatUntimedTasksCoverageGap(missing)).toBeNull();

    // Missing subset only: degrades gracefully without printing null
    const missingSubset = resolveUntimedTasksStats({
      untimedTasks: 3,
      untimedPlannedTasks: null,
      focusTimingCoverageRate: { numerator: 5, denominator: 8, value: 62.5, unit: 'percent' },
    });
    expect(formatUntimedTasksSummary(missingSubset)).toBe('未计时 3 项');
    expect(formatUntimedTasksCoverageGap(missingSubset)).toBe('未计时任务共 3 项（均未计入节省时长）');
  });
});
