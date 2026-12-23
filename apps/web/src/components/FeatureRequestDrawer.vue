<script setup lang="ts">
import type { FeatureRequest, FeatureRequestStatus } from '@dashboard/shared';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NDrawer,
  NDrawerContent,
  NEmpty,
  NFormItem,
  NInput,
  NPopconfirm,
  NSkeleton,
  NTag,
  NTooltip,
  useMessage,
} from 'naive-ui';
import type { InputInst } from 'naive-ui';
import { computed, nextTick, onUnmounted, reactive, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { formatRelativeTime } from '@/utils/date';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
}>();

type StatusFilter = 'all' | FeatureRequestStatus;

const PAGE_SIZE = 50;

const message = useMessage();

const form = reactive({
  title: '',
  description: '',
});

const titleInputRef = ref<InputInst | null>(null);
const titleError = ref('');
const submitting = ref(false);

const statusFilter = ref<StatusFilter>('all');
const requests = ref<FeatureRequest[]>([]);
const total = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const loadError = ref('');

const retryingIds = ref<Set<string>>(new Set());
const deletingIds = ref<Set<string>>(new Set());
const expandedIds = ref<Set<string>>(new Set());
const highlightedId = ref<string | null>(null);

const copiedId = ref<string | null>(null);
const copyFailedId = ref<string | null>(null);
const liveAnnouncement = ref('');

let lastAnnouncement = '';
let copyTimer: number | null = null;
let highlightTimer: number | null = null;
let loadSeq = 0;

const filterOptions: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'claimed', label: '已领取' },
  { value: 'failed', label: '领取失败' },
];

const hasMore = computed(() => requests.value.length < total.value);

const statusMetaMap: Record<
  FeatureRequestStatus,
  { label: string; type: 'success' | 'error' | 'info' }
> = {
  claimed: { label: '已领取', type: 'success' },
  failed: { label: '领取失败', type: 'error' },
  pending: { label: '领取中', type: 'info' },
};

function announce(text: string): void {
  liveAnnouncement.value = '';
  let next = text;
  if (next === lastAnnouncement) {
    next += '\u00A0';
  }
  lastAnnouncement = next;
  requestAnimationFrame(() => {
    liveAnnouncement.value = next;
  });
}

function buildIssueUrl(identifier: string, issueId: string | null): string | null {
  const rawBase = (import.meta.env.VITE_MULTICA_ISSUE_URL_BASE ?? '').trim();
  if (!rawBase) return null;
  if (!/^https?:\/\//i.test(rawBase) && !rawBase.startsWith('/')) {
    return null;
  }
  if (rawBase.includes('{identifier}') || rawBase.includes('{id}')) {
    return rawBase
      .replace(/\{identifier\}/g, encodeURIComponent(identifier))
      .replace(/\{id\}/g, encodeURIComponent(issueId ?? identifier));
  }
  const normalizedBase = rawBase.replace(/\/+$/, '');
  return `${normalizedBase}/${encodeURIComponent(identifier)}`;
}

function formatFullTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isLongDescription(text: string): boolean {
  return text.length > 140 || text.split('\n').length > 3;
}

function toggleExpand(id: string): void {
  const next = new Set(expandedIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  expandedIds.value = next;
}

function flashHighlight(id: string): void {
  if (highlightTimer !== null) window.clearTimeout(highlightTimer);
  highlightedId.value = id;
  highlightTimer = window.setTimeout(() => {
    highlightedId.value = null;
    highlightTimer = null;
  }, 2400);
}

async function loadRequests(options?: { append?: boolean; silent?: boolean }): Promise<void> {
  const append = options?.append ?? false;
  const seq = ++loadSeq;
  if (append) {
    loadingMore.value = true;
  } else if (!options?.silent) {
    loading.value = true;
  }
  loadError.value = '';

  try {
    const offset = append ? requests.value.length : 0;
    const res = await api.listFeatureRequests({
      status: statusFilter.value === 'all' ? undefined : statusFilter.value,
      limit: PAGE_SIZE,
      offset,
    });
    if (seq !== loadSeq) return;
    if (append) {
      const existingIds = new Set(requests.value.map((item) => item.id));
      const deduped = res.data.filter((item) => !existingIds.has(item.id));
      requests.value = [...requests.value, ...deduped];
    } else {
      requests.value = res.data;
    }
    total.value = res.total;
  } catch (err) {
    if (seq !== loadSeq) return;
    const errMsg = err instanceof Error ? err.message : '加载需求记录失败';
    loadError.value = errMsg;
    if (!append) {
      message.error(errMsg);
    }
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      loadingMore.value = false;
    }
  }
}

