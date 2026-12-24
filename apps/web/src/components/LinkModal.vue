<script setup lang="ts">
import type { Link, LinkGroup } from '@dashboard/shared';
import type { SelectOption } from 'naive-ui';
import { NButton, NForm, NFormItem, NInput, NModal, NSelect, NSpace, useMessage } from 'naive-ui';
import { computed, h, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { getLinkIconComponent, LINK_ICON_OPTIONS } from '@/utils/linkIcon';

const props = defineProps<{
  show: boolean;
  link?: Link | null;
  groups: LinkGroup[];
  defaultGroupId?: string | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [link: Link];
}>();

const message = useMessage();
const submitting = ref(false);

const form = reactive<{
  title: string;
  url: string;
  group_id: string | null;
  icon: string;
  description: string;
}>({
  title: '',
  url: '',
  group_id: null,
  icon: '',
  description: '',
});

const isEdit = computed(() => Boolean(props.link));

const groupOptions = computed(() => [
  { label: '未分组', value: '__ungrouped__' },
  ...props.groups.map((g) => ({ label: g.name, value: g.id })),
]);

const selectedGroupModel = computed({
  get: () => form.group_id ?? '__ungrouped__',
  set: (val: string) => {
    form.group_id = val === '__ungrouped__' ? null : val;
  },
});

const iconOptions = computed<SelectOption[]>(() => {
  const options: SelectOption[] = LINK_ICON_OPTIONS.map((item) => ({
    label: item.label,
    value: item.value,
  }));
  const currentIcon = form.icon.trim();
  if (currentIcon && !options.some((item) => item.value === currentIcon)) {
    options.unshift({ label: `自定义 (${currentIcon})`, value: currentIcon });
  }
  return options;
});

const selectedIconModel = computed<string | null>({
  get: () => (form.icon.trim() ? form.icon : null),
  set: (val: string | null) => {
    form.icon = val ?? '';
  },
});

function renderIconOptionLabel(option: SelectOption) {
  const iconComp = typeof option.value === 'string' ? getLinkIconComponent(option.value) : null;
  if (!iconComp) return String(option.label ?? '');
  return h('span', { style: 'display: inline-flex; align-items: center; gap: 7px;' }, [
    h(iconComp, { size: 14, 'aria-hidden': 'true' }),
    h('span', null, String(option.label ?? '')),
  ]);
}

watch(
  () => [props.show, props.link, props.defaultGroupId] as const,
  ([visible, link, defaultGroupId]) => {
    if (!visible) return;
    if (link) {
      form.title = link.title;
      form.url = link.url;
      form.group_id = link.group_id;
      form.icon = link.icon;
      form.description = link.description;
    } else {
      form.title = '';
      form.url = '';
      form.group_id = defaultGroupId ?? null;
      form.icon = '';
      form.description = '';
    }
  },
  { immediate: true },
);

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

async function handleSubmit(): Promise<void> {
  const title = form.title.trim();
  const url = normalizeUrl(form.url);
  if (!title) {
    message.warning('请输入书签名称');
    return;
  }
  if (!url) {
    message.warning('请输入链接地址');
    return;
  }
  submitting.value = true;
  try {
    const payload = {
      title,
      url,
      group_id: form.group_id,
      icon: form.icon.trim(),
      description: form.description.trim(),
    };
    const saved = props.link
      ? await api.updateLink(props.link.id, payload)
      : await api.createLink(payload);
    message.success(props.link ? '书签已更新' : '书签已添加');
    emit('saved', saved);
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存书签失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑快捷导航' : '添加快捷导航'"
    style="width: 460px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NForm label-placement="top" :show-feedback="false" @submit.prevent="handleSubmit">
      <div class="form-stack">
        <NFormItem label="名称" required>
          <NInput
            v-model:value="form.title"
            placeholder="例如：GitHub / Vue 文档 / 线性看板"
            maxlength="200"
            autofocus
          />
        </NFormItem>

        <NFormItem label="网址（支持 http / https）" required>
          <NInput
            v-model:value="form.url"
            placeholder="https://github.com"
            @keyup.enter="handleSubmit"
          />
        </NFormItem>

        <div class="form-row">
          <NFormItem label="所属分组">
            <NSelect v-model:value="selectedGroupModel" :options="groupOptions" />
          </NFormItem>

          <NFormItem label="图标">
            <NSelect
              v-model:value="selectedIconModel"
              :options="iconOptions"
              :render-label="renderIconOptionLabel"
              clearable
              placeholder="默认首字徽章"
            />
          </NFormItem>
        </div>

        <NFormItem label="简短说明">
          <NInput
            v-model:value="form.description"
            placeholder="便于在 Ctrl+K 中检索（可选）"
            maxlength="200"
          />
        </NFormItem>
      </div>
    </NForm>

    <template #footer>
      <NSpace justify="end">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="handleSubmit">
          {{ isEdit ? '保存' : '添加' }}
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

.form-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 520px) {
  .form-row {
    grid-template-columns: 1fr;
  }
}
</style>
