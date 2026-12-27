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

export function getFocusTimerPresetLockMessage(state: FocusTimerUiState): string | null {
  if (state.saving) return '正在保存当前计时，请稍候';
  if (state.saveError) return '保存失败待重试，请先点击 ✓ 重试或重置当前计时';
  if (state.isRunning || state.hasActiveSession || Boolean(state.startedAt)) {
    return '请先结束或重置当前计时';
  }
  return null;
}
