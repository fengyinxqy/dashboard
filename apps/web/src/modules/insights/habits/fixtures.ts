import type { InsightsDayState } from '@dashboard/shared';
import { addDaysUtc, enumerateDatesUtc } from './engine';
import type { HabitInsightInput, HabitInsightsComputeOptions } from './types';

/**
 * ARIE-45 固定验收基准日期：2026-12-25（周五，东八区）。
 * 本周（自然周）= 2026-12-21（周一）至 2026-12-25（周五，进行中，周六/周日为未来日）；
 * 上周同期 = 2026-12-14（周一）至 2026-12-18（周五）。
 */
export const HABIT_FIXTURE_TODAY = '2026-12-25';
export const HABIT_FIXTURE_COVERAGE_START = '2026-11-26';

function buildFixtureDayStates(unrecordedDates: string[] = []): Record<string, InsightsDayState> {
  const unrecordedSet = new Set(unrecordedDates);
  const map: Record<string, InsightsDayState> = {};
  for (const date of enumerateDatesUtc('2026-11-20', '2026-12-31')) {
    if (date > HABIT_FIXTURE_TODAY) {
      map[date] = 'future';
    } else if (date < HABIT_FIXTURE_COVERAGE_START) {
      map[date] = 'before_coverage';
    } else if (unrecordedSet.has(date)) {
      map[date] = 'unrecorded';
    } else {
      map[date] = 'recorded';
    }
  }
  return map;
}

/**
 * 固定验收样例（覆盖 ARIE-45 全部验收项）：
 * 1. h-daily-plan：每日习惯 + 同日重复打卡（12-23 重复 3 条 -> 去重计 1 次）+ 连续 10 天 + 阶段进步
 * 2. h-workout：每周指定日期（一/三/四/六）+ 非应打卡日（二/五/日）+ 周一漏签（12-21 断连）+ 非应打卡日加练打卡（12-22）+ 历史最长 8 次可复算
 * 3. h-evening-review：工作日（一至五）+ 今日未结束（12-25 待打卡，不计漏签、不断连，当前连续 9 次）
 * 4. h-sunday-reading：仅周日（活跃习惯）-> 本周（周一至周五）无应打卡日，必须显示 — 而非 0% 或 100%
 * 5. h-archived-podcast：已归档习惯（2026-12-18 归档）-> 不计入当期整体完成率，保留历史打卡与历史最长纪录 5 次
 */
export const HABIT_ACCEPTANCE_FIXTURE: readonly HabitInsightInput[] = [
  {
    id: 'h-daily-plan',
    name: '晨间计划与日清',
    color: '#0F766E',
    target_days_per_week: 7,
    scheduled_weekdays: [1, 2, 3, 4, 5, 6, 7],
    archived: false,
    created_at: '2026-11-26T00:30:00.000Z',
    sort_order: 1,
    checkins: [
      // 11-28 ~ 12-13：16 天历史最长纪录，12-14/12-15 漏签，12-16 ~ 12-25 当前连续 10 天
      ...enumerateDatesUtc('2026-11-28', '2026-12-13'),
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
      // 重复打卡（同一天 3 条记录，去重后仅计 1 次）
      '2026-12-23',
      '2026-12-23',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
    ],
  },
  {
    id: 'h-workout',
    name: '30 分钟力量/有氧运动',
    color: '#0891B2',
    target_days_per_week: 4,
    scheduled_weekdays: [1, 3, 4, 6],
    archived: false,
    created_at: '2026-12-01T01:00:00.000Z',
    sort_order: 2,
    checkins: [
      // 历史最长连续 8 次应打卡日：12-07(一), 09(三), 10(四), 12(六), 14(一), 16(三), 17(四), 19(六)
      '2026-12-07',
      '2026-12-09',
      '2026-12-10',
      '2026-12-12',
      '2026-12-14',
      '2026-12-16',
      '2026-12-17',
      '2026-12-19',
      // 12-21(一) 漏签（断连）；12-22(二) 非应打卡日加练打卡；12-23(三)、12-24(四) 恢复连续 2 次；12-25(五) 休息日
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
    ],
  },
  {
    id: 'h-evening-review',
    name: '晚间复盘记录 3 条结论',
    color: '#D97706',
    target_days_per_week: 5,
    scheduled_weekdays: [1, 2, 3, 4, 5],
    archived: false,
    created_at: '2026-11-26T01:00:00.000Z',
    sort_order: 3,
    checkins: [
      // 12-14 ~ 12-18 (5个工作日) + 12-21 ~ 12-24 (4个工作日) = 当前连续 9 个工作日；12-25 周五尚未结束（待打卡）
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      // 12-11(五) 漏签，最长历史为当前 9 次（12-14 ~ 12-24）
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
    ],
  },
  {
    id: 'h-sunday-reading',
    name: '周日长文深度精读',
    color: '#7C3AED',
    target_days_per_week: 1,
    scheduled_weekdays: [7],
    archived: false,
    created_at: '2026-11-29T02:00:00.000Z',
    sort_order: 4,
    checkins: [
      // 连续 3 个周日：12-06, 12-13, 12-20；本周（12-21~12-25 周一至周五）无应打卡日
      '2026-12-06',
      '2026-12-13',
      '2026-12-20',
    ],
  },
  {
    id: 'h-archived-podcast',
    name: '英语技术播客精听',
    color: '#64748B',
    target_days_per_week: 2,
    scheduled_weekdays: [1, 4],
    archived: true,
    archived_at: '2026-12-18',
    created_at: '2026-11-30T01:00:00.000Z',
    sort_order: 5,
    checkins: [
      // 归档前连续 5 次应打卡日：12-03(四), 12-07(一), 12-10(四), 12-14(一), 12-17(四)
      '2026-12-03',
      '2026-12-07',
      '2026-12-10',
      '2026-12-14',
      '2026-12-17',
    ],
  },
];