function selectFilter(next: StatusFilter): void {
  if (statusFilter.value === next) return;
  statusFilter.value = next;
  void loadRequests();
}

function handleTitleInput(): void {
  if (titleError.value && form.title.trim()) {
    titleError.value = '';
  }
}

function handleShortcutKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    void handleSubmit();
  }
}

async function handleSubmit(): Promise<void> {
  if (submitting.value) return;
  const title = form.title.trim();
  if (!title) {
    titleError.value = '请先填写需求标题';
    announce('请先填写需求标题');
    titleInputRef.value?.focus();
    return;
  }
  titleError.value = '';
  submitting.value = true;

  try {
    const created = await api.createFeatureRequest({
      title,
      description: form.description.trim() || undefined,
    });

    form.title = '';
    form.description = '';

    const matchesCurrentFilter =
      statusFilter.value === 'all' || statusFilter.value === created.status;

    if (matchesCurrentFilter) {
      requests.value = [created, ...requests.value.filter((item) => item.id !== created.id)];
      total.value += 1;
    } else {
      statusFilter.value = 'all';
      await loadRequests({ silent: true });
    }
    flashHighlight(created.id);

    if (created.status === 'claimed') {
      const idText = created.issue_identifier ? `（${created.issue_identifier}）` : '';
      const tip = `已提交并自动领取${idText}`;
      message.success(tip);
      announce(tip);
    } else if (created.status === 'failed') {
      const tip = '需求已保存，但自动领取失败，可点击下方重试';
      message.warning(tip);
      announce(tip);
    } else {
      const tip = '需求已提交，正在领取中';
      message.info(tip);
      announce(tip);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '提交需求失败';
    message.error(errMsg);
    announce(errMsg);
  } finally {
    submitting.value = false;
  }
}

async function handleRetry(item: FeatureRequest): Promise<void> {
  if (retryingIds.value.has(item.id)) return;
  const nextSet = new Set(retryingIds.value);
  nextSet.add(item.id);
  retryingIds.value = nextSet;

  try {
    const updated = await api.retryFeatureRequest(item.id);
    if (statusFilter.value !== 'all' && updated.status !== statusFilter.value) {
      requests.value = requests.value.filter((entry) => entry.id !== updated.id);
      total.value = Math.max(0, total.value - 1);
    } else {
      requests.value = requests.value.map((entry) => (entry.id === updated.id ? updated : entry));
    }
    flashHighlight(updated.id);

    if (updated.status === 'claimed') {
      const idText = updated.issue_identifier ? `（${updated.issue_identifier}）` : '';
      const tip = `重试成功，已自动领取${idText}`;
      message.success(tip);
      announce(tip);
    } else {
      const tip = '重试仍未成功，请查看失败原因';
      message.warning(tip);
      announce(tip);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '重试领取失败';
    message.error(errMsg);
    announce(errMsg);
    await loadRequests({ silent: true });
  } finally {
    const cleaned = new Set(retryingIds.value);
    cleaned.delete(item.id);
    retryingIds.value = cleaned;
  }
}

async function handleDelete(item: FeatureRequest): Promise<void> {
  if (deletingIds.value.has(item.id)) return;
  const nextSet = new Set(deletingIds.value);
  nextSet.add(item.id);
  deletingIds.value = nextSet;

  try {
    await api.deleteFeatureRequest(item.id);
    requests.value = requests.value.filter((entry) => entry.id !== item.id);
    total.value = Math.max(0, total.value - 1);
    message.success('需求记录已删除');
    announce('需求记录已删除');
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '删除需求失败';
    message.error(errMsg);
  } finally {
    const cleaned = new Set(deletingIds.value);
    cleaned.delete(item.id);
    deletingIds.value = cleaned;
  }
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function copyIdentifier(item: FeatureRequest): Promise<void> {
  const text = item.issue_identifier;
  if (!text) return;

  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
    copyTimer = null;
  }
  copiedId.value = null;
  copyFailedId.value = null;

  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    } else {
      ok = legacyCopy(text);
    }
  } catch {
    ok = legacyCopy(text);
  }

  if (ok) {
    copiedId.value = item.id;
    message.success(`已复制单号 ${text}`);
    announce(`已复制单号 ${text}`);
  } else {
    copyFailedId.value = item.id;
    message.error('复制失败，请手动选中复制');
    announce('复制失败');
  }

  copyTimer = window.setTimeout(() => {
    copiedId.value = null;
    copyFailedId.value = null;
    copyTimer = null;
  }, 2000);
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      titleError.value = '';
      void loadRequests();
      void nextTick(() => {
        titleInputRef.value?.focus();
      });
    }
  },
);

