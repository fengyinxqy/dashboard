import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import type { WeeklyAiChannel } from '../src/services/insights/weekly-report';
import type { MulticaBridge } from '../src/services/multica-bridge';

/** 东八区 2026-03-10（周二）12:00；本周一为 2026-03-09 */
export const V14_NOW_MS = Date.parse('2026-03-10T04:00:00.000Z');
export const V14_TODAY = '2026-03-10';
export const V14_WEEK_START = '2026-03-09';

const dummyBridge = {
  mode: 'cli',
  defaultProjectId: null,
  defaultAssigneeId: null,
  defaultAssigneeType: null,
  issueUrl: () => 'https://multica.test',
  createIssue: async () => {
    throw new Error('bridge 不应被调用');
  },
  findIssueByMarker: async () => null,
  getIssue: async () => {
    throw new Error('bridge 不应被调用');
  },
  listComments: async () => [],
  addComment: async () => {
    throw new Error('bridge 不应被调用');
  },
  listProjects: async () => [],
  listAssignees: async () => [],
} as unknown as MulticaBridge;

export interface V14Env {
  app: FastifyInstance;
  db: Db;
  dataDir: string;
  cleanup(): Promise<void>;
}

export async function createV14Env(options: {
  nowMs?: number;
  weeklyAiChannel?: WeeklyAiChannel | null;
  weeklyAiChannelResolver?: (userId: string) => Promise<WeeklyAiChannel | null>;
} = {}): Promise<V14Env> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-v14-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  const app = buildApp({
    db,
    dataDir,
    dispatcher: null,
    bridge: dummyBridge,
    now: () => options.nowMs ?? V14_NOW_MS,
    ...(options.weeklyAiChannel !== undefined ? { weeklyAiChannel: options.weeklyAiChannel } : {}),
    ...(options.weeklyAiChannelResolver ? { weeklyAiChannelResolver: options.weeklyAiChannelResolver } : {}),
  });
  return {
    app,
    db,
    dataDir,
    async cleanup() {
      await app.close();
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function apiCall(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const text = response.body;
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.statusCode, body };
}

const DEFAULT_CREATED = '2026-03-01T00:00:00.000Z';

export async function seedTask(
  db: Db,
  input: {
    id: string;
    title?: string;
    description?: string;
    status?: 'todo' | 'done';
    priority?: 'low' | 'medium' | 'high';
    due_date?: string | null;
    estimated_minutes?: number | null;
    completed_at?: string | null;
    cancelled_at?: string | null;
    sort_order?: number;
    is_today_focus?: number;
    created_at?: string;
    updated_at?: string;
  },
): Promise<void> {
  const created = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes,
         completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    )
    .run(
      input.id,
      input.title ?? input.id,
      input.description ?? '',
      input.status ?? 'todo',
      input.priority ?? 'medium',
      input.is_today_focus ?? 0,
      input.due_date ?? null,
      input.sort_order ?? 0,
      input.estimated_minutes ?? null,
      input.completed_at ?? null,
      input.cancelled_at ?? null,
      created,
      input.updated_at ?? created,
    );
}

export async function seedEvent(
  db: Db,
  input: {
    id: string;
    title?: string;
    date: string;
    start_time?: string | null;
    end_time?: string | null;
    all_day?: boolean;
    task_id?: string | null;
    color?: string;
    note?: string;
    created_at?: string;
    updated_at?: string;
  },
): Promise<void> {
  const stamp = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO events (id, title, date, start_time, end_time, all_day, color, note, task_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.title ?? input.id,
      input.date,
      input.start_time ?? null,
      input.end_time ?? null,
      input.all_day ? 1 : 0,
      input.color ?? '',
      input.note ?? '',
      input.task_id ?? null,
      stamp,
      input.updated_at ?? stamp,
    );
}

export async function seedGoal(
  db: Db,
  input: {
    id: string;
    title?: string;
    description?: string;
    period_type?: 'year' | 'quarter' | 'month' | 'custom';
    period_start?: string;
    period_end?: string;
    deadline?: string | null;
    priority?: 'low' | 'medium' | 'high';
    status?: 'active' | 'paused' | 'completed' | 'archived';
    progress_mode?: 'task_completion' | 'custom_value';
    custom_value?: number | null;
    custom_target?: number | null;
    custom_unit?: string;
    completed_at?: string | null;
    completed_early?: number;
    paused_at?: string | null;
    archived_at?: string | null;
    created_at?: string;
    updated_at?: string;
  },
): Promise<void> {
  const stamp = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO goals (id, title, description, period_type, period_start, period_end, deadline, priority, status,
         progress_mode, custom_value, custom_target, custom_unit, completed_at, completed_early, paused_at, archived_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.title ?? input.id,
      input.description ?? '',
      input.period_type ?? 'month',
      input.period_start ?? '2026-03-01',
      input.period_end ?? '2026-03-31',
      input.deadline ?? null,
      input.priority ?? 'medium',
      input.status ?? 'active',
      input.progress_mode ?? 'task_completion',
      input.custom_value ?? null,
      input.custom_target ?? null,
      input.custom_unit ?? '',
      input.completed_at ?? null,
      input.completed_early ?? 0,
      input.paused_at ?? null,
      input.archived_at ?? null,
      stamp,
      input.updated_at ?? stamp,
    );
}

