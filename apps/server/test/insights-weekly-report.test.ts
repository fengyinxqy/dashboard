import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  WeeklyReportMetricSnapshot,
  WeeklyReportResponse,
  WeeklyReportSuggestion,
} from '@dashboard/shared';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { getInsightsPeriod } from '../src/services/insights/compute';
import {
  basicDashboardUserId,
  DASHBOARD_USER_HEADER,
  generateWeeklyReportAi,
  getWeeklyReport,
  inspectWeeklyAiChannels,
  resolveDashboardUserId,
  validateWeeklySuggestions,
  type WeeklyAiChannel,
  type WeeklyAiInput,
} from '../src/services/insights/weekly-report';
import type { IssueDispatchInput } from '../src/services/multica-dispatcher';
import type { MulticaBridge } from '../src/services/multica-bridge';
import { applyDashboardUserScope } from '../src/vercel';

interface ScenarioFixture {
  today: string;
  tables: Record<string, Record<string, unknown>[]>;
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/insights-query-fixture.json', import.meta.url), 'utf8'),
) as { scenarios: Record<'cross_year', ScenarioFixture> };

const TODAY = fixture.scenarios.cross_year.today;
const NOW_MS = Date.parse('2025-01-02T04:00:00Z'); // 东八区 2025-01-02 12:00

async function seedTables(db: Db, tables: Record<string, Record<string, unknown>[]>): Promise<void> {
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map((column) => {
        const value = row[column];
        return value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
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
  cleanup(): Promise<void>;
}

async function setupService(): Promise<ServiceEnv> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'insights-weekly-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  await seedTables(db, fixture.scenarios.cross_year.tables);
  return {
    db,
    dataDir,
    async cleanup() {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const DEFAULT_SUGGESTION_CHOICES = [
  { action: 'keep_task_rhythm', metric: 'tasks_completed_days' },
  { action: 'protect_focus_time', metric: 'focus_minutes_total' },
] as const;

function defaultSuggestion(input: WeeklyAiInput, callIndex: number): unknown {
  const choice = DEFAULT_SUGGESTION_CHOICES[(callIndex - 1) % DEFAULT_SUGGESTION_CHOICES.length]!;
  const snapshot = input.metrics.find((item) => item.metric === choice.metric);
  if (!snapshot || snapshot.value === null) throw new Error(`缺少 ${choice.metric} 聚合值`);
  return {
    suggestions: [
      {
        action: choice.action,
        evidence: [{ metric: choice.metric, scope: 'current', value: snapshot.value }],
      },
    ],
  };
}

interface MockChannel {
  channel: WeeklyAiChannel;
  calls: WeeklyAiInput[];
  setGenerate(fn: (input: WeeklyAiInput, callIndex: number) => unknown | Promise<unknown>): void;
}

function createMockChannel(name = 'mock-llm'): MockChannel {
  const calls: WeeklyAiInput[] = [];
  let impl: (input: WeeklyAiInput, callIndex: number) => unknown | Promise<unknown> = defaultSuggestion;
  const channel: WeeklyAiChannel = {
    name,
    async generate(input) {
      calls.push(input);
      return impl(input, calls.length);
    },
  };
  return {
    channel,
    calls,
    setGenerate(fn) {
      impl = fn;
    },
  };
}

interface Guards {
  dispatcher: { dispatch(input: IssueDispatchInput): Promise<never> };
  bridge: MulticaBridge;
  dispatchCalls: IssueDispatchInput[];
  bridgeCalls: string[];
}

function createGuards(): Guards {
  const dispatchCalls: IssueDispatchInput[] = [];
  const bridgeCalls: string[] = [];
  const record = (method: string) => () => {
    bridgeCalls.push(method);
    throw new Error(`bridge.${method} 不应被调用`);
  };
  const dispatcher = {
    async dispatch(input: IssueDispatchInput): Promise<never> {
      dispatchCalls.push(input);
      throw new Error('dispatcher 不应被调用');
    },
  };
  const bridge = {
    mode: 'cli',
    defaultProjectId: null,
    defaultAssigneeId: null,
    defaultAssigneeType: null,
    issueUrl: record('issueUrl'),
    createIssue: record('createIssue'),
    findIssueByMarker: record('findIssueByMarker'),
    getIssue: record('getIssue'),
    listComments: record('listComments'),
    addComment: record('addComment'),
    listProjects: record('listProjects'),
    listAssignees: record('listAssignees'),
  } as unknown as MulticaBridge;
  return { dispatcher, bridge, dispatchCalls, bridgeCalls };
}

function metricOf(response: WeeklyReportResponse, section: 'achievements' | 'leftovers', metric: string) {
  return response.sections[section].find((item) => item.metric === metric);
}

function columnsOf(response: WeeklyReportResponse, section: 'achievements' | 'leftovers'): string[] {
  return response.sections[section].map((item) => item.metric);
}

interface CachedRow {
  user_id: string;
  week_start: string;
  week_end: string;
  channel: string;
  input_digest: string;
  report_json: string;
  evidence_json: string;
  suggestions_json: string;
  generated_at: string;
}

async function cachedRows(db: Db): Promise<CachedRow[]> {
  return db
    .prepare<CachedRow>(
      'SELECT user_id, week_start, week_end, channel, input_digest, report_json, evidence_json, suggestions_json, generated_at FROM weekly_reports ORDER BY user_id, week_start',
    )
    .all();
}

describe('周报服务：自然周聚合与基础周报', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('默认取当前自然周（周一至周日），截止到当天，并按上周同期给出可比区间', async () => {
    const report = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: {},
      channel: null,
      today: TODAY,
    });

    expect(report.meta).toEqual({ today: '2025-01-02', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(report.week).toEqual({
      week_start: '2024-12-30',
      week_end: '2025-01-05',
      effective_end: '2025-01-02',
      status: 'in_progress',
      is_current_week: true,
      label: '2024-12-30 至 2025-01-05 自然周',
    });
    expect(report.coverage_start).toBe('2024-12-14');
    expect(report.coverage_end).toBe('2025-01-02');
    expect(report.period.key).toBe('this_week');
    expect(report.period.facts.recorded_days).toBe(4);
    expect(report.input_digest).toMatch(/^[0-9a-f]{64}$/);

    expect(report.ai).toMatchObject({
      status: 'no_authorization',
      channel: { configured: false, name: null },
      generated_at: null,
      from_cache: false,
      suggestions: [],
      validation: null,
    });
    expect(report.ai.message).toContain('基础周报');

    expect(columnsOf(report, 'achievements')).toEqual([
      'tasks_completed_days',
      'tasks_planned_days',
      'task_completion_rate',
      'focus_minutes_total',
      'habit_checkins',
      'habit_quota_rate',
      'review_final_days',
      'review_final_rate',
      'ai_archived_deliveries',
    ]);
    expect(columnsOf(report, 'leftovers')).toEqual([
      'deferred_task_days',
      'cancelled_task_days',
      'tasks_without_time',
      'review_pending_days',
      'ai_returned_events',
    ]);

    const completed = metricOf(report, 'achievements', 'tasks_completed_days');
    expect(completed).toMatchObject({
      value: 2,
      previous_value: 1,
      delta: 1,
      delta_unit: 'count',
      current_interval: { start: '2024-12-30', end: '2025-01-02' },
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    });
    expect(metricOf(report, 'achievements', 'task_completion_rate')).toMatchObject({
      value: 33.3,
      numerator: 2,
      denominator: 6,
      previous_value: 33.3,
      delta: 0,
      delta_unit: 'percentage_points',
    });
    expect(metricOf(report, 'achievements', 'focus_minutes_total')).toMatchObject({
      value: 62,
      previous_value: 40,
      delta: 22,
    });
    expect(metricOf(report, 'leftovers', 'review_pending_days')).toMatchObject({
      value: 2,
      previous_value: 1,
      delta: 1,
    });
    expect(metricOf(report, 'leftovers', 'ai_returned_events')).toMatchObject({ value: 1, previous_value: 0 });

    expect(report.sections.changes).toMatchObject({
      eligible: true,
      rule: 'previous_same_weekdays',
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
      reasons: [],
      note: null,
    });
    expect(report.sections.changes.deltas).toHaveLength(11);
    expect(report.sections.growth_highlights.map((item) => item.key)).toEqual([
      'delta_tasks_completed_days',
      'delta_focus_minutes_total',
      'delta_habit_quota_rate',
    ]);
    expect(report.sections.growth_highlights[1]!.text).toContain('62 分钟');
    expect(report.sections.growth_highlights[1]!.text).toContain('+22 分钟');
    expect(report.sections.growth_highlights[1]!.evidence[0]).toMatchObject({
      metric: 'focus_minutes_total',
      current_interval: { start: '2024-12-30', end: '2025-01-02' },
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
      value: 62,
      previous_value: 40,
      delta: 22,
    });
  });

  it('任意日期都归一化到所在自然周的周一，历史周按完整 7 天聚合', async () => {
    const midweek = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: { week_start: '2025-01-01' },
      channel: null,
      today: TODAY,
    });
    expect(midweek.week.week_start).toBe('2024-12-30');
    expect(midweek.week.is_current_week).toBe(true);
    expect(midweek.input_digest).toBe(
      (
        await getWeeklyReport(env.db, { userId: 'alice', query: {}, channel: null, today: TODAY })
      ).input_digest,
    );

    const sunday = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-29' },
      channel: null,
      today: TODAY,
    });
    expect(sunday.week).toMatchObject({
      week_start: '2024-12-23',
      week_end: '2024-12-29',
      effective_end: '2024-12-29',
      status: 'completed',
      is_current_week: false,
    });

    const expectedPeriod = await getInsightsPeriod(
      env.db,
      { period: 'custom', start: '2024-12-23', end: '2024-12-29' },
      { today: TODAY },
    );
    expect(sunday.period).toEqual(expectedPeriod.period);
    expect(sunday.period.facts.recorded_days).toBe(7);
  });

  it('拒绝未来自然周', async () => {
    await expect(
      getWeeklyReport(env.db, {
        userId: 'alice',
        query: { week_start: '2025-01-06' },
        channel: null,
        today: TODAY,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', statusCode: 400, message: '不支持查看未来自然周的周报' });
  });

  it('不可环比时保留基础周报并说明原因，不输出变化值', async () => {
    const report = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-09' },
      channel: null,
      today: TODAY,
    });

    expect(report.week).toMatchObject({
      week_start: '2024-12-09',
      week_end: '2024-12-15',
      is_current_week: false,
      status: 'completed',
    });
    expect(report.period.facts.recorded_days).toBe(1);
    expect(report.sections.changes.eligible).toBe(false);
    expect(report.sections.changes.note).toContain('暂不可直接环比');
    for (const item of report.sections.changes.deltas) {
      expect(item.delta, item.metric).toBeNull();
      expect(item.delta_unit, item.metric).toBeNull();
    }
    const recorded = metricOf(report, 'achievements', 'tasks_completed_days');
    expect(recorded?.value).toBe(0);
    expect(recorded?.previous_value).toBeNull();
    expect(recorded?.previous_null_reason).not.toBeNull();
  });
});

