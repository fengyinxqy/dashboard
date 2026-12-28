import type { FocusInterval } from '@dashboard/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api/endpoints';
import { pad2 } from '@/utils/date';
import { useInsightsStore } from './insights';
import { useDashboardStore } from './dashboard';

export type TimerMode = 'focus' | 'break';

export interface CompletedFocusNotice {
  taskId: string | null;
  taskTitle: string;
  mode: TimerMode;
  actualMinutes: number;
  timestamp: number;
}

interface PersistedTimerState {
  sessionId: string | null;
  pendingEnd: string | null;
  mode: TimerMode;
  plannedMinutes: number;
  remainingSeconds: number;
  isRunning: boolean;
  startedAt: string | null;
  targetEndMs: number | null;
  currentIntervalStart: string | null;
  intervals: FocusInterval[];
  linkedTaskId: string | null;
  linkedTaskTitle: string;
}

const BASE_TITLE = '个人工作台 · Daily Cockpit';
const STORAGE_KEY = 'daily-cockpit-focus-timer-v1';

// Mobile LAN previews can run outside a secure context where randomUUID is unavailable.
function newSessionId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function loadPersistedTimer(): PersistedTimerState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedTimerState>;
    if (!parsed || (parsed.mode !== 'focus' && parsed.mode !== 'break')) return null;
    const plannedMinutes =
      typeof parsed.plannedMinutes === 'number' && parsed.plannedMinutes >= 1
        ? Math.min(180, Math.round(parsed.plannedMinutes))
        : 25;
    const remainingSeconds =
      typeof parsed.remainingSeconds === 'number' && parsed.remainingSeconds >= 0
        ? Math.round(parsed.remainingSeconds)
        : plannedMinutes * 60;
    const intervals = Array.isArray(parsed.intervals)
      ? parsed.intervals.filter(
          (item): item is FocusInterval =>
            typeof item === 'object' &&
            item !== null &&
            typeof item.start_at === 'string' &&
            typeof item.end_at === 'string',
        )
      : [];
    return {
      sessionId: parsed.sessionId ?? null,
      pendingEnd: parsed.pendingEnd ?? null,
      mode: parsed.mode,
      plannedMinutes,
      remainingSeconds,
      isRunning: Boolean(parsed.isRunning),
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : null,
      targetEndMs: typeof parsed.targetEndMs === 'number' ? parsed.targetEndMs : null,
      currentIntervalStart:
        typeof parsed.currentIntervalStart === 'string' ? parsed.currentIntervalStart : null,
      intervals,
      linkedTaskId: typeof parsed.linkedTaskId === 'string' ? parsed.linkedTaskId : null,
      linkedTaskTitle: typeof parsed.linkedTaskTitle === 'string' ? parsed.linkedTaskTitle : '',
    };
  } catch {
    return null;
  }
}

function savePersistedTimer(state: PersistedTimerState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略隐私模式或配额超限
  }
}

function computeIntervalsMs(intervals: readonly FocusInterval[]): number {
  let total = 0;
  for (const item of intervals) {
    const s = Date.parse(item.start_at);
    const e = Date.parse(item.end_at);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      total += e - s;
    }
  }
  return total;
}

