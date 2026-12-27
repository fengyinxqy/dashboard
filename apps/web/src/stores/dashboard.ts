import type { AiDelegationStatusCounts, DashboardToday } from '@dashboard/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/endpoints';
import { formatLocalDate } from '@/utils/date';
import { useAiDelegationsStore } from './aiDelegations';

export const useDashboardStore = defineStore('dashboard', () => {
  const data = ref<DashboardToday | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  function syncAiDelegationSummary(counts: AiDelegationStatusCounts): void {
    if (!data.value) return;
    data.value.ai_delegations_summary = {
      needs_user: counts.needs_user,
      pending_acceptance: counts.pending_acceptance,
      running: counts.running,
      awaiting_pickup: counts.awaiting_pickup,
      failed: counts.failed,
      cancelled: counts.cancelled,
      total:
        counts.needs_user +
        counts.pending_acceptance +
        counts.running +
        counts.awaiting_pickup +
        counts.failed +
        counts.cancelled,
    };
  }

  async function fetchToday(options?: { silent?: boolean; date?: string }): Promise<void> {
    if (!options?.silent) {
      loading.value = true;
    }
    error.value = null;
    const aiStore = useAiDelegationsStore();
    const countsToken = aiStore.nextCountsToken();
    try {
      const targetDate = options?.date ?? formatLocalDate();
      const res = await api.getDashboardToday(targetDate);
      const applied = aiStore.applyDashboardSummary(res.ai_delegations_summary, countsToken);
      data.value = res;
      if (!applied) {
        syncAiDelegationSummary(aiStore.counts);
      }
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
    syncAiDelegationSummary,
  };
});
