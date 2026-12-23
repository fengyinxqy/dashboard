<script setup lang="ts">
import {
  Calendar,
  CheckSquare,
  Compass,
  DatabaseBackup,
  FileText,
  LayoutDashboard,
  Menu,
  MessageSquarePlus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
  Timer,
} from 'lucide-vue-next';
import { NButton, NDrawer, NDrawerContent, NTooltip } from 'naive-ui';
import { onMounted, onUnmounted, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import CommandPalette from '@/components/CommandPalette.vue';
import DataBackupModal from '@/components/DataBackupModal.vue';
import EventModal from '@/components/EventModal.vue';
import FeatureRequestDrawer from '@/components/FeatureRequestDrawer.vue';
import TaskModal from '@/components/TaskModal.vue';
import { useDashboardStore } from '@/stores/dashboard';
import { useFocusTimerStore } from '@/stores/focusTimer';
import { useThemeStore } from '@/stores/theme';

const route = useRoute();
const router = useRouter();
const themeStore = useThemeStore();
const focusStore = useFocusTimerStore();
const dashboardStore = useDashboardStore();

const collapsed = ref(false);
const mobileNavOpen = ref(false);
const paletteOpen = ref(false);
const backupOpen = ref(false);
const featureRequestOpen = ref(false);
const quickTaskOpen = ref(false);
const quickEventOpen = ref(false);

const navItems = [
  { to: '/', label: '今日工作台', icon: LayoutDashboard },
  { to: '/tasks', label: '任务与习惯', icon: CheckSquare },
  { to: '/calendar', label: '日程时间线', icon: Calendar },
  { to: '/notes', label: '闪念与便签', icon: FileText },
  { to: '/links', label: '高频导航', icon: Compass },
];

function isActive(path: string): boolean {
  return path === '/' ? route.path === '/' : route.path.startsWith(path);
}

function handleGlobalKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    paletteOpen.value = !paletteOpen.value;
  }
}

function handleQuickNote(): void {
  void router.push({ path: '/notes', query: { new: '1' } });
}

