import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyReplan, applyWeeklyPlan, createWeeklyPlanPreview, getWeeklyPlan, previewReplan } from '../src/services/weekly-plans';
import {
  apiCall, createV14Env, seedCarryover, seedDailyPlan, seedDelegation, seedDependency, seedEvent, seedTask,
  V14_NOW_MS as noon, V14_TODAY as today, V14_WEEK_START as weekStart, type V14Env,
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

describe('重排依赖联动与最终校验', () => {
  it('consecutive_delay 顺延前置 A 时联动后继 B，原样确认后保持 B 在 A 之后', async () => {
    await seedTask(env.db, { id: 'a', title: '前置 A', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedTask(env.db, { id: 'b', title: '后继 B', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedDependency(env.db, { task_id: 'b', depends_on_task_id: 'a' });
    await seedEvent(env.db, { id: 'ea', title: '前置 A', task_id: 'a', date: tomorrow, start_time: '09:00', end_time: '10:00' });
    await seedEvent(env.db, { id: 'eb', title: '后继 B', task_id: 'b', date: tomorrow, start_time: '10:00', end_time: '11:00' });
    await seedCarryover(env.db, { id: 'c1', date: '2026-03-06', task_id: 'a', action: 'move', target_date: '2026-03-07' });
    await seedCarryover(env.db, { id: 'c2', date: '2026-03-07', task_id: 'a', action: 'keep' });

    const pv = await previewReplan(env.db, { week_start: weekStart, trigger: 'consecutive_delay', task_id: 'a' }, noon);
    const moveA = pv.changes.find((c) => c.action === 'move' && c.task_id === 'a');
    const moveB = pv.changes.find((c) => c.action === 'move' && c.task_id === 'b');
    expect(moveA).toMatchObject({ event_id: 'ea', date: '2026-03-16', start_time: '09:00', end_time: '10:00' });
    expect(moveB).toMatchObject({ event_id: 'eb', date: '2026-03-16', start_time: '10:00', end_time: '11:00' });

    const applied = await applyReplan(env.db, {
      week_start: weekStart,
      trigger: 'consecutive_delay',
      baseline_version: pv.baseline_version,
      idempotency_key: 'cascade-ok',
      changes: pv.changes,
    }, noon);
    expect(applied.applied.moved_events.map((e) => ({ id: e.id, date: e.date, start_time: e.start_time }))).toEqual([
      { id: 'ea', date: '2026-03-16', start_time: '09:00' },
      { id: 'eb', date: '2026-03-16', start_time: '10:00' },
    ]);
  });

  it('手动编辑只顺延前置 A 而不调整后继 B，整批返回 409 并回滚', async () => {
    await seedTask(env.db, { id: 'a', title: '前置 A', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedTask(env.db, { id: 'b', title: '后继 B', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedDependency(env.db, { task_id: 'b', depends_on_task_id: 'a' });
    await seedEvent(env.db, { id: 'ea', title: '前置 A', task_id: 'a', date: tomorrow, start_time: '09:00', end_time: '10:00' });
    await seedEvent(env.db, { id: 'eb', title: '后继 B', task_id: 'b', date: tomorrow, start_time: '10:00', end_time: '11:00' });
    await seedCarryover(env.db, { id: 'c1', date: '2026-03-06', task_id: 'a', action: 'move', target_date: '2026-03-07' });

    const pv = await previewReplan(env.db, { week_start: weekStart, trigger: 'consecutive_delay', task_id: 'a' }, noon);
    await expect(applyReplan(env.db, {
      week_start: weekStart,
      trigger: 'consecutive_delay',
      baseline_version: pv.baseline_version,
      idempotency_key: 'move-a-only',
      changes: [{ action: 'move', task_id: 'a', event_id: 'ea', date: '2026-03-16', start_time: '09:00', end_time: '10:00' }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare<{ date: string }>('SELECT date FROM events WHERE id = ?').get('ea')).toEqual({ date: tomorrow });
    expect(await env.db.prepare('SELECT id FROM weekly_plan_applications').all()).toEqual([]);
  });

  it('释放未完成前置 A 的唯一日程而保留后继 B 时，返回 409 并回滚', async () => {
    await seedTask(env.db, { id: 'a', title: '前置 A', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedTask(env.db, { id: 'b', title: '后继 B', due_date: '2026-03-12', estimated_minutes: 60 });
    await seedDependency(env.db, { task_id: 'b', depends_on_task_id: 'a' });
    await seedEvent(env.db, { id: 'ea', title: '前置 A', task_id: 'a', date: tomorrow, start_time: '09:00', end_time: '10:00' });
    await seedEvent(env.db, { id: 'eb', title: '后继 B', task_id: 'b', date: tomorrow, start_time: '10:00', end_time: '11:00' });

    const pv = await previewReplan(env.db, { week_start: weekStart, trigger: 'week_unreachable' }, noon);
    await expect(applyReplan(env.db, {
      week_start: weekStart,
      trigger: 'week_unreachable',
      baseline_version: pv.baseline_version,
      idempotency_key: 'release-a-only',
      changes: [{ action: 'release', task_id: 'a', event_id: 'ea' }],
    }, noon)).rejects.toMatchObject(conflict);
    expect(await env.db.prepare<{ id: string }>('SELECT id FROM events ORDER BY id').all()).toEqual([{ id: 'ea' }, { id: 'eb' }]);
  });
});

describe('紧急插入周界筛选与同日重排去重', () => {
  it('仅有今日已结束事件或下周一事件时，urgent_insert 仍应安排本周空档', async () => {
    await seedTask(env.db, { id: 'u-ended', title: '今日已结束', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedEvent(env.db, { id: 'e-ended', task_id: 'u-ended', date: today, start_time: '09:00', end_time: '10:00' });
    const pvEnded = await previewReplan(env.db, { week_start: weekStart, trigger: 'urgent_insert', task_id: 'u-ended' }, noon);
    expect(pvEnded.detected.already_scheduled).toBe(false);
    expect(pvEnded.changes).toMatchObject([{ action: 'schedule', task_id: 'u-ended', date: today }]);

    await seedTask(env.db, { id: 'u-next', title: '仅下周有日程', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedEvent(env.db, { id: 'e-next', task_id: 'u-next', date: '2026-03-16', start_time: '09:00', end_time: '10:00' });
    const pvNext = await previewReplan(env.db, { week_start: weekStart, trigger: 'urgent_insert', task_id: 'u-next' }, noon);
    expect(pvNext.detected.already_scheduled).toBe(false);
    expect(pvNext.changes).toMatchObject([{ action: 'schedule', task_id: 'u-next', date: today }]);

    await seedTask(env.db, { id: 'u-allday', title: '今日全天日程', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedEvent(env.db, { id: 'e-allday', task_id: 'u-allday', date: today, all_day: true, start_time: null, end_time: null });
    const pvAllDay = await previewReplan(env.db, { week_start: weekStart, trigger: 'urgent_insert', task_id: 'u-allday' }, noon);
    expect(pvAllDay.detected.already_scheduled).toBe(true);
    expect(pvAllDay.changes).toEqual([]);
    expect(pvAllDay.next_actions).toMatchObject([{ id: 'urgent_already_scheduled' }]);
  });

  it.each([
    { label: '已结束在前、未结束在后', first: ['09:00', '10:00'], second: ['15:00', '16:00'] },
    { label: '未结束在前、已结束在后', first: ['15:00', '16:00'], second: ['09:00', '10:00'] },
  ] as const)('同日存在已结束与未结束两条事件（$label），提交 13:00 schedule 被去重不写第三条', async ({ first, second }) => {
    await seedTask(env.db, { id: 't-dup', title: '同日多条', due_date: '2026-03-12', estimated_minutes: 30 });
    await seedEvent(env.db, { id: 'e1', task_id: 't-dup', date: today, start_time: first[0], end_time: first[1] });
    await seedEvent(env.db, { id: 'e2', task_id: 't-dup', date: today, start_time: second[0], end_time: second[1] });

    const pv = await previewReplan(env.db, { week_start: weekStart, trigger: 'urgent_insert', task_id: 't-dup' }, noon);
    expect(pv.detected.already_scheduled).toBe(true);
    const res = await applyReplan(env.db, {
      week_start: weekStart,
      trigger: 'urgent_insert',
      baseline_version: pv.baseline_version,
      idempotency_key: `dedup-${first[0]}`,
      changes: [{ action: 'schedule', task_id: 't-dup', date: today, start_time: '13:00', end_time: '13:30' }],
    }, noon);
    expect(res.applied.created_events).toEqual([]);
    expect(res.applied.deduplicated_items).toMatchObject([{ task_id: 't-dup', date: today }]);
    expect(await env.db.prepare('SELECT id FROM events WHERE task_id = ?').all('t-dup')).toHaveLength(2);
  });
});

describe('week_unreachable 工作量抵扣、截止日同步与批次上限', () => {
  it('已刚好排满的任务不误报超载；部分已排按剩余工作量计；移至下周同步截止日且再次预览可达', async () => {
    // 仅剩今天 16:00-16:30 可工作，其余日期全天占满
    await seedDailyPlan(env.db, { date: today, work_start: '16:00', work_end: '16:30' });
    for (const d of ['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15']) {
      await seedEvent(env.db, { id: `block-${d}`, date: d, all_day: true, start_time: null, end_time: null, title: '全天阻塞' });
    }
    await seedTask(env.db, { id: 'fit', title: '刚好排满任务', due_date: '2026-03-15', estimated_minutes: 30 });
    await seedEvent(env.db, { id: 'e-fit', task_id: 'fit', date: today, start_time: '16:00', end_time: '16:30', title: '刚好排满任务' });

    const fitPreview = await previewReplan(env.db, { week_start: weekStart, trigger: 'week_unreachable' }, noon);
    expect(fitPreview.detected).toMatchObject({ unreachable: false, workload_minutes: 0, overload_minutes: 0 });
    expect(fitPreview.changes).toEqual([]);

    // 改为 60 分钟任务（已排 30 分钟，还差 30 分钟无法在本周完成），必须移至下周并同步截止日
    await env.db.prepare('UPDATE tasks SET estimated_minutes = 60 WHERE id = ?').run('fit');
    const partialPreview = await previewReplan(env.db, { week_start: weekStart, trigger: 'week_unreachable' }, noon);
    expect(partialPreview.detected).toMatchObject({ unreachable: true, workload_minutes: 30, overload_minutes: 30 });
    expect(partialPreview.changes.some((c) => c.action === 'move' && c.event_id === 'e-fit')).toBe(true);
    expect(partialPreview.changes.some((c) => c.action === 'defer' && c.task_id === 'fit' && c.target_date === '2026-03-16')).toBe(true);

    const applied = await applyReplan(env.db, {
      week_start: weekStart,
      trigger: 'week_unreachable',
      baseline_version: partialPreview.baseline_version,
      idempotency_key: 'sync-due-after-move',
      changes: partialPreview.changes,
    }, noon);
    expect(applied.applied.deferred_tasks).toMatchObject([{ task_id: 'fit', due_date: '2026-03-16' }]);

    // 再次预览不再要求延期
    const afterPreview = await previewReplan(env.db, { week_start: weekStart, trigger: 'week_unreachable' }, noon);
    expect(afterPreview.detected).toMatchObject({ unreachable: false, overload_minutes: 0 });
    expect(afterPreview.changes).toEqual([]);
  });

  it('102 项到期任务且本周无空档：预览按 100 项生成可应用完整批次，原样确认后再次预览处理剩余 2 项', async () => {
    for (const d of [today, '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15']) {
      await seedEvent(env.db, { id: `full-${d}`, date: d, all_day: true, start_time: null, end_time: null, title: '全天占满' });
    }
    for (let i = 1; i <= 102; i += 1) {
      await seedTask(env.db, {
        id: `bulk-${String(i).padStart(3, '0')}`,
        title: `批量任务 ${i}`,
        due_date: '2026-03-15',
        estimated_minutes: 30,
      });
    }

    const first = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: weekStart,
      trigger: 'week_unreachable',
    });
    expect(first.status).toBe(200);
    expect(first.body.data.changes.length).toBeLessThanOrEqual(100);
    expect(first.body.data.changes.length).toBe(100);
    expect(first.body.data.detected).toMatchObject({
      batch_truncated: true,
      remaining_candidate_count: 2,
    });
    expect(first.body.data.next_actions.some((a: any) => a.id === 'unreachable_batch_limit')).toBe(true);

    const apply1 = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: weekStart,
      trigger: 'week_unreachable',
      baseline_version: first.body.data.baseline_version,
      idempotency_key: 'bulk-batch-1',
      changes: first.body.data.changes,
    });
    expect(apply1.status).toBe(200);
    expect(apply1.body.data.applied.deferred_tasks).toHaveLength(100);

    const second = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/preview', {
      week_start: weekStart,
      trigger: 'week_unreachable',
    });
    expect(second.status).toBe(200);
    expect(second.body.data.changes).toHaveLength(2);
    expect(second.body.data.detected.batch_truncated).toBe(false);
    const apply2 = await apiCall(env.app, 'POST', '/api/weekly-plans/replan/apply', {
      week_start: weekStart,
      trigger: 'week_unreachable',
      baseline_version: second.body.data.baseline_version,
      idempotency_key: 'bulk-batch-2',
      changes: second.body.data.changes,
    });
    expect(apply2.status).toBe(200);
    expect(apply2.body.data.applied.deferred_tasks).toHaveLength(2);
  });
});

describe('部分确认重排后的汇总重算', () => {
  it('early_completion 仅确认释放两条 30 分钟事件中的一条时，reclaimed=30 且 allocated=30，刷新与幂等重放一致', async () => {
    await seedTask(env.db, {
      id: 'done-early',
      title: '提前完成',
      status: 'done',
      due_date: '2026-03-14',
      completed_at: new Date(noon).toISOString(),
      estimated_minutes: 60,
    });
    await seedEvent(env.db, { id: 'rel-1', task_id: 'done-early', date: tomorrow, start_time: '09:00', end_time: '09:30' });
    await seedEvent(env.db, { id: 'rel-2', task_id: 'done-early', date: tomorrow, start_time: '10:00', end_time: '10:30' });

    const pv = await previewReplan(env.db, { week_start: weekStart, trigger: 'early_completion', task_id: 'done-early' }, noon);
    expect(pv.summary.reclaimed_minutes).toBe(60);
    expect(pv.changes.filter((c) => c.action === 'release')).toHaveLength(2);

    const firstRelease = pv.changes.find((c) => c.action === 'release' && c.event_id === 'rel-1')!;
    const applyPayload = {
      week_start: weekStart,
      trigger: 'early_completion' as const,
      baseline_version: pv.baseline_version,
      idempotency_key: 'partial-release-1',
      changes: [firstRelease],
    };
    const applied = await applyReplan(env.db, applyPayload, noon);
    expect(applied.summary.reclaimed_minutes).toBe(30);
    expect(applied.summary.allocated_minutes).toBe(30);
    expect(applied.applied.released_event_ids).toEqual(['rel-1']);

    // 刷新核对库中实际剩余事件与重放一致
    const dbEvents = await env.db.prepare<{ id: string }>('SELECT id FROM events').all();
    expect(dbEvents).toEqual([{ id: 'rel-2' }]);
    const replay = await applyReplan(env.db, applyPayload, noon);
    expect(replay).toEqual({ ...applied, deduplicated: true });
  });
});
