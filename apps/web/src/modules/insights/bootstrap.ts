import InsightsDetailTabFallback from '@/components/insights/InsightsDetailTabFallback.vue';
import InsightsWeeklyReportFallback from '@/components/insights/InsightsWeeklyReportFallback.vue';
import {
  getInsightsDetailTab,
  getInsightsReportModule,
  registerInsightsDetailTab,
  registerInsightsReportModule,
} from './registry';

let bootstrapped = false;

/**
 * 为洞察页面注册内置基础槽位（不覆盖 ARIE-44/45/46/47 已注册的正式模块）。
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
      description: '已展示当期逐日计划与专注事实（可点击任意行查看当日明细）；完整趋势图与任务下钻将由 ARIE-44 注册接入。',
      component: InsightsDetailTabFallback,
      isPlaceholder: true,
    });
  }

  if (!getInsightsDetailTab('habits')) {
    registerInsightsDetailTab({
      id: 'habits',
      label: '习惯与打卡',
      order: 2,
      ownerIssue: 'ARIE-45',
      description: '已展示当期按自然周聚合的习惯应打卡配额与原始打卡汇总；单习惯连续纪录与日历回看将由 ARIE-45 注册接入。',
      component: InsightsDetailTabFallback,
      isPlaceholder: true,
    });
  }

  if (!getInsightsDetailTab('ai')) {
    registerInsightsDetailTab({
      id: 'ai',
      label: 'AI 委派效率',
      order: 3,
      ownerIssue: 'ARIE-46',
      description: '已展示当期归档交付、周期中位数与收回统计（与个人专注隔离）；完整交付明细表将由 ARIE-46 注册接入。',
      component: InsightsDetailTabFallback,
      isPlaceholder: true,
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
