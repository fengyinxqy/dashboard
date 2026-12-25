<script setup lang="ts">
import type { Task, TaskPriority } from '@dashboard/shared';
import {
  NButton,
  NDatePicker,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  NSwitch,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';

const props = defineProps<{
  show: boolean;
  task?: Task | null;
  defaultFocus?: boolean;
  defaultDueDate?: string | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [task: Task];
}>();

const message = useMessage();
const submitting = ref(false);

const form = reactive<{
  title: string;
  description: string;
  priority: TaskPriority;
  due_date: string | null;
  estimated_minutes: number | null;
  is_today_focus: boolean;
}>({
  title: '',
  description: '',
  priority: 'medium',
  due_date: null,
  estimated_minutes: null,
  is_today_focus: false,
});

const isEdit = computed(() => Boolean(props.task));

const priorityOptions = [
  { label: '高优先级', value: 'high' },
  { label: '中优先级', value: 'medium' },
  { label: '低优先级', value: 'low' },
];

watch(
  () => [props.show, props.task] as const,
  ([visible, task]) => {
    if (!visible) return;
    if (task) {
      form.title = task.title;
      form.description = task.description;
      form.priority = task.priority;
      form.due_date = task.due_date;
      form.estimated_minutes = task.estimated_minutes ?? null;
      form.is_today_focus = task.is_today_focus;
    } else {
      form.title = '';
      form.description = '';
      form.priority = 'medium';
      form.due_date = props.defaultDueDate ?? null;
      form.estimated_minutes = null;
      form.is_today_focus = props.defaultFocus ?? false;
    }
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  const title = form.title.trim();
  if (!title) {
    message.warning('请输入任务标题');
    return;
  }
  submitting.value = true;
  try {
    const payload = {
      title,
      description: form.description,
      priority: form.priority,
      due_date: form.due_date || null,
      estimated_minutes: form.estimated_minutes ?? null,
      is_today_focus: form.is_today_focus,
    };
    const saved = props.task
      ? await api.updateTask(props.task.id, payload)
      : await api.createTask(payload);
    message.success(props.task ? '任务已更新' : '任务已创建');
    emit('saved', saved);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存任务失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑任务' : '新建任务'"
    style="width: 500px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NFormItem label="任务标题" required>
          <NInput
            v-model:value="form.title"
            placeholder="例如：整理周报并同步设计方案"
            maxlength="200"
            autofocus
            @keyup.enter="handleSubmit"
          />
        </NFormItem>

        <NFormItem label="备注说明">
          <NInput
            v-model:value="form.description"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="补充细节、验收要点或参考链接（可选）"
          />
        </NFormItem>

        <div class="form-row-2">
          <NFormItem label="优先级">
            <NSelect v-model:value="form.priority" :options="priorityOptions" />
          </NFormItem>
          <NFormItem label="截止日期">
            <NDatePicker
              v-model:formatted-value="form.due_date"
              type="date"
              value-format="yyyy-MM-dd"
              clearable
              placeholder="选择截止日"
              style="width: 100%"
            />
          </NFormItem>
        </div>

        <NFormItem label="预估时长（分钟，用于日程建议排期，默认 30 分钟）">
          <NInputNumber
            v-model:value="form.estimated_minutes"
            :min="5"
            :max="1440"
            :step="15"
            clearable
            placeholder="默认 30 分钟"
            style="width: 100%"
          />
        </NFormItem>

        <div class="switch-row">
          <div>
            <div class="switch-label">设为今日核心 Focus</div>
            <div class="switch-hint">置顶展示在「今日工作台」顶部焦点条</div>
          </div>
          <NSwitch v-model:value="form.is_today_focus" />
        </div>
      </div>
    </NForm>

    <template #footer>
      <NSpace justify="end">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="handleSubmit">
          {{ isEdit ? '保存修改' : '创建任务' }}
        </NButton>
      </NSpace>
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

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.switch-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.switch-hint {
  font-size: 12px;
  color: var(--text-muted);
}

@media (max-width: 520px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
