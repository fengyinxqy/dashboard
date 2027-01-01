import { afterEach, describe, expect, it } from 'vitest';
import type { GoalDecompositionDraft } from '@dashboard/shared';
import { applyGoalDecomposition } from '../src/services/goal-decompose';
import type { WeeklyAiChannel } from '../src/services/insights/weekly-report';
import {
  apiCall,
  createV14Env,
  seedDailyPlan,
  seedDelegation,
  seedFocusSession,
  seedGoal,
  seedGoalLink,
  seedTask,
  V14_NOW_MS,
  V14_WEEK_START,
  type V14Env,
} from './v14-helpers';

describe('v1.4 目标洞察（完成率、核心投入、计划执行、停滞、AI 完成量、下周建议）', () => {
  let env: V14Env;

  afterEach(async () => {
    if (env) await env.cleanup();
  });

  it('刚更新数值和已过期目标不计停滞，截止当天仍按最近活动判断', async () => {
    env = await createV14Env();
    await seedGoal(env.db, { id: 'recent', progress_mode: 'custom_value', custom_value: 0, custom_target: 100 });
    await seedGoal(env.db, { id: 'expired', deadline: '2026-03-09' });
    await seedGoal(env.db, { id: 'due', deadline: '2026-03-10', updated_at: '2026-03-02T16:00:00Z' });
    const updated = await apiCall(env.app, 'PATCH', '/api/goals/recent', { custom_value: 55 });
    expect(updated.body.data.progress_percent).toBe(55);
    const response = await apiCall(env.app, 'GET', '/api/insights/goals?stall_days=7');
    expect(response.body.data.stalled_goals.items).toMatchObject([
      { goal_id: 'due', last_activity_date: '2026-03-03', days_since_activity: 7 },
    ]);
  });

  it('已跳过的日计划不计入 planned_pairs 与分母', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    await seedTask(env.db, {
      id: 't1', title: '已完成任务', status: 'done', due_date: '2026-03-09',
      completed_at: '2026-03-09T02:00:00.000Z',
    });
    await seedTask(env.db, { id: 't2', title: '待办任务', due_date: '2026-03-12' });
    await seedDailyPlan(env.db, { date: '2026-03-09', focus_task_ids: ['t1'] });
    await seedDailyPlan(env.db, {
      date: '2026-03-10', focus_task_ids: ['t2'], skipped_at: '2026-03-10T01:00:00.000Z',
    });
    const response = await apiCall(env.app, 'GET', '/api/insights/goals?period=this_week');
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.metrics.plan_execution).toMatchObject({
      rate: { numerator: 1, denominator: 1, value: 100, unit: 'percent' },
      planned_items: 1,
      completed_items: 1,
      planned_pairs: ['2026-03-09|t1'],
      completed_pairs: ['2026-03-09|t1'],
    });
    expect(data.next_week_suggestions.suggestions.map((item: any) => item.action)).not.toContain('tighten_plan');
  });

  it('窗口起点之前已逾期的目标计入 goals_overdue 并触发高优先级建议', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    await seedGoal(env.db, {
      id: 'g-late', title: '早逾期的年度目标', period_type: 'year',
      period_start: '2026-01-01', period_end: '2026-12-31', deadline: '2026-02-28',
    });
    const response = await apiCall(env.app, 'GET', '/api/insights/goals?period=this_week');
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.metrics.goal_completion).toMatchObject({
      goals_due: 0,
      goals_overdue: 1,
      goal_ids_due: [],
      goal_ids_overdue: ['g-late'],
    });
    expect(data.next_week_suggestions.suggestions[0]).toMatchObject({
      action: 'focus_due_goals',
      priority: 'high',
    });
    expect(data.next_week_suggestions.suggestions[0].evidence).toContainEqual({
      metric: 'goals_overdue', value: 1, unit: 'count',
    });
  });

  it('this_week 口径返回完整指标、目标列表与下周建议', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    await seedTask(env.db, {
      id: 't1',
      title: '已完成任务',
      status: 'done',
      due_date: '2026-03-09',
      completed_at: '2026-03-09T02:00:00.000Z',
    });
    await seedTask(env.db, { id: 't2', title: '进行中任务', due_date: '2026-03-12' });
    await seedTask(env.db, { id: 'tOther', title: '非目标任务', due_date: '2026-03-12' });

    await seedGoal(env.db, {
      id: 'g1',
      title: '本周到期目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-10',
      priority: 'high',
      created_at: '2026-03-05T00:00:00.000Z',
    });
    await seedGoalLink(env.db, { id: 'gl1', goal_id: 'g1', target_type: 'task', target_id: 't1' });
    await seedGoalLink(env.db, { id: 'gl2', goal_id: 'g1', target_type: 'task', target_id: 't2' });

    await seedGoal(env.db, {
      id: 'g2',
      title: '停滞目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-15',
      priority: 'high',
      created_at: '2026-02-20T00:00:00.000Z',
    });
    await seedGoal(env.db, {
      id: 'g3',
      title: '逾期目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-09',
      created_at: '2026-03-08T00:00:00.000Z',
    });
    await seedGoal(env.db, {
      id: 'gDone',
      title: '按期完成目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-10',
      status: 'completed',
      completed_at: '2026-03-09T03:00:00.000Z',
      completed_early: 1,
      created_at: '2026-03-01T00:00:00.000Z',
    });

    // 区间并集去重：t1 与 t2 重叠 30 分钟 → 核心 90 分钟；非目标 30 分钟
    await seedFocusSession(env.db, {
      id: 's1',
      task_id: 't1',
      started_at: '2026-03-09T02:00:00.000Z',
      ended_at: '2026-03-09T03:00:00.000Z',
    });
    await seedFocusSession(env.db, {
      id: 's2',
      task_id: 't2',
      started_at: '2026-03-09T02:30:00.000Z',
      ended_at: '2026-03-09T03:30:00.000Z',
    });
    await seedFocusSession(env.db, {
      id: 's3',
      task_id: 'tOther',
      started_at: '2026-03-09T04:00:00.000Z',
      ended_at: '2026-03-09T04:30:00.000Z',
    });
    // 窗口外会话不计入
    await seedFocusSession(env.db, {
      id: 's-out',
      task_id: 't1',
      started_at: '2026-03-08T02:00:00.000Z',
      ended_at: '2026-03-08T03:00:00.000Z',
    });

    await seedDailyPlan(env.db, { date: '2026-03-09', focus_task_ids: ['t1', 't2'] });

    await seedDelegation(env.db, {
      id: 'd1',
      source_task_id: 't1',
      status: 'archived',
      archived_at: '2026-03-09T05:00:00.000Z',
    });
    await seedDelegation(env.db, {
      id: 'd2',
      source_task_id: 'tOther',
      status: 'archived',
      archived_at: '2026-03-09T06:00:00.000Z',
    });
    await seedDelegation(env.db, {
      id: 'd3',
      source_task_id: 't1',
      status: 'archived',
      accessible: 0,
      archived_at: '2026-03-09T06:00:00.000Z',
    });
    await seedDelegation(env.db, {
      id: 'd4',
      source_task_id: 't1',
      status: 'archived',
      archived_at: '2026-03-01T06:00:00.000Z',
    });

    const response = await apiCall(env.app, 'GET', '/api/insights/goals?period=this_week&stall_days=7');
    expect(response.status).toBe(200);
    const data = response.body.data;

    expect(data.meta).toEqual({ today: '2026-03-10', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(data.period).toEqual({
      key: 'this_week',
      label: '本周（自然周，周一至周日）',
      start: '2026-03-09',
      effective_end: '2026-03-10',
      calendar_end: '2026-03-15',
      status: 'in_progress',
    });
    expect(data.policy).toEqual({
      timezone: 'Asia/Shanghai',
      offset_minutes: 480,
      business_date_fields: 'local_calendar_date',
    });

    expect(data.metrics.goal_completion).toEqual({
      rate: { numerator: 1, denominator: 3, value: 33.3, unit: 'percent' },
      goals_due: 3,
      goals_completed: 1,
      goals_completed_on_time: 1,
      goals_overdue: 1,
      goal_ids_due: ['g1', 'g3', 'gDone'],
      goal_ids_completed: ['gDone'],
      goal_ids_completed_on_time: ['gDone'],
      goal_ids_overdue: ['g3'],
    });

    expect(data.metrics.investment).toEqual({
      total_focus_minutes: 120,
      core_focus_minutes: 90,
      non_goal_focus_minutes: 30,
      core_share: { numerator: 90, denominator: 120, value: 75, unit: 'percent' },
      non_goal_share: { numerator: 30, denominator: 120, value: 25, unit: 'percent' },
      policy: {
        dedupe: 'union_intervals',
        core_scope: 'goal_linked_non_archived',
        timezone: 'Asia/Shanghai',
      },
    });

    expect(data.metrics.plan_execution).toEqual({
      rate: { numerator: 1, denominator: 2, value: 50, unit: 'percent' },
      planned_items: 2,
      completed_items: 1,
      planned_pairs: ['2026-03-09|t1', '2026-03-09|t2'],
      completed_pairs: ['2026-03-09|t1'],
      policy: {
        source: 'daily_plan_focus_task_ids',
        completed_basis: 'completed_by_planned_day_end',
      },
    });

    expect(data.stalled_goals.stall_days).toBe(7);
    expect(data.stalled_goals.count).toBe(1);
    expect(data.stalled_goals.items[0]).toMatchObject({
      goal_id: 'g2',
      title: '停滞目标',
      priority: 'high',
      progress_percent: null,
      effective_deadline: '2026-03-15',
      days_since_activity: 18,
      last_activity_date: '2026-02-20',
    });

    expect(data.ai_completed).toEqual({
      count: 2,
      goal_linked_count: 1,
      ids: ['d1', 'd2'],
      goal_linked_ids: ['d1'],
      policy: {
        accessible_only: true,
        basis: 'archived_at',
        goal_linked_scope: 'goal_linked_non_archived',
      },
    });

    expect(data.goals.map((item: any) => item.goal_id)).toEqual(['g3', 'g1', 'gDone', 'g2']);
    const g1Item = data.goals.find((item: any) => item.goal_id === 'g1');
    expect(g1Item).toMatchObject({
      title: '本周到期目标',
      status: 'active',
      effective_deadline: '2026-03-10',
      progress_percent: 50,
      // 目标投入按整个目标周期（03-01~03-31）统计，包含窗口外的 s-out（60 分钟）
      invested_minutes: 150,
      core_focus_minutes: 90,
    });

    expect(data.next_week_suggestions.week_start).toBe('2026-03-16');
    expect(data.next_week_suggestions.week_end).toBe('2026-03-22');
    expect(data.next_week_suggestions.suggestions.map((item: any) => item.action)).toEqual([
      'focus_due_goals',
      'restart_stalled_goals',
      'tighten_plan',
      'review_ai_completions',
    ]);
    expect(data.next_week_suggestions.suggestions[0].priority).toBe('high');
    for (const suggestion of data.next_week_suggestions.suggestions) {
      expect(suggestion.id).toContain(`v14:`);
      expect(suggestion.id.endsWith(':2026-03-16')).toBe(true);
      expect(suggestion.evidence.length).toBeGreaterThan(0);
    }
  });

  it('空数据与无分母时比率返回 null + zero_denominator，自定义区间与参数校验', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    const response = await apiCall(env.app, 'GET', '/api/insights/goals?period=custom&start=2026-03-01&end=2026-03-10');
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.period).toMatchObject({
      key: 'custom',
      start: '2026-03-01',
      effective_end: '2026-03-10',
      calendar_end: '2026-03-10',
      status: 'completed',
    });
    expect(data.metrics.goal_completion.rate).toEqual({
      numerator: 0,
      denominator: 0,
      value: null,
      unit: 'percent',
      null_reason: 'zero_denominator',
    });
    expect(data.metrics.investment.core_share).toEqual({
      numerator: 0,
      denominator: 0,
      value: null,
      unit: 'percent',
      null_reason: 'zero_denominator',
    });
    expect(data.metrics.plan_execution.rate.value).toBeNull();
    expect(data.metrics.plan_execution.rate.null_reason).toBe('zero_denominator');
    expect(data.next_week_suggestions.suggestions[0]).toMatchObject({
      action: 'keep_goal_rhythm',
      title: '设定下周重点目标',
    });

    expect((await apiCall(env.app, 'GET', '/api/insights/goals?period=custom&start=2026-03-01')).status).toBe(400);
    expect(
      (await apiCall(env.app, 'GET', '/api/insights/goals?period=custom&start=2026-03-10&end=2026-03-01')).status,
    ).toBe(400);
    expect((await apiCall(env.app, 'GET', '/api/insights/goals?period=this_week&start=2026-03-01')).status).toBe(400);
    expect((await apiCall(env.app, 'GET', '/api/insights/goals?stall_days=0')).status).toBe(400);
  });
});

