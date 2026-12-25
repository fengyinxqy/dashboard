import InsightsAiDelegationTab from '@/components/insights/InsightsAiDelegationTab.vue';
import InsightsHabitsTab from '@/components/insights/InsightsHabitsTab.vue';
import InsightsTimeExecutionTab from '@/components/insights/InsightsTimeExecutionTab.vue';
import InsightsWeeklyReportFallback from '@/components/insights/InsightsWeeklyReportFallback.vue';
import {
  getInsightsDetailTab,
  getInsightsReportModule,
  registerInsightsDetailTab,
  registerInsightsReportModule,
} from './registry';

let bootstrapped = false;

/**
 * 为洞察页面注册正式趋势与明细模块（ARIE-44/45/46）及周报默认槽位（不覆盖 ARIE-47 已注册模块）。
 */
export function ensureInsightsModulesBootstrapped(): void {
  if (bootstrapped) return;
  bootstrapped = true;

  if (!getInsightsDetailTab('time')) {
    registerInsightsDetailTab({
      id: 'time',
      label: '时间与任务',
      order: 1,
      ownerIssue: 'ARIE-44',
      description: '计划时长与个人有效专注对照、专注时段分布及去重关联任务明细。',
      component: InsightsTimeExecutionTab,
      isPlaceholder: false,
    });
  }

  if (!getInsightsDetailTab('habits')) {
    registerInsightsDetailTab({
      id: 'habits',
      label: '习惯与打卡',
      order: 2,
      ownerIssue: 'ARIE-45',
      description: '单习惯应打卡完成率、当前与历史最长连续纪录、阶段进步及逐日打卡回看。',
      component: InsightsHabitsTab,
      isPlaceholder: false,
    });
  }

  if (!getInsightsDetailTab('ai')) {
    registerInsightsDetailTab({
      id: 'ai',
      label: 'AI 委派效率',
      order: 3,
      ownerIssue: 'ARIE-46',
      description: 'AI 委派窗口事件、交付周期中位数、当前状态快照与可访问委派明细（与个人专注分账）。',
      component: InsightsAiDelegationTab,
      isPlaceholder: false,
    });
  }

  if (!getInsightsReportModule()) {
    registerInsightsReportModule({
      id: 'weekly-report',
      title: '自动周报与 AI 解读',
      ownerIssue: 'ARIE-47',
      component: InsightsWeeklyReportFallback,
      isPlaceholder: true,
    });
  }
}
