import type {
  InsightsBacklogReason,
  InsightsDayState,
  InsightsDelta,
  InsightsRate,
  InsightsTaskExecutionRow,
} from '@dashboard/shared';

export function formatDuration(minutes: number | null | undefined, emptyText = '—'): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return emptyText;
  const rounded = Math.round(minutes);
  if (rounded === 0) return '0m';
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return `${sign}${m}m`;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${m}m`;
}

export interface FormattedRate {
  text: string;
  hint: string | null;
  isNull: boolean;
}

export function formatRate(rate: InsightsRate | null | undefined): FormattedRate {
  if (!rate || rate.value === null) {
    if (rate?.null_reason === 'no_recorded_days') {
      return { text: '—', hint: '暂无已记录数据', isNull: true };
    }
    if (rate?.null_reason === 'zero_denominator') {
      return { text: '—', hint: '无分母（不显示 0%）', isNull: true };
    }
    return { text: '—', hint: '数据不足', isNull: true };
  }
  const valueText = Number.isInteger(rate.value) ? `${rate.value}%` : `${rate.value.toFixed(1)}%`;
  const ratioHint =
    rate.numerator !== null && rate.denominator !== null
      ? `${rate.numerator} / ${rate.denominator}`
      : null;
  return { text: valueText, hint: ratioHint, isNull: false };
}

export interface FormattedDelta {
  text: string;
  tone: 'positive' | 'negative' | 'neutral';
}

export function formatDelta(
  delta: InsightsDelta | null | undefined,
  options?: { invertGood?: boolean },
): FormattedDelta {
  if (!delta || delta.delta === null) {
    return { text: '上期缺值', tone: 'neutral' };
  }
  const value = delta.delta;
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  const abs = Math.abs(value);
  let formatted: string;
  if (delta.unit === 'minutes') {
    formatted = value === 0 ? '持平' : `${sign}${formatDuration(abs)}`;
  } else if (delta.unit === 'percentage_points') {
    const numStr = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
    formatted = value === 0 ? '持平' : `${sign}${numStr}pp`;
  } else {
    formatted = value === 0 ? '持平' : `${sign}${abs}`;
  }

  if (value === 0) return { text: '较上期持平', tone: 'neutral' };
  const isPositive = options?.invertGood ? value < 0 : value > 0;
  return {
    text: `较上期 ${formatted}`,
    tone: isPositive ? 'positive' : 'negative',
  };
}

export interface FormattedVariance {
  text: string;
  tone: 'success' | 'warning' | 'info' | 'default';
  hint: string | null;
}

export function formatTaskVariance(row: InsightsTaskExecutionRow): FormattedVariance {
  if (row.untimed) {
    if (row.planned_minutes !== null && row.planned_minutes > 0) {
      return {
        text: '未计时（不算节省）',
        tone: 'default',
        hint: '该任务有计划时长但未开启专注计时，按口径不记作节省时长',
      };
    }
    return {
      text: '未计时',
      tone: 'default',
      hint: '无计划时长且未开启专注计时',
    };
  }
  if (row.variance_minutes === null) {
    return {
      text: '无计划参照',
      tone: 'info',
      hint: '已记录个人有效专注，但未排期计划时长',
    };
  }
  if (row.variance_minutes < 0) {
    return {
      text: `节省 ${formatDuration(Math.abs(row.variance_minutes))}`,
      tone: 'success',
      hint: `有效专注 ${formatDuration(row.focus_minutes)}，较计划少用 ${formatDuration(Math.abs(row.variance_minutes))}`,
    };
  }
  if (row.variance_minutes > 0) {
    return {
      text: `超出 ${formatDuration(row.variance_minutes)}`,
      tone: 'warning',
      hint: `有效专注 ${formatDuration(row.focus_minutes)}，较计划多投入 ${formatDuration(row.variance_minutes)}`,
    };
  }
  return {
    text: '与计划一致',
    tone: 'success',
    hint: `有效专注与计划时长均为 ${formatDuration(row.focus_minutes)}`,
  };
}

export function getTaskStatusMeta(row: InsightsTaskExecutionRow): {
  label: string;
  type: 'success' | 'warning' | 'error' | 'default';
} {
  if (row.completed_in_window || row.status === 'done') {
    return { label: '已完成', type: 'success' };
  }
  if (row.status === 'cancelled') {
    return { label: '已取消', type: 'default' };
  }
  if (row.overdue_days !== null && row.overdue_days > 0) {
    return { label: `已逾期 ${row.overdue_days} 天`, type: 'error' };
  }
  if (row.deferred_count > 0) {
    return { label: `已延期 ${row.deferred_count} 次`, type: 'warning' };
  }
  return { label: '待完成', type: 'default' };
}

export function getBacklogReasonLabel(reason: InsightsBacklogReason): string {
  switch (reason) {
    case 'overdue_and_deferred':
      return '逾期且多次延期';
    case 'overdue':
      return '已逾期未完成';
    case 'deferred':
      return '曾延期未完成';
  }
}

export function getDayStateLabel(state: InsightsDayState): string {
  switch (state) {
    case 'recorded':
      return '已记录';
    case 'unrecorded':
      return '当日无记录（非 0）';
    case 'before_coverage':
      return '早于历史记录起点';
    case 'future':
      return '未来日期';
  }
}

export function getPriorityLabel(priority: InsightsTaskExecutionRow['priority']): string {
  switch (priority) {
    case 'high':
      return '高';
    case 'medium':
      return '中';
    case 'low':
      return '低';
  }
}
