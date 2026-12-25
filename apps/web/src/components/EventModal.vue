<script setup lang="ts">
import type { Event, Task } from '@dashboard/shared';
import { Play } from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NCheckbox,
  NDatePicker,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NSpace,
  NSwitch,
  NTimePicker,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, useId, watch } from 'vue';
import { api } from '@/api/endpoints';
import { useFocusTimerStore } from '@/stores/focusTimer';
import { formatLocalDate, isPastDate, minutesToTime, timeToMinutes } from '@/utils/date';
import {
  buildEventUpdatePayload,
  hasLockedEventFieldChanges,
  isPastEvent as checkIsPastEvent,
} from '@/utils/eventEdit';

const props = defineProps<{
  show: boolean;
  event?: Event | null;
  linkedTask?: Task | null;
  existingEvents?: Event[];
  defaultDate?: string;
  defaultStartTime?: string;
  defaultEndTime?: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [event: Event, syncedTask?: Task | null];
  deleted: [id: string];
}>();

const COLOR_SWATCHES = [
  { label: '靛蓝', value: '#2563EB' },
  { label: '翠绿', value: '#059669' },
  { label: '琥珀', value: '#D97706' },
  { label: '玫瑰', value: '#E11D48' },
  { label: '青灰', value: '#475569' },
  { label: '紫罗兰', value: '#7C3AED' },
];

const message = useMessage();
const focusTimer = useFocusTimerStore();
const submitting = ref(false);
const deleting = ref(false);
const currentToday = ref(formatLocalDate());
const syncHintId = useId();

const form = reactive<{
  title: string;
  date: string;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  color: string;
  note: string;
  sync_to_task: boolean;
}>({
  title: '',
  date: formatLocalDate(),
  all_day: false,
  start_time: '09:00',
  end_time: '10:00',
  color: '#2563EB',
  note: '',
  sync_to_task: false,
});

const isEdit = computed(() => Boolean(props.event));
const isPastEvent = computed(() =>
  Boolean(props.event && checkIsPastEvent(props.event, currentToday.value)),
);
const isTodayEvent = computed(() => form.date === currentToday.value);
const effectiveLinkedTaskId = computed(() =>
  props.event ? props.event.task_id : props.linkedTask?.id ?? null,
);
const overlappingEvents = computed(() => {
  if (form.all_day || !form.date || !form.start_time || !form.end_time) return [];
  const start = timeToMinutes(form.start_time);
  const end = timeToMinutes(form.end_time);
  if (end <= start) return [];
  return (props.existingEvents ?? []).filter((ev) => {
    if (props.event && ev.id === props.event.id) return false;
    if (ev.date !== form.date || ev.all_day || !ev.start_time || !ev.end_time) return false;
    const evStart = timeToMinutes(ev.start_time);
    const evEnd = timeToMinutes(ev.end_time);
    return start < evEnd && end > evStart;
  });
});

function handleStartFocusFromEvent(): void {
  if (!props.event?.task_id) return;
  focusTimer.setLinkedTask(props.event.task_id, props.event.title);
  if (focusTimer.mode !== 'focus' && !focusTimer.isRunning) {
    focusTimer.setModeAndDuration('focus', 25);
  }
  if (!focusTimer.isRunning) {
    focusTimer.start();
    message.success(`已从关联日程启动专注「${props.event.title}」`);
  } else {
    message.info(`当前活跃专注已切换关联为「${props.event.title}」`);
  }
  emit('update:show', false);
}
const syncTaskLabel = computed(() =>
  isTodayEvent.value ? '同时添加到今日任务' : '同时添加到待办任务',
);
const syncTaskHint = computed(() =>
  isTodayEvent.value
    ? '同步生成一条今日待办（截止日期为今天），可在任务列表勾选完成或绑定专注计时'
    : `同步生成一条待办（截止日期为 ${form.date || '所选日期'}），到期当天将自动出现在「今日任务」`,
);

function isDateDisabled(ts: number): boolean {
  if (isEdit.value) return false;
  return isPastDate(formatLocalDate(new Date(ts)), currentToday.value);
}