export const useFocusTimerStore = defineStore('focusTimer', () => {
  const mode = ref<TimerMode>('focus');
  const plannedMinutes = ref<number>(25);
  const remainingSeconds = ref<number>(25 * 60);
  const isRunning = ref<boolean>(false);
  const startedAt = ref<string | null>(null);
  const targetEndMs = ref<number | null>(null);
  const currentIntervalStart = ref<string | null>(null);
  const intervals = ref<FocusInterval[]>([]);
  const linkedTaskId = ref<string | null>(null);
  const linkedTaskTitle = ref<string>('');
  const lastCompletedEvent = ref<number>(0);
  const lastCompletedNotice = ref<CompletedFocusNotice | null>(null);

  const saving = ref(false);
  const saveError = ref(false);
  let sessionId: string | null = null;
  let pendingEnd: string | null = null;
  let intervalHandle: number | null = null;

  const totalSeconds = computed(() => plannedMinutes.value * 60);
  const hasActiveSession = computed(() => Boolean(startedAt.value));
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

  function persistLocal(): void {
    savePersistedTimer({
      sessionId,
      pendingEnd,
      mode: mode.value,
      plannedMinutes: plannedMinutes.value,
      remainingSeconds: remainingSeconds.value,
      isRunning: isRunning.value,
      startedAt: startedAt.value,
      targetEndMs: targetEndMs.value,
      currentIntervalStart: currentIntervalStart.value,
      intervals: intervals.value,
      linkedTaskId: linkedTaskId.value,
      linkedTaskTitle: linkedTaskTitle.value,
    });
  }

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

  function closeOpenInterval(endIso: string): void {
    if (!currentIntervalStart.value) return;
    const startMs = Date.parse(currentIntervalStart.value);
    const endMs = Date.parse(endIso);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      intervals.value = [
        ...intervals.value,
        { start_at: currentIntervalStart.value, end_at: endIso },
      ];
    }
    currentIntervalStart.value = null;
  }

  async function persistSession(
    status: 'completed' | 'abandoned',
    endIso: string = new Date().toISOString(),
  ): Promise<number> {
    if (!startedAt.value) return 0;
    closeOpenInterval(endIso);

    const sessionIntervals = intervals.value.filter(
      (item) => Date.parse(item.end_at) > Date.parse(item.start_at),
    );
    const intervalMs = computeIntervalsMs(sessionIntervals);
    const actualMinutes = Math.round(intervalMs / 60_000);

    const payloadMode = mode.value;
    const payloadTaskId = payloadMode === 'focus' ? linkedTaskId.value : null;

    await api.createFocusSession({
      ...(sessionId ? { session_id: sessionId } : {}),
      task_id: payloadTaskId,
      mode: payloadMode,
      planned_minutes: plannedMinutes.value,
      actual_minutes: actualMinutes,
      status,
      started_at: startedAt.value,
      ended_at: endIso,
      ...(sessionIntervals.length > 0 ? { intervals: sessionIntervals } : {}),
    });
    useInsightsStore().invalidateFocusData();
    const dashboard = useDashboardStore();
    void dashboard.fetchToday({ silent: true });
    return actualMinutes;
  }

  async function finalizeCompleted(endIso: string): Promise<void> {
    if (saving.value || !startedAt.value) return;
    saving.value = true;
    saveError.value = false;
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    pendingEnd = endIso;
    closeOpenInterval(endIso);
    persistLocal();
    try {
      const actualMinutes = await persistSession('completed', endIso);
      const timestamp = Date.now();
      lastCompletedEvent.value = timestamp;
      lastCompletedNotice.value = {
        taskId: mode.value === 'focus' ? linkedTaskId.value : null,
        taskTitle: mode.value === 'focus' ? linkedTaskTitle.value : '',
        mode: mode.value,
        actualMinutes,
        timestamp,
      };
      startedAt.value = null;
      sessionId = null;
      pendingEnd = null;
      intervals.value = [];
      remainingSeconds.value = plannedMinutes.value * 60;
      persistLocal();
    } catch {
      saveError.value = true;
    } finally {
      saving.value = false;
      syncDocumentTitle();
    }
  }

  function tick(): void {
    if (!targetEndMs.value) return;
    const left = Math.ceil((targetEndMs.value - Date.now()) / 1000);
    if (left <= 0) {
      const endIso = new Date(targetEndMs.value).toISOString();
      remainingSeconds.value = 0;
      isRunning.value = false;
      targetEndMs.value = null;
      clearTicker();
      syncDocumentTitle();
      finalizeCompleted(endIso);
      return;
    }
    remainingSeconds.value = left;
    syncDocumentTitle();
  }

  function start(): void {
    if (isRunning.value || saving.value || saveError.value) return;
    if (remainingSeconds.value <= 0) {
      remainingSeconds.value = plannedMinutes.value * 60;
    }
    const nowIso = new Date().toISOString();
    if (!startedAt.value) {
      sessionId = newSessionId();
      startedAt.value = nowIso;
      intervals.value = [];
    }
    currentIntervalStart.value = nowIso;
    isRunning.value = true;
    targetEndMs.value = Date.now() + remainingSeconds.value * 1000;
    syncDocumentTitle();
    persistLocal();
    clearTicker();
    intervalHandle = window.setInterval(tick, 500);
  }

  function pause(): void {
    if (!isRunning.value) return;
    tick();
    if (!isRunning.value) return;
    closeOpenInterval(new Date().toISOString());
    isRunning.value = false;
    targetEndMs.value = null;
    clearTicker();
    syncDocumentTitle();
    persistLocal();
  }

  function toggle(): void {
    if (isRunning.value) {
      pause();
    } else {
      start();
    }
  }

  async function completeEarly(): Promise<void> {
    const end = Math.min(Date.now(), targetEndMs.value ?? Infinity);
    await finalizeCompleted(pendingEnd ?? new Date(end).toISOString());
  }

  async function reset(recordAbandoned = false): Promise<void> {
    if (saving.value) return;
    saveError.value = false;
    pendingEnd = null;
    const hadSession = Boolean(startedAt.value && remainingSeconds.value < totalSeconds.value);
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    if (recordAbandoned && hadSession) {
      await persistSession('abandoned', new Date().toISOString());
    }
    sessionId = null;
    startedAt.value = null;
    intervals.value = [];
    currentIntervalStart.value = null;
    remainingSeconds.value = plannedMinutes.value * 60;
    syncDocumentTitle();
    persistLocal();
  }

  function setModeAndDuration(nextMode: TimerMode, minutes: number): void {
    if (hasActiveSession.value || saving.value || saveError.value) return;
    clearTicker();
    isRunning.value = false;
    targetEndMs.value = null;
    startedAt.value = null;
    intervals.value = [];
    currentIntervalStart.value = null;
    mode.value = nextMode;
    plannedMinutes.value = Math.max(1, Math.min(180, Math.round(minutes)));
    remainingSeconds.value = plannedMinutes.value * 60;
    syncDocumentTitle();
    persistLocal();
  }

  function setLinkedTask(taskId: string | null, title = ''): void {
    if (hasActiveSession.value || saving.value || saveError.value) return;
    linkedTaskId.value = taskId;
    linkedTaskTitle.value = title;
    persistLocal();
  }

  function reconcileLinkedTask(availableTasks: readonly { id: string; title: string }[]): void {
    if (!linkedTaskId.value) return;
    const matched = availableTasks.find((task) => task.id === linkedTaskId.value);
    if (matched) {
      if (matched.title !== linkedTaskTitle.value) {
        linkedTaskTitle.value = matched.title;
        persistLocal();
      }
      return;
    }
    if (!hasActiveSession.value && !saving.value && !saveError.value) {
      linkedTaskId.value = null;
      linkedTaskTitle.value = '';
      persistLocal();
    }
  }

  function dismissCompletedNotice(): void {
    lastCompletedNotice.value = null;
  }

  function hydrate(): void {
    const saved = loadPersistedTimer();
    if (!saved) return;
    clearTicker();
    sessionId = saved.sessionId ?? (saved.startedAt ? newSessionId() : null);
    pendingEnd = saved.pendingEnd;
    saveError.value = Boolean(pendingEnd);
    mode.value = saved.mode;
    plannedMinutes.value = saved.plannedMinutes;
    linkedTaskId.value = saved.linkedTaskId;
    linkedTaskTitle.value = saved.linkedTaskTitle;
    startedAt.value = saved.startedAt;
    intervals.value = saved.intervals;
    currentIntervalStart.value = saved.currentIntervalStart;

    if (saved.isRunning && saved.targetEndMs) {
      const left = Math.ceil((saved.targetEndMs - Date.now()) / 1000);
      if (left <= 0) {
        remainingSeconds.value = 0;
        isRunning.value = false;
        targetEndMs.value = null;
        finalizeCompleted(new Date(saved.targetEndMs).toISOString());
      } else {
        remainingSeconds.value = left;
        targetEndMs.value = saved.targetEndMs;
        isRunning.value = true;
        syncDocumentTitle();
        clearTicker();
        intervalHandle = window.setInterval(tick, 500);
      }
    } else {
      remainingSeconds.value = saved.remainingSeconds;
      isRunning.value = false;
      targetEndMs.value = null;
      syncDocumentTitle();
    }
  }

  if (typeof window !== 'undefined') {
    hydrate();
    window.addEventListener('storage', event => {
      if (event.key === STORAGE_KEY && !saving.value) {
        saveError.value = false;
        hydrate();
      }
    });
  }

  return {
    mode,
    plannedMinutes,
    remainingSeconds,
    isRunning,
    startedAt,
    intervals,
    hasActiveSession,
    saving,
    saveError,
    linkedTaskId,
    linkedTaskTitle,
    lastCompletedEvent,
    lastCompletedNotice,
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
    reconcileLinkedTask,
    dismissCompletedNotice,
  };
});
