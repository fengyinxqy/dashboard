import type { InsightsPeriodKey, InsightsPeriodResponse } from '@dashboard/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api/endpoints';
import type { InsightsDetailTabId } from '@/modules/insights/registry';
import { formatLocalDate } from '@/utils/date';
import {
  addUtcDays,
  buildAnnualHeatmapGrid,
  buildInsightsPeriodQuery,
  buildInsightsRequestKey,
  computeVerifiableMilestones,
  getAvailableHeatmapYears,
  getUtcWeekdayIndex,
  type HeatmapMetric,
  isLeapYear,
  isValidYmd,
  validateCustomDateRange,
} from '@/utils/insights';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

export const useInsightsStore = defineStore('insights', () => {
  const initialToday = formatLocalDate();
  const initialYear = Number(initialToday.slice(0, 4)) || new Date().getFullYear();

  // ---- Unified top time filter ----
  const periodKey = ref<InsightsPeriodKey>('this_week');
  const customStart = ref<string>(addUtcDays(initialToday, -13));
  const customEnd = ref<string>(initialToday);
  const customValidationError = ref<string | null>(null);

  const periodData = ref<InsightsPeriodResponse | null>(null);
  const periodLoadedKey = ref<string | null>(null);
  const periodLoading = ref(false);
  const periodError = ref<string | null>(null);

  // ---- Independent Annual Heatmap state (does NOT sync with top time filter) ----
  const heatmapYear = ref<number>(initialYear);
  const heatmapMetric = ref<HeatmapMetric>('overall');
  const heatmapData = ref<InsightsPeriodResponse | null>(null);
  const heatmapLoadedYear = ref<number | null>(null);
  const heatmapLoading = ref(false);
  const heatmapError = ref<string | null>(null);
  const selectedHeatmapDate = ref<string>(initialToday);

  // ---- Day Detail Drawer ----
  const drawerOpen = ref(false);
  const drawerDate = ref<string | null>(null);

  // ---- Section expand/collapse (strictly following ARIE-39 / ARIE-41 confirmed defaults) ----
  const reportExpanded = ref(true);
  const aiExpanded = ref(false);
  const detailsExpanded = ref(false);
  const activeDetailTab = ref<InsightsDetailTabId>('time');

  // ---- Child module UI state persisted across SPA route transitions (return state) ----
  const timeTaskFilter = ref<'all' | 'timed' | 'untimed' | 'attention'>('all');
  const habitFilter = ref<'all' | 'active'>('all');
  const habitCalendarMode = ref<'14d' | '28d' | 'period'>('14d');
  const selectedHabitId = ref<string | null>(null);
  const weeklyReportWeekStart = ref<string | null>(null);
  const lastScrollY = ref<number>(0);
  const hasVisited = ref(false);

  // ---- Request race-condition guards ----
  let periodReqSeq = 0;
  let periodAbort: AbortController | null = null;
  let heatmapReqSeq = 0;
  let heatmapAbort: AbortController | null = null;

  const activeQuery = computed(() =>
    buildInsightsPeriodQuery(periodKey.value, customStart.value, customEnd.value),
  );
  const activeRequestKey = computed(() => buildInsightsRequestKey(activeQuery.value));

  /**
   * 仅当已加载响应与当前激活筛选键完全一致时才返回，杜绝切换筛选后的旧数据残留。
   */
  const activePeriodData = computed<InsightsPeriodResponse | null>(() => {
    if (!periodData.value) return null;
    return periodLoadedKey.value === activeRequestKey.value ? periodData.value : null;
  });

  /**
   * 仅当已加载年度响应与当前选定年份完全一致时才返回，杜绝切年后旧年份格子残留。
   */
  const activeHeatmapData = computed<InsightsPeriodResponse | null>(() => {
    if (!heatmapData.value) return null;
    return heatmapLoadedYear.value === heatmapYear.value ? heatmapData.value : null;
  });

  const serverToday = computed<string>(
    () => activePeriodData.value?.meta.today ?? activeHeatmapData.value?.meta.today ?? initialToday,
  );

  const coverageStart = computed<string | null>(
    () =>
      activePeriodData.value?.coverage_start ?? activeHeatmapData.value?.coverage_start ?? null,
  );

  const coverageEnd = computed<string | null>(
    () => activePeriodData.value?.coverage_end ?? activeHeatmapData.value?.coverage_end ?? null,
  );

  const availableHeatmapYears = computed<number[]>(() =>
    getAvailableHeatmapYears(serverToday.value, coverageStart.value),
  );

  const heatmapGrid = computed(() =>
    buildAnnualHeatmapGrid(
      heatmapYear.value,
      activeHeatmapData.value,
      heatmapMetric.value,
      serverToday.value,
    ),
  );

  const milestones = computed(() =>
    computeVerifiableMilestones(activeHeatmapData.value, heatmapYear.value),
  );

  const selectedHeatmapCell = computed(
    () => heatmapGrid.value.dayMap.get(selectedHeatmapDate.value) ?? null,
  );

  function pickDefaultDateForYear(year: number, response: InsightsPeriodResponse | null): string {
    if (response) {
      const recorded = response.period.days.filter((d) => d.state === 'recorded');
      const lastRecorded = recorded[recorded.length - 1];
      if (lastRecorded) return lastRecorded.date;
      if (response.meta.today.startsWith(`${year}-`)) return response.meta.today;
    }
    if (isLeapYear(year)) return `${year}-02-29`;
    if (serverToday.value.startsWith(`${year}-`)) return serverToday.value;
    return `${year}-12-31`;
  }

  async function fetchPeriod(options?: { force?: boolean }): Promise<void> {
    const query = activeQuery.value;
    const reqKey = buildInsightsRequestKey(query);

    if (query.period === 'custom') {
      const validationMsg = validateCustomDateRange(query.start ?? '', query.end ?? '');
      customValidationError.value = validationMsg;
      if (validationMsg) return;
    } else {
      customValidationError.value = null;
    }

    if (!options?.force && periodLoadedKey.value === reqKey && periodData.value && !periodError.value) {
      return;
    }

    // Cancel previous in-flight request & clear stale data immediately
    periodAbort?.abort();
    const controller = new AbortController();
    periodAbort = controller;
    const seq = ++periodReqSeq;

    if (periodLoadedKey.value !== reqKey) {
      periodData.value = null;
      periodLoadedKey.value = null;
    }
    periodLoading.value = true;
    periodError.value = null;

    try {
      const res = await api.getInsightsPeriod(query, controller.signal);
      if (seq !== periodReqSeq) return;
      periodData.value = res;
      periodLoadedKey.value = reqKey;
      // Align initial custom range suggestion with server today when still untouched
      if (periodKey.value !== 'custom' && customEnd.value === initialToday && res.meta.today !== initialToday) {
        customEnd.value = res.meta.today;
        customStart.value = addUtcDays(res.meta.today, -13);
      }
    } catch (err) {
      if (seq !== periodReqSeq || isAbortError(err)) return;
      periodData.value = null;
      periodLoadedKey.value = null;
      periodError.value = err instanceof Error ? err.message : '加载洞察统计失败';
    } finally {
      if (seq === periodReqSeq) {
        periodLoading.value = false;
      }
    }
  }

  async function fetchHeatmapYear(year: number = heatmapYear.value, options?: { force?: boolean }): Promise<void> {
    if (!options?.force && heatmapLoadedYear.value === year && heatmapData.value && !heatmapError.value) {
      return;
    }

    heatmapAbort?.abort();
    const controller = new AbortController();
    heatmapAbort = controller;
    const seq = ++heatmapReqSeq;

    if (heatmapLoadedYear.value !== year) {
      heatmapData.value = null;
      heatmapLoadedYear.value = null;
    }
    heatmapLoading.value = true;
    heatmapError.value = null;

    try {
      const res = await api.getInsightsPeriod(
        {
          period: 'custom',
          start: `${year}-01-01`,
          end: `${year}-12-31`,
        },
        controller.signal,
      );
      if (seq !== heatmapReqSeq) return;
      heatmapData.value = res;
      heatmapLoadedYear.value = year;

      if (!selectedHeatmapDate.value.startsWith(`${year}-`)) {
        selectedHeatmapDate.value = pickDefaultDateForYear(year, res);
      }
    } catch (err) {
      if (seq !== heatmapReqSeq || isAbortError(err)) return;
      heatmapData.value = null;
      heatmapLoadedYear.value = null;
      heatmapError.value = err instanceof Error ? err.message : `加载 ${year} 年热力图数据失败`;
    } finally {
      if (seq === heatmapReqSeq) {
        heatmapLoading.value = false;
      }
    }
  }

  function invalidateFocusData(): void {
    periodLoadedKey.value = null;
    heatmapLoadedYear.value = null;
  }

  async function init(): Promise<void> {
    await Promise.all([fetchPeriod(), fetchHeatmapYear(heatmapYear.value)]);
  }

  async function selectPeriod(key: InsightsPeriodKey): Promise<void> {
    if (periodKey.value === key && activePeriodData.value && !periodError.value) return;
    periodKey.value = key;
    customValidationError.value = null;
    periodError.value = null;
    if (key === 'custom') {
      // Populate defaults from current serverToday if empty
      if (!customStart.value || !customEnd.value) {
        customEnd.value = serverToday.value;
        customStart.value = addUtcDays(serverToday.value, -13);
      }
      await fetchPeriod();
      return;
    }
    await fetchPeriod();
  }

  async function applyCustomRange(start: string, end: string): Promise<boolean> {
    const err = validateCustomDateRange(start, end);
    customValidationError.value = err;
    if (err) {
      periodError.value = null;
      return false;
    }
    periodKey.value = 'custom';
    customStart.value = start;
    customEnd.value = end;
    await fetchPeriod({ force: true });
    return true;
  }

  function hydrateFromRouteQuery(query: Record<string, unknown>): void {
    const rawPeriod = typeof query.period === 'string' ? query.period : null;
    if (
      rawPeriod === 'this_week' ||
      rawPeriod === 'last_7d' ||
      rawPeriod === 'last_30d' ||
      rawPeriod === 'custom'
    ) {
      periodKey.value = rawPeriod;
      if (rawPeriod === 'custom') {
        const s = typeof query.start === 'string' ? query.start : '';
        const e = typeof query.end === 'string' ? query.end : '';
        if (validateCustomDateRange(s, e) === null) {
          customStart.value = s;
          customEnd.value = e;
        }
      }
    }

    const rawYear = typeof query.year === 'string' ? Number(query.year) : NaN;
    if (Number.isInteger(rawYear) && rawYear >= 1970 && rawYear <= 2100) {
      heatmapYear.value = rawYear;
    }

    const rawTab = typeof query.tab === 'string' ? query.tab : null;
    if (rawTab === 'time' || rawTab === 'habits' || rawTab === 'ai') {
      activeDetailTab.value = rawTab;
    }

    if (query.details === '1') {
      detailsExpanded.value = true;
    } else if (query.details === '0') {
      detailsExpanded.value = false;
    }

    const rawWeek = typeof query.week === 'string' ? query.week : null;
    if (rawWeek && isValidYmd(rawWeek)) {
      const mondayOffset = (getUtcWeekdayIndex(rawWeek) + 6) % 7;
      weeklyReportWeekStart.value = addUtcDays(rawWeek, -mondayOffset);
    }
  }

  async function selectHeatmapYear(year: number, preferredDate?: string): Promise<void> {
    heatmapYear.value = year;
    if (preferredDate && preferredDate.startsWith(`${year}-`)) {
      selectedHeatmapDate.value = preferredDate;
    } else if (!selectedHeatmapDate.value.startsWith(`${year}-`)) {
      selectedHeatmapDate.value = isLeapYear(year) ? `${year}-02-29` : `${year}-12-31`;
    }
    await fetchHeatmapYear(year);
  }

  function selectHeatmapMetric(metric: HeatmapMetric): void {
    heatmapMetric.value = metric;
  }

  function selectHeatmapDate(date: string): void {
    selectedHeatmapDate.value = date;
  }

  async function openDayDrawer(date: string): Promise<void> {
    const targetYear = Number(date.slice(0, 4));
    selectedHeatmapDate.value = date;
    drawerDate.value = date;
    drawerOpen.value = true;
    if (Number.isFinite(targetYear) && targetYear !== heatmapYear.value) {
      await selectHeatmapYear(targetYear, date);
    }
  }

  function closeDayDrawer(): void {
    drawerOpen.value = false;
  }

  async function stepDayDrawer(delta: number): Promise<void> {
    if (!drawerDate.value) return;
    const nextDate = addUtcDays(drawerDate.value, delta);
    await openDayDrawer(nextDate);
  }

  function jumpToDetailTab(tabId: InsightsDetailTabId): void {
    activeDetailTab.value = tabId;
    detailsExpanded.value = true;
  }

  function toggleReportExpanded(): void {
    reportExpanded.value = !reportExpanded.value;
  }

  function toggleAiExpanded(): void {
    aiExpanded.value = !aiExpanded.value;
  }

  function toggleDetailsExpanded(): void {
    detailsExpanded.value = !detailsExpanded.value;
  }

  return {
    // state
    periodKey,
    customStart,
    customEnd,
    customValidationError,
    periodData,
    periodLoadedKey,
    periodLoading,
    periodError,
    heatmapYear,
    heatmapMetric,
    heatmapData,
    heatmapLoadedYear,
    heatmapLoading,
    heatmapError,
    selectedHeatmapDate,
    drawerOpen,
    drawerDate,
    reportExpanded,
    aiExpanded,
    detailsExpanded,
    activeDetailTab,
    timeTaskFilter,
    habitFilter,
    habitCalendarMode,
    selectedHabitId,
    weeklyReportWeekStart,
    lastScrollY,
    hasVisited,

    // getters
    activeQuery,
    activeRequestKey,
    activePeriodData,
    activeHeatmapData,
    serverToday,
    coverageStart,
    coverageEnd,
    availableHeatmapYears,
    heatmapGrid,
    milestones,
    selectedHeatmapCell,

    // actions
    init,
    invalidateFocusData,
    fetchPeriod,
    fetchHeatmapYear,
    selectPeriod,
    applyCustomRange,
    selectHeatmapYear,
    selectHeatmapMetric,
    selectHeatmapDate,
    openDayDrawer,
    closeDayDrawer,
    stepDayDrawer,
    jumpToDetailTab,
    toggleReportExpanded,
    toggleAiExpanded,
    toggleDetailsExpanded,
    hydrateFromRouteQuery,
  };
});
