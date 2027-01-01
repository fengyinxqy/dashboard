<script setup lang="ts">
import type { Goal, GoalDetail, GoalPeriodType, GoalPriority, GoalProgressMode } from '@/modules/goals/types';
import {
  buildPeriodPresets,
  formatGoalStatus,
  resolveGoalPeriod,
  validateDeadlineInPeriod,
} from '@/modules/goals/engine';
import { NButton, NDatePicker, NForm, NFormItem, NInput, NInputNumber, NModal, NSelect, NSpace, useMessage } from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { useGoalsStore } from '@/stores/goals';
import { formatLocalDate } from '@/utils/date';

const props = defineProps<{
  show: boolean;
  goal?: Goal | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [goal: GoalDetail];
}>();

const message = useMessage();
const goalsStore = useGoalsStore();
const submitting = ref(false);

const form = reactive<{
  title: string;
  description: string;
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  deadline: string | null;
  priority: GoalPriority;
  progress_mode: GoalProgressMode;
  custom_value: number | null;
  custom_target: number | null;
  custom_unit: string;
}>({
  title: '',
  description: '',
  period_type: 'quarter',
  period_start: '',
  period_end: '',
  deadline: null,
  priority: 'medium',
  progress_mode: 'task_completion',
  custom_value: 0,
  custom_target: null,
  custom_unit: '',
});

const isEdit = computed(() => Boolean(props.goal));
const presets = computed(() => buildPeriodPresets(formatLocalDate()));

const periodOptions = [
  { label: '年度', value: 'year' },
  { label: '季度', value: 'quarter' },
  { label: '月度', value: 'month' },
  { label: '自定义', value: 'custom' },
];

const priorityOptions = [
  { label: '高优先级', value: 'high' },
  { label: '中优先级', value: 'medium' },
  { label: '低优先级', value: 'low' },
];

const progressOptions = [
  { label: '按关联任务完成率', value: 'task_completion' },
  { label: '按自定义数值', value: 'custom_value' },
];

const periodError = computed(() => {
  const res = resolveGoalPeriod({
    period_type: form.period_type,
    period_start: form.period_start,
    period_end: form.period_end,
  });
  if (!res.ok) return res.error;
  return validateDeadlineInPeriod({
    period_start: res.period_start,
    period_end: res.period_end,
    deadline: form.deadline,
  });
});

const resolvedPeriod = computed(() =>
  resolveGoalPeriod({
    period_type: form.period_type,
    period_start: form.period_start,
    period_end: form.period_end,
  }),
);

function applyPreset(type: GoalPeriodType): void {
  const preset = presets.value.find((p) => p.type === type) ?? presets.value[0];
  if (preset) {
    form.period_start = preset.start;
    form.period_end = preset.end;
  }
  form.period_type = type;
  if (form.deadline && form.deadline > form.period_end) {
    form.deadline = null;
  }
}

function handlePeriodTypeChange(type: GoalPeriodType): void {
  if (type === form.period_type) return;
  applyPreset(type);
}

