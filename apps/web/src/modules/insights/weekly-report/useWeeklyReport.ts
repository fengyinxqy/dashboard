import type { WeeklyReportResponse } from '@dashboard/shared';
import { computed, ref } from 'vue';
import { api } from '@/api/endpoints';
import { mondayOfYmd, shiftNaturalWeek } from './formatters';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

export interface WeeklyReportApiClient {
  getInsightsWeeklyReport: typeof api.getInsightsWeeklyReport;
  generateInsightsWeeklyReportAi: typeof api.generateInsightsWeeklyReportAi;
}

export interface CreateWeeklyReportControllerOptions {
  client?: WeeklyReportApiClient;
  initialData?: WeeklyReportResponse | null;
  initialWeekStart?: string | null;
}

/**
 * 自动周报与可核实 AI 解读的独立状态控制器：
 * - GET 仅读取基础周报与已缓存建议，绝不自动调用 POST；
 * - 按自然周 week_start 缓存当次会话已加载响应，切换回已看周次不重复请求；
 * - 重复点击或已命中缓存（ai.status === 'generated'）不再重复调用 AI 生成；
 * - 支持请求竞态保护，快速切换自然周不串数据；
 * - POST 失败时完整保留基础周报，仅在 AI 区域展示可重试错误。
 */