onUnmounted(() => {
  if (copyTimer !== null) window.clearTimeout(copyTimer);
  if (highlightTimer !== null) window.clearTimeout(highlightTimer);
});
</script>

<template>
  <NDrawer
    :show="show"
    placement="right"
    :width="480"
    style="max-width: 100vw"
    @update:show="emit('update:show', $event)"
  >
    <NDrawerContent closable :native-scrollbar="false">
      <template #header>
        <div class="drawer-header">
          <span class="drawer-header-icon" aria-hidden="true">
            <MessageSquarePlus :size="16" />
          </span>
          <div class="drawer-header-text">
            <span class="drawer-title">提需求</span>
            <span class="drawer-subtitle">随时记下想法或 Bug，提交后自动派发给开发小队领取</span>
          </div>
        </div>
      </template>

      <div class="drawer-body">
        <!-- Submit Form -->
        <form
          class="submit-panel"
          aria-label="提交新需求"
          novalidate
          @submit.prevent="handleSubmit"
        >
          <div class="form-stack">
            <NFormItem
              label="需求标题"
              required
              :validation-status="titleError ? 'error' : undefined"
              :feedback="titleError || undefined"
            >
              <NInput
                ref="titleInputRef"
                v-model:value="form.title"
                name="title"
                placeholder="例如：今日工作台增加按优先级筛选"
                :maxlength="200"
                show-count
                :input-props="{ enterkeyhint: 'next', 'aria-invalid': titleError ? 'true' : undefined }"
                @input="handleTitleInput"
                @keydown="handleShortcutKeydown"
              />
            </NFormItem>

            <NFormItem label="补充说明" :show-feedback="false">
              <NInput
                v-model:value="form.description"
                name="description"
                type="textarea"
                :autosize="{ minRows: 3, maxRows: 7 }"
                :maxlength="20000"
                placeholder="补充使用场景、期望效果或问题复现步骤（可选）"
                @keydown="handleShortcutKeydown"
              />
            </NFormItem>

            <div class="submit-footer">
              <span class="shortcut-hint">
                <span class="kbd-hint">Ctrl</span> + <span class="kbd-hint">Enter</span> 快速提交
              </span>
              <NButton
                type="primary"
                attr-type="submit"
                :loading="submitting"
                :disabled="submitting"
              >
                <template #icon><Send :size="14" /></template>
                {{ submitting ? '正在提交并领取…' : '提交并自动领取' }}
              </NButton>
            </div>
          </div>
        </form>

        <!-- Request History -->
        <section class="history-section" aria-label="需求提交记录">
          <div class="history-bar">
            <div class="history-heading">
              <h3 class="history-title">提交记录</h3>
              <span class="history-count tabular-nums">{{ total }}</span>
            </div>

            <div class="history-controls">
              <div class="filter-pills" role="group" aria-label="按领取状态筛选">
                <button
                  v-for="opt in filterOptions"
                  :key="opt.value"
                  type="button"
                  class="filter-pill"
                  :class="{ active: statusFilter === opt.value }"
                  :aria-pressed="statusFilter === opt.value"
                  @click="selectFilter(opt.value)"
                >
                  {{ opt.label }}
                </button>
              </div>

              <NTooltip trigger="hover">
                <template #trigger>
                  <NButton
                    quaternary
                    size="tiny"
                    attr-type="button"
                    aria-label="刷新需求列表"
                    :loading="loading"
                    @click="loadRequests()"
                  >
                    <template #icon><RefreshCw :size="13" /></template>
                  </NButton>
                </template>
                刷新列表
              </NTooltip>
            </div>
          </div>

          <NAlert v-if="loadError" type="error" :show-icon="true" class="history-alert">
            <div class="alert-row">
              <span>{{ loadError }}</span>
              <NButton size="tiny" secondary type="error" attr-type="button" @click="loadRequests()">
                重试加载
              </NButton>
            </div>
          </NAlert>

          <div v-if="loading && requests.length === 0" class="skeleton-list">
            <div v-for="idx in 3" :key="idx" class="skeleton-card">
              <NSkeleton text style="width: 68%; height: 16px" />
              <NSkeleton text :repeat="2" style="margin-top: 8px" />
            </div>
          </div>

          <div v-else-if="requests.length === 0 && !loadError" class="empty-wrap">
            <NEmpty
              size="small"
              :description="
                statusFilter === 'all'
                  ? '还没有提过需求，想到什么随时在上方记下来'
                  : '当前筛选条件下暂无记录'
              "
            />
          </div>

          <ul v-else class="request-list">
            <li
              v-for="item in requests"
              :key="item.id"
              class="request-card"
              :class="{
                highlighted: highlightedId === item.id,
                failed: item.status === 'failed',
              }"
            >
              <div class="card-head">
                <h4 class="card-title">{{ item.title }}</h4>
                <NTag
                  size="small"
                  :type="statusMetaMap[item.status].type"
                  :bordered="false"
                  round
                  class="status-tag"
                >
                  <template #icon>
                    <CheckCircle2 v-if="item.status === 'claimed'" :size="12" />
                    <AlertCircle v-else-if="item.status === 'failed'" :size="12" />
                    <Clock v-else :size="12" />
                  </template>
                  {{ statusMetaMap[item.status].label }}
                </NTag>
              </div>

              <div v-if="item.description" class="card-desc-wrap">
                <p
                  class="card-desc"
                  :class="{
                    clamped: isLongDescription(item.description) && !expandedIds.has(item.id),
                  }"
                >
                  {{ item.description }}
                </p>
                <button
                  v-if="isLongDescription(item.description)"
                  type="button"
                  class="expand-btn"
                  :aria-expanded="expandedIds.has(item.id)"
                  @click="toggleExpand(item.id)"
                >
                  {{ expandedIds.has(item.id) ? '收起' : '展开全文' }}
                </button>
              </div>

              <div v-if="item.status === 'failed' && item.error" class="error-box" role="alert">
                <div class="error-text">{{ item.error }}</div>
                <div v-if="item.attempts > 1" class="error-attempts tabular-nums">
                  已尝试 {{ item.attempts }} 次
                </div>
              </div>

              <div class="card-footer">
                <div class="card-meta">
                  <NTooltip trigger="hover">
                    <template #trigger>
                      <time :datetime="item.created_at" class="meta-time tabular-nums">
                        {{ formatRelativeTime(item.created_at) }}
                      </time>
                    </template>
                    提交于 {{ formatFullTime(item.created_at) }}
                  </NTooltip>

                  <template v-if="item.issue_identifier">
                    <span class="meta-sep" aria-hidden="true">·</span>
                    <div class="issue-chip">
                      <a
                        v-if="buildIssueUrl(item.issue_identifier, item.issue_id)"
                        :href="buildIssueUrl(item.issue_identifier, item.issue_id)!"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="issue-link"
                        :title="`在 Multica 中打开 ${item.issue_identifier}`"
                      >
                        <span class="issue-code">{{ item.issue_identifier }}</span>
                        <ExternalLink :size="11" aria-hidden="true" />
                      </a>
                      <span v-else class="issue-code">{{ item.issue_identifier }}</span>

                      <button
                        type="button"
                        class="copy-btn"
                        :data-copied="copiedId === item.id ? '' : undefined"
                        :data-failed="copyFailedId === item.id ? '' : undefined"
                        :aria-label="`复制单号 ${item.issue_identifier}`"
                        :title="copiedId === item.id ? '已复制' : `复制单号 ${item.issue_identifier}`"
                        @click="copyIdentifier(item)"
                      >
                        <Check v-if="copiedId === item.id" :size="12" aria-hidden="true" />
                        <Copy v-else :size="12" aria-hidden="true" />
                      </button>
                    </div>
                  </template>
                </div>

                <div class="card-actions">
                  <NButton
                    v-if="item.status === 'failed' || item.status === 'pending'"
                    size="tiny"
                    type="primary"
                    secondary
                    attr-type="button"
                    :loading="retryingIds.has(item.id)"
                    :disabled="retryingIds.has(item.id)"
                    @click="handleRetry(item)"
                  >
                    <template #icon><RotateCcw :size="12" /></template>
                    重试领取
                  </NButton>

                  <NPopconfirm
                    positive-text="确认删除"
                    negative-text="取消"
                    @positive-click="handleDelete(item)"
                  >
                    <template #trigger>
                      <NButton
                        size="tiny"
                        quaternary
                        attr-type="button"
                        class="delete-btn"
                        :loading="deletingIds.has(item.id)"
                        :aria-label="`删除需求「${item.title}」`"
                      >
                        <template #icon><Trash2 :size="13" /></template>
                      </NButton>
                    </template>
                    删除本地记录不会取消已创建的 Multica 工单，确认删除？
                  </NPopconfirm>
                </div>
              </div>
            </li>
          </ul>

          <div v-if="hasMore" class="load-more-wrap">
            <NButton
              size="small"
              secondary
              attr-type="button"
              :loading="loadingMore"
              @click="loadRequests({ append: true })"
            >
              加载更多（剩余 {{ total - requests.length }} 条）
            </NButton>
          </div>
        </section>
      </div>

      <span class="sr-only" role="status" aria-live="polite">{{ liveAnnouncement }}</span>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.drawer-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.drawer-header-icon {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.drawer-header-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.drawer-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.drawer-subtitle {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
  line-height: 1.35;
}

.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.submit-panel {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.form-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.submit-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 2px;
}

.shortcut-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-muted);
}

