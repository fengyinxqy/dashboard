<script setup lang="ts">
import type { Note, TaskPriority } from '@dashboard/shared';
import {
  Archive,
  ArrowUpRight,
  Columns2,
  Eye,
  FileEdit,
  Pin,
  Plus,
  Save,
  Search,
  Trash2,
} from 'lucide-vue-next';
import {
  NButton,
  NDatePicker,
  NDynamicTags,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NSelect,
  NSkeleton,
  NSpace,
  NSwitch,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/endpoints';
import { formatLocalDate, formatRelativeTime } from '@/utils/date';
import { extractNotePreview, renderMarkdownSafe } from '@/utils/markdown';

const route = useRoute();
const router = useRouter();
const message = useMessage();

const notes = ref<Note[]>([]);
const loading = ref(false);
const searchQuery = ref('');
const selectedTag = ref<string | null>(null);
const showArchived = ref(false);
const activeNoteId = ref<string | null>(null);
const viewMode = ref<'edit' | 'split' | 'preview'>('split');

const draft = reactive({
  title: '',
  content: '',
  tags: [] as string[],
});
const saving = ref(false);

// Convert to task modal
const convertModalOpen = ref(false);
const converting = ref(false);
const convertForm = reactive<{
  title: string;
  priority: TaskPriority;
  due_date: string | null;
  archive_note: boolean;
}>({
  title: '',
  priority: 'medium',
  due_date: formatLocalDate(),
  archive_note: false,
});

const priorityOptions = [
  { label: '高优先级', value: 'high' },
  { label: '中优先级', value: 'medium' },
  { label: '低优先级', value: 'low' },
];

const activeNote = computed(() => notes.value.find((n) => n.id === activeNoteId.value) ?? null);

const allTags = computed(() => {
  const set = new Set<string>();
  for (const n of notes.value) {
    for (const t of n.tags) set.add(t);
  }
  return Array.from(set).sort();
});

const isDirty = computed(() => {
  const note = activeNote.value;
  if (!note) return false;
  if (draft.title !== note.title || draft.content !== note.content) return true;
  if (draft.tags.length !== note.tags.length) return true;
  return draft.tags.some((t, i) => t !== note.tags[i]);
});

const renderedHtml = computed(() => renderMarkdownSafe(draft.content));

const editorStats = computed(() => {
  const chars = draft.content.trim().length;
  const lines = draft.content.length === 0 ? 0 : draft.content.split('\n').length;
  return { chars, lines };
});

function syncDraftFromNote(note: Note | null): void {
  if (!note) {
    draft.title = '';
    draft.content = '';
    draft.tags = [];
    return;
  }
  draft.title = note.title;
  draft.content = note.content;
  draft.tags = [...note.tags];
}

async function loadNotes(selectId?: string | null): Promise<void> {
  loading.value = true;
  try {
    const res = await api.listNotes({
      archived: showArchived.value,
      tag: selectedTag.value ?? undefined,
      q: searchQuery.value.trim() || undefined,
      limit: 200,
    });
    notes.value = res.data;

    const preferredId = selectId ?? activeNoteId.value;
    if (preferredId && notes.value.some((n) => n.id === preferredId)) {
      activeNoteId.value = preferredId;
    } else {
      activeNoteId.value = notes.value[0]?.id ?? null;
    }
    syncDraftFromNote(activeNote.value);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载便签失败');
  } finally {
    loading.value = false;
  }
}

async function createNewNote(): Promise<void> {
  try {
    showArchived.value = false;
    selectedTag.value = null;
    const created = await api.createNote({
      title: '',
      content: '',
      tags: [],
    });
    await loadNotes(created.id);
    viewMode.value = 'split';
  } catch (err) {
    message.error(err instanceof Error ? err.message : '新建便签失败');
  }
}

function selectNote(note: Note): void {
  activeNoteId.value = note.id;
  syncDraftFromNote(note);
}

async function saveActiveNote(): Promise<void> {
  if (!activeNote.value || saving.value) return;
  saving.value = true;
  try {
    const cleanTags = Array.from(
      new Set(draft.tags.map((t) => t.trim()).filter((t) => t.length > 0)),
    ).slice(0, 20);
    const updated = await api.updateNote(activeNote.value.id, {
      title: draft.title.trim(),
      content: draft.content,
      tags: cleanTags,
    });
    const idx = notes.value.findIndex((n) => n.id === updated.id);
    if (idx >= 0) notes.value[idx] = updated;
    syncDraftFromNote(updated);
    message.success('便签已保存');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存便签失败');
  } finally {
    saving.value = false;
  }
}

async function togglePin(): Promise<void> {
  if (!activeNote.value) return;
  try {
    await api.updateNote(activeNote.value.id, { pinned: !activeNote.value.pinned });
    await loadNotes(activeNote.value.id);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新置顶失败');
  }
}

async function toggleArchive(): Promise<void> {
  if (!activeNote.value) return;
  try {
    const targetArchived = !activeNote.value.archived;
    await api.updateNote(activeNote.value.id, { archived: targetArchived });
    message.success(targetArchived ? '已归档便签' : '已移回收件箱');
    await loadNotes(null);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '操作失败');
  }
}

