import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InsightsAiDelegationsResponse,
  InsightsPeriodQuery,
  InsightsPeriodResponse,
} from '@dashboard/shared';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { getInsightsAiDelegations } from '../src/services/insights/ai-delegations';
import { getInsightsPeriod } from '../src/services/insights/compute';

interface SampleLedger {
  meta: { today: string };
  tables: Record<string, Record<string, unknown>[]>;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ledgerPath = new URL('../../../docs/insights/sample-ledger.json', import.meta.url);

// 固定样例：与 ARIE-40 docs/insights/sample-ledger.json 同一组跨日、重试、跨周、权限失效数据
function loadLedger(mutate?: (ledger: SampleLedger) => void): SampleLedger {
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as SampleLedger;
  mutate?.(ledger);
  return ledger;
}

const TABLE_ORDER = [
  'tasks',
  'events',
  'habits',
  'habit_checkins',
  'focus_sessions',
  'daily_plans',
  'daily_task_snapshots',
  'daily_plan_carryovers',
  'daily_reviews',
  'schedule_suggestions',
  'ai_delegations',
  'ai_delegation_feedback',
];

async function seedLedger(db: Db, ledger: SampleLedger): Promise<void> {
  for (const table of TABLE_ORDER) {
    const rows = ledger.tables[table];
    if (!rows || rows.length === 0) continue;
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map((column) => {
        const value = row[column];
        if (value === undefined || value === null) return null;
        if (typeof value === 'object') return JSON.stringify(value);
        if (typeof value === 'boolean') return value ? 1 : 0;
        return value;
      });
      await db
        .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...values);
    }
  }
}

interface ServiceEnv {
  db: Db;
  dataDir: string;
  today: string;
  cleanup(): Promise<void>;
}

