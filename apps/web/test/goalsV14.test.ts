import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Goal,
  GoalDecompositionDraft,
  GoalInsightsRate,
  ReplanPreviewResponse,
  WeeklyPlan,
  WeeklyPlanAllocation,
} from '@/modules/goals/types';
import {
  buildDecompositionApplyKey,
  buildReplanApplyInput,
  buildWeeklyApplyInput,
  computeWeeklyGoalOverview,
  deriveDailyFocusFromAllocations,
  diffAllocations,
  formatGoalProgress,
  formatRatePercent,
  getMondayOf,
  getWeekDateList,
  hasDependencyCycle,
  moveAllocationToDate,
  recalcFirstWeekTotal,
  resolveGoalPeriod,
  validateDeadlineInPeriod,
  validateDecompositionDraft,
  validateWeeklyPlanEdits,
} from '@/modules/goals/engine';
import {
  V14_ENDPOINTS,
  describeV14Error,
  isConflictError,
  isEndpointUnavailableError,
  v14Api,
} from '@/modules/goals/api';
import { ApiError } from '@/api/client';

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'goal-1',
    title: '上线 v1.4',
    description: '',
    period_type: 'quarter',
    period_start: '2026-01-01',
    period_end: '2026-03-31',
    deadline: null,
    effective_deadline: '2026-03-31',
    priority: 'high',
    status: 'active',
    progress_mode: 'task_completion',
    custom_value: null,
    custom_target: null,
    custom_unit: '',
    progress_percent: 50,
    progress_null_reason: null,
    completed_at: null,
    completed_early: false,
    paused_at: null,
    archived_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    linked_tasks: { total: 2, done: 1, todo: 1, cancelled: 0 },
    linked_milestones: { total: 4, done: 2, pending: 2, next_due_date: null },
    invested_minutes: 120,
    invested_focus_sessions: 2,
    habit_checkin_count: 0,
    ai_delegation_count: 0,
    links: [],
    ...overrides,
  };
}

function makeAllocation(overrides: Partial<WeeklyPlanAllocation> = {}): WeeklyPlanAllocation {
  return {
    allocation_id: 'alloc-1',
    date: '2026-01-06',
    start_time: '09:00',
    end_time: '10:00',
    minutes: 60,
    task_id: 'task-1',
    title: '任务一',
    goal_id: null,
    goal_title: null,
    is_focus: true,
    reason: '推荐',
    ...overrides,
  };
}

function makePlan(allocations: WeeklyPlanAllocation[]): WeeklyPlan {
  return {
    id: 'plan-1',
    week_start: '2026-01-05',
    week_end: '2026-01-11',
    status: 'preview',
    method: 'local',
    baseline_version: 'a'.repeat(64),
    created_at: '2026-01-05T00:00:00.000Z',
    updated_at: '2026-01-05T00:00:00.000Z',
    confirmed_at: null,
    summary: {
      previous_week_leftovers: { count: 0, minutes: 0, items: [] },
      due_goals: [],
      due_milestones: [],
      fixed_events: [],
      daily_capacity: getWeekDateList('2026-01-05').map((date) => ({
        date,
        work_start: '09:00',
        work_end: '18:00',
        fixed_minutes: 0,
        available_minutes: 480,
        buffer_minutes: 96,
        allocatable_minutes: 384,
        is_past: date < '2026-01-06',
      })),
      totals: {
        available_minutes: 2880,
        buffer_minutes: 576,
        allocatable_minutes: 2304,
        planned_minutes: allocations.reduce((sum, a) => sum + a.minutes, 0),
        unallocated_minutes: 0,
      },
    },
    focus_items: [],
    allocations,
    deferred: [],
    previous_week_suggestions: [],
    notes: [],
  };
}

