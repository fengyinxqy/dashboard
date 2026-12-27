import type {
  AiDelegation,
  AiDelegationStatus,
  AiDelegationStatusCounts,
  AiDelegationSyncResult,
} from '@dashboard/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/endpoints';
import { useDashboardStore } from './dashboard';

export interface AiStatusMeta {
  label: string;
  tagType: 'default' | 'info' | 'success' | 'warning' | 'error';
  dotColor: string;
  priority: number;
}

export const AI_STATUS_META: Record<AiDelegationStatus, AiStatusMeta> = {
  needs_user: {
    label: '需要我处理',
    tagType: 'error',
    dotColor: 'var(--danger)',
    priority: 0,
  },
  pending_acceptance: {
    label: '待验收',
    tagType: 'warning',
    dotColor: 'var(--warning)',
    priority: 1,
  },
  running: {
    label: '执行中',
    tagType: 'info',
    dotColor: 'var(--accent)',
    priority: 2,
  },
  awaiting_pickup: {
    label: '待领取',
    tagType: 'default',
    dotColor: 'var(--text-muted)',
    priority: 3,
  },
  failed: {
    label: '失败',
    tagType: 'error',
    dotColor: 'var(--danger)',
    priority: 4,
  },
  cancelled: {
    label: '已取消',
    tagType: 'default',
    dotColor: 'var(--text-muted)',
    priority: 5,
  },
  archived: {
    label: '已归档',
    tagType: 'success',
    dotColor: 'var(--success)',
    priority: 6,
  },
};

export function getAiStatusMeta(status: AiDelegationStatus): AiStatusMeta {
  return AI_STATUS_META[status];
}

const POLL_INTERVAL_MS = 45_000;
const VISIBILITY_MIN_GAP_MS = 15_000;

export const useAiDelegationsStore = defineStore('aiDelegations', () => {
  const items = ref<AiDelegation[]>([]);
  const total = ref(0);
  const counts = ref<AiDelegationStatusCounts>({
    awaiting_pickup: 0,
    running: 0,
    needs_user: 0,
    pending_acceptance: 0,
    archived: 0,
    failed: 0,
    cancelled: 0,
  });
  const loading = ref(false);
  const syncing = ref(false);
  const offline = ref(false);
  const lastSyncedAt = ref<string | null>(null);
  const lastSyncError = ref<string | null>(null);
  const newResultNotice = ref<AiDelegation | null>(null);

  const knownStatuses = new Map<string, AiDelegationStatus>();
  let pollTimer: number | null = null;
  let lastSyncRunMs = 0;
  let pollingRefs = 0;
  let visibilityBound = false;
  let lastListFilter: { status?: AiDelegationStatus; include_archived?: boolean } | null = null;

  function recordKnownStatuses(list: readonly AiDelegation[], notifyTransitions: boolean): void {
    for (const item of list) {
      const prev = knownStatuses.get(item.id);
      if (
        notifyTransitions &&
        prev &&
        prev !== item.status &&
        (item.status === 'pending_acceptance' || item.status === 'needs_user')
      ) {
        newResultNotice.value = item;
      }
      knownStatuses.set(item.id, item.status);
    }
  }

  async function fetchList(options?: {
    status?: AiDelegationStatus;
    include_archived?: boolean;
    silent?: boolean;
    notifyTransitions?: boolean;
  }): Promise<void> {
    lastListFilter = {
      status: options?.status,
      include_archived: options?.include_archived,
    };
    if (!options?.silent) loading.value = true;
    try {
      const res = await api.listAiDelegations({
        status: options?.status,
        include_archived: options?.include_archived,
        limit: 200,
      });
      items.value = res.data;
      total.value = res.total;
      counts.value = res.counts;
      recordKnownStatuses(res.data, Boolean(options?.notifyTransitions));
      const latestSync = res.data
        .map((d) => d.last_synced_at)
        .filter((v): v is string => Boolean(v))
        .sort()
        .at(-1);
      if (latestSync && (!lastSyncedAt.value || latestSync > lastSyncedAt.value)) {
        lastSyncedAt.value = latestSync;
      }
    } finally {
      loading.value = false;
    }
  }

  async function syncNow(options?: {
    ids?: string[];
    refreshDashboard?: boolean;
    refreshList?: boolean;
    currentStatusFilter?: AiDelegationStatus;
  }): Promise<AiDelegationSyncResult | null> {
    if (syncing.value) return null;
    syncing.value = true;
    lastSyncRunMs = Date.now();
    try {
      const res = await api.syncAiDelegations(options?.ids);
      offline.value = res.offline;
      if (res.offline) {
        lastSyncError.value = res.errors[0]?.message ?? '当前无法连接远端，展示上次可信状态';
      } else if (res.errors.length > 0) {
        lastSyncError.value = res.errors[0]?.message ?? '部分任务同步失败';
      } else {
        lastSyncError.value = null;
        lastSyncedAt.value = new Date().toISOString();
      }

      if (options?.refreshDashboard !== false) {
        const dashboard = useDashboardStore();
        await dashboard.fetchToday({ silent: true });
        if (dashboard.data?.ai_delegations) {
          recordKnownStatuses(dashboard.data.ai_delegations, true);
        }
      }
      if (options?.refreshList) {
        await fetchList({
          status: options.currentStatusFilter,
          include_archived: options.currentStatusFilter === 'archived',
          silent: true,
          notifyTransitions: true,
        });
      }
      return res;
    } catch (err) {
      offline.value = true;
      lastSyncError.value =
        err instanceof Error ? err.message : '同步失败，当前保留上次可信状态';
      return null;
    } finally {
      syncing.value = false;
    }
  }

  function handleVisibilityChange(): void {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      if (Date.now() - lastSyncRunMs >= VISIBILITY_MIN_GAP_MS) {
        void syncNow({ refreshDashboard: true });
      }
    }
  }

  function startPolling(): void {
    pollingRefs += 1;
    if (pollingRefs > 1 || typeof window === 'undefined') return;

    if (!visibilityBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      visibilityBound = true;
    }
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        void syncNow({ refreshDashboard: true });
      }, POLL_INTERVAL_MS);
    }
  }

  function stopPolling(): void {
    pollingRefs = Math.max(0, pollingRefs - 1);
    if (pollingRefs > 0) return;
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      visibilityBound = false;
    }
  }

  async function refreshList(): Promise<void> {
    if (!lastListFilter) return;
    await fetchList({
      status: lastListFilter.status,
      include_archived: lastListFilter.include_archived,
      silent: true,
    });
  }

  function clearNewResultNotice(): void {
    newResultNotice.value = null;
  }

  return {
    items,
    total,
    counts,
    loading,
    syncing,
    offline,
    lastSyncedAt,
    lastSyncError,
    newResultNotice,
    fetchList,
    refreshList,
    syncNow,
    startPolling,
    stopPolling,
    clearNewResultNotice,
  };
});
