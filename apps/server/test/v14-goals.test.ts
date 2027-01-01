import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { V14_STORAGE_TABLES } from '@dashboard/shared';
import { buildApp } from '../src/app';
import { createSqliteDb, openDb } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { addGoalLink, archiveGoal, pauseGoal, updateGoal } from '../src/services/goals';
import {
  apiCall,
  createV14Env,
  seedCheckin,
  seedDelegation,
  seedFocusSession,
  seedHabit,
  seedTask,
  V14_NOW_MS,
  V14_TODAY,
  type V14Env,
} from './v14-helpers';

describe('v1.4 目标数据服务', () => {
  let env: V14Env;

  beforeEach(async () => {
    env = await createV14Env();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('创建目标时派生周期边界、校验截止日期并支持自定义数值进度', async () => {
    const created = await apiCall(env.app, 'POST', '/api/goals', {
      title: 'Q2 版本发布',
      period_type: 'quarter',
      period_start: '2026-04-01',
      priority: 'high',
      milestones: [{ title: '完成联调', due_date: '2026-05-15' }],
    });
    expect(created.status).toBe(201);
    const goal = created.body.data;
    expect(goal).toMatchObject({
      title: 'Q2 版本发布',
      period_type: 'quarter',
      period_start: '2026-04-01',
      period_end: '2026-06-30',
      deadline: null,
      effective_deadline: '2026-06-30',
      priority: 'high',
      status: 'active',
      progress_percent: null,
      progress_null_reason: 'no_linked_tasks',
    });
    expect(goal.milestones).toHaveLength(1);
    expect(goal.milestones[0]).toMatchObject({ title: '完成联调', due_date: '2026-05-15', status: 'pending' });

    const badQuarter = await apiCall(env.app, 'POST', '/api/goals', {
      title: '非法季度',
      period_type: 'quarter',
      period_start: '2026-04-02',
    });
    expect(badQuarter.status).toBe(400);

    const badDeadline = await apiCall(env.app, 'POST', '/api/goals', {
      title: '截止日越界',
      period_type: 'month',
      period_start: '2026-03-01',
      deadline: '2026-04-01',
    });
    expect(badDeadline.status).toBe(400);

    const custom = await apiCall(env.app, 'POST', '/api/goals', {
      title: '阅读 100 页',
      period_type: 'custom',
      period_start: '2026-01-01',
      period_end: '2026-06-30',
      progress_mode: 'custom_value',
      custom_value: 25,
      custom_target: 100,
      custom_unit: '页',
    });
    expect(custom.status).toBe(201);
    expect(custom.body.data).toMatchObject({
      progress_mode: 'custom_value',
      progress_percent: 25,
      progress_null_reason: null,
      custom_unit: '页',
      effective_deadline: '2026-06-30',
    });
    const goalId = custom.body.data.id;

    const clamped = await apiCall(env.app, 'PATCH', `/api/goals/${goalId}`, { custom_value: 150 });
    expect(clamped.status).toBe(200);
    expect(clamped.body.data.progress_percent).toBe(100);

    const decimal = await apiCall(env.app, 'PATCH', `/api/goals/${goalId}`, { custom_value: 33.35 });
    expect(decimal.status).toBe(200);
    expect(decimal.body.data.progress_percent).toBe(33.4);

    const invalidCustom = await apiCall(env.app, 'POST', '/api/goals', {
      title: '缺少目标值',
      period_type: 'month',
      period_start: '2026-03-01',
      progress_mode: 'custom_value',
      custom_value: 10,
    });
    expect(invalidCustom.status).toBe(400);

    const list = await apiCall(
      env.app,
      'GET',
      '/api/goals?status=active&period_type=custom&q=%E9%98%85%E8%AF%BB',
    );
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0].id).toBe(goalId);
    expect(list.body.data[0].milestones).toBeUndefined();
  });

  it('委派失权后详情与列表隐藏内容，不再计数，创建和追加关联均返回 404', async () => {
    const input = { title: '测试目标', period_type: 'month', period_start: '2026-03-01' };
    const link = { target_type: 'ai_delegation', target_id: 'private' };
    await seedDelegation(env.db, { id: 'private', title: '不可见的内容' });
    const goal = (await apiCall(env.app, 'POST', '/api/goals', { ...input, links: [link] })).body.data;
    expect(goal.ai_delegation_count).toBe(1);
    await env.db.prepare('UPDATE ai_delegations SET accessible = 0, remote_issue_identifier = ? WHERE id = ?')
      .run('HIDDEN-123', 'private');
    const detail = (await apiCall(env.app, 'GET', `/api/goals/${goal.id}`)).body.data;
    const list = (await apiCall(env.app, 'GET', '/api/goals')).body.data;
    for (const item of [detail, list[0]]) {
      expect(item.ai_delegation_count).toBe(0);
      expect(item.links[0].target).toMatchObject({ exists: false, status: null, detail: null });
      expect(JSON.stringify(item)).not.toMatch(/不可见的内容|HIDDEN-123/);
    }
    expect((await apiCall(env.app, 'POST', `/api/goals/${goal.id}/links`, link)).status).toBe(404);
    expect((await apiCall(env.app, 'POST', '/api/goals', { ...input, links: [link] })).status).toBe(404);
    expect(await env.db.prepare('SELECT id FROM goals').all()).toHaveLength(1);
  });

  it('关联任务/习惯/AI 任务，同一记录只能归属一个目标并排查冲突', async () => {
    await seedTask(env.db, { id: 't1', title: '任务一' });
    await seedTask(env.db, { id: 't2', title: '任务二' });
    await seedTask(env.db, { id: 't3', title: '已取消任务', cancelled_at: '2026-03-02T00:00:00.000Z' });
    await seedTask(env.db, { id: 't4', title: '已完成任务', status: 'done', completed_at: '2026-03-09T02:00:00.000Z' });
    await seedHabit(env.db, { id: 'h1', name: '晨跑' });
    await seedDelegation(env.db, { id: 'd1', title: '市场调研', status: 'running' });

    const goalA = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '目标 A',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;
    const goalB = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '目标 B',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;

    const link1 = await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, {
      target_type: 'task',
      target_id: 't1',
    });
    expect(link1.status).toBe(201);
    expect(link1.body.data.links).toHaveLength(1);
    expect(link1.body.data.links[0].target).toMatchObject({ exists: true, title: '任务一', status: 'todo' });

    const linkAgain = await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, {
      target_type: 'task',
      target_id: 't1',
    });
    expect(linkAgain.status).toBe(201);
    expect(linkAgain.body.data.links).toHaveLength(1);

    const conflict = await apiCall(env.app, 'POST', `/api/goals/${goalB.id}/links`, {
      target_type: 'task',
      target_id: 't1',
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');
    expect(conflict.body.error.details).toMatchObject({
      linked_goal_id: goalA.id,
      linked_goal_title: '目标 A',
    });

    expect(
      (
        await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, {
          target_type: 'task',
          target_id: 't3',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, {
          target_type: 'task',
          target_id: 'missing',
        })
      ).status,
    ).toBe(404);

    await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, { target_type: 'task', target_id: 't2' });
    await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, { target_type: 'habit', target_id: 'h1' });
    await apiCall(env.app, 'POST', `/api/goals/${goalA.id}/links`, { target_type: 'ai_delegation', target_id: 'd1' });

    await env.db.prepare("UPDATE tasks SET status = 'done', completed_at = ? WHERE id = 't2'").run('2026-03-09T02:00:00.000Z');
    await seedCheckin(env.db, { habit_id: 'h1', date: '2026-02-28' });
    await seedCheckin(env.db, { habit_id: 'h1', date: '2026-03-01' });
    await seedCheckin(env.db, { habit_id: 'h1', date: '2026-03-15' });
    await seedCheckin(env.db, { habit_id: 'h1', date: '2026-04-01' });

    const detail = (await apiCall(env.app, 'GET', `/api/goals/${goalA.id}`)).body.data;
    expect(detail.linked_tasks).toEqual({ total: 2, done: 1, todo: 1, cancelled: 0 });
    expect(detail.progress_percent).toBe(50);
    expect(detail.habit_checkin_count).toBe(2);
    expect(detail.ai_delegation_count).toBe(1);
    expect(detail.links).toHaveLength(4);
    expect(detail.links.find((l: any) => l.target_type === 'ai_delegation').target).toMatchObject({
      exists: true,
      title: '市场调研',
      status: 'running',
    });

    const linkId = detail.links.find((l: any) => l.target_type === 'habit').id;
    const removed = await apiCall(env.app, 'DELETE', `/api/goals/${goalA.id}/links/${linkId}`);
    expect(removed.status).toBe(200);
    expect(removed.body.data.links).toHaveLength(3);
    expect(removed.body.data.habit_checkin_count).toBe(0);
  });

  it('里程碑、暂停/恢复、提前完成与归档状态流转', async () => {
    const goal = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '提前完成目标',
        period_type: 'month',
        period_start: '2026-03-01',
        deadline: '2026-03-20',
      })
    ).body.data;

    const withMilestone = await apiCall(env.app, 'POST', `/api/goals/${goal.id}/milestones`, {
      title: '里程碑一',
      due_date: '2026-03-12',
    });
    expect(withMilestone.status).toBe(201);
    const milestoneId = withMilestone.body.data.milestones[0].id;

    const doneMilestone = await apiCall(
      env.app,
      'PATCH',
      `/api/goals/${goal.id}/milestones/${milestoneId}`,
      { status: 'done' },
    );
    expect(doneMilestone.status).toBe(200);
    expect(doneMilestone.body.data.milestones[0]).toMatchObject({ status: 'done' });
    expect(doneMilestone.body.data.milestones[0].completed_at).not.toBeNull();

    const reopenMilestone = await apiCall(
      env.app,
      'PATCH',
      `/api/goals/${goal.id}/milestones/${milestoneId}`,
      { status: 'pending' },
    );
    expect(reopenMilestone.body.data.milestones[0]).toMatchObject({ status: 'pending', completed_at: null });

    const paused = await apiCall(env.app, 'POST', `/api/goals/${goal.id}/pause`);
    expect(paused.body.data.status).toBe('paused');
    expect(paused.body.data.paused_at).toBe(new Date(V14_NOW_MS).toISOString());
    expect((await apiCall(env.app, 'POST', `/api/goals/${goal.id}/pause`)).status).toBe(200);

    const resumed = await apiCall(env.app, 'POST', `/api/goals/${goal.id}/resume`);
    expect(resumed.body.data.status).toBe('active');
    expect(resumed.body.data.paused_at).toBeNull();

    const completed = await apiCall(env.app, 'POST', `/api/goals/${goal.id}/complete`);
    expect(completed.status).toBe(200);
    expect(completed.body.data).toMatchObject({
      status: 'completed',
      completed_early: true,
      completed_at: new Date(V14_NOW_MS).toISOString(),
    });
    expect((await apiCall(env.app, 'POST', `/api/goals/${goal.id}/complete`)).status).toBe(200);
    expect((await apiCall(env.app, 'POST', `/api/goals/${goal.id}/pause`)).status).toBe(409);

    const archived = await apiCall(env.app, 'POST', `/api/goals/${goal.id}/archive`);
    expect(archived.body.data.status).toBe('archived');
    expect(archived.body.data.archived_at).not.toBeNull();
    expect((await apiCall(env.app, 'POST', `/api/goals/${goal.id}/archive`)).status).toBe(200);
    expect((await apiCall(env.app, 'PATCH', `/api/goals/${goal.id}`, { title: '改名' })).status).toBe(409);
    expect(
      (await apiCall(env.app, 'POST', `/api/goals/${goal.id}/milestones`, { title: '归档后新增' })).status,
    ).toBe(409);
  });

  it('累计投入按区间并集去重并裁切到目标周期，习惯打卡只统计周期内', async () => {
    const goal = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '三月投入统计',
        period_type: 'custom',
        period_start: '2026-03-01',
        period_end: '2026-03-31',
      })
    ).body.data;
    await seedTask(env.db, { id: 't1', title: '任务一' });
    await seedTask(env.db, { id: 't2', title: '任务二' });
    await seedTask(env.db, { id: 'other', title: '非目标任务' });
    await apiCall(env.app, 'POST', `/api/goals/${goal.id}/links`, { target_type: 'task', target_id: 't1' });
    await apiCall(env.app, 'POST', `/api/goals/${goal.id}/links`, { target_type: 'task', target_id: 't2' });

    // 东八区 2026-03-09 10:00-11:00 与 10:30-11:30 重叠，去重后 90 分钟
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
    // 跨越周期起点：东八区 2026-02-28 23:00 ~ 2026-03-01 00:30，仅 00:00-00:30（30 分钟）计入
    await seedFocusSession(env.db, {
      id: 's3',
      task_id: 't1',
      started_at: '2026-02-28T15:00:00.000Z',
      ended_at: '2026-02-28T16:30:00.000Z',
    });
    // 完全在周期外
    await seedFocusSession(env.db, {
      id: 's4',
      task_id: 't2',
      started_at: '2026-02-28T14:00:00.000Z',
      ended_at: '2026-02-28T15:00:00.000Z',
    });
    // 放弃/休息/非目标会话不计入
    await seedFocusSession(env.db, {
      id: 's5',
      task_id: 't1',
      started_at: '2026-03-10T01:00:00.000Z',
      ended_at: '2026-03-10T02:00:00.000Z',
      status: 'abandoned',
    });
    await seedFocusSession(env.db, {
      id: 's6',
      task_id: 't1',
      mode: 'break',
      started_at: '2026-03-10T01:00:00.000Z',
      ended_at: '2026-03-10T02:00:00.000Z',
    });
    await seedFocusSession(env.db, {
      id: 's7',
      task_id: 'other',
      started_at: '2026-03-10T01:00:00.000Z',
      ended_at: '2026-03-10T02:00:00.000Z',
    });
    // 分段 intervals：20 + 20 分钟，不产生重叠
    await seedFocusSession(env.db, {
      id: 's8',
      task_id: 't2',
      started_at: '2026-03-10T03:00:00.000Z',
      intervals: [
        { start_at: '2026-03-10T03:00:00.000Z', end_at: '2026-03-10T03:20:00.000Z' },
        { start_at: '2026-03-10T03:40:00.000Z', end_at: '2026-03-10T04:00:00.000Z' },
      ],
    });

    const detail = (await apiCall(env.app, 'GET', `/api/goals/${goal.id}`)).body.data;
    // 90 + 30 + 40 = 160 分钟
    expect(detail.invested_minutes).toBe(160);
    expect(detail.invested_focus_sessions).toBe(4);
    expect(detail.linked_tasks).toEqual({ total: 2, done: 0, todo: 2, cancelled: 0 });
    void V14_TODAY;
  });

  it('replace 导入在存在目标数据时拒绝并保护历史数据', async () => {
    const exported = await apiCall(env.app, 'GET', '/api/export');
    expect(exported.status).toBe(200);
    await apiCall(env.app, 'POST', '/api/goals', {
      title: '需要保护的目标',
      period_type: 'month',
      period_start: '2026-03-01',
    });
    const imported = await apiCall(env.app, 'POST', '/api/import?mode=replace', exported.body);
    expect(imported.status).toBe(409);
    expect(imported.body.error.code).toBe('CONFLICT');
    const goals = await env.db.prepare<{ count: number }>('SELECT COUNT(*) AS count FROM goals').get();
    expect(goals?.count).toBe(1);
  });

  it('并发 archive 与 pause 保证归档不可逆，不出现 paused 且 archived_at 非空', async () => {
    const goal = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '并发状态流转目标',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;

    const results = await Promise.allSettled([
      archiveGoal(env.db, goal.id, V14_NOW_MS),
      pauseGoal(env.db, goal.id, V14_NOW_MS + 1000),
    ]);
    const archiveResult = results[0]!;
    const pauseResult = results[1]!;
    expect(archiveResult.status).toBe('fulfilled');
    if (pauseResult.status === 'rejected') {
      expect(pauseResult.reason).toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    }
    const row = await env.db
      .prepare<{ status: string; archived_at: string | null }>('SELECT status, archived_at FROM goals WHERE id = ?')
      .get(goal.id);
    expect(row?.status).toBe('archived');
    expect(row?.archived_at).not.toBeNull();
  });

  it('并发 PATCH 独立字段不丢失标题或优先级更新', async () => {
    const goal = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '原始标题',
        priority: 'medium',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;

    const [r1, r2] = await Promise.all([
      updateGoal(env.db, goal.id, { title: '新标题' }, V14_NOW_MS),
      updateGoal(env.db, goal.id, { priority: 'high' }, V14_NOW_MS + 1000),
    ]);
    expect(r1.id).toBe(goal.id);
    expect(r2.id).toBe(goal.id);

    const latest = (await apiCall(env.app, 'GET', `/api/goals/${goal.id}`)).body.data;
    expect(latest.title).toBe('新标题');
    expect(latest.priority).toBe('high');
  });

  it('并发 addGoalLink 同目标幂等成功，跨目标恰好一个成功一个 409', async () => {
    const g1 = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '目标一',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;
    const g2 = (
      await apiCall(env.app, 'POST', '/api/goals', {
        title: '目标二',
        period_type: 'month',
        period_start: '2026-03-01',
      })
    ).body.data;
    await seedTask(env.db, { id: 't-same', title: '同目标并发任务' });
    await seedTask(env.db, { id: 't-cross', title: '跨目标并发任务' });

    const sameResults = await Promise.all([
      addGoalLink(env.db, g1.id, { target_type: 'task', target_id: 't-same' }, V14_NOW_MS),
      addGoalLink(env.db, g1.id, { target_type: 'task', target_id: 't-same' }, V14_NOW_MS),
    ]);
    expect(sameResults[0]!.links).toHaveLength(1);
    expect(sameResults[1]!.links).toHaveLength(1);
    const sameRows = await env.db
      .prepare<{ id: string }>('SELECT id FROM goal_links WHERE target_id = ?')
      .all('t-same');
    expect(sameRows).toHaveLength(1);

    const crossResults = await Promise.allSettled([
      addGoalLink(env.db, g1.id, { target_type: 'task', target_id: 't-cross' }, V14_NOW_MS),
      addGoalLink(env.db, g2.id, { target_type: 'task', target_id: 't-cross' }, V14_NOW_MS),
    ]);
    expect(crossResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(crossResults.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { code: 'CONFLICT', statusCode: 409 } },
    ]);
  });

  it('自定义进度大整数 16777217 精确往返且迁移 DDL 使用双精度而非单精度 REAL', async () => {
    const created = await apiCall(env.app, 'POST', '/api/goals', {
      title: '高精度数值目标',
      period_type: 'month',
      period_start: '2026-03-01',
      progress_mode: 'custom_value',
      custom_value: 16_777_217,
      custom_target: 1_000_000_000_000,
      custom_unit: '次',
    });
    expect(created.status).toBe(201);
    expect(created.body.data.custom_value).toBe(16_777_217);
    expect(created.body.data.custom_target).toBe(1_000_000_000_000);

    const fetched = await apiCall(env.app, 'GET', `/api/goals/${created.body.data.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.custom_value).toBe(16_777_217);
    expect(fetched.body.data.custom_target).toBe(1_000_000_000_000);

    const migrationSql = readFileSync(
      new URL('../src/migrations/011_v14_goals_weekly_plans.sql', import.meta.url),
      'utf8',
    );
    expect(migrationSql).not.toMatch(/\bREAL\b/i);
    expect(migrationSql).toMatch(/custom_value\s+DOUBLE PRECISION/i);
    expect(migrationSql).toMatch(/custom_target\s+DOUBLE PRECISION/i);
  });
});

describe('v1.4 数据库迁移与旧数据兼容', () => {
  it('旧库从版本 12 升级到 13：保留既有业务数据并新增 v1.4 表', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-v14-migrate-'));
    const dbPath = path.join(dir, 'dashboard.db');
    try {
      const legacy = createSqliteDb(dbPath);
      await legacy.exec('PRAGMA foreign_keys = ON');
      await runMigrations(legacy, 12);
      const stamp = '2026-01-01T00:00:00.000Z';
      await legacy
        .prepare(
          `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes, completed_at, cancelled_at, created_at, updated_at)
           VALUES ('legacy-task', '旧任务', '保留我', 'todo', 'high', 0, '2026-01-15', 0, 45, NULL, NULL, ?, ?)`,
        )
        .run(stamp, stamp);
      await legacy
        .prepare(
          `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
           VALUES ('legacy-event', '旧日程', '2026-01-15', '09:00', '10:00', 0, '', '', NULL, ?, ?)`,
        )
        .run(stamp, stamp);
      await legacy
        .prepare(
          `INSERT INTO habits (id, name, icon, color, target_days_per_week, archived, sort_order, created_at, updated_at)
           VALUES ('legacy-habit', '旧习惯', '', '', 7, 0, 0, ?, ?)`,
        )
        .run(stamp, stamp);
      await legacy
        .prepare('INSERT INTO habit_checkins (habit_id, date, created_at) VALUES (?, ?, ?)')
        .run('legacy-habit', '2026-01-02', stamp);
      await legacy.close();

      const upgraded = await openDb(dbPath);
      try {
        const version = (await upgraded.prepare('PRAGMA user_version').get()) as { user_version: number };
        expect(version.user_version).toBe(13);

        const task = await upgraded
          .prepare<{ id: string; title: string; description: string; estimated_minutes: number }>(
            'SELECT id, title, description, estimated_minutes FROM tasks WHERE id = ?',
          )
          .get('legacy-task');
        expect(task).toEqual({ id: 'legacy-task', title: '旧任务', description: '保留我', estimated_minutes: 45 });
        const event = await upgraded
          .prepare<{ id: string; title: string; date: string }>('SELECT id, title, date FROM events WHERE id = ?')
          .get('legacy-event');
        expect(event).toEqual({ id: 'legacy-event', title: '旧日程', date: '2026-01-15' });
        const checkin = await upgraded
          .prepare<{ count: number }>('SELECT COUNT(*) AS count FROM habit_checkins')
          .get();
        expect(checkin?.count).toBe(1);

        for (const table of V14_STORAGE_TABLES) {
          const row = await upgraded.prepare<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).get();
          expect(row?.count).toBe(0);
        }

        // 升级后的库可直接通过接口读写 v1.4 数据
        const app = buildApp({ db: upgraded, dataDir: dir, dispatcher: null, now: () => V14_NOW_MS });
        try {
          const list = await apiCall(app, 'GET', '/api/goals');
          expect(list.status).toBe(200);
          expect(list.body.meta.total).toBe(0);
          const created = await apiCall(app, 'POST', '/api/goals', {
            title: '升级后新目标',
            period_type: 'month',
            period_start: '2026-03-01',
          });
          expect(created.status).toBe(201);
        } finally {
          await app.close();
        }
      } finally {
        await upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