function makeDraft(): GoalDecompositionDraft {
  return {
    goal: {
      title: '上线个人工作台 v1.4',
      description: '',
      period_type: 'quarter',
      period_start: '2026-01-01',
      period_end: '2026-03-31',
      deadline: null,
      priority: 'high',
      progress_mode: 'task_completion',
      custom_value: null,
      custom_target: null,
      custom_unit: '',
    },
    milestones: [
      { temp_id: 'm1', title: '完成设计', due_date: '2026-01-20', sort_order: 0 },
    ],
    tasks: [
      {
        temp_id: 't1',
        title: '数据模型设计',
        description: '',
        estimated_minutes: 60,
        priority: 'high',
        due_date: '2026-01-10',
        depends_on: [],
        delegatable: false,
        delegate_hint: null,
        first_week: true,
      },
      {
        temp_id: 't2',
        title: '前端页面实现',
        description: '',
        estimated_minutes: 120,
        priority: 'medium',
        due_date: '2026-01-20',
        depends_on: ['t1'],
        delegatable: true,
        delegate_hint: '交付页面与截图',
        first_week: true,
      },
    ],
    first_week_plan: {
      week_start: '2026-01-05',
      week_end: '2026-01-11',
      items: [
        { temp_id: 't1', date: '2026-01-06', suggested_minutes: 60 },
        { temp_id: 't2', date: '2026-01-07', suggested_minutes: 90 },
      ],
      total_minutes: 999,
      note: '',
    },
  };
}

