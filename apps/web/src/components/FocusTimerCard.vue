<script setup lang="ts">
import type { Task } from '@dashboard/shared';
import { Check, Pause, Play, RotateCcw, Timer } from 'lucide-vue-next';
import { NButton, NSelect, NTooltip, useMessage } from 'naive-ui';
import { computed, watch } from 'vue';
import { api } from '@/api/endpoints';
import { useDashboardStore } from '@/stores/dashboard';
import { type TimerMode, useFocusTimerStore } from '@/stores/focusTimer';
import {
  getFocusTaskFallbackLabel,
  getFocusTimerPresetLockMessage,
  getFocusTimerStatusLabel,
  resolveFocusTaskSelectState,
} from '@/utils/focusTimerUi';

const props = defineProps<{
  tasks: Task[];
  completedSessions: number;
  focusMinutes: number;
  embedded?: boolean;
}>();

const timer = useFocusTimerStore();
const dashboard = useDashboardStore();
const message = useMessage();

const RING_RADIUS = 38;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const PRESETS: Array<{ label: string; shortLabel: string; mode: TimerMode; minutes: number }> = [
  { label: '专注 25m', shortLabel: '25m', mode: 'focus', minutes: 25 },
  { label: '深度 50m', shortLabel: '50m', mode: 'focus', minutes: 50 },
  { label: '短休 5m', shortLabel: '5m', mode: 'break', minutes: 5 },
  { label: '长休 15m', shortLabel: '15m', mode: 'break', minutes: 15 },
];

const isTaskLocked = computed(() => timer.hasActiveSession || timer.saving || timer.saveError);

const taskSelectState = computed(() =>
  resolveFocusTaskSelectState({
    tasks: props.tasks,
    linkedTaskId: timer.linkedTaskId,
    linkedTaskTitle: timer.linkedTaskTitle,
    isLocked: isTaskLocked.value,
  }),
);

const taskOptions = computed(() => taskSelectState.value.options);
const selectedTaskValue = computed(() => taskSelectState.value.value);

function fallbackTaskOption(value: string | number) {
  return {
    label: getFocusTaskFallbackLabel(timer.linkedTaskTitle),
    value,
  };
}

watch(
  [() => props.tasks, () => timer.linkedTaskId, isTaskLocked],
  ([tasks]) => {
    timer.reconcileLinkedTask(tasks);
  },
  { immediate: true },
);

const ringDashOffset = computed(() => {
  const ratio = Math.min(1, Math.max(0, timer.progressPercent / 100));
  return RING_CIRCUMFERENCE * (1 - ratio);
});

const timerUiState = computed(() => ({
  mode: timer.mode,
  isRunning: timer.isRunning,
  hasActiveSession: timer.hasActiveSession,
  startedAt: timer.startedAt,
  saving: timer.saving,
  saveError: timer.saveError,
}));

const statusLabel = computed(() => getFocusTimerStatusLabel(timerUiState.value));

const presetLockMessage = computed(() => getFocusTimerPresetLockMessage(timerUiState.value));

function selectPreset(preset: (typeof PRESETS)[number]): void {
  if (presetLockMessage.value) {
    message.info(presetLockMessage.value);
    return;
  }
  timer.setModeAndDuration(preset.mode, preset.minutes);
}

function handleTaskChange(taskId: string | null): void {
  if (!taskId) {
    timer.setLinkedTask(null, '');
    return;
  }
  const found = props.tasks.find((t) => t.id === taskId);
  timer.setLinkedTask(taskId, found?.title ?? '');
}

async function handleFinishEarly(): Promise<void> {
  if (timer.saving) return;
  await timer.completeEarly();
  if (!timer.saveError) {
    message.success('已记录本次专注时段');
  } else {
    message.error('保存专注记录失败，请点击 ✓ 重试');
  }
}

async function handleReset(): Promise<void> {
  await timer.reset(false);
}

async function handleCompleteLinkedTask(): Promise<void> {
  const notice = timer.lastCompletedNotice;
  if (!notice?.taskId) return;
  try {
    await api.updateTask(notice.taskId, { status: 'done' });
    message.success(`已将「${notice.taskTitle || '关联任务'}」标记为完成`);
    timer.dismissCompletedNotice();
    if (timer.linkedTaskId === notice.taskId && !isTaskLocked.value) {
      timer.setLinkedTask(null, '');
    }
    void dashboard.fetchToday({ silent: true });
  } catch (err) {
    message.error(err instanceof Error ? err.message : '标记任务完成失败');
  }
}

