import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AssigneeType } from '@dashboard/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getInsightsTimeExecution } from '../src/services/insights/time-execution';
import { buildApp } from '../src/app';
import { openDb, createSqliteDb, type Db } from '../src/db';
import { runMigrations } from '../src/db/migrate';
import { addDays, localDateTimeMs, todayLocal } from '../src/dates';
import { computeFreeSlots, createScheduleSuggestion } from '../src/services/daily-plans';
import {
  BridgeRequestError,
  BridgeUnavailableError,
  delegationMarker,
  descriptionMatchesDelegation,
  legacyFeatureRequestMarker,
  type BridgeAssignee,
  type BridgeComment,
  type BridgeCommentAttachment,
  type BridgeCreateIssueInput,
  type BridgeCreatedIssue,
  type BridgeProject,
  type BridgeRemoteIssue,
  type MulticaBridge,
} from '../src/services/multica-bridge';

interface TestContext {
  app: FastifyInstance;
  db: Db;
  dataDir: string;
  bridge: FakeBridge;
}

class FakeBridge implements MulticaBridge {
  readonly mode = 'cli' as const;
  readonly defaultProjectId: string | null = 'proj-main';
  defaultAssigneeId: string | null = null;
  readonly defaultAssigneeType: AssigneeType | null = null;
  offline = false;
  projects: BridgeProject[] = [{ id: 'proj-main', name: '个人工作台' }];
  assignees: BridgeAssignee[] = [
    { id: 'agent-fe', name: '资深前端工程师', type: 'agent', capability: '前端页面与交互开发' },
    { id: 'agent-be', name: '资深 Node.js 后端工程师', type: 'agent', capability: '后端接口与数据库' },
    { id: 'squad-dev', name: '开发小队', type: 'squad', capability: '前后端开发' },
    { id: 'mika', name: 'Mika', type: 'agent', capability: '协调与项目统筹' },
  ];
  issues = new Map<string, BridgeRemoteIssue>();
  comments = new Map<string, BridgeComment[]>();
  createInputs: BridgeCreateIssueInput[] = [];
  createCalls = 0;
  addCommentCalls: Array<{ issueId: string; content: string; idempotencyKey?: string }> = [];
  deniedIssueIds = new Set<string>();
  listCommentsHook?: (issueId: string) => Promise<void> | void;
  markerSearchFailures = 0;
  getIssueHook?: (issueId: string) => Promise<void> | void;
  onCreated?: (issue: BridgeRemoteIssue) => void;
  private seq = 0;
  private commentSeq = 0;
  private tick = 0;

  nextIso(): string {
    this.tick += 1;
    return new Date(Date.UTC(2030, 0, 1, 0, 0, 0) + this.tick * 60_000).toISOString();
  }

  private guard(): void {
    if (this.offline) throw new BridgeUnavailableError('Multica 桥接不可用（测试模拟）');
  }

  issueUrl(identifier: string): string {
    return `https://multica.test/ws/issues/${identifier}`;
  }

  async createIssue(input: BridgeCreateIssueInput): Promise<BridgeCreatedIssue> {
    this.guard();
    this.createCalls += 1;
    this.createInputs.push(input);
    const id = `remote-${++this.seq}`;
    const identifier = `ARI-${100 + this.seq}`;
    const issue: BridgeRemoteIssue = {
      id,
      identifier,
      title: input.title,
      description: input.description,
      status: 'todo',
      statusCategory: 'todo',
      updatedAt: this.nextIso(),
      projectId: input.projectId,
      assigneeId: input.assigneeId,
      assigneeType: input.assigneeType,
      url: this.issueUrl(identifier),
    };
    this.issues.set(id, issue);
    this.comments.set(id, []);
    this.onCreated?.(issue);
    return { id, identifier, url: issue.url };
  }

  async findIssueByMarker(delegationId: string): Promise<BridgeRemoteIssue | null> {
    this.guard();
    if (this.markerSearchFailures > 0) {
      this.markerSearchFailures -= 1;
      throw new BridgeRequestError('检索超时', null, true);
    }
    for (const issue of this.issues.values()) {
      if (descriptionMatchesDelegation(issue.description, delegationId)) return { ...issue };
    }
    return null;
  }

  async getIssue(issueId: string): Promise<BridgeRemoteIssue> {
    this.guard();
    if (this.getIssueHook) await this.getIssueHook(issueId);
    if (this.deniedIssueIds.has(issueId)) throw new BridgeRequestError('无权访问该 issue', 403);
    const issue = this.issues.get(issueId);
    if (!issue) throw new BridgeRequestError('issue 不存在', 404);
    return { ...issue };
  }

  async listComments(issueId: string): Promise<BridgeComment[]> {
    this.guard();
    if (this.listCommentsHook) await this.listCommentsHook(issueId);
    if (this.deniedIssueIds.has(issueId)) throw new BridgeRequestError('无权访问该 issue', 403);
    return [...(this.comments.get(issueId) ?? [])];
  }

  async addComment(issueId: string, content: string, idempotencyKey?: string): Promise<{ id: string | null }> {
    this.guard();
    this.addCommentCalls.push({ issueId, content, idempotencyKey });
    const comment = this.addRemoteComment(issueId, content, { authorId: 'self', authorType: 'member' });
    return { id: comment.id };
  }

  addRemoteComment(
    issueId: string,
    content: string,
    options: {
      authorId?: string;
      authorType?: string;
      attachments?: BridgeCommentAttachment[];
      createdAt?: string;
    } = {},
  ): BridgeComment {
    const createdAt = options.createdAt ?? this.nextIso();
    const comment: BridgeComment = {
      id: `comment-${++this.commentSeq}`,
      content,
      createdAt,
      updatedAt: createdAt,
      authorId: options.authorId ?? 'agent-worker',
      authorType: options.authorType ?? 'agent',
      attachments: options.attachments ?? [],
    };
    const list = [...(this.comments.get(issueId) ?? []), comment];
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    this.comments.set(issueId, list);
    return comment;
  }

  updateRemote(issueId: string, patch: Partial<BridgeRemoteIssue>): BridgeRemoteIssue {
    const existing = this.issues.get(issueId);
    if (!existing) throw new Error(`远端 issue 不存在：${issueId}`);
    const next: BridgeRemoteIssue = {
      ...existing,
      ...patch,
      statusCategory: patch.statusCategory ?? patch.status ?? existing.statusCategory,
      updatedAt: patch.updatedAt ?? this.nextIso(),
    };
    this.issues.set(issueId, next);
    return next;
  }

  async listProjects(): Promise<BridgeProject[]> {
    this.guard();
    return [...this.projects];
  }

  async listAssignees(): Promise<BridgeAssignee[]> {
    this.guard();
    return [...this.assignees];
  }
}

let ctx: TestContext;

beforeEach(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-v11-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  const bridge = new FakeBridge();
  const app = buildApp({ db, dataDir, dispatcher: null, bridge });
  ctx = { app, db, dataDir, bridge };
});

afterEach(async () => {
  await ctx.app.close();
  await ctx.db.close();
  rmSync(ctx.dataDir, { recursive: true, force: true });
});

async function call(method: string, url: string, payload?: unknown) {
  const res = await ctx.app.inject({
    method: method as 'GET',
    url,
    payload: payload as Record<string, unknown> | undefined,
  });
  const body = res.body ? JSON.parse(res.body) : undefined;
  return { status: res.statusCode, body };
}

function localIso(date: string, time: string): string {
  return new Date(localDateTimeMs(date, time)).toISOString();
}

