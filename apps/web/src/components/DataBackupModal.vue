<script setup lang="ts">
import { Download, Upload } from 'lucide-vue-next';
import { NAlert, NButton, NModal, NRadio, NRadioGroup, NSpace, useMessage } from 'naive-ui';
import { ref } from 'vue';
import { api } from '@/api/endpoints';
import { useDashboardStore } from '@/stores/dashboard';
import { formatLocalDate } from '@/utils/date';

defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
}>();

const message = useMessage();
const dashboardStore = useDashboardStore();
const exporting = ref(false);
const importing = ref(false);
const importMode = ref<'merge' | 'replace'>('merge');
const fileInputRef = ref<HTMLInputElement | null>(null);

async function handleExport(): Promise<void> {
  exporting.value = true;
  try {
    const payload = await api.exportData();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dashboard-backup-${formatLocalDate()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    message.success('已导出 JSON 数据备份');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '导出失败');
  } finally {
    exporting.value = false;
  }
}

function triggerFilePick(): void {
  fileInputRef.value?.click();
}

async function handleFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;

  importing.value = true;
  try {
    const text = await file.text();
    const json = JSON.parse(text) as unknown;
    const result = await api.importData(json, importMode.value);
    const totalItems = Object.values(result.counts).reduce((sum, n) => sum + n, 0);
    message.success(
      importMode.value === 'replace'
        ? `已覆盖恢复 ${totalItems} 条记录（服务端已自动保留覆盖前快照）`
        : `已合并导入 ${totalItems} 条记录`,
    );
    await dashboardStore.fetchToday({ silent: true });
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '导入失败，请检查备份文件格式');
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="数据备份与恢复"
    style="width: 480px; max-width: calc(100vw - 24px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <div class="backup-stack">
      <section class="backup-block">
        <div class="block-head">
          <div>
            <div class="block-title">导出全量快照（JSON）</div>
            <div class="block-desc">包含任务、习惯与打卡、专注记录、便签、日程、倒计时与导航。</div>
          </div>
          <NButton type="primary" secondary :loading="exporting" @click="handleExport">
            <template #icon><Download :size="15" /></template>
            导出 JSON
          </NButton>
        </div>
      </section>

      <section class="backup-block">
        <div class="block-title">从 JSON 备份恢复</div>
        <div class="block-desc" style="margin-bottom: 10px">
          选择导入策略后上传之前导出的备份文件，服务端将先完整校验再单事务写入。
        </div>

        <NRadioGroup v-model:value="importMode" name="import-mode">
          <NSpace vertical :size="8">
            <NRadio value="merge">合并导入（merge）— 按 ID 更新或新增，不清空现有数据</NRadio>
            <NRadio value="replace">覆盖恢复（replace）— 清空后还原，执行前服务端自动留存快照</NRadio>
          </NSpace>
        </NRadioGroup>

        <NAlert
          v-if="importMode === 'replace'"
          type="warning"
          :show-icon="false"
          style="margin-top: 10px"
        >
          覆盖模式会替换当前数据库中的全部数据（服务端会在覆盖前自动在 data/backups 生成 pre-import 快照）。
        </NAlert>

        <div style="margin-top: 12px">
          <input
            ref="fileInputRef"
            type="file"
            accept="application/json,.json"
            class="sr-only-input"
            @change="handleFileChange"
          />
          <NButton :loading="importing" @click="triggerFilePick">
            <template #icon><Upload :size="15" /></template>
            选择 JSON 文件并导入
          </NButton>
        </div>
      </section>
    </div>
  </NModal>
</template>

<style scoped>
.backup-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.backup-block {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.block-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.block-desc {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.sr-only-input {
  display: none;
}
</style>
