<script setup lang="ts">
import type { Task } from '@dashboard/shared';
import { Check, Pause, Play, RotateCcw, Timer } from 'lucide-vue-next';
import { NButton, NSelect, NTooltip, useMessage } from 'naive-ui';
import { computed, watch } from 'vue';
import { type TimerMode, useFocusTimerStore } from '@/stores/focusTimer';

const props = defineProps<{
  tasks: Task[];
  completedSessions: number;
  focusMinutes: number;
  embedded?: boolean;
}>();

const timer = useFocusTimerStore();
const message = useMessage();

const PRESETS: Array<{ label: string; mode: TimerMode; minutes: number }> = [
  { label: '专注 25m', mode: 'focus', minutes: 25 },
  { label: '深度 50m', mode: 'focus', minutes: 50 },
  { label: '短休 5m', mode: 'break', minutes: 5 },
  { label: '长休 15m', mode: 'break', minutes: 15 },
];

const taskOptions = computed(() =>
  props.tasks.map((t) => ({
    label: t.title,
    value: t.id,
  })),
);

function selectPreset(preset: (typeof PRESETS)[number]): void {
  if (timer.isRunning) {
    message.info('请先暂停或重置当前计时');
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
  await timer.completeEarly();
  message.success('已记录本次专注时段');
}

async function handleReset(): Promise<void> {
  await timer.reset(false);
}

watch(
  () => timer.lastCompletedEvent,
  (val, prev) => {
    if (val && val !== prev) {
      message.success(timer.mode === 'focus' ? '完成一个专注番茄，干得漂亮！' : '休息结束，准备进入下一轮');
    }
  },
);
</script>

<template>
  <component
    :is="embedded ? 'div' : 'section'"
    :class="embedded ? 'focus-embedded' : 'surface-card focus-card'"
  >
    <div v-if="!embedded" class="section-header">
      <h2 class="section-title">
        <Timer :size="15" />
        专注番茄钟
      </h2>
      <span class="section-meta tabular-nums">
        今日 {{ completedSessions }} 次 · {{ focusMinutes }} 分钟
      </span>
    </div>

    <div class="preset-bar">
      <button
        v-for="preset in PRESETS"
        :key="preset.label"
        type="button"
        class="preset-pill"
        :class="{
          active: timer.mode === preset.mode && timer.plannedMinutes === preset.minutes,
        }"
        @click="selectPreset(preset)"
      >
        {{ preset.label }}
      </button>
    </div>

    <div class="clock-stage">
      <div class="clock-digits tabular-nums" :class="{ running: timer.isRunning }">
        {{ timer.formattedRemaining }}
      </div>
      <div class="progress-track">
        <div
          class="progress-fill"
          :class="{ break: timer.mode === 'break' }"
          :style="{ width: `${timer.progressPercent}%` }"
        />
      </div>
    </div>

    <div class="focus-task-row">
      <NSelect
        :value="timer.linkedTaskId"
        :options="taskOptions"
        size="small"
        clearable
        filterable
        placeholder="关联一项今日任务（可选）"
        @update:value="handleTaskChange"
      />
    </div>

    <div class="focus-actions">
      <NButton
        type="primary"
        :secondary="timer.isRunning"
        style="flex: 1"
        @click="timer.toggle()"
      >
        <template #icon>
          <Pause v-if="timer.isRunning" :size="15" />
          <Play v-else :size="15" />
        </template>
        {{ timer.isRunning ? '暂停' : timer.startedAt ? '继续专注' : '开始专注' }}
      </NButton>

      <NTooltip v-if="timer.startedAt" trigger="hover">
        <template #trigger>
          <NButton quaternary @click="handleFinishEarly">
            <template #icon><Check :size="15" /></template>
          </NButton>
        </template>
        提前完成并记入今日专注
      </NTooltip>

      <NTooltip trigger="hover">
        <template #trigger>
          <NButton quaternary :disabled="!timer.startedAt && !timer.isRunning" @click="handleReset">
            <template #icon><RotateCcw :size="15" /></template>
          </NButton>
        </template>
        重置计时
      </NTooltip>
    </div>
  </component>
</template>

<style scoped>
.focus-card {
  padding: 18px 20px;
}

.focus-embedded {
  display: flex;
  flex-direction: column;
  height: 100%;
  justify-content: space-between;
}

.preset-bar {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.preset-pill {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 4px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.preset-pill:hover {
  color: var(--text-primary);
}

.preset-pill.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
}

.clock-stage {
  margin: 18px 0 14px;
  text-align: center;
}

.clock-digits {
  font-size: 44px;
  font-weight: 600;
  letter-spacing: -0.04em;
  line-height: 1.05;
  color: var(--text-primary);
  transition: color 0.15s ease;
}

.clock-digits.running {
  color: var(--accent);
}

.progress-track {
  margin-top: 12px;
  height: 4px;
  width: 100%;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 0.4s linear;
}

.progress-fill.break {
  background: var(--success);
}

.focus-task-row {
  margin-bottom: 12px;
}

.focus-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

@container (max-width: 340px) {
  .preset-bar {
    grid-template-columns: repeat(2, 1fr);
  }

  .clock-stage {
    margin: 12px 0 10px;
  }

  .clock-digits {
    font-size: 36px;
  }
}
</style>
