import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  apiCall,
  createV14Env,
  seedCarryover,
  seedDailyPlan,
  seedDelegation,
  seedDependency,
  seedEvent,
  seedGoal,
  seedGoalLink,
  seedMilestone,
  seedTask,
  V14_WEEK_START,
  type V14Env,
} from './v14-helpers';

async function tableCount(env: V14Env, table: string): Promise<number> {
  const row = await env.db.prepare<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).get();
  return row?.count ?? 0;
}

async function businessSnapshot(env: V14Env): Promise<Record<string, number>> {
  const tables = [
    'tasks',
    'events',
    'goals',
    'goal_milestones',
    'goal_links',
    'task_dependencies',
    'daily_plans',
    'ai_delegations',
  ];
  const result: Record<string, number> = {};
  for (const table of tables) result[table] = await tableCount(env, table);
  return result;
}

describe('v1.4 周规划预览（无模型本地排程）', () => {
  let env: V14Env;

  beforeEach(async () => {
    env = await createV14Env();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('汇总上周遗留、到期目标与里程碑、固定日程，计算容量并本地排程且不写业务数据', async () => {
    await seedTask(env.db, {
      id: 't1',
      title: '遗留任务',
      due_date: '2026-03-06',
      priority: 'medium',
      estimated_minutes: 120,
    });
    await seedTask(env.db, { id: 't2', title: '本周到期', due_date: '2026-03-11', priority: 'high', estimated_minutes: 60 });
    await seedTask(env.db, { id: 't3', title: '已委派任务', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedTask(env.db, { id: 't4', title: '已有日程任务', due_date: '2026-03-13', estimated_minutes: 30 });
    await seedTask(env.db, { id: 't5', title: '依赖任务', due_date: '2026-03-12', estimated_minutes: 90 });
    await seedTask(env.db, { id: 't6', title: '目标关联任务', due_date: '2026-03-25', priority: 'high', estimated_minutes: 30 });
    await seedDependency(env.db, { task_id: 't5', depends_on_task_id: 't1' });
    await seedDelegation(env.db, { id: 'd1', source_task_id: 't3', status: 'running' });
    await seedEvent(env.db, {
      id: 'e-t4',
      title: '已有日程任务',
      date: '2026-03-11',
      start_time: '10:00',
      end_time: '11:00',
      task_id: 't4',
    });
    await seedEvent(env.db, { id: 'e-allday', title: '全天外出', date: '2026-03-12', all_day: true });
    await seedEvent(env.db, {
      id: 'e-fixed',
      title: '周会',
      date: '2026-03-11',
      start_time: '14:00',
      end_time: '15:00',
    });
    await seedGoal(env.db, {
      id: 'g1',
      title: '三月发布目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-13',
      priority: 'high',
    });
    await seedMilestone(env.db, { id: 'm1', goal_id: 'g1', title: '联调完成', due_date: '2026-03-12' });
    await seedGoalLink(env.db, { id: 'gl1', goal_id: 'g1', target_type: 'task', target_id: 't6' });

    const before = await businessSnapshot(env);
    const response = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', {
      week_start: V14_WEEK_START,
      buffer_ratio: 0.2,
    });
    expect(response.status).toBe(201);
    const plan = response.body.data;
    expect(plan).toMatchObject({
      week_start: '2026-03-09',
      week_end: '2026-03-15',
      status: 'preview',
      method: 'local',
      confirmed_at: null,
    });
    expect(plan.baseline_version).toMatch(/^[a-f0-9]{64}$/);

    // 上周遗留
    expect(plan.summary.previous_week_leftovers.count).toBe(1);
    expect(plan.summary.previous_week_leftovers.items[0]).toMatchObject({
      task_id: 't1',
      title: '遗留任务',
      original_date: '2026-03-06',
      estimated_minutes: 120,
    });

    // 到期目标与里程碑
    expect(plan.summary.due_goals).toHaveLength(1);
    expect(plan.summary.due_goals[0]).toMatchObject({
      goal_id: 'g1',
      title: '三月发布目标',
      effective_deadline: '2026-03-13',
      progress_percent: 0,
      is_overdue: false,
      days_left: 3,
    });
    expect(plan.summary.due_milestones).toHaveLength(1);
    expect(plan.summary.due_milestones[0]).toMatchObject({
      goal_id: 'g1',
      milestone_id: 'm1',
      due_date: '2026-03-12',
      is_overdue: false,
    });

    // 固定日程与每日容量
    const fixedById = new Map<string, any>(plan.summary.fixed_events.map((event: any) => [event.event_id, event]));
    expect(fixedById.get('e-allday')).toMatchObject({ fixed: true, all_day: true });
    expect(fixedById.get('e-fixed')).toMatchObject({ fixed: true, all_day: false, minutes: 60 });
    expect(fixedById.get('e-t4')).toMatchObject({ fixed: false, task_id: 't4', minutes: 60 });

    const capacityByDate = new Map<string, any>(
      plan.summary.daily_capacity.map((day: any) => [day.date, day]),
    );
    expect(capacityByDate.get('2026-03-09')).toMatchObject({ is_past: true, available_minutes: 0 });
    expect(capacityByDate.get('2026-03-10')).toMatchObject({
      is_past: false,
      work_start: '09:00',
      work_end: '18:00',
      available_minutes: 360,
      buffer_minutes: 72,
      allocatable_minutes: 288,
    });
    expect(capacityByDate.get('2026-03-11')).toMatchObject({
      fixed_minutes: 120,
      available_minutes: 420,
      buffer_minutes: 84,
      allocatable_minutes: 336,
    });
    expect(capacityByDate.get('2026-03-12')).toMatchObject({
      fixed_minutes: 540,
      available_minutes: 0,
      allocatable_minutes: 0,
    });
    expect(capacityByDate.get('2026-03-13')).toMatchObject({
      available_minutes: 540,
      buffer_minutes: 108,
      allocatable_minutes: 432,
    });

    // 重点推荐与分配
    expect(plan.focus_items.map((item: any) => item.task_id)).toEqual(['t6', 't1', 't2']);
    const allocByTask = new Map<string, any>(plan.allocations.map((item: any) => [item.task_id, item]));
    expect([...allocByTask.keys()].sort()).toEqual(['t1', 't2', 't5', 't6']);
    expect(allocByTask.get('t6')).toMatchObject({
      date: '2026-03-10',
      start_time: '12:00',
      end_time: '12:30',
      goal_id: 'g1',
      is_focus: true,
      reason: expect.stringContaining('关联到期目标'),
    });
    expect(allocByTask.get('t1')).toMatchObject({ date: '2026-03-10', start_time: '12:30', end_time: '14:30' });
    expect(allocByTask.get('t2')).toMatchObject({ date: '2026-03-10', start_time: '14:30', end_time: '15:30' });
    // 03-10 剩余可分配 78 分钟不足 90，顺延到 03-11 跳过固定日程
    expect(allocByTask.get('t5')).toMatchObject({ date: '2026-03-11', start_time: '11:00', end_time: '12:30' });
    for (const allocation of plan.allocations) {
      expect(allocation.date >= '2026-03-10').toBe(true);
      expect(allocation.date).not.toBe('2026-03-12');
      expect(allocation.start_time >= '12:00' || allocation.date > '2026-03-10').toBe(true);
    }

    const deferredByTask = new Map<string, any>(plan.deferred.map((item: any) => [item.task_id, item]));
    expect(deferredByTask.get('t3')).toMatchObject({ reason: 'delegated' });
    expect(deferredByTask.get('t4')).toMatchObject({ reason: 'already_scheduled', suggested_date: '2026-03-11' });

    expect(plan.summary.totals).toEqual({
      available_minutes: 2400,
      buffer_minutes: 480,
      allocatable_minutes: 1920,
      planned_minutes: 300,
      unallocated_minutes: 1620,
    });
    expect(plan.previous_week_suggestions.length).toBeGreaterThan(0);
    expect(plan.notes.length).toBeGreaterThan(0);

    // 预览不写业务数据，只新增一条 weekly_plans 预览记录
    expect(await businessSnapshot(env)).toEqual(before);
    expect(await tableCount(env, 'weekly_plans')).toBe(1);
    const stored = await env.db.prepare<{ status: string; plan_json: string }>('SELECT status, plan_json FROM weekly_plans').get();
    expect(stored?.status).toBe('preview');
  });

  it('同周再次预览会把旧预览标记为 superseded，并可按状态筛选', async () => {
    await seedTask(env.db, { id: 't1', due_date: '2026-03-11', estimated_minutes: 60 });
    const first = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START });
    expect(first.status).toBe(201);
    const firstId = first.body.data.id;

    const second = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', {
      week_start: V14_WEEK_START,
      include_previous_suggestions: false,
    });
    expect(second.status).toBe(201);
    const secondId = second.body.data.id;
    expect(secondId).not.toBe(firstId);
    expect(second.body.data.previous_week_suggestions).toEqual([]);

    const oldPlan = await apiCall(env.app, 'GET', `/api/weekly-plans/${firstId}`);
    expect(oldPlan.status).toBe(200);
    expect(oldPlan.body.data.status).toBe('superseded');

    const previews = await apiCall(env.app, 'GET', `/api/weekly-plans?week_start=${V14_WEEK_START}&status=preview`);
    expect(previews.status).toBe(200);
    expect(previews.body.meta.total).toBe(1);
    expect(previews.body.data[0].id).toBe(secondId);

    const detail = await apiCall(env.app, 'GET', `/api/weekly-plans/${secondId}`);
    expect(detail.body.data.status).toBe('preview');
    expect(detail.body.data.weekly_start ?? detail.body.data.week_start).toBe(V14_WEEK_START);
  });

  it('超负荷、依赖、委派、已有日程产生延后项并给出原因与影响', async () => {
    await seedTask(env.db, {
      id: 't-over',
      title: '超负荷任务',
      due_date: '2026-03-10',
      estimated_minutes: 400,
    });
    await seedTask(env.db, {
      id: 't-dep',
      title: '依赖超负荷任务',
      due_date: '2026-03-11',
      estimated_minutes: 60,
    });
    await seedDependency(env.db, { task_id: 't-dep', depends_on_task_id: 't-over' });
    await seedTask(env.db, { id: 't-deleg', title: '委派中任务', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedDelegation(env.db, { id: 'd2', source_task_id: 't-deleg', status: 'awaiting_pickup' });
    await seedTask(env.db, { id: 't-scheduled', title: '已排任务', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedEvent(env.db, {
      id: 'e-scheduled',
      date: '2026-03-11',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 't-scheduled',
    });
    await seedTask(env.db, { id: 't-ok', title: '可安排任务', due_date: '2026-03-13', estimated_minutes: 60 });

    const response = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START });
    expect(response.status).toBe(201);
    const plan = response.body.data;
    expect(plan.allocations.map((item: any) => item.task_id)).toEqual(['t-ok']);
    const deferredByTask = new Map<string, any>(plan.deferred.map((item: any) => [item.task_id, item]));
    expect(deferredByTask.get('t-over')).toMatchObject({
      reason: 'overload',
      suggested_date: '2026-03-16',
      impact: expect.stringContaining('400'),
    });
    expect(deferredByTask.get('t-dep')).toMatchObject({
      reason: 'dependency',
      impact: expect.stringContaining('超负荷任务'),
    });
    expect(deferredByTask.get('t-deleg')).toMatchObject({ reason: 'delegated' });
    expect(deferredByTask.get('t-scheduled')).toMatchObject({
      reason: 'already_scheduled',
      suggested_date: '2026-03-11',
    });
  });

  it('跨周预览使用下一周容量并包含跨周到期目标', async () => {
    await seedTask(env.db, { id: 't-old', due_date: '2026-03-10', estimated_minutes: 60 });
    await seedGoal(env.db, {
      id: 'g-next',
      title: '下周到期目标',
      period_type: 'month',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      deadline: '2026-03-18',
    });
    const response = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', {
      week_start: '2026-03-16',
      buffer_ratio: 0.2,
    });
    expect(response.status).toBe(201);
    const plan = response.body.data;
    expect(plan.week_start).toBe('2026-03-16');
    expect(plan.week_end).toBe('2026-03-22');
    expect(plan.summary.previous_week_leftovers.items.map((item: any) => item.task_id)).toEqual(['t-old']);
    expect(plan.summary.due_goals.map((item: any) => item.goal_id)).toEqual(['g-next']);
    expect(plan.summary.daily_capacity.every((day: any) => !day.is_past)).toBe(true);
    expect(plan.summary.daily_capacity.every((day: any) => day.allocatable_minutes === 432)).toBe(true);
    expect(plan.summary.totals.available_minutes).toBe(7 * 540);
    expect(plan.summary.totals.buffer_minutes).toBe(7 * 108);
    expect(plan.allocations[0]).toMatchObject({ task_id: 't-old', date: '2026-03-16', start_time: '09:00' });
  });

  it('拒绝非周一 week_start 与非法 buffer_ratio、工作时间', async () => {
    expect((await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: '2026-03-10' })).status).toBe(400);
    expect((await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { buffer_ratio: 0.8 })).status).toBe(400);
    expect(
      (
        await apiCall(env.app, 'POST', '/api/weekly-plans/preview', {
          work_start: '18:00',
          work_end: '09:00',
        })
      ).status,
    ).toBe(400);
  });
});

