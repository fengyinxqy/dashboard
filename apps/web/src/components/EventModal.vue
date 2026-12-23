<script setup lang="ts">
import type { Event } from '@dashboard/shared';
import {
  NButton,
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
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { formatLocalDate, isPastDate, timeToMinutes } from '@/utils/date';

const props = defineProps<{
  show: boolean;
  event?: Event | null;
  defaultDate?: string;
  defaultStartTime?: string;
  defaultEndTime?: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [event: Event];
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
const submitting = ref(false);
const deleting = ref(false);

const form = reactive<{
  title: string;
  date: string;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  color: string;
  note: string;
}>({
  title: '',
  date: formatLocalDate(),
  all_day: false,
  start_time: '09:00',
  end_time: '10:00',
  color: '#2563EB',
  note: '',
});

const isEdit = computed(() => Boolean(props.event));

function isDateDisabled(ts: number): boolean {
  if (isEdit.value) return false;
  return isPastDate(formatLocalDate(new Date(ts)));
}

watch(
  () => [props.show, props.event, props.defaultDate, props.defaultStartTime, props.defaultEndTime] as const,
  ([visible, event, defaultDate, defaultStart, defaultEnd]) => {
    if (!visible) return;
    if (event) {
      form.title = event.title;
      form.date = event.date;
      form.all_day = event.all_day;
      form.start_time = event.start_time ?? '09:00';
      form.end_time = event.end_time ?? '10:00';
      form.color = event.color || '#2563EB';
      form.note = event.note;
    } else {
      const today = formatLocalDate();
      form.title = '';
      form.date = defaultDate && !isPastDate(defaultDate, today) ? defaultDate : today;
      form.all_day = false;
      form.start_time = defaultStart || '09:00';
      form.end_time = defaultEnd || '10:00';
      form.color = '#2563EB';
      form.note = '';
    }
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  const title = form.title.trim();
  if (!title) {
    message.warning('请输入日程标题');
    return;
  }
  if (!form.date) {
    message.warning('请选择日期');
    return;
  }
  if (!isEdit.value && isPastDate(form.date)) {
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
    const payload = {
      title,
      date: form.date,
      all_day: form.all_day,
      start_time: form.all_day ? null : form.start_time,
      end_time: form.all_day ? null : form.end_time,
      color: form.color,
      note: form.note,
    };
    const saved = props.event
      ? await api.updateEvent(props.event.id, payload)
      : await api.createEvent(payload);
    message.success(props.event ? '日程已更新' : '日程已添加');
    emit('saved', saved);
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
    style="width: 480px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NFormItem label="日程标题" required>
          <NInput
            v-model:value="form.title"
            placeholder="例如：深度编码 / 需求评审 / 运动"
            maxlength="200"
            autofocus
          />
        </NFormItem>

        <div class="form-row-2">
          <NFormItem label="日期" required>
            <NDatePicker
              v-model:formatted-value="form.date"
              type="date"
              value-format="yyyy-MM-dd"
              :is-date-disabled="isDateDisabled"
              style="width: 100%"
            />
          </NFormItem>
          <NFormItem label="全天日程">
            <div class="allday-toggle">
              <NSwitch v-model:value="form.all_day" />
              <span class="allday-hint">{{ form.all_day ? '全天事件' : '指定时间段' }}</span>
            </div>
          </NFormItem>
        </div>

        <div v-if="!form.all_day" class="form-row-2">
          <NFormItem label="开始时间" required>
            <NTimePicker
              v-model:formatted-value="form.start_time"
              value-format="HH:mm"
              format="HH:mm"
              :minutes="5"
              style="width: 100%"
            />
          </NFormItem>
          <NFormItem label="结束时间" required>
            <NTimePicker
              v-model:formatted-value="form.end_time"
              value-format="HH:mm"
              format="HH:mm"
              :minutes="5"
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
              :title="swatch.label"
              @click="form.color = swatch.value"
            />
          </div>
        </NFormItem>

        <NFormItem label="备注">
          <NInput
            v-model:value="form.note"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="地点、议程或准备事项（可选）"
          />
        </NFormItem>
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
          <NButton @click="emit('update:show', false)">取消</NButton>
          <NButton type="primary" :loading="submitting" @click="handleSubmit">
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

.modal-footer-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
</style>
