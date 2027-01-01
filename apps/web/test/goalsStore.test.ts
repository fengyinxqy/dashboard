import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import { v14Api } from '@/modules/goals/api';
import type { Goal, GoalDetail, GoalListResult } from '@/modules/goals/types';
import { useGoalsStore } from '@/stores/goals';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeGoal(id: string, overrides: Partial<Goal> = {}): Goal {
  return {
    id,
    title: `目标 ${id}`,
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
    linked_milestones: { total: 2, done: 1, pending: 1, next_due_date: null },
    invested_minutes: 60,
    invested_focus_sessions: 1,
    habit_checkin_count: 0,
    ai_delegation_count: 0,
    links: [],
    ...overrides,
  };
}

function makeDetail(id: string): GoalDetail {
  return {
    ...makeGoal(id),
    milestones: [
      {
        id: `m-${id}`,
        goal_id: id,
        title: '里程碑',
        due_date: '2026-01-20',
        status: 'pending',
        sort_order: 0,
        completed_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ],
  };
}

describe('goals store async race protection', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the newer full goal list when an earlier ensureLoaded active query resolves later', async () => {
    const activeDeferred = deferred<GoalListResult>();
    const fullDeferred = deferred<GoalListResult>();
    const listSpy = vi
      .spyOn(v14Api, 'listGoals')
      .mockImplementationOnce(() => activeDeferred.promise)
      .mockImplementationOnce(() => fullDeferred.promise);

    const store = useGoalsStore();
    const activeRequest = store.ensureLoaded();
    const fullRequest = store.fetchGoals({ limit: 500 });

    expect(listSpy).toHaveBeenNthCalledWith(1, { status: 'active', limit: 200 });
    expect(listSpy).toHaveBeenNthCalledWith(2, { limit: 500 });
    expect(store.loading).toBe(true);

    fullDeferred.resolve({ data: [makeGoal('g-full')], total: 1 });
    await fullRequest;
    expect(store.goals.map((g) => g.id)).toEqual(['g-full']);
    expect(store.total).toBe(1);
    expect(store.loading).toBe(false);
    expect(store.lastLoadedAt).toBeGreaterThan(0);

    activeDeferred.resolve({ data: [makeGoal('g-active')], total: 1 });
    await activeRequest;
    expect(store.goals.map((g) => g.id)).toEqual(['g-full']);
    expect(store.total).toBe(1);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
  });

  it('ignores a stale list error after a newer request wins', async () => {
    const staleDeferred = deferred<GoalListResult>();
    const freshDeferred = deferred<GoalListResult>();
    vi.spyOn(v14Api, 'listGoals')
      .mockImplementationOnce(() => staleDeferred.promise)
      .mockImplementationOnce(() => freshDeferred.promise);

    const store = useGoalsStore();
    const first = store.fetchGoals({ limit: 500 });
    const second = store.fetchGoals({ status: 'active', limit: 200 }, { silent: true });

    freshDeferred.resolve({ data: [makeGoal('g-fresh')], total: 1 });
    await second;
    expect(store.goals.map((g) => g.id)).toEqual(['g-fresh']);
    expect(store.loading).toBe(false);

    staleDeferred.reject(new ApiError(500, 'INTERNAL_ERROR', '旧请求失败'));
    await first;
    expect(store.goals.map((g) => g.id)).toEqual(['g-fresh']);
    expect(store.error).toBeNull();
    expect(store.available).toBe(true);
  });

  it('keeps the latest goal detail when responses resolve out of order', async () => {
    const detailA = deferred<GoalDetail>();
    const detailB = deferred<GoalDetail>();
    vi.spyOn(v14Api, 'getGoal')
      .mockImplementationOnce(() => detailA.promise)
      .mockImplementationOnce(() => detailB.promise);

    const store = useGoalsStore();
    const requestA = store.fetchDetail('goal-a');
    const requestB = store.fetchDetail('goal-b');
    expect(store.detailLoading).toBe(true);

    detailB.resolve(makeDetail('goal-b'));
    await requestB;
    expect(store.detail?.id).toBe('goal-b');
    expect(store.detailLoading).toBe(false);

    detailA.resolve(makeDetail('goal-a'));
    await requestA;
    expect(store.detail?.id).toBe('goal-b');
    expect(store.detailLoading).toBe(false);
  });

  it('ignores a pending detail response after resetDetail', async () => {
    const pending = deferred<GoalDetail>();
    vi.spyOn(v14Api, 'getGoal').mockImplementationOnce(() => pending.promise);

    const store = useGoalsStore();
    const request = store.fetchDetail('goal-a');
    store.resetDetail();
    expect(store.detail).toBeNull();
    expect(store.detailLoading).toBe(false);

    pending.resolve(makeDetail('goal-a'));
    await request;
    expect(store.detail).toBeNull();
    expect(store.detailLoading).toBe(false);
  });
});