async function setupService(mutate?: (ledger: SampleLedger) => void): Promise<ServiceEnv> {
  const ledger = loadLedger(mutate);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'insights-ai-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  await seedLedger(db, ledger);
  return {
    db,
    dataDir,
    today: ledger.meta.today,
    async cleanup() {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function row(ledger: SampleLedger, table: string, id: string): Json {
  const found = ledger.tables[table]?.find((item) => item.id === id);
  if (!found) throw new Error(`ledger row not found: ${table}.${id}`);
  return found as Json;
}

function aiResponse(env: ServiceEnv, query: InsightsPeriodQuery): Promise<InsightsAiDelegationsResponse> {
  return getInsightsAiDelegations(env.db, query, { today: env.today });
}

function secretTexts(response: unknown): string {
  return JSON.stringify(response);
}

describe('AI 委派效率与交付（ARIE-46，固定样例账本）', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('本周：委派/归档/退回事件、跨周归档日归属、重试去重与周期中位数', async () => {
    const res = await aiResponse(env, { period: 'this_week' });

    expect(res.meta).toEqual({ today: '2026-12-25', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(res.period).toMatchObject({
      key: 'this_week',
      start: '2026-12-21',
      effective_end: '2026-12-25',
      calendar_end: '2026-12-27',
      status: 'in_progress',
      recorded_days: 5,
      unknown_reason: null,
    });

    // A3 attempts=2 仅计一次；A1 于 12-20 本地创建/派发、12-21 00:10 归档 → 本周只计归档
    expect(res.events.delegated).toEqual({
      count: 6,
      ids: ['A2', 'A3', 'A4', 'A5', 'A6', 'A9'],
      timestamp_available: true,
      unavailable_reason: null,
    });
    expect(res.events.archived).toEqual({
      count: 4,
      ids: ['A1', 'A2', 'A3', 'A4'],
      timestamp_available: true,
      unavailable_reason: null,
    });
    expect(res.events.returned).toEqual({
      count: 1,
      ids: ['A6'],
      timestamp_available: true,
      unavailable_reason: null,
    });
    // G10/G11：首次交付与待验收事件无可靠历史时间戳，不估算
    expect(res.events.first_delivered).toEqual({
      count: null,
      ids: [],
      timestamp_available: false,
      unavailable_reason: 'first_delivery_timestamp_missing',
    });
    expect(res.events.pending_acceptance).toEqual({
      count: null,
      ids: [],
      timestamp_available: false,
      unavailable_reason: 'pending_acceptance_timestamp_missing',
    });

    expect(res.cycle).toEqual({
      samples: [16, 20, 22, 24],
      sample_count: 4,
      median_minutes: 21,
      skipped_ids: [],
      unknown_reason: null,
      basis: 'dispatched_to_archived',
    });

    expect(res.items.map((item) => item.id)).toEqual(['A4', 'A5', 'A3', 'A6', 'A2', 'A9', 'A1']);
    const a1 = res.items.find((item) => item.id === 'A1')!;
    expect(a1.event_dates).toEqual({
      delegated: '2026-12-20',
      dispatched: '2026-12-20',
      archived: '2026-12-21',
      returned: null,
      first_delivered: null,
      pending_acceptance: null,
    });
    expect(a1.cycle_minutes).toBe(20);
    expect(a1.cycle_basis).toBe('dispatched_to_archived');

    const a3 = res.items.find((item) => item.id === 'A3')!;
    expect(a3).toMatchObject({
      attempts: 2,
      retried: true,
      status: 'archived',
      cycle_minutes: 16,
      cycle_unavailable_reason: null,
    });
    expect(a3.event_dates).toMatchObject({ delegated: '2026-12-22', archived: '2026-12-23' });

    const a5 = res.items.find((item) => item.id === 'A5')!;
    expect(a5).toMatchObject({
      status: 'pending_acceptance',
      attempts: 1,
      retried: false,
      cycle_minutes: null,
      cycle_unavailable_reason: 'not_archived',
      cycle_basis: null,
    });
    expect(a5.event_dates).toMatchObject({
      delegated: '2026-12-24',
      dispatched: '2026-12-24',
      archived: null,
    });

    expect(res.policy).toEqual({
      ai_time_excluded_from_personal_focus: true,
      retry_dedup_key: 'request_id',
      event_date_basis: 'event_local_date',
      cycle_basis: 'dispatched_to_archived',
      missing_timestamps_not_estimated: true,
      inaccessible_filtered_before_aggregation: true,
    });
  });

  it('当前状态快照：待验收、失败/取消/已收回可区分，且不随周期变化', async () => {
    const week = await aiResponse(env, { period: 'this_week' });
    const previousDay = await aiResponse(env, { period: 'custom', start: '2026-12-17', end: '2026-12-17' });
    expect(previousDay.current_status).toEqual(week.current_status);

    expect(week.current_status).toMatchObject({
      as_of: '2026-12-25',
      accessible_count: 8,
      by_status: {
        awaiting_pickup: 0,
        running: 0,
        needs_user: 0,
        pending_acceptance: 1,
        archived: 5,
        failed: 1,
        cancelled: 1,
      },
    });
    expect(week.current_status.pending_acceptance.map((item) => item.id)).toEqual(['A5']);
    expect(week.current_status.failed_not_returned.map((item) => item.id)).toEqual(['A9']);
    // A6 为 cancelled 且 returned_to_self_at 非空：只进入 returned，不进入 cancelled_not_returned
    expect(week.current_status.cancelled_not_returned).toEqual([]);
    expect(week.current_status.returned.map((item) => item.id)).toEqual(['A6']);
    const a6 = week.current_status.returned[0]!;
    expect(a6).toMatchObject({ status: 'cancelled', returned: true });
    expect(a6.event_dates.returned).toBe('2026-12-23');
    const a9 = week.current_status.failed_not_returned[0]!;
    expect(a9).toMatchObject({ status: 'failed', returned: false });
  });

  it('近 7 天/近 30 天/自定义区间：按事件日期归属与覆盖未知语义', async () => {
    const last7 = await aiResponse(env, { period: 'last_7d' });
    expect(last7.events.delegated).toMatchObject({
      count: 7,
      ids: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A9'],
    });
    expect(last7.events.archived.count).toBe(4);
    expect(last7.cycle).toMatchObject({ samples: [16, 20, 22, 24], median_minutes: 21 });

    const last30 = await aiResponse(env, { period: 'last_30d' });
    expect(last30.events.delegated).toMatchObject({
      count: 8,
      ids: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A8', 'A9'],
    });
    expect(last30.events.archived).toMatchObject({
      count: 5,
      ids: ['A1', 'A2', 'A3', 'A4', 'A8'],
    });
    expect(last30.cycle).toMatchObject({
      samples: [16, 20, 22, 24, 25],
      median_minutes: 22,
    });
    expect(last30.items[last30.items.length - 1]!.id).toBe('A8');

    const oneDay = await aiResponse(env, { period: 'custom', start: '2026-12-17', end: '2026-12-17' });
    expect(oneDay.period.recorded_days).toBe(1);
    expect(oneDay.events.delegated).toMatchObject({ count: 1, ids: ['A8'] });
    expect(oneDay.events.archived).toMatchObject({ count: 1, ids: ['A8'] });
    expect(oneDay.events.returned).toMatchObject({ count: 0, ids: [] });
    expect(oneDay.cycle).toMatchObject({ samples: [25], median_minutes: 25 });

    // 12-20 本地：A1 委派发生在 23:49，归档落在次日 12-21（跨周归归档日）
    const delegatedOnly = await aiResponse(env, { period: 'custom', start: '2026-12-20', end: '2026-12-20' });
    expect(delegatedOnly.events.delegated).toMatchObject({ count: 1, ids: ['A1'] });
    expect(delegatedOnly.events.archived).toMatchObject({ count: 0, ids: [] });
    expect(delegatedOnly.cycle).toMatchObject({
      samples: [],
      sample_count: 0,
      median_minutes: null,
      unknown_reason: null,
    });
    expect(delegatedOnly.items.map((item) => item.id)).toEqual(['A1']);
    expect(delegatedOnly.items[0]!.cycle_minutes).toBe(20);

    // 12-19 无任何已记录日（含不可访问反馈 FB2 也不构成覆盖）
    const unknownDay = await aiResponse(env, { period: 'custom', start: '2026-12-19', end: '2026-12-19' });
    expect(unknownDay.period.recorded_days).toBe(0);
    expect(unknownDay.period.unknown_reason).toBe('no_recorded_days');
    expect(unknownDay.events.delegated).toEqual({
      count: null,
      ids: [],
      timestamp_available: true,
      unavailable_reason: null,
    });
    expect(unknownDay.events.archived).toEqual({
      count: null,
      ids: [],
      timestamp_available: true,
      unavailable_reason: null,
    });
    expect(unknownDay.events.returned).toEqual({
      count: null,
      ids: [],
      timestamp_available: true,
      unavailable_reason: null,
    });
    expect(unknownDay.cycle).toEqual({
      samples: [],
      sample_count: null,
      median_minutes: null,
      skipped_ids: [],
      unknown_reason: 'no_recorded_days',
      basis: 'dispatched_to_archived',
    });
    expect(unknownDay.items).toEqual([]);
    expect(unknownDay.current_status.accessible_count).toBe(8);
  });

  it('权限失效隐藏详情与汇总：不计数、不暴露 ID/标题', async () => {
    const res = await aiResponse(env, { period: 'this_week' });
    expect(res.current_status.accessible_count).toBe(8);
    expect(res.events.archived.ids).not.toContain('A7');
    const text = secretTexts(res);
    expect(text).not.toContain('A7');
    expect(text).not.toContain('req-A7');
    expect(text).not.toContain('已失去权限的委派');
    expect(text).not.toContain('FB1');
  });

  it('与 ARIE-42 周期 AI 汇总口径一致，且 AI 用时与个人专注相互隔离', async () => {
    const ai = await aiResponse(env, { period: 'this_week' });
    const period = (await getInsightsPeriod(env.db, { period: 'this_week' }, { today: env.today })) as InsightsPeriodResponse;
    expect(period.period.facts.ai).toEqual({
      archived_deliveries: ai.events.archived.count,
      archived_ids: ai.events.archived.ids,
      cycle_samples: ai.cycle.samples,
      cycle_median_minutes: ai.cycle.median_minutes,
      returned_events: ai.events.returned.count,
      returned_ids: ai.events.returned.ids,
      unknown_reason: null,
    });
    expect(period.period.facts.focus_minutes_total).not.toBeNull();

    const before = JSON.stringify(ai);
    await env.db
      .prepare('UPDATE focus_sessions SET planned_minutes = 999, actual_minutes = 999')
      .run();
    const after = await aiResponse(env, { period: 'this_week' });
    expect(JSON.stringify(after)).toBe(before);
    expect(JSON.stringify(after)).not.toContain('focus_minutes');
  });
});

describe('AI 委派效率边界：无可靠时间戳不估算、结果不可访问、重试去重', () => {
  it('缺少 dispatched_at 的归档不估算周期且保留为跳过项', async () => {
    const env = await setupService((ledger) => {
      row(ledger, 'ai_delegations', 'A4').dispatched_at = null;
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.archived).toMatchObject({ count: 4, ids: ['A1', 'A2', 'A3', 'A4'] });
      expect(res.cycle).toMatchObject({
        samples: [16, 20, 22],
        sample_count: 3,
        median_minutes: 20,
        skipped_ids: ['A4'],
        unknown_reason: null,
      });
      const a4 = res.items.find((item) => item.id === 'A4')!;
      expect(a4).toMatchObject({
        cycle_minutes: null,
        cycle_unavailable_reason: 'missing_dispatched_at',
        cycle_basis: null,
      });
    } finally {
      await env.cleanup();
    }
  });

  it('归档时间早于派发时间视为不可靠时间戳并跳过', async () => {
    const env = await setupService((ledger) => {
      row(ledger, 'ai_delegations', 'A4').archived_at = '2026-12-24T05:00:00Z';
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.archived).toMatchObject({ count: 4, ids: ['A1', 'A2', 'A3', 'A4'] });
      expect(res.cycle).toMatchObject({
        samples: [16, 20, 22],
        median_minutes: 20,
        skipped_ids: ['A4'],
      });
      const a4 = res.items.find((item) => item.id === 'A4')!;
      expect(a4).toMatchObject({
        cycle_minutes: null,
        cycle_unavailable_reason: 'invalid_timestamps',
      });
    } finally {
      await env.cleanup();
    }
  });

  it('全部样本缺时间戳时中位周期为 null，不给出估算值', async () => {
    const env = await setupService((ledger) => {
      for (const id of ['A1', 'A2', 'A3', 'A4']) row(ledger, 'ai_delegations', id).dispatched_at = null;
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.archived.count).toBe(4);
      expect(res.cycle).toEqual({
        samples: [],
        sample_count: 0,
        median_minutes: null,
        skipped_ids: ['A1', 'A2', 'A3', 'A4'],
        unknown_reason: null,
        basis: 'dispatched_to_archived',
      });
    } finally {
      await env.cleanup();
    }
  });

  it('权限被收回后从周期与当前状态中同时消失', async () => {
    const env = await setupService((ledger) => {
      row(ledger, 'ai_delegations', 'A5').accessible = 0;
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.delegated).toMatchObject({
        count: 5,
        ids: ['A2', 'A3', 'A4', 'A6', 'A9'],
      });
      expect(res.items.map((item) => item.id)).not.toContain('A5');
      expect(res.current_status.accessible_count).toBe(7);
      expect(res.current_status.by_status.pending_acceptance).toBe(0);
      expect(res.current_status.pending_acceptance).toEqual([]);
      const text = secretTexts(res);
      expect(text).not.toContain('"A5"');
      expect(text).not.toContain('req-A5');
      expect(text).not.toContain('评审材料初稿');
    } finally {
      await env.cleanup();
    }
  });

  it('多次重试 attempts 增加不改变事件计数，但仍保留重试元数据', async () => {
    const env = await setupService((ledger) => {
      row(ledger, 'ai_delegations', 'A3').attempts = 5;
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.delegated).toMatchObject({
        count: 6,
        ids: ['A2', 'A3', 'A4', 'A5', 'A6', 'A9'],
      });
      expect(res.events.archived).toMatchObject({
        count: 4,
        ids: ['A1', 'A2', 'A3', 'A4'],
      });
      expect(res.cycle.samples).toEqual([16, 20, 22, 24]);
      const a3 = res.items.find((item) => item.id === 'A3')!;
      expect(a3).toMatchObject({ attempts: 5, retried: true, cycle_minutes: 16 });
    } finally {
      await env.cleanup();
    }
  });

  it('取消未收回与已收回分开归类', async () => {
    const env = await setupService((ledger) => {
      const a6 = row(ledger, 'ai_delegations', 'A6');
      a6.returned_to_self_at = null;
      a6.updated_at = '2026-12-23T09:31:00Z';
    });
    try {
      const res = await aiResponse(env, { period: 'this_week' });
      expect(res.events.returned).toMatchObject({ count: 0, ids: [] });
      expect(res.current_status.returned).toEqual([]);
      expect(res.current_status.cancelled_not_returned.map((item) => item.id)).toEqual(['A6']);
      expect(res.current_status.failed_not_returned.map((item) => item.id)).toEqual(['A9']);
    } finally {
      await env.cleanup();
    }
  });
});

describe('GET /api/insights/ai-delegations', () => {
  let env: ServiceEnv;
  let app: FastifyInstance;

  beforeEach(async () => {
    env = await setupService();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${env.today}T12:00:00+08:00`));
    app = buildApp({ db: env.db, dataDir: env.dataDir, dispatcher: null });
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await env?.cleanup();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('返回统一周期查询过滤后的 AI 委派效率数据', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/insights/ai-delegations?period=this_week' });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { data: InsightsAiDelegationsResponse };
    expect(body.data.events.archived.ids).toEqual(['A1', 'A2', 'A3', 'A4']);
    expect(body.data.current_status.pending_acceptance.map((item) => item.id)).toEqual(['A5']);
    expect(response.body).not.toContain('A7');
  });

  it('拒绝非法周期参数，且不影响既有周期查询路由', async () => {
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/insights/ai-delegations?period=custom&start=2026-12-25&end=2026-12-24',
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const badPeriod = await app.inject({
      method: 'GET',
      url: '/api/insights/ai-delegations?period=unknown',
    });
    expect(badPeriod.statusCode).toBe(400);

    const existing = await app.inject({ method: 'GET', url: '/api/insights/period?period=this_week' });
    expect(existing.statusCode).toBe(200);
  });
});