watch(
  () => [props.show, props.goal] as const,
  ([visible, goal]) => {
    if (!visible) return;
    if (goal) {
      form.title = goal.title;
      form.description = goal.description;
      form.period_type = goal.period_type;
      form.period_start = goal.period_start;
      form.period_end = goal.period_end;
      form.deadline = goal.deadline;
      form.priority = goal.priority;
      form.progress_mode = goal.progress_mode;
      form.custom_value = goal.custom_value;
      form.custom_target = goal.custom_target;
      form.custom_unit = goal.custom_unit;
    } else {
      const preset = presets.value.find((p) => p.type === 'quarter') ?? presets.value[0];
      form.title = '';
      form.description = '';
      form.period_type = 'quarter';
      form.period_start = preset?.start ?? formatLocalDate();
      form.period_end = preset?.end ?? formatLocalDate();
      form.deadline = null;
      form.priority = 'medium';
      form.progress_mode = 'task_completion';
      form.custom_value = 0;
      form.custom_target = null;
      form.custom_unit = '';
    }
    submitting.value = false;
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  if (submitting.value || goalsStore.isPending(isEdit.value ? `goal:update:${props.goal?.id}` : 'goal:create')) {
    return;
  }
  const title = form.title.trim();
  if (!title) {
    message.warning('请输入目标标题');
    return;
  }
  if (periodError.value) {
    message.warning(periodError.value);
    return;
  }
  if (form.progress_mode === 'custom_value') {
    if (form.custom_target === null || form.custom_target <= 0) {
      message.warning('自定义数值进度需要填写大于 0 的目标值');
      return;
    }
  }
  const period = resolvedPeriod.value;
  submitting.value = true;
  try {
    const payload = {
      title,
      description: form.description.trim(),
      period_type: form.period_type,
      period_start: period.period_start,
      period_end: period.period_end,
      deadline: form.deadline || null,
      priority: form.priority,
      progress_mode: form.progress_mode,
      custom_value: form.progress_mode === 'custom_value' ? (form.custom_value ?? 0) : null,
      custom_target: form.progress_mode === 'custom_value' ? form.custom_target : null,
      custom_unit: form.progress_mode === 'custom_value' ? form.custom_unit.trim() : '',
    };
    const saved = props.goal
      ? await goalsStore.updateGoal(props.goal.id, payload)
      : await goalsStore.createGoal(payload);
    message.success(props.goal ? '目标已更新' : '目标已创建');
    emit('saved', saved);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存目标失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? `编辑目标 · ${formatGoalStatus(goal?.status ?? 'active')}` : '新建目标'"
    style="width: 620px; max-width: calc(100dvw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="goal-form">
        <NFormItem label="目标标题" required>
          <NInput
            v-model:value="form.title"
            placeholder="例如：Q1 完成个人作品集上线"
            maxlength="200"
            show-count
            autofocus
            @keyup.enter="handleSubmit"
          />
        </NFormItem>

        <NFormItem label="目标说明">
          <NInput
            v-model:value="form.description"
            type="textarea"
            placeholder="补充成功标准、背景或衡量方式"
            :autosize="{ minRows: 2, maxRows: 4 }"
            maxlength="2000"
          />
        </NFormItem>

        <NFormItem label="周期类型" required>
          <div class="period-row">
            <div class="segmented-control" role="tablist" aria-label="目标周期类型">
              <button
                v-for="opt in periodOptions"
                :key="opt.value"
                type="button"
                role="tab"
                class="segmented-btn"
                :class="{ active: form.period_type === opt.value }"
                :aria-selected="form.period_type === opt.value"
                @click="handlePeriodTypeChange(opt.value as GoalPeriodType)"
              >
                {{ opt.label }}
              </button>
            </div>
            <span class="period-hint">
              {{
                form.period_type === 'year'
                  ? '开始日期须为 1 月 1 日'
                  : form.period_type === 'quarter'
                    ? '开始日期须为季度首日'
                    : form.period_type === 'month'
                      ? '开始日期须为当月 1 日'
                      : '最长 3660 天'
              }}
            </span>
          </div>
        </NFormItem>

        <div class="date-grid">
          <NFormItem label="开始日期" required>
            <NDatePicker
              v-model:formatted-value="form.period_start"
              type="date"
              value-format="yyyy-MM-dd"
              clearable
              style="width: 100%"
              :disabled="form.period_type === 'year'"
              aria-label="目标开始日期"
            />
          </NFormItem>
          <NFormItem :label="form.period_type === 'custom' ? '结束日期' : '周期结束（自动）'">
            <NDatePicker
              v-model:formatted-value="form.period_end"
              type="date"
              value-format="yyyy-MM-dd"
              clearable
              style="width: 100%"
              :disabled="form.period_type !== 'custom'"
              aria-label="目标结束日期"
            />
          </NFormItem>
          <NFormItem label="截止日期（可选）">
            <NDatePicker
              v-model:formatted-value="form.deadline"
              type="date"
              value-format="yyyy-MM-dd"
              clearable
              style="width: 100%"
              aria-label="目标截止日期"
            />
          </NFormItem>
        </div>

        <div v-if="periodError" class="form-error" role="alert">{{ periodError }}</div>

        <div class="date-grid two">
          <NFormItem label="优先级">
            <NSelect v-model:value="form.priority" :options="priorityOptions" />
          </NFormItem>
          <NFormItem label="进度方式">
            <div class="segmented-control" role="tablist" aria-label="目标进度方式">
              <button
                v-for="opt in progressOptions"
                :key="opt.value"
                type="button"
                role="tab"
                class="segmented-btn"
                :class="{ active: form.progress_mode === opt.value }"
                :aria-selected="form.progress_mode === opt.value"
                @click="form.progress_mode = opt.value as GoalProgressMode"
              >
                {{ opt.label }}
              </button>
            </div>
          </NFormItem>
        </div>

        <div v-if="form.progress_mode === 'custom_value'" class="custom-progress-grid">
          <NFormItem label="当前数值">
            <NInputNumber v-model:value="form.custom_value" :min="0" :precision="0" style="width: 100%" />
          </NFormItem>
          <NFormItem label="目标数值" required>
            <NInputNumber v-model:value="form.custom_target" :min="0.01" style="width: 100%" />
          </NFormItem>
          <NFormItem label="单位">
            <NInput v-model:value="form.custom_unit" placeholder="如 章 / 次 / km" maxlength="20" />
          </NFormItem>
        </div>
      </div>
    </NForm>

    <template #footer>
      <NSpace justify="end">
        <NButton :disabled="submitting" @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="submitting" :disabled="submitting" @click="handleSubmit">
          {{ isEdit ? '保存修改' : '创建目标' }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.goal-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.period-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.period-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.date-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.date-grid.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
}

.custom-progress-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.form-error {
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

@media (max-width: 640px) {
  .date-grid,
  .date-grid.two,
  .custom-progress-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