async function deleteActiveNote(): Promise<void> {
  if (!activeNote.value) return;
  try {
    await api.deleteNote(activeNote.value.id);
    message.success('便签已删除');
    await loadNotes(null);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除便签失败');
  }
}

function openConvertModal(): void {
  if (!activeNote.value) return;
  convertForm.title = draft.title.trim() || extractNotePreview(draft.content, 60);
  convertForm.priority = 'medium';
  convertForm.due_date = formatLocalDate();
  convertForm.archive_note = false;
  convertModalOpen.value = true;
}

async function handleConvertConfirm(): Promise<void> {
  if (!activeNote.value || converting.value) return;
  if (isDirty.value) {
    await saveActiveNote();
  }
  converting.value = true;
  try {
    await api.convertNoteToTask(activeNote.value.id, {
      title: convertForm.title.trim() || undefined,
      priority: convertForm.priority,
      due_date: convertForm.due_date || null,
      archive_note: convertForm.archive_note,
    });
    convertModalOpen.value = false;
    message.success('已成功转为待办任务');
    if (convertForm.archive_note) {
      await loadNotes(null);
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '转换任务失败');
  } finally {
    converting.value = false;
  }
}

function handleKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    if (activeNote.value) {
      e.preventDefault();
      void saveActiveNote();
    }
  }
}

watch([showArchived, selectedTag], () => {
  void loadNotes(null);
});