describe('goals v1.4 engine', () => {
  it('resolves goal period rules consistently with backend contract', () => {
    expect(resolveGoalPeriod({ period_type: 'year', period_start: '2026-01-01' })).toMatchObject({
      ok: true,
      period_end: '2026-12-31',
    });
    expect(resolveGoalPeriod({ period_type: 'year', period_start: '2026-02-01' }).ok).toBe(false);
    expect(resolveGoalPeriod({ period_type: 'quarter', period_start: '2026-04-01' })).toMatchObject({
      ok: true,
      period_end: '2026-06-30',
    });
    expect(resolveGoalPeriod({ period_type: 'month', period_start: '2026-02-01' })).toMatchObject({
      ok: true,
      period_end: '2026-02-28',
    });
    expect(resolveGoalPeriod({ period_type: 'custom', period_start: '2026-01-01' }).ok).toBe(false);
    expect(
      resolveGoalPeriod({ period_type: 'custom', period_start: '2026-01-10', period_end: '2026-01-01' }).ok,
    ).toBe(false);
    expect(
      resolveGoalPeriod({ period_type: 'custom', period_start: '2026-01-01', period_end: '2026-01-31' }),
    ).toMatchObject({ ok: true, period_end: '2026-01-31' });
  });

  it('validates deadline inside period', () => {
    expect(
      validateDeadlineInPeriod({ period_start: '2026-01-01', period_end: '2026-03-31', deadline: null }),
    ).toBeNull();
    expect(
      validateDeadlineInPeriod({
        period_start: '2026-01-01',
        period_end: '2026-03-31',
        deadline: '2026-04-01',
      }),
    ).toBe('截止日期必须位于目标周期内');
  });

  it('formats task-completion and custom-value progress including null reasons', () => {
    expect(formatGoalProgress(makeGoal({ progress_percent: 60 }))).toEqual({
      percent: 60,
      text: '60%',
      nullReasonText: null,
    });
    const noTasks = formatGoalProgress(
      makeGoal({ progress_percent: null, progress_null_reason: 'no_linked_tasks' }),
    );
    expect(noTasks.percent).toBeNull();
    expect(noTasks.nullReasonText).toContain('关联任务');
    const custom = formatGoalProgress(
      makeGoal({
        progress_mode: 'custom_value',
        custom_value: 3,
        custom_target: 10,
        custom_unit: '章',
        progress_percent: 30,
      }),
    );
    expect(custom).toEqual({ percent: 30, text: '3 / 10章 · 30%', nullReasonText: null });
  });

  it('computes weekly goal overview filtering to goals intersecting this week', () => {
    const weekStart = getMondayOf('2026-01-07');
    expect(weekStart).toBe('2026-01-05');
    const overview = computeWeeklyGoalOverview(
      [
        makeGoal({ id: 'g1', progress_percent: 40, invested_minutes: 60 }),
        makeGoal({ id: 'g2', status: 'paused', progress_percent: 80, invested_minutes: 30 }),
        makeGoal({
          id: 'g3',
          period_start: '2025-01-01',
          effective_deadline: '2025-12-31',
        }),
        makeGoal({ id: 'g4', status: 'completed' }),
      ],
      weekStart,
    );
    expect(overview.items.map((g) => g.id)).toEqual(['g1', 'g2']);
    expect(overview.averagePercent).toBe(60);
    expect(overview.totalInvestedMinutes).toBe(90);
    expect(overview.milestonesDone).toBe(4);
    expect(overview.milestonesTotal).toBe(8);
  });

  it('moves allocations across allowed days and rejects past/out-of-week/overlap', () => {
    const a1 = makeAllocation({ allocation_id: 'a1', date: '2026-01-06', start_time: '09:00', end_time: '10:00' });
    const a2 = makeAllocation({
      allocation_id: 'a2',
      task_id: 'task-2',
      title: '任务二',
      date: '2026-01-07',
      start_time: '09:00',
      end_time: '10:00',
    });
    const bounds = { today: '2026-01-06', weekStart: '2026-01-05', weekEnd: '2026-01-11' };
    const moved = moveAllocationToDate([a1, a2], 'a2', '2026-01-06', bounds);
    expect(moved.ok).toBe(false);
    expect(moved.error).toContain('重叠');
    const ok = moveAllocationToDate([a1, a2], 'a2', '2026-01-08', bounds);
    expect(ok.ok).toBe(true);
    expect(ok.allocations.find((a) => a.allocation_id === 'a2')?.date).toBe('2026-01-08');
    expect(moveAllocationToDate([a1, a2], 'a2', '2026-01-05', bounds).ok).toBe(false);
    expect(moveAllocationToDate([a1, a2], 'a2', '2026-01-12', bounds).ok).toBe(false);
  });

  it('validates weekly edits: overlap, overload, focus limit and past dates', () => {
    const allocations = [
      makeAllocation({ allocation_id: 'a1', task_id: 't1', date: '2026-01-06', start_time: '09:00', end_time: '11:00', minutes: 120 }),
      makeAllocation({ allocation_id: 'a2', task_id: 't2', date: '2026-01-06', start_time: '10:00', end_time: '12:00', minutes: 120 }),
    ];
    const plan = makePlan(allocations);
    const focus = deriveDailyFocusFromAllocations(allocations, getWeekDateList('2026-01-05'));
    const result = validateWeeklyPlanEdits(plan, allocations, focus, '2026-01-06');
    expect(result.errors.some((e) => e.includes('重叠'))).toBe(true);

    const heavy = [
      makeAllocation({ allocation_id: 'b1', task_id: 't1', date: '2026-01-06', start_time: '09:00', end_time: '17:00', minutes: 480 }),
    ];
    const heavyResult = validateWeeklyPlanEdits(makePlan(heavy), heavy, [], '2026-01-06');
    expect(heavyResult.errors).toEqual([]);
    expect(heavyResult.overload).toBe(true);
    expect(heavyResult.warnings.some((w) => w.includes('超载'))).toBe(true);

    const past = [makeAllocation({ allocation_id: 'p1', date: '2026-01-05' })];
    const pastResult = validateWeeklyPlanEdits(makePlan(past), past, [], '2026-01-06');
    expect(pastResult.errors.some((e) => e.includes('已过去'))).toBe(true);
  });

  it('detects focus changes in diff and builds deterministic idempotent weekly apply payload', () => {
    const baseline = [makeAllocation({ allocation_id: 'a1', is_focus: true })];
    const plan = makePlan(baseline);
    const edited = [{ ...baseline[0]!, date: '2026-01-08' }, makeAllocation({ allocation_id: 'a2', task_id: 't2', title: '任务二', is_focus: false })];
    const diff = diffAllocations(
      plan.allocations,
      edited,
      deriveDailyFocusFromAllocations(plan.allocations, getWeekDateList(plan.week_start)),
      deriveDailyFocusFromAllocations(edited, getWeekDateList(plan.week_start)),
    );
    expect(diff.hasChanges).toBe(true);
    expect(diff.entries.some((e) => e.kind === 'moved')).toBe(true);
    expect(diff.entries.some((e) => e.kind === 'added')).toBe(true);
    expect(diff.entries.some((e) => e.kind === 'focus_changed')).toBe(true);

    const focus = deriveDailyFocusFromAllocations(edited, getWeekDateList(plan.week_start)).filter(
      (row) => row.date >= '2026-01-06',
    );
    const input1 = buildWeeklyApplyInput(plan, edited, focus);
    const input2 = buildWeeklyApplyInput(plan, edited, focus);
    expect(input1.idempotency_key).toBe(input2.idempotency_key);
    expect(input1.idempotency_key).toMatch(/^weekly-2026-01-05-[a-f0-9]{16}$/);
    expect(input1.items).toHaveLength(2);
    expect(input1.daily_focus?.every((row) => row.date >= '2026-01-06')).toBe(true);
    expect(input1.write_events).toBe(true);
    expect(input1.write_daily_plans).toBe(true);
  });

  it('omits empty items when all allocations removed to satisfy backend min(1)', () => {
    const plan = makePlan([makeAllocation()]);
    const input = buildWeeklyApplyInput(plan, [], []);
    expect(input.items).toBeUndefined();
    expect(input.daily_focus).toEqual([]);
  });

  it('builds deterministic replan apply input with baseline and trigger', () => {
    const preview: ReplanPreviewResponse = {
      week_start: '2026-01-05',
      week_end: '2026-01-11',
      today: '2026-01-06',
      baseline_version: 'b'.repeat(64),
      trigger: 'urgent_insert',
      detected: {},
      changes: [
        {
          change_id: 'c1',
          action: 'move',
          task_id: 't1',
          event_id: 'e1',
          title: '任务一',
          before: { event_id: 'e1', date: '2026-01-07', start_time: '09:00', end_time: '10:00', due_date: null },
          after: { date: '2026-01-08', start_time: '09:00', end_time: '10:00', due_date: null },
          minutes_delta: 0,
          reason: '紧急插入',
          impact: '顺延一天',
          date: '2026-01-08',
          start_time: '09:00',
          end_time: '10:00',
        },
      ],
      preserved: { fixed_events: [], past_dates: ['2026-01-05'], note: '' },
      next_actions: [],
      summary: { available_minutes: 480, allocated_minutes: 60, reclaimed_minutes: 0, deferred_minutes: 0, overload: false },
    };
    const input = buildReplanApplyInput(preview);
    expect(input.baseline_version).toBe(preview.baseline_version);
    expect(input.trigger).toBe('urgent_insert');
    expect(input.changes).toHaveLength(1);
    expect(input.changes[0]).toMatchObject({ action: 'move', task_id: 't1', date: '2026-01-08' });
    expect(input.idempotency_key).toBe(buildReplanApplyInput(preview).idempotency_key);
    expect(input.idempotency_key).toMatch(/^replan-2026-01-05-urgent_insert-[a-f0-9]{16}$/);
  });

  it('validates decomposition draft including dependency cycles and first-week refs', () => {
    const draft = makeDraft();
    expect(validateDecompositionDraft(draft).ok).toBe(true);
    const recalculated = recalcFirstWeekTotal(draft);
    expect(recalculated.first_week_plan.total_minutes).toBe(150);

    const cyclic = makeDraft();
    cyclic.tasks[0]!.depends_on = ['t2'];
    expect(hasDependencyCycle(cyclic.tasks)).toBe(true);
    const cyclicCheck = validateDecompositionDraft(cyclic);
    expect(cyclicCheck.ok).toBe(false);
    expect(cyclicCheck.errors.some((e) => e.includes('依赖'))).toBe(true);

    const badRef = makeDraft();
    badRef.first_week_plan.items.push({ temp_id: 't-missing', date: '2026-01-08', suggested_minutes: 30 });
    expect(validateDecompositionDraft(badRef).errors.some((e) => e.includes('t-missing'))).toBe(true);

    const badMinutes = makeDraft();
    badMinutes.tasks[0]!.estimated_minutes = 2;
    expect(validateDecompositionDraft(badMinutes).errors.some((e) => e.includes('5-1440'))).toBe(true);

    expect(buildDecompositionApplyKey(draft)).toBe(buildDecompositionApplyKey(makeDraft()));
    expect(buildDecompositionApplyKey(draft)).toMatch(/^decompose-[a-f0-9]{16}$/);
  });

  it('formats goal insights rates without mis-scaling percent values', () => {
    const rate = (value: number | null, null_reason?: GoalInsightsRate['null_reason']): GoalInsightsRate => ({
      numerator: value === null ? (null_reason === 'zero_denominator' ? 0 : null) : 1,
      denominator: value === null ? (null_reason === 'zero_denominator' ? 0 : null) : 1,
      value,
      unit: 'percent',
      ...(null_reason ? { null_reason } : {}),
    });
    expect(formatRatePercent(rate(1))).toBe('1%');
    expect(formatRatePercent(rate(0.5))).toBe('0.5%');
    expect(formatRatePercent(rate(66.7))).toBe('66.7%');
    expect(formatRatePercent(rate(null, 'zero_denominator'))).toBe('—（分母为 0）');
    expect(formatRatePercent(rate(null, 'no_recorded_days'))).toBe('—（无记录）');
  });

  it('classifies unavailable endpoints and conflicts from ApiError', () => {
    expect(isEndpointUnavailableError(new ApiError(404, 'NOT_FOUND', '接口不存在'))).toBe(true);
    expect(isEndpointUnavailableError(new ApiError(404, 'NOT_FOUND', '目标不存在'))).toBe(false);
    expect(isEndpointUnavailableError(new ApiError(503, 'UNAVAILABLE', 'busy'))).toBe(true);
    expect(isEndpointUnavailableError(new TypeError('fetch failed'))).toBe(true);
    expect(isConflictError(new ApiError(409, 'CONFLICT', '基线变化'))).toBe(true);
    expect(isConflictError(new ApiError(400, 'BAD_REQUEST', 'bad'))).toBe(false);
    expect(describeV14Error(new ApiError(404, 'NOT_FOUND', '接口不存在'), '失败')).toContain('尚未就绪');
    expect(describeV14Error(new ApiError(409, 'CONFLICT', '数据已变化'), '失败')).toBe('数据已变化');
  });
});

