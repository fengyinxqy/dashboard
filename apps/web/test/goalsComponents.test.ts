import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRenderer,
  defineComponent,
  h,
  nextTick,
  reactive,
  ssrContextKey,
  unref,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { ApiError } from '@/api/client';
import { api } from '@/api/endpoints';
import { v14Api } from '@/modules/goals/api';
import type {
  Goal,
  GoalDecomposeApplyResponse,
  GoalDecomposePreviewResponse,
  GoalDecompositionDraft,
  GoalDetail,
  GoalInsightsResponse,
  ReplanApplyResult,
  ReplanChange,
  ReplanPreviewResponse,
  ReplanTrigger,
  WeeklyPlan,
  WeeklyPlanAllocation,
} from '@/modules/goals/types';

const { messageMocks, dialogMocks, modalEvents } = vi.hoisted(() => ({
  modalEvents: vi.fn(),
  messageMocks: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
  dialogMocks: {
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('naive-ui', async () => {
  const { defineComponent: define, h: createVNode } = await import('vue');
  const names = [
    'NAlert',
    'NButton',
    'NDatePicker',
    'NEmpty',
    'NForm',
    'NFormItem',
    'NInput',
    'NInputNumber',
    'NModal',
    'NPopconfirm',
    'NRadio',
    'NRadioGroup',
    'NSelect',
    'NSkeleton',
    'NSpace',
    'NTag',
    'NTimePicker',
  ];
  const stubs: Record<string, unknown> = {};
  for (const name of names) {
    stubs[name] = define({
      name,
      setup(_props, { slots, emit, attrs }) {
        if (name === 'NModal') modalEvents(attrs, () => emit('update:show', false));
        return () => createVNode('div', [slots.default?.()]);
      },
    });
  }
  return {
    ...stubs,
    useMessage: () => messageMocks,
    useDialog: () => dialogMocks,
  };
});

vi.mock('vue-router', () => ({ useRouter: () => ({}), RouterLink: 'a' }));
vi.mock('grid-layout-plus', () => ({ GridItem: 'div', GridLayout: 'div' }));
import { useDashboardStore } from '@/stores/dashboard';
import { useGoalsStore } from '@/stores/goals';
import TodayView from '@/views/TodayView.vue';
import GoalModal from '@/modules/goals/GoalModal.vue';
import GoalDecomposeModal from '@/modules/goals/GoalDecomposeModal.vue';
import GoalDetailModal from '@/modules/goals/GoalDetailModal.vue';
import ReplanModal from '@/modules/goals/ReplanModal.vue';
import WeeklyPlanModal from '@/modules/goals/WeeklyPlanModal.vue';

interface FakeNode {
  type: 'el' | 'text' | 'comment';
  tag?: string;
  text: string;
  props: Record<string, unknown>;
  children: FakeNode[];
  parent: FakeNode | null;
}

function createFakeRenderer() {
  return createRenderer<FakeNode, FakeNode>({
    patchProp(el, key, _prevValue, nextValue) {
      if (nextValue === undefined || nextValue === null) {
        delete el.props[key];
      } else {
        el.props[key] = nextValue;
      }
    },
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
    createElement: (tag) => ({ type: 'el', tag, text: '', props: {}, children: [], parent: null }),
    createText: (text) => ({ type: 'text', text, props: {}, children: [], parent: null }),
    createComment: (text) => ({ type: 'comment', text, props: {}, children: [], parent: null }),
    setText(node, text) {
      node.text = text;
    },
    setElementText(node, text) {
      node.children = text ? [{ type: 'text', text, props: {}, children: [], parent: node }] : [];
    },
    parentNode: (node) => node.parent,
    nextSibling(node) {
      if (!node.parent) return null;
      const idx = node.parent.children.indexOf(node);
      return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
    },
  });
}

async function flushPromises(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mountedApps: Array<() => void> = [];

function mountWithSetup<Props extends Record<string, unknown>>(
  component: Record<string, unknown>,
  initialProps: Props,
  listeners: Record<string, (...args: unknown[]) => void> = {},
) {
  const state = reactive({ ...initialProps }) as Props;
  let setupState: Record<string, any> = {};
  const Wrapped = {
    ...component,
    render(
      _ctx: unknown,
      _cache: unknown,
      _props: unknown,
      $setup: Record<string, any>,
    ) {
      setupState = $setup;
      return h('div', { class: 'goals-test-root' });
    },
  };
  const Host = defineComponent({
    setup() {
      return () => h(Wrapped as never, { ...state, ...listeners });
    },
  });
  const renderer = createFakeRenderer();
  const root: FakeNode = { type: 'el', tag: 'root', text: '', props: {}, children: [], parent: null };
  const app = renderer.createApp(Host);
  app.provide(ssrContextKey, { modules: new Set() });
  app.mount(root);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    app.unmount();
  };
  mountedApps.push(unmount);
  const setProp = async <K extends keyof Props>(key: K, value: Props[K]) => {
    state[key] = value;
    await flushPromises();
  };
  return {
    state,
    setProp,
    renderHtml: () => renderToString(h({ ...component, setup: () => setupState }, state), { modules: new Set() }),
    get setup() {
      return setupState;
    },
    unmount,
  };
}

function makeGoalDetail(id: string, title = `目标 ${id}`): GoalDetail {
  const goal: Goal = {
    id,
    title,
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
    linked_milestones: { total: 1, done: 0, pending: 1, next_due_date: '2026-01-20' },
    invested_minutes: 60,
    invested_focus_sessions: 1,
    habit_checkin_count: 0,
    ai_delegation_count: 0,
    links: [],
  };
  return {
    ...goal,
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

function makeAllocation(overrides: Partial<WeeklyPlanAllocation> = {}): WeeklyPlanAllocation {
  return {
    allocation_id: 'a1',
    date: '2026-01-06',
    start_time: '09:00',
    end_time: '10:00',
    minutes: 60,
    task_id: 't1',
    title: '任务一',
    goal_id: null,
    goal_title: null,
    is_focus: true,
    reason: '推荐',
    ...overrides,
  };
}

function makeWeeklyPlan(): WeeklyPlan {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10', '2026-01-11'];
  const allocations = [
    makeAllocation({ allocation_id: 'a1', task_id: 't1', title: '任务一', date: '2026-01-06', start_time: '09:00', end_time: '10:00', minutes: 60 }),
    makeAllocation({ allocation_id: 'a2', task_id: 't2', title: '任务二', date: '2026-01-06', start_time: '13:00', end_time: '14:00', minutes: 60, is_focus: false }),
  ];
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
      fixed_events: [
        { event_id: 'ev-1', title: '客户会议', date: '2026-01-07', start_time: '09:30', end_time: '10:30', all_day: false, task_id: null, minutes: 60, fixed: true },
      ],
      daily_capacity: dates.map((date) => ({
        date,
        work_start: '09:00',
        work_end: '18:00',
        fixed_minutes: date === '2026-01-07' ? 60 : 0,
        available_minutes: 480,
        buffer_minutes: 96,
        allocatable_minutes: 384,
        is_past: date < '2026-01-06',
      })),
      totals: {
        available_minutes: 2880,
        buffer_minutes: 576,
        allocatable_minutes: 2304,
        planned_minutes: 120,
        unallocated_minutes: 2184,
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
    milestones: [{ temp_id: 'm1', title: '完成设计', due_date: '2026-01-20', sort_order: 0 }],
    tasks: [
      {
        temp_id: 't1',
        title: '数据模型设计',
        description: '',
        estimated_minutes: 60,
        priority: 'high',
        due_date: '2026-01-10',
        depends_on: [],
        delegatable: true,
        delegate_hint: '交付设计文档',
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
      total_minutes: 150,
      note: '',
    },
  };
}

function previewResponse(
  draft: GoalDecompositionDraft,
  overrides: Partial<GoalDecomposePreviewResponse> = {},
): GoalDecomposePreviewResponse {
  return {
    method: 'local',
    ai: { requested: false, status: 'not_requested', message: null },
    draft,
    warnings: [],
    ...overrides,
  };
}

function applyResponse(draft: GoalDecompositionDraft): GoalDecomposeApplyResponse {
  return {
    goal: makeGoalDetail('goal-created', draft.goal.title),
    milestones: [
      {
        id: 'ms-1',
        goal_id: 'goal-created',
        title: '完成设计',
        due_date: '2026-01-20',
        status: 'pending',
        sort_order: 0,
        completed_at: null,
        created_at: '2026-01-06T00:00:00.000Z',
        updated_at: '2026-01-06T00:00:00.000Z',
      },
    ],
    tasks: [
      {
        id: 'task-1',
        title: '数据模型设计',
        status: 'todo',
        priority: 'high',
        due_date: '2026-01-10',
        estimated_minutes: 60,
        temp_id: 't1',
        depends_on_task_ids: [],
      },
      {
        id: 'task-2',
        title: '前端页面实现',
        status: 'todo',
        priority: 'medium',
        due_date: '2026-01-20',
        estimated_minutes: 120,
        temp_id: 't2',
        depends_on_task_ids: ['task-1'],
      },
    ],
    dependencies: [{ task_id: 'task-2', depends_on_task_id: 'task-1' }],
    first_week_plan: draft.first_week_plan,
    delegatable_task_ids: ['task-1', 'task-2'],
    deduplicated: false,
  };
}

function makeReplanPreview(
  trigger: ReplanTrigger,
  options: { baseline?: string; changeId?: string; taskId?: string; title?: string } = {},
): ReplanPreviewResponse {
  const change: ReplanChange = {
    change_id: options.changeId ?? 'c1',
    action: 'move',
    task_id: options.taskId ?? 't1',
    event_id: 'e1',
    title: options.title ?? '任务一',
    before: { event_id: 'e1', date: '2026-01-07', start_time: '09:00', end_time: '10:00', due_date: null },
    after: { date: '2026-01-08', start_time: '09:00', end_time: '10:00', due_date: null },
    minutes_delta: 0,
    reason: '调整原因',
    impact: '顺延一天',
    date: '2026-01-08',
    start_time: '09:00',
    end_time: '10:00',
  };
  return {
    week_start: '2026-01-05',
    week_end: '2026-01-11',
    today: '2026-01-06',
    baseline_version: options.baseline ?? 'b'.repeat(64),
    trigger,
    detected: {},
    changes: [change],
    preserved: { fixed_events: [], past_dates: ['2026-01-05'], note: '固定日程保持不变' },
    next_actions: [],
    summary: { available_minutes: 480, allocated_minutes: 60, reclaimed_minutes: 0, deferred_minutes: 0, overload: false },
  };
}

function makeReplanApplyResult(preview: ReplanPreviewResponse): ReplanApplyResult {
  return {
    ...preview,
    applied: {
      created_events: [],
      moved_events: [],
      released_event_ids: [],
      deferred_tasks: [],
      kept_task_ids: [],
      deduplicated_items: [],
    },
    deduplicated: false,
    applied_at: '2026-01-06T00:30:00.000Z',
  };
}

describe('goals UI component closed-loop flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    while (mountedApps.length > 0) mountedApps.pop()?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['quarter', '2026-04-01', '2026-06-30'],
    ['month', '2028-02-01', '2028-02-29'],
    ['year', '2031-01-01', '2031-12-31'],
    ['quarter', '2027-01-01', '2027-03-31'],
  ])('GoalModal derives and saves %s starting %s', async (type, start, end) => {
    const save = vi.spyOn(v14Api, 'updateGoal').mockResolvedValue(makeGoalDetail('g'));
    const modal = mountWithSetup(GoalModal as never, { show: true, goal: makeGoalDetail('g') });
    modal.setup.handlePeriodTypeChange(type);
    modal.setup.form.period_start = start;
    await nextTick();
    expect(modal.setup.form.period_end).toBe(end);
    await modal.setup.handleSubmit();
    expect(save).toHaveBeenCalledWith('g', expect.objectContaining({ period_start: start, period_end: end }));
  });

  it('GoalModal keeps custom end dates and validates deadlines against the new range', async () => {
    const save = vi.spyOn(v14Api, 'createGoal').mockResolvedValue(makeGoalDetail('g'));
    const modal = mountWithSetup(GoalModal as never, { show: true });
    modal.setup.handlePeriodTypeChange('custom');
    Object.assign(modal.setup.form, { title: '目标', period_start: '2026-12-10', period_end: '2027-01-03', deadline: '2027-01-04' });
    await modal.setup.handleSubmit();
    expect(save).not.toHaveBeenCalled();
    modal.setup.form.deadline = null;
    await modal.setup.handleSubmit();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ period_end: '2027-01-03' }));
  });

  it.each([true, false])('GoalDecomposeModal blocks creation during regeneration (fails=%s)', async (fails) => {
    const next = deferred<GoalDecomposePreviewResponse>();
    vi.spyOn(v14Api, 'previewDecomposition').mockResolvedValueOnce(previewResponse(makeDraft())).mockReturnValueOnce(next.promise);
    const apply = vi.spyOn(v14Api, 'applyDecomposition').mockImplementation(async ({ draft }) => applyResponse(draft));
    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = 'A';
    await modal.setup.generatePreview();
    modal.setup.text = 'B';
    const loading = modal.setup.generatePreview();
    await modal.setup.applyDecomposition();
    expect(apply).not.toHaveBeenCalled();
    const b = makeDraft();
    b.tasks[0]!.description = 'B 任务';
    if (fails) next.reject(new Error('生成失败'));
    else next.resolve(previewResponse(b));
    await loading;
    await modal.setup.applyDecomposition();
    if (fails) expect(apply).not.toHaveBeenCalled();
    else expect(apply.mock.calls[0]![0].draft.tasks[0]!.description).toBe('B 任务');
  });

  it('GoalDecomposeModal delegates only the submitted snapshot and unlocks after a failed create', async () => {
    const draft = makeDraft();
    draft.tasks[0]!.description = '提交时说明';
    const preview = vi.spyOn(v14Api, 'previewDecomposition').mockResolvedValue(previewResponse(draft));
    const pending = deferred<GoalDecomposeApplyResponse>();
    const apply = vi.spyOn(v14Api, 'applyDecomposition').mockRejectedValueOnce(new Error('提交失败')).mockReturnValueOnce(pending.promise);
    const delegate = vi.spyOn(api, 'createAiDelegation').mockResolvedValue({ created: true, data: { id: 'd1', status: 'running' } as never });
    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = 'A';
    await modal.setup.generatePreview();
    await modal.setup.applyDecomposition();
    expect(modal.setup.error).toContain('提交失败');
    expect(modal.setup.delegatableTasks).toEqual([]);
    const creating = modal.setup.applyDecomposition();
    await modal.setup.generatePreview();
    expect(preview).toHaveBeenCalledTimes(1);
    Object.assign(modal.setup.draft.tasks[0], { description: '未提交说明', delegate_hint: '未提交交付物' });
    pending.resolve(applyResponse(draft));
    await creating;
    modal.setup.selectedDelegations = ['task-1'];
    await modal.setup.confirmDelegations();
    expect(delegate).toHaveBeenCalledWith(expect.objectContaining({ source_task_id: 'task-1', description: '提交时说明', expected_deliverable: '交付设计文档' }));
    expect(apply.mock.calls[1]![0].draft.tasks[0]!.description).toBe('提交时说明');
    expect(await modal.renderHtml()).toContain('尚未排入日程');
  });

  it.each([true, false])('GoalDecomposeModal retries only the failed delegation by ID (created=%s)', async (created) => {
    vi.spyOn(v14Api, 'previewDecomposition').mockResolvedValue(previewResponse(makeDraft()));
    vi.spyOn(v14Api, 'applyDecomposition').mockResolvedValue(applyResponse(makeDraft()));
    const failed = { id: 'd1', status: 'failed', error: '桥接离线' };
    const create = vi.spyOn(api, 'createAiDelegation')
      .mockResolvedValueOnce({ created, data: failed as never })
      .mockResolvedValueOnce({ created: true, data: { id: 'd2', status: 'running' } as never });
    const retry = vi.spyOn(api, 'retryAiDelegation').mockResolvedValueOnce(failed as never)
      .mockResolvedValueOnce({ id: 'd1', status: 'running' } as never);
    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = '目标';
    await modal.setup.generatePreview();
    await modal.setup.applyDecomposition();
    messageMocks.success.mockClear();
    modal.setup.selectedDelegations = ['task-1', 'task-2'];
    await modal.setup.confirmDelegations();
    expect(modal.setup.delegatedTaskIds).toEqual(['task-2']);
    expect(modal.setup.selectedDelegations).toEqual(['task-1']);
    expect(modal.setup.delegationError).toContain('桥接离线');
    expect(messageMocks.success).not.toHaveBeenCalled();
    await modal.setup.confirmDelegations();
    expect(retry).toHaveBeenCalledWith('d1');
    expect(modal.setup.delegationError).toContain('桥接离线');
    await modal.setup.confirmDelegations();
    expect(create).toHaveBeenCalledTimes(2);
    expect(retry.mock.calls).toEqual([['d1'], ['d1']]);
    expect(modal.setup.delegationError).toBeNull();
    expect(modal.setup.delegatedTaskIds).toEqual(['task-2', 'task-1']);
  });

  it.each(['success', 'failure'])('ReplanModal guards NModal close and ignores late apply %s', async (outcome) => {
    const a = makeReplanPreview('timeout');
    const b = makeReplanPreview('urgent_insert');
    vi.spyOn(v14Api, 'previewReplan').mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const old = deferred<ReplanApplyResult>();
    const latest = deferred<ReplanApplyResult>();
    vi.spyOn(v14Api, 'applyReplan').mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const closed = vi.fn();
    const applied = vi.fn();
    const modal = mountWithSetup(ReplanModal as never, { show: true, trigger: 'timeout' }, {
      'onUpdate:show': closed, onApplied: applied,
    });
    await flushPromises();
    const applyingA = modal.setup.confirmApply();
    await modal.renderHtml();
    const [attrs, dismiss] = modalEvents.mock.calls.at(-1)!;
    dismiss();
    modal.setup.close();
    expect(closed).not.toHaveBeenCalled();
    expect(attrs).toMatchObject({ 'close-on-esc': false, 'mask-closable': false, closable: false });
    await modal.setProp('show', false);
    await modal.setProp('trigger', 'urgent_insert');
    await modal.setProp('show', true);
    const applyingB = modal.setup.confirmApply();
    if (outcome === 'success') old.resolve(makeReplanApplyResult(a));
    else old.reject(new ApiError(409, 'CONFLICT', '旧冲突'));
    await applyingA;
    expect(modal.setup.applying).toBe(true);
    expect(modal.setup.appliedResult).toBeNull();
    expect(modal.setup.conflictError).toBeNull();
    expect(applied).not.toHaveBeenCalled();
    latest.resolve(makeReplanApplyResult(b));
    await applyingB;
    expect(modal.setup.appliedResult.trigger).toBe('urgent_insert');
    expect(applied).toHaveBeenCalledTimes(1);
    modal.setup.close();
    expect(closed).toHaveBeenCalledWith(false);
  });

  it('WeeklyPlanModal refreshes the business clock for edits and confirmation across minutes and days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00Z'));
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(makeWeeklyPlan());
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);
    const apply = vi.spyOn(v14Api, 'applyWeeklyPlan').mockRejectedValue(new Error('不能提交'));
    const modal = mountWithSetup(WeeklyPlanModal as never, { show: true, initialWeekStart: '2026-01-05' });
    await flushPromises();
    modal.setup.openConfirm();
    vi.setSystemTime(new Date('2026-01-06T01:01:00Z'));
    await modal.setup.confirmApply();
    expect(apply).not.toHaveBeenCalled();
    expect(modal.setup.validation.errors[0]).toContain('已开始');
    vi.setSystemTime(new Date('2026-01-06T02:30:00Z'));
    modal.setup.handleTimeChange('a1', '10:00', '11:00');
    expect(modal.setup.allocations[0].start_time).toBe('09:00');
    modal.setup.handleMove('a1', '2026-01-08');
    vi.setSystemTime(new Date('2026-01-06T16:01:00Z'));
    modal.setup.handleMove('a1', '2026-01-06');
    expect(modal.setup.allocations[0].date).toBe('2026-01-08');
    await modal.setup.confirmApply();
    expect(modal.setup.validation.errors.join()).toContain('已过去');
    expect(apply).not.toHaveBeenCalled();
  });

  it('WeeklyPlanModal renders the apply error alongside the retained edits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00Z'));
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(makeWeeklyPlan());
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);
    vi.spyOn(v14Api, 'applyWeeklyPlan').mockRejectedValue(new ApiError(400, 'BAD_REQUEST', '依赖顺序错误'));
    const modal = mountWithSetup(WeeklyPlanModal as never, { show: true, initialWeekStart: '2026-01-05' });
    await flushPromises();
    modal.setup.handleTimeChange('a1', '10:00', '11:00');
    modal.setup.openConfirm();
    await modal.setup.confirmApply();
    expect(modal.setup.allocations[0].start_time).toBe('10:00');
    expect(await modal.renderHtml()).toContain('依赖顺序错误');
  });

  it('TodayView uses deduplicated weekly focus and reloads goal progress on completion and undo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00Z'));
    const dashboard = useDashboardStore();
    vi.spyOn(dashboard, 'fetchToday').mockResolvedValue(undefined);
    dashboard.data = { date: '2026-01-06', focus_summary: { completed_sessions: 0, focus_minutes: 0 } } as never;
    const goal = { ...makeGoalDetail('g'), invested_minutes: 60, progress_percent: 0 };
    const goals = useGoalsStore();
    const list = vi.spyOn(v14Api, 'listGoals').mockResolvedValue({ data: [goal], total: 1 });
    await goals.ensureLoaded();
    const insights = vi.spyOn(v14Api, 'getGoalInsights').mockResolvedValue({
      period: { start: '2026-01-05' }, metrics: { investment: { core_focus_minutes: 0 } },
    } as GoalInsightsResponse);
    vi.spyOn(api, 'updateTask').mockResolvedValue({} as never);
    const modal = mountWithSetup(TodayView as never, {});
    await flushPromises();
    expect(insights.mock.calls[0]?.[0]).toMatchObject({ period: 'this_week' });
    expect(modal.setup.weeklyInvestedMinutes).toBe(0);
    list.mockResolvedValueOnce({ data: [{ ...goal, progress_percent: 100 }], total: 1 });
    await modal.setup.toggleTaskStatus({ id: 't1', status: 'todo' });
    expect(modal.setup.weeklyGoalOverview.averagePercent).toBe(100);
    await modal.setup.toggleTaskStatus({ id: 't1', status: 'done' });
    expect(modal.setup.weeklyGoalOverview.averagePercent).toBe(0);
    insights.mockRejectedValueOnce(new Error('洞察不可用'));
    dashboard.data!.focus_summary.completed_sessions++;
    await flushPromises();
    expect(modal.setup.weeklyInvestedMinutes).toBeNull();
    expect(modal.setup.showWeeklyGoals).toBe(true);
  });

  it('WeeklyPlanModal adjusts allocation time, posts edited items once, and blocks duplicate confirm', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00.000Z'));
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(makeWeeklyPlan());
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);
    const applyDeferred = deferred<Awaited<ReturnType<typeof v14Api.applyWeeklyPlan>>>();
    const applySpy = vi.spyOn(v14Api, 'applyWeeklyPlan').mockReturnValue(applyDeferred.promise);

    const modal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises();
    expect(modal.setup.plan).toBeTruthy();

    // 固定日程冲突：移动到 1/7 09:00-10:00 与客户会议 09:30-10:30 重叠
    modal.setup.handleMove('a1', '2026-01-07');
    expect(messageMocks.warning).toHaveBeenCalledWith(expect.stringContaining('固定日程'));
    const afterFixedMove = unref(modal.setup.allocations) as WeeklyPlanAllocation[];
    expect(afterFixedMove.find((a) => a.allocation_id === 'a1')?.date).toBe('2026-01-06');

    modal.setup.handleTimeChange('a1', '10:30', '12:00');
    expect(messageMocks.success).toHaveBeenCalledWith(expect.stringContaining('10:30-12:00'));
    const adjusted = unref(modal.setup.allocations) as WeeklyPlanAllocation[];
    expect(adjusted.find((a) => a.allocation_id === 'a1')).toMatchObject({
      start_time: '10:30',
      end_time: '12:00',
      minutes: 90,
    });
    expect((unref(modal.setup.validation) as { errors: string[] }).errors).toEqual([]);

    const firstConfirm = modal.setup.confirmApply();
    const duplicateConfirm = modal.setup.confirmApply();
    expect(applySpy).toHaveBeenCalledTimes(1);
    const [planId, payload] = applySpy.mock.calls[0]!;
    expect(planId).toBe('plan-1');
    expect(payload.write_events).toBe(true);
    expect(payload.write_daily_plans).toBe(true);
    expect(payload.items).toEqual([
      { task_id: 't1', date: '2026-01-06', start_time: '10:30', end_time: '12:00' },
      { task_id: 't2', date: '2026-01-06', start_time: '13:00', end_time: '14:00' },
    ]);
    expect(payload.daily_focus?.find((row) => row.date === '2026-01-06')?.focus_task_ids).toEqual(['t1']);

    const appliedPlan = { ...makeWeeklyPlan(), status: 'confirmed' as const };
    applyDeferred.resolve({
      plan: appliedPlan,
      created_events: [],
      deduplicated_items: [],
      daily_plans: [],
      deduplicated: false,
      applied_at: '2026-01-06T02:00:00.000Z',
    });
    await Promise.all([firstConfirm, duplicateConfirm]);
    await flushPromises();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(modal.setup.applying).toBe(false);
  });

  it('WeeklyPlanModal blocks confirming after all allocations are removed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00.000Z'));
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(makeWeeklyPlan());
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);
    const applySpy = vi.spyOn(v14Api, 'applyWeeklyPlan');

    const modal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises();

    modal.setup.handleRemoveAllocation('a1');
    modal.setup.handleRemoveAllocation('a2');
    expect(unref(modal.setup.allocations)).toEqual([]);
    const validation = unref(modal.setup.validation) as { errors: string[] };
    expect(validation.errors.some((e) => e.includes('至少保留 1 项排程'))).toBe(true);

    await modal.setup.confirmApply();
    expect(applySpy).not.toHaveBeenCalled();
    expect(messageMocks.warning).toHaveBeenCalled();
  });

  it('WeeklyPlanModal surfaces 409 conflict and unavailable errors without retrying', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00.000Z'));
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(makeWeeklyPlan());
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);
    const applySpy = vi
      .spyOn(v14Api, 'applyWeeklyPlan')
      .mockRejectedValueOnce(new ApiError(409, 'CONFLICT', '基线版本不匹配，请重新获取周计划预览'));

    const modal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises();
    await modal.setup.confirmApply();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(modal.setup.conflictError).toContain('基线版本不匹配');
    expect(modal.setup.applying).toBe(false);
    modal.unmount();

    const previewSpy = vi
      .spyOn(v14Api, 'previewWeeklyPlan')
      .mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', '接口不存在'));
    previewSpy.mockClear();
    const unavailableModal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises();
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(unavailableModal.setup.unavailable).toBe(true);
    expect(unavailableModal.setup.plan).toBeNull();
    expect(unavailableModal.setup.error).toBeNull();
  });

  it('WeeklyPlanModal ignores stale preview responses when requests overlap or the modal closes and reopens', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00.000Z'));
    const calls: Array<{ input: { week_start?: string }; signal?: AbortSignal; def: ReturnType<typeof deferred<WeeklyPlan>> }> = [];
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockImplementation((input, signal) => {
      const def = deferred<WeeklyPlan>();
      calls.push({ input, signal, def });
      return def.promise;
    });
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);

    const modal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input.week_start).toBe('2026-01-05');

    // 首次预览未返回时切换周：新请求必须发出，旧请求被取消
    modal.setup.weekStart = '2026-01-12';
    const second = modal.setup.loadPreview();
    await flushPromises(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[1]!.input.week_start).toBe('2026-01-12');

    const stalePlan = { ...makeWeeklyPlan(), id: 'plan-old' };
    calls[0]!.def.resolve(stalePlan);
    await flushPromises();
    expect(modal.setup.plan).toBeNull();
    expect(modal.setup.loading).toBe(true);

    const freshPlan = { ...makeWeeklyPlan(), id: 'plan-new', week_start: '2026-01-12', week_end: '2026-01-18' };
    calls[1]!.def.resolve(freshPlan);
    await second;
    await flushPromises();
    expect(modal.setup.plan?.id).toBe('plan-new');
    expect(modal.setup.loading).toBe(false);

    // 关闭再重开：关闭使在途请求失效，重开发出新请求，关闭前的响应不落盘
    modal.setup.weekStart = '2026-01-05';
    const pendingClose = modal.setup.loadPreview();
    await flushPromises(1);
    expect(calls).toHaveLength(3);
    await modal.setProp('show', false);
    expect(calls[2]!.signal?.aborted).toBe(true);
    await modal.setProp('show', true);
    await flushPromises(1);
    expect(calls).toHaveLength(4);
    expect(calls[3]!.input.week_start).toBe('2026-01-05');

    const reopenedPlan = { ...makeWeeklyPlan(), id: 'plan-reopened' };
    calls[3]!.def.resolve(reopenedPlan);
    await flushPromises();
    expect(modal.setup.plan?.id).toBe('plan-reopened');

    const closedPlan = { ...makeWeeklyPlan(), id: 'plan-closed' };
    calls[2]!.def.resolve(closedPlan);
    await pendingClose;
    await flushPromises();
    expect(modal.setup.plan?.id).toBe('plan-reopened');
    expect(modal.setup.loading).toBe(false);
  });

  it('WeeklyPlanModal blocks moves into task-scheduled events and today slots that already started', async () => {
    // 2026-01-06 10:30（UTC+8）
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T02:30:00.000Z'));
    const plan = makeWeeklyPlan();
    plan.summary.fixed_events.push({
      event_id: 'ev-task',
      title: '已排任务日程',
      date: '2026-01-06',
      start_time: '15:00',
      end_time: '16:00',
      all_day: false,
      task_id: 't9',
      minutes: 60,
      fixed: false,
    });
    vi.spyOn(v14Api, 'previewWeeklyPlan').mockResolvedValue(plan);
    vi.spyOn(api, 'listTasks').mockResolvedValue({ data: [] } as never);

    const modal = mountWithSetup(WeeklyPlanModal as never, {
      show: true,
      initialWeekStart: '2026-01-05',
      includePreviousSuggestions: false,
      seedSuggestions: [],
    });
    await flushPromises();
    expect(modal.setup.plan).toBeTruthy();

    // 与 fixed=false 的已有任务日程重叠：本地拦截，不等到 apply 才 409
    modal.setup.handleTimeChange('a1', '15:00', '16:00');
    expect(messageMocks.warning).toHaveBeenCalledWith(expect.stringContaining('已有日程'));
    expect(messageMocks.warning).toHaveBeenCalledWith(expect.stringContaining('已排任务日程'));
    let current = unref(modal.setup.allocations) as WeeklyPlanAllocation[];
    expect(current.find((a) => a.allocation_id === 'a1')).toMatchObject({ start_time: '09:00', end_time: '10:00' });

    // 今天（01-06）已开始的时段（当前 10:30）本地拦截；未来时段放行
    modal.setup.handleTimeChange('a1', '10:00', '11:00');
    expect(messageMocks.warning).toHaveBeenCalledWith(expect.stringContaining('今天已开始的时段'));
    current = unref(modal.setup.allocations) as WeeklyPlanAllocation[];
    expect(current.find((a) => a.allocation_id === 'a1')).toMatchObject({ start_time: '09:00', end_time: '10:00' });

    modal.setup.handleTimeChange('a1', '11:00', '12:00');
    current = unref(modal.setup.allocations) as WeeklyPlanAllocation[];
    expect(current.find((a) => a.allocation_id === 'a1')).toMatchObject({ start_time: '11:00', end_time: '12:00' });
    expect((unref(modal.setup.validation) as { errors: string[] }).errors).toEqual([]);
  });

  it('ReplanModal ignores stale preview responses and applies with the current trigger after close/switch', async () => {
    const calls: Array<{
      input: { trigger: ReplanTrigger; task_id?: string; week_start?: string };
      signal?: AbortSignal;
      def: ReturnType<typeof deferred<ReplanPreviewResponse>>;
    }> = [];
    vi.spyOn(v14Api, 'previewReplan').mockImplementation((input, signal) => {
      const def = deferred<ReplanPreviewResponse>();
      calls.push({ input, signal, def });
      return def.promise;
    });
    const applySpy = vi.spyOn(v14Api, 'applyReplan').mockImplementation(async (input) => {
      const preview = makeReplanPreview(input.trigger, { baseline: input.baseline_version, changeId: 'c1' });
      return makeReplanApplyResult({ ...preview, trigger: input.trigger, baseline_version: input.baseline_version });
    });

    const modal = mountWithSetup(ReplanModal as never, {
      show: true,
      trigger: 'timeout',
      taskId: 'task-a',
      weekStart: '2026-01-05',
      taskTitle: '任务 A',
    });
    await flushPromises(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toMatchObject({ trigger: 'timeout', task_id: 'task-a' });
    expect(modal.setup.loading).toBe(true);

    // 请求 A 未返回时关闭弹窗
    await modal.setProp('show', false);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(modal.setup.loading).toBe(false);

    // 切换到触发条件 B 和任务 B 重开：每次变化都发出新请求，旧请求被取消
    await modal.setProp('show', true);
    await modal.setProp('trigger', 'urgent_insert');
    await modal.setProp('taskId', 'task-b');
    await flushPromises(2);
    expect(calls).toHaveLength(4);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[1]!.signal?.aborted).toBe(true);
    expect(calls[2]!.signal?.aborted).toBe(true);
    expect(calls[3]!.signal?.aborted).toBe(false);
    expect(calls[3]!.input).toMatchObject({ trigger: 'urgent_insert', task_id: 'task-b' });
    expect(modal.setup.loading).toBe(true);

    // B 的响应先到，随后 A 的旧响应晚到：旧响应不能覆盖预览
    const previewB = makeReplanPreview('urgent_insert', { baseline: 'b'.repeat(64), changeId: 'c-b', title: '任务B方案' });
    calls[3]!.def.resolve(previewB);
    await flushPromises();
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).trigger).toBe('urgent_insert');
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).changes[0]!.title).toBe('任务B方案');
    expect(modal.setup.loading).toBe(false);

    // A 与中间被取消的请求晚到/失败：均不能落盘
    const stalePreviewA = makeReplanPreview('timeout', { baseline: 'a'.repeat(64), changeId: 'c-a', title: '任务A旧方案' });
    calls[0]!.def.resolve(stalePreviewA);
    calls[1]!.def.reject(new ApiError(500, 'INTERNAL_ERROR', '旧请求失败'));
    calls[2]!.def.resolve({ ...stalePreviewA, trigger: 'urgent_insert', changes: [] });
    await flushPromises();
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).trigger).toBe('urgent_insert');
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).changes[0]!.title).toBe('任务B方案');
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).baseline_version).toBe('b'.repeat(64));
    expect(modal.setup.error).toBeNull();
    expect(modal.setup.unavailable).toBe(false);

    // 确认应用携带当前触发条件 B 的 trigger / baseline_version / changes
    await modal.setup.confirmApply();
    expect(applySpy).toHaveBeenCalledTimes(1);
    const appliedInput = applySpy.mock.calls[0]![0];
    expect(appliedInput.trigger).toBe('urgent_insert');
    expect(appliedInput.baseline_version).toBe('b'.repeat(64));
    expect(appliedInput.changes).toHaveLength(1);
    expect(appliedInput.changes[0]).toMatchObject({ change_id: 'c-b', title: '任务B方案' });
    expect(appliedInput.idempotency_key).toContain('-urgent_insert-');
    expect(modal.setup.appliedResult).toBeTruthy();
    await flushPromises();
    expect(modal.setup.applying).toBe(false);
  });

  it('ReplanModal keeps re-requesting when trigger changes while the previous preview is still loading', async () => {
    const calls: Array<{
      input: { trigger: ReplanTrigger; task_id?: string };
      signal?: AbortSignal;
      def: ReturnType<typeof deferred<ReplanPreviewResponse>>;
    }> = [];
    vi.spyOn(v14Api, 'previewReplan').mockImplementation((input, signal) => {
      const def = deferred<ReplanPreviewResponse>();
      calls.push({ input, signal, def });
      return def.promise;
    });

    const modal = mountWithSetup(ReplanModal as never, {
      show: true,
      trigger: 'timeout',
      taskId: 'task-a',
      weekStart: '2026-01-05',
    });
    await flushPromises(2);
    expect(calls).toHaveLength(1);

    // 首个请求仍在途时直接切换触发条件（弹窗保持打开）
    await modal.setProp('trigger', 'consecutive_delay');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[1]!.input).toMatchObject({ trigger: 'consecutive_delay', task_id: 'task-a' });
    expect(modal.setup.loading).toBe(true);

    calls[1]!.def.resolve(makeReplanPreview('consecutive_delay'));
    await flushPromises();
    expect((unref(modal.setup.preview) as ReplanPreviewResponse).trigger).toBe('consecutive_delay');
    expect(modal.setup.loading).toBe(false);

    // 首个请求失败晚到也不能写入错误状态
    calls[0]!.def.reject(new ApiError(500, 'INTERNAL_ERROR', '旧请求失败'));
    await flushPromises();
    expect(modal.setup.error).toBeNull();
    expect(modal.setup.unavailable).toBe(false);
  });

  it('GoalDecomposeModal ignores stale preview responses after regenerate and close/reopen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-06T00:30:00.000Z'));
    const calls: Array<{
      input: { text: string; week_start?: string };
      signal?: AbortSignal;
      def: ReturnType<typeof deferred<GoalDecomposePreviewResponse>>;
    }> = [];
    vi.spyOn(v14Api, 'previewDecomposition').mockImplementation((input, signal) => {
      const def = deferred<GoalDecomposePreviewResponse>();
      calls.push({ input, signal, def });
      return def.promise;
    });

    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = '目标 A';
    const requestA = modal.setup.generatePreview();
    await flushPromises(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input.week_start).toBe('2026-01-05');

    modal.setup.text = '目标 B';
    const requestB = modal.setup.generatePreview();
    await flushPromises(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls[0]!.signal).not.toBe(calls[1]!.signal);

    const draftB = makeDraft();
    draftB.goal.title = 'B 草稿';
    calls[1]!.def.resolve(previewResponse(draftB));
    await requestB;
    await flushPromises();
    expect((unref(modal.setup.draft) as GoalDecompositionDraft).goal.title).toBe('B 草稿');

    const draftA = makeDraft();
    draftA.goal.title = 'A 旧草稿';
    calls[0]!.def.resolve(previewResponse(draftA));
    await requestA;
    await flushPromises();
    expect((unref(modal.setup.draft) as GoalDecompositionDraft).goal.title).toBe('B 草稿');
    expect(modal.setup.loading).toBe(false);

    // 关闭再重开时旧请求被取消且不能覆盖重新生成的草稿
    modal.setup.text = '关闭前目标';
    const pendingClose = modal.setup.generatePreview();
    await flushPromises(1);
    expect(calls).toHaveLength(3);
    await modal.setProp('show', false);
    expect(calls[2]!.signal?.aborted).toBe(true);
    await modal.setProp('show', true);
    modal.setup.text = '重开目标';
    const reopened = modal.setup.generatePreview();
    await flushPromises(1);
    expect(calls).toHaveLength(4);
    const draftC = makeDraft();
    draftC.goal.title = '重开草稿';
    calls[3]!.def.resolve(previewResponse(draftC));
    await reopened;
    await flushPromises();
    expect((unref(modal.setup.draft) as GoalDecompositionDraft).goal.title).toBe('重开草稿');

    const staleDraft = makeDraft();
    staleDraft.goal.title = '关闭前旧草稿';
    calls[2]!.def.resolve(previewResponse(staleDraft));
    await pendingClose;
    await flushPromises();
    expect((unref(modal.setup.draft) as GoalDecompositionDraft).goal.title).toBe('重开草稿');
    expect(modal.setup.loading).toBe(false);
  });

  it('GoalDecomposeModal keeps first-week checkbox, select and task flags in sync without duplicates', async () => {
    vi.spyOn(v14Api, 'previewDecomposition').mockResolvedValue(previewResponse(makeDraft()));
    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = '上线个人工作台 v1.4';
    await modal.setup.generatePreview();
    await flushPromises();
    const draft = unref(modal.setup.draft) as GoalDecompositionDraft;
    expect(draft.tasks.every((task) => task.first_week)).toBe(true);

    modal.setup.handleTaskFirstWeekChange(draft.tasks[0]!, {
      target: { checked: false },
    } as unknown as Event);
    expect(draft.first_week_plan.items.map((item) => item.temp_id)).toEqual(['t2']);
    expect(draft.tasks.find((task) => task.temp_id === 't1')?.first_week).toBe(false);
    expect(draft.tasks.find((task) => task.temp_id === 't2')?.first_week).toBe(true);

    modal.setup.handleTaskFirstWeekChange(draft.tasks[0]!, {
      target: { checked: true },
    } as unknown as Event);
    modal.setup.handleTaskFirstWeekChange(draft.tasks[0]!, {
      target: { checked: true },
    } as unknown as Event);
    expect(draft.first_week_plan.items.map((item) => item.temp_id).sort()).toEqual(['t1', 't2']);
    expect(draft.tasks.every((task) => task.first_week)).toBe(true);

    // 下拉选择已排入的 t2 应被拒绝并提示，不产生重复项
    const firstItem = draft.first_week_plan.items.find((item) => item.temp_id === 't1')!;
    const secondItem = draft.first_week_plan.items.find((item) => item.temp_id === 't2')!;
    modal.setup.handleFirstWeekItemTaskChange(firstItem, 't2');
    expect(messageMocks.warning).toHaveBeenCalledWith(expect.stringContaining('不能重复排入'));
    expect(draft.first_week_plan.items.filter((item) => item.temp_id === 't2')).toHaveLength(1);
    expect(firstItem.temp_id).toBe('t1');

    draft.tasks.push({
      ...draft.tasks[0]!,
      temp_id: 't3',
      title: '验收准备',
      depends_on: [],
    });
    modal.setup.handleFirstWeekItemTaskChange(firstItem, 't3');
    expect(firstItem.temp_id).toBe('t3');
    expect(draft.tasks.find((task) => task.temp_id === 't1')?.first_week).toBe(false);
    expect(draft.tasks.find((task) => task.temp_id === 't3')?.first_week).toBe(true);

    modal.setup.removeTask(1);
    expect(draft.first_week_plan.items.map((item) => item.temp_id)).toEqual(['t3']);
    expect(draft.tasks.find((task) => task.temp_id === 't3')?.first_week).toBe(true);
    expect(draft.tasks.find((task) => task.temp_id === 't2')).toBeUndefined();
  });

  it('GoalDecomposeModal retries delegation with the same request_id and treats created:false as success', async () => {
    vi.spyOn(v14Api, 'previewDecomposition').mockResolvedValue(previewResponse(makeDraft()));
    vi.spyOn(v14Api, 'applyDecomposition').mockResolvedValue(applyResponse(makeDraft()));
    const createSpy = vi
      .spyOn(api, 'createAiDelegation')
      .mockRejectedValueOnce(new Error('request timeout'))
      .mockResolvedValueOnce({ data: { id: 'del-1' } as never, created: false })
      .mockResolvedValueOnce({ data: { id: 'del-2' } as never, created: false });

    const modal = mountWithSetup(GoalDecomposeModal as never, { show: true });
    modal.setup.text = '上线个人工作台 v1.4';
    await modal.setup.generatePreview();
    await flushPromises();
    await modal.setup.applyDecomposition();
    await flushPromises();
    expect(modal.setup.createdResult).toBeTruthy();
    const selected = unref(modal.setup.selectedDelegations) as string[];
    selected.push('task-1', 'task-2');

    await modal.setup.confirmDelegations();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(modal.setup.delegationError).toContain('request timeout');
    expect(unref(modal.setup.delegatedTaskIds)).toEqual([]);
    const firstPayload = createSpy.mock.calls[0]![0];
    expect(typeof firstPayload.request_id).toBe('string');
    expect(firstPayload.request_id.length).toBeGreaterThan(0);

    await modal.setup.confirmDelegations();
    expect(createSpy).toHaveBeenCalledTimes(3);
    const retryPayload = createSpy.mock.calls[1]![0];
    const secondTaskPayload = createSpy.mock.calls[2]![0];
    expect(retryPayload.source_task_id).toBe('task-1');
    expect(retryPayload.request_id).toBe(firstPayload.request_id);
    expect(secondTaskPayload.source_task_id).toBe('task-2');
    expect(secondTaskPayload.request_id).not.toBe(firstPayload.request_id);
    expect(unref(modal.setup.delegatedTaskIds)).toEqual(['task-1', 'task-2']);
    expect(unref(modal.setup.selectedDelegations)).toEqual([]);
    expect(modal.setup.delegationError).toBeNull();
    expect(messageMocks.success).toHaveBeenCalledWith(expect.stringContaining('复用已有委派记录'));

    await modal.setup.confirmDelegations();
    expect(createSpy).toHaveBeenCalledTimes(3);
  });

  it('GoalDetailModal ignores stale detail and link-candidate responses across goal and type switches', async () => {
    const detailA = deferred<GoalDetail>();
    const detailB = deferred<GoalDetail>();
    const getGoalSpy = vi
      .spyOn(v14Api, 'getGoal')
      .mockImplementationOnce(() => detailA.promise)
      .mockImplementationOnce(() => detailB.promise);

    const tasksA = deferred<{ data: unknown[] }>();
    const tasksB = deferred<{ data: unknown[] }>();
    const tasksC = deferred<{ data: unknown[] }>();
    const listTasksSpy = vi
      .spyOn(api, 'listTasks')
      .mockImplementationOnce(() => tasksA.promise as never)
      .mockImplementationOnce(() => tasksB.promise as never)
      .mockImplementationOnce(() => tasksC.promise as never);
    const habits = deferred<unknown[]>();
    const listHabitsSpy = vi
      .spyOn(api, 'listHabits')
      .mockImplementationOnce(() => habits.promise as never);

    const modal = mountWithSetup(GoalDetailModal as never, { show: true, goalId: 'goal-a' });
    await flushPromises();
    expect(getGoalSpy).toHaveBeenNthCalledWith(1, 'goal-a');
    expect(listTasksSpy).toHaveBeenNthCalledWith(1, { scope: 'all', limit: 300 });

    await modal.setProp('goalId', 'goal-b');
    expect(getGoalSpy).toHaveBeenNthCalledWith(2, 'goal-b');
    expect(listTasksSpy).toHaveBeenNthCalledWith(2, { scope: 'all', limit: 300 });

    // 旧 goalId 的详情与候选晚返回，不能覆盖新目标
    tasksA.resolve({ data: [{ id: 'task-a', title: 'A任务', status: 'todo' }] });
    await flushPromises();
    expect(unref(modal.setup.linkCandidates)).toEqual([]);

    detailB.resolve(makeGoalDetail('goal-b', '目标 B'));
    await flushPromises();
    expect((unref(modal.setup.goal) as GoalDetail).id).toBe('goal-b');
    detailA.reject(new Error('旧目标加载失败'));
    await flushPromises();
    expect((unref(modal.setup.goal) as GoalDetail).id).toBe('goal-b');
    expect(modal.setup.loadError).toBeNull();
    expect(modal.setup.linkOptionsLoading).toBe(true);

    tasksB.resolve({ data: [{ id: 'task-b', title: 'B任务', status: 'done' }] });
    await flushPromises();
    expect(unref(modal.setup.linkCandidates)).toEqual([
      { id: 'task-b', label: 'B任务（已完成）' },
    ]);
    expect(modal.setup.linkOptionsLoading).toBe(false);

    // 切换到习惯后，旧的 habit 请求晚于新的 task 请求返回也不能覆盖
    modal.setup.linkType = 'habit';
    await flushPromises();
    expect(listHabitsSpy).toHaveBeenCalledTimes(1);
    modal.setup.linkType = 'task';
    await flushPromises();
    expect(listTasksSpy).toHaveBeenCalledTimes(3);
    tasksC.resolve({ data: [{ id: 'task-c', title: 'C任务', status: 'todo' }] });
    await flushPromises();
    expect(unref(modal.setup.linkCandidates)).toEqual([
      { id: 'task-c', label: 'C任务（待办）' },
    ]);
    habits.resolve([{ id: 'habit-1', name: '晨跑' }]);
    await flushPromises();
    expect(unref(modal.setup.linkCandidates)).toEqual([
      { id: 'task-c', label: 'C任务（待办）' },
    ]);
    expect(modal.setup.linkOptionsLoading).toBe(false);
  });
});