watch(
  () => route.query,
  (q) => {
    if (q.new === '1') {
      void router.replace({ path: '/notes' });
      void createNewNote();
    } else if (typeof q.id === 'string') {
      void loadNotes(q.id);
    }
  },
);

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  if (route.query.new === '1') {
    void router.replace({ path: '/notes' });
    void createNewNote();
  } else {
    const targetId = typeof route.query.id === 'string' ? route.query.id : null;
    void loadNotes(targetId);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h1 class="page-title">闪念与便签</h1>
        <p class="page-subtitle">随手收集灵感与草稿，支持 Markdown 实时预览、标签整理与一键转为任务。</p>
      </div>
      <NButton type="primary" @click="createNewNote">
        <template #icon><Plus :size="15" /></template>
        新建便签
      </NButton>
    </div>

    <div class="notes-shell surface-card">
      <!-- Left Notes List -->
      <aside class="notes-list-pane">
        <div class="list-controls">
          <NInput
            v-model:value="searchQuery"
            size="small"
            clearable
            placeholder="搜索标题或正文…"
            @keyup.enter="loadNotes(null)"
            @clear="loadNotes(null)"
          >
            <template #prefix><Search :size="13" /></template>
          </NInput>

          <div class="segmented-control list-toggle-row" role="tablist" aria-label="便签分类">
            <button
              type="button"
              role="tab"
              :aria-selected="!showArchived"
              class="segmented-btn"
              :class="{ active: !showArchived }"
              @click="showArchived = false"
            >
              收集箱
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="showArchived"
              class="segmented-btn"
              :class="{ active: showArchived }"
              @click="showArchived = true"
            >
              已归档
            </button>
          </div>

          <div v-if="allTags.length > 0" class="tag-filter-row">
            <button
              type="button"
              class="tag-chip"
              :class="{ active: selectedTag === null }"
              @click="selectedTag = null"
            >
              全部标签
            </button>
            <button
              v-for="tag in allTags"
              :key="tag"
              type="button"
              class="tag-chip"
              :class="{ active: selectedTag === tag }"
              @click="selectedTag = selectedTag === tag ? null : tag"
            >
              #{{ tag }}
            </button>
          </div>
        </div>

        <div class="list-scroll">
          <div v-if="loading && notes.length === 0" style="padding: 14px">
            <NSkeleton text :repeat="6" />
          </div>

          <button
            v-for="note in notes"
            :key="note.id"
            type="button"
            class="note-row"
            :class="{ active: note.id === activeNoteId }"
            @click="selectNote(note)"
          >
            <div class="note-row-head">
              <span class="note-row-title">
                <Pin v-if="note.pinned" :size="11" class="pin-icon" />
                {{ note.title || extractNotePreview(note.content, 32) }}
              </span>
              <span class="note-row-time">{{ formatRelativeTime(note.updated_at) }}</span>
            </div>
            <div class="note-row-excerpt">{{ extractNotePreview(note.content, 72) }}</div>
            <div v-if="note.tags.length > 0" class="note-row-tags">
              <NTag v-for="t in note.tags.slice(0, 3)" :key="t" size="tiny" :bordered="false">
                #{{ t }}
              </NTag>
            </div>
          </button>

          <div v-if="!loading && notes.length === 0" style="padding: 36px 12px">
            <NEmpty size="small" :description="showArchived ? '暂无已归档便签' : '收集箱为空'">
              <template v-if="!showArchived" #extra>
                <NButton size="tiny" secondary @click="createNewNote">写一条闪念</NButton>
              </template>
            </NEmpty>
          </div>
        </div>
      </aside>

      <!-- Right Editor / Preview -->
      <section class="editor-pane">
        <template v-if="activeNote">
          <div class="editor-toolbar">
            <div class="toolbar-left">
              <div class="segmented-control" role="tablist" aria-label="编辑器视图模式">
                <button
                  type="button"
                  role="tab"
                  :aria-selected="viewMode === 'edit'"
                  class="segmented-btn"
                  :class="{ active: viewMode === 'edit' }"
                  @click="viewMode = 'edit'"
                >
                  <FileEdit :size="13" aria-hidden="true" />
                  编辑
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="viewMode === 'split'"
                  class="segmented-btn"
                  :class="{ active: viewMode === 'split' }"
                  @click="viewMode = 'split'"
                >
                  <Columns2 :size="13" aria-hidden="true" />
                  分栏
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="viewMode === 'preview'"
                  class="segmented-btn"
                  :class="{ active: viewMode === 'preview' }"
                  @click="viewMode = 'preview'"
                >
                  <Eye :size="13" aria-hidden="true" />
                  预览
                </button>
              </div>

              <span class="editor-status tabular-nums">
                <span class="status-dot" :class="{ dirty: isDirty }" aria-hidden="true" />
                <span>{{ isDirty ? '有未保存修改' : '已同步' }}</span>
                <span class="status-sep">·</span>
                <span>{{ editorStats.chars }} 字 / {{ editorStats.lines }} 行</span>
              </span>
            </div>

            <div class="editor-ops">
              <NButton size="small" secondary @click="openConvertModal">
                <template #icon><ArrowUpRight :size="14" /></template>
                转为任务
              </NButton>

              <NButton
                size="small"
                quaternary
                :type="activeNote.pinned ? 'primary' : 'default'"
                @click="togglePin"
              >
                <template #icon><Pin :size="14" /></template>
              </NButton>

              <NButton size="small" quaternary @click="toggleArchive">
                <template #icon><Archive :size="14" /></template>
              </NButton>

              <NPopconfirm @positive-click="deleteActiveNote">
                <template #trigger>
                  <NButton size="small" quaternary type="error">
                    <template #icon><Trash2 :size="14" /></template>
                  </NButton>
                </template>
                确认永久删除这条便签吗？
              </NPopconfirm>

              <NButton
                size="small"
                type="primary"
                :loading="saving"
                :disabled="!isDirty"
                @click="saveActiveNote"
              >
                <template #icon><Save :size="14" /></template>
                {{ isDirty ? '保存' : '已保存' }}
              </NButton>
            </div>
          </div>

          <div class="editor-meta">
            <input
              v-model="draft.title"
              type="text"
              class="title-input"
              placeholder="便签标题（可选）"
              maxlength="200"
            />
            <div class="tags-row">
              <NDynamicTags v-model:value="draft.tags" size="small" :max="20" />
            </div>
          </div>

          <div class="editor-stage" :class="`mode-${viewMode}`">
            <textarea
              v-if="viewMode === 'edit' || viewMode === 'split'"
              v-model="draft.content"
              class="md-textarea"
              placeholder="支持 Markdown 语法：标题、列表、代码块、引用与链接…（Ctrl+S 保存）"
            />
            <div
              v-if="viewMode === 'preview' || viewMode === 'split'"
              class="md-preview-box"
            >
              <div
                v-if="renderedHtml"
                class="md-prose"
                v-html="renderedHtml"
              />
              <div v-else class="preview-empty">暂无正文内容</div>
            </div>
          </div>
        </template>

        <div v-else class="editor-empty">
          <NEmpty description="从左侧选择一条便签，或新建一条闪念">
            <template #extra>
              <NButton type="primary" secondary @click="createNewNote">新建便签</NButton>
            </template>
          </NEmpty>
        </div>
      </section>
    </div>

    <!-- Convert to Task Modal -->
    <NModal
      v-model:show="convertModalOpen"
      preset="card"
      title="将便签转为待办任务"
      style="width: 440px; max-width: calc(100vw - 24px)"
      :bordered="true"
    >
      <NForm label-placement="top" :show-feedback="false">
        <div class="form-stack">
          <NFormItem label="任务标题">
            <NInput v-model:value="convertForm.title" maxlength="200" />
          </NFormItem>
          <div class="form-row-2">
            <NFormItem label="优先级">
              <NSelect v-model:value="convertForm.priority" :options="priorityOptions" />
            </NFormItem>
            <NFormItem label="截止日期">
              <NDatePicker
                v-model:formatted-value="convertForm.due_date"
                type="date"
                value-format="yyyy-MM-dd"
                clearable
                style="width: 100%"
              />
            </NFormItem>
          </div>
          <label class="archive-check">
            <NSwitch v-model:value="convertForm.archive_note" size="small" />
            <span>转换后同时归档原便签</span>
          </label>
        </div>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="convertModalOpen = false">取消</NButton>
          <NButton type="primary" :loading="converting" @click="handleConvertConfirm">
            确认转换
          </NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.notes-shell {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  min-height: calc(100vh - 156px);
  overflow: hidden;
}

.notes-list-pane {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.list-controls {
  padding: 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.list-toggle-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  width: 100%;
}

.tag-filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tag-chip {
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  padding: 2px 7px;
  border-radius: 999px;
  cursor: pointer;
}

.tag-chip.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}

.list-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.note-row {
  width: 100%;
  border: 1px solid var(--border-subtle);
  border-left-width: 3px;
  background: var(--bg-surface);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease;
}

.note-row:hover {
  background: var(--bg-subtle);
  border-top-color: var(--border-strong);
  border-right-color: var(--border-strong);
  border-bottom-color: var(--border-strong);
}

.note-row.active {
  background: var(--bg-surface);
  border-color: var(--accent-border);
  border-left-color: var(--accent);
  box-shadow: var(--shadow-xs);
}

.note-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.note-row-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pin-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.note-row-time {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.note-row-excerpt {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-row-tags {
  margin-top: 5px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* Editor */
.editor-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--bg-surface);
}

.editor-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.toolbar-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.editor-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--success);
}

