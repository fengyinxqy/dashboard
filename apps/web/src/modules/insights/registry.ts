import type {
  InsightsPeriodKey,
  InsightsPeriodQuery,
  InsightsPeriodResponse,
} from '@dashboard/shared';
import { type Component, markRaw, reactive } from 'vue';

export type InsightsDetailTabId = 'time' | 'habits' | 'ai';

export interface InsightsModuleContext {
  periodKey: InsightsPeriodKey;
  query: InsightsPeriodQuery;
  periodResponse: InsightsPeriodResponse | null;
  periodLoading: boolean;
  periodError: string | null;
  heatmapYear: number;
  selectedDate: string;
  openDayDrawer: (date: string) => void;
  retryPeriod: () => void;
  jumpToDetailTab: (tabId: InsightsDetailTabId) => void;
}

export interface InsightsDetailTabRegistration {
  id: InsightsDetailTabId;
  label: string;
  order: number;
  ownerIssue: string;
  description: string;
  component: Component;
  isPlaceholder?: boolean;
}

export interface InsightsReportModuleRegistration {
  id: string;
  title: string;
  ownerIssue: string;
  component: Component;
  isPlaceholder?: boolean;
}

interface InsightsRegistryState {
  detailTabs: Record<InsightsDetailTabId, InsightsDetailTabRegistration | null>;
  reportModule: InsightsReportModuleRegistration | null;
}

const state = reactive<InsightsRegistryState>({
  detailTabs: {
    time: null,
    habits: null,
    ai: null,
  },
  reportModule: null,
});

const CANONICAL_TAB_ORDER: readonly InsightsDetailTabId[] = ['time', 'habits', 'ai'];

/**
 * 注册趋势与明细区域的独立模块选项卡（ARIE-44 时间与任务 / ARIE-45 习惯与打卡 / ARIE-46 AI 委派效率）。
 * 后续子任务只需在各自模块入口调用本函数覆盖默认占位组件，无需改动 InsightsView.vue。
 */
export function registerInsightsDetailTab(entry: InsightsDetailTabRegistration): void {
  state.detailTabs[entry.id] = {
    ...entry,
    component: markRaw(entry.component),
  };
}

/**
 * 注册自动周报与可核实 AI 解读独立模块（ARIE-47）。
 */
export function registerInsightsReportModule(entry: InsightsReportModuleRegistration): void {
  state.reportModule = {
    ...entry,
    component: markRaw(entry.component),
  };
}

export function getInsightsDetailTabs(): InsightsDetailTabRegistration[] {
  const list: InsightsDetailTabRegistration[] = [];
  for (const id of CANONICAL_TAB_ORDER) {
    const entry = state.detailTabs[id];
    if (entry) list.push(entry);
  }
  return list.sort((a, b) => a.order - b.order);
}

export function getInsightsDetailTab(
  id: InsightsDetailTabId,
): InsightsDetailTabRegistration | null {
  return state.detailTabs[id] ?? null;
}

export function getInsightsReportModule(): InsightsReportModuleRegistration | null {
  return state.reportModule;
}

export function resetInsightsRegistry(): void {
  state.detailTabs.time = null;
  state.detailTabs.habits = null;
  state.detailTabs.ai = null;
  state.reportModule = null;
}