watch(
  () =>
    [
      props.show,
      props.event,
      props.linkedTask,
      props.defaultDate,
      props.defaultStartTime,
      props.defaultEndTime,
    ] as const,
  ([visible, event, linkedTask, defaultDate, defaultStart, defaultEnd]) => {
    if (!visible) return;
    const today = formatLocalDate();
    currentToday.value = today;
    if (event) {
      form.title = event.title;
      form.date = event.date;
      form.all_day = event.all_day;
      form.start_time = event.start_time ?? '09:00';
      form.end_time = event.end_time ?? '10:00';
      form.color = event.color || '#2563EB';
      form.note = event.note;
      form.sync_to_task = false;
    } else {
      const startTime = defaultStart || '09:00';
      const defaultDuration = linkedTask?.estimated_minutes ?? 30;
      const computedEnd =
        defaultEnd ||
        minutesToTime(Math.min(23 * 60 + 45, timeToMinutes(startTime) + defaultDuration));
      form.title = linkedTask?.title ?? '';
      form.date = defaultDate && !isPastDate(defaultDate, today) ? defaultDate : today;
      form.all_day = false;
      form.start_time = startTime;
      form.end_time = computedEnd;
      form.color = linkedTask ? '#059669' : '#2563EB';
      form.note = '';
      form.sync_to_task = false;
    }
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  if (submitting.value) return;
  const freshToday = formatLocalDate();

  if (props.event && checkIsPastEvent(props.event, freshToday)) {
    const wasLockedAtOpen = isPastEvent.value;
    currentToday.value = freshToday;
    if (!wasLockedAtOpen && hasLockedEventFieldChanges(props.event, form)) {
      form.title = props.event.title;
      form.date = props.event.date;
      form.all_day = props.event.all_day;
      form.start_time = props.event.start_time ?? '09:00';
      form.end_time = props.event.end_time ?? '10:00';
      message.warning('已跨日，今天之前的日程仅允许编辑备注和颜色');
      return;
    }

    submitting.value = true;
    try {
      const saved = await api.updateEvent(
        props.event.id,
        buildEventUpdatePayload(props.event, form, freshToday),
      );
      message.success('日程已更新');
      emit('saved', saved, null);
      emit('update:show', false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存日程失败');
    } finally {
      submitting.value = false;
    }
    return;
  }

  const title = form.title.trim();
  if (!title) {
    message.warning('请输入日程标题');
    return;
  }
  if (!form.date) {
    message.warning('请选择日期');
    return;
  }
  if (!isEdit.value && isPastDate(form.date, freshToday)) {
    message.warning('今天以前的日期不支持新建日程');
    return;
  }
  if (!form.all_day) {
    if (!form.start_time || !form.end_time) {
      message.warning('非全天日程需填写开始和结束时间');
      return;
    }
    if (timeToMinutes(form.end_time) <= timeToMinutes(form.start_time)) {
      message.warning('结束时间必须晚于开始时间');
      return;
    }
  }

  submitting.value = true;
  try {
    if (props.event) {
      const saved = await api.updateEvent(
        props.event.id,
        buildEventUpdatePayload(props.event, form, freshToday),
      );
      message.success('日程已更新');
      emit('saved', saved, null);
    } else {
      const result = await api.createEvent({
        title,
        date: form.date,
        all_day: form.all_day,
        start_time: form.all_day ? null : form.start_time,
        end_time: form.all_day ? null : form.end_time,
        color: form.color,
        note: form.note,
        ...(props.linkedTask
          ? { task_id: props.linkedTask.id }
          : form.sync_to_task
            ? { sync_to_task: true }
            : {}),
      });
      if (props.linkedTask) {
        message.success('已为该任务安排日程时间块');
      } else if (result.synced_task) {
        message.success(
          isTodayEvent.value ? '日程已添加，并同步到今日任务' : '日程已添加，并同步到待办任务',
        );
      } else {
        message.success('日程已添加');
      }
      emit('saved', result.event, result.synced_task);
    }
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存日程失败');
  } finally {
    submitting.value = false;
  }
}

async function handleDelete(): Promise<void> {
  if (!props.event) return;
  deleting.value = true;
  try {
    await api.deleteEvent(props.event.id);
    message.success('日程已删除');
    emit('deleted', props.event.id);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除日程失败');
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑日程' : '新建日程'"
    style="width: 480px; max-width: calc(100dvw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NAlert
          v-if="isPastEvent"
          type="info"
          :bordered="false"
          :show-icon="false"
          class="past-event-alert"
        >
          今天之前的日程仅支持编辑色标和备注，标题、日期与时间已锁定。
        </NAlert>

        <div v-if="linkedTask && !isEdit" class="linked-task-banner">
          <span>关联已有任务：<strong>{{ linkedTask.title }}</strong>（不重复创建任务，可分段安排）</span>
        </div>

        <div v-if="isEdit && effectiveLinkedTaskId" class="linked-task-banner">
          <span>此日程已关联工作台任务，删除日程不会删除原任务。</span>
          <NButton size="tiny" type="primary" secondary @click="handleStartFocusFromEvent">
            <template #icon><Play :size="12" aria-hidden="true" /></template>
            启动专注
          </NButton>
        </div>

        <NAlert
          v-if="overlappingEvents.length > 0 && !isPastEvent"
          type="warning"
          :bordered="false"
          class="past-event-alert"
        >
          当前时间段与「{{ overlappingEvents[0]?.title }}」（{{ overlappingEvents[0]?.start_time }}–{{ overlappingEvents[0]?.end_time }}）
          <template v-if="overlappingEvents.length > 1">等 {{ overlappingEvents.length }} 条日程</template>
          重叠，保存后将在时间线上并排展示。
        </NAlert>

        <NFormItem label="日程标题" :required="!isPastEvent">
          <NInput
            v-model:value="form.title"
            placeholder="例如：深度编码 / 需求评审 / 运动"
            maxlength="200"
            :disabled="isPastEvent"
            :autofocus="!isPastEvent"
          />
        </NFormItem>

        <div class="form-row-2">
          <NFormItem label="日期" :required="!isPastEvent">
            <NDatePicker
              v-model:formatted-value="form.date"
              type="date"
              value-format="yyyy-MM-dd"
              :disabled="isPastEvent"
              :is-date-disabled="isDateDisabled"
              style="width: 100%"
            />
          </NFormItem>
          <NFormItem label="全天日程">
            <div class="allday-toggle">
              <NSwitch v-model:value="form.all_day" :disabled="isPastEvent" />
              <span class="allday-hint">{{ form.all_day ? '全天事件' : '指定时间段' }}</span>
            </div>
          </NFormItem>
        </div>

        <div v-if="!form.all_day" class="form-row-2">
          <NFormItem label="开始时间" :required="!isPastEvent">
            <NTimePicker
              v-model:formatted-value="form.start_time"
              value-format="HH:mm"
              format="HH:mm"
              :minutes="5"
              :disabled="isPastEvent"
              style="width: 100%"
            />
          </NFormItem>
          <NFormItem label="结束时间" :required="!isPastEvent">
            <NTimePicker
              v-model:formatted-value="form.end_time"
              value-format="HH:mm"
              format="HH:mm"
              :minutes="5"
              :disabled="isPastEvent"
              style="width: 100%"
            />
          </NFormItem>
        </div>

        <NFormItem label="色标">
          <div class="swatch-list">
            <button
              v-for="swatch in COLOR_SWATCHES"
              :key="swatch.value"
              type="button"
              class="swatch-btn"
              :class="{ active: form.color === swatch.value }"
              :style="{ '--swatch': swatch.value }"
              :disabled="submitting"
              :title="swatch.label"
              :aria-label="`选择色标：${swatch.label}`"
              :aria-pressed="form.color === swatch.value"
              @click="form.color = swatch.value"
            />
          </div>
        </NFormItem>

        <NFormItem label="备注">
          <NInput
            v-model:value="form.note"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 4 }"
            :disabled="submitting"
            placeholder="地点、议程或准备事项（可选）"
          />
        </NFormItem>

        <div
          v-if="!isEdit && !linkedTask"
          class="sync-task-row"
          :class="{ active: form.sync_to_task, disabled: submitting }"
        >
          <NCheckbox
            v-model:checked="form.sync_to_task"
            :disabled="submitting"
            class="sync-task-checkbox"
            :aria-describedby="syncHintId"
          >
            <div class="sync-task-copy">
              <span class="sync-task-label">{{ syncTaskLabel }}</span>
              <span :id="syncHintId" class="sync-task-hint">{{ syncTaskHint }}</span>
            </div>
          </NCheckbox>
        </div>
      </div>
    </NForm>

    <template #footer>
      <div class="modal-footer-split">
        <div>
          <NPopconfirm v-if="isEdit" @positive-click="handleDelete">
            <template #trigger>
              <NButton quaternary type="error" :loading="deleting">删除日程</NButton>
            </template>
            确认删除这条日程吗？
          </NPopconfirm>
        </div>
        <NSpace>
          <NButton :disabled="submitting" @click="emit('update:show', false)">取消</NButton>
          <NButton type="primary" :loading="submitting" :disabled="submitting" @click="handleSubmit">
            {{ isEdit ? '保存' : '添加日程' }}
          </NButton>
        </NSpace>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.form-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.past-event-alert {
  font-size: 12.5px;
}

.linked-task-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  font-size: 12px;
  color: var(--text-primary);
}

.form-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.allday-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
}

.allday-hint {
  font-size: 13px;
  color: var(--text-secondary);
}

.swatch-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.swatch-btn {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid transparent;
  background: var(--swatch);
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}

.swatch-btn:hover {
  transform: scale(1.08);
}

.swatch-btn.active {
  box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 4px var(--swatch);
}

.sync-task-row {
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.sync-task-row:hover:not(.disabled) {
  border-color: var(--border-strong);
}

.sync-task-row:has(:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.sync-task-row.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
}

.sync-task-row.disabled {
  opacity: 0.6;
}

.sync-task-checkbox {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  align-items: flex-start;
}

.sync-task-checkbox :deep(.n-checkbox-box-wrapper) {
  margin-top: 2px;
}

.sync-task-checkbox :deep(.n-checkbox__label) {
  flex: 1;
  min-width: 0;
  padding-right: 0;
}

.sync-task-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sync-task-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.4;
}

.sync-task-hint {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

.modal-footer-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 12px;
}

@media (max-width: 520px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }

  .swatch-btn {
    width: 32px;
    height: 32px;
  }
}

@media (pointer: coarse) {
  .swatch-btn {
    width: 32px;
    height: 32px;
  }
}
</style>
