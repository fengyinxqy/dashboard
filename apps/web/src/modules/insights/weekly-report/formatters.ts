import {
  WEEKLY_AI_MIN_RECORDED_DAYS,
  type WeeklyAiStatus,
  type WeeklyMetricKey,
  type WeeklyReportAiState,
  type WeeklyReportInterval,
  type WeeklyReportMetricSnapshot,
} from '@dashboard/shared';
import { addUtcDays, formatDurationMinutes, getUtcWeekdayIndex, isValidYmd } from '@/utils/insights';

const INVERTED_SENTIMENT_METRICS: ReadonlySet<WeeklyMetricKey> = new Set([
  'deferred_task_days',
  'cancelled_task_days',
  'tasks_without_time',
  'review_draft_days',
  'review_skipped_days',
  'review_no_review_days',
  'review_pending_days',
  'ai_cycle_median_minutes',
  'ai_returned_events',
]);

const COUNT_UNIT_SUFFIX: Partial<Record<WeeklyMetricKey, string>> = {
  recorded_days: ' 天',
  tasks_planned_days: ' 项日次',
  tasks_completed_days: ' 项日次',
  unique_tasks_planned: ' 项',
  unique_tasks_completed: ' 项',
  tasks_without_time: ' 项日次',
  habit_checkins: ' 次',
  habit_quota_done: ' 次',
  habit_quota_expected: ' 次',
  ai_archived_deliveries: ' 项',
  ai_returned_events: ' 次',
  deferred_task_days: ' 次',
  cancelled_task_days: ' 次',
  review_final_days: ' 天',
  review_draft_days: ' 天',
  review_skipped_days: ' 天',
  review_no_review_days: ' 天',
  review_pending_days: ' 天',
};

const NULL_REASON_LABELS: Record<string, string> = {
  no_recorded_days: '本周无已记录日（不记作 0）',
  zero_denominator: '当期无分母（不记作 0%）',
  no_cycle_samples: '暂无归档周期样本',
  missing_value: '暂无可统计数值',
};

export function isInvertedSentimentMetric(metric: WeeklyMetricKey): boolean {
  return INVERTED_SENTIMENT_METRICS.has(metric);
}

export function describeNullReason(reason: string | null | undefined): string {
  if (!reason) return '暂无可统计数值';
  return NULL_REASON_LABELS[reason] ?? reason;
}

export function formatSnapshotValue(
  value: number | null | undefined,
  unit: WeeklyReportMetricSnapshot['unit'],
  metric?: WeeklyMetricKey,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (unit === 'minutes') return formatDurationMinutes(value);
  if (unit === 'percent') return `${Number(value.toFixed(1))}%`;
  const suffix = metric ? (COUNT_UNIT_SUFFIX[metric] ?? '') : '';
  return `${Number(value.toFixed(1))}${suffix}`;
}

export function formatSnapshotFraction(snapshot: WeeklyReportMetricSnapshot): string | null {
  if (snapshot.numerator === null || snapshot.denominator === null) return null;
  if (snapshot.unit === 'percent') {
    if (snapshot.metric === 'focus_ratio') {
      return `${formatDurationMinutes(snapshot.numerator)} / ${formatDurationMinutes(snapshot.denominator)}`;
    }
    return `${snapshot.numerator} / ${snapshot.denominator}`;
  }
  return `${snapshot.numerator} / ${snapshot.denominator}`;
}

export interface FormattedSnapshotDelta {
  text: string;
  tone: 'up' | 'down' | 'flat';
}

export function formatSnapshotDelta(snapshot: WeeklyReportMetricSnapshot): FormattedSnapshotDelta {
  if (snapshot.delta === null || snapshot.delta === undefined || !Number.isFinite(snapshot.delta)) {
    return { text: '暂无可比变化', tone: 'flat' };
  }
  if (snapshot.delta === 0) {
    return { text: '持平', tone: 'flat' };
  }

  const inverted = isInvertedSentimentMetric(snapshot.metric);
  const isPositiveOutcome = inverted ? snapshot.delta < 0 : snapshot.delta > 0;
  const tone: 'up' | 'down' = isPositiveOutcome ? 'up' : 'down';
  const sign = snapshot.delta > 0 ? '+' : '-';
  const abs = Math.abs(snapshot.delta);

  if (snapshot.delta_unit === 'minutes') {
    if (snapshot.metric === 'ai_cycle_median_minutes') {
      return {
        text: `${snapshot.delta < 0 ? '提速 ' : '放慢 '}${formatDurationMinutes(abs)}`,
        tone,
      };
    }
    return { text: `${sign}${formatDurationMinutes(abs)}`, tone };
  }

  if (snapshot.delta_unit === 'percentage_points') {
    return { text: `${sign}${Number(abs.toFixed(1))}pp`, tone };
  }

  return { text: `${sign}${Number(abs.toFixed(1))}`, tone };
}

export function formatInterval(interval: WeeklyReportInterval | null | undefined): string {
  if (!interval) return '无对比区间';
  if (interval.start === interval.end) return interval.start;
  return `${interval.start} ~ ${interval.end}`;
}