describe('v1.4 周计划应用（版本校验、冲突、幂等与每日排程去重）', () => {
  let env: V14Env;

  beforeEach(async () => {
    env = await createV14Env();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('校验基线版本与过去日期、固定日程冲突，应用后重复调用幂等且不重复写日程', async () => {
    await seedTask(env.db, { id: 't1', title: '本周任务', due_date: '2026-03-11', estimated_minutes: 60 });
    await seedEvent(env.db, {
      id: 'e-fixed',
      title: '不可移动会议',
      date: '2026-03-11',
      start_time: '10:00',
      end_time: '11:00',
    });

    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START });
    expect(preview.status).toBe(201);
    const plan = preview.body.data;
    const baseline = plan.baseline_version;

    const wrongBaseline = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: '0'.repeat(64),
      idempotency_key: 'k-wrong',
    });
    expect(wrongBaseline.status).toBe(409);
    expect(wrongBaseline.body.error.details).toEqual({
      expected: baseline,
      received: '0'.repeat(64),
    });

    const pastItem = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-past',
      items: [{ task_id: 't1', date: '2026-03-09', start_time: '09:00', end_time: '10:00' }],
    });
    expect(pastItem.status).toBe(409);
    expect(pastItem.body.error.message).toContain('过去日期');

    const outsideWeek = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-outside',
      items: [{ task_id: 't1', date: '2026-03-16', start_time: '09:00', end_time: '10:00' }],
    });
    expect(outsideWeek.status).toBe(400);

    const conflict = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-conflict',
      items: [{ task_id: 't1', date: '2026-03-11', start_time: '10:30', end_time: '11:30' }],
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');
    expect(conflict.body.error.details).toMatchObject({ conflicting_event_id: 'e-fixed' });

    // 冲突失败不应改变计划状态或写入业务数据
    expect(await tableCount(env, 'events')).toBe(1);
    expect((await apiCall(env.app, 'GET', `/api/weekly-plans/${plan.id}`)).body.data.status).toBe('preview');

    const applied = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-ok',
      items: [{ task_id: 't1', date: '2026-03-11', start_time: '09:00', end_time: '10:00' }],
    });
    expect(applied.status).toBe(200);
    const result = applied.body.data;
    expect(result.deduplicated).toBe(false);
    expect(result.plan.status).toBe('confirmed');
    expect(result.plan.confirmed_at).not.toBeNull();
    expect(result.created_events).toHaveLength(1);
    expect(result.created_events[0]).toMatchObject({
      title: '本周任务',
      date: '2026-03-11',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 't1',
      note: '周计划',
    });
    expect(result.daily_plans).toEqual([
      {
        date: '2026-03-11',
        focus_task_ids: ['t1'],
        created: true,
        previous_focus_task_ids: null,
        deduplicated: false,
      },
    ]);
    expect(await tableCount(env, 'events')).toBe(2);

    // 相同幂等键重放：返回原结果且不重复建事件
    const replay = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-ok',
      items: [{ task_id: 't1', date: '2026-03-11', start_time: '09:00', end_time: '10:00' }],
    });
    expect(replay.status).toBe(200);
    expect(replay.body.data.deduplicated).toBe(true);
    expect(replay.body.data.created_events).toHaveLength(1);
    expect(replay.body.data.plan.status).toBe('confirmed');
    expect(await tableCount(env, 'events')).toBe(2);

    // 已确认计划用新幂等键再次应用：幂等返回，不重复写入
    const again = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: baseline,
      idempotency_key: 'k-again',
      items: [{ task_id: 't1', date: '2026-03-11', start_time: '09:00', end_time: '10:00' }],
    });
    expect(again.status).toBe(200);
    expect(again.body.data.deduplicated).toBe(true);
    expect(await tableCount(env, 'events')).toBe(2);
    // 幂等键不能被重排复用
    const crossKind = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'week_unreachable',
      baseline_version: baseline,
      idempotency_key: 'k-ok',
      changes: [],
    });
    expect(crossKind.status).toBe(409);
  });

  it('业务数据在预览后变化时拒绝应用旧基线，旧预览被替代后也拒绝应用', async () => {
    await seedTask(env.db, { id: 't1', due_date: '2026-03-11', estimated_minutes: 60 });
    const plan = (await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START })).body
      .data;
    // 预览后业务数据发生变化
    await seedEvent(env.db, {
      id: 'e-new',
      title: '新增会议',
      date: '2026-03-13',
      start_time: '09:00',
      end_time: '10:00',
    });
    const stale = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: plan.baseline_version,
      idempotency_key: 'k-stale',
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toContain('业务数据已发生变化');
    expect(stale.body.error.details.expected).toBe(plan.baseline_version);
    expect(stale.body.error.details.current).not.toBe(plan.baseline_version);
    expect((await apiCall(env.app, 'GET', `/api/weekly-plans/${plan.id}`)).body.data.status).toBe('preview');

    // 重新预览后，旧预览被 superseded，不可再应用
    const fresh = (await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START })).body
      .data;
    const superseded = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: plan.baseline_version,
      idempotency_key: 'k-superseded',
    });
    expect(superseded.status).toBe(409);

    const ok = await apiCall(env.app, 'POST', `/api/weekly-plans/${fresh.id}/apply`, {
      baseline_version: fresh.baseline_version,
      idempotency_key: 'k-fresh',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.created_events).toHaveLength(1);
    expect(ok.body.data.created_events[0].date).toBe('2026-03-10');
  });

  it('同一任务同日已有事件时跳过建事件，同时合并每日专注任务且不重复写 daily_plans', async () => {
    await seedTask(env.db, { id: 't1', title: '任务一', due_date: '2026-03-11', estimated_minutes: 60 });
    await seedTask(env.db, { id: 't2', title: '任务二', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedTask(env.db, { id: 't3', title: '任务三', due_date: '2026-03-13', estimated_minutes: 30 });
    await seedEvent(env.db, {
      id: 'e-existing-t2',
      title: '任务二',
      date: '2026-03-13',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 't2',
    });
    await seedDailyPlan(env.db, { date: '2026-03-12', focus_task_ids: ['t3'] });

    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START });
    const plan = preview.body.data;
    // 预览把已有当周日程的 t2 标记为 already_scheduled，不自动排期
    expect(plan.deferred.find((item: any) => item.task_id === 't2')?.reason).toBe('already_scheduled');

    const applied = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: plan.baseline_version,
      idempotency_key: 'k-dedupe',
      items: [
        { task_id: 't1', date: '2026-03-11', start_time: '09:00', end_time: '10:00' },
        { task_id: 't2', date: '2026-03-13', start_time: '09:00', end_time: '10:00' },
        { task_id: 't3', date: '2026-03-11', start_time: '10:00', end_time: '10:30' },
      ],
      daily_focus: [
        { date: '2026-03-11', focus_task_ids: ['t1', 't3'] },
        { date: '2026-03-12', focus_task_ids: ['t3'] },
      ],
    });
    expect(applied.status).toBe(200);
    const result = applied.body.data;
    expect(result.created_events.map((event: any) => event.task_id)).toEqual(['t1', 't3']);
    expect(result.deduplicated_items).toHaveLength(1);
    expect(result.deduplicated_items[0]).toMatchObject({ task_id: 't2', date: '2026-03-13' });
    expect(result.deduplicated_items[0].reason).toContain('当日已有该任务日程');

    // t2 未新建重复事件，事件总数为 1（已有）+ 2（新建）
    expect(await tableCount(env, 'events')).toBe(3);
    const t2Events = await env.db
      .prepare<{ count: number }>("SELECT COUNT(*) AS count FROM events WHERE task_id = 't2'")
      .get();
    expect(t2Events?.count).toBe(1);

    const dailyByDate = new Map<string, any>(result.daily_plans.map((item: any) => [item.date, item]));
    expect(dailyByDate.get('2026-03-11')).toEqual({
      date: '2026-03-11',
      focus_task_ids: ['t1', 't3'],
      created: true,
      previous_focus_task_ids: null,
      deduplicated: false,
    });
    // 03-12 已有相同专注列表，去重不重复写入
    expect(dailyByDate.get('2026-03-12')).toEqual({
      date: '2026-03-12',
      focus_task_ids: ['t3'],
      created: false,
      previous_focus_task_ids: ['t3'],
      deduplicated: true,
    });

    // 再验证已有不同专注列表会被覆盖且保留原工作时段
    const env2 = await createV14Env();
    try {
      await seedTask(env2.db, { id: 't1', due_date: '2026-03-11', estimated_minutes: 60 });
      await seedDailyPlan(env2.db, {
        date: '2026-03-11',
        work_start: '08:00',
        work_end: '17:00',
        focus_task_ids: ['old-task'],
      });
      const plan2 = (await apiCall(env2.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START })).body
        .data;
      const applied2 = await apiCall(env2.app, 'POST', `/api/weekly-plans/${plan2.id}/apply`, {
        baseline_version: plan2.baseline_version,
        idempotency_key: 'k-merge-focus',
        items: [{ task_id: 't1', date: '2026-03-11', start_time: '09:00', end_time: '10:00' }],
        daily_focus: [{ date: '2026-03-11', focus_task_ids: ['t1'] }],
      });
      expect(applied2.status).toBe(200);
      expect(applied2.body.data.daily_plans).toEqual([
        {
          date: '2026-03-11',
          focus_task_ids: ['t1'],
          created: false,
          previous_focus_task_ids: ['old-task'],
          deduplicated: false,
        },
      ]);
      const row = await env2.db
        .prepare<{ work_start: string; work_end: string; focus_task_ids: string }>(
          'SELECT work_start, work_end, focus_task_ids FROM daily_plans WHERE date = ?',
        )
        .get('2026-03-11');
      expect(row).toMatchObject({
        work_start: '08:00',
        work_end: '17:00',
        focus_task_ids: JSON.stringify(['t1']),
      });
    } finally {
      await env2.cleanup();
    }
  });

  it('write_events=false 时只写每日计划，且拒绝已委派/已完成任务写日程', async () => {
    await seedTask(env.db, { id: 't1', due_date: '2026-03-11', estimated_minutes: 60 });
    const plan = (await apiCall(env.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START })).body
      .data;
    const applied = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
      baseline_version: plan.baseline_version,
      idempotency_key: 'k-noevent',
      write_events: false,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.created_events).toEqual([]);
    expect(await tableCount(env, 'events')).toBe(0);
    expect(applied.body.data.daily_plans[0].focus_task_ids).toEqual(['t1']);

    const env2 = await createV14Env();
    try {
      await seedTask(env2.db, { id: 't-deleg', due_date: '2026-03-11', estimated_minutes: 60 });
      await seedDelegation(env2.db, { id: 'd1', source_task_id: 't-deleg', status: 'running' });
      const plan2 = (await apiCall(env2.app, 'POST', '/api/weekly-plans/preview', { week_start: V14_WEEK_START })).body
        .data;
      const rejected = await apiCall(env2.app, 'POST', `/api/weekly-plans/${plan2.id}/apply`, {
        baseline_version: plan2.baseline_version,
        idempotency_key: 'k-deleg',
        items: [{ task_id: 't-deleg', date: '2026-03-11', start_time: '09:00', end_time: '10:00' }],
      });
      expect(rejected.status).toBe(409);
      expect(await tableCount(env2, 'events')).toBe(0);
    } finally {
      await env2.cleanup();
    }
  });
});