watch(
  () => timer.lastCompletedEvent,
  (val, prev) => {
    if (val && val !== prev) {
      message.success(
        timer.mode === 'focus' ? '完成一个专注番茄，干得漂亮' : '休息结束，准备进入下一轮',
      );
    }
  },
);
</script>

<template>
  <component
    :is="embedded ? 'div' : 'section'"
    :class="[
      embedded ? 'focus-embedded' : 'surface-card focus-card',
      { 'is-running': timer.isRunning, 'is-break': timer.mode === 'break' },
    ]"
  >
    <div v-if="!embedded" class="section-header">
      <h2 class="section-title">
        <Timer :size="15" aria-hidden="true" />
        专注番茄钟
      </h2>
      <span class="section-meta tabular-nums">
        今日 {{ completedSessions }} 次 · {{ focusMinutes }} 分钟
      </span>
    </div>

    <div class="instrument-stage">
      <!-- Circular Progress Ring -->
      <div class="dial-shell" :class="{ running: timer.isRunning, break: timer.mode === 'break' }">
        <svg class="dial-svg" viewBox="0 0 92 92" aria-hidden="true">
          <circle class="dial-track" cx="46" cy="46" :r="RING_RADIUS" />
          <circle
            class="dial-progress"
            :class="{ break: timer.mode === 'break' }"
            cx="46"
            cy="46"
            :r="RING_RADIUS"
            :stroke-dasharray="RING_CIRCUMFERENCE"
            :stroke-dashoffset="ringDashOffset"
          />
        </svg>
        <div class="dial-readout">
          <div
            class="clock-digits tabular-nums"
            :class="{ running: timer.isRunning, break: timer.mode === 'break' }"
          >
            {{ timer.formattedRemaining }}
          </div>
          <div class="dial-status" :class="{ 'is-error': timer.saveError }">
            <span v-if="timer.isRunning" class="status-dot" aria-hidden="true" />
            <span>{{ statusLabel }}</span>
          </div>
        </div>
      </div>

      <!-- Right Controls Stack -->
      <div class="controls-stack">
        <div class="segmented-control preset-bar" role="group" aria-label="计时预设">
          <button
            v-for="preset in PRESETS"
            :key="preset.label"
            type="button"
            class="segmented-btn preset-pill"
            :class="{
              active: timer.mode === preset.mode && timer.plannedMinutes === preset.minutes,
              locked: Boolean(presetLockMessage),
            }"
            :aria-pressed="timer.mode === preset.mode && timer.plannedMinutes === preset.minutes"
            :aria-disabled="Boolean(presetLockMessage) || undefined"
            :title="presetLockMessage ?? preset.label"
            @click="selectPreset(preset)"
          >
            <span class="preset-full">{{ preset.label }}</span>
            <span class="preset-short">{{ preset.shortLabel }}</span>
          </button>
        </div>

        <div class="focus-task-row">
          <NSelect
            :disabled="isTaskLocked"
            :value="selectedTaskValue"
            :options="taskOptions"
            :fallback-option="fallbackTaskOption"
            size="small"
            clearable
            filterable
            placeholder="关联一项今日任务（可选）"
            @update:value="handleTaskChange"
          />
        </div>

        <span v-if="timer.saveError" class="save-error-alert" role="alert">
          保存失败，已暂停。点 ✓ 重试
        </span>
        <div class="focus-actions">
          <NButton
            size="small"
            type="primary"
            :secondary="timer.isRunning"
            style="flex: 1"
            :disabled="timer.saving || timer.saveError"
            @click="timer.toggle()"
          >
            <template #icon>
              <Pause v-if="timer.isRunning" :size="14" aria-hidden="true" />
              <Play v-else :size="14" aria-hidden="true" />
            </template>
            {{ timer.isRunning ? '暂停' : timer.startedAt ? '继续专注' : '开始专注' }}
          </NButton>

          <NTooltip v-if="timer.startedAt" trigger="hover">
            <template #trigger>
              <NButton
                size="small"
                quaternary
                :type="timer.saveError ? 'error' : 'default'"
                :aria-label="timer.saveError ? '重试保存本次专注记录' : '提前完成并记入今日专注'"
                :loading="timer.saving"
                @click="handleFinishEarly"
              >
                <template #icon><Check :size="14" aria-hidden="true" /></template>
              </NButton>
            </template>
            {{ timer.saveError ? '重试保存本次专注记录' : '提前完成并记入今日专注' }}
          </NTooltip>

          <NTooltip trigger="hover">
            <template #trigger>
              <NButton
                size="small"
                quaternary
                aria-label="重置计时"
                :disabled="timer.saving || (!timer.startedAt && !timer.isRunning)"
                @click="handleReset"
              >
                <template #icon><RotateCcw :size="14" aria-hidden="true" /></template>
              </NButton>
            </template>
            重置计时
          </NTooltip>
        </div>
      </div>
    </div>

    <div
      v-if="timer.lastCompletedNotice && timer.lastCompletedNotice.mode === 'focus' && timer.lastCompletedNotice.taskId"
      class="complete-task-banner"
    >
      <span class="complete-banner-text">
        刚完成 {{ timer.lastCompletedNotice.actualMinutes }}m 专注，是否完成「{{ timer.lastCompletedNotice.taskTitle }}」？
      </span>
      <div class="complete-banner-ops">
        <NButton size="tiny" type="primary" secondary @click="handleCompleteLinkedTask">
          标记完成
        </NButton>
        <NButton size="tiny" quaternary @click="timer.dismissCompletedNotice()">稍后</NButton>
      </div>
    </div>
  </component>
