import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createSqliteDb, openDb, type Db } from '../src/db';
import { DEFAULT_QUICK_LINK_COUNT, DEFAULT_QUICK_LINK_GROUPS } from '../src/db/default-links';
import { runMigrations } from '../src/db/migrate';
import { addDays, todayLocal } from '../src/dates';
import type { IssueDispatchInput, IssueDispatcher } from '../src/services/multica-dispatcher';
import {
  DEFAULT_ASSIGNEE_ID,
  DEFAULT_PROJECT_ID,
  DEFAULT_WORKSPACE_ID,
  resolveMulticaCliConfig,
} from '../src/services/multica-dispatcher';

interface TestContext {
  app: FastifyInstance;
  db: Db;
  dataDir: string;
}

let ctx: TestContext;
let activeDispatcher: IssueDispatcher | null = null;

beforeEach(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  activeDispatcher = null;
  const app = buildApp({
    db,
    dataDir,
    dispatcher: {
      dispatch(input) {
        if (!activeDispatcher) throw new Error('测试未设置 dispatcher');
        return activeDispatcher.dispatch(input);
      },
    },
  });
  ctx = { app, db, dataDir };
});

afterEach(async () => {
  await ctx.app.close();
  await ctx.db.close();
  rmSync(ctx.dataDir, { recursive: true, force: true });
});

async function call(method: string, url: string, payload?: unknown) {
  const res = await ctx.app.inject({ method: method as 'GET', url, payload: payload as Record<string, unknown> | undefined });
  const body = res.body ? JSON.parse(res.body) : undefined;
  return { status: res.statusCode, body, headers: res.headers };
}

describe('基础响应与错误格式', () => {
  it('返回健康检查、统一错误信封与 404', async () => {
    const health = await call('GET', '/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ data: { status: 'ok' } });

    const notFound = await call('GET', '/api/tasks/nope');
    expect(notFound.status).toBe(404);
    expect(notFound.body.error.code).toBe('NOT_FOUND');

    const invalid = await call('POST', '/api/tasks', { title: '' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(invalid.body.error.details)).toBe(true);
  });
});

describe('任务', () => {
  it('创建、更新状态联动 completed_at、查询与删除', async () => {
    const created = await call('POST', '/api/tasks', { title: '写周报', priority: 'high', is_today_focus: true });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      title: '写周报',
      status: 'todo',
      priority: 'high',
      is_today_focus: true,
      completed_at: null,
      description: '',
    });
    const id = created.body.data.id as string;

    const done = await call('PATCH', `/api/tasks/${id}`, { status: 'done' });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('done');
    expect(done.body.data.completed_at).toBeTruthy();

    const reopened = await call('PATCH', `/api/tasks/${id}`, { status: 'todo' });
    expect(reopened.body.data.completed_at).toBeNull();

    const list = await call('GET', '/api/tasks?scope=todo&priority=high');
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0].id).toBe(id);

    const del = await call('DELETE', `/api/tasks/${id}`);
    expect(del.status).toBe(204);
    const missing = await call('DELETE', `/api/tasks/${id}`);
    expect(missing.status).toBe(404);
  });

  it('scope=today 返回今日待办（到期/逾期/今日聚焦）', async () => {
    const today = todayLocal();
    await call('POST', '/api/tasks', { title: '今天到期', due_date: today });
    await call('POST', '/api/tasks', { title: '已逾期', due_date: addDays(today, -1) });
    await call('POST', '/api/tasks', { title: '今日聚焦', is_today_focus: true });
    await call('POST', '/api/tasks', { title: '未来任务', due_date: addDays(today, 2) });

    const res = await call('GET', `/api/tasks?scope=today&date=${today}`);
    const titles = res.body.data.map((t: { title: string }) => t.title).sort();
    expect(titles).toEqual(['今天到期', '今日聚焦', '已逾期']);
  });

  it('拒绝未知字段与非法日期', async () => {
    const extra = await call('POST', '/api/tasks', { title: 'x', unknown: 1 });
    expect(extra.status).toBe(400);
    const badDate = await call('POST', '/api/tasks', { title: 'x', due_date: '2026-02-30' });
    expect(badDate.status).toBe(400);
  });
});

describe('闪念与便签', () => {
  it('标签过滤、PATCH 替换标签', async () => {
    const n1 = await call('POST', '/api/notes', { title: '想法', content: '记录一下', tags: ['灵感', '工作'] });
    expect(n1.status).toBe(201);
    expect(n1.body.data.tags).toHaveLength(2);
    expect(n1.body.data.tags).toEqual(expect.arrayContaining(['灵感', '工作']));
    const id = n1.body.data.id as string;

    await call('POST', '/api/notes', { content: '另一条', tags: ['生活'] });

    const tagged = await call('GET', '/api/notes?tag=%E7%81%B5%E6%84%9F');
    expect(tagged.body.data).toHaveLength(1);
    expect(tagged.body.data[0].id).toBe(id);

    const patched = await call('PATCH', `/api/notes/${id}`, { tags: ['工作'], pinned: true });
    expect(patched.body.data.tags).toEqual(['工作']);
    expect(patched.body.data.pinned).toBe(true);

    const q = await call('GET', '/api/notes?q=%E8%AE%B0%E5%BD%95');
    expect(q.body.data).toHaveLength(1);
  });

  it('一键转为任务并保留关联', async () => {
    const n = await call('POST', '/api/notes', { content: '# 拆解需求\n补充细节' });
    const id = n.body.data.id as string;
    const converted = await call('POST', `/api/notes/${id}/convert-to-task`, { priority: 'high', archive_note: true });
    expect(converted.status).toBe(201);
    expect(converted.body.data.task).toMatchObject({
      title: '拆解需求',
      description: '# 拆解需求\n补充细节',
      priority: 'high',
      source_note_id: id,
      status: 'todo',
    });
    expect(converted.body.data.note.archived).toBe(true);

    const converted2 = await call('POST', `/api/notes/${id}/convert-to-task`, { title: '自定义标题' });
    expect(converted2.body.data.task.title).toBe('自定义标题');
  });
});

