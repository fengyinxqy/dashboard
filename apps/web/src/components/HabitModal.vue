<script setup lang="ts">
import type { Habit } from '@dashboard/shared';
import {
  NButton,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSpace,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';

const props = defineProps<{
  show: boolean;
  habit?: Habit | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [habit: Habit];
}>();

const SWATCHES = ['#2563EB', '#059669', '#D97706', '#E11D48', '#7C3AED', '#0891B2'];

const message = useMessage();
const submitting = ref(false);

const form = reactive({
  name: '',
  color: '#059669',
  target_days_per_week: 7,
});

const isEdit = computed(() => Boolean(props.habit));

watch(
  () => [props.show, props.habit] as const,
  ([visible, habit]) => {
    if (!visible) return;
    if (habit) {
      form.name = habit.name;
      form.color = habit.color || '#059669';
      form.target_days_per_week = habit.target_days_per_week;
    } else {
      form.name = '';
      form.color = '#059669';
      form.target_days_per_week = 7;
    }
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  const name = form.name.trim();
  if (!name) {
    message.warning('请输入习惯名称');
    return;
  }
  submitting.value = true;
  try {
    const saved = props.habit
      ? await api.updateHabit(props.habit.id, {
          name,
          color: form.color,
          target_days_per_week: form.target_days_per_week,
        })
      : await api.createHabit({
          name,
          color: form.color,
          target_days_per_week: form.target_days_per_week,
        });
    message.success(props.habit ? '习惯已更新' : '习惯已创建');
    emit('saved', saved);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存习惯失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑习惯' : '新建每日习惯'"
    style="width: 420px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NFormItem label="习惯名称" required>
          <NInput
            v-model:value="form.name"
            placeholder="例如：刷算法题 1h / 阅读 30 分钟 / 运动"
            maxlength="100"
            autofocus
            @keyup.enter="handleSubmit"
          />
        </NFormItem>

        <NFormItem label="每周目标天数">
          <NInputNumber
            v-model:value="form.target_days_per_week"
            :min="1"
            :max="7"
            style="width: 100%"
          />
        </NFormItem>

        <NFormItem label="标识色">
          <div class="swatch-list">
            <button
              v-for="swatch in SWATCHES"
              :key="swatch"
              type="button"
              class="swatch-btn"
              :class="{ active: form.color === swatch }"
              :style="{ '--swatch': swatch }"
              @click="form.color = swatch"
            />
          </div>
        </NFormItem>
      </div>
    </NForm>

    <template #footer>
      <NSpace justify="end">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="handleSubmit">
          {{ isEdit ? '保存' : '创建' }}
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

.swatch-list {
  display: flex;
  gap: 10px;
}

.swatch-btn {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid transparent;
  background: var(--swatch);
  cursor: pointer;
}

.swatch-btn.active {
  box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 4px var(--swatch);
}
</style>