</template>

<style scoped>
.focus-card {
  padding: var(--card-pad-y) var(--card-pad-x);
}

.focus-embedded {
  display: flex;
  flex-direction: column;
  height: 100%;
  justify-content: center;
}

.instrument-stage {
  display: flex;
  align-items: center;
  gap: 16px;
}

.dial-shell {
  position: relative;
  width: 96px;
  height: 96px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.dial-shell.running {
  border-color: var(--accent-border);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.dial-shell.running.break {
  border-color: color-mix(in srgb, var(--success) 40%, transparent);
  box-shadow: 0 0 0 3px var(--success-soft);
}

.dial-svg {
  width: 92px;
  height: 92px;
  transform: rotate(-90deg);
}

.dial-track {
  fill: none;
  stroke: var(--bg-subtle);
  stroke-width: 5;
}

.dial-progress {
  fill: none;
  stroke: var(--accent);
  stroke-width: 5;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.4s linear;
}

.dial-progress.break {
  stroke: var(--success);
}

.dial-readout {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.clock-digits {
  font-family: var(--font-mono);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.1;
  color: var(--text-primary);
  transition: color 0.15s ease;
}

.clock-digits.running {
  color: var(--accent);
}

.clock-digits.running.break {
  color: var(--success);
}

.dial-status {
  margin-top: 2px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.dial-status.is-error {
  color: var(--danger);
}

.status-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: currentColor;
}

.controls-stack {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.preset-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: 100%;
}

.preset-pill {
  padding: 3px 4px;
  font-size: 11.5px;
  min-height: 24px;
}

.preset-pill.locked {
  opacity: 0.72;
}

.preset-full {
  display: none;
}

.preset-short {
  display: inline;
  font-family: var(--font-mono);
}

.focus-task-row {
  min-width: 0;
}

.save-error-alert {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--danger);
}

.focus-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.complete-task-banner {
  margin-top: 8px;
  padding: 6px 9px;
  border-radius: var(--radius-sm);
  background: var(--success-soft);
  border: 1px solid color-mix(in srgb, var(--success) 32%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.complete-banner-text {
  font-size: 11.5px;
  color: var(--text-primary);
  min-width: 0;
}

.complete-banner-ops {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

@container (min-width: 440px) {
  .preset-full {
    display: inline;
  }

  .preset-short {
    display: none;
  }
}

@container (max-width: 320px) {
  .instrument-stage {
    flex-direction: column;
    gap: 10px;
  }

  .dial-shell {
    width: 84px;
    height: 84px;
  }

  .dial-svg {
    width: 80px;
    height: 80px;
  }

  .clock-digits {
    font-size: 17px;
  }

  .controls-stack {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dial-shell,
  .dial-progress,
  .clock-digits {
    transition: none;
  }
}
</style>
