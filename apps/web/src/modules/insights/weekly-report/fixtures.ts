import type {
  WeeklyReportMetricSnapshot,
  WeeklyReportResponse,
} from '@dashboard/shared';

const CURRENT_INTERVAL = { start: '2024-12-30', end: '2025-01-02' } as const;
const PREVIOUS_INTERVAL = { start: '2024-12-23', end: '2024-12-26' } as const;

function makeSnapshot(
  partial: Partial<WeeklyReportMetricSnapshot> &
    Pick<WeeklyReportMetricSnapshot, 'metric' | 'label' | 'unit' | 'value'>,
): WeeklyReportMetricSnapshot {
  return {
    numerator: null,
    denominator: null,
    null_reason: null,
    current_interval: CURRENT_INTERVAL,
    previous_interval: PREVIOUS_INTERVAL,
    previous_value: null,
    previous_null_reason: null,
    delta: null,
    delta_unit: null,
    ...partial,
  };
}

const FOCUS_SNAPSHOT = makeSnapshot({
  metric: 'focus_minutes_total',
  label: '总专注时长',
  unit: 'minutes',
  value: 185,
  previous_value: 140,
  delta: 45,
  delta_unit: 'minutes',
});

const TASK_RATE_SNAPSHOT = makeSnapshot({
  metric: 'task_completion_rate',
  label: '任务完成率',
  unit: 'percent',
  value: 80,
  numerator: 8,
  denominator: 10,
  previous_value: 70,
  delta: 10,
  delta_unit: 'percentage_points',
});

const DEFERRED_SNAPSHOT = makeSnapshot({
  metric: 'deferred_task_days',
  label: '延期任务日次',
  unit: 'count',
  value: 2,
  previous_value: 3,
  delta: -1,
  delta_unit: 'count',
});

const HABIT_RATE_SNAPSHOT = makeSnapshot({
  metric: 'habit_quota_rate',
  label: '习惯配额达成率',
  unit: 'percent',
  value: 75,
  numerator: 6,
  denominator: 8,
  previous_value: 62.5,
  delta: 12.5,
  delta_unit: 'percentage_points',
});