describe('goals v1.4 api adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('uses centralized endpoints and unwraps data envelopes', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: { id: 'plan-1', week_start: '2026-01-05' } }, 201));
    vi.stubGlobal('fetch', fetchMock);

    const plan = await v14Api.previewWeeklyPlan({ week_start: '2026-01-05', buffer_ratio: 0.2 });
    expect(plan.id).toBe('plan-1');
    expect(fetchMock).toHaveBeenCalledWith(
      V14_ENDPOINTS.weeklyPlanPreview,
      expect.objectContaining({ method: 'POST' }),
    );

    const replanFetch = vi.fn(async () => jsonResponse({ data: { week_start: '2026-01-05' } }));
    vi.stubGlobal('fetch', replanFetch);
    await v14Api.previewReplan({ trigger: 'week_unreachable', week_start: '2026-01-05' });
    expect(replanFetch).toHaveBeenCalledWith(
      '/api/weekly-plans/replan/preview',
      expect.objectContaining({ method: 'POST' }),
    );

    const insightsFetch = vi.fn(async () => jsonResponse({ data: { goals: [] } }));
    vi.stubGlobal('fetch', insightsFetch);
    await v14Api.getGoalInsights({ period: 'custom', start: '2026-01-01', end: '2026-01-31' });
    expect(insightsFetch).toHaveBeenCalledWith(
      '/api/insights/goals?period=custom&start=2026-01-01&end=2026-01-31',
      expect.anything(),
    );
  });

  it('maps 404 route-missing envelope to unavailable v1.4 error', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404),
    );
    vi.stubGlobal('fetch', fetchMock);
    let caught: unknown;
    try {
      await v14Api.listGoals();
    } catch (err) {
      caught = err;
    }
    expect(isEndpointUnavailableError(caught)).toBe(true);
    expect(describeV14Error(caught, '加载目标失败')).toContain('尚未就绪');
  });

  it('surfaces 409 baseline conflicts for weekly apply', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: 'CONFLICT', message: '基线版本不匹配，请重新获取周计划预览' } }, 409),
    );
    vi.stubGlobal('fetch', fetchMock);
    let caught: unknown;
    try {
      await v14Api.applyWeeklyPlan('plan-1', {
        baseline_version: 'a'.repeat(64),
        idempotency_key: 'weekly-2026-01-05-test',
      });
    } catch (err) {
      caught = err;
    }
    expect(isConflictError(caught)).toBe(true);
    expect(describeV14Error(caught, '应用失败')).toContain('基线版本不匹配');
  });

  it('builds goal detail, milestone and link endpoints with encoded ids', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: { id: 'g 1' } }));
    vi.stubGlobal('fetch', fetchMock);
    await v14Api.pauseGoal('g 1');
    expect(fetchMock).toHaveBeenLastCalledWith('/api/goals/g%201/pause', expect.objectContaining({ method: 'POST' }));
    await v14Api.updateMilestone('g 1', 'm 2', { status: 'done' });
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/goals/g%201/milestones/m%202',
      expect.objectContaining({ method: 'PATCH' }),
    );
    await v14Api.removeLink('g 1', 'l 3');
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/goals/g%201/links/l%203',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