export const HABIT_ACCEPTANCE_OPTIONS: HabitInsightsComputeOptions = {
  today: HABIT_FIXTURE_TODAY,
  coverage_start: HABIT_FIXTURE_COVERAGE_START,
  day_states: buildFixtureDayStates(),
  comparison_eligible: true,
};

/**
 * 兼容 ARIE-40 sample-ledger.json 的每周目标配额样例（无 scheduled_weekdays / archived_at）
 * 校验本模块在真实后端现有 schema 下与 ARIE-40/42 的 habit_quota 完全一致：
 * - this_week (12-21..12-25): H1 5/5 + H2 3/3 + H4 1/2 = 9/10 (90.0%)，H3 已归档排除
 */
export const HABIT_QUOTA_LEDGER_FIXTURE: readonly HabitInsightInput[] = [
  {
    id: 'H1',
    name: '晨间阅读 30 分钟',
    color: '#0F766E',
    target_days_per_week: 5,
    archived: false,
    created_at: '2026-12-10T01:00:00.000Z',
    sort_order: 1,
    checkins: [
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
    ],
  },
  {
    id: 'H2',
    name: '运动 30 分钟',
    color: '#059669',
    target_days_per_week: 3,
    archived: false,
    created_at: '2026-12-10T01:00:00.000Z',
    sort_order: 2,
    checkins: ['2026-12-15', '2026-12-16', '2026-12-18', '2026-12-21', '2026-12-23', '2026-12-25'],
  },
  {
    id: 'H4',
    name: '晚间复盘习惯',
    color: '#D97706',
    target_days_per_week: 2,
    archived: false,
    created_at: '2026-12-21T01:00:00.000Z',
    sort_order: 3,
    checkins: ['2026-12-22'],
  },
  {
    id: 'H3',
    name: '历史归档习惯（英语播客）',
    color: '#64748B',
    target_days_per_week: 3,
    archived: true,
    created_at: '2026-12-01T01:00:00.000Z',
    sort_order: 4,
    checkins: ['2026-12-15', '2026-12-17'],
  },
];

export function buildQuotaLedgerOptions(): HabitInsightsComputeOptions {
  const dayStates: Record<string, InsightsDayState> = {};
  for (const date of enumerateDatesUtc('2026-12-01', '2026-12-31')) {
    if (date > HABIT_FIXTURE_TODAY) dayStates[date] = 'future';
    else if (date < '2026-12-14') dayStates[date] = 'before_coverage';
    else if (date === '2026-12-19') dayStates[date] = 'unrecorded';
    else dayStates[date] = 'recorded';
  }
  return {
    today: HABIT_FIXTURE_TODAY,
    coverage_start: '2026-12-14',
    day_states: dayStates,
    comparison_eligible: true,
  };
}

/** 长文本压力测试样例 */
export const HABIT_LONG_TEXT_FIXTURE: readonly HabitInsightInput[] = HABIT_ACCEPTANCE_FIXTURE.map(
  (habit, index) => ({
    ...habit,
    name:
      index === 0
        ? '晨间 15 分钟深度计划梳理、确认高优先级三件事并完成昨日结转与阻塞项前置排查（含重复打卡去重核验）'
        : index === 4
          ? '周日英语技术播客精听与逐字稿摘录归档（本周期无应打卡日，已归档完整保留历史最长连续纪录）'
          : `${habit.name} — 超长标题换行与卡片防溢出自检样本 ${addDaysUtc(HABIT_FIXTURE_TODAY, -index)}`,
  }),
);