describe('v1.4 自然语言拆解与预览/应用', () => {
  let env: V14Env | null = null;

  afterEach(async () => {
    if (env) {
      await env.cleanup();
      env = null;
    }
  });

  const SAMPLE_TEXT = [
    '准备发布新版本，完成后写 3 篇文章',
    '- 梳理需求文档（1小时）',
    '- 开发核心功能 2小时',
    '- 请助理整理发布说明',
    '- 验收并发布',
  ].join('\n');

  it('未配置 AI 授权时返回本地规则草稿，包含里程碑、估时、依赖、可委派项与首周计划，且预览不写库', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    const response = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      priority: 'high',
      week_start: V14_WEEK_START,
    });
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.method).toBe('local');
    expect(data.ai).toMatchObject({ requested: true, status: 'no_authorization' });
    expect(data.warnings.length).toBeGreaterThan(0);

    const draft: GoalDecompositionDraft = data.draft;
    expect(draft.goal).toMatchObject({
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: null,
      priority: 'high',
      progress_mode: 'task_completion',
    });
    expect(draft.milestones).toHaveLength(3);
    expect(draft.milestones.map((item) => item.due_date)).toEqual(['2026-03-11', '2026-03-21', '2026-03-31']);
    expect(draft.tasks.length).toBe(5);
    expect(draft.tasks.map((task) => task.temp_id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(draft.tasks[1]).toMatchObject({ title: '梳理需求文档', estimated_minutes: 60, delegatable: false });
    expect(draft.tasks[2]).toMatchObject({ title: '开发核心功能', estimated_minutes: 120 });
    expect(draft.tasks[3]).toMatchObject({ delegatable: true });
    expect(draft.tasks[3]!.delegate_hint).toBeTruthy();
    expect(draft.tasks[0]!.estimated_minutes).toBe(30);
    expect(draft.tasks.some((task) => task.depends_on.length > 0)).toBe(true);
    for (const task of draft.tasks) {
      for (const dep of task.depends_on) {
        expect(draft.tasks.some((other) => other.temp_id === dep)).toBe(true);
      }
    }

    expect(draft.first_week_plan.week_start).toBe('2026-03-09');
    expect(draft.first_week_plan.week_end).toBe('2026-03-15');
    expect(draft.first_week_plan.items).toHaveLength(4);
    expect(draft.first_week_plan.items.map((item) => item.date)).toEqual([
      '2026-03-10',
      '2026-03-10',
      '2026-03-11',
      '2026-03-11',
    ]);
    expect(draft.first_week_plan.total_minutes).toBe(
      draft.first_week_plan.items.reduce((sum, item) => sum + item.suggested_minutes, 0),
    );
    expect(draft.tasks.filter((task) => task.first_week).map((task) => task.temp_id)).toEqual([
      't1',
      't2',
      't3',
      't4',
    ]);

    // 预览不写任何业务数据或应用记录
    for (const table of ['goals', 'goal_milestones', 'goal_links', 'tasks', 'ai_delegations', 'goal_decomposition_applications']) {
      const row = await env.db.prepare<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).get();
      expect(row?.count, table).toBe(0);
    }
  });

  it('use_ai=false 返回本地草稿并识别量化目标；可覆盖周期与首周边界', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    const response = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: '本月完成 20 篇文章\n每周写 5 篇\n月底复盘',
      use_ai: false,
      week_start: '2026-04-06',
      period_type: 'custom',
      period_start: '2026-04-01',
      period_end: '2026-04-30',
      deadline: '2026-04-25',
    });
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.method).toBe('local');
    expect(data.ai).toEqual({ requested: false, status: 'not_requested', message: null });
    expect(data.draft.goal).toMatchObject({
      period_type: 'custom',
      period_start: '2026-04-01',
      period_end: '2026-04-30',
      deadline: '2026-04-25',
      progress_mode: 'custom_value',
      custom_value: 0,
      custom_target: 20,
      custom_unit: '篇',
    });
    expect(data.draft.first_week_plan.week_start).toBe('2026-04-06');
    expect(data.draft.first_week_plan.week_end).toBe('2026-04-12');
    for (const item of data.draft.first_week_plan.items) {
      expect(item.date >= '2026-04-06' && item.date <= '2026-04-12').toBe(true);
    }
    for (const task of data.draft.tasks) {
      if (task.due_date) expect(task.due_date <= '2026-04-25').toBe(true);
    }
    for (const milestone of data.draft.milestones) {
      if (milestone.due_date) expect(milestone.due_date <= '2026-04-25').toBe(true);
    }

    expect(
      (
        await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
          text: '目标',
          period_type: 'month',
          period_start: '2026-04-02',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
          text: '目标',
          week_start: '2026-04-07',
        })
      ).status,
    ).toBe(400);
  });

  it('复用 AI 通道：成功返回 AI 草稿并强制用户周期；失败/无授权/校验失败回退本地', async () => {
    const calls: Array<{ system: string; user: string }> = [];
    let responder: () => unknown = () => null;
    const channel: WeeklyAiChannel = {
      name: 'mock-decompose',
      async generate() {
        throw new Error('不应调用 generate');
      },
      async complete(input) {
        calls.push(input);
        return responder();
      },
    };
    env = await createV14Env({ nowMs: V14_NOW_MS, weeklyAiChannel: channel });
    const localDraft = (
      await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
        text: SAMPLE_TEXT,
        use_ai: false,
        week_start: V14_WEEK_START,
      })
    ).body.data.draft as GoalDecompositionDraft;

    // 1) AI 返回 OpenAI 风格响应且草稿合法
    const aiDraft: GoalDecompositionDraft = {
      ...localDraft,
      goal: { ...localDraft.goal, title: 'AI 生成的目标标题' },
      tasks: localDraft.tasks.map((task, index) =>
        index === 0 ? { ...task, title: 'AI 生成的首要任务' } : task,
      ),
    };
    responder = () => ({ choices: [{ message: { content: JSON.stringify(aiDraft) } }] });
    const ok = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      week_start: V14_WEEK_START,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.method).toBe('ai');
    expect(ok.body.data.ai).toEqual({
      requested: true,
      status: 'used',
      message: '已使用 AI 生成拆解草稿，可编辑后应用。',
    });
    expect(ok.body.data.draft.goal.title).toBe('AI 生成的目标标题');
    expect(ok.body.data.draft.tasks[0].title).toBe('AI 生成的首要任务');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.system).toContain('只返回一个 JSON 对象');
    expect(calls[0]!.user).toContain('准备发布新版本');

    // 2) 用户传入周期覆盖模型返回的周期与优先级
    responder = () => aiDraft;
    const forced = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      use_ai: true,
      period_type: 'month',
      period_start: '2026-04-01',
      priority: 'low',
      week_start: '2026-04-06',
    });
    expect(forced.status).toBe(200);
    expect(forced.body.data.method).toBe('ai');
    expect(forced.body.data.draft.goal).toMatchObject({
      period_type: 'month',
      period_start: '2026-04-01',
      period_end: '2026-04-30',
      priority: 'low',
    });
    expect(forced.body.data.draft.first_week_plan.week_start).toBe('2026-04-06');
    expect(forced.body.data.draft.first_week_plan.week_end).toBe('2026-04-12');
    // 原首周条目日期都在 3 月，超出 4 月首周被过滤，且任务 first_week 同步置 false、日期映射到 4 月
    expect(forced.body.data.draft.first_week_plan.items).toEqual([]);
    expect(forced.body.data.draft.first_week_plan.total_minutes).toBe(0);
    expect(forced.body.data.draft.tasks.every((t: any) => t.first_week === false)).toBe(true);
    for (const m of forced.body.data.draft.milestones) {
      if (m.due_date) {
        expect(m.due_date >= '2026-04-01' && m.due_date <= '2026-04-30').toBe(true);
      }
    }
    for (const t of forced.body.data.draft.tasks) {
      if (t.due_date) {
        expect(t.due_date >= '2026-04-01' && t.due_date <= '2026-04-30').toBe(true);
      }
    }
    // 周期覆盖后草稿仍可直接应用
    const appliedForced = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
      draft: forced.body.data.draft,
      idempotency_key: 'forced-april-apply',
    });
    expect(appliedForced.status).toBe(200);

    // 2b) AI 返回与自身周期无关的越界日期，无法合理修正时安全降级本地草稿
    const outOfRangeAiDraft: GoalDecompositionDraft = {
      ...aiDraft,
      milestones: aiDraft.milestones.map((m, idx) => (idx === 0 ? { ...m, due_date: '2025-01-01' } : m)),
    };
    responder = () => outOfRangeAiDraft;
    const degradedOutOfRange = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      use_ai: true,
      period_type: 'month',
      period_start: '2026-04-01',
      priority: 'low',
      week_start: '2026-04-06',
    });
    expect(degradedOutOfRange.status).toBe(200);
    expect(degradedOutOfRange.body.data.method).toBe('fallback');
    expect(degradedOutOfRange.body.data.ai.status).toBe('fallback');

    // 3) 模型抛错 → 回退本地
    responder = () => {
      throw new Error('network down');
    };
    const failed = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      week_start: V14_WEEK_START,
    });
    expect(failed.status).toBe(200);
    expect(failed.body.data.method).toBe('fallback');
    expect(failed.body.data.ai.requested).toBe(true);
    expect(failed.body.data.ai.status).toBe('fallback');
    expect(failed.body.data.ai.message).toBeTruthy();
    expect(failed.body.data.draft.tasks.length).toBeGreaterThan(0);
    expect(failed.body.data.warnings[0]).toContain('回退本地');

    // 4) 非 JSON 响应 → 回退本地
    responder = () => ({ choices: [{ message: { content: '这不是 JSON' } }] });
    const badJson = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      week_start: V14_WEEK_START,
    });
    expect(badJson.status).toBe(200);
    expect(badJson.body.data.method).toBe('fallback');
    expect(badJson.body.data.ai.message).toContain('无法解析');

    // 5) 结构校验失败（自依赖）→ 回退本地
    const cyclicDraft = {
      ...localDraft,
      tasks: localDraft.tasks.map((task, index) =>
        index === 0 ? { ...task, depends_on: [task.temp_id] } : task,
      ),
    };
    responder = () => ({ choices: [{ message: { content: JSON.stringify(cyclicDraft) } }] });
    const invalid = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      week_start: V14_WEEK_START,
    });
    expect(invalid.status).toBe(200);
    expect(invalid.body.data.method).toBe('fallback');
    expect(invalid.body.data.ai.message).toContain('未通过校验');
    expect(invalid.body.data.draft.tasks[0].depends_on).not.toEqual(['t1']);

    // use_ai=false 时不调用模型通道
    const callsBefore = calls.length;
    responder = () => aiDraft;
    const skipped = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      use_ai: false,
      week_start: V14_WEEK_START,
    });
    expect(skipped.body.data.method).toBe('local');
    expect(calls.length).toBe(callsBefore);

    // 6) 通过 resolver 解析到可用通道时同样生效
    const env2 = await createV14Env({
      nowMs: V14_NOW_MS,
      weeklyAiChannelResolver: async () => channel,
    });
    try {
      responder = () => aiDraft;
      const viaResolver = await apiCall(env2.app, 'POST', '/api/goals/decompose/preview', {
        text: SAMPLE_TEXT,
        week_start: V14_WEEK_START,
      });
      expect(viaResolver.status).toBe(200);
      expect(viaResolver.body.data.method).toBe('ai');
    } finally {
      await env2.cleanup();
    }
  });

  it('应用拆解草稿：创建目标/里程碑/任务/关联/依赖，不自动创建 AI 委派，幂等重放不重复创建', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    const draft = (
      await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
        text: SAMPLE_TEXT,
        use_ai: false,
        priority: 'high',
        week_start: V14_WEEK_START,
      })
    ).body.data.draft as GoalDecompositionDraft;

    const applied = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
      draft,
      idempotency_key: 'decomp-1',
    });
    expect(applied.status).toBe(200);
    const result = applied.body.data;
    expect(result.deduplicated).toBe(false);
    expect(result.goal).toMatchObject({
      title: draft.goal.title,
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      priority: 'high',
      status: 'active',
      linked_tasks: { total: 5, done: 0, todo: 5, cancelled: 0 },
      linked_milestones: { total: 3, done: 0, pending: 3 },
      progress_percent: 0,
    });
    expect(result.goal.milestones).toHaveLength(3);
    expect(result.milestones).toHaveLength(3);
    expect(result.tasks).toHaveLength(5);
    const taskByTemp = new Map<string, any>(result.tasks.map((task: any) => [task.temp_id, task]));
    expect(result.tasks.map((task: any) => task.temp_id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
    for (const task of result.tasks) {
      expect(task.status).toBe('todo');
      expect(task.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    const t4 = taskByTemp.get('t4');
    const t3 = taskByTemp.get('t3');
    const t5 = taskByTemp.get('t5');
    expect(t4.depends_on_task_ids).toEqual([t3.id]);
    expect(t5.depends_on_task_ids).toEqual([t4.id]);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        { task_id: t4.id, depends_on_task_id: t3.id },
        { task_id: t5.id, depends_on_task_id: t4.id },
      ]),
    );
    expect(result.dependencies).toHaveLength(
      draft.tasks.reduce((sum, task) => sum + task.depends_on.length, 0),
    );
    expect(result.delegatable_task_ids).toEqual([t4.id]);
    expect(result.first_week_plan).toEqual(draft.first_week_plan);

    const countOf = async (table: string): Promise<number> => {
      const row = await env!.db.prepare<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).get();
      return row?.count ?? 0;
    };
    expect(await countOf('goals')).toBe(1);
    expect(await countOf('goal_milestones')).toBe(3);
    expect(await countOf('goal_links')).toBe(5);
    expect(await countOf('task_dependencies')).toBe(result.dependencies.length);
    // 不自动派单：可委派项仅返回标记，不创建 ai_delegations
    expect(await countOf('ai_delegations')).toBe(0);
    const deps = await env.db
      .prepare<{ task_id: string; depends_on_task_id: string }>(
        'SELECT task_id, depends_on_task_id FROM task_dependencies ORDER BY task_id, depends_on_task_id',
      )
      .all();
    expect(deps).toHaveLength(result.dependencies.length);

    const goalDetail = await apiCall(env.app, 'GET', `/api/goals/${result.goal.id}`);
    expect(goalDetail.status).toBe(200);
    expect(goalDetail.body.data.links).toHaveLength(5);
    expect(goalDetail.body.data.progress_percent).toBe(0);

    // 相同幂等键重放
    const replay = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
      draft,
      idempotency_key: 'decomp-1',
    });
    expect(replay.status).toBe(200);
    expect(replay.body.data.deduplicated).toBe(true);
    expect(replay.body.data.goal.id).toBe(result.goal.id);
    expect(await countOf('goals')).toBe(1);
    expect(await countOf('tasks')).toBe(5);
    expect(await countOf('goal_decomposition_applications')).toBe(1);

    // 新幂等键创建新目标
    const second = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
      draft,
      idempotency_key: 'decomp-2',
    });
    expect(second.status).toBe(200);
    expect(second.body.data.deduplicated).toBe(false);
    expect(second.body.data.goal.id).not.toBe(result.goal.id);
    expect(await countOf('goals')).toBe(2);
    expect(await countOf('tasks')).toBe(10);
  });

  it('同键并发应用与后续重放均返回完整的目标快照', async () => {
    env = await createV14Env();
    const { app, db } = env;
    const response = await apiCall(app, 'POST', '/api/goals/decompose/preview', { text: SAMPLE_TEXT, use_ai: false });
    const input = { draft: response.body.data.draft as GoalDecompositionDraft, idempotency_key: 'concurrent' };
    const apply = () => applyGoalDecomposition(db, input, V14_NOW_MS);
    const results = await Promise.all([apply(), apply()]);
    expect(results.map((r) => r.deduplicated).sort()).toEqual([false, true]);
    const first = results.find((r) => !r.deduplicated)!;
    expect(first.goal.milestones).toHaveLength(3);
    expect(first.goal.progress_percent).toBe(0);
    expect(results.find((r) => r.deduplicated)).toEqual({ ...first, deduplicated: true });
    expect(await apply()).toEqual({ ...first, deduplicated: true });
    expect(await db.prepare('SELECT id FROM goals').all()).toHaveLength(1);
  });

  it('应用拆解拒绝非法草稿（自依赖/环/空任务/首周引用不存在的任务）', async () => {
    env = await createV14Env({ nowMs: V14_NOW_MS });
    const draft = (
      await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
        text: SAMPLE_TEXT,
        use_ai: false,
        week_start: V14_WEEK_START,
      })
    ).body.data.draft as GoalDecompositionDraft;

    const selfDep = {
      ...draft,
      tasks: draft.tasks.map((task, index) => (index === 0 ? { ...task, depends_on: [task.temp_id] } : task)),
    };
    expect((await apiCall(env.app, 'POST', '/api/goals/decompose/apply', { draft: selfDep })).status).toBe(400);

    const cycle = {
      ...draft,
      tasks: draft.tasks.map((task, index) => {
        if (index === 0) return { ...task, depends_on: ['t2'] };
        if (index === 1) return { ...task, depends_on: ['t1'] };
        return { ...task, depends_on: [] };
      }),
    };
    expect((await apiCall(env.app, 'POST', '/api/goals/decompose/apply', { draft: cycle })).status).toBe(400);

    const emptyTasks = { ...draft, tasks: [] };
    expect((await apiCall(env.app, 'POST', '/api/goals/decompose/apply', { draft: emptyTasks })).status).toBe(400);

    const badFirstWeek = {
      ...draft,
      first_week_plan: {
        ...draft.first_week_plan,
        items: [{ temp_id: 'missing', date: '2026-03-10', suggested_minutes: 30 }],
        total_minutes: 30,
      },
    };
    expect((await apiCall(env.app, 'POST', '/api/goals/decompose/apply', { draft: badFirstWeek })).status).toBe(400);

    const row = await env.db.prepare<{ count: number }>('SELECT COUNT(*) AS count FROM goals').get();
    expect(row?.count).toBe(0);
  });

  it('通道解析异常安全回退本地草稿，非法日期与超大目标值本地草稿可直接应用，非法参数仍 400', async () => {
    const throwingEnv = await createV14Env({
      nowMs: V14_NOW_MS,
      weeklyAiChannelResolver: async () => {
        throw new Error('decrypt channel config failed');
      },
    });
    try {
      const pv = await apiCall(throwingEnv.app, 'POST', '/api/goals/decompose/preview', {
        text: SAMPLE_TEXT,
        use_ai: true,
        week_start: V14_WEEK_START,
      });
      expect(pv.status).toBe(200);
      expect(pv.body.data.method).toBe('fallback');
      expect(pv.body.data.ai.status).toBe('fallback');
      const applied = await apiCall(throwingEnv.app, 'POST', '/api/goals/decompose/apply', {
        draft: pv.body.data.draft,
        idempotency_key: 'resolver-fallback-apply',
      });
      expect(applied.status).toBe(200);
    } finally {
      await throwingEnv.cleanup();
    }

    // 2026-02-30 与 1000000000001 页本地草稿均可直接原样确认
    env = await createV14Env();
    for (const [key, text] of [
      ['bad-date', '2026-02-30 完成发布\n- 整理上线清单'],
      ['huge-num', '年度阅读计划：完成 1000000000001 页'],
    ] as const) {
      const pv = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
        text,
        use_ai: false,
        period_type: 'year',
        period_start: '2026-01-01',
        week_start: V14_WEEK_START,
      });
      expect(pv.status).toBe(200);
      const apply = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
        draft: pv.body.data.draft,
        idempotency_key: `local-${key}`,
      });
      expect(apply.status).toBe(200);
    }

    // 正常参数错误仍返回 400
    const badParam = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      period_type: 'year',
      period_start: '2026-02-30',
    });
    expect(badParam.status).toBe(400);
  });

  it('拆解重复依赖：HTTP 共享校验拒绝重复值，直接服务调用去重保证返回与落库一致', async () => {
    env = await createV14Env();
    const pv = await apiCall(env.app, 'POST', '/api/goals/decompose/preview', {
      text: SAMPLE_TEXT,
      use_ai: false,
      week_start: V14_WEEK_START,
    });
    const draft = pv.body.data.draft as GoalDecompositionDraft;
    const dupDraft: GoalDecompositionDraft = {
      ...draft,
      tasks: draft.tasks.map((task, index) =>
        index === 1 ? { ...task, depends_on: [draft.tasks[0]!.temp_id, draft.tasks[0]!.temp_id] } : task,
      ),
    };
    const rejected = await apiCall(env.app, 'POST', '/api/goals/decompose/apply', {
      draft: dupDraft,
    });
    expect(rejected.status).toBe(400);

    // 直接调用服务也会去重，响应边数与数据库一致
    const direct = await applyGoalDecomposition(env.db, { draft: dupDraft, idempotency_key: 'dup-dep-direct' }, V14_NOW_MS);
    const dbDeps = await env.db.prepare('SELECT task_id, depends_on_task_id FROM task_dependencies').all();
    expect(direct.dependencies).toHaveLength(dbDeps.length);
    const secondTask = direct.tasks[1]!;
    expect(new Set(secondTask.depends_on_task_ids).size).toBe(secondTask.depends_on_task_ids.length);
  });

  it('目标洞察：501 个未归档窗口内到期目标跨页读取不截断，goals.length 与 goals_due 一致', async () => {
    env = await createV14Env();
    await seedGoal(env.db, { id: 'arch-1', status: 'archived', deadline: '2026-03-10' });
    await seedGoal(env.db, { id: 'arch-2', status: 'archived', deadline: '2026-03-10' });
    for (let i = 1; i <= 501; i += 1) {
      await seedGoal(env.db, {
        id: `g-page-${String(i).padStart(4, '0')}`,
        title: `分页目标 ${i}`,
        deadline: '2026-03-10',
      });
    }
    const res = await apiCall(env.app, 'GET', '/api/insights/goals?period=this_week');
    expect(res.status).toBe(200);
    expect(res.body.data.metrics.goal_completion.goals_due).toBe(501);
    expect(res.body.data.goals).toHaveLength(501);
    expect(res.body.data.goals.every((g: any) => g.status !== 'archived')).toBe(true);
  });
});