const BASE_WEEKLY_REPORT: WeeklyReportResponse = {
  meta: {
    today: '2025-01-02',
    timezone: 'Asia/Shanghai',
    offset_minutes: 480,
  },
  week: {
    week_start: '2024-12-30',
    week_end: '2025-01-05',
    effective_end: '2025-01-02',
    status: 'in_progress',
    is_current_week: true,
    label: '2024-12-30 至 2025-01-05 自然周',
  },
  coverage_start: '2024-12-16',
  coverage_end: '2025-01-02',
  input_digest: 'fixture-digest-2024-12-30',
  sections: {
    achievements: [
      makeSnapshot({
        metric: 'tasks_completed_days',
        label: '完成任务日次',
        unit: 'count',
        value: 8,
        previous_value: 7,
        delta: 1,
        delta_unit: 'count',
      }),
      makeSnapshot({
        metric: 'tasks_planned_days',
        label: '计划任务日次',
        unit: 'count',
        value: 10,
        previous_value: 10,
        delta: 0,
        delta_unit: 'count',
      }),
      TASK_RATE_SNAPSHOT,
      FOCUS_SNAPSHOT,
      makeSnapshot({
        metric: 'habit_checkins',
        label: '习惯打卡次数',
        unit: 'count',
        value: 6,
        previous_value: 5,
        delta: 1,
        delta_unit: 'count',
      }),
      HABIT_RATE_SNAPSHOT,
      makeSnapshot({
        metric: 'review_final_days',
        label: '定稿复盘天数',
        unit: 'count',
        value: 3,
        previous_value: 2,
        delta: 1,
        delta_unit: 'count',
      }),
      makeSnapshot({
        metric: 'review_final_rate',
        label: '复盘定稿率',
        unit: 'percent',
        value: 75,
        numerator: 3,
        denominator: 4,
        previous_value: 50,
        delta: 25,
        delta_unit: 'percentage_points',
      }),
      makeSnapshot({
        metric: 'ai_archived_deliveries',
        label: 'AI 归档交付数',
        unit: 'count',
        value: 2,
        previous_value: 1,
        delta: 1,
        delta_unit: 'count',
      }),
    ],
    changes: {
      eligible: true,
      rule: 'previous_same_weekdays',
      previous_interval: PREVIOUS_INTERVAL,
      reasons: [],
      deltas: [TASK_RATE_SNAPSHOT, FOCUS_SNAPSHOT, HABIT_RATE_SNAPSHOT, DEFERRED_SNAPSHOT],
      note: null,
    },
    growth_highlights: [
      {
        key: 'delta_focus_minutes_total',
        title: '总专注时长较上周同期上升',
        text: '总专注时长：本周 185 分钟，上周同期 140 分钟，变化 +45 分钟。',
        evidence: [FOCUS_SNAPSHOT],
      },
      {
        key: 'delta_task_completion_rate',
        title: '任务完成率较上周同期上升',
        text: '任务完成率：本周 80%，上周同期 70%，变化 +10 个百分点。',
        evidence: [TASK_RATE_SNAPSHOT],
      },
    ],
    leftovers: [
      DEFERRED_SNAPSHOT,
      makeSnapshot({
        metric: 'cancelled_task_days',
        label: '取消任务日次',
        unit: 'count',
        value: 0,
        previous_value: 1,
        delta: -1,
        delta_unit: 'count',
      }),
      makeSnapshot({
        metric: 'tasks_without_time',
        label: '未计时任务日次',
        unit: 'count',
        value: 1,
        previous_value: 2,
        delta: -1,
        delta_unit: 'count',
      }),
      makeSnapshot({
        metric: 'review_pending_days',
        label: '待处理复盘天数',
        unit: 'count',
        value: 1,
        previous_value: 2,
        delta: -1,
        delta_unit: 'count',
      }),
      makeSnapshot({
        metric: 'ai_returned_events',
        label: 'AI 退回次数',
        unit: 'count',
        value: 0,
        previous_value: 0,
        delta: 0,
        delta_unit: 'count',
      }),
    ],
  },
  period: {
    key: 'this_week',
    label: '本周（自然周，周一至周日）',
    start: '2024-12-30',
    effective_end: '2025-01-02',
    calendar_end: '2025-01-05',
    status: 'in_progress',
    coverage: {
      start: '2024-12-30',
      end: '2025-01-02',
      total_days: 4,
      recorded_days: ['2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02'],
      unrecorded_days: [],
      before_coverage_days: [],
      future_days: ['2025-01-03', '2025-01-04', '2025-01-05'],
      day_states: {
        '2024-12-30': 'recorded',
        '2024-12-31': 'recorded',
        '2025-01-01': 'recorded',
        '2025-01-02': 'recorded',
      },
    },
    facts: {
      recorded_days: 4,
      unknown_reason: null,
      tasks_planned_days: 10,
      tasks_completed_days: 8,
      task_completion_rate: { numerator: 8, denominator: 10, value: 80, unit: 'percent' },
      unique_tasks_planned: 9,
      unique_tasks_completed: 8,
      unique_task_completion_rate: { numerator: 8, denominator: 9, value: 88.9, unit: 'percent' },
      planned_task_minutes: 240,
      task_focus_minutes: 155,
      standalone_focus_minutes: 30,
      focus_minutes_total: 185,
      focus_ratio: { numerator: 185, denominator: 240, value: 77.1, unit: 'percent' },
      tasks_without_time: 1,
      time_recorded_rate: { numerator: 9, denominator: 10, value: 90, unit: 'percent' },
      habit_checkins: 6,
      habit_quota: {
        done: 6,
        expected: 8,
        rate: { numerator: 6, denominator: 8, value: 75, unit: 'percent' },
        weeks: [],
        unknown_reason: null,
      },
      ai: {
        archived_deliveries: 2,
        archived_ids: ['ai-1', 'ai-2'],
        cycle_samples: [20, 28],
        cycle_median_minutes: 24,
        returned_events: 0,
        returned_ids: [],
        unknown_reason: null,
      },
      deferred_task_days: 2,
      cancelled_task_days: 0,
      review: {
        recorded_days: 4,
        final_days: 3,
        draft_days: 1,
        skipped_days: 0,
        no_review_days: 0,
        final_rate: { numerator: 3, denominator: 4, value: 75, unit: 'percent' },
        any_rate: { numerator: 4, denominator: 4, value: 100, unit: 'percent' },
        unknown_reason: null,
      },
    },
    comparison: {
      eligible: true,
      rule: 'previous_same_weekdays',
      previous: null,
      reasons: [],
      deltas: null,
    },
    days: [],
    details: {
      deferred_ids: [],
      cancelled_pairs: [],
      carryover_cancel_pairs: [],
      direct_cancel_pairs: [],
      unique_planned_task_ids: [],
      unique_completed_task_ids: [],
      unknown_reason: null,
    },
  },
  ai: {
    status: 'not_generated',
    message: '尚未生成 AI 解读，可主动触发。',
    channel: { configured: true, name: 'verified-mock-channel' },
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: null,
  },
};

