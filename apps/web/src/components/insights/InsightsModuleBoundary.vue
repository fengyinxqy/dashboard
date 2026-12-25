<script setup lang="ts">
import { AlertTriangle, RefreshCw } from 'lucide-vue-next';
import { NButton } from 'naive-ui';
import { onErrorCaptured, ref } from 'vue';

defineProps<{
  moduleName: string;
}>();

const capturedError = ref<string | null>(null);
const retryKey = ref(0);

onErrorCaptured((err) => {
  capturedError.value = err instanceof Error ? err.message : '模块渲染异常';
  return false;
});

function retry(): void {
  capturedError.value = null;
  retryKey.value += 1;
}
</script>

<template>
  <div v-if="capturedError" class="module-error-box" role="alert">
    <div class="module-error-icon" aria-hidden="true">
      <AlertTriangle :size="18" />
    </div>
    <div class="module-error-title">「{{ moduleName }}」模块加载异常（已隔离）</div>
    <div class="module-error-desc">
      {{ capturedError }}。其余洞察模块与年度热力图不受影响，可正常浏览。
    </div>
    <NButton size="small" type="primary" secondary @click="retry">
      <template #icon><RefreshCw :size="13" /></template>
      重试本模块
    </NButton>
  </div>
  <div v-else :key="retryKey">
    <slot />
  </div>
</template>

<style scoped>
.module-error-box {
  padding: 24px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.module-error-icon {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: var(--danger-soft);
  color: var(--danger);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.module-error-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.module-error-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  max-width: 460px;
}
</style>
