import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyReplan, applyWeeklyPlan, createWeeklyPlanPreview, getWeeklyPlan, previewReplan } from '../src/services/weekly-plans';
import {
  apiCall, createV14Env, seedCarryover, seedDelegation, seedDependency, seedEvent, seedTask,
  V14_NOW_MS as noon, V14_TODAY as today, type V14Env,
} from './v14-helpers';

let env: V14Env;
beforeEach(async () => { env = await createV14Env(); });
afterEach(async () => { await env.cleanup(); });

const tomorrow = '2026-03-11';
const task = { id: 'a', due_date: '2026-03-12', estimated_minutes: 30 };
const slot = { task_id: 'a', date: today, start_time: '14:00', end_time: '14:30' };
const trigger = 'urgent_insert';
const conflict = { code: 'CONFLICT', statusCode: 409 };
const preview = () => createWeeklyPlanPreview(env.db, {}, noon);

async function expectOneCommit(writes: Promise<unknown>[]) {
  const results = await Promise.allSettled(writes);
  expect(results.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: conflict }]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(await env.db.prepare('SELECT id FROM weekly_plan_applications').all()).toHaveLength(1);
}

describe('确认时的时钟与基线', () => {
  it.each(['move', 'release'] as const)('预览后原日程结束，%s 不得改变原记录', async (action) => {
    await seedTask(env.db, task);
    const original = { id: 'old', task_id: 'a', date: today, start_time: '09:00', end_time: '10:00' };
    await seedEvent(env.db, original);
    const { baseline_version } = await previewReplan(env.db, { trigger, task_id: 'a' }, noon - 4 * 3600000);
    await expect(applyReplan(env.db, {
      trigger, baseline_version, idempotency_key: action, changes: [{ action, ...slot, event_id: 'old' }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare('SELECT * FROM events').all()).toMatchObject([original]);
  });

  it.each(['move', 'schedule'] as const)('拒绝 %s 到今天已过去的时段', async (action) => {
    await seedTask(env.db, task);
    if (action === 'move') await seedEvent(env.db, { ...slot, id: 'later' });
    const { baseline_version } = await preview();
    await expect(applyReplan(env.db, {
      trigger, baseline_version, idempotency_key: action,
      changes: [{ action, ...slot, event_id: 'later', start_time: '11:30', end_time: '12:30' }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare('SELECT * FROM weekly_plan_applications').all()).toEqual([]);
  });

  it('周计划预览后时间流逝，即使数据基线未变也不写过期时段', async () => {
    await seedTask(env.db, task);
    const plan = await preview();
    expect(plan.allocations[0]?.start_time).toBe('12:00');
    await expect(applyWeeklyPlan(env.db, plan.id, {
      baseline_version: plan.baseline_version, idempotency_key: 'late',
    }, noon + 3600000)).rejects.toMatchObject(conflict);
    expect((await getWeeklyPlan(env.db, plan.id)).status).toBe('preview');
    expect(await env.db.prepare('SELECT * FROM events').all()).toEqual([]);
    expect(await env.db.prepare('SELECT * FROM daily_plans').all()).toEqual([]);
  });

  it('不同键并发延期，同一基线只能提交一次', async () => {
    await seedTask(env.db, { ...task, due_date: '2026-03-09' });
    const { baseline_version } = await previewReplan(env.db, { trigger: 'timeout', task_id: 'a' }, noon);
    await expectOneCommit([tomorrow, '2026-03-12'].map((target_date) => applyReplan(env.db, {
      trigger: 'timeout', baseline_version, idempotency_key: target_date,
      changes: [{ action: 'defer', task_id: 'a', target_date }],
    }, noon)));
    const saved = await env.db.prepare<{ idempotency_key: string }>('SELECT idempotency_key FROM weekly_plan_applications').get();
    expect(await env.db.prepare('SELECT due_date FROM tasks').get()).toEqual({ due_date: saved?.idempotency_key });
  });

  it('两周的预览共享业务数据，先提交的周计划使另一份基线失效', async () => {
    await seedTask(env.db, task);
    const plans = [await preview(), await createWeeklyPlanPreview(env.db, { week_start: '2026-03-16' }, noon)];
    await expectOneCommit(plans.map((p) => applyWeeklyPlan(env.db, p.id, {
      baseline_version: p.baseline_version, idempotency_key: p.id,
    }, noon)));
    expect(await env.db.prepare('SELECT * FROM events').all()).toHaveLength(1);
    expect(await env.db.prepare('SELECT * FROM daily_plans').all()).toHaveLength(1);
  });
});

it('确认的分配、时间汇总、刷新与幂等重放都反映用户编辑', async () => {
  await seedTask(env.db, task);
  await seedTask(env.db, { ...task, id: 'b' });
  const plan = await preview();
  expect(plan.allocations).toHaveLength(2);
  const item = { ...slot, date: tomorrow, start_time: '10:00', end_time: '10:45' };
  const apply = () => applyWeeklyPlan(env.db, plan.id, {
    baseline_version: plan.baseline_version, idempotency_key: 'edit', items: [item],
  }, noon);
  const result = await apply();
  expect(result.created_events).toMatchObject([item]);
  expect(result.plan.allocations).toMatchObject([{ ...item, minutes: 45 }]);
  expect(result.plan.summary.totals).toMatchObject({
    planned_minutes: 45, unallocated_minutes: plan.summary.totals.allocatable_minutes - 45,
  });
  expect(await getWeeklyPlan(env.db, plan.id)).toEqual(result.plan);
  expect(await apply()).toEqual({ ...result, deduplicated: true });
});

describe('前置任务的结束时间', () => {
  it.each([
    { minutes: 330, date: tomorrow, time: '14:30' },
    { minutes: 90, date: today, time: '14:30' },
  ])('前置任务 $minutes 分钟，不能把后继排到更早的空档', async ({ minutes, date, time }) => {
    await seedTask(env.db, { ...task, estimated_minutes: minutes });
    await seedTask(env.db, { ...task, id: 'b' });
    await seedDependency(env.db, { task_id: 'b', depends_on_task_id: 'a' });
    await seedEvent(env.db, { id: 'meeting', date: today, start_time: '12:30', end_time: '13:00' });
    expect((await preview()).allocations).toMatchObject([
      { task_id: 'a', date, end_time: time }, { task_id: 'b', date, start_time: time },
    ]);
  });

  it('多项已有前置日程取最晚的结束时间，周计划与紧急插入都避开早期空档', async () => {
    await seedTask(env.db, task);
    for (const [id, date] of [['b', tomorrow], ['c', today]] as const) {
      await seedTask(env.db, { ...task, id });
      await seedEvent(env.db, { ...slot, date, id, task_id: id });
      await seedDependency(env.db, { task_id: 'a', depends_on_task_id: id });
    }
    const expected = { task_id: 'a', date: tomorrow, start_time: '14:30' };
    expect((await preview()).allocations).toMatchObject([expected]);
    const replan = await previewReplan(env.db, { trigger, task_id: 'a' }, noon);
    expect(replan.changes).toMatchObject([expected]);
    await expect(applyReplan(env.db, {
      trigger, baseline_version: replan.baseline_version, idempotency_key: 'too-early',
      changes: [{ action: 'schedule', ...slot, start_time: '13:00', end_time: '13:30' }],
    }, noon)).rejects.toMatchObject(conflict);
  });

  it('所有前置任务结束前已到截止日则延后，手动逆序确认也应回滚', async () => {
    await seedTask(env.db, { ...task, estimated_minutes: 330 });
    await seedTask(env.db, { ...task, id: 'b', due_date: today });
    await seedTask(env.db, { ...task, id: 'c' });
    for (const id of ['a', 'c']) await seedDependency(env.db, { task_id: 'b', depends_on_task_id: id });
    const plan = await preview();
    expect(plan.deferred).toMatchObject([{ task_id: 'b' }]);
    await expect(applyWeeklyPlan(env.db, plan.id, {
      baseline_version: plan.baseline_version, idempotency_key: 'reverse',
      items: [{ ...slot, date: tomorrow }, { ...slot, task_id: 'b' }, { ...slot, task_id: 'c', start_time: '13:00', end_time: '13:30' }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare('SELECT * FROM events').all()).toEqual([]);
  });
});

describe('任务可排程状态', () => {
  beforeEach(async () => {
    await seedTask(env.db, task);
    await seedTask(env.db, { id: 'cancelled', cancelled_at: new Date(noon).toISOString() });
    await seedTask(env.db, { id: 'done', status: 'done', completed_at: new Date(noon).toISOString() });
    await seedTask(env.db, { id: 'delegated' });
    await seedDelegation(env.db, { id: 'd', source_task_id: 'delegated' });
  });

  it.each(['missing', 'cancelled', 'done', 'delegated'])('显式和推导的每日专注都拒绝 %s', async (task_id) => {
    const plan = await preview();
    for (const options of [
      { write_events: false, items: [{ ...slot, task_id }] },
      { items: [slot], daily_focus: [{ date: today, focus_task_ids: ['a', task_id] }] },
    ]) {
      const res = await apiCall(env.app, 'POST', `/api/weekly-plans/${plan.id}/apply`, {
        ...options, baseline_version: plan.baseline_version, idempotency_key: 'focus',
      });
      expect(res.status).toBe(409);
      expect(await env.db.prepare('SELECT * FROM daily_plans').all()).toEqual([]);
      expect(await env.db.prepare('SELECT * FROM events').all()).toEqual([]);
    }
  });

  it.each(['cancelled', 'done', 'delegated'])('紧急插入预览拒绝 %s', async (task_id) => {
    await expect(previewReplan(env.db, { trigger, task_id }, noon)).rejects.toMatchObject(conflict);
  });

  it('重排逐条校验，第二项已委派时整批回滚', async () => {
    const { baseline_version } = await previewReplan(env.db, { trigger, task_id: 'a' }, noon);
    await expect(applyReplan(env.db, {
      trigger, baseline_version, idempotency_key: 'batch', changes: [
        { action: 'schedule', ...slot },
        { action: 'schedule', ...slot, task_id: 'delegated', date: tomorrow },
      ],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare('SELECT * FROM events').all()).toEqual([]);
  });
});

describe('超时与连续延期预览的状态处理', () => {
  const overdue = '2026-03-09';
  it('已完成任务的 timeout 预览返回提示而非 409', async () => {
    await seedTask(env.db, { id: 'done', status: 'done', completed_at: new Date(noon).toISOString(), due_date: overdue });
    const res = await previewReplan(env.db, { trigger: 'timeout', task_id: 'done' }, noon);
    expect(res.next_actions).toMatchObject([{ id: 'timeout_task_done', related_task_ids: ['done'] }]);
    expect(res.changes).toEqual([]);
  });

  it('已取消任务的 timeout 预览返回未检测到超时而非 409', async () => {
    await seedTask(env.db, { id: 'cancelled', cancelled_at: new Date(noon).toISOString(), due_date: overdue });
    const res = await previewReplan(env.db, { trigger: 'timeout', task_id: 'cancelled' }, noon);
    expect(res.next_actions).toMatchObject([{ id: 'timeout_not_detected', related_task_ids: ['cancelled'] }]);
    expect(res.changes).toEqual([]);
  });

  it('已委派任务的 timeout 预览仍返回 409', async () => {
    await seedTask(env.db, { id: 'delegated', due_date: overdue });
    await seedDelegation(env.db, { id: 'd', source_task_id: 'delegated' });
    await expect(previewReplan(env.db, { trigger: 'timeout', task_id: 'delegated' }, noon)).rejects.toMatchObject(conflict);
  });

  it('已委派任务的连续延期预览不生成变更，应用 defer 返回 409', async () => {
    await seedTask(env.db, { id: 'delegated', due_date: overdue });
    await seedDelegation(env.db, { id: 'd', source_task_id: 'delegated' });
    await seedCarryover(env.db, { id: 'c1', date: '2026-03-06', task_id: 'delegated', action: 'move', target_date: '2026-03-07' });
    const preview = await previewReplan(env.db, { trigger: 'consecutive_delay', task_id: 'delegated' }, noon);
    expect(preview.changes).toEqual([]);
    expect(preview.next_actions).toMatchObject([{ id: 'delay_task_delegated', related_task_ids: ['delegated'] }]);
    await expect(applyReplan(env.db, {
      trigger: 'consecutive_delay', baseline_version: preview.baseline_version, idempotency_key: 'defer-delegated',
      changes: [{ action: 'defer', task_id: 'delegated', target_date: tomorrow }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare('SELECT due_date FROM tasks WHERE id = ?').get('delegated')).toMatchObject({ due_date: overdue });
  });
});
