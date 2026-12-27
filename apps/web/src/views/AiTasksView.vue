<script setup lang="ts">
import type { AiDelegation, AiDelegationStatus } from '@dashboard/shared';
import {
  AlertTriangle,
  Bot,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  WifiOff,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@/api/endpoints';
import AiDelegateModal from '@/components/AiDelegateModal.vue';
import AiDelegationAttachmentGrid from '@/components/AiDelegationAttachmentGrid.vue';
import AiDelegationDetailDrawer from '@/components/AiDelegationDetailDrawer.vue';
import { extractImagesFromClipboard } from '@/composables/usePastedImages';
import { getAiStatusMeta, useAiDelegationsStore } from '@/stores/aiDelegations';
import { formatRelativeTime } from '@/utils/date';

const route = useRoute();
const message = useMessage();
const aiStore = useAiDelegationsStore();

type FilterTab = 'active' | AiDelegationStatus;

const activeTab = ref<FilterTab>('active');
const quickPrompt = ref('');
const delegateModalOpen = ref(false);
const delegateInitialText = ref('');
const delegateInitialFiles = ref<File[]>([]);
const detailDrawerOpen = ref(false);
const activeDelegationId = ref<string | null>(null);
const retryingIds = ref<Set<string>>(new Set());

const filterTabs = computed<Array<{ key: FilterTab; label: string; count: number }>>(() => {
  const c = aiStore.counts;
  const activeTotal =
    c.needs_user + c.pending_acceptance + c.running + c.awaiting_pickup + c.failed + c.cancelled;
  return [
    { key: 'active', label: '全部活跃', count: activeTotal },
    { key: 'needs_user', label: '需要我处理', count: c.needs_user },
    { key: 'pending_acceptance', label: '待验收', count: c.pending_acceptance },
    { key: 'running', label: '执行中', count: c.running },
    { key: 'awaiting_pickup', label: '待领取', count: c.awaiting_pickup },
    { key: 'failed', label: '失败', count: c.failed },
    { key: 'cancelled', label: '已取消', count: c.cancelled },
    { key: 'archived', label: '已归档', count: c.archived },
  ];
});

async function loadList(silent = false): Promise<void> {
  try {
    if (activeTab.value === 'active') {
      await aiStore.fetchList({ silent });
    } else if (activeTab.value === 'archived') {
      await aiStore.fetchList({ status: 'archived', include_archived: true, silent });
    } else {
      await aiStore.fetchList({ status: activeTab.value, silent });
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载 AI 委派列表失败');
  }
}

async function handleManualSync(): Promise<void> {
  const res = await aiStore.syncNow({
    refreshDashboard: true,
    refreshList: true,
    currentStatusFilter: activeTab.value === 'active' ? undefined : activeTab.value,
  });
  if (!res) return;
  if (res.offline) {
    message.warning('远端暂时不可达，已保留本地上次可信状态');
  } else if (res.changed > 0) {
    message.success(`同步完成，更新了 ${res.changed} 项状态`);
  } else {
    message.info('同步完成，暂无新变化');
  }
}

function openQuickDelegate(): void {
  delegateInitialText.value = quickPrompt.value.trim();
  delegateInitialFiles.value = [];
  delegateModalOpen.value = true;
}

function openNewDelegate(): void {
  delegateInitialText.value = '';
  delegateInitialFiles.value = [];
  delegateModalOpen.value = true;
}

function handleQuickPaste(event: ClipboardEvent): void {
  const { files, unsupportedImageCount } = extractImagesFromClipboard(event.clipboardData);
  if (files.length === 0 && unsupportedImageCount === 0) return;
  if (files.length > 0) {
    event.preventDefault();
    const pastedText = event.clipboardData?.getData('text/plain')?.trim() ?? '';
    delegateInitialText.value = [quickPrompt.value.trim(), pastedText].filter(Boolean).join('\n');
    delegateInitialFiles.value = files;
    delegateModalOpen.value = true;
    if (unsupportedImageCount > 0) {
      message.warning('仅支持 PNG、JPG、WebP、GIF 格式的图片');
    }
  } else if (unsupportedImageCount > 0) {
    message.warning('仅支持 PNG、JPG、WebP、GIF 格式的图片');
  }
}

async function handleRetryCard(item: AiDelegation): Promise<void> {
  if (retryingIds.value.has(item.id)) return;
  const next = new Set(retryingIds.value);
  next.add(item.id);
  retryingIds.value = next;
  try {
    const updated = await api.retryAiDelegation(item.id);
    if (updated.status === 'failed') {
      message.warning(`重试后仍未成功：${updated.error || '桥接暂不可用'}`);
    } else {
      message.success('安全重试成功，已关联远端工单');
    }
    await loadList(true);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '重试失败');
  } finally {
    const cleaned = new Set(retryingIds.value);
    cleaned.delete(item.id);
    retryingIds.value = cleaned;
  }
}

function openDetail(delegation: AiDelegation): void {
  activeDelegationId.value = delegation.id;
  detailDrawerOpen.value = true;
}

function handleDelegationCreated(created: AiDelegation): void {
  quickPrompt.value = '';
  delegateInitialFiles.value = [];
  void loadList(true);
  activeDelegationId.value = created.id;
}

function handleDelegateModalShowChange(visible: boolean): void {
  delegateModalOpen.value = visible;
  if (!visible) {
    delegateInitialFiles.value = [];
  }
}

function handleDetailUpdated(): void {
  void loadList(true);
}

watch(activeTab, () => {
  void loadList();
});

watch(
  () => route.query.id,
  (id) => {
    if (typeof id === 'string' && id) {
      activeDelegationId.value = id;
      detailDrawerOpen.value = true;
    }
  },
  { immediate: true },
);

onMounted(() => {
  aiStore.setListViewActive(true);
  void loadList();
  aiStore.startPolling();
});

onUnmounted(() => {
  aiStore.setListViewActive(false);
  aiStore.stopPolling();
});
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h1 class="page-title">AI 任务中心</h1>
        <p class="page-subtitle">
          将需求、调研或开发任务交给 AI，支持附带截图，集中跟踪进展、处理阻塞并验收交付成果。
        </p>
      </div>
      <div class="header-ops">
        <span class="sync-stamp tabular-nums">
          <template v-if="aiStore.lastSyncedAt">
            上次同步 {{ formatRelativeTime(aiStore.lastSyncedAt) }}
          </template>
          <template v-else>页面可见时自动同步</template>
        </span>
        <NButton secondary :loading="aiStore.syncing" @click="handleManualSync">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          立即同步
        </NButton>
        <NButton type="primary" @click="openNewDelegate">
          <template #icon><Plus :size="15" aria-hidden="true" /></template>
          发起新委派
        </NButton>
      </div>
    </div>

    <!-- Offline / Sync Delay Banner -->
    <NAlert
      v-if="aiStore.offline || aiStore.lastSyncError"
      type="warning"
      :bordered="false"
      class="sync-alert"
    >
      <template #icon><WifiOff :size="16" aria-hidden="true" /></template>
      <span>
        远端同步存在延迟：{{ aiStore.lastSyncError || '当前处于离线状态' }}。
        列表保留上次可信状态
        <template v-if="aiStore.lastSyncedAt">
          （{{ formatRelativeTime(aiStore.lastSyncedAt) }}）
        </template>
        ，恢复连接后可点击「立即同步」。
      </span>
    </NAlert>

    <!-- Natural Language Quick Delegate Bar -->
    <section class="surface-card quick-delegate-card" @paste="handleQuickPaste">
      <div class="quick-delegate-row">
        <Bot :size="17" class="quick-bot-icon" aria-hidden="true" />
        <NInput
          v-model:value="quickPrompt"
          placeholder="直接用自然语言交代任务或提需求（支持 Ctrl+V 粘贴截图），例如：今日工作台增加按优先级筛选…"
          @keyup.enter="openQuickDelegate"
        />
        <NButton type="primary" secondary @click="openQuickDelegate">
          <template #icon><Sparkles :size="14" aria-hidden="true" /></template>
          生成委派预览
        </NButton>
      </div>
    </section>

    <!-- Status Filter Tabs + List -->
    <section class="surface-card list-panel">
      <div class="filter-bar">
        <div class="segmented-control status-tabs" role="tablist" aria-label="AI 委派状态筛选">
          <button
            v-for="tab in filterTabs"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="activeTab === tab.key"
            class="segmented-btn"
            :class="{ active: activeTab === tab.key }"
            @click="activeTab = tab.key"
          >
            <span>{{ tab.label }}</span>
            <span class="tab-count tabular-nums">{{ tab.count }}</span>
          </button>
        </div>
      </div>

      <NSkeleton v-if="aiStore.loading && aiStore.items.length === 0" text :repeat="6" />

      <div v-else-if="aiStore.items.length > 0" class="delegation-grid">
        <article
          v-for="item in aiStore.items"
          :key="item.id"
          class="delegation-card"
          :class="`status-${item.status}`"
          tabindex="0"
          role="button"
          @click="openDetail(item)"
          @keydown.enter="openDetail(item)"
        >
          <div class="card-top">
            <NTag
              size="small"
              :type="getAiStatusMeta(item.status).tagType"
              :bordered="false"
            >
              {{ getAiStatusMeta(item.status).label }}
            </NTag>
            <span v-if="item.remote_issue_identifier" class="remote-badge tabular-nums">
              {{ item.remote_issue_identifier }}
            </span>
            <span class="card-time tabular-nums">
              {{ item.last_synced_at ? `同步 ${formatRelativeTime(item.last_synced_at)}` : formatRelativeTime(item.created_at) }}
            </span>
          </div>

          <h3 class="card-title">{{ item.title }}</h3>

          <p v-if="item.blocking_reason" class="card-snippet snippet-danger">
            <AlertTriangle :size="13" aria-hidden="true" />
            <span>{{ item.blocking_reason }}</span>
          </p>
          <p v-else-if="item.result_summary" class="card-snippet">
            {{ item.result_summary }}
          </p>
          <p v-else-if="item.latest_progress" class="card-snippet">
            {{ item.latest_progress }}
          </p>
          <p v-else-if="item.error" class="card-snippet snippet-danger">
            {{ item.error }}
          </p>
          <p v-else class="card-snippet snippet-muted">
            期望交付：{{ item.expected_deliverable || '等待远端领取执行' }}
          </p>

          <AiDelegationAttachmentGrid
            v-if="item.attachments && item.attachments.length > 0"
            :attachments="item.attachments"
            size="sm"
          />

          <div class="card-foot">
            <div class="foot-left">
              <NTag v-if="item.source_task_id" size="tiny" :bordered="false">关联工作台任务</NTag>
              <NTag v-if="item.has_result" size="tiny" type="success" :bordered="false">已有交付结果</NTag>
              <NTag v-if="item.last_sync_error" size="tiny" type="warning" :bordered="false">同步延迟</NTag>
            </div>
            <div class="foot-right">
              <NButton
                v-if="item.status === 'failed' && !item.returned_to_self_at"
                size="tiny"
                type="primary"
                secondary
                :loading="retryingIds.has(item.id)"
                @click.stop="handleRetryCard(item)"
              >
                <template #icon><RotateCcw :size="12" aria-hidden="true" /></template>
                重试
              </NButton>
              <a
                v-if="item.remote_issue_url"
                :href="item.remote_issue_url"
                target="_blank"
                rel="noopener noreferrer"
                class="card-ext-link"
                @click.stop
              >
                原单
                <ExternalLink :size="11" aria-hidden="true" />
              </a>
            </div>
          </div>
        </article>
      </div>

      <div v-else class="empty-wrap">
        <NEmpty description="当前筛选条件下暂无 AI 委派任务">
          <template #extra>
            <NButton size="small" secondary @click="openNewDelegate">发起第一条 AI 委派</NButton>
          </template>
        </NEmpty>
      </div>
    </section>

    <AiDelegateModal
      :show="delegateModalOpen"
      :initial-text="delegateInitialText"
      :initial-files="delegateInitialFiles"
      @update:show="handleDelegateModalShowChange"
      @created="handleDelegationCreated"
    />

    <AiDelegationDetailDrawer
      v-model:show="detailDrawerOpen"
      :delegation-id="activeDelegationId"
      @updated="handleDetailUpdated"
    />
  </div>
</template>

<style scoped>
.header-ops {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.sync-stamp {
  font-size: 12px;
  color: var(--text-muted);
}

.sync-alert {
  margin-bottom: var(--section-gap);
}

.quick-delegate-card {
  padding: 12px 14px;
  margin-bottom: var(--section-gap);
}

.quick-delegate-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.quick-bot-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.list-panel {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.filter-bar {
  overflow-x: auto;
  padding-bottom: 2px;
}

.status-tabs {
  flex-wrap: nowrap;
}

.tab-count {
  font-size: 11px;
  color: var(--text-muted);
}

.delegation-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
  gap: 12px;
}

.delegation-card {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.delegation-card:hover {
  border-color: var(--accent-border);
  background: var(--bg-surface);
}

.delegation-card.status-needs_user {
  border-left: 3px solid var(--danger);
}

.delegation-card.status-pending_acceptance {
  border-left: 3px solid var(--warning);
}

.delegation-card.status-running {
  border-left: 3px solid var(--accent);
}

.delegation-card.status-failed {
  border-left: 3px solid var(--danger);
}

.card-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.remote-badge {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
}

.card-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
}

.card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
}

.card-snippet {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.snippet-danger {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  color: var(--danger);
}

.snippet-muted {
  color: var(--text-muted);
}

.card-foot {
  margin-top: auto;
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.foot-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.foot-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.card-ext-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--accent);
}

.card-ext-link:hover {
  text-decoration: underline;
}

.empty-wrap {
  padding: 28px 0;
}

@media (max-width: 640px) {
  .quick-delegate-row {
    flex-wrap: wrap;
  }

  .quick-bot-icon {
    display: none;
  }

  .delegation-grid {
    grid-template-columns: 1fr;
  }
}
</style>