export const WEEKLY_REPORT_NOT_GENERATED_FIXTURE: WeeklyReportResponse = BASE_WEEKLY_REPORT;

export const WEEKLY_REPORT_GENERATED_FIXTURE: WeeklyReportResponse = {
  ...BASE_WEEKLY_REPORT,
  ai: {
    status: 'generated',
    message: '已生成 2 条 AI 建议，均有比较区间、指标与数值依据。',
    channel: { configured: true, name: 'verified-mock-channel' },
    generated_at: '2025-01-02T04:00:00.000Z',
    from_cache: false,
    suggestions: [
      {
        id: 'weekly-2024-12-30-s1',
        title: '延续本周已建立的专注与执行节奏',
        text: '本周总专注时长为 185 分钟（上周同期 140 分钟，变化 +45 分钟），任务完成率为 80%（上周同期 70%）。下周可保持类似的每日专注分段安排。',
        evidence: [FOCUS_SNAPSHOT, TASK_RATE_SNAPSHOT],
      },
      {
        id: 'weekly-2024-12-30-s2',
        title: '优先清理遗留延期项并补齐未计时记录',
        text: '本周仍有 2 次延期任务日次（较上周同期 3 次减少 1 次）。建议在下周初先确认剩余延期任务优先级，再安排新增计划。',
        evidence: [DEFERRED_SNAPSHOT],
      },
    ],
    validation: { passed: true, issues: [] },
  },
};

export const WEEKLY_REPORT_CACHED_FIXTURE: WeeklyReportResponse = {
  ...WEEKLY_REPORT_GENERATED_FIXTURE,
  ai: {
    ...WEEKLY_REPORT_GENERATED_FIXTURE.ai,
    message: '已读取本周缓存的 AI 建议（不重复调用），共 2 条。',
    from_cache: true,
  },
};

export const WEEKLY_REPORT_NO_AUTH_FIXTURE: WeeklyReportResponse = {
  ...BASE_WEEKLY_REPORT,
  ai: {
    status: 'no_authorization',
    message: '未配置可用的 AI 解读授权通道，已保留基础周报。',
    channel: { configured: false, name: null },
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: null,
  },
};

export const WEEKLY_REPORT_INSUFFICIENT_DATA_FIXTURE: WeeklyReportResponse = {
  ...BASE_WEEKLY_REPORT,
  period: {
    ...BASE_WEEKLY_REPORT.period,
    facts: {
      ...BASE_WEEKLY_REPORT.period.facts,
      recorded_days: 2,
    },
  },
  ai: {
    status: 'insufficient_data',
    message: '本周仅有 2 个已记录日（至少需要 3 个），样本不足，已保留基础周报。',
    channel: { configured: true, name: 'verified-mock-channel' },
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: null,
  },
};

export const WEEKLY_REPORT_OFFLINE_FIXTURE: WeeklyReportResponse = {
  ...BASE_WEEKLY_REPORT,
  ai: {
    status: 'offline',
    message: 'AI 解读通道暂不可用（离线或请求失败），已保留基础周报。',
    channel: { configured: true, name: 'verified-mock-channel' },
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: null,
  },
};

export const WEEKLY_REPORT_VALIDATION_FAILED_FIXTURE: WeeklyReportResponse = {
  ...BASE_WEEKLY_REPORT,
  ai: {
    status: 'validation_failed',
    message: 'AI 解读未通过数值与表述校验，已保留基础周报。',
    channel: { configured: true, name: 'verified-mock-channel' },
    generated_at: null,
    from_cache: false,
    suggestions: [],
    validation: {
      passed: false,
      issues: [
        '第 1 条建议中的数字 999 缺少证据支持',
        '第 1 条建议含因果归因词「导致」，请改为事实或相关表述',
      ],
    },
  },
};