.history-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.history-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.history-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.history-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.history-count {
  padding: 0 6px;
  min-width: 20px;
  height: 18px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.history-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.filter-pills {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.filter-pill {
  padding: 3px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.filter-pill:hover {
  color: var(--text-primary);
}

.filter-pill.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
}

.history-alert {
  border-radius: var(--radius-sm);
}

.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.skeleton-card {
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.empty-wrap {
  padding: 28px 16px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-strong);
  background: var(--bg-subtle);
}

.request-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.request-card {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 0.16s ease, background-color 0.2s ease;
}

.request-card:hover {
  border-color: var(--border-strong);
}

.request-card.highlighted {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.card-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.45;
  word-break: break-word;
  flex: 1;
  min-width: 0;
}

.status-tag {
  flex-shrink: 0;
}

.card-desc-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.card-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.card-desc.clamped {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.expand-btn {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.expand-btn:hover {
  text-decoration: underline;
}

.error-box {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.error-attempts {
  font-size: 11px;
  opacity: 0.85;
}

.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 1px solid var(--border-subtle);
}

.card-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.meta-time {
  font-size: 11.5px;
  color: var(--text-muted);
}

.meta-sep {
  color: var(--border-strong);
  font-size: 11px;
}

.issue-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 4px 1px 7px;
  border-radius: 6px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.issue-code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: 0.01em;
}

.issue-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
}

.issue-link .issue-code {
  color: var(--accent);
}

.issue-link:hover .issue-code {
  text-decoration: underline;
}

.copy-btn {
  min-inline-size: 24px;
  min-block-size: 24px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.copy-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.copy-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.copy-btn[data-copied] {
  color: var(--success);
}

.copy-btn[data-failed] {
  color: var(--danger);
}

.card-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.delete-btn {
  color: var(--text-muted);
}

.delete-btn:hover {
  color: var(--danger);
}

.load-more-wrap {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}

.sr-only {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

@media (max-width: 520px) {
  .shortcut-hint {
    display: none;
  }

  .submit-footer {
    justify-content: flex-end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .request-card,
  .filter-pill,
  .copy-btn {
    transition: none;
  }
}
</style>
