<script setup lang="ts">
import type { Link, LinkGroupWithLinks } from '@dashboard/shared';
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-vue-next';
import {
  NButton,
  NEmpty,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NSkeleton,
  NSpace,
  useMessage,
} from 'naive-ui';
import { onMounted, ref } from 'vue';
import { api } from '@/api/endpoints';
import LinkModal from '@/components/LinkModal.vue';
import { getMonogramChar, getMonogramStyle } from '@/utils/monogram';

const message = useMessage();

const groups = ref<LinkGroupWithLinks[]>([]);
const ungroupedLinks = ref<Link[]>([]);
const loading = ref(false);

// Link modal
const linkModalOpen = ref(false);
const editingLink = ref<Link | null>(null);
const defaultGroupId = ref<string | null>(null);

// Group modal
const groupModalOpen = ref(false);
const editingGroup = ref<LinkGroupWithLinks | null>(null);
const groupName = ref('');
const savingGroup = ref(false);

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

async function loadAll(): Promise<void> {
  loading.value = true;
  try {
    const [groupsWithLinks, ungroupedRes] = await Promise.all([
      api.listLinkGroupsWithLinks(),
      api.listLinks({ group_id: '' }),
    ]);
    groups.value = groupsWithLinks;
    ungroupedLinks.value = ungroupedRes.data;
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载快捷导航失败');
  } finally {
    loading.value = false;
  }
}

function openCreateGroup(): void {
  editingGroup.value = null;
  groupName.value = '';
  groupModalOpen.value = true;
}

function openEditGroup(group: LinkGroupWithLinks): void {
  editingGroup.value = group;
  groupName.value = group.name;
  groupModalOpen.value = true;
}

async function saveGroup(): Promise<void> {
  const name = groupName.value.trim();
  if (!name) {
    message.warning('请输入分组名称');
    return;
  }
  savingGroup.value = true;
  try {
    if (editingGroup.value) {
      await api.updateLinkGroup(editingGroup.value.id, { name });
      message.success('分组已重命名');
    } else {
      await api.createLinkGroup({ name, sort_order: groups.value.length });
      message.success('分组已创建');
    }
    groupModalOpen.value = false;
    await loadAll();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存分组失败');
  } finally {
    savingGroup.value = false;
  }
}

async function deleteGroup(id: string): Promise<void> {
  try {
    await api.deleteLinkGroup(id);
    message.success('分组已删除（书签保留在未分组中）');
    await loadAll();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除分组失败');
  }
}

async function moveGroup(index: number, delta: -1 | 1): Promise<void> {
  const target = index + delta;
  if (target < 0 || target >= groups.value.length) return;
  const next = [...groups.value];
  const [moved] = next.splice(index, 1);
  if (!moved) return;
  next.splice(target, 0, moved);
  groups.value = next;
  try {
    await api.reorderLinkGroups(next.map((g) => g.id));
  } catch (err) {
    message.error(err instanceof Error ? err.message : '排序保存失败');
    await loadAll();
  }
}

function openCreateLink(groupId: string | null): void {
  editingLink.value = null;
  defaultGroupId.value = groupId;
  linkModalOpen.value = true;
}

function openEditLink(link: Link): void {
  editingLink.value = link;
  defaultGroupId.value = link.group_id;
  linkModalOpen.value = true;
}

async function deleteLink(id: string): Promise<void> {
  try {
    await api.deleteLink(id);
    message.success('书签已删除');
    await loadAll();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除书签失败');
  }
}

