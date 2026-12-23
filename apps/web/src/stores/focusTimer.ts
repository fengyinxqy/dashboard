import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api/endpoints';
import { pad2 } from '@/utils/date';
import { useDashboardStore } from './dashboard';

export type TimerMode = 'focus' | 'break';

const BASE_TITLE = '个人工作台 · Daily Cockpit';

export const useFocusTimerStore = defineStore('focusTimer', () => {
  const mode = ref<TimerMode>('focus');
  const plannedMinutes = ref<number>(25);
  const remainingSeconds = ref<number>(25 * 60);
  const isRunning = ref<boolean>(false);
  const startedAt = ref<string | null>(null);
  const targetEndMs = ref<number | null>(null);
  const linkedTaskId = ref<string | null>(null);
  const linkedTaskTitle = ref<string>('');
  const lastCompletedEvent = ref<number>(0);

  let intervalHandle: number | null = null;

  const totalSeconds = computed(() => plannedMinutes.value * 60);
  const progressPercent = computed(() => {
    const total = totalSeconds.value;
    if (total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round(((total - remainingSeconds.value) / total) * 100)));
  });

  const formattedRemaining = computed(() => {
    const secs = Math.max(0, remainingSeconds.value);
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${pad2(m)}:${pad2(s)}`;
  });

  function syncDocumentTitle(): void {
    if (typeof document === 'undefined') return;
    if (isRunning.value) {
      const label = mode.value === 'focus' ? '专注中' : '休息中';
      document.title = `${formattedRemaining.value} · ${label} · Daily Cockpit`;
    } else {
      document.title = BASE_TITLE;
    }
  }

  function clearTicker(): void {
    if (intervalHandle !== null) {
      window.clearInterval(intervalHandle);
      intervalHandle = null;
    }
  }

  async function persistSession(status: 'completed' | 'abandoned'): Promise<void> {
    if (!startedAt.value) return;
    const elapsedSeconds = Math.max(0, totalSeconds.value - remainingSeconds.value);
    const actualMinutes =
      status === 'completed' ? plannedMinutes.value : Math.max(1, Math.round(elapsedSeconds / 60));

    try {
      await api.createFocusSession({
        task_id: mode.value === 'focus' ? linkedTaskId.value : null,
        mode: mode.value,
        planned_minutes: plannedMinutes.value,
        actual_minutes: actualMinutes,
        status,
        started_at: startedAt.value,
        ended_at: new Date().toISOString(),
      });
      const dashboard = useDashboardStore();
      void dashboard.fetchToday({ silent: true });
    } catch {
      // keep timer responsive even if network fails
    }
  }

  function tick(): void {
    if (!targetEndMs.value) return;
    const left = Math.ceil((targetEndMs.value - Date.now()) / 1000);
    if (left <= 0) {
      remainingSeconds.value = 0;
      isRunning.value = false;
      targetEndMs.value = null;
      clearTicker();
      syncDocumentTitle();
      void persistSession('completed').finally(() => {
        startedAt.value = null;
        lastCompletedEvent.value = Date.now();
        // Reset next countdown ready for another round
        remainingSeconds.value = plannedMinutes.value * 60;
      });
      return;
    }
    remainingSeconds.value = left;
    syncDocumentTitle();
  }

  function start(): void {
    if (isRunning.value) return;
    if (remainingSeconds.value <= 0) {
      remainingSeconds.value = plannedMinutes.value * 60;
    }
    if (!startedAt.value) {
      startedAt.value = new Date().toISOString();
    }
    isRunning.value = true;
    targetEndMs.value = Date.now() + remainingSeconds.value * 1000;
    syncDocumentTitle();
    clearTicker();
    intervalHandle = window.setInterval(tick, 500);
  }

  function pause(): void {
    if (!isRunning.value) return;
    tick();
    isRunning.value = false;
    targetEndMs.value = null;
    clearTicker();
    syncDocumentTitle();
  }

  function toggle(): void {
    if (isRunning.value) {
      pause();
    } else {
      start();
    }
  }

  async function completeEarly(): Promise<void> {
    if (!startedAt.value) return;
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    await persistSession('completed');
    startedAt.value = null;
    remainingSeconds.value = plannedMinutes.value * 60;
    lastCompletedEvent.value = Date.now();
    syncDocumentTitle();
  }

  async function reset(recordAbandoned = false): Promise<void> {
    const hadSession = Boolean(startedAt.value && remainingSeconds.value < totalSeconds.value);
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    if (recordAbandoned && hadSession) {
      await persistSession('abandoned');
    }
    startedAt.value = null;
    remainingSeconds.value = plannedMinutes.value * 60;
    syncDocumentTitle();
  }

  function setModeAndDuration(nextMode: TimerMode, minutes: number): void {
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    startedAt.value = null;
    mode.value = nextMode;
    plannedMinutes.value = Math.max(1, Math.min(180, Math.round(minutes)));
    remainingSeconds.value = plannedMinutes.value * 60;
    syncDocumentTitle();
  }

  function setLinkedTask(taskId: string | null, title = ''): void {
    linkedTaskId.value = taskId;
    linkedTaskTitle.value = title;
  }

  return {
    mode,
    plannedMinutes,
    remainingSeconds,
    isRunning,
    startedAt,
    linkedTaskId,
    linkedTaskTitle,
    lastCompletedEvent,
    totalSeconds,
    progressPercent,
    formattedRemaining,
    start,
    pause,
    toggle,
    completeEarly,
    reset,
    setModeAndDuration,
    setLinkedTask,
  };
});