async function createTask(title: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await call('POST', '/api/tasks', { title, ...extra });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function createDelegation(payload: Record<string, unknown>) {
  return call('POST', '/api/ai-delegations', {
    title: 'AI 委派',
    description: '请处理',
    project_id: 'proj-main',
    assignee_id: 'mika',
    assignee_type: 'agent',
    ...payload,
  });
}

// 1x1 透明 PNG，用于校验上传类型、落盘和二进制回传
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('每日计划空档计算', () => {
  it('09:00-18:00、now=10:00 且两段重叠日程时剩余 390 分钟；全天日程和过去日期无空档', () => {
    const now = new Date(2026, 4, 20, 10, 0, 0);
    const events = [
      { date: '2026-05-20', start_time: '10:30', end_time: '11:30', all_day: 0 },
      { date: '2026-05-20', start_time: '11:00', end_time: '12:00', all_day: 0 },
    ];
    const result = computeFreeSlots({
      date: '2026-05-20',
      workStart: '09:00',
      workEnd: '18:00',
      now,
      events,
    });
    expect(result.remaining_minutes).toBe(390);
    expect(result.free_slots).toEqual([
      { start_time: '10:00', end_time: '10:30', minutes: 30 },
      { start_time: '12:00', end_time: '18:00', minutes: 360 },
    ]);

    const allDay = computeFreeSlots({
      date: '2026-05-20',
      workStart: '09:00',
      workEnd: '18:00',
      now,
      events: [...events, { date: '2026-05-20', start_time: null, end_time: null, all_day: 1 }],
    });
    expect(allDay.remaining_minutes).toBe(0);
    expect(allDay.free_slots).toEqual([]);

    const past = computeFreeSlots({
      date: '2026-05-19',
      workStart: '09:00',
      workEnd: '18:00',
      now,
      events: [],
    });
    expect(past.remaining_minutes).toBe(0);
  });
});

describe('每日计划与结转', () => {
  it('早间候选排除已完成/已取消/今天到期任务，处理、撤销与重复提交幂等', async () => {
    const today = todayLocal();
    const date = addDays(today, 1);
    const moveId = await createTask('昨天没做完', { due_date: addDays(today, -1) });
    const keepId = await createTask('今天到期但没做', { due_date: today });
    const cancelId = await createTask('准备放弃', { is_today_focus: true });
    const doneId = await createTask('已完成', { status: 'done', due_date: addDays(today, -1) });
    const dueTomorrowId = await createTask('明天到期', { due_date: date });
    const cancelledId = await createTask('已取消', { status: 'cancelled', due_date: addDays(today, -1) });

    const plan = await call('GET', `/api/daily-plans/${date}`);
    expect(plan.status).toBe(200);
    expect(plan.body.data.plan).toMatchObject({
      date,
      work_start: '09:00',
      work_end: '18:00',
      saved: false,
      focus_configured: false,
    });
    expect(plan.body.data.free_slots).toEqual([{ start_time: '09:00', end_time: '18:00', minutes: 540 }]);
    const candidateIds = (plan.body.data.carryover_candidates as Array<{ task: { id: string } }>).map(
      (item) => item.task.id,
    );
    expect(candidateIds).toEqual([moveId, keepId, cancelId]);
    expect(candidateIds).not.toContain(doneId);
    expect(candidateIds).not.toContain(dueTomorrowId);
    expect(candidateIds).not.toContain(cancelledId);

    const target = addDays(today, 2);
    const applied = await call('POST', `/api/daily-plans/${date}/carryover`, {
      items: [
        { task_id: moveId, action: 'move', target_date: target },
        { task_id: keepId, action: 'keep' },
        { task_id: cancelId, action: 'cancel' },
      ],
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.carryover_decisions).toHaveLength(3);
    expect(applied.body.data.carryover_candidates).toEqual([]);

    const tasks = await call('GET', '/api/tasks?scope=all&limit=100');
    const byId = new Map((tasks.body.data as Array<Record<string, unknown>>).map((task) => [task.id, task]));
    expect(byId.get(moveId)).toMatchObject({ due_date: target, is_today_focus: false });
    expect(byId.get(cancelId)).toMatchObject({ status: 'cancelled' });
    expect(byId.get(cancelId)?.cancelled_at).toBeTruthy();

    const repeat = await call('POST', `/api/daily-plans/${date}/carryover`, {
      items: [{ task_id: keepId, action: 'keep' }],
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body.data.carryover_decisions).toHaveLength(3);

    const undo = await call('DELETE', `/api/daily-plans/${date}/carryover/${moveId}`);
    expect(undo.status).toBe(200);
    expect(undo.body.data.carryover_decisions).toHaveLength(2);
    expect(
      (undo.body.data.carryover_candidates as Array<{ task: { id: string } }>).map((item) => item.task.id),
    ).toContain(moveId);
    const afterUndo = await call('GET', '/api/tasks?scope=all&limit=100');
    const restored = (afterUndo.body.data as Array<Record<string, unknown>>).find((task) => task.id === moveId);
    expect(restored?.due_date).toBe(addDays(today, -1));

    const invalid = await call('POST', `/api/daily-plans/${date}/carryover`, {
      items: [{ task_id: cancelledId, action: 'keep' }],
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('BAD_REQUEST');
  });

  it('工作时段可调、专注任务最多 3 个且可跳过引导', async () => {
    const date = addDays(todayLocal(), 1);
    const ids = await Promise.all([createTask('A'), createTask('B'), createTask('C'), createTask('D')]);
    const tooMany = await call('PUT', `/api/daily-plans/${date}`, { focus_task_ids: ids });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');

    const updated = await call('PUT', `/api/daily-plans/${date}`, {
      work_start: '10:00',
      work_end: '17:00',
      focus_task_ids: ids.slice(0, 3),
      skipped: true,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data.plan).toMatchObject({
      work_start: '10:00',
      work_end: '17:00',
      focus_task_ids: ids.slice(0, 3),
      focus_configured: true,
      saved: true,
    });
    expect(updated.body.data.plan.skipped_at).toBeTruthy();
    expect(updated.body.data.focus_tasks.map((task: { id: string }) => task.id)).toEqual(ids.slice(0, 3));
    expect(updated.body.data.remaining_minutes).toBe(420);

    const reopen = await call('PUT', `/api/daily-plans/${date}`, { skipped: false });
    expect(reopen.body.data.plan.skipped_at).toBeNull();
    expect(reopen.body.data.plan.work_start).toBe('10:00');
  });
});

describe('v1.3 智能规划', () => {
  const day = addDays(todayLocal(), 1);
  const tomorrow = addDays(day, 1);
  const path = '/api/daily-plans/' + day;
  const session = (task_id: string, actual_minutes: number, date = day) => ({
    task_id, actual_minutes, mode: 'focus', status: 'completed', planned_minutes: 30,
    started_at: localIso(date, '09:00'), ended_at: localIso(date, '09:45'),
  });

  it('历史耗时、授权边界、模型异常与无配置降级', async () => {
    const old = await createTask('私人标题', { estimated_minutes: 30 });
    await call('POST', '/api/focus-sessions', session(old, 45, todayLocal()));
    await call('PATCH', '/api/tasks/' + old, { status: 'done' });
    await createTask('新任务', { estimated_minutes: 20, due_date: day });
    let metrics: unknown;
    const model = async () => ({
      name: 'mock', generate: async () => null,
      suggestBuffer: async (input: unknown) => { metrics = input; return { factor: 1.25 }; },
    });
    const preview = (use_ai: boolean, resolve = model) =>
      createScheduleSuggestion(ctx.db, day, { use_ai }, new Date(), resolve);
    expect((await preview(false)).suggestion.items[0]?.minutes).toBe(30);
    expect(metrics).toBeUndefined();
    expect((await preview(true)).suggestion.items[0]?.minutes).toBe(25);
    expect(metrics).toEqual({ samples: 1, medianRatio: 1.5, loadMinutes: 20, availableMinutes: 540 });
    expect((await preview(true, async () => { throw Error('offline'); })).method).toBe('fallback');
    expect((await call('POST', path + '/suggestions', { use_ai: true })).body.data.method).toBe('fallback');
  });

  it('冲突整批回滚，修正后并发确认仅写一次', async () => {
    const a = await createTask('A', { due_date: day });
    const b = await createTask('B', { due_date: day });
    const res = await call('POST', path + '/suggestions', { focus_task_ids: [a, b] });
    const url = path + '/suggestions/' + res.body.data.suggestion.id + '/confirm';
    const block = (task_id: string, start_time: string, end_time: string) => ({ task_id, start_time, end_time });
    const first = block(a, '09:00', '09:30');
    expect((await call('POST', url, { items: [first, block(b, '09:15', '10:00')] })).status).toBe(409);
    await call('POST', '/api/events', { title: '临时会议', date: day, start_time: '09:30', end_time: '10:00' });
    expect((await call('POST', url, {})).status).toBe(409);
    expect(await ctx.db.prepare('SELECT id FROM events').all()).toHaveLength(1);
    const confirm = () => call('POST', url, { items: [first, block(b, '10:00', '10:30')] });
    const results = await Promise.all([confirm(), confirm()]);
    expect(results.map(r => r.body.data.deduplicated).sort()).toEqual([false, true]);
    expect(await ctx.db.prepare('SELECT id FROM events').all()).toHaveLength(3);
  });

  it('昨日顺延与跳过、专注去重、零与缺失、晚间确认后次晨不重复', async () => {
    const id = await createTask('设计', { due_date: todayLocal(), estimated_minutes: 30 });
    const skip = await createTask('跳过', { due_date: todayLocal() });
    const zero = await createTask('零分钟', { due_date: day });
    await call('POST', path + '/carryover', { items: [
      { task_id: id, action: 'move' }, { task_id: skip, action: 'keep' },
    ] });
    const preview = await call('POST', path + '/suggestions', { focus_task_ids: [id] });
    expect(preview.body.data.suggestion.items.map((i: {task_id: string}) => i.task_id)).toEqual([id, zero]);
    await call('POST', path + '/suggestions/' + preview.body.data.suggestion.id + '/confirm', {});
    const payload = { ...session(id, 45), session_id: 'f6f064ff-309a-4fdf-93de-61bd67325da1' };
    await call('POST', '/api/focus-sessions', payload);
    await call('POST', '/api/focus-sessions', payload);
    await call('POST', '/api/focus-sessions', session(zero, 0));
    const review = async () => (await call('GET', '/api/daily-reviews/' + day)).body.data;
    const data = await review();
    const insights = await getInsightsTimeExecution(ctx.db, { period: 'this_week' }, { today: day });
    expect(insights.tasks).toContainEqual(expect.objectContaining({ task_id: zero, focus_minutes: 0, untimed: false }));
    expect(insights.tasks).toContainEqual(expect.objectContaining({ task_id: id, focus_minutes: 45 }));
    expect(data.summary.task_comparisons).toEqual(expect.arrayContaining([
      expect.objectContaining({ task_id: id, actual_minutes: 45 }),
      expect.objectContaining({ task_id: zero, actual_minutes: 0, actual_recorded: true }),
      expect.objectContaining({ task_id: skip, actual_minutes: null }),
    ]));
    expect(data.tomorrow).toContainEqual({ task_id: id, title: '设计', estimate: 45, delta: 15 });
    const move = () => call('POST', '/api/daily-plans/' + tomorrow + '/carryover', {
      items: [{ task_id: id, action: 'move', source_date: day, estimate: 45 }],
    });
    await move();
    const next = (await move()).body.data;
    expect(next.carryover_decisions).toHaveLength(1);
    expect(next.carryover_candidates.some((c: {task: {id: string}}) => c.task.id === id)).toBe(false);
    expect((await review()).tomorrow.some((i: {task_id: string}) => i.task_id === id)).toBe(false);
    expect(await ctx.db.prepare('SELECT due_date, estimated_minutes FROM tasks WHERE id = ?').get(id))
      .toEqual({ due_date: tomorrow, estimated_minutes: 45 });
    await call('PATCH', '/api/tasks/' + id, { status: 'done', title: '次日修改' });
    expect((await review()).summary.remaining_tasks).toContainEqual(
      expect.objectContaining({ task_id: id, title: '设计', due_date: day }),
    );
    expect((await call('GET', '/api/daily-reviews/' + todayLocal())).body.data.summary.remaining_tasks)
      .toContainEqual(expect.objectContaining({ task_id: id, title: '设计', due_date: todayLocal() }));
  });
});

describe('日程排期建议', () => {
  it('按专注顺序与预估时长排期，预览取消不写日程，确认一次且手调生效', async () => {
    const date = addDays(todayLocal(), 1);
    const f1 = await createTask('专注一', { estimated_minutes: 60 });
    const f2 = await createTask('专注二');
    const f3 = await createTask('已交给 AI 的任务', { estimated_minutes: 30 });

    const eventA = await call('POST', '/api/events', {
      title: '已有日程一',
      date,
      start_time: '10:30',
      end_time: '11:30',
    });
    const eventB = await call('POST', '/api/events', {
      title: '已有日程二',
      date,
      start_time: '11:00',
      end_time: '12:00',
    });
    expect(eventA.status).toBe(201);
    expect(eventB.status).toBe(201);

    const delegation = await createDelegation({ source_task_id: f3, title: '已交给 AI 的任务' });
    expect(delegation.status).toBe(201);
    expect(delegation.body.data.remote_issue_id).toBeTruthy();

    const preview = await call('POST', `/api/daily-plans/${date}/suggestions`, {
      focus_task_ids: [f1, f2, f3],
    });
    expect(preview.status).toBe(201);
    expect(preview.body.data.remaining_minutes).toBe(450);
    expect(preview.body.data.free_slots).toEqual([
      { start_time: '09:00', end_time: '10:30', minutes: 90 },
      { start_time: '12:00', end_time: '18:00', minutes: 360 },
    ]);
    const items = preview.body.data.suggestion.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ task_id: f1, start_time: '09:00', end_time: '10:00', minutes: 60 });
    expect(items[1]).toMatchObject({ task_id: f2, start_time: '10:00', end_time: '10:30', minutes: 30 });
    expect(preview.body.data.suggestion.unscheduled).toEqual([
      { task_id: f3, title: '已交给 AI 的任务', reason: '已交给 AI 执行，不自动排期' },
    ]);

    // 预览取消：不落库任何新日程
    const eventsAfterPreview = await call('GET', `/api/events?from=${date}&to=${date}`);
    expect(eventsAfterPreview.body.data).toHaveLength(2);

    const suggestionId = preview.body.data.suggestion.id as string;
    const adjusted = await call('POST', `/api/daily-plans/${date}/suggestions/${suggestionId}/confirm`, {
      items: [{ task_id: f1, date, start_time: '12:00', end_time: '12:30' }],
    });
    expect(adjusted.status).toBe(200);
    expect(adjusted.body.data.deduplicated).toBe(false);
    expect(adjusted.body.data.created_events).toHaveLength(1);
    expect(adjusted.body.data.created_events[0]).toMatchObject({
      task_id: f1,
      date,
      start_time: '12:00',
      end_time: '12:30',
    });
    const createdEventId = adjusted.body.data.created_events[0].id as string;

    const repeated = await call('POST', `/api/daily-plans/${date}/suggestions/${suggestionId}/confirm`, {
      items: [{ task_id: f1, date, start_time: '12:00', end_time: '12:30' }],
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body.data.deduplicated).toBe(true);
    expect(repeated.body.data.created_events).toHaveLength(1);
    expect(repeated.body.data.created_events[0].id).toBe(createdEventId);
    const eventsAfterConfirm = await call('GET', `/api/events?from=${date}&to=${date}`);
    expect(eventsAfterConfirm.body.data).toHaveLength(3);

    const nextPreview = await call('POST', `/api/daily-plans/${date}/suggestions`, {
      focus_task_ids: [f1, f2],
    });
    expect(nextPreview.status).toBe(201);
    expect(nextPreview.body.data.suggestion.items).toEqual([
      expect.objectContaining({ task_id: f2, start_time: '09:00', end_time: '09:30', minutes: 30 }),
    ]);
    expect(nextPreview.body.data.suggestion.unscheduled).toEqual([
      { task_id: f1, title: '专注一', reason: '当日已有日程安排' },
    ]);
  });
});

describe('每日复盘', () => {
  it('同任务两段日程与有效专注合并统计，未记录不推断，保存幂等且展示 AI 待验收', async () => {
    const date = todayLocal();
    const taskId = await createTask('核心开发', { estimated_minutes: 60, due_date: date });
    const untimedId = await createTask('未记录任务', { due_date: date });
    const sourceId = await createTask('AI 委派源任务');

    const e1 = await call('POST', '/api/events', {
      title: '核心开发一',
      date,
      start_time: '10:00',
      end_time: '10:20',
      task_id: taskId,
    });
    const e2 = await call('POST', '/api/events', {
      title: '核心开发二',
      date,
      start_time: '11:00',
      end_time: '11:40',
      task_id: taskId,
    });
    expect(e1.status).toBe(201);
    expect(e2.status).toBe(201);

    const taskFocus = await call('POST', '/api/focus-sessions', {
      task_id: taskId,
      mode: 'focus',
      planned_minutes: 40,
      actual_minutes: 40,
      status: 'completed',
      started_at: localIso(date, '10:00'),
      ended_at: localIso(date, '10:40'),
    });
    expect(taskFocus.status).toBe(201);
    expect(taskFocus.body.data.task_id).toBe(taskId);

    const standalone = await call('POST', '/api/focus-sessions', {
      mode: 'focus',
      planned_minutes: 20,
      actual_minutes: 20,
      status: 'completed',
      started_at: localIso(date, '14:00'),
      ended_at: localIso(date, '14:20'),
    });
    expect(standalone.status).toBe(201);

    const done = await call('PATCH', `/api/tasks/${taskId}`, { status: 'done' });
    expect(done.status).toBe(200);

    const delegation = await createDelegation({ source_task_id: sourceId, title: 'AI 委派源任务' });
    expect(delegation.status).toBe(201);
    const delegationId = delegation.body.data.id as string;
    const remoteId = delegation.body.data.remote_issue_id as string;
    ctx.bridge.updateRemote(remoteId, { status: 'in_review' });
    ctx.bridge.addRemoteComment(remoteId, '页面与接口已完成');
    const synced = await call('POST', '/api/ai-delegations/sync', { ids: [delegationId] });
    expect(synced.status).toBe(200);

    const review = await call('GET', `/api/daily-reviews/${date}`);
    expect(review.status).toBe(200);
    expect(review.body.data.review).toBeNull();
    const summary = review.body.data.summary;
    const taskItems = (summary.task_comparisons as Array<Record<string, unknown>>).filter(
      (item) => item.task_id === taskId,
    );
    expect(taskItems).toHaveLength(1);
    expect(taskItems[0]).toMatchObject({
      task_id: taskId,
      planned_minutes: 60,
      actual_minutes: 40,
      planned_recorded: true,
      actual_recorded: true,
      completed: true,
      is_ai_delegated: false,
    });
    const untimed = (summary.task_comparisons as Array<Record<string, unknown>>).filter(
      (item) => item.task_id === untimedId,
    );
    expect(untimed).toHaveLength(1);
    expect(untimed[0]).toMatchObject({
      planned_minutes: null,
      actual_minutes: null,
      planned_recorded: false,
      actual_recorded: false,
    });
    expect(summary.planned_minutes_total).toBe(60);
    expect(summary.actual_focus_minutes_total).toBe(40);
    expect(summary.standalone_focus_minutes).toBe(20);
    expect(summary.focus_minutes_total).toBe(60);
    expect(summary.tasks_without_time).toBe(1);
    expect(summary.completed_tasks.map((task: { task_id: string }) => task.task_id)).toContain(taskId);
    expect(summary.remaining_tasks.map((task: { task_id: string }) => task.task_id)).toContain(untimedId);
    expect((summary.ai_pending_acceptance as Array<{ id: string }>).map((item) => item.id)).toEqual([
      delegationId,
    ]);

    const saved = await call('PUT', `/api/daily-reviews/${date}`, {
      reflection: '完成核心开发，推进 AI 委派',
      status: 'final',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.review).toMatchObject({
      date,
      reflection: '完成核心开发，推进 AI 委派',
      status: 'final',
    });
    expect(saved.body.data.summary.focus_minutes_total).toBe(60);
    expect(
      (saved.body.data.summary.task_comparisons as Array<{ task_id: string }>).filter((item) => item.task_id === taskId),
    ).toHaveLength(1);

    // 再次保存不重复统计
    const savedAgain = await call('PUT', `/api/daily-reviews/${date}`, {
      reflection: '完成核心开发，推进 AI 委派',
      status: 'final',
    });
    expect(savedAgain.body.data.summary.planned_minutes_total).toBe(60);
    expect(savedAgain.body.data.summary.focus_minutes_total).toBe(60);

    const reread = await call('GET', `/api/daily-reviews/${date}`);
    expect(reread.body.data.review.status).toBe('final');
    expect(reread.body.data.summary.focus_minutes_total).toBe(60);
    expect(
      (reread.body.data.summary.task_comparisons as Array<{ task_id: string }>).filter((item) => item.task_id === taskId),
    ).toHaveLength(1);
  });

  it('跨午夜专注按自然日各计 10 分钟', async () => {
    const dayA = '2026-05-20';
    const dayB = '2026-05-21';
    const session = await call('POST', '/api/focus-sessions', {
      mode: 'focus',
      planned_minutes: 20,
      actual_minutes: 20,
      status: 'completed',
      started_at: localIso(dayA, '23:50'),
      ended_at: localIso(dayB, '00:10'),
    });
    expect(session.status).toBe(201);

    const reviewA = await call('GET', `/api/daily-reviews/${dayA}`);
    expect(reviewA.body.data.summary.standalone_focus_minutes).toBe(10);
    expect(reviewA.body.data.summary.focus_minutes_total).toBe(10);
    const reviewB = await call('GET', `/api/daily-reviews/${dayB}`);
    expect(reviewB.body.data.summary.standalone_focus_minutes).toBe(10);
    expect(reviewB.body.data.summary.focus_minutes_total).toBe(10);
  });

  it('晚上移走任务保留当日快照且不搬历史日程，次日只出现一次，昨日复盘仍可查看', async () => {
    const today = todayLocal();
    const yesterday = addDays(today, -1);
    const taskId = await createTask('昨日未完成', { due_date: addDays(today, -2), is_today_focus: true });
    const yesterdayEvent = await call('POST', '/api/events', {
      title: '昨日安排',
      date: yesterday,
      start_time: '09:00',
      end_time: '10:00',
      task_id: taskId,
    });
    expect(yesterdayEvent.status).toBe(201);

    const moved = await call('POST', `/api/daily-plans/${yesterday}/carryover`, {
      items: [{ task_id: taskId, action: 'move', target_date: today }],
    });
    expect(moved.status).toBe(200);
    expect(moved.body.data.carryover_decisions).toEqual([
      expect.objectContaining({ task_id: taskId, action: 'move', target_date: today }),
    ]);

    const renamed = await call('PATCH', `/api/tasks/${taskId}`, { title: '改名后的任务' });
    expect(renamed.status).toBe(200);

    // 历史日程不随任务移动
    const yesterdayEvents = await call('GET', `/api/events?from=${yesterday}&to=${yesterday}`);
    expect(yesterdayEvents.body.data).toHaveLength(1);
    expect(yesterdayEvents.body.data[0].task_id).toBe(taskId);
    const todayEvents = await call('GET', `/api/events?from=${today}&to=${today}`);
    expect(todayEvents.body.data).toHaveLength(0);

    const dashboard = await call('GET', `/api/dashboard/today?date=${today}`);
    expect(dashboard.status).toBe(200);
    const appearCount = (dashboard.body.data.today_tasks as Array<{ id: string; title: string }>).filter(
      (task) => task.id === taskId,
    );
    expect(appearCount).toHaveLength(1);
    expect(appearCount[0]?.title).toBe('改名后的任务');

    const review = await call('GET', `/api/daily-reviews/${yesterday}`);
    const comparison = (review.body.data.summary.task_comparisons as Array<Record<string, unknown>>).filter(
      (item) => item.task_id === taskId,
    );
    expect(comparison).toHaveLength(1);
    // 已移走任务在昨日复盘里保留当日快照，不随后续改名漂移
    expect(comparison[0]?.title).toBe('昨日未完成');
    expect(review.body.data.summary.carryover_decisions).toHaveLength(1);

    const finalized = await call('PUT', `/api/daily-reviews/${yesterday}`, {
      reflection: '昨日未完成，移到今天',
      status: 'final',
    });
    expect(finalized.status).toBe(200);
    const reread = await call('GET', `/api/daily-reviews/${yesterday}`);
    expect(reread.body.data.review.status).toBe('final');
    expect(
      (reread.body.data.summary.task_comparisons as Array<{ task_id: string }>).filter(
        (item) => item.task_id === taskId,
      ),
    ).toHaveLength(1);
  });
});

describe('AI 任务中心', () => {
  it('预览生成标题/交付物与建议执行人，桥接不可用不返回假数据，校验源任务', async () => {
    const general = await call('POST', '/api/ai-delegations/preview', {
      text: '帮我整理一份竞品调研方案',
    });
    expect(general.status).toBe(200);
    expect(general.body.data).toMatchObject({
      title: '帮我整理一份竞品调研方案',
      expected_deliverable: '一份调研/分析报告',
      suggested_project_id: 'proj-main',
      suggested_assignee_id: 'mika',
      suggested_assignee_type: 'agent',
      assignee_confidence: 'high',
      requires_choice: false,
    });
    expect(general.body.data.bridge).toMatchObject({ mode: 'cli', available: true, error: null });
    expect(general.body.data.project_options).toHaveLength(1);
    expect(general.body.data.assignee_options).toHaveLength(4);

    const frontend = await call('POST', '/api/ai-delegations/preview', {
      title: '实现前端页面布局组件',
    });
    expect(frontend.status).toBe(200);
    expect(frontend.body.data).toMatchObject({
      suggested_assignee_id: 'agent-fe',
      suggested_assignee_type: 'agent',
      assignee_confidence: 'high',
      expected_deliverable: '可运行的代码改动与验证说明',
    });

    const missing = await call('POST', '/api/ai-delegations/preview', { source_task_id: 'missing-task' });
    expect(missing.status).toBe(404);

    const cancelledId = await createTask('已取消任务', { status: 'cancelled' });
    const cancelled = await call('POST', '/api/ai-delegations/preview', { source_task_id: cancelledId });
    expect(cancelled.status).toBe(400);

    ctx.bridge.offline = true;
    const offline = await call('POST', '/api/ai-delegations/preview', { text: '整理一份调研报告' });
    expect(offline.status).toBe(200);
    expect(offline.body.data.bridge.available).toBe(false);
    expect(offline.body.data.bridge.error).toBeTruthy();
    expect(offline.body.data.project_options).toEqual([]);
    expect(offline.body.data.assignee_options).toEqual([]);
    expect(offline.body.data.suggested_project_id).toBeNull();
    expect(offline.body.data.suggested_assignee_id).toBeNull();
    expect(offline.body.data.requires_choice).toBe(true);
    ctx.bridge.offline = false;
  });

  it('按 request_id 去重、独立创建不生成本地任务、源任务冲突拦截、委派任务不自动排期', async () => {
    const independent = await createDelegation({
      request_id: 'req-independent',
      title: '整理竞品调研报告',
      description: '输出竞品对比结论',
      assignee_id: 'mika',
      assignee_type: undefined,
    });
    expect(independent.status).toBe(201);
    expect(independent.body.meta.created).toBe(true);
    const delegationId = independent.body.data.id as string;
    expect(independent.body.data).toMatchObject({
      request_id: 'req-independent',
      source_task_id: null,
      status: 'awaiting_pickup',
      project_id: 'proj-main',
      assignee_id: 'mika',
      assignee_type: 'agent',
      accessible: true,
    });
    expect(independent.body.data.remote_issue_id).toBeTruthy();
    expect(ctx.bridge.createCalls).toBe(1);
    const createdInput = ctx.bridge.createInputs[0]!;
    expect(createdInput.description).toContain(delegationMarker(delegationId));
    expect(createdInput.description).toContain('请求 ID：req-independent');
    expect(createdInput.description).toContain('期望交付物');
    expect(createdInput.description).toContain('输出竞品对比结论');

    const duplicate = await createDelegation({
      request_id: 'req-independent',
      title: '重复点击的标题',
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.meta.created).toBe(false);
    expect(duplicate.body.data.id).toBe(delegationId);
    expect(ctx.bridge.createCalls).toBe(1);
    expect(ctx.bridge.issues.size).toBe(1);

    const tasksAfterIndependent = await call('GET', '/api/tasks?scope=all&limit=100');
    expect(tasksAfterIndependent.body.meta.total).toBe(0);

    const sourceId = await createTask('前端页面开发', { estimated_minutes: 30 });
    const first = await createDelegation({ request_id: 'req-src-1', source_task_id: sourceId, title: '做页面' });
    expect(first.status).toBe(201);
    expect(ctx.bridge.createCalls).toBe(2);
    const conflict = await createDelegation({ request_id: 'req-src-2', source_task_id: sourceId, title: '重复委派' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');

    const date = addDays(todayLocal(), 1);
    const suggestion = await call('POST', `/api/daily-plans/${date}/suggestions`, {
      focus_task_ids: [sourceId],
    });
    expect(suggestion.status).toBe(201);
    expect(suggestion.body.data.suggestion.items).toEqual([]);
    expect(suggestion.body.data.suggestion.unscheduled).toEqual([
      { task_id: sourceId, title: '前端页面开发', reason: '已交给 AI 执行，不自动排期' },
    ]);
  });

  it('提交超时先按标记对账、对账失败后同步恢复；离线提交失败后重试只生成一个远端 issue', async () => {
    ctx.bridge.onCreated = () => {
      throw new BridgeRequestError('创建超时', null, true);
    };
    const timeoutWithReconcile = await createDelegation({ request_id: 'req-timeout-1', title: '超时即对账' });
    expect(timeoutWithReconcile.status).toBe(201);
    expect(timeoutWithReconcile.body.data.status).toBe('awaiting_pickup');
    expect(timeoutWithReconcile.body.data.remote_issue_id).toBeTruthy();
    expect(timeoutWithReconcile.body.data.attempts).toBe(1);
    expect(ctx.bridge.createCalls).toBe(1);
    expect(ctx.bridge.issues.size).toBe(1);
    ctx.bridge.onCreated = undefined;

    // 创建超时且对账也失败 → failed，稍后通过 sync 按标记找回，不重复创建
    ctx.bridge.onCreated = () => {
      throw new BridgeRequestError('创建超时', null, true);
    };
    ctx.bridge.markerSearchFailures = 1;
    const timeoutFailed = await createDelegation({ request_id: 'req-timeout-2', title: '超时且对账失败' });
    expect(timeoutFailed.status).toBe(201);
    expect(timeoutFailed.body.data.status).toBe('failed');
    expect(timeoutFailed.body.data.remote_issue_id).toBeNull();
    expect(timeoutFailed.body.data.error).toBeTruthy();
    expect(timeoutFailed.body.data.attempts).toBe(1);
    expect(ctx.bridge.createCalls).toBe(2);
    expect(ctx.bridge.issues.size).toBe(2);
    ctx.bridge.onCreated = undefined;

    const sync = await call('POST', '/api/ai-delegations/sync', {});
    expect(sync.status).toBe(200);
    expect(sync.body.data.changed).toBeGreaterThanOrEqual(1);
    const recovered = await call('GET', `/api/ai-delegations/${timeoutFailed.body.data.id}`);
    expect(recovered.status).toBe(200);
    expect(recovered.body.data.status).toBe('awaiting_pickup');
    expect(recovered.body.data.remote_issue_id).toBeTruthy();
    expect(recovered.body.data.error).toBeNull();
    expect(ctx.bridge.createCalls).toBe(2);
    expect(ctx.bridge.issues.size).toBe(2);
    const markerIssues = [...ctx.bridge.issues.values()].filter((issue) =>
      issue.description.includes(delegationMarker(timeoutFailed.body.data.id)),
    );
    expect(markerIssues).toHaveLength(1);

    const secondSync = await call('POST', '/api/ai-delegations/sync', {});
    expect(secondSync.body.data.changed).toBe(0);

    // 离线提交失败 → failed；恢复后 retry 只创建一次
    ctx.bridge.offline = true;
    const offlineFailed = await createDelegation({ request_id: 'req-offline-1', title: '离线提交失败' });
    expect(offlineFailed.status).toBe(201);
    expect(offlineFailed.body.data.status).toBe('failed');
    expect(offlineFailed.body.data.remote_issue_id).toBeNull();
    expect(offlineFailed.body.data.error).toContain('桥接不可用');
    expect(ctx.bridge.createCalls).toBe(2);
    ctx.bridge.offline = false;

    const retried = await call('POST', `/api/ai-delegations/${offlineFailed.body.data.id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('awaiting_pickup');
    expect(retried.body.data.remote_issue_id).toBeTruthy();
    expect(retried.body.data.attempts).toBe(2);
    expect(ctx.bridge.createCalls).toBe(3);
    expect(ctx.bridge.issues.size).toBe(3);
  });

  it('远端状态映射、结果与附件回传、乱序保护、离线保留可信状态、权限失效隐藏', async () => {
    const created = await createDelegation({ request_id: 'req-sync-1', title: '同步测试委派' });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const remoteId = created.body.data.remote_issue_id as string;
    expect(created.body.data.status).toBe('awaiting_pickup');

    ctx.bridge.updateRemote(remoteId, { status: 'in_progress', statusCategory: 'in_progress' });
    ctx.bridge.addRemoteComment(remoteId, '开始处理');
    const running = await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    expect(running.body.data).toMatchObject({ synced: 1, offline: false });
    expect(running.body.data.changed).toBeGreaterThanOrEqual(1);
    let detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data).toMatchObject({
      status: 'running',
      remote_status: 'in_progress',
      latest_progress: '开始处理',
      blocking_reason: null,
      last_sync_error: null,
    });
    expect(detail.body.data.last_synced_at).toBeTruthy();

    const unchanged = await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    expect(unchanged.body.data.changed).toBe(0);

    ctx.bridge.updateRemote(remoteId, { status: 'blocked', statusCategory: 'blocked' });
    ctx.bridge.addRemoteComment(remoteId, '需要确认导出字段');
    await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data).toMatchObject({
      status: 'needs_user',
      blocking_reason: '需要确认导出字段',
      latest_progress: '需要确认导出字段',
      result_summary: null,
    });

    ctx.bridge.updateRemote(remoteId, { status: 'in_review', statusCategory: 'in_review' });
    ctx.bridge.addRemoteComment(remoteId, '已完成，请验收', {
      attachments: [{ id: 'att-1', filename: 'report.pdf', url: 'https://files.test/report.pdf' }],
    });
    await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data).toMatchObject({
      status: 'pending_acceptance',
      result_summary: '已完成，请验收',
      blocking_reason: null,
      has_result: true,
    });
    const refs = detail.body.data.result_refs as Array<{ type: string; url: string; title?: string }>;
    expect(refs.some((ref) => ref.type === 'issue' && ref.title?.includes('ARI-'))).toBe(true);
    expect(refs).toContainEqual(
      expect.objectContaining({ type: 'attachment', url: 'https://files.test/report.pdf', title: 'report.pdf' }),
    );
    const trustedSyncedAt = detail.body.data.last_synced_at as string;

    // 乱序旧状态不覆盖新状态
    ctx.bridge.updateRemote(remoteId, {
      status: 'in_progress',
      statusCategory: 'in_progress',
      updatedAt: '2020-01-01T00:00:00.000Z',
    });
    const stale = await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    expect(stale.body.data.skipped).toBe(1);
    expect(stale.body.data.changed).toBe(0);
    detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data).toMatchObject({
      status: 'pending_acceptance',
      result_summary: '已完成，请验收',
    });

    // 离线同步保留上次可信状态与时间，只记录延迟/同步错误
    ctx.bridge.offline = true;
    const offlineSync = await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    expect(offlineSync.status).toBe(200);
    expect(offlineSync.body.data.offline).toBe(true);
    expect(offlineSync.body.data.errors.length).toBeGreaterThanOrEqual(1);
    detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data).toMatchObject({
      status: 'pending_acceptance',
      result_summary: '已完成，请验收',
      last_synced_at: trustedSyncedAt,
    });
    expect(detail.body.data.last_sync_error).toBeTruthy();
    ctx.bridge.offline = false;

    // 第二笔：done → pending_acceptance，未知状态保留本地状态，权限失效后隐藏
    const second = await createDelegation({ request_id: 'req-sync-2', title: '权限测试委派' });
    const secondId = second.body.data.id as string;
    const secondRemoteId = second.body.data.remote_issue_id as string;
    ctx.bridge.updateRemote(secondRemoteId, { status: 'done', statusCategory: 'done' });
    ctx.bridge.addRemoteComment(secondRemoteId, '已交付');
    await call('POST', '/api/ai-delegations/sync', { ids: [secondId] });
    let secondDetail = await call('GET', `/api/ai-delegations/${secondId}`);
    expect(secondDetail.body.data.status).toBe('pending_acceptance');

    ctx.bridge.updateRemote(secondRemoteId, { status: 'mystery', statusCategory: 'mystery' });
    await call('POST', '/api/ai-delegations/sync', { ids: [secondId] });
    secondDetail = await call('GET', `/api/ai-delegations/${secondId}`);
    expect(secondDetail.body.data.status).toBe('pending_acceptance');

    ctx.bridge.deniedIssueIds.add(secondRemoteId);
    const deniedSync = await call('POST', '/api/ai-delegations/sync', { ids: [secondId] });
    expect(deniedSync.body.data.changed).toBeGreaterThanOrEqual(1);
    const deniedDetail = await call('GET', `/api/ai-delegations/${secondId}`);
    expect(deniedDetail.status).toBe(404);
    const list = await call('GET', '/api/ai-delegations');
    const listIds = (list.body.data as Array<{ id: string }>).map((item) => item.id);
    expect(listIds).toContain(id);
    expect(listIds).not.toContain(secondId);
    expect(list.body.meta.counts.pending_acceptance).toBe(1);
  });

  it('反馈幂等且自身反馈不计入最新进度，归档仅本地、可联动完成源任务，失败可收回', async () => {
    const sourceId = await createTask('来源任务', {});
    const created = await createDelegation({
      request_id: 'req-archive-1',
      source_task_id: sourceId,
      title: '归档测试委派',
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const remoteId = created.body.data.remote_issue_id as string;

    const feedback = await call('POST', `/api/ai-delegations/${id}/feedback`, {
      content: '请补充测试说明',
      request_id: 'fb-1',
    });
    expect(feedback.status).toBe(201);
    expect(feedback.body.meta.created).toBe(true);
    expect(feedback.body.data).toMatchObject({ content: '请补充测试说明', delegation_id: id });
    expect(feedback.body.data.remote_comment_id).toBeTruthy();
    expect(ctx.bridge.addCommentCalls).toHaveLength(1);
    const firstKey = ctx.bridge.addCommentCalls[0]!.idempotencyKey;
    expect(firstKey).toMatch(/^delegation-feedback-[0-9a-f]{40}$/);

    const duplicateFeedback = await call('POST', `/api/ai-delegations/${id}/feedback`, {
      content: '请补充测试说明',
      request_id: 'fb-1',
    });
    expect(duplicateFeedback.status).toBe(200);
    expect(duplicateFeedback.body.meta.created).toBe(false);
    expect(duplicateFeedback.body.data.id).toBe(feedback.body.data.id);
    expect(ctx.bridge.addCommentCalls).toHaveLength(1);

    const detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data.feedbacks).toHaveLength(1);

    ctx.bridge.addRemoteComment(remoteId, '已补充测试');
    await call('POST', '/api/ai-delegations/sync', { ids: [id] });
    const afterSync = await call('GET', `/api/ai-delegations/${id}`);
    expect(afterSync.body.data.latest_progress).toBe('已补充测试');

    const archive = await call('POST', `/api/ai-delegations/${id}/archive`, {});
    expect(archive.status).toBe(200);
    expect(archive.body.data).toMatchObject({ status: 'archived' });
    expect(archive.body.data.archived_at).toBeTruthy();
    expect(ctx.bridge.issues.has(remoteId)).toBe(true);
    expect(ctx.bridge.createCalls).toBe(1);
    const sourceAfterArchive = (await call('GET', '/api/tasks?scope=all&limit=100')).body.data as Array<
      Record<string, unknown>
    >;
    expect(sourceAfterArchive.find((task) => task.id === sourceId)).toMatchObject({
      id: sourceId,
      status: 'todo',
    });

    const defaultList = await call('GET', '/api/ai-delegations');
    expect((defaultList.body.data as Array<{ id: string }>).map((item) => item.id)).not.toContain(id);
    const archivedList = await call('GET', '/api/ai-delegations?status=archived');
    expect((archivedList.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(id);
    const includeArchived = await call('GET', '/api/ai-delegations?include_archived=true');
    expect((includeArchived.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(id);
    const summary = await call('GET', '/api/dashboard/today');
    expect(summary.body.data.ai_delegations_summary.total).toBe(0);

    // 归档时选择联动完成源任务
    const source2 = await createTask('联动完成任务', {});
    const second = await createDelegation({
      request_id: 'req-archive-2',
      source_task_id: source2,
      title: '带完成源任务的委派',
    });
    expect(second.status).toBe(201);
    const completeArchive = await call('POST', `/api/ai-delegations/${second.body.data.id}/archive`, {
      complete_source_task: true,
    });
    expect(completeArchive.status).toBe(200);
    const tasksAfterComplete = (await call('GET', '/api/tasks?scope=all&limit=100')).body.data as Array<
      Record<string, unknown>
    >;
    expect(tasksAfterComplete.find((task) => task.id === source2)).toMatchObject({
      status: 'done',
    });
    expect(tasksAfterComplete.find((task) => task.id === source2)?.completed_at).toBeTruthy();

    // 失败可收回给本地，收回后同一源任务可以重新委派
    const source3 = await createTask('失败后可收回', {});
    ctx.bridge.offline = true;
    const failed = await createDelegation({
      request_id: 'req-return-1',
      source_task_id: source3,
      title: '离线失败的委派',
    });
    ctx.bridge.offline = false;
    expect(failed.body.data.status).toBe('failed');
    const returned = await call('POST', `/api/ai-delegations/${failed.body.data.id}/return`);
    expect(returned.status).toBe(200);
    expect(returned.body.data.returned_to_self_at).toBeTruthy();
    const retryReturned = await call('POST', `/api/ai-delegations/${failed.body.data.id}/retry`);
    expect(retryReturned.status).toBe(409);
    const replacement = await createDelegation({
      request_id: 'req-return-2',
      source_task_id: source3,
      title: '重新委派',
    });
    expect(replacement.status).toBe(201);
    const activeReturn = await call('POST', `/api/ai-delegations/${replacement.body.data.id}/return`);
    expect(activeReturn.status).toBe(409);
  });

  it('首页按需要我处理→待验收→执行中排序并汇总计数', async () => {
    const needs = await createDelegation({ request_id: 'req-dash-1', title: '需要我处理' });
    const pending = await createDelegation({ request_id: 'req-dash-2', title: '待验收' });
    const running = await createDelegation({ request_id: 'req-dash-3', title: '执行中' });
    const needsId = needs.body.data.id as string;
    const pendingId = pending.body.data.id as string;
    const runningId = running.body.data.id as string;
    ctx.bridge.updateRemote(needs.body.data.remote_issue_id as string, { status: 'blocked' });
    ctx.bridge.addRemoteComment(needs.body.data.remote_issue_id as string, '等待确认范围');
    ctx.bridge.updateRemote(pending.body.data.remote_issue_id as string, { status: 'done' });
    ctx.bridge.addRemoteComment(pending.body.data.remote_issue_id as string, '已交付结果');
    ctx.bridge.updateRemote(running.body.data.remote_issue_id as string, { status: 'in_progress' });
    const synced = await call('POST', '/api/ai-delegations/sync', {});
    expect(synced.status).toBe(200);

    const dashboard = await call('GET', '/api/dashboard/today');
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.ai_delegations.map((item: { id: string }) => item.id)).toEqual([
      needsId,
      pendingId,
      runningId,
    ]);
    expect(dashboard.body.data.ai_delegations_summary).toMatchObject({
      needs_user: 1,
      pending_acceptance: 1,
      running: 1,
      awaiting_pickup: 0,
      failed: 0,
      cancelled: 0,
      total: 3,
    });
    expect(typeof dashboard.body.data.daily_plan.remaining_minutes).toBe('number');
  });

  it('并发归档期间在途同步不覆写已归档状态，计数、列表与首页口径一致', async () => {
    const first = await createDelegation({ request_id: 'req-race-1', title: '并发归档 1' });
    const second = await createDelegation({ request_id: 'req-race-2', title: '并发归档 2' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstId = first.body.data.id as string;
    const secondId = second.body.data.id as string;
    ctx.bridge.updateRemote(first.body.data.remote_issue_id as string, { status: 'done', statusCategory: 'done' });
    ctx.bridge.updateRemote(second.body.data.remote_issue_id as string, { status: 'done', statusCategory: 'done' });
    await call('POST', '/api/ai-delegations/sync', {});
    const pendingBefore = await call('GET', '/api/ai-delegations?status=pending_acceptance');
    expect((pendingBefore.body.data as Array<{ id: string }>).map((item) => item.id).sort()).toEqual(
      [firstId, secondId].sort(),
    );

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let hookCalls = 0;
    ctx.bridge.getIssueHook = async () => {
      hookCalls += 1;
      if (hookCalls === 1) {
        entered();
        await gate;
      }
    };

    const syncPromise = call('POST', '/api/ai-delegations/sync', {});
    await enteredPromise;
    const archiveFirst = await call('POST', `/api/ai-delegations/${firstId}/archive`, {});
    const archiveSecond = await call('POST', `/api/ai-delegations/${secondId}/archive`, {});
    expect(archiveFirst.status).toBe(200);
    expect(archiveSecond.status).toBe(200);
    release();
    const synced = await syncPromise;
    ctx.bridge.getIssueHook = undefined;
    expect(synced.status).toBe(200);
    expect(synced.body.data).toMatchObject({ synced: 0, changed: 0, skipped: 2 });

    const pending = await call('GET', '/api/ai-delegations?status=pending_acceptance');
    expect(pending.body.data).toEqual([]);
    expect(pending.body.meta.total).toBe(0);
    expect(pending.body.meta.counts).toMatchObject({ pending_acceptance: 0, archived: 2 });

    const active = await call('GET', '/api/ai-delegations');
    expect(active.body.data).toEqual([]);
    expect(active.body.meta.counts).toMatchObject({ pending_acceptance: 0, archived: 2 });

    const archivedList = await call('GET', '/api/ai-delegations?status=archived&include_archived=true');
    expect((archivedList.body.data as Array<{ id: string }>).map((item) => item.id).sort()).toEqual(
      [firstId, secondId].sort(),
    );
    expect(archivedList.body.meta.total).toBe(2);
    expect(archivedList.body.meta.counts.archived).toBe(2);

    const dashboard = await call('GET', '/api/dashboard/today');
    expect(dashboard.body.data.ai_delegations).toEqual([]);
    expect(dashboard.body.data.ai_delegations_summary).toMatchObject({
      pending_acceptance: 0,
      awaiting_pickup: 0,
      running: 0,
      failed: 0,
      cancelled: 0,
      total: 0,
    });

    const rows = await ctx.db
      .prepare<{ id: string; status: string; archived_at: string | null }>(
        'SELECT id, status, archived_at FROM ai_delegations WHERE id IN (?, ?)',
      )
      .all(firstId, secondId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.status).toBe('archived');
      expect(row.archived_at).toBeTruthy();
    }
  });

  it('并发归档期间远端 403/404 不把已归档记录置为不可访问，归档列表与详情仍可见', async () => {
    const scenarios = ['403', '404'] as const;
    for (const [index, code] of scenarios.entries()) {
      const created = await createDelegation({
        request_id: `req-race-denied-${code}`,
        title: `并发归档-${code}`,
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      const remoteId = created.body.data.remote_issue_id as string;
      if (code === '403') {
        ctx.bridge.deniedIssueIds.add(remoteId);
      } else {
        ctx.bridge.issues.delete(remoteId);
      }

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      ctx.bridge.getIssueHook = async () => {
        entered();
        await gate;
      };

      const syncPromise = call('POST', '/api/ai-delegations/sync', { ids: [id] });
      await enteredPromise;
      const archived = await call('POST', `/api/ai-delegations/${id}/archive`, {});
      expect(archived.status).toBe(200);
      release();
      const synced = await syncPromise;
      ctx.bridge.getIssueHook = undefined;

      expect(synced.status).toBe(200);
      expect(synced.body.data).toMatchObject({ synced: 0, changed: 0, skipped: 1, offline: false, errors: [] });
      const row = await ctx.db
        .prepare<{ status: string; archived_at: string | null; accessible: number; last_sync_error: string | null }>(
          'SELECT status, archived_at, accessible, last_sync_error FROM ai_delegations WHERE id = ?',
        )
        .get(id);
      expect(row).toMatchObject({ status: 'archived', accessible: 1, last_sync_error: null });
      expect(row?.archived_at).toBeTruthy();

      const detail = await call('GET', `/api/ai-delegations/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        status: 'archived',
        accessible: true,
        last_sync_error: null,
      });

      const archivedList = await call('GET', '/api/ai-delegations?status=archived&include_archived=true');
      expect((archivedList.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(id);
      expect(archivedList.body.meta.counts).toMatchObject({ archived: index + 1, awaiting_pickup: 0 });
    }
  });

  it('并发归档期间远端 502/500 不向已归档记录写入同步错误，也不误报离线', async () => {
    const scenarios = [
      {
        name: 'getIssue-502',
        install: (signal: { entered: () => void; gate: Promise<void> }) => {
          ctx.bridge.getIssueHook = async () => {
            signal.entered();
            await signal.gate;
            throw new BridgeRequestError('Bad Gateway (502)', 502);
          };
        },
        cleanup: () => {
          ctx.bridge.getIssueHook = undefined;
        },
      },
      {
        name: 'listComments-500',
        install: (signal: { entered: () => void; gate: Promise<void> }) => {
          ctx.bridge.listCommentsHook = async () => {
            signal.entered();
            await signal.gate;
            throw new BridgeRequestError('Comments API 500', 500);
          };
        },
        cleanup: () => {
          ctx.bridge.listCommentsHook = undefined;
        },
      },
    ];

    for (const [index, scenario] of scenarios.entries()) {
      const created = await createDelegation({
        request_id: `req-race-offline-${scenario.name}`,
        title: `并发归档-${scenario.name}`,
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      scenario.install({ entered, gate });

      const syncPromise = call('POST', '/api/ai-delegations/sync', { ids: [id] });
      await enteredPromise;
      const archived = await call('POST', `/api/ai-delegations/${id}/archive`, {});
      expect(archived.status).toBe(200);
      release();
      const synced = await syncPromise;
      scenario.cleanup();

      expect(synced.status).toBe(200);
      expect(synced.body.data).toMatchObject({ synced: 0, changed: 0, skipped: 1, offline: false, errors: [] });
      const row = await ctx.db
        .prepare<{ status: string; archived_at: string | null; accessible: number; last_sync_error: string | null }>(
          'SELECT status, archived_at, accessible, last_sync_error FROM ai_delegations WHERE id = ?',
        )
        .get(id);
      expect(row).toMatchObject({ status: 'archived', accessible: 1, last_sync_error: null });
      expect(row?.archived_at).toBeTruthy();

      const detail = await call('GET', `/api/ai-delegations/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        status: 'archived',
        accessible: true,
        last_sync_error: null,
      });

      const archivedList = await call('GET', '/api/ai-delegations?status=archived&include_archived=true');
      expect((archivedList.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(id);
      expect(archivedList.body.meta.counts).toMatchObject({ archived: index + 1, awaiting_pickup: 0 });
    }
  });

  it('archived_at 非空的脏数据只计入已归档，列表/计数/首页不出现幽灵待验收', async () => {
    const created = await createDelegation({ request_id: 'req-dirty-1', title: '脏数据委派' });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    ctx.bridge.updateRemote(created.body.data.remote_issue_id as string, { status: 'done', statusCategory: 'done' });
    await call('POST', '/api/ai-delegations/sync', {});
    await ctx.db
      .prepare("UPDATE ai_delegations SET status = 'pending_acceptance', archived_at = ? WHERE id = ?")
      .run('2026-12-27T14:26:16.740Z', id);

    const pending = await call('GET', '/api/ai-delegations?status=pending_acceptance');
    expect(pending.body.data).toEqual([]);
    expect(pending.body.meta.total).toBe(0);
    expect(pending.body.meta.counts).toMatchObject({ pending_acceptance: 0, archived: 1 });

    const active = await call('GET', '/api/ai-delegations');
    expect(active.body.data).toEqual([]);
    expect(active.body.meta.counts).toMatchObject({ pending_acceptance: 0, archived: 1 });

    const archived = await call('GET', '/api/ai-delegations?status=archived&include_archived=true');
    expect((archived.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(id);
    expect(archived.body.meta.counts.archived).toBe(1);

    const dashboard = await call('GET', '/api/dashboard/today');
    expect(dashboard.body.data.ai_delegations).toEqual([]);
    expect(dashboard.body.data.ai_delegations_summary).toMatchObject({ pending_acceptance: 0, total: 0 });
  });

  it('迁移 v12 将 archived_at 非空但状态被覆写回活跃的脏数据修正为 archived', async () => {
    const upgradeDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-migration-'));
    const dbPath = path.join(upgradeDir, 'dashboard.db');
    const at = '2026-12-27T14:26:16.740Z';
    try {
      const legacyDb = createSqliteDb(dbPath);
      await runMigrations(legacyDb, 11);
      const insert = legacyDb.prepare(
        `INSERT INTO ai_delegations (id, request_id, title, status, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      await insert.run('dirty-1', 'req-dirty-migration', '被覆写的归档委派', 'pending_acceptance', at, at, at);
      await insert.run('clean-1', 'req-clean-migration', '正常活跃委派', 'running', null, at, at);
      await legacyDb.close();

      const upgraded = await openDb(dbPath);
      try {
        const rows = await upgraded
          .prepare<{ id: string; status: string }>("SELECT id, status FROM ai_delegations WHERE id IN ('dirty-1', 'clean-1')")
          .all();
        const byId = new Map(rows.map((row) => [row.id, row.status]));
        expect(byId.get('dirty-1')).toBe('archived');
        expect(byId.get('clean-1')).toBe('running');
      } finally {
        await upgraded.close();
      }
    } finally {
      rmSync(upgradeDir, { recursive: true, force: true });
    }
  });

  it('历史提需求按原工单 ID 幂等并入 AI 任务中心，保留状态/附件/权限且不新建远端工单', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const insertRequest = ctx.db.prepare(
      `INSERT INTO feature_requests
         (id, title, description, status, issue_id, issue_identifier, error, attempts, created_at, updated_at, claimed_at)
       VALUES (@id, @title, @description, @status, @issue_id, @issue_identifier, @error, @attempts, @created_at, @updated_at, @claimed_at)`,
    );
    const insertLegacyAttachment = ctx.db.prepare(
      `INSERT INTO feature_request_attachments
         (id, request_id, filename, mime_type, size, sort_order, created_at, data)
       VALUES (@id, @request_id, @filename, @mime_type, @size, @sort_order, @created_at, @data)`,
    );

    await insertRequest.run({
      id: 'legacy-claimed',
      title: '历史已领取需求',
      description: '整理历史资料',
      status: 'claimed',
      issue_id: 'remote-legacy-1',
      issue_identifier: 'ARI-900',
      error: null,
      attempts: 1,
      created_at: at,
      updated_at: at,
      claimed_at: at,
    });
    await insertLegacyAttachment.run({
      id: 'legacy-att-1',
      request_id: 'legacy-claimed',
      filename: '截图.png',
      mime_type: 'image/png',
      size: TINY_PNG.length,
      sort_order: 0,
      created_at: at,
      data: TINY_PNG,
    });

    await insertRequest.run({
      id: 'legacy-claimed-no-issue',
      title: '缺少工单信息的历史需求',
      description: '',
      status: 'claimed',
      issue_id: null,
      issue_identifier: null,
      error: null,
      attempts: 1,
      created_at: at,
      updated_at: at,
      claimed_at: at,
    });
    await insertRequest.run({
      id: 'legacy-failed',
      title: '历史失败需求',
      description: '',
      status: 'failed',
      issue_id: null,
      issue_identifier: null,
      error: '旧提交超时',
      attempts: 2,
      created_at: at,
      updated_at: at,
      claimed_at: null,
    });
    await insertRequest.run({
      id: 'legacy-pending',
      title: '历史待领取需求',
      description: '',
      status: 'pending',
      issue_id: null,
      issue_identifier: null,
      error: null,
      attempts: 0,
      created_at: at,
      updated_at: at,
      claimed_at: null,
    });

    // 历史附件只存在于旧磁盘目录（data 列为空）
    await insertRequest.run({
      id: 'legacy-disk',
      title: '磁盘附件历史需求',
      description: '',
      status: 'claimed',
      issue_id: 'remote-legacy-disk',
      issue_identifier: 'ARI-901',
      error: null,
      attempts: 1,
      created_at: at,
      updated_at: at,
      claimed_at: at,
    });
    await insertLegacyAttachment.run({
      id: 'legacy-att-disk',
      request_id: 'legacy-disk',
      filename: '旧图.png',
      mime_type: 'image/png',
      size: TINY_PNG.length,
      sort_order: 0,
      created_at: at,
      data: null,
    });
    const legacyDir = path.join(ctx.dataDir, 'attachments', 'feature-requests', 'legacy-disk');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(path.join(legacyDir, 'legacy-att-disk.png'), TINY_PNG);

    // 已存在同 ID 委派：保留原状态与不可见权限，已有附件不被历史附件覆盖
    await ctx.db
      .prepare(
        `INSERT INTO ai_delegations
           (id, request_id, title, description, expected_deliverable, status, result_refs, attempts, accessible, created_at, updated_at)
         VALUES (?, ?, ?, '', '已有交付物', 'running', '[]', 1, 0, ?, ?)`,
      )
      .run('legacy-existing', 'legacy-existing', '已有委派', at, at);
    await ctx.db
      .prepare(
        `INSERT INTO ai_delegation_attachments
           (id, delegation_id, filename, mime_type, size, sort_order, created_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('legacy-att-existing', 'legacy-existing', '已有附件.png', 'image/png', TINY_PNG.length, 0, at, TINY_PNG);
    await insertRequest.run({
      id: 'legacy-existing',
      title: '重复历史需求',
      description: '',
      status: 'claimed',
      issue_id: null,
      issue_identifier: null,
      error: null,
      attempts: 1,
      created_at: at,
      updated_at: at,
      claimed_at: at,
    });
    await insertLegacyAttachment.run({
      id: 'legacy-att-existing',
      request_id: 'legacy-existing',
      filename: '旧版附件.png',
      mime_type: 'image/png',
      size: TINY_PNG.length,
      sort_order: 0,
      created_at: at,
      data: TINY_PNG,
    });

    // 已存在相同远端工单 ID 的委派：按远端工单去重，附件补挂到已有委派
    await ctx.db
      .prepare(
        `INSERT INTO ai_delegations
           (id, request_id, title, description, expected_deliverable, status, remote_issue_id, remote_issue_identifier,
            result_refs, attempts, accessible, created_at, updated_at)
         VALUES (?, ?, ?, '', '已有结果', 'pending_acceptance', ?, ?, '[]', 1, 1, ?, ?)`,
      )
      .run('existing-by-issue', 'existing-by-issue', '已有远端工单委派', 'remote-dedupe-issue', 'ARI-777', at, at);
    await insertRequest.run({
      id: 'legacy-by-issue',
      title: '历史同工单需求',
      description: '',
      status: 'claimed',
      issue_id: 'remote-dedupe-issue',
      issue_identifier: 'ARI-777',
      error: null,
      attempts: 1,
      created_at: at,
      updated_at: at,
      claimed_at: at,
    });
    await insertLegacyAttachment.run({
      id: 'legacy-att-dedupe',
      request_id: 'legacy-by-issue',
      filename: '同工单.png',
      mime_type: 'image/png',
      size: TINY_PNG.length,
      sort_order: 0,
      created_at: at,
      data: TINY_PNG,
    });

    const firstSync = await call('POST', '/api/ai-delegations/sync', { ids: ['legacy-failed'] });
    expect(firstSync.status).toBe(200);
    expect(ctx.bridge.createCalls).toBe(0);
    expect(ctx.bridge.issues.size).toBe(0);

    const list = await call('GET', '/api/ai-delegations?limit=100');
    expect(list.status).toBe(200);
    const items = new Map<string, Record<string, any>>(
      (list.body.data as Array<Record<string, any>>).map((item) => [item.id as string, item]),
    );
    expect(list.body.meta.total).toBe(6);

    const claimed = items.get('legacy-claimed')!;
    expect(claimed).toMatchObject({
      request_id: 'legacy-claimed',
      status: 'awaiting_pickup',
      remote_issue_id: 'remote-legacy-1',
      remote_issue_identifier: 'ARI-900',
      error: null,
      attempts: 1,
      accessible: true,
      dispatched_at: at,
      created_at: at,
      updated_at: at,
    });
    expect(claimed.expected_deliverable).toBeTruthy();
    expect(claimed.attachments).toEqual([
      {
        id: 'legacy-att-1',
        filename: '截图.png',
        mime_type: 'image/png',
        size: TINY_PNG.length,
        url: '/api/ai-delegations/legacy-claimed/attachments/legacy-att-1',
      },
    ]);

    expect(items.get('legacy-claimed-no-issue')).toMatchObject({
      status: 'failed',
      remote_issue_id: null,
      error: '历史提需求记录缺少远端工单信息',
      attempts: 1,
    });
    expect(items.get('legacy-failed')).toMatchObject({
      status: 'failed',
      error: '旧提交超时',
      attempts: 2,
    });
    expect(items.get('legacy-pending')).toMatchObject({
      status: 'failed',
      error: '历史提需求记录未完成领取',
      attempts: 0,
    });

    // 已有委派保持原状态与权限，附件不被覆盖
    const existingRow = (await ctx.db
      .prepare('SELECT id, title, status, accessible FROM ai_delegations WHERE id = ?')
      .get('legacy-existing')) as { id: string; title: string; status: string; accessible: number };
    expect(existingRow).toMatchObject({ title: '已有委派', status: 'running', accessible: 0 });
    const existingAttachments = (await ctx.db
      .prepare('SELECT id, filename FROM ai_delegation_attachments WHERE delegation_id = ?')
      .all('legacy-existing')) as Array<{ id: string; filename: string }>;
    expect(existingAttachments).toEqual([{ id: 'legacy-att-existing', filename: '已有附件.png' }]);

    // 同远端工单去重：不新增委派，附件补挂到已有委派
    const dedupedRow = await ctx.db
      .prepare('SELECT id FROM ai_delegations WHERE id = ? OR request_id = ?')
      .get('legacy-by-issue', 'legacy-by-issue');
    expect(dedupedRow).toBeUndefined();
    const existingByIssue = await call('GET', '/api/ai-delegations/existing-by-issue');
    expect(existingByIssue.status).toBe(200);
    expect(existingByIssue.body.data).toMatchObject({ status: 'pending_acceptance', accessible: true });
    expect(existingByIssue.body.data.attachments).toEqual([
      {
        id: 'legacy-att-dedupe',
        filename: '同工单.png',
        mime_type: 'image/png',
        size: TINY_PNG.length,
        url: '/api/ai-delegations/existing-by-issue/attachments/legacy-att-dedupe',
      },
    ]);

    // 附件内容回传：新目录、旧磁盘回退、不可见委派返回 404
    const direct = await ctx.app.inject({
      method: 'GET',
      url: '/api/ai-delegations/legacy-claimed/attachments/legacy-att-1',
    });
    expect(direct.statusCode).toBe(200);
    expect(direct.headers['content-type']).toBe('image/png');
    expect(direct.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(direct.rawPayload, TINY_PNG)).toBe(0);

    const diskFallback = await ctx.app.inject({
      method: 'GET',
      url: '/api/ai-delegations/legacy-disk/attachments/legacy-att-disk',
    });
    expect(diskFallback.statusCode).toBe(200);
    expect(diskFallback.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(diskFallback.rawPayload, TINY_PNG)).toBe(0);

    const hidden = await ctx.app.inject({
      method: 'GET',
      url: '/api/ai-delegations/legacy-existing/attachments/legacy-att-existing',
    });
    expect(hidden.statusCode).toBe(404);

    // 重复同步幂等：不新增委派/附件，不新建远端工单
    const countDelegations = async () =>
      Number(((await ctx.db.prepare('SELECT COUNT(*) AS total FROM ai_delegations').get()) as { total: number }).total);
    const countAttachments = async () =>
      Number(
        ((await ctx.db.prepare('SELECT COUNT(*) AS total FROM ai_delegation_attachments').get()) as { total: number }).total,
      );
    const delegationsBefore = await countDelegations();
    const attachmentsBefore = await countAttachments();
    const secondSync = await call('POST', '/api/ai-delegations/sync', { ids: ['legacy-failed'] });
    expect(secondSync.status).toBe(200);
    expect(await countDelegations()).toBe(delegationsBefore);
    expect(await countAttachments()).toBe(attachmentsBefore);
    expect(ctx.bridge.createCalls).toBe(0);
    expect(ctx.bridge.issues.size).toBe(0);
  });

  it('AI 委派支持图片上传、响应引用、失败保留与重试重传，非法图片被拦截', async () => {
    const pngBase64 = TINY_PNG.toString('base64');
    const created = await createDelegation({
      request_id: 'req-img-1',
      title: '带图委派',
      attachments: [{ filename: '截图.png', mime_type: 'image/png', data_base64: pngBase64 }],
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const attachments = created.body.data.attachments as Array<{
      id: string;
      filename: string;
      mime_type: string;
      size: number;
      url: string;
    }>;
    expect(attachments).toHaveLength(1);
    const attachment = attachments[0]!;
    expect(attachment).toMatchObject({
      filename: '截图.png',
      mime_type: 'image/png',
      size: TINY_PNG.length,
      url: `/api/ai-delegations/${id}/attachments/${attachment.id}`,
    });

    expect(ctx.bridge.createCalls).toBe(1);
    const sentAttachments = ctx.bridge.createInputs[0]!.attachments;
    expect(sentAttachments).toHaveLength(1);
    expect(sentAttachments![0]).toMatchObject({ filename: '截图.png', mimeType: 'image/png' });
    expect(Buffer.compare(sentAttachments![0]!.bytes, TINY_PNG)).toBe(0);

    const raw = await ctx.app.inject({ method: 'GET', url: attachment.url });
    expect(raw.statusCode).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(raw.rawPayload, TINY_PNG)).toBe(0);

    const detail = await call('GET', `/api/ai-delegations/${id}`);
    expect(detail.body.data.attachments).toEqual(attachments);
    const list = await call('GET', '/api/ai-delegations');
    const listed = (list.body.data as Array<{ id: string; attachments: unknown[] }>).find((item) => item.id === id);
    expect(listed?.attachments).toEqual(attachments);
    const dashboard = await call('GET', '/api/dashboard/today');
    const dashItem = (
      dashboard.body.data.ai_delegations as Array<{ id: string; attachments: unknown[] }>
    ).find((item) => item.id === id);
    expect(dashItem?.attachments).toEqual(attachments);

    // 重复 request_id 返回已有委派与原有附件，不追加新附件、不重复提交
    const duplicate = await createDelegation({
      request_id: 'req-img-1',
      title: '重复提交',
      attachments: [{ filename: '另一张.png', mime_type: 'image/png', data_base64: pngBase64 }],
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.meta.created).toBe(false);
    expect(duplicate.body.data.id).toBe(id);
    expect(duplicate.body.data.attachments).toEqual(attachments);
    expect(ctx.bridge.createCalls).toBe(1);

    const badBase64 = await createDelegation({
      request_id: 'req-img-bad',
      title: '非法 base64',
      attachments: [{ filename: '坏图.png', mime_type: 'image/png', data_base64: 'not@@base64' }],
    });
    expect(badBase64.status).toBe(400);
    expect(badBase64.body.error.message).toContain('Base64');

    const wrongMagic = await createDelegation({
      request_id: 'req-img-magic',
      title: '类型不符',
      attachments: [
        { filename: '假图.png', mime_type: 'image/png', data_base64: Buffer.from('hello world').toString('base64') },
      ],
    });
    expect(wrongMagic.status).toBe(400);
    expect(wrongMagic.body.error.message).toContain('不一致');

    const tooMany = await createDelegation({
      request_id: 'req-img-many',
      title: '超数量',
      attachments: Array.from({ length: 6 }, (_, index) => ({
        filename: `图${index + 1}.png`,
        mime_type: 'image/png',
        data_base64: pngBase64,
      })),
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(tooMany.body.error.details)).toContain('最多支持附带 5 张图片');

    const oversize = await createDelegation({
      request_id: 'req-img-big',
      title: '超大图',
      attachments: [
        {
          filename: '大图.png',
          mime_type: 'image/png',
          data_base64: Buffer.alloc(5 * 1024 * 1024 + 1, 0x89).toString('base64'),
        },
      ],
    });
    expect(oversize.status).toBe(400);
    expect(oversize.body.error.message).toContain('5MB');
    expect(ctx.bridge.createCalls).toBe(1);

    // 提交失败保留本地图片，恢复后重试重新携带附件且只创建一次远端工单
    ctx.bridge.offline = true;
    const failed = await createDelegation({
      request_id: 'req-img-offline',
      title: '离线带图提交',
      attachments: [{ filename: '离线图.png', mime_type: 'image/png', data_base64: pngBase64 }],
    });
    expect(failed.status).toBe(201);
    expect(failed.body.data.status).toBe('failed');
    expect(failed.body.data.error).toContain('桥接不可用');
    expect(failed.body.data.attachments).toHaveLength(1);
    const failedId = failed.body.data.id as string;
    expect(ctx.bridge.createCalls).toBe(1);
    ctx.bridge.offline = false;

    const retried = await call('POST', `/api/ai-delegations/${failedId}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data).toMatchObject({ status: 'awaiting_pickup', attempts: 2 });
    expect(retried.body.data.attachments).toHaveLength(1);
    expect(ctx.bridge.createCalls).toBe(2);
    const retryAttachments = ctx.bridge.createInputs[1]!.attachments;
    expect(retryAttachments).toHaveLength(1);
    expect(Buffer.compare(retryAttachments![0]!.bytes, TINY_PNG)).toBe(0);

    // 存在 AI 委派及附件时，导入覆盖模式必须返回 409 拒绝并保留全部附件原件；改用 merge 成功后依然保留
    const beforeCount = Number(
      (
        (await ctx.db
          .prepare('SELECT COUNT(*) AS total FROM ai_delegation_attachments')
          .get()) as { total: number }
      ).total,
    );
    expect(beforeCount).toBe(2);

    const exported = await call('GET', '/api/export');
    expect(exported.status).toBe(200);

    const rejected = await call('POST', '/api/import?mode=replace', exported.body);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('CONFLICT');
    expect(rejected.body.error.message).toContain('AI 委派附件');
    expect(rejected.body.error.details.tables).toContain('AI 委派附件');

    const afterReplaceCount = Number(
      (
        (await ctx.db
          .prepare('SELECT COUNT(*) AS total FROM ai_delegation_attachments')
          .get()) as { total: number }
      ).total,
    );
    expect(afterReplaceCount).toBe(beforeCount);
    const afterReplaceRaw = await ctx.app.inject({ method: 'GET', url: attachment.url });
    expect(afterReplaceRaw.statusCode).toBe(200);
    expect(Buffer.compare(afterReplaceRaw.rawPayload, TINY_PNG)).toBe(0);

    const merged = await call('POST', '/api/import?mode=merge', exported.body);
    expect(merged.status).toBe(200);
    const afterMergeCount = Number(
      (
        (await ctx.db
          .prepare('SELECT COUNT(*) AS total FROM ai_delegation_attachments')
          .get()) as { total: number }
      ).total,
    );
    expect(afterMergeCount).toBe(beforeCount);
    const afterMergeRaw = await ctx.app.inject({ method: 'GET', url: attachment.url });
    expect(afterMergeRaw.statusCode).toBe(200);
    expect(Buffer.compare(afterMergeRaw.rawPayload, TINY_PNG)).toBe(0);
  });

  it('迁移前的历史工单标记也能在重试时完成对账，不重复创建远端工单', async () => {
    const at = '2026-12-03T08:00:00.000Z';
    const legacyId = 'legacy-marker-delegation';
    await ctx.db
      .prepare(
        `INSERT INTO ai_delegations
           (id, request_id, title, description, expected_deliverable, status, result_refs, error, attempts, accessible, created_at, updated_at)
         VALUES (?, ?, ?, '', '交付结果', 'failed', '[]', '上次提交超时', 1, 1, ?, ?)`,
      )
      .run(legacyId, legacyId, '历史标记对账', at, at);
    ctx.bridge.issues.set('remote-legacy-marker', {
      id: 'remote-legacy-marker',
      identifier: 'ARI-950',
      title: '历史标记对账',
      description: `历史需求\n\n${legacyFeatureRequestMarker(legacyId)}`,
      status: 'todo',
      statusCategory: 'todo',
      updatedAt: '2026-12-04T00:00:00.000Z',
      projectId: 'proj-main',
      assigneeId: 'mika',
      assigneeType: 'agent',
      url: 'https://multica.test/ws/issues/ARI-950',
    });

    const retried = await call('POST', `/api/ai-delegations/${legacyId}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data).toMatchObject({
      status: 'awaiting_pickup',
      remote_issue_id: 'remote-legacy-marker',
      remote_issue_identifier: 'ARI-950',
      error: null,
      attempts: 1,
    });
    expect(ctx.bridge.createCalls).toBe(0);
    expect(ctx.bridge.issues.size).toBe(1);
  });

  it('真实桥接配置（defaultAssigneeType 为空）下历史失败提需求重试可解析执行人类型并携带附件', async () => {
    const at = '2026-12-05T09:00:00.000Z';
    const legacyId = 'legacy-retry-config';
    await ctx.db
      .prepare(
        `INSERT INTO feature_requests
           (id, title, description, status, issue_id, issue_identifier, error, attempts, created_at, updated_at, claimed_at)
         VALUES (?, ?, ?, 'failed', NULL, NULL, '历史提交时 Multica 不可达', 2, ?, ?, NULL)`,
      )
      .run(legacyId, '历史失败带图需求', '请补充说明', at, at);
    await ctx.db
      .prepare(
        `INSERT INTO feature_request_attachments
           (id, request_id, filename, mime_type, size, sort_order, created_at, data)
         VALUES (?, ?, ?, 'image/png', ?, 0, ?, ?)`,
      )
      .run('legacy-retry-att', legacyId, '历史截图.png', TINY_PNG.length, at, TINY_PNG);

    const migrated = await call('POST', '/api/ai-delegations/sync', { ids: [legacyId] });
    expect(migrated.status).toBe(200);
    expect(ctx.bridge.createCalls).toBe(0);
    const migratedDetail = await call('GET', `/api/ai-delegations/${legacyId}`);
    expect(migratedDetail.body.data).toMatchObject({
      status: 'failed',
      error: '历史提交时 Multica 不可达',
      attempts: 2,
      project_id: null,
      assignee_id: null,
      assignee_type: null,
    });
    expect(migratedDetail.body.data.attachments).toHaveLength(1);

    // 与真实 Api/Cli 桥接一致：默认项目与默认执行人已配置，但 defaultAssigneeType 恒为 null
    ctx.bridge.defaultAssigneeId = 'mika';

    const retried = await call('POST', `/api/ai-delegations/${legacyId}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data).toMatchObject({
      status: 'awaiting_pickup',
      project_id: 'proj-main',
      assignee_id: 'mika',
      assignee_type: 'agent',
      error: null,
      attempts: 3,
      accessible: true,
    });
    expect(retried.body.data.remote_issue_id).toBeTruthy();
    expect(retried.body.data.attachments).toHaveLength(1);
    expect(ctx.bridge.createCalls).toBe(1);
    expect(ctx.bridge.issues.size).toBe(1);
    const sent = ctx.bridge.createInputs[0]!;
    expect(sent).toMatchObject({ projectId: 'proj-main', assigneeId: 'mika', assigneeType: 'agent' });
    expect(sent.attachments).toHaveLength(1);
    expect(sent.attachments![0]).toMatchObject({ filename: '历史截图.png', mimeType: 'image/png' });
    expect(Buffer.compare(sent.attachments![0]!.bytes, TINY_PNG)).toBe(0);
    expect([...ctx.bridge.issues.values()][0]!.description).toContain(delegationMarker(legacyId));
  });
});

describe('导出与导入保留 v1.1 字段', () => {
  it('往返保留预估时长、取消标记、日程任务关联与专注区间，旧备份缺字段可导入', async () => {
    const taskId = await createTask('带预估的任务', { estimated_minutes: 45 });
    const cancelledId = await createTask('已取消任务', { status: 'cancelled' });
    const event = await call('POST', '/api/events', {
      title: '关联日程',
      date: '2026-12-24',
      start_time: '09:00',
      end_time: '10:00',
      task_id: taskId,
    });
    expect(event.status).toBe(201);
    const focus = await call('POST', '/api/focus-sessions', {
      task_id: taskId,
      mode: 'focus',
      planned_minutes: 25,
      actual_minutes: 25,
      status: 'completed',
      started_at: localIso('2026-12-24', '09:00'),
      ended_at: localIso('2026-12-24', '09:25'),
      intervals: [{ start_at: localIso('2026-12-24', '09:00'), end_at: localIso('2026-12-24', '09:25') }],
    });
    expect(focus.status).toBe(201);

    const exported = await call('GET', '/api/export');
    expect(exported.status).toBe(200);
    const exportedTasks = exported.body.data.tasks as Array<Record<string, unknown>>;
    expect(exportedTasks.find((task) => task.id === taskId)?.estimated_minutes).toBe(45);
    expect(exportedTasks.find((task) => task.id === cancelledId)?.cancelled_at).toBeTruthy();
    expect((exported.body.data.events as Array<Record<string, unknown>>)[0]?.task_id).toBe(taskId);
    expect((exported.body.data.focus_sessions as Array<Record<string, unknown>>)[0]?.intervals).toHaveLength(1);

    const imported = await call('POST', '/api/import?mode=replace', exported.body);
    expect(imported.status).toBe(200);
    const tasks = (await call('GET', '/api/tasks?scope=all&limit=100')).body.data as Array<Record<string, unknown>>;
    expect(tasks.find((task) => task.id === taskId)?.estimated_minutes).toBe(45);
    expect(tasks.find((task) => task.id === cancelledId)).toMatchObject({ status: 'cancelled' });
    expect(tasks.find((task) => task.id === cancelledId)?.cancelled_at).toBeTruthy();
    const events = (await call('GET', '/api/events?from=2026-12-24&to=2026-12-24')).body.data as Array<
      Record<string, unknown>
    >;
    expect(events[0]?.task_id).toBe(taskId);
    const sessions = (
      await call('GET', '/api/focus-sessions?from=2026-12-24&to=2026-12-24')
    ).body.data as Array<Record<string, unknown>>;
    expect(sessions[0]?.intervals).toHaveLength(1);

    // 旧版备份缺少 v1.1 字段时按默认值导入
    const legacy = structuredClone(exported.body);
    for (const task of legacy.data.tasks as Array<Record<string, unknown>>) {
      delete task.estimated_minutes;
      delete task.cancelled_at;
    }
    for (const item of legacy.data.events as Array<Record<string, unknown>>) {
      delete item.task_id;
    }
    for (const item of legacy.data.focus_sessions as Array<Record<string, unknown>>) {
      delete item.intervals;
    }
    const legacyImported = await call('POST', '/api/import?mode=replace', legacy);
    expect(legacyImported.status).toBe(200);
    const legacyTasks = (await call('GET', '/api/tasks?scope=all&limit=100')).body.data as Array<
      Record<string, unknown>
    >;
    expect(legacyTasks.find((task) => task.id === taskId)?.estimated_minutes).toBeNull();
    expect(legacyTasks.find((task) => task.id === cancelledId)).toMatchObject({ status: 'cancelled' });
    const legacyEvents = (await call('GET', '/api/events?from=2026-12-24&to=2026-12-24')).body.data as Array<
      Record<string, unknown>
    >;
    expect(legacyEvents[0]?.task_id).toBeNull();
    const legacySessions = (
      await call('GET', '/api/focus-sessions?from=2026-12-24&to=2026-12-24')
    ).body.data as Array<Record<string, unknown>>;
    expect(legacySessions[0]?.intervals).toBeNull();
  });
});