describe('v1.4 动态重排预览与应用', () => {
  let env: V14Env;

  beforeEach(async () => {
    env = await createV14Env();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('urgent_insert：预览不写库，应用创建日程并按幂等键重放；校验固定/过去/冲突保护', async () => {
    await seedTask(env.db, { id: 't1', title: '紧急任务', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedEvent(env.db, {
      id: 'e-fixed',
      title: '全天候固定占用',
      date: '2026-03-10',
      start_time: '12:00',
      end_time: '17:50',
    });
    await seedEvent(env.db, { id: 'e-allday', title: '全天外出', date: '2026-03-11', all_day: true });

    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: V14_WEEK_START,
      trigger: 'urgent_insert',
      task_id: 't1',
    });
    expect(preview.status).toBe(200);
    const pv = preview.body.data;
    expect(pv.baseline_version).toMatch(/^[a-f0-9]{64}$/);
    expect(pv.trigger).toBe('urgent_insert');
    expect(pv.today).toBe('2026-03-10');
    expect(pv.preserved.past_dates).toEqual(['2026-03-09']);
    expect(pv.preserved.fixed_events.map((event: any) => event.event_id).sort()).toEqual(['e-allday', 'e-fixed']);
    expect(pv.changes).toHaveLength(1);
    expect(pv.changes[0]).toMatchObject({
      action: 'schedule',
      task_id: 't1',
      date: '2026-03-12',
      start_time: '09:00',
      end_time: '10:00',
      minutes_delta: 60,
    });
    expect(pv.changes[0].reason).toBeTruthy();
    expect(pv.changes[0].impact).toBeTruthy();
    expect(pv.next_actions.length).toBeGreaterThan(0);
    expect(pv.summary.overload).toBe(false);
    // 预览不写业务数据
    expect(await tableCount(env, 'events')).toBe(2);

    const applied = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'urgent_insert',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-urgent-1',
      changes: pv.changes,
    });
    expect(applied.status).toBe(200);
    const result = applied.body.data;
    expect(result.deduplicated).toBe(false);
    expect(result.applied.created_events).toHaveLength(1);
    expect(result.applied.created_events[0]).toMatchObject({
      title: '紧急任务',
      date: '2026-03-12',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 't1',
      note: '重排',
    });
    expect(result.changes[0]).toMatchObject({ action: 'schedule', task_id: 't1' });
    expect(await tableCount(env, 'events')).toBe(3);

    const replay = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'urgent_insert',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-urgent-1',
      changes: pv.changes,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.data.deduplicated).toBe(true);
    expect(await tableCount(env, 'events')).toBe(3);

    const stale = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'urgent_insert',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-urgent-stale',
      changes: pv.changes,
    });
    expect(stale.status).toBe(409);

    // 固定/过去/冲突保护
    const env2 = await createV14Env();
    try {
      await seedTask(env2.db, { id: 'tP', title: '受保护任务', due_date: '2026-03-11', estimated_minutes: 60 });
      await seedEvent(env2.db, {
        id: 'pastEv',
        title: '过去日程',
        date: '2026-03-09',
        start_time: '09:00',
        end_time: '10:00',
        task_id: 'tP',
      });
      await seedEvent(env2.db, {
        id: 'fixedEv',
        title: '固定会议',
        date: '2026-03-11',
        start_time: '09:00',
        end_time: '10:00',
      });
      await seedEvent(env2.db, {
        id: 'movableEv',
        title: '受保护任务',
        date: '2026-03-12',
        start_time: '09:00',
        end_time: '10:00',
        task_id: 'tP',
      });
      const base = (
        await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/preview', {
          week_start: V14_WEEK_START,
          trigger: 'urgent_insert',
          task_id: 'tP',
        })
      ).body.data;
      expect(base.detected.already_scheduled).toBe(true);

      const moveFixed = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-fixed',
        changes: [
          {
            action: 'move',
            task_id: 'tP',
            event_id: 'fixedEv',
            date: '2026-03-13',
            start_time: '09:00',
            end_time: '10:00',
          },
        ],
      });
      expect(moveFixed.status).toBe(409);
      expect(moveFixed.body.error.message).toContain('固定日程');

      const movePast = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-past',
        changes: [
          {
            action: 'move',
            task_id: 'tP',
            event_id: 'pastEv',
            date: '2026-03-13',
            start_time: '09:00',
            end_time: '10:00',
          },
        ],
      });
      expect(movePast.status).toBe(409);
      expect(movePast.body.error.message).toContain('过去日程');

      const schedulePast = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-schedule-past',
        changes: [
          { action: 'schedule', task_id: 'tP', date: '2026-03-09', start_time: '09:00', end_time: '10:00' },
        ],
      });
      expect(schedulePast.status).toBe(409);

      const overlap = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-overlap',
        changes: [
          {
            action: 'move',
            task_id: 'tP',
            event_id: 'movableEv',
            date: '2026-03-11',
            start_time: '09:00',
            end_time: '10:00',
          },
        ],
      });
      expect(overlap.status).toBe(409);
      expect(overlap.body.error.details).toMatchObject({ conflicting_event_id: 'fixedEv' });

      const releaseFixed = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-release-fixed',
        changes: [{ action: 'release', task_id: 'tP', event_id: 'fixedEv' }],
      });
      expect(releaseFixed.status).toBe(409);

      const moved = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: base.baseline_version,
        idempotency_key: 'protect-move-ok',
        changes: [
          {
            action: 'move',
            task_id: 'tP',
            event_id: 'movableEv',
            date: '2026-03-13',
            start_time: '09:00',
            end_time: '10:00',
          },
        ],
      });
      expect(moved.status).toBe(200);
      expect(moved.body.data.applied.moved_events).toHaveLength(1);
      expect(moved.body.data.applied.moved_events[0]).toMatchObject({
        id: 'movableEv',
        date: '2026-03-13',
      });
      const row = await env2.db
        .prepare<{ date: string; start_time: string; end_time: string }>(
          'SELECT date, start_time, end_time FROM events WHERE id = ?',
        )
        .get('movableEv');
      expect(row).toEqual({ date: '2026-03-13', start_time: '09:00', end_time: '10:00' });

      // 释放可移动的未来任务日程
      const nextPreview = (
        await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/preview', {
          week_start: V14_WEEK_START,
          trigger: 'urgent_insert',
          task_id: 'tP',
        })
      ).body.data;
      const released = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/apply', {
        week_start: V14_WEEK_START,
        trigger: 'urgent_insert',
        baseline_version: nextPreview.baseline_version,
        idempotency_key: 'protect-release-ok',
        changes: [{ action: 'release', task_id: 'tP', event_id: 'movableEv' }],
      });
      expect(released.status).toBe(200);
      expect(released.body.data.applied.released_event_ids).toEqual(['movableEv']);
      expect(await tableCount(env2, 'events')).toBe(2);
    } finally {
      await env2.cleanup();
    }
  });

  it('timeout：超时任务顺延到下一可用时段并同步截止日期', async () => {
    await seedTask(env.db, {
      id: 'tT',
      title: '超时任务',
      due_date: '2026-03-09',
      estimated_minutes: 60,
    });
    await seedEvent(env.db, {
      id: 'e-today',
      title: '超时任务',
      date: '2026-03-10',
      start_time: '11:00',
      end_time: '12:00',
      task_id: 'tT',
    });
    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: V14_WEEK_START,
      trigger: 'timeout',
      task_id: 'tT',
    });
    expect(preview.status).toBe(200);
    const pv = preview.body.data;
    expect(pv.detected).toMatchObject({
      task_id: 'tT',
      overdue_due_date: '2026-03-09',
      timed_out_today: true,
    });
    const effectiveChanges = pv.changes.filter((change: any) => change.action !== 'defer');
    expect(effectiveChanges[0]).toMatchObject({
      action: 'schedule',
      task_id: 'tT',
      date: '2026-03-10',
      start_time: '12:00',
      end_time: '13:00',
    });
    const dueChange = pv.changes.find((change: any) => change.action === 'defer');
    expect(dueChange).toMatchObject({ target_date: '2026-03-10' });
    expect(await tableCount(env, 'events')).toBe(1);

    const applied = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'timeout',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-timeout-1',
      changes: pv.changes,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied.created_events).toHaveLength(1);
    expect(applied.body.data.applied.created_events[0]).toMatchObject({
      task_id: 'tT',
      date: '2026-03-10',
      start_time: '12:00',
      end_time: '13:00',
    });
    expect(applied.body.data.applied.deferred_tasks).toEqual([
      { task_id: 'tT', title: '超时任务', previous_due_date: '2026-03-09', due_date: '2026-03-10' },
    ]);
    const taskRow = await env.db.prepare<{ due_date: string }>('SELECT due_date FROM tasks WHERE id = ?').get('tT');
    expect(taskRow?.due_date).toBe('2026-03-10');
    // 今日已结束的日程保持不变
    const original = await env.db
      .prepare<{ date: string; start_time: string; end_time: string }>(
        'SELECT date, start_time, end_time FROM events WHERE id = ?',
      )
      .get('e-today');
    expect(original).toEqual({ date: '2026-03-10', start_time: '11:00', end_time: '12:00' });
  });

  it('early_completion：释放未来日程并利用释放时段推进下一候选任务', async () => {
    await seedTask(env.db, {
      id: 'tDone',
      title: '提前完成任务',
      status: 'done',
      due_date: '2026-03-12',
      completed_at: '2026-03-09T02:00:00.000Z',
      estimated_minutes: 60,
    });
    await seedEvent(env.db, {
      id: 'e-future',
      title: '提前完成任务',
      date: '2026-03-12',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 'tDone',
    });
    await seedTask(env.db, {
      id: 'tCandidate',
      title: '可提前推进任务',
      due_date: '2026-03-13',
      priority: 'high',
      estimated_minutes: 30,
    });
    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: V14_WEEK_START,
      trigger: 'early_completion',
      task_id: 'tDone',
    });
    expect(preview.status).toBe(200);
    const pv = preview.body.data;
    expect(pv.detected).toMatchObject({ completed: true, early: true, future_event_ids: ['e-future'] });
    expect(pv.changes.map((change: any) => change.action)).toEqual(['release', 'schedule']);
    expect(pv.changes[0]).toMatchObject({ action: 'release', event_id: 'e-future', minutes_delta: -60 });
    expect(pv.changes[1]).toMatchObject({ action: 'schedule', task_id: 'tCandidate', date: '2026-03-10' });
    expect(pv.summary.reclaimed_minutes).toBe(60);
    expect(await tableCount(env, 'events')).toBe(1);

    const applied = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'early_completion',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-early-1',
      changes: pv.changes,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied.released_event_ids).toEqual(['e-future']);
    expect(applied.body.data.applied.created_events).toHaveLength(1);
    expect(applied.body.data.applied.created_events[0]).toMatchObject({ task_id: 'tCandidate' });
    const remainingEvents = await env.db.prepare<{ id: string; task_id: string }>('SELECT id, task_id FROM events').all();
    expect(remainingEvents).toHaveLength(1);
    expect(remainingEvents[0]).toMatchObject({ task_id: 'tCandidate' });
  });

  it('consecutive_delay：连续延期任务顺延到下周并同步截止日', async () => {
    await seedTask(env.db, {
      id: 'tD',
      title: '连续延期任务',
      due_date: '2026-03-08',
      estimated_minutes: 60,
    });
    await seedCarryover(env.db, {
      id: 'c1',
      date: '2026-03-06',
      task_id: 'tD',
      action: 'move',
      target_date: '2026-03-07',
      previous_due_date: '2026-03-05',
    });
    await seedCarryover(env.db, {
      id: 'c2',
      date: '2026-03-07',
      task_id: 'tD',
      action: 'keep',
      previous_due_date: '2026-03-06',
    });
    await seedEvent(env.db, {
      id: 'e-d',
      title: '连续延期任务',
      date: '2026-03-11',
      start_time: '09:00',
      end_time: '10:00',
      task_id: 'tD',
    });
    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: V14_WEEK_START,
      trigger: 'consecutive_delay',
      task_id: 'tD',
    });
    expect(preview.status).toBe(200);
    const pv = preview.body.data;
    expect(pv.detected.consecutive_delays).toBeGreaterThanOrEqual(2);
    expect(pv.detected.delay_dates).toEqual(expect.arrayContaining(['2026-03-06', '2026-03-07']));
    const moveChange = pv.changes.find((change: any) => change.action === 'move');
    expect(moveChange).toMatchObject({
      event_id: 'e-d',
      date: '2026-03-16',
      start_time: '09:00',
      end_time: '10:00',
      reason: expect.stringContaining('连续延期'),
    });
    const deferChange = pv.changes.find((change: any) => change.action === 'defer');
    expect(deferChange).toMatchObject({ target_date: '2026-03-16' });
    expect(pv.summary.deferred_minutes).toBe(60);

    const applied = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'consecutive_delay',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-delay-1',
      changes: pv.changes,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied.moved_events).toHaveLength(1);
    expect(applied.body.data.applied.moved_events[0]).toMatchObject({ id: 'e-d', date: '2026-03-16' });
    expect(applied.body.data.applied.deferred_tasks).toEqual([
      { task_id: 'tD', title: '连续延期任务', previous_due_date: '2026-03-08', due_date: '2026-03-16' },
    ]);
  });

  it('week_unreachable：识别超载并延后低优先级任务，容量足够时给出可达建议', async () => {
    for (let index = 1; index <= 5; index += 1) {
      await seedTask(env.db, {
        id: `u${index}`,
        title: `大任务 ${index}`,
        due_date: '2026-03-12',
        priority: 'low',
        estimated_minutes: 1000,
      });
    }
    const preview = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: V14_WEEK_START,
      trigger: 'week_unreachable',
    });
    expect(preview.status).toBe(200);
    const pv = preview.body.data;
    expect(pv.detected).toMatchObject({
      workload_minutes: 5000,
      remaining_allocatable_minutes: 2448,
      overload_minutes: 2552,
      unreachable: true,
    });
    expect(pv.summary.overload).toBe(true);
    expect(pv.summary.available_minutes).toBe(3060);
    expect(pv.next_actions.length).toBeGreaterThan(0);
    expect(pv.changes.map((change: any) => change.action)).toEqual(['defer', 'defer', 'defer']);
    expect(pv.changes.map((change: any) => change.task_id)).toEqual(['u1', 'u2', 'u3']);
    for (const change of pv.changes) {
      expect(change.target_date).toBe('2026-03-16');
    }
    expect(pv.summary.deferred_minutes).toBe(3000);
    // 预览不修改任务截止日
    const beforeRows = await env.db.prepare<{ id: string; due_date: string }>('SELECT id, due_date FROM tasks ORDER BY id').all();
    expect(beforeRows.every((row) => row.due_date === '2026-03-12')).toBe(true);

    const applied = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: V14_WEEK_START,
      trigger: 'week_unreachable',
      baseline_version: pv.baseline_version,
      idempotency_key: 'replan-unreachable-1',
      changes: pv.changes,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied.deferred_tasks).toHaveLength(3);
    const afterRows = await env.db
      .prepare<{ id: string; due_date: string }>('SELECT id, due_date FROM tasks Order BY id')
      .all();
    expect(afterRows.find((row) => row.id === 'u1')?.due_date).toBe('2026-03-16');
    expect(afterRows.find((row) => row.id === 'u2')?.due_date).toBe('2026-03-16');
    expect(afterRows.find((row) => row.id === 'u3')?.due_date).toBe('2026-03-16');
    expect(afterRows.find((row) => row.id === 'u4')?.due_date).toBe('2026-03-12');
    expect(afterRows.find((row) => row.id === 'u5')?.due_date).toBe('2026-03-12');

    const env2 = await createV14Env();
    try {
      await seedTask(env2.db, { id: 'small', due_date: '2026-03-12', estimated_minutes: 30 });
      const reachable = await apiCall(env2.app, 'POST', '/api/weekly-plans/replan/preview', {
        week_start: V14_WEEK_START,
        trigger: 'week_unreachable',
      });
      expect(reachable.status).toBe(200);
      expect(reachable.body.data.detected).toMatchObject({ unreachable: false, overload_minutes: 0 });
      expect(reachable.body.data.changes).toEqual([]);
      expect(reachable.body.data.next_actions[0].id).toBe('week_reachable');
    } finally {
      await env2.cleanup();
    }
  });
});