export function formatGeneratedAt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

/**
 * 将任意 YYYY-MM-DD 归一化为所在自然周的周一（UTC 运算，与后端 mondayOf 保持一致）。
 */
export function mondayOfYmd(ymd: string): string {
  if (!isValidYmd(ymd)) return ymd;
  const weekday = getUtcWeekdayIndex(ymd); // 0=Sun..6=Sat
  const offset = (weekday + 6) % 7;
  return addUtcDays(ymd, -offset);
}

export function shiftNaturalWeek(weekStart: string, deltaWeeks: number): string {
  return addUtcDays(mondayOfYmd(weekStart), deltaWeeks * 7);
}

export interface AiStatusPresentation {
  status: WeeklyAiStatus;
  badgeText: string;
  toggleSummary: string;
  tagType: 'default' | 'info' | 'success' | 'warning' | 'error';
  alertType: 'info' | 'success' | 'warning' | 'error';
  canTrigger: boolean;
  actionLabel: string;
  helperText: string;
}

export function getAiStatusPresentation(
  ai: WeeklyReportAiState | null | undefined,
  recordedDays = 0,
): AiStatusPresentation {
  if (!ai) {
    return {
      status: 'not_generated',
      badgeText: '待加载',
      toggleSummary: 'AI 解读',
      tagType: 'default',
      alertType: 'info',
      canTrigger: false,
      actionLabel: '生成 AI 解读',
      helperText: '周报加载完成后，可按需主动触发 AI 解读。',
    };
  }

  switch (ai.status) {
    case 'generated':
      return {
        status: 'generated',
        badgeText: ai.from_cache ? '已命中本周缓存' : '已生成并缓存',
        toggleSummary: `AI 解读（${ai.suggestions.length} 条${ai.from_cache ? ' · 缓存' : ''}）`,
        tagType: 'success',
        alertType: 'success',
        canTrigger: false,
        actionLabel: '已生成本周建议',
        helperText: ai.from_cache
          ? '重复打开直接复用本周缓存结果，不重复调用模型。'
          : '已通过数值与非因果表述校验并按本周缓存，后续重复打开直接复用。',
      };
    case 'not_generated': {
      const hasEnoughSamples = recordedDays >= WEEKLY_AI_MIN_RECORDED_DAYS;
      return {
        status: 'not_generated',
        badgeText: hasEnoughSamples ? '可主动生成' : '样本不足',
        toggleSummary: 'AI 解读（未生成）',
        tagType: hasEnoughSamples ? 'info' : 'warning',
        alertType: hasEnoughSamples ? 'info' : 'warning',
        canTrigger: hasEnoughSamples,
        actionLabel: '生成 AI 解读',
        helperText: hasEnoughSamples
          ? '点击后仅发送本周聚合指标快照（不含私密原文），输出 1–3 条带区间与数值依据的建议。'
          : `本周当前仅有 ${recordedDays} 个已记录日（至少需要 ${WEEKLY_AI_MIN_RECORDED_DAYS} 天），样本不足时不会调用 AI，基础周报完整保留。`,
      };
    }
    case 'no_authorization':
      return {
        status: 'no_authorization',
        badgeText: '无可用授权通道',
        toggleSummary: 'AI 解读（未配置）',
        tagType: 'default',
        alertType: 'info',
        canTrigger: false,
        actionLabel: '未配置通道',
        helperText: '请点击周报旁的「模型设置」填写模型地址、模型 ID 与 API Key（支持 OpenAI / Anthropic 协议及 DeepSeek），上方基础周报完整保留且离线可读。',
      };
    case 'insufficient_data':
      return {
        status: 'insufficient_data',
        badgeText: '样本不足',
        toggleSummary: 'AI 解读（样本不足）',
        tagType: 'warning',
        alertType: 'warning',
        canTrigger: false,
        actionLabel: '样本不足',
        helperText: `需要至少 ${WEEKLY_AI_MIN_RECORDED_DAYS} 个已记录日才会生成 AI 解读，系统不基于稀疏数据强行推断。`,
      };
    case 'offline':
      return {
        status: 'offline',
        badgeText: 'AI 通道不可用',
        toggleSummary: 'AI 解读（暂不可用）',
        tagType: 'warning',
        alertType: 'warning',
        canTrigger: true,
        actionLabel: '重试生成 AI 解读',
        helperText: '上方基础周报已完整保留。可按上方提示检查「模型设置」中的协议、地址、模型 ID 与 API Key，或在网络恢复后点击重试。',
      };
    case 'validation_failed':
      return {
        status: 'validation_failed',
        badgeText: '校验未通过',
        toggleSummary: 'AI 解读（已拦截）',
        tagType: 'error',
        alertType: 'warning',
        canTrigger: true,
        actionLabel: '重新生成 AI 解读',
        helperText: '服务端校验发现模型输出存在数值不一致、证据缺失或因果断言，已自动拦截且未写入缓存，基础周报不受影响。',
      };
  }
}