describe('习惯与打卡', () => {
  it('幂等打卡、streak 计算与取消打卡', async () => {
    const habit = await call('POST', '/api/habits', { name: '喝八杯水' });
    expect(habit.status).toBe(201);
    const id = habit.body.data.id as string;
    const today = todayLocal();
    const yesterday = addDays(today, -1);
    const dayBefore = addDays(today, -2);

    const first = await call('PUT', `/api/habits/${id}/checkins/${today}`);
    expect(first.body.data).toEqual({ habit_id: id, date: today, checked: true, streak: 1 });
    const again = await call('PUT', `/api/habits/${id}/checkins/${today}`);
    expect(again.body.data.checked).toBe(true);

    await call('PUT', `/api/habits/${id}/checkins/${yesterday}`);
    await call('PUT', `/api/habits/${id}/checkins/${dayBefore}`);

    const list = await call('GET', `/api/habits?from=${dayBefore}&to=${today}`);
    expect(list.body.data[0]).toMatchObject({ id, streak: 3, checked_today: true });
    expect(list.body.data[0].checkins).toEqual([dayBefore, yesterday, today]);

    const uncheck = await call('DELETE', `/api/habits/${id}/checkins/${today}`);
    expect(uncheck.body.data).toEqual({ habit_id: id, date: today, checked: false, streak: 2 });
    const uncheckAgain = await call('DELETE', `/api/habits/${id}/checkins/${today}`);
    expect(uncheckAgain.status).toBe(200);
  });

  it('拒绝未来日期打卡与非法区间', async () => {
    const habit = await call('POST', '/api/habits', { name: '早睡' });
    const id = habit.body.data.id as string;
    const future = await call('PUT', `/api/habits/${id}/checkins/${addDays(todayLocal(), 1)}`);
    expect(future.status).toBe(400);
    expect(future.body.error.code).toBe('BAD_REQUEST');

    const today = todayLocal();
    const badRange = await call('GET', `/api/habits?from=${today}&to=${addDays(today, -1)}`);
    expect(badRange.status).toBe(400);
  });
});

describe('专注计时', () => {
  it('创建会话、校验关联任务并可按范围查询', async () => {
    const task = await call('POST', '/api/tasks', { title: '专注目标' });
    const taskId = task.body.data.id as string;

    const invalid = await call('POST', '/api/focus-sessions', {
      task_id: 'missing',
      planned_minutes: 25,
      started_at: new Date().toISOString(),
    });
    expect(invalid.status).toBe(400);

    const started = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const session = await call('POST', '/api/focus-sessions', {
      task_id: taskId,
      planned_minutes: 25,
      actual_minutes: 25,
      started_at: started,
    });
    expect(session.status).toBe(201);
    expect(session.body.data).toMatchObject({ mode: 'focus', status: 'completed', task_id: taskId });
    expect(session.body.data.ended_at).toBeTruthy();

    const list = await call('GET', `/api/focus-sessions?from=${todayLocal()}&to=${todayLocal()}&task_id=${taskId}`);
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0].id).toBe(session.body.data.id);
  });
});