.status-dot.dirty {
  background: var(--warning);
}

.status-sep {
  opacity: 0.5;
}

.editor-ops {
  display: flex;
  align-items: center;
  gap: 6px;
}

.editor-meta {
  padding: 14px 18px 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.title-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
  font-family: inherit;
}

.title-input::placeholder {
  color: var(--text-muted);
}

.tags-row {
  margin-top: 8px;
}

.editor-stage {
  flex: 1;
  display: grid;
  min-height: 380px;
}

.editor-stage.mode-edit,
.editor-stage.mode-preview {
  grid-template-columns: 1fr;
}

.editor-stage.mode-split {
  grid-template-columns: 1fr 1fr;
}

.md-textarea {
  width: 100%;
  height: 100%;
  min-height: 380px;
  padding: 16px 18px;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.65;
}

.editor-stage.mode-split .md-textarea {
  border-right: 1px solid var(--border-subtle);
}

.md-preview-box {
  padding: 16px 20px;
  overflow-y: auto;
}

.preview-empty {
  color: var(--text-muted);
  font-size: 13px;
}

.editor-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
}

.form-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.archive-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
}

@media (max-width: 960px) {
  .notes-shell {
    grid-template-columns: 1fr;
  }

  .notes-list-pane {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
    max-height: 280px;
  }

  .editor-stage.mode-split {
    grid-template-columns: 1fr;
  }

  .editor-stage.mode-split .md-textarea {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
    min-height: 220px;
  }
}
</style>
