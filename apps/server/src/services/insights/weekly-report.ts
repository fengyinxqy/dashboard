import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  INSIGHTS_OFFSET_MINUTES,
  INSIGHTS_TIMEZONE,
  WEEKLY_ACTION_IDS,
  WEEKLY_ACTION_PRESETS,
  WEEKLY_AI_MIN_RECORDED_DAYS,
  WEEKLY_SUGGESTION_MAX,
  WEEKLY_SUGGESTION_MIN,
  type InsightsComparisonReason,
  type InsightsComparisonRule,
  type InsightsPeriod,
  type InsightsPeriodFacts,
  type InsightsPeriodQuery,
  type InsightsRate,
  type WeeklyActionId,
  type WeeklyAiStatus,
  type WeeklyMetricKey,
  type WeeklyReportAiState,
  type WeeklyReportDeltaUnit,
  type WeeklyReportHighlight,
  type WeeklyReportInterval,
  type WeeklyReportMetricSnapshot,
  type WeeklyReportQuery,
  type WeeklyReportResponse,
  type WeeklyReportSections,
  type WeeklyReportSuggestion,
} from '@dashboard/shared';
import type { Db } from '../../db';
import { nowIso } from '../../dates';
import { AppError } from '../../errors';
import { WeeklyAiChannelError } from './ai-channel';
import { getInsightsPeriod } from './compute';
import { localDateFromMs, mondayOf, roundTo, sundayOf } from './time';

// ---------- 用户隔离 ----------

export const DASHBOARD_USER_HEADER = 'x-dashboard-user';

export function basicDashboardUserId(username: string): string {
  return `basic:${username.trim()}`;
}

/**
 * 缓存用户标识：优先使用受信入口（Vercel Basic Auth 处理器）写入的头部，
 * 否则回退 DASHBOARD_BASIC_USER，再回退单用户本地模式。
 */
