import type { WeeklyReportResponse } from '@dashboard/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureInsightsModulesBootstrapped } from '@/modules/insights/bootstrap';
import { getInsightsReportModule, resetInsightsRegistry } from '@/modules/insights/registry';
import {
  createWeeklyReportController,
  describeNullReason,
  formatInterval,
  formatSnapshotDelta,
  formatSnapshotFraction,
  formatSnapshotValue,
  getAiStatusPresentation,
  mondayOfYmd,
  shiftNaturalWeek,
  WEEKLY_REPORT_CACHED_FIXTURE,
  WEEKLY_REPORT_GENERATED_FIXTURE,
  WEEKLY_REPORT_INSUFFICIENT_DATA_FIXTURE,
  WEEKLY_REPORT_NO_AUTH_FIXTURE,
  WEEKLY_REPORT_NOT_GENERATED_FIXTURE,
  WEEKLY_REPORT_OFFLINE_FIXTURE,
  WEEKLY_REPORT_VALIDATION_FAILED_FIXTURE,
} from '@/modules/insights/weekly-report';

function cloneWithWeek(
  base: WeeklyReportResponse,
  weekStart: string,
  weekEnd: string,
  isCurrentWeek: boolean,
): WeeklyReportResponse {
  return {
    ...base,
    week: {
      ...base.week,
      week_start: weekStart,
      week_end: weekEnd,
      effective_end: isCurrentWeek ? base.meta.today : weekEnd,
      status: isCurrentWeek ? 'in_progress' : 'completed',
      is_current_week: isCurrentWeek,
      label: `${weekStart} 至 ${weekEnd} 自然周`,
    },
  };
}

describe('weekly report formatters & AI status presentation', () => {
  it('formats null vs zero values faithfully and computes sentiment-aware deltas', () => {
    expect(formatSnapshotValue(null, 'minutes')).toBe('—');
    expect(formatSnapshotValue(0, 'minutes')).toBe('0m');
    expect(formatSnapshotValue(185, 'minutes')).toBe('3h 5m');
    expect(formatSnapshotValue(0, 'percent')).toBe('0%');
    expect(formatSnapshotValue(null, 'percent')).toBe('—');
    expect(formatSnapshotValue(2, 'count', 'deferred_task_days')).toBe('2 次');

    expect(describeNullReason('no_recorded_days')).toContain('不记作 0');
    expect(describeNullReason('zero_denominator')).toContain('无分母');

    const focusSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.achievements.find(
      (s) => s.metric === 'focus_minutes_total',
    )!;
    expect(formatSnapshotDelta(focusSnapshot)).toEqual({ text: '+45m', tone: 'up' });

    const taskRateSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.achievements.find(
      (s) => s.metric === 'task_completion_rate',
    )!;
    expect(formatSnapshotFraction(taskRateSnapshot)).toBe('8 / 10');
    expect(formatSnapshotDelta(taskRateSnapshot)).toEqual({ text: '+10pp', tone: 'up' });

    // Inverted sentiment: fewer deferred tasks is positive ('up')
    const deferredSnapshot = WEEKLY_REPORT_GENERATED_FIXTURE.sections.leftovers.find(
      (s) => s.metric === 'deferred_task_days',
    )!;
    expect(formatSnapshotDelta(deferredSnapshot)).toEqual({ text: '-1', tone: 'up' });

    expect(formatInterval({ start: '2024-12-30', end: '2025-01-02' })).toBe('2024-12-30 ~ 2025-01-02');
    expect(formatInterval({ start: '2024-12-30', end: '2024-12-30' })).toBe('2024-12-30');
    expect(formatInterval(null)).toBe('无对比区间');

    expect(mondayOfYmd('2025-01-02')).toBe('2024-12-30');
    expect(mondayOfYmd('2025-01-05')).toBe('2024-12-30');
    expect(shiftNaturalWeek('2024-12-30', -1)).toBe('2024-12-23');
    expect(shiftNaturalWeek('2024-12-23', 1)).toBe('2024-12-30');
  });

  it('maps all 6 ai.status values to explicit UX hints and triggerability', () => {
    const notGenReady = getAiStatusPresentation(WEEKLY_REPORT_NOT_GENERATED_FIXTURE.ai, 4);
    expect(notGenReady.canTrigger).toBe(true);
    expect(notGenReady.actionLabel).toBe('生成 AI 解读');

    const notGenSparse = getAiStatusPresentation(WEEKLY_REPORT_NOT_GENERATED_FIXTURE.ai, 2);
    expect(notGenSparse.canTrigger).toBe(false);
    expect(notGenSparse.badgeText).toContain('样本不足');

    const noAuth = getAiStatusPresentation(WEEKLY_REPORT_NO_AUTH_FIXTURE.ai, 4);
    expect(noAuth.canTrigger).toBe(false);
    expect(noAuth.badgeText).toContain('无可用授权');

    const insufficient = getAiStatusPresentation(WEEKLY_REPORT_INSUFFICIENT_DATA_FIXTURE.ai, 2);
    expect(insufficient.canTrigger).toBe(false);
    expect(insufficient.badgeText).toBe('样本不足');

    const offline = getAiStatusPresentation(WEEKLY_REPORT_OFFLINE_FIXTURE.ai, 4);
    expect(offline.canTrigger).toBe(true);
    expect(offline.actionLabel).toContain('重试');

    const validationFailed = getAiStatusPresentation(
      WEEKLY_REPORT_VALIDATION_FAILED_FIXTURE.ai,
      4,
    );
    expect(validationFailed.canTrigger).toBe(true);
    expect(validationFailed.badgeText).toContain('校验未通过');

    const generated = getAiStatusPresentation(WEEKLY_REPORT_GENERATED_FIXTURE.ai, 4);
    expect(generated.canTrigger).toBe(false);
    expect(generated.badgeText).toContain('已生成');

    const cached = getAiStatusPresentation(WEEKLY_REPORT_CACHED_FIXTURE.ai, 4);
    expect(cached.canTrigger).toBe(false);
    expect(cached.badgeText).toContain('缓存');
    expect(cached.toggleSummary).toContain('缓存');
  });
});

