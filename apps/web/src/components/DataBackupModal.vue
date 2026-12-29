<script setup lang="ts">
import { Download, Upload } from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NModal,
  NRadio,
  NRadioGroup,
  NSpace,
  useDialog,
  useMessage,
} from 'naive-ui';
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
const dialog = useDialog();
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
  if (importing.value) return;
  fileInputRef.value?.click();
}

/** 覆盖模式二次确认；数据库存在备份未覆盖的记录时服务端会拒绝，此处明确告知清空范围与后果 */
function confirmReplace(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    dialog.warning({
      title: '确认覆盖恢复',
      content:
        '覆盖恢复仅清空并还原部分 JSON 包含的数据（任务、习惯与打卡、专注记录、便签、日程、倒计时与导航），不影响 AI 模型配置与旧提需求表。若当前存在每日计划、任务快照、结转、日程建议、复盘、AI 委派（含反馈与附件）或周报记录，服务端会拒绝覆盖导入，请改用「合并导入」。确定继续吗？',
      positiveText: '继续覆盖',
      negativeText: '取消',
      onPositiveClick: () => settle(true),
      onNegativeClick: () => settle(false),
      onClose: () => settle(false),
      onMaskClick: () => settle(false),
      onEsc: () => settle(false),
    });
  });
}

async function runImport(json: unknown, mode: 'merge' | 'replace'): Promise<void> {
  const result = await api.importData(json, mode);
  const totalItems = Object.values(result.counts).reduce((sum, n) => sum + n, 0);
  if (mode === 'replace') {
    const snapshotNote =
      result.snapshot_created && result.snapshot_file
        ? `已自动留存覆盖前快照 ${result.snapshot_file}`
        : '当前数据库未生成快照';
    message.success(`已覆盖恢复 ${totalItems} 条记录（${snapshotNote}）`);
  } else {
    message.success(`已合并导入 ${totalItems} 条记录`);
  }
  await dashboardStore.fetchToday({ silent: true });
  emit('update:show', false);
}

async function handleFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || importing.value) return;

  // 在异步读取文件与二次确认前固定本次导入模式，避免中途切换单选框造成模式漂移
  const mode = importMode.value;
  importing.value = true;
  try {
    const text = await file.text();
    const json = JSON.parse(text) as unknown;
    if (mode === 'replace') {
      const confirmed = await confirmReplace();
      if (!confirmed) return;
    }
    await runImport(json, mode);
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
            <div class="block-title">导出快照（JSON，部分数据）</div>
            <div class="block-desc">
              部分 JSON 备份，包含任务、习惯与打卡、专注记录、便签、日程、倒计时与导航；不含每日计划、任务快照、结转、日程建议、复盘、AI
              委派（含反馈与附件）、周报、模型配置与旧提需求记录。
            </div>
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

        <NRadioGroup v-model:value="importMode" name="import-mode" :disabled="importing">
          <NSpace vertical :size="8">
            <NRadio value="merge">合并导入（merge）— 按 ID 更新或新增，不清空现有数据</NRadio>
            <NRadio value="replace">覆盖恢复（replace）— 先清空再还原；存在每日计划、复盘、AI 委派或周报等历史时会被拒绝，请改用合并导入</NRadio>
          </NSpace>
        </NRadioGroup>

        <NAlert
          v-if="importMode === 'replace'"
          type="warning"
          :show-icon="false"
          style="margin-top: 10px"
        >
          覆盖模式会清空并按备份文件还原任务、习惯与打卡、专注记录、便签、日程、倒计时与导航数据（不影响
          AI 模型配置与旧提需求表）。若当前存在每日计划、任务快照、结转、日程建议、复盘、AI
          委派（含反馈与附件）或周报记录，服务端会拒绝导入以避免丢失，请改用「合并导入」；通过时会在
          SQLite 模式下自动留存覆盖前快照（PostgreSQL 模式无快照）。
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
