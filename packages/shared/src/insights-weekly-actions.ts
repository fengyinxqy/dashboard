import type { WeeklyMetricKey } from './insights-weekly';

/**
 * 周报 AI 建议允许的行动枚举与可引用主指标。
 * 模型只能从中选择行动并引用聚合指标证据，标题与行动文案由服务端生成。
 * 放在 shared 中供服务端校验器与模型提示词共用，避免模块之间循环依赖。
 */
export const WEEKLY_ACTION_IDS = [
  'keep_task_rhythm',
  'protect_focus_time',
  'maintain_habit_quota',
  'close_review_loop',
  'clear_leftovers',
  'keep_records',
  'review_ai_flow',
] as const;

export type WeeklyActionId = (typeof WEEKLY_ACTION_IDS)[number];

export interface WeeklyActionPreset {
  title: string;
  action: string;
  metrics: readonly WeeklyMetricKey[];
}

export const WEEKLY_ACTION_PRESETS: Record<WeeklyActionId, WeeklyActionPreset> = {
  keep_task_rhythm: {
    title: '保持任务完成节奏',
    action: '下周延续当前任务完成节奏，优先安排高价值任务。',
    metrics: [
      'tasks_completed_days',
      'task_completion_rate',
      'unique_tasks_completed',
      'unique_task_completion_rate',
      'tasks_planned_days',
      'unique_tasks_planned',
    ],
  },
  protect_focus_time: {
    title: '保障专注投入',
    action: '继续为重点工作预留整段专注时间，减少碎片切换。',
    metrics: ['focus_minutes_total', 'task_focus_minutes', 'standalone_focus_minutes', 'focus_ratio', 'planned_task_minutes'],
  },
  maintain_habit_quota: {
    title: '维持习惯打卡',
    action: '保持当前习惯打卡节奏，按配额完成每日安排。',
    metrics: ['habit_checkins', 'habit_quota_done', 'habit_quota_expected', 'habit_quota_rate'],
  },
  close_review_loop: {
    title: '补齐复盘闭环',
    action: '在周末前集中完成草稿复盘并定稿，减少遗留。',
    metrics: [
      'review_final_days',
      'review_final_rate',
      'review_pending_days',
      'review_draft_days',
      'review_skipped_days',
      'review_no_review_days',
      'review_any_rate',
    ],
  },
  clear_leftovers: {
    title: '清理遗留事项',
    action: '下周优先处理延期、取消和缺少时间记录的遗留事项。',
    metrics: ['deferred_task_days', 'cancelled_task_days', 'tasks_without_time', 'ai_returned_events'],
  },
  keep_records: {
    title: '保持记录习惯',
    action: '继续按日记录任务与复盘，保持数据连续完整。',
    metrics: ['recorded_days', 'time_recorded_rate', 'tasks_planned_days'],
  },
  review_ai_flow: {
    title: '关注 AI 交付节奏',
    action: '下周关注 AI 交付周期与退回记录，及时处理退回项。',
    metrics: ['ai_archived_deliveries', 'ai_cycle_median_minutes', 'ai_returned_events'],
  },
};