export function createWeeklyReportController(options: CreateWeeklyReportControllerOptions = {}) {
  const client = options.client ?? api;

  const selectedWeekStart = ref<string | null>(
    options.initialData?.week.week_start ??
      (options.initialWeekStart ? mondayOfYmd(options.initialWeekStart) : null),
  );
  const currentWeekStart = ref<string | null>(
    options.initialData?.week.is_current_week
      ? options.initialData.week.week_start
      : options.initialData
        ? mondayOfYmd(options.initialData.meta.today)
        : null,
  );

  const report = ref<WeeklyReportResponse | null>(options.initialData ?? null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const aiSubmitting = ref(false);
  const aiRequestError = ref<string | null>(null);

  const weekCache = new Map<string, WeeklyReportResponse>();
  if (options.initialData) {
    weekCache.set(options.initialData.week.week_start, options.initialData);
  }

  let loadSeq = 0;
  let loadAbort: AbortController | null = null;
  let aiReqSeq = 0;
  let aiAbort: AbortController | null = null;

  const activeWeekStart = computed<string | null>(
    () => report.value?.week.week_start ?? selectedWeekStart.value,
  );

  const isCurrentWeek = computed<boolean>(() => {
    if (report.value) return report.value.week.is_current_week;
    if (selectedWeekStart.value === null) return true;
    if (currentWeekStart.value) return selectedWeekStart.value >= currentWeekStart.value;
    return false;
  });

  const canGoNextWeek = computed<boolean>(() => {
    if (loading.value) return false;
    return !isCurrentWeek.value && Boolean(activeWeekStart.value);
  });

  const canGoPrevWeek = computed<boolean>(() => !loading.value && Boolean(activeWeekStart.value));

  async function loadWeek(
    weekStart?: string | null,
    opts?: { force?: boolean },
  ): Promise<WeeklyReportResponse | null> {
    const normalized = weekStart ? mondayOfYmd(weekStart) : null;
    const targetCacheKey = normalized ?? currentWeekStart.value;

    selectedWeekStart.value = normalized;
    aiRequestError.value = null;

    // 取消上一次仍在进行的 AI 触发，避免切换自然周后旧周 AI 写回当前周
    if (aiAbort) {
      aiAbort.abort();
      aiAbort = null;
      aiReqSeq += 1;
      aiSubmitting.value = false;
    }

    if (!opts?.force && targetCacheKey && weekCache.has(targetCacheKey)) {
      const cached = weekCache.get(targetCacheKey)!;
      report.value = cached;
      error.value = null;
      loading.value = false;
      return cached;
    }

    loadAbort?.abort();
    const controller = new AbortController();
    loadAbort = controller;
    const seq = ++loadSeq;

    loading.value = true;
    error.value = null;
    if (report.value && targetCacheKey && report.value.week.week_start !== targetCacheKey) {
      report.value = null;
    }

    try {
      const res = await client.getInsightsWeeklyReport(
        normalized ? { week_start: normalized } : undefined,
        controller.signal,
      );
      if (seq !== loadSeq) return null;

      report.value = res;
      selectedWeekStart.value = res.week.week_start;
      currentWeekStart.value = mondayOfYmd(res.meta.today);
      weekCache.set(res.week.week_start, res);
      return res;
    } catch (err) {
      if (seq !== loadSeq || isAbortError(err)) return null;
      error.value = err instanceof Error ? err.message : '加载自然周报失败';
      return null;
    } finally {
      if (seq === loadSeq) {
        loading.value = false;
      }
    }
  }

  /**
   * 仅由用户显式点击「生成 AI 解读」或「重试」触发。
   * 已命中缓存或已生成（ai.status === 'generated'）时直接复用，不再重复发 POST。
   */
  async function triggerAiInterpretation(): Promise<WeeklyReportResponse | null> {
    if (aiSubmitting.value) return report.value;
    if (report.value?.ai.status === 'generated') {
      return report.value;
    }

    const targetWeek = report.value?.week.week_start ?? selectedWeekStart.value;

    aiAbort?.abort();
    const controller = new AbortController();
    aiAbort = controller;
    const seq = ++aiReqSeq;

    aiSubmitting.value = true;
    aiRequestError.value = null;

    try {
      const res = await client.generateInsightsWeeklyReportAi(
        targetWeek ? { week_start: targetWeek } : {},
        controller.signal,
      );
      if (seq !== aiReqSeq) return null;

      report.value = res;
      selectedWeekStart.value = res.week.week_start;
      currentWeekStart.value = mondayOfYmd(res.meta.today);
      weekCache.set(res.week.week_start, res);
      return res;
    } catch (err) {
      if (seq !== aiReqSeq || isAbortError(err)) return null;
      // 保留上方基础周报完整可用，仅在 AI 面板提示错误并允许重试
      aiRequestError.value =
        err instanceof Error ? err.message : 'AI 解读请求失败（离线或超时），基础周报已保留';
      return null;
    } finally {
      if (seq === aiReqSeq) {
        aiSubmitting.value = false;
      }
    }
  }

  async function goPreviousWeek(): Promise<void> {
    const base = activeWeekStart.value;
    if (!base) return;
    await loadWeek(shiftNaturalWeek(base, -1));
  }

  async function goNextWeek(): Promise<void> {
    const base = activeWeekStart.value;
    if (!base || isCurrentWeek.value) return;
    const next = shiftNaturalWeek(base, 1);
    if (currentWeekStart.value && next > currentWeekStart.value) {
      await loadWeek(currentWeekStart.value);
      return;
    }
    await loadWeek(next);
  }

  async function goCurrentWeek(): Promise<void> {
    await loadWeek(currentWeekStart.value);
  }

  async function goToDateWeek(ymd: string): Promise<void> {
    const target = mondayOfYmd(ymd);
    if (currentWeekStart.value && target > currentWeekStart.value) {
      await loadWeek(currentWeekStart.value);
      return;
    }
    await loadWeek(target);
  }

  async function invalidateCacheAndReload(): Promise<WeeklyReportResponse | null> {
    weekCache.clear();
    return loadWeek(activeWeekStart.value, { force: true });
  }

  function dispose(): void {
    loadAbort?.abort();
    aiAbort?.abort();
  }

  return {
    selectedWeekStart,
    currentWeekStart,
    activeWeekStart,
    report,
    loading,
    error,
    aiSubmitting,
    aiRequestError,
    isCurrentWeek,
    canGoNextWeek,
    canGoPrevWeek,
    loadWeek,
    invalidateCacheAndReload,
    triggerAiInterpretation,
    goPreviousWeek,
    goNextWeek,
    goCurrentWeek,
    goToDateWeek,
    dispose,
  };
}
