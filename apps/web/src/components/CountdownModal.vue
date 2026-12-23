<script setup lang="ts">
import type { Countdown, CountdownWithDays } from '@dashboard/shared';
import {
  NButton,
  NDatePicker,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSpace,
  NSwitch,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { addDays, formatLocalDate } from '@/utils/date';

const props = defineProps<{
  show: boolean;
  countdown?: CountdownWithDays | Countdown | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [countdown: Countdown];
}>();

const message = useMessage();
const submitting = ref(false);

const form = reactive({
  title: '',
  target_date: addDays(formatLocalDate(), 7),
  pinned: true,
});

const isEdit = computed(() => Boolean(props.countdown));

watch(
  () => [props.show, props.countdown] as const,
  ([visible, item]) => {
    if (!visible) return;
    if (item) {
      form.title = item.title;
      form.target_date = item.target_date;
      form.pinned = item.pinned;
    } else {
      form.title = '';
      form.target_date = addDays(formatLocalDate(), 7);
      form.pinned = true;
    }
  },
  { immediate: true },
);

async function handleSubmit(): Promise<void> {
  const title = form.title.trim();
  if (!title) {
    message.warning('请输入倒计时名称');
    return;
  }
  if (!form.target_date) {
    message.warning('请选择目标日期');
    return;
  }
  submitting.value = true;
  try {
    const saved = props.countdown
      ? await api.updateCountdown(props.countdown.id, {
          title,
          target_date: form.target_date,
          pinned: form.pinned,
        })
      : await api.createCountdown({
          title,
          target_date: form.target_date,
          pinned: form.pinned,
        });
    message.success(props.countdown ? '倒计时已更新' : '倒计时已创建');
    emit('saved', saved);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存倒计时失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑倒计时' : '新建重要节点倒计时'"
    style="width: 440px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NFormItem label="节点名称" required>
          <NInput
            v-model:value="form.title"
            placeholder="例如：版本发布 / 重要面试 / 假期"
            maxlength="200"
            autofocus
          />
        </NFormItem>

        <NFormItem label="目标日期" required>
          <NDatePicker
            v-model:formatted-value="form.target_date"
            type="date"
            value-format="yyyy-MM-dd"
            style="width: 100%"
          />
        </NFormItem>

        <div class="switch-row">
          <div>
            <div class="switch-label">置顶到今日工作台</div>
            <div class="switch-hint">在顶部状态条以紧凑胶囊展示剩余天数</div>
          </div>
          <NSwitch v-model:value="form.pinned" />
        </div>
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
</style>