export function resolveDashboardUserId(
  headers: Record<string, string | string[] | undefined>,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = headers[DASHBOARD_USER_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  if (trimmed) return trimmed.slice(0, 128);
  const basic = env.DASHBOARD_BASIC_USER?.trim();
  return basic ? basicDashboardUserId(basic) : 'local';
}

// ---------- 授权通道核对 ----------

export interface WeeklyAiChannelCheckEntry {
  name: string;
  available: boolean;
  usable_for_interpretation: boolean;
  reason: string;
}

/**
 * 核对仓库现有的授权/凭据通道，判断能否用于周报 AI 解读。
 * 结论：现有通道均不可用于文本生成——Basic Auth 只做访问鉴权；
 * Multica 通道只能创建 issue/评论（用于解读会触发自动派单/发送）；仓库未接入任何模型调用适配器。
 */
export function inspectWeeklyAiChannels(env: NodeJS.ProcessEnv = process.env): WeeklyAiChannelCheckEntry[] {
  const basic = Boolean(env.DASHBOARD_BASIC_USER?.trim() && env.DASHBOARD_BASIC_PASSWORD);
  const multica = Boolean(env.MULTICA_API_TOKEN?.trim());
  const llm = Boolean(
    env.OPENAI_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim() || env.DEEPSEEK_API_KEY?.trim(),
  );
  return [
    {
      name: 'dashboard_basic_auth',
      available: basic,
      usable_for_interpretation: false,
      reason: basic
        ? '仅用于访问鉴权，不具备文本生成能力，不能作为 AI 解读通道'
        : '未配置 DASHBOARD_BASIC_USER / DASHBOARD_BASIC_PASSWORD',
    },
    {
      name: 'multica_bridge',
      available: multica,
      usable_for_interpretation: false,
      reason: multica
        ? '仅支持 issue / 评论桥接，用于解读会触发自动派单或发送，违反“不自动派单或发送”约束'
        : '未配置 MULTICA_API_TOKEN / 本地 Multica CLI 通道',
    },
    {
      name: 'llm_inference_provider',
      available: llm,
      usable_for_interpretation: false,
      reason: llm
        ? '检测到模型密钥环境变量，但仓库未接入对应调用适配器，需显式注入授权通道 WeeklyAiChannel'
        : '未配置模型服务凭据与调用适配器',
    },
  ];
}

// ---------- AI 通道契约（仅聚合值） ----------

export interface WeeklyAiInput {
  week: WeeklyReportResponse['week'];
  comparison: {
    eligible: boolean;
    rule: InsightsComparisonRule;
    previous_interval: WeeklyReportInterval | null;
    reasons: InsightsComparisonReason[];
  };
  recorded_days: number;
  /** 仅包含聚合指标，不含任务标题、笔记、复盘原文等私密内容 */
  metrics: WeeklyReportMetricSnapshot[];
}

export interface WeeklyAiCompletionInput {
  system: string;
  user: string;
}

export interface WeeklyAiChannel {
  suggestBuffer?(metrics: { samples: number; medianRatio: number; availableMinutes: number; loadMinutes: number }): Promise<unknown>;
  /** v1.4 自然语言拆解复用同一模型通道：按给定系统/用户提示词返回解析后的 JSON */
  complete?(input: WeeklyAiCompletionInput): Promise<unknown>;
  readonly name: string;
  generate(input: WeeklyAiInput): Promise<unknown>;
}

const rawEvidenceSchema = z
  .object({
    metric: z.string().min(1, '证据需指定指标'),
    scope: z.enum(['current', 'previous', 'comparison']).optional(),
    value: z.number().finite('证据数值需为有限数').nullable().optional(),
  })
  .strict();

/**
 * 模型只允许从预置行动枚举中选择，并引用聚合指标证据；
 * 标题与行动文案完全由服务端按行动枚举与指标生成，模型不输出任何自由文本。
 * 行动枚举与预设定义在 @dashboard/shared（校验器与模型提示词共用），这里保留导出兼容既有引用。
 */
export { WEEKLY_ACTION_IDS, type WeeklyActionId };

const rawSuggestionSchema = z
  .object({
    action: z.enum(WEEKLY_ACTION_IDS, {
      errorMap: () => ({ message: '行动建议须为允许的行动枚举值，不接受自由文本' }),
    }),
    evidence: z
      .array(rawEvidenceSchema)
      .min(1, '每条建议至少需要 1 项证据')
      .max(6, '每条建议最多引用 6 项证据'),
  })
  .strict();

const rawOutputSchema = z
  .object({
    suggestions: z
      .array(rawSuggestionSchema)
      .min(WEEKLY_SUGGESTION_MIN, `建议数量需为 ${WEEKLY_SUGGESTION_MIN}–${WEEKLY_SUGGESTION_MAX} 条`)
      .max(WEEKLY_SUGGESTION_MAX, `建议数量需为 ${WEEKLY_SUGGESTION_MIN}–${WEEKLY_SUGGESTION_MAX} 条`),
  })
  .strict();

const NUMBER_TOLERANCE = 0.05;
const MAX_VALIDATION_ISSUES = 10;
const DEFAULT_PROVIDER_TIMEOUT_MS = 15_000;

// ---------- 指标目录 ----------

interface MetricDefinition {
  label: string;
  unit: 'count' | 'minutes' | 'percent';
}

const METRIC_DEFINITIONS: Record<WeeklyMetricKey, MetricDefinition> = {
  recorded_days: { label: '已记录日数', unit: 'count' },
  tasks_planned_days: { label: '计划任务日次', unit: 'count' },
  tasks_completed_days: { label: '完成任务日次', unit: 'count' },
  task_completion_rate: { label: '任务完成率', unit: 'percent' },
  unique_tasks_planned: { label: '涉及计划任务数', unit: 'count' },
  unique_tasks_completed: { label: '完成唯一任务数', unit: 'count' },
  unique_task_completion_rate: { label: '唯一任务完成率', unit: 'percent' },
  planned_task_minutes: { label: '计划任务时长', unit: 'minutes' },
  task_focus_minutes: { label: '任务专注时长', unit: 'minutes' },
  standalone_focus_minutes: { label: '独立专注时长', unit: 'minutes' },
  focus_minutes_total: { label: '总专注时长', unit: 'minutes' },
  focus_ratio: { label: '专注计划比', unit: 'percent' },
  tasks_without_time: { label: '未计时任务日次', unit: 'count' },
  time_recorded_rate: { label: '计时覆盖率', unit: 'percent' },
  habit_checkins: { label: '习惯打卡次数', unit: 'count' },
  habit_quota_done: { label: '习惯配额达成', unit: 'count' },
  habit_quota_expected: { label: '习惯配额应达', unit: 'count' },
  habit_quota_rate: { label: '习惯配额达成率', unit: 'percent' },
  ai_archived_deliveries: { label: 'AI 归档交付数', unit: 'count' },
  ai_cycle_median_minutes: { label: 'AI 交付周期中位数', unit: 'minutes' },
  ai_returned_events: { label: 'AI 退回次数', unit: 'count' },
  deferred_task_days: { label: '延期任务日次', unit: 'count' },
  cancelled_task_days: { label: '取消任务日次', unit: 'count' },
  review_final_days: { label: '定稿复盘天数', unit: 'count' },
  review_draft_days: { label: '草稿复盘天数', unit: 'count' },
  review_skipped_days: { label: '跳过复盘天数', unit: 'count' },
  review_no_review_days: { label: '未复盘天数', unit: 'count' },
  review_pending_days: { label: '待处理复盘天数', unit: 'count' },
  review_final_rate: { label: '复盘定稿率', unit: 'percent' },
  review_any_rate: { label: '复盘覆盖率', unit: 'percent' },
};

const CATALOG_ORDER: readonly WeeklyMetricKey[] = [
  'recorded_days',
  'tasks_planned_days',
  'tasks_completed_days',
  'task_completion_rate',
  'unique_tasks_planned',
  'unique_tasks_completed',
  'unique_task_completion_rate',
  'planned_task_minutes',
  'task_focus_minutes',
  'standalone_focus_minutes',
  'focus_minutes_total',
  'focus_ratio',
  'tasks_without_time',
  'time_recorded_rate',
  'habit_checkins',
  'habit_quota_done',
  'habit_quota_expected',
  'habit_quota_rate',
  'ai_archived_deliveries',
  'ai_cycle_median_minutes',
  'ai_returned_events',
  'deferred_task_days',
  'cancelled_task_days',
  'review_final_days',
  'review_draft_days',
  'review_skipped_days',
  'review_no_review_days',
  'review_pending_days',
  'review_final_rate',
  'review_any_rate',
];

const ACHIEVEMENT_KEYS: readonly WeeklyMetricKey[] = [
  'tasks_completed_days',
  'tasks_planned_days',
  'task_completion_rate',
  'focus_minutes_total',
  'habit_checkins',
  'habit_quota_rate',
  'review_final_days',
  'review_final_rate',
  'ai_archived_deliveries',
];

const CHANGE_KEYS: readonly WeeklyMetricKey[] = [
  'tasks_completed_days',
  'tasks_planned_days',
  'task_completion_rate',
  'focus_minutes_total',
  'focus_ratio',
  'habit_quota_rate',
  'review_final_rate',
  'ai_archived_deliveries',
  'ai_cycle_median_minutes',
  'deferred_task_days',
  'cancelled_task_days',
];

const LEFTOVER_KEYS: readonly WeeklyMetricKey[] = [
  'deferred_task_days',
  'cancelled_task_days',
  'tasks_without_time',
  'review_pending_days',
  'ai_returned_events',
];

const GROWTH_DELTA_KEYS: readonly WeeklyMetricKey[] = [
  'tasks_completed_days',
  'task_completion_rate',
  'focus_minutes_total',
  'habit_quota_rate',
  'review_final_rate',
];

const COMPARISON_REASON_LABELS: Record<InsightsComparisonReason['code'], string> = {
  empty_current_window: '当前区间为空',
  current_before_coverage: '当前区间早于数据覆盖',
  current_unrecorded: '当前区间含未记录日',
  previous_before_coverage: '比较区间早于数据覆盖',
  previous_unrecorded: '比较区间含未记录日',
  previous_future: '比较区间晚于今天',
  current_no_recorded_days: '当前区间无已记录日',
  previous_no_recorded_days: '比较区间无已记录日',
};

interface CatalogContext {
  facts: InsightsPeriodFacts;
  previous: InsightsPeriodFacts | null;
  eligible: boolean;
  currentInterval: WeeklyReportInterval;
  previousInterval: WeeklyReportInterval | null;
  unknownReason: string | null;
}

function metricLabel(metric: WeeklyMetricKey): string {
  return METRIC_DEFINITIONS[metric].label;
}

function metricUnit(metric: WeeklyMetricKey): 'count' | 'minutes' | 'percent' {
  return METRIC_DEFINITIONS[metric].unit;
}

function deltaUnitFor(unit: 'count' | 'minutes' | 'percent'): WeeklyReportDeltaUnit {
  return unit === 'percent' ? 'percentage_points' : unit;
}

function computeDelta(
  eligible: boolean,
  current: number | null,
  previous: number | null,
): number | null {
  if (!eligible || current === null || previous === null) return null;
  return roundTo(current - previous, 1);
}

function nullReasonFor(value: number | null, unknownReason: string | null, fallback = 'missing_value'): string | null {
  if (value !== null) return null;
  return unknownReason ?? fallback;
}

function countMetric(ctx: CatalogContext, metric: WeeklyMetricKey, value: number | null, previousValue: number | null): WeeklyReportMetricSnapshot {
  const unit = metricUnit(metric);
  const delta = computeDelta(ctx.eligible, value, previousValue);
  return {
    metric,
    label: metricLabel(metric),
    unit,
    value,
    numerator: null,
    denominator: null,
    null_reason: nullReasonFor(value, ctx.unknownReason),
    current_interval: ctx.currentInterval,
    previous_interval: ctx.previousInterval,
    previous_value: previousValue,
    previous_null_reason: nullReasonFor(previousValue, ctx.previous ? ctx.previous.unknown_reason : null),
    delta,
    delta_unit: delta === null ? null : deltaUnitFor(unit),
  };
}

function rateMetric(ctx: CatalogContext, metric: WeeklyMetricKey, rate: InsightsRate, previousRate: InsightsRate | null | undefined): WeeklyReportMetricSnapshot {
  const previousValue = previousRate ? previousRate.value : null;
  const delta = computeDelta(ctx.eligible, rate.value, previousValue);
  return {
    metric,
    label: metricLabel(metric),
    unit: 'percent',
    value: rate.value,
    numerator: rate.numerator,
    denominator: rate.denominator,
    null_reason: rate.null_reason ?? nullReasonFor(rate.value, ctx.unknownReason, 'zero_denominator'),
    current_interval: ctx.currentInterval,
    previous_interval: ctx.previousInterval,
    previous_value: previousValue,
    previous_null_reason: previousRate ? (previousRate.null_reason ?? nullReasonFor(previousValue, ctx.previous?.unknown_reason ?? null, 'zero_denominator')) : null,
    delta,
    delta_unit: delta === null ? null : 'percentage_points',
  };
}

function buildCatalog(period: InsightsPeriod): WeeklyReportMetricSnapshot[] {
  const facts = period.facts;
  const comparison = period.comparison;
  const previous = comparison.previous?.facts ?? null;
  const eligible = comparison.eligible;
  const ctx: CatalogContext = {
    facts,
    previous,
    eligible,
    currentInterval: { start: period.start, end: period.effective_end },
    previousInterval: comparison.previous ? { start: comparison.previous.start, end: comparison.previous.end } : null,
    unknownReason: facts.unknown_reason,
  };

  const prevUnknown = previous?.unknown_reason ?? null;
  const snapshotOf = (metric: WeeklyMetricKey): WeeklyReportMetricSnapshot => {
    switch (metric) {
      case 'recorded_days':
        return countMetric(ctx, metric, facts.recorded_days, previous?.recorded_days ?? null);
      case 'tasks_planned_days':
        return countMetric(ctx, metric, facts.tasks_planned_days, previous?.tasks_planned_days ?? null);
      case 'tasks_completed_days':
        return countMetric(ctx, metric, facts.tasks_completed_days, previous?.tasks_completed_days ?? null);
      case 'task_completion_rate':
        return rateMetric(ctx, metric, facts.task_completion_rate, previous?.task_completion_rate);
      case 'unique_tasks_planned':
        return countMetric(ctx, metric, facts.unique_tasks_planned, previous?.unique_tasks_planned ?? null);
      case 'unique_tasks_completed':
        return countMetric(ctx, metric, facts.unique_tasks_completed, previous?.unique_tasks_completed ?? null);
      case 'unique_task_completion_rate':
        return rateMetric(ctx, metric, facts.unique_task_completion_rate, previous?.unique_task_completion_rate);
      case 'planned_task_minutes':
        return countMetric(ctx, metric, facts.planned_task_minutes, previous?.planned_task_minutes ?? null);
      case 'task_focus_minutes':
        return countMetric(ctx, metric, facts.task_focus_minutes, previous?.task_focus_minutes ?? null);
      case 'standalone_focus_minutes':
        return countMetric(ctx, metric, facts.standalone_focus_minutes, previous?.standalone_focus_minutes ?? null);
      case 'focus_minutes_total':
        return countMetric(ctx, metric, facts.focus_minutes_total, previous?.focus_minutes_total ?? null);
      case 'focus_ratio':
        return rateMetric(ctx, metric, facts.focus_ratio, previous?.focus_ratio);
      case 'tasks_without_time':
        return countMetric(ctx, metric, facts.tasks_without_time, previous?.tasks_without_time ?? null);
      case 'time_recorded_rate':
        return rateMetric(ctx, metric, facts.time_recorded_rate, previous?.time_recorded_rate);
      case 'habit_checkins':
        return countMetric(ctx, metric, facts.habit_checkins, previous?.habit_checkins ?? null);
      case 'habit_quota_done':
        return countMetric(ctx, metric, facts.habit_quota.done, previous ? previous.habit_quota.done : null);
      case 'habit_quota_expected':
        return countMetric(ctx, metric, facts.habit_quota.expected, previous ? previous.habit_quota.expected : null);
      case 'habit_quota_rate':
        return rateMetric(ctx, metric, facts.habit_quota.rate, previous?.habit_quota.rate);
      case 'ai_archived_deliveries':
        return countMetric(ctx, metric, facts.ai.archived_deliveries, previous?.ai.archived_deliveries ?? null);
      case 'ai_cycle_median_minutes': {
        const value = facts.ai.cycle_median_minutes;
        const previousValue = previous?.ai.cycle_median_minutes ?? null;
        const snapshot = countMetric(ctx, metric, value, previousValue);
        if (value === null && facts.ai.unknown_reason === null) snapshot.null_reason = 'no_cycle_samples';
        if (previousValue === null && previous && previous.ai.unknown_reason === null) {
          snapshot.previous_null_reason = 'no_cycle_samples';
        }
        return snapshot;
      }
      case 'ai_returned_events':
        return countMetric(ctx, metric, facts.ai.returned_events, previous?.ai.returned_events ?? null);
      case 'deferred_task_days':
        return countMetric(ctx, metric, facts.deferred_task_days, previous?.deferred_task_days ?? null);
      case 'cancelled_task_days':
        return countMetric(ctx, metric, facts.cancelled_task_days, previous?.cancelled_task_days ?? null);
      case 'review_final_days':
        return countMetric(ctx, metric, facts.review.final_days, previous?.review.final_days ?? null);
      case 'review_draft_days':
        return countMetric(ctx, metric, facts.review.draft_days, previous?.review.draft_days ?? null);
      case 'review_skipped_days':
        return countMetric(ctx, metric, facts.review.skipped_days, previous?.review.skipped_days ?? null);
      case 'review_no_review_days':
        return countMetric(ctx, metric, facts.review.no_review_days, previous?.review.no_review_days ?? null);
      case 'review_pending_days': {
        const value =
          facts.review.draft_days === null || facts.review.no_review_days === null
            ? null
            : facts.review.draft_days + facts.review.no_review_days;
        const previousValue =
          previous && previous.review.draft_days !== null && previous.review.no_review_days !== null
            ? previous.review.draft_days + previous.review.no_review_days
            : null;
        const snapshot = countMetric(ctx, metric, value, previousValue);
        if (value === null && facts.unknown_reason === null) snapshot.null_reason = 'no_recorded_days';
        if (previousValue === null && previous && prevUnknown === null) snapshot.previous_null_reason = 'no_recorded_days';
        return snapshot;
      }
      case 'review_final_rate':
        return rateMetric(ctx, metric, facts.review.final_rate, previous?.review.final_rate);
      case 'review_any_rate':
        return rateMetric(ctx, metric, facts.review.any_rate, previous?.review.any_rate);
    }
  };
  return CATALOG_ORDER.map(snapshotOf);
}

// ---------- 基础周报 ----------

function formatValue(value: number | null, unit: 'count' | 'minutes' | 'percent'): string {
  if (value === null) return '暂无数据';
  if (unit === 'percent') return `${value}%`;
  if (unit === 'minutes') return `${value} 分钟`;
  return `${value}`;
}

function formatDelta(snapshot: WeeklyReportMetricSnapshot): string {
  if (snapshot.delta === null) return '暂无可比变化';
  const sign = snapshot.delta > 0 ? '+' : '';
  if (snapshot.delta_unit === 'percentage_points') return `${sign}${snapshot.delta} 个百分点`;
  if (snapshot.delta_unit === 'minutes') return `${sign}${snapshot.delta} 分钟`;
  return `${sign}${snapshot.delta}`;
}

function buildGrowthHighlights(catalog: Map<WeeklyMetricKey, WeeklyReportMetricSnapshot>, eligible: boolean): WeeklyReportHighlight[] {
  const highlights: WeeklyReportHighlight[] = [];
  if (eligible) {
    for (const key of GROWTH_DELTA_KEYS) {
      const snapshot = catalog.get(key);
      if (!snapshot || snapshot.delta === null || snapshot.delta <= 0) continue;
      if (snapshot.value === null || snapshot.previous_value === null) continue;
      highlights.push({
        key: `delta_${key}`,
        title: `${snapshot.label}较上周同期上升`,
        text: `${snapshot.label}：本周 ${formatValue(snapshot.value, snapshot.unit)}，上周同期 ${formatValue(snapshot.previous_value, snapshot.unit)}，变化 ${formatDelta(snapshot)}。`,
        evidence: [snapshot],
      });
      if (highlights.length >= 3) return highlights;
    }
  }

  const quotaDone = catalog.get('habit_quota_done');
  const quotaExpected = catalog.get('habit_quota_expected');
  const quotaRate = catalog.get('habit_quota_rate');
  if (
    quotaDone?.value !== null &&
    quotaDone !== undefined &&
    quotaExpected?.value !== null &&
    quotaExpected !== undefined &&
    quotaExpected.value > 0 &&
    quotaDone.value === quotaExpected.value &&
    quotaRate
  ) {
    highlights.push({
      key: 'habit_quota_full',
      title: '习惯配额全部达成',
      text: `习惯配额达成 ${quotaDone.value}/${quotaExpected.value}（${formatValue(quotaRate.value, 'percent')}）。`,
      evidence: [quotaRate, quotaDone, quotaExpected],
    });
  }

  const recorded = catalog.get('recorded_days');
  const finalDays = catalog.get('review_final_days');
  const finalRate = catalog.get('review_final_rate');
  if (
    recorded &&
    finalDays &&
    finalRate &&
    recorded.value !== null &&
    recorded.value > 0 &&
    finalDays.value !== null &&
    finalDays.value === recorded.value
  ) {
    highlights.push({
      key: 'review_final_all',
      title: '已记录日全部完成复盘定稿',
      text: `已记录 ${recorded.value} 天全部完成复盘定稿（定稿率 ${formatValue(finalRate.value, 'percent')}）。`,
      evidence: [finalRate, finalDays, recorded],
    });
  }

  return highlights.slice(0, 3);
}

function buildSections(period: InsightsPeriod, catalog: WeeklyReportMetricSnapshot[]): WeeklyReportSections {
  const byKey = new Map(catalog.map((item) => [item.metric, item]));
  const pick = (keys: readonly WeeklyMetricKey[]): WeeklyReportMetricSnapshot[] =>
    keys.map((key) => byKey.get(key)).filter((item): item is WeeklyReportMetricSnapshot => item !== undefined);

  const comparison = period.comparison;
  const previousInterval = comparison.previous
    ? { start: comparison.previous.start, end: comparison.previous.end }
    : null;

  let note: string | null = null;
  if (!comparison.eligible) {
    const labels = comparison.reasons.map((reason) => COMPARISON_REASON_LABELS[reason.code]);
    const unique = [...new Set(labels)];
    note = unique.length > 0
      ? `暂不可直接环比：${unique.join('、')}；不展示变化结论。`
      : '暂不可直接环比；不展示变化结论。';
  }

  return {
    achievements: pick(ACHIEVEMENT_KEYS),
    changes: {
      eligible: comparison.eligible,
      rule: comparison.rule,
      previous_interval: previousInterval,
      reasons: comparison.reasons,
      deltas: pick(CHANGE_KEYS),
      note,
    },
    growth_highlights: buildGrowthHighlights(byKey, comparison.eligible),
    leftovers: pick(LEFTOVER_KEYS),
  };
}

// ---------- 建议校验 ----------

export interface WeeklySuggestionValidation {
  passed: boolean;
  issues: string[];
  suggestions: WeeklyReportSuggestion[];
}

interface ResolvedEvidenceRef {
  snapshot: WeeklyReportMetricSnapshot;
  scope: 'current' | 'previous' | 'comparison';
}

function formatInterval(interval: WeeklyReportInterval): string {
  return `${interval.start} 至 ${interval.end}`;
}

/** 由服务端按证据的指标、区间与单位生成事实描述，模型不参与数值排版 */
function describeEvidenceRef(ref: ResolvedEvidenceRef): string {
  const { snapshot, scope } = ref;
  if (scope === 'current') {
    return `${snapshot.label}本期（${formatInterval(snapshot.current_interval)}）为 ${formatValue(snapshot.value, snapshot.unit)}`;
  }
  const previousInterval = snapshot.previous_interval
    ? formatInterval(snapshot.previous_interval)
    : '上期';
  if (scope === 'previous') {
    return `${snapshot.label}上期（${previousInterval}）为 ${formatValue(snapshot.previous_value, snapshot.unit)}`;
  }
  return `${snapshot.label}本期（${formatInterval(snapshot.current_interval)}）较上期（${previousInterval}）变化 ${formatDelta(snapshot)}`;
}

function formatRawIssue(issue: z.ZodIssue): string {
  const path = issue.path.join('.');
  if (issue.code === 'unrecognized_keys') {
    const message = `不接受自由文本或额外字段（${issue.keys.join('、')}）`;
    return path ? `${path}：${message}` : message;
  }
  if (issue.code === 'invalid_enum_value') {
    const message = '行动建议须为允许的行动枚举值，不接受自由文本';
    return path ? `${path}：${message}` : message;
  }
  return path ? `${path}：${issue.message}` : issue.message;
}

/**
 * 校验模型输出：1–3 条行动建议，每条只包含行动枚举与证据引用。
 * 模型不得输出标题、行动文案等自由文本（额外字段一律拒绝）；
 * 标题、行动文案与事实描述全部由服务端按行动枚举与证据快照的指标、区间、单位生成，
 * 因此中文数字、因果归因等自由文本无法进入展示与缓存流程。
 */
export function validateWeeklySuggestions(input: {
  raw: unknown;
  catalog: WeeklyReportMetricSnapshot[];
  comparisonEligible: boolean;
  weekStart: string;
}): WeeklySuggestionValidation {
  const issues: string[] = [];
  const parsed = rawOutputSchema.safeParse(input.raw);
  if (!parsed.success) {
    const mapped = parsed.error.issues.map(formatRawIssue);
    return { passed: false, issues: mapped.slice(0, MAX_VALIDATION_ISSUES), suggestions: [] };
  }

  const byKey = new Map(input.catalog.map((item) => [item.metric as string, item]));
  const suggestions: WeeklyReportSuggestion[] = [];

  parsed.data.suggestions.forEach((rawSuggestion, index) => {
    const prefix = `第 ${index + 1} 条建议`;
    const preset = WEEKLY_ACTION_PRESETS[rawSuggestion.action];
    const evidenceByMetric = new Map<WeeklyMetricKey, WeeklyReportMetricSnapshot>();
    const resolvedByRef = new Map<string, ResolvedEvidenceRef>();
    let hasEvidenceIssue = false;

    for (const ref of rawSuggestion.evidence) {
      const snapshot = byKey.get(ref.metric);
      if (!snapshot) {
        issues.push(`${prefix}引用了未知指标 ${ref.metric}`);
        hasEvidenceIssue = true;
        continue;
      }
      const scope = ref.scope ?? 'current';
      let expected: number | null;
      if (scope === 'current') {
        expected = snapshot.value;
        if (expected === null) {
          issues.push(`${prefix}引用的指标 ${ref.metric} 当前为未知值（${snapshot.null_reason ?? 'unavailable'}）`);
          hasEvidenceIssue = true;
          continue;
        }
      } else if (scope === 'previous') {
        expected = snapshot.previous_value;
        if (snapshot.previous_interval === null || expected === null) {
          issues.push(`${prefix}引用的指标 ${ref.metric} 缺少上期可比数值`);
          hasEvidenceIssue = true;
          continue;
        }
      } else {
        expected = snapshot.delta;
        if (!input.comparisonEligible || snapshot.delta === null || expected === null) {
          issues.push(`${prefix}引用的指标 ${ref.metric} 当前不可环比`);
          hasEvidenceIssue = true;
          continue;
        }
      }
      if (ref.value !== undefined && ref.value !== null && Math.abs(ref.value - expected) > NUMBER_TOLERANCE) {
        issues.push(`${prefix}给出的 ${ref.metric} 数值 ${ref.value} 与聚合结果 ${expected} 不一致`);
        hasEvidenceIssue = true;
      }
      if (!evidenceByMetric.has(snapshot.metric)) evidenceByMetric.set(snapshot.metric, snapshot);
      const refKey = `${snapshot.metric}:${scope}`;
      if (!resolvedByRef.has(refKey)) resolvedByRef.set(refKey, { snapshot, scope });
    }

    const evidence = [...evidenceByMetric.values()];
    if (evidence.length === 0 && !hasEvidenceIssue) {
      issues.push(`${prefix}缺少有效证据`);
    }

    let primary: WeeklyReportMetricSnapshot | undefined;
    if (!hasEvidenceIssue) {
      primary = evidence.find((snapshot) => preset.metrics.includes(snapshot.metric));
      if (primary === undefined) {
        issues.push(`${prefix}的证据指标与行动 ${rawSuggestion.action} 不匹配`);
      }
    }

    if (evidence.length > 0 && resolvedByRef.size > 0 && primary !== undefined) {
      const facts = [...resolvedByRef.values()].map(describeEvidenceRef).join('；');
      suggestions.push({
        id: `weekly-${input.weekStart}-s${index + 1}`,
        title: `${preset.title}（${primary.label}）`,
        text: `${facts}。可尝试：${preset.action}`,
        evidence,
      });
    }
  });

  if (issues.length > 0) {
    return { passed: false, issues: issues.slice(0, MAX_VALIDATION_ISSUES), suggestions: [] };
  }
  return { passed: true, issues: [], suggestions };
}

// ---------- 缓存（按用户 + 自然周隔离） ----------

interface WeeklyReportRow {
  id: string;
  user_id: string;
  week_start: string;
  week_end: string;
  input_digest: string;
  channel: string;
  report_json: string;
  evidence_json: string;
  suggestions_json: string;
  generated_at: string;
  created_at: string;
  updated_at: string;
}

async function findCachedWeeklyReport(
  db: Db,
  userId: string,
  weekStart: string,
): Promise<WeeklyReportRow | undefined> {
  return db
    .prepare<WeeklyReportRow>('SELECT * FROM weekly_reports WHERE user_id = ? AND week_start = ?')
    .get(userId, weekStart);
}

const CACHED_SUGGESTION_CONTRACT = 2;

/**
 * 缓存只接受当前契约（服务端按行动枚举与证据生成的标题/文案）。
 * 旧版可能存有模型自由文本的缓存视为未命中，由校验器重新生成。
 */
function parseCachedSuggestions(raw: string): WeeklyReportSuggestion[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== CACHED_SUGGESTION_CONTRACT) return null;
    const list = record.suggestions;
    if (!Array.isArray(list) || list.length === 0) return null;
    for (const item of list) {
      if (typeof item !== 'object' || item === null) return null;
      const suggestion = item as Record<string, unknown>;
      if (
        typeof suggestion.id !== 'string' ||
        typeof suggestion.title !== 'string' ||
        typeof suggestion.text !== 'string'
      ) {
        return null;
      }
      if (!Array.isArray(suggestion.evidence) || suggestion.evidence.length === 0) return null;
    }
    return list as WeeklyReportSuggestion[];
  } catch {
    return null;
  }
}