function handleQuickSaved(): void {
  void dashboardStore.fetchToday({ silent: true });
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>

<template>
  <div class="app-shell" :class="{ collapsed }">
    <!-- Desktop Sidebar -->
    <aside class="sidebar">
      <div class="sidebar-top">
        <RouterLink to="/" class="brand">
          <span class="brand-mark">D</span>
          <span v-if="!collapsed" class="brand-text">
            <span class="brand-name">Daily Cockpit</span>
            <span class="brand-sub">个人效率启动台</span>
          </span>
        </RouterLink>
        <button
          type="button"
          class="collapse-btn"
          :title="collapsed ? '展开侧栏' : '收起侧栏'"
          @click="collapsed = !collapsed"
        >
          <PanelLeftOpen v-if="collapsed" :size="15" />
          <PanelLeftClose v-else :size="15" />
        </button>
      </div>

      <button
        type="button"
        class="sidebar-search"
        :title="collapsed ? '全局搜索 (Ctrl+K)' : undefined"
        @click="paletteOpen = true"
      >
        <Search :size="15" />
        <template v-if="!collapsed">
          <span class="search-placeholder">快速搜索或指令…</span>
          <span class="kbd-hint">Ctrl K</span>
        </template>
      </button>

      <nav class="nav-list" aria-label="主导航">
        <RouterLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ active: isActive(item.to) }"
          :title="collapsed ? item.label : undefined"
        >
          <component :is="item.icon" :size="16" class="nav-icon" />
          <span v-if="!collapsed" class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="sidebar-bottom">
        <RouterLink
          v-if="focusStore.isRunning"
          to="/"
          class="running-timer-pill"
          :title="`专注计时中：${focusStore.formattedRemaining}`"
        >
          <Timer :size="14" />
          <span v-if="!collapsed" class="tabular-nums">
            {{ focusStore.mode === 'focus' ? '专注中' : '休息中' }} · {{ focusStore.formattedRemaining }}
          </span>
        </RouterLink>

        <div class="utility-row">
          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button
                type="button"
                class="utility-btn utility-btn-accent"
                @click="featureRequestOpen = true"
              >
                <MessageSquarePlus :size="15" />
                <span v-if="!collapsed">提需求</span>
              </button>
            </template>
            提交想法或问题，自动创建工单并领取处理
          </NTooltip>

          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button type="button" class="utility-btn" @click="themeStore.toggle()">
                <Sun v-if="themeStore.isDark" :size="15" />
                <Moon v-else :size="15" />
                <span v-if="!collapsed">{{ themeStore.isDark ? '浅色模式' : '深色模式' }}</span>
              </button>
            </template>
            切换浅色 / 深色主题
          </NTooltip>

          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button type="button" class="utility-btn" @click="backupOpen = true">
                <DatabaseBackup :size="15" />
                <span v-if="!collapsed">备份与恢复</span>
              </button>
            </template>
            导出 / 导入 JSON 数据备份
          </NTooltip>
        </div>
      </div>
    </aside>

    <!-- Mobile Top Bar -->
    <header class="mobile-topbar">
      <div class="mobile-left">
        <NButton quaternary size="small" @click="mobileNavOpen = true">
          <template #icon><Menu :size="18" /></template>
        </NButton>
        <span class="mobile-title">Daily Cockpit</span>
      </div>
      <div class="mobile-right">
        <NButton
          quaternary
          size="small"
          aria-label="提需求"
          title="提需求"
          @click="featureRequestOpen = true"
        >
          <template #icon><MessageSquarePlus :size="16" /></template>
        </NButton>
        <NButton quaternary size="small" @click="paletteOpen = true">
          <template #icon><Search :size="16" /></template>
        </NButton>
        <NButton quaternary size="small" @click="themeStore.toggle()">
          <template #icon>
            <Sun v-if="themeStore.isDark" :size="16" />
            <Moon v-else :size="16" />
          </template>
        </NButton>
      </div>
    </header>

    <NDrawer v-model:show="mobileNavOpen" placement="left" :width="248">
      <NDrawerContent title="Daily Cockpit" closable>
        <div class="mobile-nav-list">
          <RouterLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            :class="{ active: isActive(item.to) }"
            @click="mobileNavOpen = false"
          >
            <component :is="item.icon" :size="16" />
            <span>{{ item.label }}</span>
          </RouterLink>
          <div class="mobile-divider" />
          <button
            type="button"
            class="utility-btn utility-btn-accent"
            @click="
              mobileNavOpen = false;
              featureRequestOpen = true;
            "
          >
            <MessageSquarePlus :size="15" />
            <span>提需求</span>
          </button>
          <button
            type="button"
            class="utility-btn"
            @click="
              mobileNavOpen = false;
              backupOpen = true;
            "
          >
            <DatabaseBackup :size="15" />
            <span>备份与恢复</span>
          </button>
        </div>
      </NDrawerContent>
    </NDrawer>

    <main class="main-stage">
      <RouterView />
    </main>

    <CommandPalette
      v-model:show="paletteOpen"
      @quick-new-task="quickTaskOpen = true"
      @quick-new-note="handleQuickNote"
      @quick-new-event="quickEventOpen = true"
      @quick-feature-request="featureRequestOpen = true"
    />
    <FeatureRequestDrawer v-model:show="featureRequestOpen" />
    <DataBackupModal v-model:show="backupOpen" />
    <TaskModal v-model:show="quickTaskOpen" @saved="handleQuickSaved" />
    <EventModal v-model:show="quickEventOpen" @saved="handleQuickSaved" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  min-height: 100vh;
  background: var(--bg-canvas);
}

.sidebar {
  position: sticky;
  top: 0;
  height: 100vh;
  width: var(--sidebar-width);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  padding: 14px 12px;
  background: var(--bg-surface);
  border-right: 1px solid var(--border-subtle);
  transition: width 0.18s ease;
}

.app-shell.collapsed .sidebar {
  width: var(--sidebar-collapsed);
  padding: 14px 10px;
}

.sidebar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--text-primary);
  color: var(--bg-surface);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 700;
  flex-shrink: 0;
}

.brand-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-name {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  line-height: 1.2;
}

.brand-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.collapse-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.collapse-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.app-shell.collapsed .sidebar-top {
  flex-direction: column;
  gap: 10px;
}

.sidebar-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  margin-bottom: 14px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}

.sidebar-search:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.app-shell.collapsed .sidebar-search {
  justify-content: center;
  padding: 8px;
}

.search-placeholder {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 500;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.app-shell.collapsed .nav-item {
  justify-content: center;
  padding: 9px;
}

.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.nav-item.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.nav-icon {
  flex-shrink: 0;
}

.sidebar-bottom {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.running-timer-pill {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
}

.utility-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.utility-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.app-shell.collapsed .utility-btn {
  justify-content: center;
  padding: 8px;
}

.utility-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.utility-btn-accent {
  color: var(--accent);
  font-weight: 500;
}

.utility-btn-accent:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.main-stage {
  flex: 1;
  min-width: 0;
}

.mobile-topbar {
  display: none;
}

.mobile-nav-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mobile-divider {
  height: 1px;
  background: var(--border-subtle);
  margin: 10px 0;
}

@media (max-width: 767px) {
  .app-shell {
    flex-direction: column;
  }

  .sidebar {
    display: none;
  }

  .mobile-topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    height: var(--topbar-height);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
  }

  .mobile-left,
  .mobile-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .mobile-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
}
</style>