async function moveLink(
  list: Link[],
  index: number,
  delta: -1 | 1,
  groupId: string | null,
): Promise<void> {
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  const reordered = [...list];
  const [moved] = reordered.splice(index, 1);
  if (!moved) return;
  reordered.splice(target, 0, moved);
  try {
    await api.reorderLinks(
      reordered.map((item, idx) => ({
        id: item.id,
        group_id: groupId,
        sort_order: idx,
      })),
    );
    await loadAll();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '调整顺序失败');
  }
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h1 class="page-title">高频导航</h1>
        <p class="page-subtitle">整理常用开发工具、文档与网站入口，均可通过 Ctrl+K 快速检索打开。</p>
      </div>
      <div class="header-btns">
        <NButton secondary @click="openCreateGroup">
          <template #icon><FolderPlus :size="15" /></template>
          新建分组
        </NButton>
        <NButton type="primary" @click="openCreateLink(groups[0]?.id ?? null)">
          <template #icon><Plus :size="15" /></template>
          添加书签
        </NButton>
      </div>
    </div>

    <div v-if="loading && groups.length === 0 && ungroupedLinks.length === 0" class="surface-card" style="padding: 20px">
      <NSkeleton text :repeat="6" />
    </div>

    <div v-else class="groups-stack">
      <!-- Named Groups -->
      <section v-for="(group, gIndex) in groups" :key="group.id" class="surface-card group-card">
        <div class="group-head">
          <div class="group-title-wrap">
            <h2 class="group-title">{{ group.name }}</h2>
            <span class="group-count tabular-nums">{{ group.links.length }}</span>
          </div>

          <div class="group-ops">
            <NButton size="tiny" quaternary @click="openCreateLink(group.id)">
              <template #icon><Plus :size="13" /></template>
              添加
            </NButton>
            <button
              type="button"
              class="icon-btn"
              :disabled="gIndex === 0"
              title="上移分组"
              @click="moveGroup(gIndex, -1)"
            >
              <ArrowUp :size="13" />
            </button>
            <button
              type="button"
              class="icon-btn"
              :disabled="gIndex === groups.length - 1"
              title="下移分组"
              @click="moveGroup(gIndex, 1)"
            >
              <ArrowDown :size="13" />
            </button>
            <button type="button" class="icon-btn" title="重命名分组" @click="openEditGroup(group)">
              <Pencil :size="13" />
            </button>
            <NPopconfirm @positive-click="deleteGroup(group.id)">
              <template #trigger>
                <button type="button" class="icon-btn danger" title="删除分组">
                  <Trash2 :size="13" />
                </button>
              </template>
              删除分组后，其中的书签会自动保留在「未分组」中。确认删除吗？
            </NPopconfirm>
          </div>
        </div>

        <div v-if="group.links.length > 0" class="cards-grid">
          <div v-for="(link, lIndex) in group.links" :key="link.id" class="bookmark-card">
            <a
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="bookmark-main"
            >
              <span
                class="monogram"
                :style="getMonogramStyle(link.title || link.url)"
                aria-hidden="true"
              >
                {{ getMonogramChar(link.title) }}
              </span>
              <span class="bm-text">
                <span class="bm-title">
                  <span class="bm-title-text">{{ link.title }}</span>
                  <ExternalLink :size="11" class="ext-icon" aria-hidden="true" />
                </span>
                <span class="bm-sub">{{ link.description || hostnameOf(link.url) }}</span>
              </span>
            </a>

            <div class="bm-actions">
              <button
                type="button"
                class="icon-btn"
                :disabled="lIndex === 0"
                title="前移"
                @click="moveLink(group.links, lIndex, -1, group.id)"
              >
                <ArrowUp :size="12" />
              </button>
              <button
                type="button"
                class="icon-btn"
                :disabled="lIndex === group.links.length - 1"
                title="后移"
                @click="moveLink(group.links, lIndex, 1, group.id)"
              >
                <ArrowDown :size="12" />
              </button>
              <button type="button" class="icon-btn" title="编辑" @click="openEditLink(link)">
                <Pencil :size="12" />
              </button>
              <NPopconfirm @positive-click="deleteLink(link.id)">
                <template #trigger>
                  <button type="button" class="icon-btn danger" title="删除">
                    <Trash2 :size="12" />
                  </button>
                </template>
                确认删除「{{ link.title }}」吗？
              </NPopconfirm>
            </div>
          </div>
        </div>

        <div v-else class="group-empty">该分组下暂无书签</div>
      </section>

      <!-- Ungrouped Links -->
      <section v-if="ungroupedLinks.length > 0 || groups.length === 0" class="surface-card group-card">
        <div class="group-head">
          <div class="group-title-wrap">
            <h2 class="group-title">未分组</h2>
            <span class="group-count tabular-nums">{{ ungroupedLinks.length }}</span>
          </div>
          <NButton size="tiny" quaternary @click="openCreateLink(null)">
            <template #icon><Plus :size="13" /></template>
            添加
          </NButton>
        </div>

        <div v-if="ungroupedLinks.length > 0" class="cards-grid">
          <div v-for="(link, lIndex) in ungroupedLinks" :key="link.id" class="bookmark-card">
            <a
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="bookmark-main"
            >
              <span
                class="monogram"
                :style="getMonogramStyle(link.title || link.url)"
                aria-hidden="true"
              >
                {{ getMonogramChar(link.title) }}
              </span>
              <span class="bm-text">
                <span class="bm-title">
                  <span class="bm-title-text">{{ link.title }}</span>
                  <ExternalLink :size="11" class="ext-icon" aria-hidden="true" />
                </span>
                <span class="bm-sub">{{ link.description || hostnameOf(link.url) }}</span>
              </span>
            </a>

            <div class="bm-actions">
              <button
                type="button"
                class="icon-btn"
                :disabled="lIndex === 0"
                title="前移"
                @click="moveLink(ungroupedLinks, lIndex, -1, null)"
              >
                <ArrowUp :size="12" />
              </button>
              <button
                type="button"
                class="icon-btn"
                :disabled="lIndex === ungroupedLinks.length - 1"
                title="后移"
                @click="moveLink(ungroupedLinks, lIndex, 1, null)"
              >
                <ArrowDown :size="12" />
              </button>
              <button type="button" class="icon-btn" title="编辑" @click="openEditLink(link)">
                <Pencil :size="12" />
              </button>
              <NPopconfirm @positive-click="deleteLink(link.id)">
                <template #trigger>
                  <button type="button" class="icon-btn danger" title="删除">
                    <Trash2 :size="12" />
                  </button>
                </template>
                确认删除「{{ link.title }}」吗？
              </NPopconfirm>
            </div>
          </div>
        </div>

        <div v-else style="padding: 24px 0">
          <NEmpty size="small" description="还没有添加任何快捷导航">
            <template #extra>
              <NButton size="small" type="primary" secondary @click="openCreateLink(null)">
                添加第一个书签
              </NButton>
            </template>
          </NEmpty>
        </div>
      </section>
    </div>

    <!-- Group Modal -->
    <NModal
      v-model:show="groupModalOpen"
      preset="card"
      :title="editingGroup ? '重命名分组' : '新建导航分组'"
      style="width: 400px; max-width: calc(100vw - 24px)"
      :bordered="true"
    >
      <NFormItem label="分组名称" required :show-feedback="false">
        <NInput
          v-model:value="groupName"
          placeholder="例如：开发工具 / AI 助手 / 常用文档"
          maxlength="100"
          autofocus
          @keyup.enter="saveGroup"
        />
      </NFormItem>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="groupModalOpen = false">取消</NButton>
          <NButton type="primary" :loading="savingGroup" @click="saveGroup">保存</NButton>
        </NSpace>
      </template>
    </NModal>

    <LinkModal
      v-model:show="linkModalOpen"
      :link="editingLink"
      :groups="groups"
      :default-group-id="defaultGroupId"
      @saved="loadAll"
    />
  </div>
</template>

<style scoped>
.header-btns {
  display: flex;
  gap: 8px;
}

.groups-stack {
  display: flex;
  flex-direction: column;
  gap: var(--section-gap);
}

.group-card {
  padding: var(--card-pad-y) var(--card-pad-x);
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.group-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
}

.group-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 11.5px;
}

.group-ops {
  display: flex;
  align-items: center;
  gap: 4px;
}

.cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--list-gap-lg);
}

.bookmark-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.bookmark-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-surface);
}

.bookmark-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.monogram {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.bm-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.bm-title {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
}

.bm-title-text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ext-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.bm-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bm-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
  opacity: 0.45;
  transition: opacity 0.14s ease;
}

.bookmark-card:hover .bm-actions,
.bookmark-card:focus-within .bm-actions {
  opacity: 1;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.icon-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.icon-btn:not(:disabled):hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-btn.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.group-empty {
  font-size: 12.5px;
  color: var(--text-muted);
  padding: 6px 0;
}
</style>