async function saveWeeklyReportCache(
  db: Db,
  input: {
    userId: string;
    weekStart: string;
    weekEnd: string;
    inputDigest: string;
    channel: string;
    report: unknown;
    catalog: WeeklyReportMetricSnapshot[];
    suggestions: WeeklyReportSuggestion[];
    generatedAt: string;
  },
): Promise<void> {
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO weekly_reports
         (id, user_id, week_start, week_end, input_digest, channel, report_json, evidence_json, suggestions_json, generated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, week_start) DO UPDATE SET
         week_end = excluded.week_end,
         input_digest = excluded.input_digest,
         channel = excluded.channel,
         report_json = excluded.report_json,
         evidence_json = excluded.evidence_json,
         suggestions_json = excluded.suggestions_json,
         generated_at = excluded.generated_at,
         updated_at = excluded.updated_at`,
    )
    .run(
      randomUUID(),
      input.userId,
      input.weekStart,
      input.weekEnd,
      input.inputDigest,
      input.channel,
      JSON.stringify(input.report),
      JSON.stringify(input.catalog),
      JSON.stringify({ version: CACHED_SUGGESTION_CONTRACT, suggestions: input.suggestions }),
      input.generatedAt,
      now,
      now,
    );
}

// ---------- 响应组装 ----------

interface WeeklyReportBase {
  response: WeeklyReportResponse;
  catalog: WeeklyReportMetricSnapshot[];
  aiInput: WeeklyAiInput;
  inputDigest: string;
}

export interface BuildWeeklyInput {
  userId: string;
  query: WeeklyReportQuery;
  channel: WeeklyAiChannel | null;
  today?: string;
  nowMs?: number;
}

function channelInfo(channel: WeeklyAiChannel | null): WeeklyReportAiState['channel'] {
  return { configured: channel !== null, name: channel?.name ?? null };
}

function baseAiState(status: WeeklyAiStatus, message: string, channel: WeeklyAiChannel | null): WeeklyReportAiState {
  return {
    status,
    message,
    channel: channelInfo(channel),
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: null,
  };
}

function cachedAiState(
  channel: WeeklyAiChannel | null,
  row: WeeklyReportRow,
  suggestions: WeeklyReportSuggestion[],
): WeeklyReportAiState {
  return {
    status: 'generated',
    message: `已读取本周缓存的 AI 建议（不重复调用），共 ${suggestions.length} 条。`,
    channel: channelInfo(channel),
    generated_at: row.generated_at,
    from_cache: true,
    suggestions,
    validation: { passed: true, issues: [] },
  };
}

function cachedSuggestionsFor(row: WeeklyReportRow | undefined): WeeklyReportSuggestion[] | null {
  if (!row) return null;
  return parseCachedSuggestions(row.suggestions_json);
}

async function buildWeeklyBase(db: Db, input: BuildWeeklyInput): Promise<{ base: WeeklyReportBase; cachedRow: WeeklyReportRow | undefined }> {
  const nowMs = input.nowMs ?? Date.now();
  const today = input.today ?? localDateFromMs(nowMs, INSIGHTS_OFFSET_MINUTES);
  const currentMonday = mondayOf(today);
  const weekStart = input.query.week_start ? mondayOf(input.query.week_start) : currentMonday;
  if (weekStart > currentMonday) {
    throw AppError.badRequest('不支持查看未来自然周的周报');
  }
  const weekEnd = sundayOf(weekStart);
  const isCurrentWeek = weekStart === currentMonday;
  const periodQuery: InsightsPeriodQuery = isCurrentWeek
    ? { period: 'this_week' }
    : { period: 'custom', start: weekStart, end: weekEnd };

  const periodResponse = await getInsightsPeriod(db, periodQuery, { today });
  const period = periodResponse.period;
  const catalog = buildCatalog(period);
  const sections = buildSections(period, catalog);

  const week: WeeklyReportResponse['week'] = {
    week_start: weekStart,
    week_end: weekEnd,
    effective_end: period.effective_end,
    status: period.status,
    is_current_week: isCurrentWeek,
    label: `${weekStart} 至 ${weekEnd} 自然周`,
  };

  const aiInput: WeeklyAiInput = {
    week,
    comparison: {
      eligible: period.comparison.eligible,
      rule: period.comparison.rule,
      previous_interval: period.comparison.previous
        ? { start: period.comparison.previous.start, end: period.comparison.previous.end }
        : null,
      reasons: period.comparison.reasons,
    },
    recorded_days: period.facts.recorded_days,
    metrics: catalog,
  };
  const inputDigest = createHash('sha256').update(JSON.stringify(aiInput)).digest('hex');

  const cachedRow = await findCachedWeeklyReport(db, input.userId, weekStart);
  const response: WeeklyReportResponse = {
    meta: {
      today,
      timezone: INSIGHTS_TIMEZONE,
      offset_minutes: INSIGHTS_OFFSET_MINUTES,
    },
    week,
    coverage_start: periodResponse.coverage_start,
    coverage_end: periodResponse.coverage_end,
    input_digest: inputDigest,
    sections,
    period,
    ai: baseAiState('not_generated', '尚未生成 AI 解读，可主动触发。', input.channel),
  };
  return { base: { response, catalog, aiInput, inputDigest }, cachedRow };
}

/**
 * GET：只读基础周报与已缓存建议，绝不调用 AI 通道。
 */
export async function getWeeklyReport(db: Db, input: BuildWeeklyInput): Promise<WeeklyReportResponse> {
  const { base, cachedRow } = await buildWeeklyBase(db, input);
  const cachedSuggestions = cachedSuggestionsFor(cachedRow);
  if (cachedRow && cachedSuggestions) {
    base.response.ai = cachedAiState(input.channel, cachedRow, cachedSuggestions);
    return base.response;
  }
  if (input.channel === null) {
    base.response.ai = baseAiState(
      'no_authorization',
      '未配置 AI 模型通道，请在周报旁的模型设置中填写地址与 API Key，已保留基础周报。',
      input.channel,
    );
  }
  return base.response;
}

export interface GenerateWeeklyAiOptions extends BuildWeeklyInput {
  providerTimeoutMs?: number;
}

const LOCAL_DESTINATION_BLOCKED_MESSAGE =
  '模型地址指向本机回环地址（如 127.0.0.1），但当前服务端未启用本机模型访问；云端部署的后端无法通过回环地址访问你电脑上的模型服务。若后端与模型同机，请在服务端配置 AI_LOCAL_MODEL_ENDPOINTS 白名单后重试。已保留基础周报。';

/** 将模型通道错误转为可操作提示，基础周报始终保留 */
export function describeWeeklyAiChannelError(error: unknown, timeoutMs: number): string {
  const timeoutHint = `AI 解读通道暂不可用（离线或请求失败，${Math.round(timeoutMs / 1000)}s 超时），已保留基础周报。`;
  if (error instanceof WeeklyAiChannelError) {
    switch (error.kind) {
      case 'unauthorized':
        return 'AI 通道鉴权失败（API Key 无效或权限不足，HTTP 401/403），请到模型设置检查并重新保存 API Key。已保留基础周报。';
      case 'rate_limited':
        return 'AI 通道限流或额度不足（HTTP 429），请稍后重试或检查账户配额。已保留基础周报。';
      case 'http_error':
        return `AI 通道返回错误（HTTP ${error.statusCode ?? '未知'}），请到模型设置检查地址、协议与模型 ID。已保留基础周报。`;
      case 'timeout':
        return error.loopbackTarget
          ? `本机模型服务请求超时（${Math.round(timeoutMs / 1000)}s），请确认本机模型服务运行正常后重试；已保留基础周报。`
          : `AI 通道请求超时（${Math.round(timeoutMs / 1000)}s），已保留基础周报；可稍后重试。`;
      case 'redirect_blocked':
        return 'AI 通道返回重定向，出于安全考虑不跟随重定向；请到模型设置填写最终模型地址。已保留基础周报。';
      case 'invalid_destination': {
        const code = error.destinationCode;
        const blockedAsLoopback =
          code === 'blocked_loopback' ||
          (error.loopbackTarget === true &&
            (code === 'blocked_address' || code === 'blocked_host' || code === 'unsupported_scheme'));
        if (blockedAsLoopback) return LOCAL_DESTINATION_BLOCKED_MESSAGE;
        const target = error.hostname ? `（${error.hostname}）` : '';
        if (code === 'dns_failed') {
          return `无法解析模型服务域名${target}，请检查模型地址与本机 DNS/网络后重试。已保留基础周报。`;
        }
        if (code === 'unsupported_scheme') {
          return '模型地址被安全策略拦截（仅允许公网 HTTPS 地址；本机模型需服务端配置 AI_LOCAL_MODEL_ENDPOINTS 白名单），请到模型设置检查。已保留基础周报。';
        }
        if (code === 'blocked_host') {
          return `模型地址不符合安全要求：主机名${target}指向本机或内网主机名，已被安全策略拦截；请到模型设置填写公网 HTTPS 域名（如 https://api.deepseek.com），无需配置本机模型白名单。已保留基础周报。`;
        }
        if (code === 'blocked_address') {
          if (error.blockedAddresses && error.blockedAddresses.length > 0) {
            const host = error.hostname ?? '模型域名';
            return `模型地址不符合安全要求：域名 ${host} 的 DNS 解析返回了内网或保留地址（${error.blockedAddresses.join('、')}），已被安全策略拦截；这通常由本机代理 fake-ip、VPN、hosts 或 DNS 改写导致。请在本机执行 nslookup ${host} 核对（应返回公网 IP），修正 DNS 后直接重试，无需修改模型设置。已保留基础周报。`;
          }
          return `模型地址不符合安全要求：地址${target}指向内网、本机或保留 IP，已被安全策略拦截；请到模型设置改用公网 HTTPS 地址（如 https://api.deepseek.com）。已保留基础周报。`;
        }
        if (code === 'invalid_url') {
          return `模型服务地址格式不正确${target}，请到模型设置填写完整的公网地址（如 https://api.deepseek.com）。已保留基础周报。`;
        }
        return '模型地址不符合安全要求或无法解析（请使用公网 HTTPS 地址），请到模型设置检查。已保留基础周报。';
      }
      case 'config_error':
        return '已保存的模型配置无法使用（API Key 解密失败或缺少加密密钥），请到模型设置重新保存 API Key。已保留基础周报。';
      case 'network':
        return error.loopbackTarget
          ? '连接本机模型服务失败（地址已被服务端白名单放行，但连接失败），请确认本机模型服务已启动且端口与模型设置一致；云端部署的后端也无法通过回环地址访问你电脑上的模型服务。已保留基础周报。'
          : '无法连接 AI 通道（网络或 DNS 失败），请检查模型地址与网络后重试。已保留基础周报。';
      case 'invalid_response':
        return 'AI 通道返回的响应无法解析，请核对模型设置中的协议与模型 ID 是否匹配。已保留基础周报。';
    }
  }
  if (error instanceof Error && error.message === 'weekly_ai_timeout') {
    return timeoutHint;
  }
  return timeoutHint;
}