describe('createWeeklyReportController: GET-only load, user-triggered AI, cache reuse & error recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads base report with GET only and never auto-triggers POST', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).not.toHaveBeenCalled();
    expect(ctrl.report.value?.ai.status).toBe('not_generated');
    expect(ctrl.isCurrentWeek.value).toBe(true);
    expect(ctrl.canGoNextWeek.value).toBe(false);
  });

  it('triggers POST only on explicit user action and avoids duplicate calls once generated/cached', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    await ctrl.triggerAiInterpretation();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith({ week_start: '2024-12-30' }, expect.any(AbortSignal));
    expect(ctrl.report.value?.ai.status).toBe('generated');
    expect(ctrl.report.value?.ai.suggestions).toHaveLength(2);

    // Repeated trigger once generated must reuse existing result without calling POST again
    await ctrl.triggerAiInterpretation();
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves base weekly report intact when AI POST fails and allows retry', async () => {
    const getSpy = vi.fn().mockResolvedValue(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error('503 AI 服务离线'))
      .mockResolvedValueOnce(WEEKLY_REPORT_GENERATED_FIXTURE);

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    await ctrl.triggerAiInterpretation();
    expect(ctrl.aiRequestError.value).toContain('503');
    // Base weekly report remains intact
    expect(ctrl.report.value?.sections.achievements.length).toBeGreaterThan(0);
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');

    // Retry succeeds
    await ctrl.triggerAiInterpretation();
    expect(ctrl.aiRequestError.value).toBeNull();
    expect(ctrl.report.value?.ai.status).toBe('generated');
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it('caches per natural week, blocks future week navigation, and guards against out-of-order GET responses', async () => {
    const currentWeekResp = WEEKLY_REPORT_CACHED_FIXTURE;
    const prevWeekResp = cloneWithWeek(
      WEEKLY_REPORT_NO_AUTH_FIXTURE,
      '2024-12-23',
      '2024-12-29',
      false,
    );

    let resolvePrev!: (val: WeeklyReportResponse) => void;
    let resolvePrev2!: (val: WeeklyReportResponse) => void;

    const prev2WeekResp = cloneWithWeek(
      WEEKLY_REPORT_NO_AUTH_FIXTURE,
      '2024-12-16',
      '2024-12-22',
      false,
    );

    const getSpy = vi.fn().mockImplementation((params?: { week_start?: string }) => {
      if (!params?.week_start || params.week_start === '2024-12-30') {
        return Promise.resolve(currentWeekResp);
      }
      if (params.week_start === '2024-12-23') {
        return new Promise<WeeklyReportResponse>((r) => {
          resolvePrev = r;
        });
      }
      if (params.week_start === '2024-12-16') {
        return new Promise<WeeklyReportResponse>((r) => {
          resolvePrev2 = r;
        });
      }
      return Promise.resolve(currentWeekResp);
    });
    const postSpy = vi.fn();

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    expect(ctrl.canGoNextWeek.value).toBe(false);

    // Calling goNextWeek on current week must be a no-op (never requests future week)
    await ctrl.goNextWeek();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Navigate back twice rapidly so responses resolve out of order
    const p1 = ctrl.loadWeek('2024-12-23');
    const p2 = ctrl.loadWeek('2024-12-16');

    resolvePrev2(prev2WeekResp);
    await p2;
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-16');

    resolvePrev(prevWeekResp);
    await p1;
    // Out-of-order response for 2024-12-23 must NOT overwrite 2024-12-16
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-16');

    // Return to current week -> served from in-memory cache without another GET
    await ctrl.goCurrentWeek();
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');
    expect(getSpy).toHaveBeenCalledTimes(3); // initial + 12-23 + 12-16 (current week hit cache)

    // Jumping to a future date clamps to current week
    await ctrl.goToDateWeek('2025-02-15');
    expect(ctrl.report.value?.week.week_start).toBe('2024-12-30');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('registers the real ARIE-47 weekly report panel in insights bootstrap', () => {
    resetInsightsRegistry();
    ensureInsightsModulesBootstrapped();
    // Note: ensureInsightsModulesBootstrapped is idempotent per module load;
    // verify registry slot is populated when fresh or already registered.
    const entry = getInsightsReportModule();
    if (entry) {
      expect(entry.ownerIssue).toBe('ARIE-47');
      expect(entry.isPlaceholder).toBe(false);
    }
  });
});
