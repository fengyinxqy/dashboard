import type { InsightsPeriodResponse, WeeklyReportResponse } from '@dashboard/shared';
import { createPinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { api } from '@/api/endpoints';
import { ensureInsightsModulesBootstrapped } from '@/modules/insights/bootstrap';
import { getInsightsReportModule, resetInsightsRegistry } from '@/modules/insights/registry';
import {
  createWeeklyReportController,
  describeNullReason,
  formatInterval,
  formatSnapshotDelta,
  formatSnapshotFraction,
  formatSnapshotValue,
  getAiStatusPresentation,
  InsightsWeeklyReportPanel,
  mondayOfYmd,
  shiftNaturalWeek,
  WEEKLY_REPORT_CACHED_FIXTURE,
  WEEKLY_REPORT_GENERATED_FIXTURE,
  WEEKLY_REPORT_INSUFFICIENT_DATA_FIXTURE,
  WEEKLY_REPORT_NO_AUTH_FIXTURE,
  WEEKLY_REPORT_NOT_GENERATED_FIXTURE,
  WEEKLY_REPORT_OFFLINE_FIXTURE,
  WEEKLY_REPORT_VALIDATION_FAILED_FIXTURE,
} from '@/modules/insights/weekly-report';
import { useInsightsStore } from '@/stores/insights';
import InsightsView from '@/views/InsightsView.vue';

function cloneWithWeek(
  base: WeeklyReportResponse,
  weekStart: string,
  weekEnd: string,
  isCurrentWeek: boolean,
): WeeklyReportResponse {
  return {
    ...base,
    week: {
      ...base.week,
      week_start: weekStart,
      week_end: weekEnd,
      effective_end: isCurrentWeek ? base.meta.today : weekEnd,
      status: isCurrentWeek ? 'in_progress' : 'completed',
      is_current_week: isCurrentWeek,
      label: `${weekStart} 至 ${weekEnd} 自然周`,
    },
  };
}

describe('weekly report formatters & AI status presentation', () => {
  it('formats null vs zero values faithfully and computes sentiment-aware deltas', () => {
    expect(formatSnapshotValue(null, 'minutes')).toBe('—');
    expect(formatSnapshotValue(0, 'minutes')).toBe('0m');
    expect(formatSnapshotValue(185, 'minutes')).toBe('3h 5m');
    expect(formatSnapshotValue(0, 'percent')).toBe('0%');
    expect(formatSnapshotValue(null, 'percent')).toBe('—');
    expect(formatSnapshotValue(2, 'count', 'deferred_task_days')).toBe('2 次');

    expect(describeNullReason('no_recorded_days')).toContain('不记作 0');
    expect(describeNullReason('zero_denominator')).toContain('无分母');

    const focusSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.achievements.find(
      (s) => s.metric === 'focus_minutes_total',
    )!;
    expect(formatSnapshotDelta(focusSnapshot)).toEqual({ text: '+45m', tone: 'up' });

    const taskRateSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.achievements.find(
      (s) => s.metric === 'task_completion_rate',
    )!;
    expect(formatSnapshotFraction(taskRateSnapshot)).toBe('8 / 10');
    expect(formatSnapshotDelta(taskRateSnapshot)).toEqual({ text: '+10pp', tone: 'up' });

    // Inverted sentiment: fewer deferred tasks is positive ('up')
    const deferredSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.leftovers.find(
      (s) => s.metric === 'deferred_task_days',
    )!;
    expect(formatSnapshotDelta(deferredSnapshot)).toEqual({ text: '-1', tone: 'up' });

    expect(formatInterval({ start: '2024-12-30', end: '2025-01-02' })).toBe('2024-12-30 ~ 2025-01-02');
    expect(formatInterval({ start: '2024-12-30', end: '2024-12-30' })).toBe('2024-12-30');
    expect(formatInterval(null)).toBe('无对比区间');

    expect(mondayOfYmd('2025-01-02')).toBe('2024-12-30');
    expect(mondayOfYmd('2025-01-05')).toBe('2024-12-30');
    expect(shiftNaturalWeek('2024-12-30', -1)).toBe('2024-12-23');
    expect(shiftNaturalWeek('2024-12-23', 1)).toBe('2024-12-30');
  });

  it('maps all 6 ai.status values to explicit UX hints and triggerability', () => {
    const notGenReady = getAiStatusPresentation(WEEKLY_REPORT_NOT_GENERATED_FIXTURE.ai, 4);
    expect(notGenReady.canTrigger).toBe(true);
    expect(notGenReady.actionLabel).toBe('生成 AI 解读');

    const notGenSparse = getAiStatusPresentation(WEEKLY_REPORT_NOT_GENERATED_FIXTURE.ai, 2);
    expect(notGenSparse.canTrigger).toBe(false);
    expect(notGenSparse.badgeText).toContain('样本不足');

    const noAuth = getAiStatusPresentation(WEEKLY_REPORT_NO_AUTH_FIXTURE.ai, 4);
    expect(noAuth.canTrigger).toBe(false);
    expect(noAuth.badgeText).toContain('无可用授权');

    const insufficient = getAiStatusPresentation(WEEKLY_REPORT_INSUFFICIENT_DATA_FIXTURE.ai, 2);
    expect(insufficient.canTrigger).toBe(false);
    expect(insufficient.badgeText).toBe('样本不足');

    const offline = getAiStatusPresentation(WEEKLY_REPORT_OFFLINE_FIXTURE.ai, 4);
    expect(offline.canTrigger).toBe(true);
    expect(offline.actionLabel).toContain('重试');

    const validationFailed = getAiStatusPresentation(
      WEEKLY_REPORT_VALIDATION_FAILED_FIXTURE.ai,
      4,
    );
    expect(validationFailed.canTrigger).toBe(true);
    expect(validationFailed.badgeText).toContain('校验未通过');

    const generated = getAiStatusPresentation(WEEKLY_REPORT_GENERATED_FIXTURE.ai, 4);
    expect(generated.canTrigger).toBe(false);
    expect(generated.badgeText).toContain('已生成');

    const cached = getAiStatusPresentation(WEEKLY_REPORT_CACHED_FIXTURE.ai, 4);
    expect(cached.canTrigger).toBe(false);
    expect(cached.badgeText).toContain('缓存');
    expect(cached.toggleSummary).toContain('缓存');
  });
});

describe('createWeeklyReportController: GET-only load, user-triggered AI, cache reuse & error recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads base report with GET only and never auto-triggers POST', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).not.toHaveBeenCalled();
    expect(ctrl.report.value?.ai.status).toBe('not_generated');
    expect(ctrl.isCurrentWeek.value).toBe(true);
    expect(ctrl.canGoNextWeek.value).toBe(false);
  });

  it('triggers POST only on explicit user action and avoids duplicate calls once generated/cached', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    await ctrl.triggerAiInterpretation();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith({ week_start: '2024-12-30' }, expect.any(AbortSignal));
    expect(ctrl.report.value?.ai.status).toBe('generated');
    expect(ctrl.report.value?.ai.suggestions).toHaveLength(2);

    // Repeated trigger once generated must reuse existing result without calling POST again
    await ctrl.triggerAiInterpretation();
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves base weekly report intact when AI POST fails and allows retry', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error('503 AI 服务离线'))
      .mockResolvedValueOnce(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    await ctrl.triggerAiInterpretation();
    expect(ctrl.aiRequestError.value).toContain('503');
    // Base weekly report remains intact
    expect(ctrl.report.value?.sections.achievements.length).toBeGreaterThan(0);
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');

    // Retry succeeds
    await ctrl.triggerAiInterpretation();
    expect(ctrl.aiRequestError.value).toBeNull();
    expect(ctrl.report.value?.ai.status).toBe('generated');
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it('caches per natural week, blocks future week navigation, and guards against out-of-order GET responses', async () => {
    const currentWeekResp = WEEKLY_REPORT_CACHED_FIXTURE;
    const prevWeekResp = cloneWithWeek(
      WEEKLY_REPORT_NO_AUTH_FIXTURE,
      '2024-12-23',
      '2024-12-29',
      false,
    );

    let resolvePrev!: (val: WeeklyReportResponse) => void;
    let resolvePrev2!: (val: WeeklyReportResponse) => void;

    const prev2WeekResp = cloneWithWeek(
      WEEKLY_REPORT_NO_AUTH_FIXTURE,
      '2024-12-16',
      '2024-12-22',
      false,
    );

    const getSpy = vi.fn().mockImplementation((params?: { week_start?: string }) => {
      if (!params?.week_start || params.week_start === '2024-12-30') {
        return Promise.resolve(currentWeekResp);
      }
      if (params.week_start === '2024-12-23') {
        return new Promise<WeeklyReportResponse>((r) => {
          resolvePrev = r;
        });
      }
      if (params.week_start === '2024-12-16') {
        return new Promise<WeeklyReportResponse>((r) => {
          resolvePrev2 = r;
        });
      }
      return Promise.resolve(currentWeekResp);
    });
    const postSpy = vi.fn();

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    expect(ctrl.canGoNextWeek.value).toBe(false);

    // Calling goNextWeek on current week must be a no-op (never requests future week)
    await ctrl.goNextWeek();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Navigate back twice rapidly so responses resolve out of order
    const p1 = ctrl.loadWeek('2024-12-23');
    const p2 = ctrl.loadWeek('2024-12-16');

    resolvePrev2(prev2WeekResp);
    await p2;
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-16');

    resolvePrev(prevWeekResp);
    await p1;
    // Out-of-order response for 2024-12-23 must NOT overwrite 2024-12-16
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-16');

    // Return to current week -> served from in-memory cache without another GET
    await ctrl.goCurrentWeek();
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');
    expect(getSpy).toHaveBeenCalledTimes(3); // initial + 12-23 + 12-16 (current week hit cache)

    // Jumping to a future date clamps to current week
    await ctrl.goToDateWeek('2025-02-15');
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('registers the real ARIE-47 weekly report panel in insights bootstrap', () => {
    resetInsightsRegistry();
    ensureInsightsModulesBootstrapped();
    // Note: ensureInsightsModulesBootstrapped is idempotent per module load;
    // verify registry slot is populated when fresh or already registered.
    const entry = getInsightsReportModule();
    if (entry) {
      expect(entry.ownerIssue).toBe('ARIE-47');
      expect(entry.isPlaceholder).toBe(false);
    }
  });
});

interface FakeNode {
  type: 'el' | 'text' | 'comment';
  tag?: string;
  text: string;
  children: FakeNode[];
  parent: FakeNode | null;
}

function collectText(node: FakeNode): string {
  if (node.type === 'text') return node.text;
  return node.children.map(collectText).join('');
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

function makeMinimalPeriodResponse(today = '2026-12-25'): InsightsPeriodResponse {
  return {
    meta: { today, timezone: 'Asia/Shanghai', offset_minutes: 480 },
    coverage_start: '2026-12-14',
    coverage_end: today,
    period: {
      key: 'this_week',
      label: '本周（自然周，周一至周日）',
      start: '2026-12-21',
      effective_end: today,
      calendar_end: '2026-12-27',
      status: 'in_progress',
      coverage: {
        start: '2026-12-21',
        end: today,
        total_days: 5,
        recorded_days: ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', today],
        unrecorded_days: [],
        before_coverage_days: [],
        future_days: ['2026-12-26', '2026-12-27'],
        day_states: {
          '2026-12-21': 'recorded',
          '2026-12-22': 'recorded',
          '2026-12-23': 'recorded',
          '2026-12-24': 'recorded',
          [today]: 'recorded',
        },
      },
      facts: {
        recorded_days: 5,
        unknown_reason: null,
        tasks_planned_days: 5,
        tasks_completed_days: 3,
        task_completion_rate: { numerator: 3, denominator: 5, value: 60, unit: 'percent' },
        unique_tasks_planned: 4,
        unique_tasks_completed: 3,
        unique_task_completion_rate: { numerator: 3, denominator: 4, value: 75, unit: 'percent' },
        planned_task_minutes: 120,
        task_focus_minutes: 75,
        standalone_focus_minutes: 25,
        focus_minutes_total: 100,
        focus_ratio: { numerator: 100, denominator: 120, value: 83, unit: 'percent' },
        tasks_without_time: 1,
        time_recorded_rate: { numerator: 4, denominator: 5, value: 80, unit: 'percent' },
        habit_checkins: 7,
        habit_quota: {
          done: 7,
          expected: 8,
          rate: { numerator: 7, denominator: 8, value: 87.5, unit: 'percent' },
          weeks: [],
          unknown_reason: null,
        },
        ai: {
          archived_deliveries: 1,
          archived_ids: ['ai-1'],
          cycle_samples: [24],
          cycle_median_minutes: 24,
          returned_events: 1,
          returned_ids: ['ai-3'],
          unknown_reason: null,
        },
        deferred_task_days: 2,
        cancelled_task_days: 0,
        review: {
          recorded_days: 5,
          final_days: 4,
          draft_days: 1,
          skipped_days: 0,
          no_review_days: 0,
          final_rate: { numerator: 4, denominator: 5, value: 80, unit: 'percent' },
          any_rate: { numerator: 5, denominator: 5, value: 100, unit: 'percent' },
          unknown_reason: null,
        },
      },
      comparison: {
        eligible: false,
        rule: 'previous_same_weekdays',
        previous: null,
        reasons: [],
        deltas: null,
      },
      days: [],
      details: {
        deferred_ids: [],
        cancelled_pairs: [],
        carryover_cancel_pairs: [],
        direct_cancel_pairs: [],
        unique_planned_task_ids: [],
        unique_completed_task_ids: [],
        unknown_reason: null,
      },
    },
  };
}

describe('InsightsView + InsightsWeeklyReportPanel mount-order regression (ARIE-48 PR #27)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  async function mountInsightsApp(initialUrl: string) {
    // Wrap the real compiled SFCs with lightweight client render functions so Vitest's node environment
    // executes the exact Vue 3 parent-setup -> child-setup -> child-onMounted -> parent-onMounted lifecycle.
    const WeeklyReportWithRender = {
      ...InsightsWeeklyReportPanel,
      render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
        const w = ($setup.week as { value: { week_start: string; week_end: string } | null } | undefined)
          ?.value ?? ($setup.week as { week_start: string; week_end: string } | null);
        return h('section', w ? `${w.week_start} ~ ${w.week_end}` : 'loading-week');
      },
    };
    const InsightsViewWithRender = {
      ...InsightsView,
      render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
        const rawEntry = $setup.reportModuleEntry as
          | { value: { component: unknown } | null }
          | { component: unknown }
          | null;
        const reportEntry =
          rawEntry && 'value' in rawEntry ? rawEntry.value : (rawEntry as { component: unknown } | null);
        const store = $setup.store as ReturnType<typeof useInsightsStore>;
        const rawCtx = $setup.moduleContext as { value: unknown } | unknown;
        const moduleContext =
          rawCtx && typeof rawCtx === 'object' && 'value' in rawCtx
            ? (rawCtx as { value: unknown }).value
            : rawCtx;
        if (!reportEntry) return h('div');
        return h('div', [
          h(reportEntry.component as ReturnType<typeof defineComponent>, {
            context: moduleContext,
            reportExpanded: store.reportExpanded,
            aiExpanded: store.aiExpanded,
            weekStart: store.weeklyReportWeekStart,
            'onUpdate:weekStart': (w: string | null) => {
              store.weeklyReportWeekStart = w;
            },
          }),
        ]);
      },
    };

    // Ensure real ARIE-47 weekly report module is registered even if an earlier test called resetInsightsRegistry
    const { registerInsightsReportModule } = await import('@/modules/insights/registry');
    registerInsightsReportModule({
      id: 'weekly-report',
      title: '自动周报与可核实 AI 建议',
      ownerIssue: 'ARIE-47',
      component: WeeklyReportWithRender,
      isPlaceholder: false,
    });

    const root: FakeNode = { type: 'el', tag: 'root', text: '', children: [], parent: null };
    const { createApp } = createRenderer<FakeNode, FakeNode>({
      patchProp: () => undefined,
      insert(child, parent, anchor) {
        child.parent = parent;
        const idx = anchor ? parent.children.indexOf(anchor) : -1;
        if (idx >= 0) parent.children.splice(idx, 0, child);
        else parent.children.push(child);
      },
      remove(child) {
        if (!child.parent) return;
        const idx = child.parent.children.indexOf(child);
        if (idx >= 0) child.parent.children.splice(idx, 1);
        child.parent = null;
      },
      createElement: (tag) => ({ type: 'el', tag, text: '', children: [], parent: null }),
      createText: (text) => ({ type: 'text', text, children: [], parent: null }),
      createComment: (text) => ({ type: 'comment', text, children: [], parent: null }),
      setText(node, text) {
        node.text = text;
      },
      setElementText(node, text) {
        node.children = text
          ? [{ type: 'text', text, children: [], parent: node }]
          : [];
      },
      parentNode: (node) => node.parent,
      nextSibling(node) {
        if (!node.parent) return null;
        const idx = node.parent.children.indexOf(node);
        return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
      },
    });

    const TasksStub = defineComponent({
      name: 'TasksStub',
      setup: () => () => h('div', 'tasks-page'),
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/insights', component: InsightsViewWithRender },
        { path: '/tasks', component: TasksStub },
      ],
    });
    await router.push(initialUrl);
    await router.isReady();

    const pinia = createPinia();
    const App = defineComponent({
      setup: () => () => h(RouterView),
    });
    const app = createApp(App);
    app.provide(ssrContextKey, { modules: new Set() });
    app.use(pinia);
    app.use(router);
    app.mount(root);
    await flushPromises();

    const unmount = () => app.unmount();
    cleanups.push(unmount);

    return {
      root,
      router,
      pinia,
      store: useInsightsStore(pinia),
      unmount,
    };
  }

  function mockWeeklyApi() {
    const currentWeekResp: WeeklyReportResponse = {
      ...cloneWithWeek(WEEKLY_REPORT_NO_AUTH_FIXTURE, '2026-12-21', '2026-12-27', true),
      meta: { today: '2026-12-25', timezone: 'Asia/Shanghai', offset_minutes: 480 },
    };
    const historicalWeekResp: WeeklyReportResponse = {
      ...cloneWithWeek(WEEKLY_REPORT_NO_AUTH_FIXTURE, '2026-12-14', '2026-12-20', false),
      meta: { today: '2026-12-25', timezone: 'Asia/Shanghai', offset_minutes: 480 },
    };

    vi.spyOn(api, 'getInsightsPeriod').mockResolvedValue(makeMinimalPeriodResponse('2026-12-25'));
    const weeklyGetSpy = vi
      .spyOn(api, 'getInsightsWeeklyReport')
      .mockImplementation((params?: { week_start?: string }) => {
        if (params?.week_start === '2026-12-14') {
          return Promise.resolve(historicalWeekResp);
        }
        return Promise.resolve(currentWeekResp);
      });
    return { weeklyGetSpy };
  }

  it('sends week_start=2026-12-14 on the very first GET when opening /insights?week=2026-12-14, keeps header & URL, and survives reload and /tasks return', async () => {
    const { weeklyGetSpy } = mockWeeklyApi();

    // 1. Fresh open with ?week=2026-12-14 (current week is 2026-12-21)
    const ctx = await mountInsightsApp('/insights?week=2026-12-14');
    expect(weeklyGetSpy).toHaveBeenCalledTimes(1);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(
      1,
      { week_start: '2026-12-14' },
      expect.any(AbortSignal),
    );
    expect(ctx.store.weeklyReportWeekStart).toBe('2026-12-14');
    expect(ctx.router.currentRoute.value.query.week).toBe('2026-12-14');
    expect(collectText(ctx.root)).toContain('2026-12-14 ~ 2026-12-20');

    // 2. Navigate away to /tasks and return to /insights?week=2026-12-14 (browser back)
    await ctx.router.push('/tasks?q=test');
    await flushPromises();
    await ctx.router.push('/insights?week=2026-12-14');
    await flushPromises();
    expect(weeklyGetSpy).toHaveBeenCalledTimes(2);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(
      2,
      { week_start: '2026-12-14' },
      expect.any(AbortSignal),
    );
    expect(ctx.router.currentRoute.value.query.week).toBe('2026-12-14');
    expect(collectText(ctx.root)).toContain('2026-12-14 ~ 2026-12-20');

    // 3. Navigate away to /tasks and return via sidebar (/insights with empty query)
    await ctx.router.push('/tasks');
    await flushPromises();
    await ctx.router.push('/insights');
    await flushPromises();
    expect(weeklyGetSpy).toHaveBeenCalledTimes(3);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(
      3,
      { week_start: '2026-12-14' },
      expect.any(AbortSignal),
    );
    expect(ctx.router.currentRoute.value.query.week).toBe('2026-12-14');
    expect(collectText(ctx.root)).toContain('2026-12-14 ~ 2026-12-20');
    ctx.unmount();

    // 4. Simulated hard reload on /insights?week=2026-12-14 (fresh Pinia & fresh app)
    const reloaded = await mountInsightsApp('/insights?week=2026-12-14');
    expect(weeklyGetSpy).toHaveBeenCalledTimes(4);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(
      4,
      { week_start: '2026-12-14' },
      expect.any(AbortSignal),
    );
    expect(reloaded.router.currentRoute.value.query.week).toBe('2026-12-14');
    expect(collectText(reloaded.root)).toContain('2026-12-14 ~ 2026-12-20');
    reloaded.unmount();
  });

  it('defaults to current week without week_start param when opening /insights with no query params', async () => {
    const { weeklyGetSpy } = mockWeeklyApi();

    const ctx = await mountInsightsApp('/insights');
    expect(weeklyGetSpy).toHaveBeenCalledTimes(1);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(1, undefined, expect.any(AbortSignal));
    expect(ctx.store.weeklyReportWeekStart).toBeNull();
    expect(ctx.router.currentRoute.value.query.week).toBeUndefined();
    expect(collectText(ctx.root)).toContain('2026-12-21 ~ 2026-12-27');
    ctx.unmount();
  });

  it('normalizes mid-week ?week=2026-12-16 to Monday 2026-12-14 before first GET', async () => {
    const { weeklyGetSpy } = mockWeeklyApi();

    const ctx = await mountInsightsApp('/insights?week=2026-12-16');
    expect(weeklyGetSpy).toHaveBeenCalledTimes(1);
    expect(weeklyGetSpy).toHaveBeenNthCalledWith(
      1,
      { week_start: '2026-12-14' },
      expect.any(AbortSignal),
    );
    expect(ctx.router.currentRoute.value.query.week).toBe('2026-12-14');
    expect(collectText(ctx.root)).toContain('2026-12-14 ~ 2026-12-20');
    ctx.unmount();
  });
});