describe('日程与倒计时', () => {
  it('日程全天/时段校验与范围查询', async () => {
    const missingTime = await call('POST', '/api/events', { title: '会议', date: '2026-12-24' });
    expect(missingTime.status).toBe(400);

    const badRange = await call('POST', '/api/events', {
      title: '会议',
      date: '2026-12-24',
      start_time: '10:00',
      end_time: '09:00',
    });
    expect(badRange.status).toBe(400);

    const ok = await call('POST', '/api/events', {
      title: '评审',
      date: '2026-12-24',
      start_time: '10:00',
      end_time: '11:30',
      color: '#2563EB',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.all_day).toBe(false);

    const allDay = await call('POST', '/api/events', { title: '假期', date: todayLocal(), all_day: true, start_time: '09:00' });
    expect(allDay.status).toBe(201);
    expect(allDay.body.data.start_time).toBeNull();

    const ranged = await call('GET', '/api/events?from=2026-12-24&to=2026-12-24');
    expect(ranged.body.data).toHaveLength(1);

    // 全天日程下传入的时段被忽略
    const patched = await call('PATCH', `/api/events/${allDay.body.data.id}`, { start_time: '08:00', end_time: '09:00' });
    expect(patched.status).toBe(200);
    expect(patched.body.data.start_time).toBeNull();
    expect(patched.body.data.end_time).toBeNull();
  });

  it('今天之前的日程仅允许编辑备注和颜色，今天与明天仍可完整编辑', async () => {
    const today = todayLocal();
    const yesterday = addDays(today, -1);
    const tomorrow = addDays(today, 1);

    const past = await call('POST', '/api/events', {
      title: '昨日复盘',
      date: yesterday,
      start_time: '18:00',
      end_time: '19:00',
      color: '#2563EB',
      note: '原备注',
    });
    expect(past.status).toBe(201);
    const pastId = past.body.data.id as string;

    const noteColor = await call('PATCH', `/api/events/${pastId}`, { note: '补充复盘', color: '#059669' });
    expect(noteColor.status).toBe(200);
    expect(noteColor.body.data).toMatchObject({
      title: '昨日复盘',
      date: yesterday,
      start_time: '18:00',
      end_time: '19:00',
      note: '补充复盘',
      color: '#059669',
    });

    for (const payload of [
      { title: '篡改标题' },
      { date: today },
      { all_day: true },
      { start_time: '20:00', end_time: '21:00' },
      { end_time: '20:00' },
    ]) {
      const res = await call('PATCH', `/api/events/${pastId}`, payload);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    }

    // 携带与当前值一致的锁定字段不视为修改
    const unchanged = await call('PATCH', `/api/events/${pastId}`, {
      title: '昨日复盘',
      date: yesterday,
      all_day: false,
      start_time: '18:00',
      end_time: '19:00',
      note: '再次补充',
    });
    expect(unchanged.status).toBe(200);
    expect(unchanged.body.data).toMatchObject({ title: '昨日复盘', date: yesterday, note: '再次补充' });

    const pastAllDay = await call('POST', '/api/events', { title: '昨日全天', date: yesterday, all_day: true });
    const pastAllDayPatched = await call('PATCH', `/api/events/${pastAllDay.body.data.id}`, { start_time: '08:00', end_time: '09:00' });
    expect(pastAllDayPatched.status).toBe(400);

    // 今天（含已结束时段）与明天日程仍可完整编辑
    const todayEvent = await call('POST', '/api/events', {
      title: '今早会议',
      date: today,
      start_time: '08:00',
      end_time: '09:00',
    });
    const todayPatched = await call('PATCH', `/api/events/${todayEvent.body.data.id}`, {
      title: '今早会议（已调整）',
      date: today,
      all_day: false,
      start_time: '10:00',
      end_time: '11:00',
      color: '#D97706',
      note: '调整时间',
    });
    expect(todayPatched.status).toBe(200);
    expect(todayPatched.body.data).toMatchObject({
      title: '今早会议（已调整）',
      date: today,
      start_time: '10:00',
      end_time: '11:00',
      color: '#D97706',
      note: '调整时间',
    });

    const tomorrowEvent = await call('POST', '/api/events', { title: '明日安排', date: tomorrow, all_day: true });
    const tomorrowPatched = await call('PATCH', `/api/events/${tomorrowEvent.body.data.id}`, {
      title: '明日安排（调整）',
      date: tomorrow,
      all_day: false,
      start_time: '09:00',
      end_time: '10:00',
    });
    expect(tomorrowPatched.status).toBe(200);
    expect(tomorrowPatched.body.data).toMatchObject({
      title: '明日安排（调整）',
      date: tomorrow,
      all_day: false,
      start_time: '09:00',
      end_time: '10:00',
    });
  });

  it('sync_to_task 原子创建日程与同步任务并映射字段', async () => {
    const today = todayLocal();
    const synced = await call('POST', '/api/events', {
      title: '  产品评审  ',
      date: today,
      start_time: '10:00',
      end_time: '11:00',
      note: '准备评审材料',
      sync_to_task: true,
    });
    expect(synced.status).toBe(201);
    expect(synced.body.data).toMatchObject({ title: '产品评审', date: today });
    expect(synced.body.meta.synced_task).toMatchObject({
      title: '产品评审',
      description: '准备评审材料',
      status: 'todo',
      priority: 'medium',
      is_today_focus: false,
      due_date: today,
      completed_at: null,
      source_note_id: null,
      source_event_id: synced.body.data.id,
    });
    const taskId = synced.body.meta.synced_task.id as string;

    const todayRes = await call('GET', `/api/tasks?scope=today&date=${today}`);
    expect(todayRes.body.data.map((t: { id: string }) => t.id)).toContain(taskId);

    const dashboard = await call('GET', '/api/dashboard/today');
    expect(dashboard.body.data.today_tasks.map((t: { id: string }) => t.id)).toContain(taskId);
    expect(dashboard.body.data.focus_tasks.map((t: { id: string }) => t.id)).not.toContain(taskId);

    // 未传或传 false 时不创建任务
    const plain = await call('POST', '/api/events', { title: '午休', date: today, all_day: true });
    expect(plain.status).toBe(201);
    expect(plain.body.meta).toBeUndefined();
    const off = await call('POST', '/api/events', { title: '站会', date: today, all_day: true, sync_to_task: false });
    expect(off.status).toBe(201);
    expect((await call('GET', '/api/tasks')).body.meta.total).toBe(1);

    // 删除日程后任务保留且 source_event_id 置空
    const del = await call('DELETE', `/api/events/${synced.body.data.id}`);
    expect(del.status).toBe(204);
    const tasks = await call('GET', '/api/tasks');
    expect(tasks.body.meta.total).toBe(1);
    expect(tasks.body.data[0]).toMatchObject({ id: taskId, source_event_id: null });
  });

  it('倒计时返回 days_remaining 并按置顶排序', async () => {
    const today = todayLocal();
    const future = addDays(today, 10);
    const c1 = await call('POST', '/api/countdowns', { title: '项目上线', target_date: future, pinned: true });
    expect(c1.status).toBe(201);
    expect(c1.body.data.days_remaining).toBe(10);

    await call('POST', '/api/countdowns', { title: '普通', target_date: addDays(today, 1) });
    const list = await call('GET', '/api/countdowns');
    expect(list.body.data[0].title).toBe('项目上线');
    expect(list.body.data[1].days_remaining).toBe(1);

    const pinnedOnly = await call('GET', '/api/countdowns?pinned=true');
    expect(pinnedOnly.body.data).toHaveLength(1);
  });
});

describe('高频导航', () => {
  it('分组、链接、删除分组保留未分组链接、批量排序', async () => {
    const g1 = await call('POST', '/api/link-groups', { name: '开发' });
    const g2 = await call('POST', '/api/link-groups', { name: '设计' });
    const groupId = g1.body.data.id as string;

    const link1 = await call('POST', '/api/links', { group_id: groupId, title: 'GitHub', url: 'https://github.com' });
    await call('POST', '/api/links', { group_id: g1.body.data.id, title: 'MDN', url: 'https://developer.mozilla.org' });
    await call('POST', '/api/links', { title: '未分组', url: 'https://example.com' });
    expect(link1.status).toBe(201);

    const badUrl = await call('POST', '/api/links', { title: 'bad', url: 'javascript:alert(1)' });
    expect(badUrl.status).toBe(400);

    const withLinks = await call('GET', '/api/link-groups?with_links=true');
    const dev = withLinks.body.data.find((g: { id: string }) => g.id === groupId);
    expect(dev.links).toHaveLength(2);

    const ungrouped = await call('GET', '/api/links?group_id=');
    expect(ungrouped.body.data).toHaveLength(1);
    expect(ungrouped.body.data[0].title).toBe('未分组');

    const presetGroupIds = DEFAULT_QUICK_LINK_GROUPS.map((g) => g.id);
    const reorderGroups = await call('PUT', '/api/link-groups/reorder', {
      ids: [g2.body.data.id, groupId, ...presetGroupIds],
    });
    expect(reorderGroups.body.data[0].id).toBe(g2.body.data.id);
    expect(reorderGroups.body.data[1].id).toBe(groupId);

    const reorderLinks = await call('PUT', '/api/links/reorder', {
      items: [
        { id: link1.body.data.id, group_id: g2.body.data.id, sort_order: 0 },
      ],
    });
    expect(reorderLinks.status).toBe(200);
    expect(reorderLinks.body.data[0].group_id).toBe(g2.body.data.id);

    const del = await call('DELETE', `/api/link-groups/${g2.body.data.id}`);
    expect(del.status).toBe(204);
    const linksAfter = await call('GET', '/api/links?group_id=');
    expect(linksAfter.body.data.map((l: { title: string }) => l.title).sort()).toEqual(['GitHub', '未分组']);
  });

  it('新库默认预置 3 个分类与 8 个高频导航入口，并在今日工作台与搜索中可见', async () => {
    const dashboard = await call('GET', '/api/dashboard/today');
    expect(dashboard.status).toBe(200);
    const groups = dashboard.body.data.link_groups as Array<{
      id: string;
      name: string;
      links: Array<{ id: string; title: string; url: string; icon: string; description: string }>;
    }>;
    expect(groups).toHaveLength(DEFAULT_QUICK_LINK_GROUPS.length);
    const allLinks = groups.flatMap((g) => g.links);
    expect(allLinks).toHaveLength(DEFAULT_QUICK_LINK_COUNT);
    expect(allLinks.map((l) => l.title)).toEqual(
      expect.arrayContaining(['GitHub', 'MDN Web Docs', '掘金', '百度', 'DeepSeek', '知乎', 'Bilibili', '微信读书']),
    );
    for (const link of allLinks) {
      expect(link.url).toMatch(/^https:\/\//);
      expect(link.icon.length).toBeGreaterThan(0);
      expect(link.description.length).toBeGreaterThan(0);
    }

    const searchRes = await call('GET', '/api/search?q=Bilibili');
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.links).toHaveLength(1);
    expect(searchRes.body.data.links[0].url).toBe('https://www.bilibili.com');

    // 支持沿用现有编辑与删除行为
    const github = allLinks.find((l) => l.title === 'GitHub')!;
    const patched = await call('PATCH', `/api/links/${github.id}`, { title: 'GitHub 主页', icon: 'compass' });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ title: 'GitHub 主页', icon: 'compass' });
  });

  it('已有数据的 v4 老库升级到 v5 时补齐预置入口且不覆盖/不重复用户既有项', async () => {
    const upgradeDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-upgrade-'));
    const dbPath = path.join(upgradeDir, 'dashboard.db');
    try {
      const legacyDb = createSqliteDb(dbPath);
      await legacyDb.exec('PRAGMA foreign_keys = ON');
      await runMigrations(legacyDb, 4);
      const now = '2026-12-20T00:00:00.000Z';
      await legacyDb
        .prepare('INSERT INTO link_groups (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run('user-group-custom', '我的常用', 0, now, now);
      await legacyDb
        .prepare('INSERT INTO link_groups (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run('user-group-dev', '开发效率', 1, now, now);
      await legacyDb
        .prepare(
          'INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('user-link-intra', 'user-group-custom', '公司内网', 'https://intra.example.com', '', '内部门户', 0, now, now);
      await legacyDb
        .prepare(
          'INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('user-link-gh', 'user-group-custom', '我的 GitHub', 'https://github.com/', 'bookmark', '个人收藏', 1, now, now);
      await legacyDb
        .prepare(
          'INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('user-link-local', 'user-group-dev', '本地服务', 'http://localhost:3000', '', '调试', 0, now, now);
      await legacyDb.close();

      // 升级打开数据库，触发 v5 及其后的迁移
      const upgradedDb = await openDb(dbPath);
      try {
        const version = (await upgradedDb.prepare('PRAGMA user_version').get()) as { user_version: number };
        expect(version.user_version).toBe(13);

        const groups = (await upgradedDb
          .prepare('SELECT id, name, sort_order FROM link_groups ORDER BY sort_order ASC, created_at ASC')
          .all()) as Array<{ id: string; name: string; sort_order: number }>;
        // 复用已有「开发效率」，新增「搜索与 AI」「资讯与影音」，总计 4 个分组
        expect(groups.map((g) => g.name)).toEqual(['我的常用', '开发效率', '搜索与 AI', '资讯与影音']);
        expect(groups.find((g) => g.name === '开发效率')?.id).toBe('user-group-dev');

        const links = (await upgradedDb
          .prepare('SELECT id, group_id, title, url, icon, description, sort_order FROM links ORDER BY group_id ASC, sort_order ASC')
          .all()) as Array<{
            id: string;
            group_id: string | null;
            title: string;
            url: string;
            icon: string;
            description: string;
            sort_order: number;
          }>;
        // 原有 3 条 + 补齐的 7 条（GitHub 已存在故不重复添加）= 10 条
        expect(links).toHaveLength(3 + DEFAULT_QUICK_LINK_COUNT - 1);

        // 用户原有条目完整保留，未被覆盖
        expect(links.find((l) => l.id === 'user-link-gh')).toMatchObject({
          group_id: 'user-group-custom',
          title: '我的 GitHub',
          url: 'https://github.com/',
          icon: 'bookmark',
          description: '个人收藏',
        });
        expect(links.find((l) => l.id === 'user-link-intra')).toMatchObject({
          title: '公司内网',
          url: 'https://intra.example.com',
        });

        // 复用分组中的新增预置项排在用户原有项之后
        const devLinks = links.filter((l) => l.group_id === 'user-group-dev');
        expect(devLinks.map((l) => l.title)).toEqual(['本地服务', 'MDN Web Docs', '掘金']);

        // 用户删除一条预置项后重启，不会再次被重新注入
        const zhihu = links.find((l) => l.title === '知乎')!;
        await upgradedDb.prepare('DELETE FROM links WHERE id = ?').run(zhihu.id);
      } finally {
        await upgradedDb.close();
      }

      const reopenedDb = await openDb(dbPath);
      try {
        const zhihuRow = await reopenedDb.prepare("SELECT * FROM links WHERE title = '知乎'").get();
        expect(zhihuRow).toBeUndefined();
      } finally {
        await reopenedDb.close();
      }
    } finally {
      rmSync(upgradeDir, { recursive: true, force: true });
    }
  });

  it('老库升级时若某预置分类下入口均已存在则不创建空分组', async () => {
    const upgradeDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-upgrade-dedup-'));
    const dbPath = path.join(upgradeDir, 'dashboard.db');
    try {
      const legacyDb = createSqliteDb(dbPath);
      await legacyDb.exec('PRAGMA foreign_keys = ON');
      await runMigrations(legacyDb, 4);
      const now = '2026-12-20T00:00:00.000Z';
      await legacyDb
        .prepare(
          'INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('u-baidu', '百度一下', 'http://baidu.com/', '', '', 0, now, now);
      await legacyDb
        .prepare(
          'INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('u-ds', 'DS', 'https://chat.deepseek.com/', '', '', 1, now, now);
      await legacyDb.close();

      const upgradedDb = await openDb(dbPath);
      try {
        const groupNames = (
          (await upgradedDb.prepare('SELECT name FROM link_groups ORDER BY sort_order ASC').all()) as Array<{ name: string }>
        ).map((g) => g.name);
        expect(groupNames).toEqual(['开发效率', '资讯与影音']);
      } finally {
        await upgradedDb.close();
      }
    } finally {
      rmSync(upgradeDir, { recursive: true, force: true });
    }
  });
});

describe('今日聚合与搜索', () => {
  it('dashboard/today 一次返回首屏聚合数据', async () => {
    const today = todayLocal();
    const focusTask = await call('POST', '/api/tasks', { title: '核心任务', is_today_focus: true, due_date: today });
    await call('POST', '/api/tasks', { title: '今日到期', due_date: today });
    const doneTask = await call('POST', '/api/tasks', { title: '已完成', status: 'done' });

    const habit = await call('POST', '/api/habits', { name: '阅读' });
    await call('PUT', `/api/habits/${habit.body.data.id}/checkins/${today}`);

    await call('POST', '/api/events', { title: '站会', date: today, start_time: '09:30', end_time: '10:00' });
    await call('POST', '/api/countdowns', { title: '发布日', target_date: addDays(today, 5), pinned: true });
    await call('POST', '/api/notes', { title: '闪念', content: '一个想法' });
    const group = await call('POST', '/api/link-groups', { name: '常用' });
    await call('POST', '/api/links', { group_id: group.body.data.id, title: '首页', url: 'https://example.com' });
    await call('POST', '/api/links', { title: '未分组', url: 'https://example.org' });

    const started = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    await call('POST', '/api/focus-sessions', { planned_minutes: 25, actual_minutes: 25, started_at: started });

    const res = await call('GET', '/api/dashboard/today');
    const data = res.body.data;
    expect(data.date).toBe(today);
    expect(data.focus_tasks.map((t: { id: string }) => t.id)).toContain(focusTask.body.data.id);
    expect(data.today_tasks.length).toBeGreaterThanOrEqual(2);
    expect(data.today_completed.map((t: { id: string }) => t.id)).toContain(doneTask.body.data.id);
    expect(data.habits[0]).toMatchObject({ checked_today: true, streak: 1 });
    expect(data.events).toHaveLength(1);
    expect(data.countdowns[0].days_remaining).toBe(5);
    expect(data.recent_notes).toHaveLength(1);
    expect(data.link_groups).toHaveLength(DEFAULT_QUICK_LINK_GROUPS.length + 1);
    const customGroup = data.link_groups.find((g: { id: string }) => g.id === group.body.data.id);
    expect(customGroup.links).toHaveLength(1);
    expect(data.ungrouped_links).toHaveLength(1);
    expect(data.focus_summary).toEqual({ completed_sessions: 1, focus_minutes: 25 });
  });

  it('search 跨模块分组返回，空关键字返回空集合', async () => {
    await call('POST', '/api/tasks', { title: 'review PR' });
    await call('POST', '/api/notes', { title: 'review 记录', content: '内容' });
    await call('POST', '/api/links', { title: 'Review 工具', url: 'https://review.example.com' });

    const empty = await call('GET', '/api/search?q=');
    expect(empty.body.data).toEqual({ tasks: [], notes: [], events: [], links: [], habits: [] });

    const res = await call('GET', '/api/search?q=review&limit=5');
    expect(res.body.data.tasks).toHaveLength(1);
    expect(res.body.data.notes).toHaveLength(1);
    expect(res.body.data.links).toHaveLength(1);
    expect(res.body.data.events).toHaveLength(0);
  });
});

describe('导出与导入', () => {
  async function seed() {
    const task = await call('POST', '/api/tasks', { title: '导出任务', is_today_focus: true });
    const habit = await call('POST', '/api/habits', { name: '导出习惯' });
    await call('PUT', `/api/habits/${habit.body.data.id}/checkins/${todayLocal()}`);
    const note = await call('POST', '/api/notes', { title: '导出便签', content: '内容', tags: ['导出'] });
    const group = await call('POST', '/api/link-groups', { name: '导出分组' });
    const link = await call('POST', '/api/links', { group_id: group.body.data.id, title: '导出链接', url: 'https://example.com' });
    await call('POST', '/api/events', { title: '导出日程', date: '2026-12-24', start_time: '09:00', end_time: '10:00' });
    const countdown = await call('POST', '/api/countdowns', { title: '导出倒计时', target_date: '2027-01-01', pinned: true });
    return {
      task: task.body.data,
      habit: habit.body.data,
      note: note.body.data,
      group: group.body.data,
      link: link.body.data,
      countdown: countdown.body.data,
    };
  }

  it('导出后可 replace 导入恢复，并在导入前生成快照', async () => {
    const seeded = await seed();
    const exported = await call('GET', '/api/export');
    expect(exported.status).toBe(200);
    expect(exported.body.version).toBe(1);
    expect(exported.body.data.tasks).toHaveLength(1);
    expect(exported.body.data.notes[0].tags).toEqual(['导出']);

    await call('DELETE', `/api/tasks/${seeded.task.id}`);
    await call('DELETE', `/api/notes/${seeded.note.id}`);
    expect((await call('GET', '/api/tasks')).body.meta.total).toBe(0);

    const imported = await call('POST', '/api/import?mode=replace', exported.body);
    expect(imported.status).toBe(200);
    expect(imported.body.data).toMatchObject({
      mode: 'replace',
      counts: { tasks: 1, notes: 1, links: DEFAULT_QUICK_LINK_COUNT + 1 },
    });

    const tasks = await call('GET', '/api/tasks');
    expect(tasks.body.data[0].id).toBe(seeded.task.id);
    const notes = await call('GET', '/api/notes');
    expect(notes.body.data[0].tags).toEqual(['导出']);

    const backupDir = path.join(ctx.dataDir, 'backups');
    expect(existsSync(backupDir)).toBe(true);
    expect(readdirSync(backupDir).some((file) => file.startsWith('dashboard-pre-import-'))).toBe(true);
  });

  it('merge 导入按 id 更新且不删除其他数据', async () => {
    const seeded = await seed();
    const exported = await call('GET', '/api/export');
    const other = await call('POST', '/api/tasks', { title: '保留任务' });

    exported.body.data.tasks[0].title = '更新后的标题';
    const imported = await call('POST', '/api/import?mode=merge', exported.body);
    expect(imported.status).toBe(200);

    const tasks = await call('GET', '/api/tasks');
    const titles = tasks.body.data.map((t: { title: string }) => t.title).sort();
    expect(titles).toEqual(['保留任务', '更新后的标题']);
    expect(tasks.body.meta.total).toBe(2);
    expect(tasks.body.data.find((t: { id: string }) => t.id === other.body.data.id)).toBeTruthy();
    expect(tasks.body.data.find((t: { id: string }) => t.id === seeded.task.id).title).toBe('更新后的标题');
  });

  it('导出/导入保留 source_event_id，兼容缺少该字段的旧版备份', async () => {
    const synced = await call('POST', '/api/events', {
      title: '交付评审',
      date: '2026-12-24',
      start_time: '09:00',
      end_time: '10:00',
      sync_to_task: true,
    });
    const eventId = synced.body.data.id as string;
    const taskId = synced.body.meta.synced_task.id as string;

    const exported = await call('GET', '/api/export');
    expect(exported.body.data.tasks[0].source_event_id).toBe(eventId);

    // 先删除日程（任务关联被置空），replace 导入应恢复日程与关联
    await call('DELETE', `/api/events/${eventId}`);
    const imported = await call('POST', '/api/import?mode=replace', exported.body);
    expect(imported.status).toBe(200);
    const restoredTask = (await call('GET', '/api/tasks')).body.data[0];
    expect(restoredTask).toMatchObject({ id: taskId, source_event_id: eventId });
    expect((await call('GET', '/api/events')).body.data.map((e: { id: string }) => e.id)).toEqual([eventId]);

    // 旧版备份缺少 source_event_id 字段时按 null 导入
    const legacy = structuredClone(exported.body);
    for (const task of legacy.data.tasks) delete task.source_event_id;
    const legacyImported = await call('POST', '/api/import?mode=replace', legacy);
    expect(legacyImported.status).toBe(200);
    const legacyTask = (await call('GET', '/api/tasks')).body.data[0];
    expect(legacyTask.source_event_id).toBeNull();
  });

  it('非法导入返回 400 且不产生部分写入', async () => {
    await call('POST', '/api/tasks', { title: '原有任务' });
    const before = await call('GET', '/api/export');

    const invalidVersion = await call('POST', '/api/import?mode=replace', { ...before.body, version: 2 });
    expect(invalidVersion.status).toBe(400);

    const broken = structuredClone(before.body);
    broken.data.tasks.push({
      ...before.body.data.tasks[0],
      id: 'new-task',
      source_note_id: 'missing-note',
    });
    const failed = await call('POST', '/api/import?mode=replace', broken);
    expect(failed.status).toBe(400);
    expect(failed.body.error.code).toBe('BAD_REQUEST');

    const after = await call('GET', '/api/export');
    expect(after.body.data.tasks.map((t: { id: string }) => t.id)).toEqual(before.body.data.tasks.map((t: { id: string }) => t.id));
  });

  it('replace 遇到备份未覆盖的数据时返回 409 拒绝且不改动数据', async () => {
    const seeded = await seed();
    const exported = await call('GET', '/api/export');

    // 产生一条导出 JSON 不覆盖的记录（每日复盘）
    const review = await call('PUT', '/api/daily-reviews/2026-12-24', {
      reflection: '只有本地才有的复盘记录',
      status: 'final',
    });
    expect(review.status).toBe(200);

    const rejected = await call('POST', '/api/import?mode=replace', exported.body);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('CONFLICT');
    expect(rejected.body.error.message).toContain('每日复盘');
    expect(rejected.body.error.details).toEqual({ tables: ['每日复盘'] });

    // 数据保持原样：复盘仍在，seed 的任务也未被动过，且没有生成 pre-import 快照
    const reviewAfter = await call('GET', '/api/daily-reviews/2026-12-24');
    expect(reviewAfter.body.data.review.reflection).toBe('只有本地才有的复盘记录');
    const tasks = await call('GET', '/api/tasks');
    expect(tasks.body.data.map((t: { id: string }) => t.id)).toContain(seeded.task.id);

    // 事务外预检在创建快照前拦截已知冲突，不会生成 pre-import 快照（避免挤掉保留的 7 份备份）
    const backupDir = path.join(ctx.dataDir, 'backups');
    const preImportSnapshots = existsSync(backupDir)
      ? readdirSync(backupDir).filter((file) => file.startsWith('dashboard-pre-import-'))
      : [];
    expect(preImportSnapshots).toEqual([]);

    // merge 不受影响，可以正常导入
    const merged = await call('POST', '/api/import?mode=merge', exported.body);
    expect(merged.status).toBe(200);
    const reviewAfterMerge = await call('GET', '/api/daily-reviews/2026-12-24');
    expect(reviewAfterMerge.body.data.review.reflection).toBe('只有本地才有的复盘记录');
  });

  it('replace 通过时按真实结果返回快照信息，且快照可读、integrity_check 通过、核心数据可恢复', async () => {
    const seeded = await seed();
    const exported = await call('GET', '/api/export');

    const imported = await call('POST', '/api/import?mode=replace', exported.body);
    expect(imported.status).toBe(200);
    expect(imported.body.data.mode).toBe('replace');
    expect(imported.body.meta.snapshot_created).toBe(true);
    expect(imported.body.meta.snapshot_file).toMatch(/^dashboard-pre-import-.*\.db$/);

    // 打开快照库：integrity_check 通过，且核心数据与导入前一致
    const snapshotFile = path.join(ctx.dataDir, 'backups', imported.body.meta.snapshot_file as string);
    expect(existsSync(snapshotFile)).toBe(true);
    const { DatabaseSync } = await import('node:sqlite');
    const snapshotDb = new DatabaseSync(snapshotFile, { readOnly: true });
    try {
      expect(snapshotDb.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(snapshotDb.prepare('SELECT COUNT(*) AS count FROM tasks').get()).toEqual({ count: 1 });
      expect(snapshotDb.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 1 });
      const snapshotTask = snapshotDb.prepare('SELECT title FROM tasks').get() as { title: string } | undefined;
      expect(snapshotTask?.title).toBe(seeded.task.title);
    } finally {
      snapshotDb.close();
    }

    // 快照可用作恢复源：清空后用快照中的任务数据 merge 回来（原生行为 0/1，需转为 JSON 契约的布尔值）
    await call('DELETE', `/api/tasks/${seeded.task.id}`);
    expect((await call('GET', '/api/tasks')).body.meta.total).toBe(0);
    const snapshotTaskRow = new DatabaseSync(snapshotFile, { readOnly: true });
    let raw: Record<string, unknown> | undefined;
    try {
      raw = snapshotTaskRow
        .prepare(
          'SELECT id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes, completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at FROM tasks',
        )
        .get() as Record<string, unknown> | undefined;
    } finally {
      snapshotTaskRow.close();
    }
    expect(raw).toBeTruthy();
    const restored = {
      ...raw,
      is_today_focus: Number(raw?.is_today_focus) === 1,
      status: raw?.cancelled_at ? 'cancelled' : raw?.status,
    };
    const reImported = await call('POST', '/api/import?mode=merge', {
      version: 1,
      exported_at: exported.body.exported_at,
      data: {
        ...exported.body.data,
        tasks: [restored],
      },
    });
    expect(reImported.status).toBe(200);
    const tasksAfter = await call('GET', '/api/tasks');
    expect(tasksAfter.body.meta.total).toBe(1);
    expect(tasksAfter.body.data[0]).toMatchObject({ id: seeded.task.id, title: seeded.task.title });
  });
});

describe('提需求与自动领取', () => {
  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  function pngAttachment(filename = 'screenshot.png') {
    return { filename, mime_type: 'image/png', data_base64: PNG_BYTES.toString('base64') };
  }

  it('提交需求后创建 issue 并标记 claimed，可按状态查询', async () => {
    const seen: IssueDispatchInput[] = [];
    activeDispatcher = {
      async dispatch(input) {
        seen.push(input);
        return { issueId: 'issue-uuid-1', issueIdentifier: 'ARIE-99' };
      },
    };

    const created = await call('POST', '/api/feature-requests', {
      title: '加一个日历导出',
      description: '支持导出 ics',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      title: '加一个日历导出',
      description: '支持导出 ics',
      status: 'claimed',
      issue_id: 'issue-uuid-1',
      issue_identifier: 'ARIE-99',
      error: null,
      attempts: 1,
    });
    expect(created.body.data.claimed_at).toBeTruthy();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ requestId: created.body.data.id, title: '加一个日历导出', description: '支持导出 ics' });

    const fetched = await call('GET', `/api/feature-requests/${created.body.data.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.status).toBe('claimed');

    const list = await call('GET', '/api/feature-requests?status=claimed');
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0].id).toBe(created.body.data.id);

    const none = await call('GET', '/api/feature-requests?status=failed');
    expect(none.body.meta.total).toBe(0);
  });

  it('自动领取失败时保留记录并支持重试', async () => {
    activeDispatcher = {
      async dispatch() {
        throw new Error('CLI 不可用');
      },
    };
    const created = await call('POST', '/api/feature-requests', { title: '导出功能' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      status: 'failed',
      error: 'CLI 不可用',
      issue_id: null,
      issue_identifier: null,
      attempts: 1,
    });
    const id = created.body.data.id as string;

    activeDispatcher = {
      async dispatch() {
        return { issueId: 'issue-uuid-2', issueIdentifier: 'ARIE-100' };
      },
    };
    const retried = await call('POST', `/api/feature-requests/${id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data).toMatchObject({
      status: 'claimed',
      issue_identifier: 'ARIE-100',
      error: null,
      attempts: 2,
    });

    const again = await call('POST', `/api/feature-requests/${id}/retry`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONFLICT');
  });

  it('校验入参、404 与删除', async () => {
    const empty = await call('POST', '/api/feature-requests', { title: '  ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');

    const extra = await call('POST', '/api/feature-requests', { title: 'x', unknown: 1 });
    expect(extra.status).toBe(400);

    const missing = await call('GET', '/api/feature-requests/nope');
    expect(missing.status).toBe(404);

    activeDispatcher = {
      async dispatch() {
        return { issueId: 'issue-uuid-3', issueIdentifier: 'ARIE-101' };
      },
    };
    const created = await call('POST', '/api/feature-requests', { title: '待删除' });
    const id = created.body.data.id as string;
    const del = await call('DELETE', `/api/feature-requests/${id}`);
    expect(del.status).toBe(204);
    expect((await call('DELETE', `/api/feature-requests/${id}`)).status).toBe(404);
  });

  it('提交带图片需求时保存附件、返回可读取 URL 并在重试时透传附件路径', async () => {
    const seen: IssueDispatchInput[] = [];
    activeDispatcher = {
      async dispatch(input) {
        seen.push(input);
        throw new Error('CLI 暂时不可用');
      },
    };

    const created = await call('POST', '/api/feature-requests', {
      title: '带截图的需求',
      description: '见截图',
      attachments: [pngAttachment()],
    });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('failed');
    expect(created.body.data.attachments).toHaveLength(1);
    const attachment = created.body.data.attachments[0];
    expect(attachment).toMatchObject({
      filename: 'screenshot.png',
      mime_type: 'image/png',
      size: PNG_BYTES.length,
      url: `/api/feature-requests/${created.body.data.id}/attachments/${attachment.id}`,
    });
    expect(seen).toHaveLength(1);
    const firstPath = seen[0]?.attachments?.[0];
    expect(firstPath).toBeTruthy();
    expect(existsSync(firstPath as string)).toBe(true);

    const fetched = await call('GET', `/api/feature-requests/${created.body.data.id}`);
    expect(fetched.body.data.attachments).toEqual(created.body.data.attachments);
    const list = await call('GET', '/api/feature-requests');
    expect(list.body.data[0].attachments).toEqual(created.body.data.attachments);

    const fileRes = await ctx.app.inject({ method: 'GET', url: attachment.url });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.headers['content-type']).toBe('image/png');
    expect(fileRes.headers['x-content-type-options']).toBe('nosniff');
    expect(fileRes.rawPayload.equals(PNG_BYTES)).toBe(true);

    const missingAttachment = await call('GET', `/api/feature-requests/${created.body.data.id}/attachments/unknown-id`);
    expect(missingAttachment.status).toBe(404);

    activeDispatcher = {
      async dispatch(input) {
        seen.push(input);
        return { issueId: 'issue-uuid-4', issueIdentifier: 'ARIE-102' };
      },
    };
    const retried = await call('POST', `/api/feature-requests/${created.body.data.id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('claimed');
    expect(retried.body.data.attachments).toHaveLength(1);
    expect(seen).toHaveLength(2);
    const retryPath = seen[1]?.attachments?.[0];
    expect(retryPath).toBeTruthy();
    expect(existsSync(retryPath as string)).toBe(true);
  });

  it('拦截非法 Base64、类型伪装、超大图片与超出数量限制的附件', async () => {
    activeDispatcher = {
      async dispatch() {
        return { issueId: 'issue-uuid-5', issueIdentifier: 'ARIE-103' };
      },
    };

    const badBase64 = await call('POST', '/api/feature-requests', {
      title: '坏图片',
      attachments: [{ filename: 'a.png', mime_type: 'image/png', data_base64: 'not-base64!!' }],
    });
    expect(badBase64.status).toBe(400);
    expect(badBase64.body.error.code).toBe('BAD_REQUEST');

    const spoofed = await call('POST', '/api/feature-requests', {
      title: '伪装图片',
      attachments: [
        { filename: 'a.png', mime_type: 'image/png', data_base64: Buffer.from('<html></html>').toString('base64') },
      ],
    });
    expect(spoofed.status).toBe(400);

    const tooMany = await call('POST', '/api/feature-requests', {
      title: '图片太多',
      attachments: Array.from({ length: 6 }, (_, index) => pngAttachment(`shot-${index}.png`)),
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');

    const oversizedBytes = Buffer.alloc(5 * 1024 * 1024 + 1);
    PNG_BYTES.copy(oversizedBytes);
    const oversized = await call('POST', '/api/feature-requests', {
      title: '超大图片',
      attachments: [{ filename: 'big.png', mime_type: 'image/png', data_base64: oversizedBytes.toString('base64') }],
    });
    expect(oversized.status).toBe(400);
    expect(oversized.body.error.code).toBe('BAD_REQUEST');

    const list = await call('GET', '/api/feature-requests');
    expect(list.body.meta.total).toBe(0);
  });

  it('删除需求时同步清理磁盘上的附件文件', async () => {
    activeDispatcher = {
      async dispatch() {
        return { issueId: 'issue-uuid-6', issueIdentifier: 'ARIE-104' };
      },
    };
    const created = await call('POST', '/api/feature-requests', {
      title: '带图待删除',
      attachments: [pngAttachment()],
    });
    const id = created.body.data.id as string;
    const dir = path.join(ctx.dataDir, 'attachments', 'feature-requests', id);
    expect(existsSync(dir)).toBe(true);
    const url = created.body.data.attachments[0].url as string;

    const del = await call('DELETE', `/api/feature-requests/${id}`);
    expect(del.status).toBe(204);
    expect(existsSync(dir)).toBe(false);
    expect((await call('GET', url)).status).toBe(404);
  });

  it('本地附件文件丢失时从数据库回填，读取与重试均可继续', async () => {
    const seen: IssueDispatchInput[] = [];
    activeDispatcher = {
      async dispatch(input) {
        seen.push(input);
        throw new Error('模拟临时失败');
      },
    };
    const created = await call('POST', '/api/feature-requests', {
      title: '带图重试',
      attachments: [pngAttachment()],
    });
    const id = created.body.data.id as string;
    const dir = path.join(ctx.dataDir, 'attachments', 'feature-requests', id);
    const url = created.body.data.attachments[0].url as string;
    // 模拟 Vercel 冷启动后 /tmp 文件被回收
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);

    const fileRes = await ctx.app.inject({ method: 'GET', url });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.rawPayload.equals(PNG_BYTES)).toBe(true);

    rmSync(dir, { recursive: true, force: true });
    activeDispatcher = {
      async dispatch(input) {
        seen.push(input);
        return { issueId: 'issue-uuid-7', issueIdentifier: 'ARIE-105' };
      },
    };
    const retried = await call('POST', `/api/feature-requests/${id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('claimed');
    const retryPath = seen[1]?.attachments?.[0];
    expect(retryPath).toBeTruthy();
    expect(existsSync(retryPath as string)).toBe(true);
    expect((await ctx.app.inject({ method: 'GET', url: created.body.data.attachments[0].url })).statusCode).toBe(200);
  });
});

describe('Multica CLI 配置解析', () => {
  const envKeys = ['MULTICA_CLI_PATH', 'MULTICA_WORKSPACE_ID', 'MULTICA_PROJECT_ID', 'MULTICA_ASSIGNEE_ID'] as const;

  function withEnv<T>(overrides: Partial<Record<(typeof envKeys)[number], string>>, fn: () => T): T {
    const saved = new Map<string, string | undefined>();
    for (const key of envKeys) {
      saved.set(key, process.env[key]);
      delete process.env[key];
      if (overrides[key] !== undefined) process.env[key] = overrides[key];
    }
    try {
      return fn();
    } finally {
      for (const key of envKeys) {
        const value = saved.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it('未显式配置时回退到当前工作区默认值', () => {
    withEnv({}, () => {
      const config = resolveMulticaCliConfig({ searchDir: os.tmpdir(), workDir: os.tmpdir() });
      expect(config).toMatchObject({
        cliPath: 'multica',
        workspaceId: DEFAULT_WORKSPACE_ID,
        projectId: DEFAULT_PROJECT_ID,
        assigneeId: DEFAULT_ASSIGNEE_ID,
      });
    });
  });

  it('优先读取 .multica/project/resources.json 中的项目 ID', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-multica-'));
    try {
      mkdirSync(path.join(dir, '.multica', 'project'), { recursive: true });
      writeFileSync(path.join(dir, '.multica', 'project', 'resources.json'), JSON.stringify({ project_id: 'project-from-file' }));
      withEnv({}, () => {
        const config = resolveMulticaCliConfig({ searchDir: path.join(dir, 'apps', 'server'), workDir: dir });
        expect(config.projectId).toBe('project-from-file');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('环境变量覆盖项目、工作区与领取人', () => {
    withEnv(
      {
        MULTICA_CLI_PATH: '/custom/multica',
        MULTICA_WORKSPACE_ID: 'env-workspace',
        MULTICA_PROJECT_ID: 'env-project',
        MULTICA_ASSIGNEE_ID: 'env-assignee',
      },
      () => {
        const config = resolveMulticaCliConfig({ searchDir: os.tmpdir(), workDir: os.tmpdir() });
        expect(config).toMatchObject({
          cliPath: '/custom/multica',
          workspaceId: 'env-workspace',
          projectId: 'env-project',
          assigneeId: 'env-assignee',
        });
      },
    );
  });
});
