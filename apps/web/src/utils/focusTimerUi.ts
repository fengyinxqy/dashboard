import type { TimerMode } from '@/stores/focusTimer';

export interface FocusTimerUiState {
  mode: TimerMode;
  isRunning: boolean;
  hasActiveSession: boolean;
  startedAt: string | null;
  saving: boolean;
  saveError: boolean;
}

export function getFocusTimerStatusLabel(state: FocusTimerUiState): string {
  if (state.saving) return '保存中';
  if (state.saveError) return '保存失败';
  if (state.isRunning) {
    return state.mode === 'focus' ? '专注中' : '休息中';
  }
  if (state.hasActiveSession || Boolean(state.startedAt)) {
    return '已暂停';
  }
  return state.mode === 'focus' ? '待开始' : '休息档';
}

export interface FocusTaskCandidate {
  id: string;
  title: string;
}

export type FocusTaskOption = {
  label: string;
  value: string;
  disabled?: boolean;
};

export interface FocusTaskSelectState {
  value: string | null;
  options: FocusTaskOption[];
}

export function getFocusTaskFallbackLabel(linkedTaskTitle: string): string {
  const trimmed = linkedTaskTitle.trim();
  return trimmed || '已关联任务';
}

export function resolveFocusTaskSelectState(params: {
  tasks: readonly FocusTaskCandidate[];
  linkedTaskId: string | null;
  linkedTaskTitle: string;
  isLocked: boolean;
}): FocusTaskSelectState {
  const options: FocusTaskOption[] = params.tasks.map((task) => ({
    label: task.title,
    value: task.id,
  }));

  if (!params.linkedTaskId) {
    return { value: null, options };
  }

  const matched = params.tasks.some((task) => task.id === params.linkedTaskId);
  if (matched) {
    return { value: params.linkedTaskId, options };
  }

  if (!params.isLocked) {
    return { value: null, options };
  }

  return {
    value: params.linkedTaskId,
    options: [
      {
        label: getFocusTaskFallbackLabel(params.linkedTaskTitle),
        value: params.linkedTaskId,
        disabled: true,
      },
      ...options,
    ],
  };
}

export function getFocusTimerPresetLockMessage(state: FocusTimerUiState): string | null {
  if (state.saving) return '正在保存当前计时，请稍候';
  if (state.saveError) return '保存失败待重试，请先点击 ✓ 重试或重置当前计时';
  if (state.isRunning || state.hasActiveSession || Boolean(state.startedAt)) {
    return '请先结束或重置当前计时';
  }
  return null;
}
