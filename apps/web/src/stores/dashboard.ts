import type { DashboardToday } from '@dashboard/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/endpoints';
import { formatLocalDate } from '@/utils/date';

export const useDashboardStore = defineStore('dashboard', () => {
  const data = ref<DashboardToday | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  async function fetchToday(options?: { silent?: boolean; date?: string }): Promise<void> {
    if (!options?.silent) {
      loading.value = true;
    }
    error.value = null;
    try {
      const targetDate = options?.date ?? formatLocalDate();
      data.value = await api.getDashboardToday(targetDate);
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载今日数据失败';
    } finally {
      loading.value = false;
    }
  }

  return {
    data,
    loading,
    error,
    fetchToday,
  };
});