describe('周报 AI 解读：授权、样本、离线与校验', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('无可用授权通道时保留基础周报并返回 no_authorization', async () => {
    const report = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: null,
      today: TODAY,
    });
    expect(report.ai.status).toBe('no_authorization');
    expect(report.ai.channel).toEqual({ configured: false, name: null });
    expect(report.ai.suggestions).toEqual([]);
    expect(report.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('已记录日不足 3 天时返回 insufficient_data 且不调用模型', async () => {
    const mock = createMockChannel();
    const report = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-09' },
      channel: mock.channel,
      today: TODAY,
    });
    expect(report.period.facts.recorded_days).toBeLessThan(3);
    expect(report.ai.status).toBe('insufficient_data');
    expect(report.ai.message).toMatch(/本周仅有 \d+ 个已记录日（至少需要 3 个）/);
    expect(report.ai.message).toContain('样本不足');
    expect(report.ai.suggestions).toEqual([]);
    expect(report.sections.achievements.length).toBe(9);
    expect(mock.calls).toHaveLength(0);
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('仅向模型发送聚合指标，不包含任务标题、笔记、复盘原文或不可访问对象', async () => {
    await env.db
      .prepare('UPDATE daily_reviews SET reflection = ? WHERE date = ?')
      .run('私密复盘原文不可外发', '2024-12-30');
    await env.db
      .prepare('INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?)')
      .run('n-secret', '私密笔记标题', '私密笔记正文', '2024-12-30T01:00:00Z', '2024-12-30T01:00:00Z');

    const mock = createMockChannel();
    const report = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(report.ai.status).toBe('generated');
    expect(mock.calls).toHaveLength(1);

    const input = mock.calls[0]!;
    expect(Object.keys(input).sort()).toEqual(['comparison', 'metrics', 'recorded_days', 'week']);
    expect(input.recorded_days).toBe(4);
    expect(input.metrics).toHaveLength(30);
    expect(input.metrics.every((item) => !('title' in item) && !('text' in item))).toBe(true);
    expect(input.week.week_start).toBe('2024-12-30');

    const serialized = JSON.stringify(input);
    for (const secret of [
      '撰写周报',
      '季度复盘',
      '准备跨年计划',
      '整理收件箱',
      '阅读笔记',
      '晨间阅读',
      '不可访问委派',
      '私密复盘原文不可外发',
      '私密笔记标题',
      '私密笔记正文',
      'a3-secret',
      'a6-secret',
      'fb-secret',
    ]) {
      expect(serialized, secret).not.toContain(secret);
    }
  });

  it('生成 1–3 条建议时附带比较区间、指标与数值证据，并缓存到数据库', async () => {
    const mock = createMockChannel();
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: 'keep_task_rhythm',
          evidence: [
            { metric: 'tasks_completed_days', scope: 'current', value: 2 },
            { metric: 'tasks_completed_days', scope: 'previous', value: 1 },
            { metric: 'tasks_completed_days', scope: 'comparison', value: 1 },
          ],
        },
        {
          action: 'protect_focus_time',
          evidence: [{ metric: 'focus_minutes_total', scope: 'current', value: 62 }],
        },
        {
          action: 'close_review_loop',
          evidence: [{ metric: 'review_pending_days', scope: 'current', value: 2 }],
        },
      ],
    }));

    const report = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });

    expect(report.ai.status).toBe('generated');
    expect(report.ai.message).toBe('已生成 3 条 AI 建议，均有比较区间、指标与数值依据。');
    expect(report.ai.channel).toEqual({ configured: true, name: 'mock-llm' });
    expect(report.ai.from_cache).toBe(false);
    expect(report.ai.generated_at).not.toBeNull();
    expect(report.ai.validation).toEqual({ passed: true, issues: [] });
    expect(report.ai.suggestions).toHaveLength(3);

    const first = report.ai.suggestions[0]!;
    expect(first.id).toBe('weekly-2024-12-30-s1');
    expect(first.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(first.evidence).toHaveLength(1);
    expect(first.evidence[0]).toMatchObject({
      metric: 'tasks_completed_days',
      label: '完成任务日次',
      unit: 'count',
      value: 2,
      previous_value: 1,
      delta: 1,
      current_interval: { start: '2024-12-30', end: '2025-01-02' },
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    });
    // 事实描述与行动文案都由服务端按行动枚举、证据指标、区间与单位生成
    expect(first.text).toContain('完成任务日次本期（2024-12-30 至 2025-01-02）为 2');
    expect(first.text).toContain('完成任务日次上期（2024-12-23 至 2024-12-26）为 1');
    expect(first.text).toContain('较上期（2024-12-23 至 2024-12-26）变化 +1');
    expect(first.text).toContain('可尝试：下周延续当前任务完成节奏，优先安排高价值任务。');
    expect(report.ai.suggestions[1]!.title).toBe('保障专注投入（总专注时长）');
    expect(report.ai.suggestions[1]!.text).toContain('总专注时长本期（2024-12-30 至 2025-01-02）为 62 分钟');
    expect(report.ai.suggestions[1]!.evidence[0]).toMatchObject({ metric: 'focus_minutes_total', value: 62 });
    expect(report.ai.suggestions[2]!.title).toBe('补齐复盘闭环（待处理复盘天数）');
    expect(report.ai.suggestions[2]!.evidence[0]).toMatchObject({ metric: 'review_pending_days', value: 2 });

    const rows = await cachedRows(env.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: 'alice',
      week_start: '2024-12-30',
      week_end: '2025-01-05',
      channel: 'mock-llm',
      input_digest: report.input_digest,
      generated_at: report.ai.generated_at,
    });
    const stored = JSON.parse(rows[0]!.suggestions_json) as {
      version: number;
      suggestions: WeeklyReportSuggestion[];
    };
    expect(stored.version).toBe(2);
    expect(stored.suggestions).toHaveLength(3);
    expect(stored.suggestions[0]!.evidence[0]!.current_interval).toEqual({ start: '2024-12-30', end: '2025-01-02' });
    const storedEvidence = JSON.parse(rows[0]!.evidence_json) as WeeklyReportMetricSnapshot[];
    expect(storedEvidence).toHaveLength(30);
    expect(JSON.parse(rows[0]!.report_json)).toMatchObject({ week: { week_start: '2024-12-30' } });
  });

  it('证据数值与聚合结果不一致时校验失败，不写入缓存', async () => {
    const mock = createMockChannel();
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 99 }],
        },
      ],
    }));
    const report = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });

    expect(report.ai.status).toBe('validation_failed');
    expect(report.ai.message).toContain('已保留基础周报');
    expect(report.ai.suggestions).toEqual([]);
    expect(report.ai.validation?.passed).toBe(false);
    expect(report.ai.validation?.issues.join('\n')).toContain('不一致');
    expect(report.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('拒绝本周与上周数值对调（含中文数字标题与自由文本行动），保留基础周报且不写缓存', async () => {
    const mock = createMockChannel();
    // 复审反例 1：用中文数字写标题，绕过阿拉伯数字校验，与服务端本期 2 / 上期 1 矛盾
    mock.setGenerate(() => ({
      suggestions: [
        {
          title: '本周完成任务日次为一，上周为二',
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
        },
      ],
    }));
    const titleCase = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(titleCase.ai.status).toBe('validation_failed');
    expect(titleCase.ai.message).toContain('已保留基础周报');
    expect(titleCase.ai.suggestions).toEqual([]);
    expect(titleCase.ai.validation?.passed).toBe(false);
    const titleIssues = titleCase.ai.validation?.issues.join('\n') ?? '';
    expect(titleIssues).toContain('title');
    expect(titleIssues).toContain('不接受自由文本');
    expect(titleCase.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);

    // 反例 1b：把数值对调文案放进 action 字段，非允许行动枚举直接拒绝
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: '本周完成任务日次为一，上周为二',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
        },
      ],
    }));
    const actionCase = await generateWeeklyReportAi(env.db, {
      userId: 'bob',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(actionCase.ai.status).toBe('validation_failed');
    expect(actionCase.ai.message).toContain('已保留基础周报');
    expect(actionCase.ai.suggestions).toEqual([]);
    expect(actionCase.ai.validation?.passed).toBe(false);
    expect(actionCase.ai.validation?.issues.join('\n')).toContain('行动建议须为允许的行动枚举值');
    expect(actionCase.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);

    // 反例 1c：模型把上期证据值写成本期值（2 对调 1），与聚合结果不一致
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: 'keep_task_rhythm',
          evidence: [
            { metric: 'tasks_completed_days', scope: 'current', value: 1 },
            { metric: 'tasks_completed_days', scope: 'previous', value: 2 },
          ],
        },
      ],
    }));
    const swappedEvidence = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(swappedEvidence.ai.status).toBe('validation_failed');
    expect(swappedEvidence.ai.suggestions).toEqual([]);
    expect(swappedEvidence.ai.validation?.issues.join('\n')).toContain('与聚合结果 2 不一致');
    expect(swappedEvidence.ai.validation?.issues.join('\n')).toContain('与聚合结果 1 不一致');
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('拒绝无依据因果归因（标题与行动两个入口），保留基础周报且不写缓存', async () => {
    const mock = createMockChannel();
    // 复审反例 2：标题断言聚合指标无法证明的因果关系
    mock.setGenerate(() => ({
      suggestions: [
        {
          title: '早起让任务完成量翻倍',
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
        },
      ],
    }));
    const titleCausal = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(titleCausal.ai.status).toBe('validation_failed');
    expect(titleCausal.ai.message).toContain('已保留基础周报');
    expect(titleCausal.ai.suggestions).toEqual([]);
    expect(titleCausal.ai.validation?.passed).toBe(false);
    expect(titleCausal.ai.validation?.issues.join('\n')).toContain('title');
    expect(titleCausal.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);

    // 行动入口：自由文本（含无数字归因与「全靠早起」）不在行动枚举内
    for (const [index, action] of ['继续早起', '全靠早起。', '早起让任务完成量翻倍'].entries()) {
      mock.setGenerate(() => ({
        suggestions: [
          {
            action,
            evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
          },
        ],
      }));
      const report = await generateWeeklyReportAi(env.db, {
        userId: `causal-${index}`,
        query: {},
        channel: mock.channel,
        today: TODAY,
      });
      expect(report.ai.status).toBe('validation_failed');
      expect(report.ai.message).toContain('已保留基础周报');
      expect(report.ai.suggestions).toEqual([]);
      expect(report.ai.validation?.passed).toBe(false);
      expect(report.ai.validation?.issues.join('\n')).toContain('行动建议须为允许的行动枚举值');
      expect(report.sections.achievements.length).toBe(9);
      expect(await cachedRows(env.db)).toHaveLength(0);
    }
  });

  it('旧版自由文本与无枚举输出一律 validation_failed 且不写缓存', async () => {
    const mock = createMockChannel();
    const legacyShapes = [
      // 上轮旧契约：title + text
      {
        title: '节奏稳定',
        text: '本周完成任务日次为 1，上周为 2。',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
      },
      // 上轮旧契约：title + action 自由文本
      {
        title: '节奏稳定',
        action: '本周完成任务日次为 2，全靠早起。',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
      },
      // 缺少行动枚举
      {
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
      },
    ];
    for (const [index, suggestion] of legacyShapes.entries()) {
      mock.setGenerate(() => ({ suggestions: [suggestion] }));
      const report = await generateWeeklyReportAi(env.db, {
        userId: `legacy-${index}`,
        query: {},
        channel: mock.channel,
        today: TODAY,
      });
      expect(report.ai.status).toBe('validation_failed');
      expect(report.ai.message).toContain('已保留基础周报');
      expect(report.ai.suggestions).toEqual([]);
      expect(report.ai.validation?.passed).toBe(false);
      expect(report.sections.achievements.length).toBe(9);
      expect(await cachedRows(env.db)).toHaveLength(0);
    }
  });

  it('行动与证据指标不匹配或建议数量越界时校验失败', async () => {
    const mock = createMockChannel();
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: 'protect_focus_time',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
        },
      ],
    }));
    const mismatched = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(mismatched.ai.status).toBe('validation_failed');
    expect(mismatched.ai.validation?.issues.join('\n')).toContain('证据指标与行动 protect_focus_time 不匹配');
    expect(await cachedRows(env.db)).toHaveLength(0);

    const oneSuggestion = {
      action: 'keep_task_rhythm',
      evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
    };
    mock.setGenerate(() => ({ suggestions: [oneSuggestion, oneSuggestion, oneSuggestion, oneSuggestion] }));
    const tooMany = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(tooMany.ai.status).toBe('validation_failed');
    expect(tooMany.ai.validation?.issues.join('\n')).toContain('1–3');
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('通道报错或超时时降级为 offline，后续重试仍可成功', async () => {
    const mock = createMockChannel();
    mock.setGenerate(async () => {
      throw new Error('provider down');
    });
    const offline = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(offline.ai.status).toBe('offline');
    expect(offline.ai.message).toContain('已保留基础周报');
    expect(offline.ai.suggestions).toEqual([]);
    expect(offline.sections.achievements.length).toBe(9);
    expect(await cachedRows(env.db)).toHaveLength(0);

    mock.setGenerate(defaultSuggestion);
    const recovered = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(recovered.ai.status).toBe('generated');
    expect(recovered.ai.from_cache).toBe(false);
    expect(mock.calls).toHaveLength(2);
    expect(await cachedRows(env.db)).toHaveLength(1);

    mock.setGenerate(() => new Promise(() => {}));
    const timedOut = await generateWeeklyReportAi(env.db, {
      userId: 'bob',
      query: {},
      channel: mock.channel,
      today: TODAY,
      providerTimeoutMs: 15,
    });
    expect(timedOut.ai.status).toBe('offline');
    expect(timedOut.ai.suggestions).toEqual([]);
    expect(timedOut.sections.achievements.length).toBe(9);
  });

  it('重复打开不重复调用：首次生成后 GET/POST 读取缓存', async () => {
    const mock = createMockChannel();
    const first = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(first.ai.status).toBe('generated');
    expect(first.ai.from_cache).toBe(false);
    expect(mock.calls).toHaveLength(1);

    const repeated = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(repeated.ai.status).toBe('generated');
    expect(repeated.ai.from_cache).toBe(true);
    expect(repeated.ai.generated_at).toBe(first.ai.generated_at);
    expect(repeated.ai.suggestions).toEqual(first.ai.suggestions);
    expect(repeated.ai.message).toContain('不重复调用');
    expect(mock.calls).toHaveLength(1);

    const opened = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(opened.ai.status).toBe('generated');
    expect(opened.ai.from_cache).toBe(true);
    expect(opened.ai.suggestions).toEqual(first.ai.suggestions);
    expect(mock.calls).toHaveLength(1);
    expect(await cachedRows(env.db)).toHaveLength(1);

    // 已缓存建议不再依赖当前是否配置通道
    const openedWithoutChannel = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: {},
      channel: null,
      today: TODAY,
    });
    expect(openedWithoutChannel.ai.status).toBe('generated');
    expect(openedWithoutChannel.ai.from_cache).toBe(true);
    expect(openedWithoutChannel.ai.channel).toEqual({ configured: false, name: null });
    expect(mock.calls).toHaveLength(1);
  });

  it('旧格式缓存（含模型自由文本）不视为有效缓存，重新生成后写入新契约', async () => {
    const mock = createMockChannel();
    await env.db
      .prepare(
        `INSERT INTO weekly_reports
           (id, user_id, week_start, week_end, input_digest, channel, report_json, evidence_json, suggestions_json, generated_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'legacy-row',
        'alice',
        '2024-12-30',
        '2025-01-05',
        'legacy-digest',
        'mock-llm',
        '{}',
        '[]',
        JSON.stringify([
          {
            id: 'weekly-2024-12-30-s1',
            title: '本周完成任务日次为一，上周为二',
            text: '本周完成任务日次为 2，全靠早起。',
            evidence: [{ metric: 'tasks_completed_days', scope: 'current' }],
          },
        ]),
        '2025-01-02T00:00:00.000Z',
        '2025-01-02T00:00:00.000Z',
        '2025-01-02T00:00:00.000Z',
      );

    const opened = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(opened.ai.status).toBe('not_generated');
    expect(opened.ai.suggestions).toEqual([]);
    expect(mock.calls).toHaveLength(0);

    const regenerated = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(regenerated.ai.status).toBe('generated');
    expect(regenerated.ai.from_cache).toBe(false);
    expect(regenerated.ai.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(mock.calls).toHaveLength(1);
    const rows = await cachedRows(env.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.input_digest).toBe(regenerated.input_digest);
    const stored = JSON.parse(rows[0]!.suggestions_json) as { version: number; suggestions: unknown[] };
    expect(stored.version).toBe(2);
    expect(stored.suggestions).toHaveLength(1);
  });

  it('GET 只读基础周报与缓存，绝不主动调用模型', async () => {
    const mock = createMockChannel();
    const beforeGenerate = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(beforeGenerate.ai.status).toBe('not_generated');
    expect(beforeGenerate.ai.channel).toEqual({ configured: true, name: 'mock-llm' });
    expect(beforeGenerate.ai.message).toContain('主动触发');
    expect(mock.calls).toHaveLength(0);
    expect(await cachedRows(env.db)).toHaveLength(0);
  });
});

describe('周报缓存：按用户与自然周隔离', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('不同用户、不同自然周互不复用缓存，同一组合复用', async () => {
    const mock = createMockChannel();

    const aliceCurrent = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    const bobCurrent = await generateWeeklyReportAi(env.db, {
      userId: 'bob',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    const alicePast = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-23' },
      channel: mock.channel,
      today: TODAY,
    });
    const bobPast = await generateWeeklyReportAi(env.db, {
      userId: 'bob',
      query: { week_start: '2024-12-23' },
      channel: mock.channel,
      today: TODAY,
    });

    expect(mock.calls).toHaveLength(4);
    for (const report of [aliceCurrent, bobCurrent, alicePast, bobPast]) {
      expect(report.ai.status).toBe('generated');
      expect(report.ai.from_cache).toBe(false);
    }
    expect(aliceCurrent.ai.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(bobCurrent.ai.suggestions[0]!.title).toBe('保障专注投入（总专注时长）');
    expect(alicePast.week.week_start).toBe('2024-12-23');
    expect(alicePast.ai.suggestions[0]!.evidence[0]).toMatchObject({
      metric: 'tasks_completed_days',
      value: 1,
      current_interval: { start: '2024-12-23', end: '2024-12-29' },
    });

    const rows = await cachedRows(env.db);
    expect(rows.map((row) => `${row.user_id}@${row.week_start}`)).toEqual([
      'alice@2024-12-23',
      'alice@2024-12-30',
      'bob@2024-12-23',
      'bob@2024-12-30',
    ]);
    expect(new Set(rows.map((row) => row.input_digest)).size).toBe(2); // 两人的同一周摘要一致，但缓存按用户分开

    const repeatAlice = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(repeatAlice.ai.from_cache).toBe(true);
    expect(repeatAlice.ai.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(mock.calls).toHaveLength(4);

    const bobOpened = await getWeeklyReport(env.db, {
      userId: 'bob',
      query: {},
      channel: mock.channel,
      today: TODAY,
    });
    expect(bobOpened.ai.from_cache).toBe(true);
    expect(bobOpened.ai.suggestions[0]!.title).toBe('保障专注投入（总专注时长）');

    const alicePastOpened = await getWeeklyReport(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-23' },
      channel: mock.channel,
      today: TODAY,
    });
    expect(alicePastOpened.ai.from_cache).toBe(true);
    expect(alicePastOpened.ai.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(mock.calls).toHaveLength(4);
  });

  it('同一自然周内任意日期归一化后命中同一缓存', async () => {
    const mock = createMockChannel();
    await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: { week_start: '2024-12-30' },
      channel: mock.channel,
      today: TODAY,
    });
    const normalized = await generateWeeklyReportAi(env.db, {
      userId: 'alice',
      query: { week_start: '2025-01-02' },
      channel: mock.channel,
      today: TODAY,
    });
    expect(normalized.ai.from_cache).toBe(true);
    expect(mock.calls).toHaveLength(1);
    expect(await cachedRows(env.db)).toHaveLength(1);
  });
});

describe('周报建议校验 validateWeeklySuggestions', () => {
  const tasksSnapshot: WeeklyReportMetricSnapshot = {
    metric: 'tasks_completed_days',
    label: '完成任务日次',
    unit: 'count',
    value: 2,
    numerator: null,
    denominator: null,
    null_reason: null,
    current_interval: { start: '2024-12-30', end: '2025-01-02' },
    previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    previous_value: 1,
    previous_null_reason: null,
    delta: 1,
    delta_unit: 'count',
  };
  const nullRateSnapshot: WeeklyReportMetricSnapshot = {
    metric: 'habit_quota_rate',
    label: '习惯配额达成率',
    unit: 'percent',
    value: null,
    numerator: 0,
    denominator: 0,
    null_reason: 'zero_denominator',
    current_interval: { start: '2024-12-30', end: '2025-01-02' },
    previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    previous_value: 50,
    previous_null_reason: null,
    delta: null,
    delta_unit: null,
  };
  const noPreviousSnapshot: WeeklyReportMetricSnapshot = {
    ...tasksSnapshot,
    metric: 'focus_minutes_total',
    label: '总专注时长',
    unit: 'minutes',
    value: 62,
    previous_interval: null,
    previous_value: null,
    previous_null_reason: 'no_recorded_days',
    delta: null,
    delta_unit: null,
  };
  const catalog = [tasksSnapshot, nullRateSnapshot, noPreviousSnapshot];

  function validate(
    suggestions: Array<{
      action?: string;
      title?: string;
      text?: string;
      evidence: Array<Record<string, unknown>>;
    }>,
    comparisonEligible = true,
  ) {
    return validateWeeklySuggestions({
      raw: { suggestions },
      catalog,
      comparisonEligible,
      weekStart: '2024-12-30',
    });
  }

  it('通过并补全证据快照，标题、行动与事实由服务端按枚举与指标生成', () => {
    const result = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [
          { metric: 'tasks_completed_days', scope: 'current', value: 2 },
          { metric: 'tasks_completed_days', scope: 'previous', value: 1 },
          { metric: 'tasks_completed_days', scope: 'comparison', value: 1 },
        ],
      },
    ]);
    expect(result.passed).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toEqual({
      id: 'weekly-2024-12-30-s1',
      title: '保持任务完成节奏（完成任务日次）',
      text:
        '完成任务日次本期（2024-12-30 至 2025-01-02）为 2；' +
        '完成任务日次上期（2024-12-23 至 2024-12-26）为 1；' +
        '完成任务日次本期（2024-12-30 至 2025-01-02）较上期（2024-12-23 至 2024-12-26）变化 +1。' +
        '可尝试：下周延续当前任务完成节奏，优先安排高价值任务。',
      evidence: [tasksSnapshot],
    });
  });

  it('未提供数值时由服务端按证据范围填入数值与区间', () => {
    const result = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [{ metric: 'tasks_completed_days' }],
      },
    ]);
    expect(result.passed).toBe(true);
    expect(result.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(result.suggestions[0]!.evidence[0]!.value).toBe(2);
    expect(result.suggestions[0]!.text).toBe(
      '完成任务日次本期（2024-12-30 至 2025-01-02）为 2。可尝试：下周延续当前任务完成节奏，优先安排高价值任务。',
    );
  });

  it('证据数值超出容差或引用未知指标时失败', () => {
    const wrongValue = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 9 }],
      },
    ]);
    expect(wrongValue.passed).toBe(false);
    expect(wrongValue.suggestions).toEqual([]);
    expect(wrongValue.issues.join('\n')).toContain('与聚合结果 2 不一致');

    const withinTolerance = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2.04 }],
      },
    ]);
    expect(withinTolerance.passed).toBe(true);

    const unknownMetric = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [{ metric: 'not_a_metric', scope: 'current', value: 2 }],
      },
    ]);
    expect(unknownMetric.passed).toBe(false);
    expect(unknownMetric.issues.join('\n')).toContain('未知指标 not_a_metric');
  });

  it('引用未知值、缺少上期数值或不可环比时失败', () => {
    const unknownCurrent = validate([
      {
        action: 'maintain_habit_quota',
        evidence: [{ metric: 'habit_quota_rate', scope: 'current' }],
      },
    ]);
    expect(unknownCurrent.passed).toBe(false);
    expect(unknownCurrent.issues.join('\n')).toContain('当前为未知值');

    const missingPrevious = validate([
      {
        action: 'protect_focus_time',
        evidence: [{ metric: 'focus_minutes_total', scope: 'previous', value: 62 }],
      },
    ]);
    expect(missingPrevious.passed).toBe(false);
    expect(missingPrevious.issues.join('\n')).toContain('缺少上期可比数值');

    const ineligible = validate(
      [
        {
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'comparison', value: 1 }],
        },
      ],
      false,
    );
    expect(ineligible.passed).toBe(false);
    expect(ineligible.issues.join('\n')).toContain('当前不可环比');
  });

  it('拒绝复审反例：中文数字标题与因果归因标题/行动均不通过', () => {
    // 复审反例 1、2 的标题入口：模型不能提供任何自由文本标题
    for (const title of ['本周完成任务日次为一，上周为二', '早起让任务完成量翻倍']) {
      const result = validate([
        {
          title,
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
        },
      ]);
      expect(result.passed, title).toBe(false);
      expect(result.suggestions).toEqual([]);
      const issues = result.issues.join('\n');
      expect(issues).toContain('title');
      expect(issues).toContain('不接受自由文本');
    }

    // 复审反例 1、2 的行动入口：自由文本不在行动枚举内一律拒绝
    for (const action of ['本周完成任务日次为一，上周为二', '早起让任务完成量翻倍', '继续早起']) {
      const result = validate([
        { action, evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }] },
      ]);
      expect(result.passed, action).toBe(false);
      expect(result.suggestions).toEqual([]);
      expect(result.issues.join('\n')).toContain('行动建议须为允许的行动枚举值');
    }
  });

  it('证据值按范围绑定校验：对调本期与上期数值仍失败', () => {
    const swappedEvidence = validate([
      {
        action: 'keep_task_rhythm',
        evidence: [
          { metric: 'tasks_completed_days', scope: 'current', value: 1 },
          { metric: 'tasks_completed_days', scope: 'previous', value: 2 },
        ],
      },
    ]);
    expect(swappedEvidence.passed).toBe(false);
    expect(swappedEvidence.suggestions).toEqual([]);
    const evidenceIssues = swappedEvidence.issues.join('\n');
    expect(evidenceIssues).toContain('数值 1 与聚合结果 2 不一致');
    expect(evidenceIssues).toContain('数值 2 与聚合结果 1 不一致');
  });

  it('行动枚举与证据指标不匹配时失败', () => {
    const mismatched = validate([
      {
        action: 'protect_focus_time',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
      },
    ]);
    expect(mismatched.passed).toBe(false);
    expect(mismatched.suggestions).toEqual([]);
    expect(mismatched.issues.join('\n')).toContain('证据指标与行动 protect_focus_time 不匹配');
  });

  it('结构校验：必须 1–3 条、证据 1–6 项、不允许额外字段，任一失败整批丢弃', () => {
    const valid = {
      action: 'keep_task_rhythm',
      evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
    };

    const empty = validate([]);
    expect(empty.passed).toBe(false);
    expect(empty.suggestions).toEqual([]);

    const tooMany = validate([valid, valid, valid, valid]);
    expect(tooMany.passed).toBe(false);
    expect(tooMany.issues.join('\n')).toContain('1–3');

    const noEvidence = validate([{ action: 'keep_task_rhythm', evidence: [] }]);
    expect(noEvidence.passed).toBe(false);

    const extraField = validate([
      {
        ...valid,
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2, raw: 'x' }],
      },
    ]);
    expect(extraField.passed).toBe(false);

    const partiallyInvalid = validate([
      valid,
      {
        title: '第二条有问题',
        action: 'keep_task_rhythm',
        evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
      },
    ]);
    expect(partiallyInvalid.passed).toBe(false);
    expect(partiallyInvalid.suggestions).toEqual([]);

    // 旧的自由文本字段不再接受，避免模型直接写事实叙述
    const legacyShape = validateWeeklySuggestions({
      raw: {
        suggestions: [
          {
            title: '节奏稳定',
            text: '本周完成任务日次为 2。',
            evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
          },
        ],
      },
      catalog,
      comparisonEligible: true,
      weekStart: '2024-12-30',
    });
    expect(legacyShape.passed).toBe(false);
    expect(legacyShape.suggestions).toEqual([]);
  });

  it('完全不合法的结构返回可读问题列表', () => {
    const result = validateWeeklySuggestions({
      raw: { suggestions: 'not-an-array' },
      catalog,
      comparisonEligible: true,
      weekStart: '2024-12-30',
    });
    expect(result.passed).toBe(false);
    expect(result.suggestions).toEqual([]);
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe('授权通道核对与用户隔离标识', () => {
  it('现有环境通道均不可用于周报 AI 解读', () => {
    const empty = inspectWeeklyAiChannels({});
    expect(empty.map((entry) => entry.name)).toEqual([
      'dashboard_basic_auth',
      'multica_bridge',
      'llm_inference_provider',
    ]);
    for (const entry of empty) {
      expect(entry.available).toBe(false);
      expect(entry.usable_for_interpretation).toBe(false);
    }

    const configured = inspectWeeklyAiChannels({
      DASHBOARD_BASIC_USER: 'admin',
      DASHBOARD_BASIC_PASSWORD: 'pw',
      MULTICA_API_TOKEN: 'token',
      OPENAI_API_KEY: 'key',
    });
    const byName = new Map(configured.map((entry) => [entry.name, entry]));
    expect(byName.get('dashboard_basic_auth')!.available).toBe(true);
    expect(byName.get('multica_bridge')!.available).toBe(true);
    expect(byName.get('llm_inference_provider')!.available).toBe(true);
    for (const entry of configured) {
      expect(entry.usable_for_interpretation).toBe(false);
    }
    expect(byName.get('dashboard_basic_auth')!.reason).toContain('访问鉴权');
    expect(byName.get('multica_bridge')!.reason).toContain('自动派单');
    expect(byName.get('llm_inference_provider')!.reason).toContain('WeeklyAiChannel');
  });

  it('用户标识优先级：受信头部 > Basic 用户名 > local，并限制长度', () => {
    expect(resolveDashboardUserId({}, {})).toBe('local');
    expect(resolveDashboardUserId({}, { DASHBOARD_BASIC_USER: ' admin ' })).toBe('basic:admin');
    expect(
      resolveDashboardUserId(
        { [DASHBOARD_USER_HEADER]: 'alice' },
        { DASHBOARD_BASIC_USER: 'admin' },
      ),
    ).toBe('alice');
    expect(resolveDashboardUserId({ [DASHBOARD_USER_HEADER]: ['bob', 'alice'] }, {})).toBe('bob');
    expect(resolveDashboardUserId({ [DASHBOARD_USER_HEADER]: 'x'.repeat(200) }, {})).toHaveLength(128);
    expect(basicDashboardUserId(' admin ')).toBe('basic:admin');
  });

  it('Vercel 入口开启 Basic Auth 时覆盖客户端伪造的用户标识，未开启时移除', () => {
    const previousUser = process.env.DASHBOARD_BASIC_USER;
    const previousPassword = process.env.DASHBOARD_BASIC_PASSWORD;
    const restore = () => {
      if (previousUser === undefined) delete process.env.DASHBOARD_BASIC_USER;
      else process.env.DASHBOARD_BASIC_USER = previousUser;
      if (previousPassword === undefined) delete process.env.DASHBOARD_BASIC_PASSWORD;
      else process.env.DASHBOARD_BASIC_PASSWORD = previousPassword;
    };

    try {
      process.env.DASHBOARD_BASIC_USER = 'admin';
      process.env.DASHBOARD_BASIC_PASSWORD = 'secret';
      const withAuth = { headers: { [DASHBOARD_USER_HEADER]: 'spoofed' } as Record<string, string | undefined> };
      applyDashboardUserScope(withAuth);
      expect(withAuth.headers[DASHBOARD_USER_HEADER]).toBe('basic:admin');

      delete process.env.DASHBOARD_BASIC_PASSWORD;
      const withoutAuth = { headers: { [DASHBOARD_USER_HEADER]: 'spoofed' } as Record<string, string | undefined> };
      applyDashboardUserScope(withoutAuth);
      expect(DASHBOARD_USER_HEADER in withoutAuth.headers).toBe(false);
    } finally {
      restore();
    }
  });
});

describe('周报 HTTP 接口', () => {
  let env: ServiceEnv;
  let mock: MockChannel;
  let guards: Guards;
  let app: FastifyInstance;

  beforeEach(async () => {
    env = await setupService();
    mock = createMockChannel();
    guards = createGuards();
    app = buildApp({
      db: env.db,
      dataDir: env.dataDir,
      dispatcher: guards.dispatcher,
      bridge: guards.bridge,
      weeklyAiChannel: mock.channel,
      now: () => NOW_MS,
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await env.cleanup();
  });

  async function getReport(url: string, user?: string) {
    const res = await app.inject({
      method: 'GET',
      url,
      headers: user ? { [DASHBOARD_USER_HEADER]: user } : {},
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  async function postAi(payload: Record<string, unknown> | undefined, user?: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/insights/weekly-report/ai',
      headers: user ? { [DASHBOARD_USER_HEADER]: user } : {},
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  it('GET 返回基础周报与接口契约，不触发模型、派单或 bridge', async () => {
    const res = await getReport('/api/insights/weekly-report', 'alice');
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    const data = res.body.data as WeeklyReportResponse;

    expect(data.meta).toEqual({ today: '2025-01-02', timezone: 'Asia/Shanghai', offset_minutes: 480 });
    expect(data.week).toMatchObject({
      week_start: '2024-12-30',
      week_end: '2025-01-05',
      effective_end: '2025-01-02',
      status: 'in_progress',
      is_current_week: true,
    });
    expect(data.ai).toMatchObject({
      status: 'not_generated',
      channel: { configured: true, name: 'mock-llm' },
      from_cache: false,
      suggestions: [],
    });
    expect(data.sections.achievements).toHaveLength(9);
    expect(data.sections.changes.deltas).toHaveLength(11);
    expect(data.sections.growth_highlights.length).toBeGreaterThan(0);
    expect(data.sections.leftovers).toHaveLength(5);
    expect(data.period.facts.recorded_days).toBe(4);
    expect(mock.calls).toHaveLength(0);
    expect(guards.dispatchCalls).toHaveLength(0);
    expect(guards.bridgeCalls).toHaveLength(0);
  });

  it('POST 主动生成后返回证据区间，重复调用与 GET 均读取缓存', async () => {
    const first = await postAi({}, 'alice');
    expect(first.status).toBe(200);
    const data = first.body.data as WeeklyReportResponse;
    expect(data.ai.status).toBe('generated');
    expect(data.ai.from_cache).toBe(false);
    expect(data.ai.suggestions).toHaveLength(1);
    const suggestion = data.ai.suggestions[0]!;
    expect(suggestion.title).toBe('保持任务完成节奏（完成任务日次）');
    expect(suggestion.evidence[0]).toMatchObject({
      metric: 'tasks_completed_days',
      label: '完成任务日次',
      value: 2,
      previous_value: 1,
      delta: 1,
      current_interval: { start: '2024-12-30', end: '2025-01-02' },
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    });
    expect(mock.calls).toHaveLength(1);

    const second = await postAi({}, 'alice');
    expect(second.status).toBe(200);
    expect(second.body.data.ai).toMatchObject({
      status: 'generated',
      from_cache: true,
      generated_at: data.ai.generated_at,
    });
    expect(second.body.data.ai.suggestions).toEqual(data.ai.suggestions);
    expect(mock.calls).toHaveLength(1);

    const opened = await getReport('/api/insights/weekly-report', 'alice');
    expect(opened.status).toBe(200);
    expect(opened.body.data.ai).toMatchObject({ status: 'generated', from_cache: true });
    expect(opened.body.data.ai.suggestions).toEqual(data.ai.suggestions);
    expect(mock.calls).toHaveLength(1);

    expect(guards.dispatchCalls).toHaveLength(0);
    expect(guards.bridgeCalls).toHaveLength(0);
  });

  it('按 x-dashboard-user 与自然周隔离缓存', async () => {
    const alice = await postAi({}, 'alice');
    expect(alice.body.data.ai.from_cache).toBe(false);
    expect(mock.calls).toHaveLength(1);

    const bobOpen = await getReport('/api/insights/weekly-report', 'bob');
    expect(bobOpen.body.data.ai.status).toBe('not_generated');
    expect(bobOpen.body.data.ai.suggestions).toEqual([]);

    const bob = await postAi({}, 'bob');
    expect(bob.body.data.ai.from_cache).toBe(false);
    expect(bob.body.data.ai.suggestions[0].title).not.toBe(alice.body.data.ai.suggestions[0].title);
    expect(mock.calls).toHaveLength(2);

    const normalized = await getReport('/api/insights/weekly-report?week_start=2025-01-01', 'alice');
    expect(normalized.body.data.week.week_start).toBe('2024-12-30');
    expect(normalized.body.data.ai).toMatchObject({ status: 'generated', from_cache: true });

    const pastOpen = await getReport('/api/insights/weekly-report?week_start=2024-12-23', 'alice');
    expect(pastOpen.body.data.week).toMatchObject({
      week_start: '2024-12-23',
      week_end: '2024-12-29',
      status: 'completed',
      is_current_week: false,
    });
    expect(pastOpen.body.data.ai.status).toBe('not_generated');

    const past = await postAi({ week_start: '2024-12-23' }, 'alice');
    expect(past.body.data.ai.status).toBe('generated');
    expect(past.body.data.ai.from_cache).toBe(false);
    expect(past.body.data.ai.suggestions[0].evidence[0]).toMatchObject({
      metric: 'tasks_completed_days',
      value: 1,
      current_interval: { start: '2024-12-23', end: '2024-12-29' },
    });
    expect(mock.calls).toHaveLength(3);
    expect(await cachedRows(env.db)).toHaveLength(3);
  });

  it('样本不足时返回基础周报与 insufficient_data，不调用模型', async () => {
    const res = await postAi({ week_start: '2024-12-09' }, 'alice');
    expect(res.status).toBe(200);
    const data = res.body.data as WeeklyReportResponse;
    expect(data.week.week_start).toBe('2024-12-09');
    expect(data.period.facts.recorded_days).toBeLessThan(3);
    expect(data.ai.status).toBe('insufficient_data');
    expect(data.ai.message).toMatch(/样本不足/);
    expect(data.ai.suggestions).toEqual([]);
    expect(data.sections.achievements).toHaveLength(9);
    expect(mock.calls).toHaveLength(0);
    expect(await cachedRows(env.db)).toHaveLength(0);

    const opened = await getReport('/api/insights/weekly-report?week_start=2024-12-09', 'alice');
    expect(opened.status).toBe(200);
    expect(opened.body.data.sections.changes.eligible).toBe(false);
    expect(opened.body.data.sections.changes.note).toContain('暂不可直接环比');
    for (const item of opened.body.data.sections.changes.deltas as WeeklyReportMetricSnapshot[]) {
      expect(item.delta, item.metric).toBeNull();
    }
  });

  it('校验失败时保留基础周报并给出问题列表，不写入缓存', async () => {
    mock.setGenerate(() => ({
      suggestions: [
        {
          action: 'keep_task_rhythm',
          evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 99 }],
        },
      ],
    }));
    const res = await postAi({}, 'carol');
    expect(res.status).toBe(200);
    const data = res.body.data as WeeklyReportResponse;
    expect(data.ai.status).toBe('validation_failed');
    expect(data.ai.validation?.passed).toBe(false);
    expect(data.ai.validation?.issues.length).toBeGreaterThan(0);
    expect(data.ai.suggestions).toEqual([]);
    expect(data.sections.achievements).toHaveLength(9);
    expect(mock.calls).toHaveLength(1);
    expect(await cachedRows(env.db)).toHaveLength(0);
  });

  it('未配置授权通道时 GET/POST 都返回 no_authorization 且保留基础周报', async () => {
    const noAuthApp = buildApp({
      db: env.db,
      dataDir: env.dataDir,
      dispatcher: guards.dispatcher,
      bridge: guards.bridge,
      weeklyAiChannel: null,
      now: () => NOW_MS,
    });
    await noAuthApp.ready();
    try {
      const getRes = await noAuthApp.inject({
        method: 'GET',
        url: '/api/insights/weekly-report',
        headers: { [DASHBOARD_USER_HEADER]: 'dave' },
      });
      expect(getRes.statusCode).toBe(200);
      const getData = JSON.parse(getRes.body).data as WeeklyReportResponse;
      expect(getData.ai).toMatchObject({
        status: 'no_authorization',
        channel: { configured: false, name: null },
        suggestions: [],
      });
      expect(getData.sections.achievements).toHaveLength(9);

      const postRes = await noAuthApp.inject({
        method: 'POST',
        url: '/api/insights/weekly-report/ai',
        headers: { [DASHBOARD_USER_HEADER]: 'dave' },
        payload: {},
      });
      expect(postRes.statusCode).toBe(200);
      const postData = JSON.parse(postRes.body).data as WeeklyReportResponse;
      expect(postData.ai.status).toBe('no_authorization');
      expect(postData.ai.message).toContain('基础周报');
      expect(postData.ai.suggestions).toEqual([]);
      expect(await cachedRows(env.db)).toHaveLength(0);
      expect(mock.calls).toHaveLength(0);
      expect(guards.dispatchCalls).toHaveLength(0);
      expect(guards.bridgeCalls).toHaveLength(0);
    } finally {
      await noAuthApp.close();
    }
  });

  it('非法参数与未来自然周返回 400 错误契约', async () => {
    const future = await getReport('/api/insights/weekly-report?week_start=2025-01-06', 'alice');
    expect(future.status).toBe(400);
    expect(future.body.error).toEqual({ code: 'BAD_REQUEST', message: '不支持查看未来自然周的周报' });

    const futurePost = await postAi({ week_start: '2025-01-06' }, 'alice');
    expect(futurePost.status).toBe(400);
    expect(futurePost.body.error.code).toBe('BAD_REQUEST');

    const badDate = await getReport('/api/insights/weekly-report?week_start=2025-13-40', 'alice');
    expect(badDate.status).toBe(400);
    expect(badDate.body.error.code).toBe('VALIDATION_ERROR');

    const badPost = await postAi({ week_start: 'not-a-date' }, 'alice');
    expect(badPost.status).toBe(400);
    expect(badPost.body.error.code).toBe('VALIDATION_ERROR');

    const extraField = await postAi({ week_start: '2024-12-30', extra: true }, 'alice');
    expect(extraField.status).toBe(400);
    expect(extraField.body.error.code).toBe('VALIDATION_ERROR');

    const unknownQuery = await getReport('/api/insights/weekly-report?foo=bar', 'alice');
    expect(unknownQuery.status).toBe(400);
    expect(unknownQuery.body.error.code).toBe('VALIDATION_ERROR');
  });
});