/**
 * POST（用户主动触发）：缓存命中直接复用；无授权/样本不足/离线/校验失败均保留基础周报并明确状态。
 */
export async function generateWeeklyReportAi(
  db: Db,
  options: GenerateWeeklyAiOptions,
): Promise<WeeklyReportResponse> {
  const { base, cachedRow } = await buildWeeklyBase(db, options);
  const cachedSuggestions = cachedSuggestionsFor(cachedRow);
  if (cachedRow && cachedSuggestions) {
    base.response.ai = cachedAiState(options.channel, cachedRow, cachedSuggestions);
    return base.response;
  }

  const channel = options.channel;
  if (channel === null) {
    base.response.ai = baseAiState(
      'no_authorization',
      '未配置 AI 模型通道，请在周报旁的模型设置中填写地址与 API Key，已保留基础周报。',
      channel,
    );
    return base.response;
  }

  const recordedDays = base.response.period.facts.recorded_days;
  if (recordedDays < WEEKLY_AI_MIN_RECORDED_DAYS) {
    base.response.ai = baseAiState(
      'insufficient_data',
      `本周仅有 ${recordedDays} 个已记录日（至少需要 ${WEEKLY_AI_MIN_RECORDED_DAYS} 个），样本不足，已保留基础周报。`,
      channel,
    );
    return base.response;
  }

  const timeoutMs = options.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  let raw: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    raw = await Promise.race([
      channel.generate(base.aiInput),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('weekly_ai_timeout')), timeoutMs);
        if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } catch (error) {
    base.response.ai = baseAiState(
      'offline',
      describeWeeklyAiChannelError(error, timeoutMs),
      channel,
    );
    return base.response;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  const validation = validateWeeklySuggestions({
    raw,
    catalog: base.catalog,
    comparisonEligible: base.response.period.comparison.eligible,
    weekStart: base.response.week.week_start,
  });
  if (!validation.passed) {
    base.response.ai = {
      ...baseAiState(
        'validation_failed',
        'AI 解读未通过数值与表述校验，已保留基础周报。',
        channel,
      ),
      validation: { passed: false, issues: validation.issues },
    };
    return base.response;
  }

  const generatedAt = nowIso();
  await saveWeeklyReportCache(db, {
    userId: options.userId,
    weekStart: base.response.week.week_start,
    weekEnd: base.response.week.week_end,
    inputDigest: base.inputDigest,
    channel: channel.name,
    report: {
      week: base.response.week,
      coverage_start: base.response.coverage_start,
      coverage_end: base.response.coverage_end,
      sections: base.response.sections,
    },
    catalog: base.catalog,
    suggestions: validation.suggestions,
    generatedAt,
  });

  base.response.ai = {
    status: 'generated',
    message: `已生成 ${validation.suggestions.length} 条 AI 建议，均有比较区间、指标与数值依据。`,
    channel: channelInfo(channel),
    generated_at: generatedAt,
    from_cache: false,
    suggestions: validation.suggestions,
    validation: { passed: true, issues: [] },
  };
  return base.response;
}
