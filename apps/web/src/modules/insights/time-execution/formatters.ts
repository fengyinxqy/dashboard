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

export interface UntimedTasksStats {
  /** 无已记录日或数据缺失（不得显示为 0） */
  isMissing: boolean;
  /** 已记录但窗口内无关联任务（零分母） */
  isZeroDenominator: boolean;
  /** 窗口内未计时去重任务总数（与「未计时」筛选及 focus_timing_coverage_rate 未覆盖数一致） */
  totalUntimed: number | null;
  /** 子集：其中有排期或周期内已完成的未计时去重任务数 */
  plannedOrCompletedUntimed: number | null;
}

export function resolveUntimedTasksStats(input: {
  untimedTasks?: number | null;
  untimedPlannedTasks?: number | null;
  focusTimingCoverageRate?: InsightsRate | null;
}): UntimedTasksStats {
  const rate = input.focusTimingCoverageRate;
  if (rate?.null_reason === 'no_recorded_days') {
    return {
      isMissing: true,
      isZeroDenominator: false,
      totalUntimed: null,
      plannedOrCompletedUntimed: null,
    };
  }
  if (rate?.null_reason === 'zero_denominator') {
    return {
      isMissing: false,
      isZeroDenominator: true,
      totalUntimed: 0,
      plannedOrCompletedUntimed: 0,
    };
  }

  let totalUntimed: number | null = null;
  if (
    typeof input.untimedTasks === 'number' &&
    Number.isFinite(input.untimedTasks) &&
    input.untimedTasks >= 0
  ) {
    totalUntimed = Math.round(input.untimedTasks);
  } else if (
    rate &&
    typeof rate.denominator === 'number' &&
    typeof rate.numerator === 'number' &&
    Number.isFinite(rate.denominator) &&
    Number.isFinite(rate.numerator)
  ) {
    totalUntimed = Math.max(0, Math.round(rate.denominator - rate.numerator));
  }

  if (totalUntimed === null) {
    return {
      isMissing: true,
      isZeroDenominator: false,
      totalUntimed: null,
      plannedOrCompletedUntimed: null,
    };
  }

  const subsetRaw =
    typeof input.untimedPlannedTasks === 'number' &&
    Number.isFinite(input.untimedPlannedTasks) &&
    input.untimedPlannedTasks >= 0
      ? Math.round(input.untimedPlannedTasks)
      : null;

  return {
    isMissing: false,
    isZeroDenominator: false,
    totalUntimed,
    plannedOrCompletedUntimed: subsetRaw === null ? null : Math.min(subsetRaw, totalUntimed),
  };
}

/**
 * 格式化时间分析摘要卡的未计时任务文案：
 * - 缺失 / 无已记录日 / 零分母：返回 null（不误显示 0 项未计时）
 * - 全部已计时（totalUntimed = 0）：返回「未计时 0 项」
 * - 存在未计时任务：明确区分未计时总数与「有排期或期内已完成」子集，避免重复计数
 */
export function formatUntimedTasksSummary(stats: UntimedTasksStats): string | null {
  if (stats.isMissing || stats.isZeroDenominator || stats.totalUntimed === null) {
    return null;
  }
  if (stats.totalUntimed === 0) {
    return '未计时 0 项';
  }
  if (stats.plannedOrCompletedUntimed === null) {
    return `未计时 ${stats.totalUntimed} 项`;
  }
  return `未计时 ${stats.totalUntimed} 项，其中有排期或期内已完成 ${stats.plannedOrCompletedUntimed} 项`;
}

/**
 * 格式化底部统计覆盖说明区的未计时任务文案（仅在存在未计时任务时展示）。
 */
export function formatUntimedTasksCoverageGap(stats: UntimedTasksStats): string | null {
  if (stats.isMissing || stats.isZeroDenominator || stats.totalUntimed === null || stats.totalUntimed <= 0) {
    return null;
  }
  if (stats.plannedOrCompletedUntimed === null) {
    return `未计时任务共 ${stats.totalUntimed} 项（均未计入节省时长）`;
  }
  return `未计时任务共 ${stats.totalUntimed} 项（其中有排期或期内已完成 ${stats.plannedOrCompletedUntimed} 项，均未计入节省时长）`;
}