export async function seedMilestone(
  db: Db,
  input: {
    id: string;
    goal_id: string;
    title?: string;
    due_date?: string | null;
    status?: 'pending' | 'done';
    sort_order?: number;
    completed_at?: string | null;
    created_at?: string;
    updated_at?: string;
  },
): Promise<void> {
  const stamp = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO goal_milestones (id, goal_id, title, due_date, status, sort_order, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.goal_id,
      input.title ?? input.id,
      input.due_date ?? null,
      input.status ?? 'pending',
      input.sort_order ?? 0,
      input.completed_at ?? null,
      stamp,
      input.updated_at ?? stamp,
    );
}

export async function seedGoalLink(
  db: Db,
  input: { id: string; goal_id: string; target_type: 'task' | 'habit' | 'ai_delegation'; target_id: string },
): Promise<void> {
  await db
    .prepare('INSERT INTO goal_links (id, goal_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(input.id, input.goal_id, input.target_type, input.target_id, DEFAULT_CREATED);
}

export async function seedDependency(
  db: Db,
  input: { task_id: string; depends_on_task_id: string },
): Promise<void> {
  await db
    .prepare('INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)')
    .run(input.task_id, input.depends_on_task_id, DEFAULT_CREATED);
}

export async function seedDailyPlan(
  db: Db,
  input: {
    date: string;
    work_start?: string;
    work_end?: string;
    focus_task_ids?: string[] | null;
    skipped_at?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO daily_plans (date, work_start, work_end, focus_task_ids, skipped_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.date,
      input.work_start ?? '09:00',
      input.work_end ?? '18:00',
      input.focus_task_ids ? JSON.stringify(input.focus_task_ids) : null,
      input.skipped_at ?? null,
      DEFAULT_CREATED,
      DEFAULT_CREATED,
    );
}

export async function seedCarryover(
  db: Db,
  input: {
    id: string;
    date: string;
    task_id: string;
    action: 'move' | 'keep' | 'cancel';
    target_date?: string | null;
    previous_due_date?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO daily_plan_carryovers (id, date, task_id, action, target_date, previous_due_date, task_snapshot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.date,
      input.task_id,
      input.action,
      input.target_date ?? null,
      input.previous_due_date ?? null,
      JSON.stringify({ task_id: input.task_id }),
      DEFAULT_CREATED,
    );
}

export async function seedFocusSession(
  db: Db,
  input: {
    id: string;
    task_id?: string | null;
    mode?: 'focus' | 'break';
    status?: 'completed' | 'abandoned';
    started_at: string;
    ended_at?: string | null;
    actual_minutes?: number | null;
    planned_minutes?: number;
    intervals?: Array<{ start_at: string; end_at: string }> | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO focus_sessions (id, task_id, mode, planned_minutes, actual_minutes, status, started_at, ended_at, created_at, intervals)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.task_id ?? null,
      input.mode ?? 'focus',
      input.planned_minutes ?? 60,
      input.actual_minutes ?? null,
      input.status ?? 'completed',
      input.started_at,
      input.ended_at ?? null,
      input.started_at,
      input.intervals ? JSON.stringify(input.intervals) : null,
    );
}

export async function seedHabit(db: Db, input: { id: string; name?: string; created_at?: string }): Promise<void> {
  const stamp = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO habits (id, name, icon, color, target_days_per_week, archived, sort_order, created_at, updated_at)
       VALUES (?, ?, '', '', 7, 0, 0, ?, ?)`,
    )
    .run(input.id, input.name ?? input.id, stamp, stamp);
}

export async function seedCheckin(db: Db, input: { habit_id: string; date: string }): Promise<void> {
  await db
    .prepare('INSERT INTO habit_checkins (habit_id, date, created_at) VALUES (?, ?, ?)')
    .run(input.habit_id, input.date, `${input.date}T00:00:00.000Z`);
}

export async function seedDelegation(
  db: Db,
  input: {
    id: string;
    source_task_id?: string | null;
    title?: string;
    status?: 'awaiting_pickup' | 'running' | 'needs_user' | 'pending_acceptance' | 'archived' | 'failed' | 'cancelled';
    accessible?: number;
    archived_at?: string | null;
    returned_to_self_at?: string | null;
    created_at?: string;
    updated_at?: string;
  },
): Promise<void> {
  const stamp = input.created_at ?? DEFAULT_CREATED;
  await db
    .prepare(
      `INSERT INTO ai_delegations (id, request_id, source_task_id, title, status, accessible, archived_at, returned_to_self_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      `req-${input.id}`,
      input.source_task_id ?? null,
      input.title ?? input.id,
      input.status ?? 'running',
      input.accessible ?? 1,
      input.archived_at ?? null,
      input.returned_to_self_at ?? null,
      stamp,
      input.updated_at ?? stamp,
    );
}
