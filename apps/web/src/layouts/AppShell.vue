<script setup lang="ts">
import {
  Bot,
  Calendar,
  CheckSquare,
  Compass,
  DatabaseBackup,
  FileText,
  LayoutDashboard,
  LineChart,
  Menu,
  MessageSquarePlus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Rows3,
  Search,
  StretchHorizontal,
  Sun,
  Timer,
} from 'lucide-vue-next';
import { NButton, NDrawer, NDrawerContent, NTooltip, useMessage } from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import AiDelegateModal from '@/components/AiDelegateModal.vue';
import CommandPalette from '@/components/CommandPalette.vue';
import DataBackupModal from '@/components/DataBackupModal.vue';
import EventModal from '@/components/EventModal.vue';
import FeatureRequestDrawer from '@/components/FeatureRequestDrawer.vue';
import GlobalPointerGlow from '@/components/GlobalPointerGlow.vue';
import TaskModal from '@/components/TaskModal.vue';
import { useAiDelegationsStore } from '@/stores/aiDelegations';
import { useDashboardStore } from '@/stores/dashboard';
import { useFocusTimerStore } from '@/stores/focusTimer';
import { useThemeStore } from '@/stores/theme';

const SIDEBAR_STORAGE_KEY = 'daily-cockpit-sidebar-collapsed';

function loadSavedCollapsed(): boolean | null {
  if (typeof window === 'undefined') return null;
  const saved = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
  if (saved === 'true') return true;
  if (saved === 'false') return false;
  return null;
}

const route = useRoute();
const router = useRouter();
const message = useMessage();
const themeStore = useThemeStore();
const focusStore = useFocusTimerStore();
const dashboardStore = useDashboardStore();
const aiStore = useAiDelegationsStore();

const savedCollapsed = ref<boolean | null>(loadSavedCollapsed());
const isMediumViewport = ref(false);
let mediumMediaQuery: MediaQueryList | null = null;

const collapsed = computed(() =>
  savedCollapsed.value !== null ? savedCollapsed.value : isMediumViewport.value,
);

const mobileNavOpen = ref(false);
const paletteOpen = ref(false);
const backupOpen = ref(false);
const featureRequestOpen = ref(false);
const quickTaskOpen = ref(false);
const quickEventOpen = ref(false);
const quickAiDelegateOpen = ref(false);

const aiAttentionCount = computed(() => {
  const s = dashboardStore.data?.ai_delegations_summary;
  if (s) return s.needs_user + s.pending_acceptance;
  return aiStore.counts.needs_user + aiStore.counts.pending_acceptance;
});

const navItems = [
  { to: '/', label: '今日工作台', icon: LayoutDashboard },
  { to: '/insights', label: '洞察', icon: LineChart },
  { to: '/tasks', label: '任务与习惯', icon: CheckSquare },
  { to: '/ai-tasks', label: 'AI 任务中心', icon: Bot },
  { to: '/calendar', label: '日程时间线', icon: Calendar },
  { to: '/notes', label: '闪念与便签', icon: FileText },
  { to: '/links', label: '高频导航', icon: Compass },
];

function isActive(path: string): boolean {
  return path === '/' ? route.path === '/' : route.path.startsWith(path);
}

function toggleSidebar(): void {
  const next = !collapsed.value;
  savedCollapsed.value = next;
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
  }
}

function handleMediumMediaChange(ev?: MediaQueryListEvent): void {
  isMediumViewport.value = ev ? ev.matches : Boolean(mediumMediaQuery?.matches);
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

watch(
  () => aiStore.newResultNotice,
  (notice) => {
    if (!notice) return;
    if (notice.status === 'pending_acceptance') {
      message.success(`AI 已交付「${notice.title}」，请在 AI 任务中心验收`);
    } else if (notice.status === 'needs_user') {
      message.warning(`AI 委派「${notice.title}」需要您处理`);
    }
    aiStore.clearNewResultNotice();
  },
);

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown);
  aiStore.startPolling();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediumMediaQuery = window.matchMedia('(max-width: 1180px)');
    handleMediumMediaChange();
    mediumMediaQuery.addEventListener('change', handleMediumMediaChange);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
  aiStore.stopPolling();
  mediumMediaQuery?.removeEventListener('change', handleMediumMediaChange);
});
</script>

<template>
  <div class="app-shell" :class="{ collapsed }">
    <GlobalPointerGlow />
    <a href="#main-content" class="skip-link">跳转到主内容</a>

    <!-- Desktop Sidebar / Icon Rail -->
    <aside class="sidebar" aria-label="工作台侧边栏">
      <div class="sidebar-top">
        <NTooltip trigger="hover" placement="right" :disabled="!collapsed">
          <template #trigger>
            <RouterLink to="/" class="brand" aria-label="Daily Cockpit 首页">
              <span class="brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <rect x="3" y="3" width="7.5" height="10" rx="2" fill="currentColor" />
                  <rect x="13.5" y="3" width="7.5" height="6" rx="2" fill="var(--brand-accent)" />
                  <rect x="13.5" y="11.5" width="7.5" height="9.5" rx="2" fill="currentColor" opacity="0.88" />
                  <rect x="3" y="15.5" width="7.5" height="5.5" rx="2" fill="var(--brand-accent)" opacity="0.8" />
                </svg>
              </span>
              <span v-if="!collapsed" class="brand-text">
                <span class="brand-name">Daily Cockpit</span>
                <span class="brand-sub">高密效率驾驶舱</span>
              </span>
            </RouterLink>
          </template>
          Daily Cockpit · 今日工作台
        </NTooltip>

        <NTooltip trigger="hover" placement="right">
          <template #trigger>
            <button
              type="button"
              class="collapse-btn"
              :aria-expanded="!collapsed"
              :aria-label="collapsed ? '展开侧边栏' : '收起为图标轨'"
              @click="toggleSidebar"
            >
              <PanelLeftOpen v-if="collapsed" :size="15" aria-hidden="true" />
              <PanelLeftClose v-else :size="15" aria-hidden="true" />
            </button>
          </template>
          {{ collapsed ? '展开侧边栏' : '收起为图标轨' }}
        </NTooltip>
      </div>

      <NTooltip trigger="hover" placement="right" :disabled="!collapsed">
        <template #trigger>
          <button
            type="button"
            class="sidebar-search"
            aria-label="快速搜索或指令 (Ctrl+K)"
            @click="paletteOpen = true"
          >
            <Search :size="15" aria-hidden="true" />
            <template v-if="!collapsed">
              <span class="search-placeholder">快速搜索或指令…</span>
              <span class="kbd-hint">Ctrl K</span>
            </template>
          </button>
        </template>
        全局搜索与命令面板 (Ctrl+K)
      </NTooltip>

      <div v-if="collapsed" class="rail-divider" aria-hidden="true" />

      <nav class="nav-list" aria-label="主导航">
        <NTooltip
          v-for="item in navItems"
          :key="item.to"
          trigger="hover"
          placement="right"
          :disabled="!collapsed"
        >
          <template #trigger>
            <RouterLink
              :to="item.to"
              class="nav-item"
              :class="{ active: isActive(item.to) }"
              :aria-current="isActive(item.to) ? 'page' : undefined"
            >
              <component :is="item.icon" :size="17" class="nav-icon" aria-hidden="true" />
              <span class="nav-label" :class="{ 'sr-only': collapsed }">{{ item.label }}</span>
              <span
                v-if="item.to === '/ai-tasks' && aiAttentionCount > 0"
                class="nav-badge tabular-nums"
                :class="{ 'is-dot': collapsed }"
                :aria-label="`${aiAttentionCount} 项 AI 任务待处理或待验收`"
              >
                {{ collapsed ? '' : aiAttentionCount }}
              </span>
            </RouterLink>
          </template>
          {{ item.label }}
        </NTooltip>
      </nav>

      <div class="sidebar-bottom">
        <NTooltip
          v-if="focusStore.isRunning"
          trigger="hover"
          placement="right"
          :disabled="!collapsed"
        >
          <template #trigger>
            <RouterLink
              to="/"
              class="running-timer-pill"
              :aria-label="`${focusStore.mode === 'focus' ? '专注中' : '休息中'} ${focusStore.formattedRemaining}`"
            >
              <span class="running-pulse" aria-hidden="true" />
              <Timer v-if="!collapsed" :size="14" aria-hidden="true" />
              <span class="tabular-nums timer-pill-text">
                {{
                  collapsed
                    ? focusStore.formattedRemaining
                    : `${focusStore.mode === 'focus' ? '专注中' : '休息中'} · ${focusStore.formattedRemaining}`
                }}
              </span>
            </RouterLink>
          </template>
          {{ focusStore.mode === 'focus' ? '专注进行中' : '休息倒计时' }} · {{ focusStore.formattedRemaining }}
        </NTooltip>

        <div class="utility-row">
          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button
                type="button"
                class="utility-btn utility-btn-accent"
                aria-label="提需求"
                @click="featureRequestOpen = true"
              >
                <MessageSquarePlus :size="16" aria-hidden="true" />
                <span :class="{ 'sr-only': collapsed }">提需求</span>
              </button>
            </template>
            提交想法或问题，自动创建工单并领取处理
          </NTooltip>

          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button
                type="button"
                class="utility-btn"
                :aria-label="themeStore.isCompact ? '切换为舒适视图密度' : '切换为紧凑视图密度'"
                @click="themeStore.toggleDensity()"
              >
                <StretchHorizontal v-if="themeStore.isCompact" :size="16" aria-hidden="true" />
                <Rows3 v-else :size="16" aria-hidden="true" />
                <span :class="{ 'sr-only': collapsed }">
                  {{ themeStore.isCompact ? '紧凑视图' : '舒适视图' }}
                </span>
              </button>
            </template>
            {{ themeStore.isCompact ? '当前紧凑模式 · 点击切换舒适视图' : '当前舒适模式 · 点击切换紧凑视图' }}
          </NTooltip>

          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button
                type="button"
                class="utility-btn"
                :aria-label="themeStore.isDark ? '切换为浅色模式' : '切换为深色模式'"
                @click="themeStore.toggle()"
              >
                <Sun v-if="themeStore.isDark" :size="16" aria-hidden="true" />
                <Moon v-else :size="16" aria-hidden="true" />
                <span :class="{ 'sr-only': collapsed }">
                  {{ themeStore.isDark ? '浅色模式' : '深色模式' }}
                </span>
              </button>
            </template>
            切换浅色 / 深色主题
          </NTooltip>

          <NTooltip trigger="hover" placement="right">
            <template #trigger>
              <button
                type="button"
                class="utility-btn"
                aria-label="备份与恢复"
                @click="backupOpen = true"
              >
                <DatabaseBackup :size="16" aria-hidden="true" />
                <span :class="{ 'sr-only': collapsed }">备份与恢复</span>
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
        <NButton quaternary size="small" aria-label="打开导航菜单" @click="mobileNavOpen = true">
          <template #icon><Menu :size="18" aria-hidden="true" /></template>
        </NButton>
        <span class="mobile-title">Daily Cockpit</span>
      </div>
      <div class="mobile-right">
        <NButton
          quaternary
          size="small"
          aria-label="提需求"
          @click="featureRequestOpen = true"
        >
          <template #icon><MessageSquarePlus :size="16" aria-hidden="true" /></template>
        </NButton>
        <NButton quaternary size="small" aria-label="全局搜索" @click="paletteOpen = true">
          <template #icon><Search :size="16" aria-hidden="true" /></template>
        </NButton>
        <NButton
          quaternary
          size="small"
          :aria-label="themeStore.isDark ? '切换为浅色模式' : '切换为深色模式'"
          @click="themeStore.toggle()"
        >
          <template #icon>
            <Sun v-if="themeStore.isDark" :size="16" aria-hidden="true" />
            <Moon v-else :size="16" aria-hidden="true" />
          </template>
        </NButton>
      </div>
    </header>

    <NDrawer v-model:show="mobileNavOpen" placement="left" :width="252">
      <NDrawerContent title="Daily Cockpit" closable>
        <div class="mobile-nav-list">
          <RouterLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            :class="{ active: isActive(item.to) }"
            :aria-current="isActive(item.to) ? 'page' : undefined"
            @click="mobileNavOpen = false"
          >
            <component :is="item.icon" :size="16" aria-hidden="true" />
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
            <MessageSquarePlus :size="15" aria-hidden="true" />
            <span>提需求</span>
          </button>
          <button
            type="button"
            class="utility-btn"
            @click="themeStore.toggleDensity()"
          >
            <StretchHorizontal v-if="themeStore.isCompact" :size="15" aria-hidden="true" />
            <Rows3 v-else :size="15" aria-hidden="true" />
            <span>界面密度：{{ themeStore.isCompact ? '紧凑' : '舒适' }}</span>
          </button>
          <button
            type="button"
            class="utility-btn"
            @click="
              mobileNavOpen = false;
              backupOpen = true;
            "
          >
            <DatabaseBackup :size="15" aria-hidden="true" />
            <span>备份与恢复</span>
          </button>
        </div>
      </NDrawerContent>
    </NDrawer>

    <main id="main-content" tabindex="-1" class="main-stage">
      <RouterView />
    </main>

    <CommandPalette
      v-model:show="paletteOpen"
      @quick-new-task="quickTaskOpen = true"
      @quick-new-note="handleQuickNote"
      @quick-new-event="quickEventOpen = true"
      @quick-feature-request="featureRequestOpen = true"
      @quick-ai-delegate="quickAiDelegateOpen = true"
    />
    <AiDelegateModal v-model:show="quickAiDelegateOpen" @created="handleQuickSaved" />
    <FeatureRequestDrawer v-model:show="featureRequestOpen" />
    <DataBackupModal v-model:show="backupOpen" />
    <TaskModal v-model:show="quickTaskOpen" @saved="handleQuickSaved" />
    <EventModal v-model:show="quickEventOpen" @saved="handleQuickSaved" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  min-height: 100dvh;
  background: var(--bg-canvas);
}

.sidebar {
  position: sticky;
  top: 0;
  height: 100dvh;
  width: var(--sidebar-width);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  padding: 14px 12px;
  background: var(--bg-surface);
  border-right: 1px solid var(--border-subtle);
  transition: width 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  z-index: 10;
}

.app-shell.collapsed .sidebar {
  width: var(--sidebar-collapsed);
  padding: 14px 10px;
  align-items: center;
}

.sidebar-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.app-shell.collapsed .sidebar-top {
  flex-direction: column;
  gap: 8px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  border-radius: var(--radius-md);
}

.brand-mark {
  --brand-accent: #2dd4bf;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #0f172a;
  color: #f8fafc;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: var(--shadow-xs);
}

:global(:root[data-theme='dark']) .brand-mark {
  background: #1e293b;
  border: 1px solid var(--border-strong);
}

.brand-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-name {
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  line-height: 1.2;
}

.brand-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.collapse-btn {
  min-width: 32px;
  min-height: 32px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease,
    border-color 0.14s ease;
}

.collapse-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.collapse-btn:active {
  transform: scale(0.95);
}

.app-shell.collapsed .collapse-btn {
  width: 40px;
  height: 32px;
}

.sidebar-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 7px 10px;
  margin-bottom: 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 12.5px;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    color 0.14s ease,
    background-color 0.14s ease;
}

.sidebar-search:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
  color: var(--text-primary);
}

.app-shell.collapsed .sidebar-search {
  width: 42px;
  height: 38px;
  justify-content: center;
  padding: 0;
  margin-bottom: 10px;
}

.search-placeholder {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-divider {
  width: 24px;
  height: 1px;
  background: var(--border-subtle);
  margin-bottom: 10px;
}

.nav-list {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
  flex: 1;
}

.app-shell.collapsed .nav-list {
  align-items: center;
  gap: 5px;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 500;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.app-shell.collapsed .nav-item {
  width: 42px;
  height: 42px;
  min-height: 42px;
  justify-content: center;
  padding: 0;
}

.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.nav-item.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.nav-item.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}

.app-shell.collapsed .nav-item.active::before {
  left: -11px;
}

.nav-icon {
  flex-shrink: 0;
}

.nav-badge {
  margin-left: auto;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--warning);
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.nav-badge.is-dot {
  position: absolute;
  top: 7px;
  right: 7px;
  margin-left: 0;
  min-width: 7px;
  width: 7px;
  height: 7px;
  padding: 0;
}

.sidebar-bottom {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.app-shell.collapsed .sidebar-bottom {
  align-items: center;
}

.running-timer-pill {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
}

.app-shell.collapsed .running-timer-pill {
  width: 44px;
  padding: 5px 2px;
  flex-direction: column;
  gap: 2px;
}

.timer-pill-text {
  font-family: var(--font-mono);
  font-size: 11px;
}

.running-pulse {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
  flex-shrink: 0;
}

.utility-row {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
}

.app-shell.collapsed .utility-row {
  align-items: center;
  gap: 4px;
}

.utility-btn {
  width: 100%;
  min-height: 36px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.app-shell.collapsed .utility-btn {
  width: 40px;
  height: 38px;
  min-height: 38px;
  justify-content: center;
  padding: 0;
}

.utility-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.utility-btn:active {
  transform: scale(0.97);
}

.utility-btn-accent {
  color: var(--accent);
  font-weight: 600;
}

.utility-btn-accent:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.main-stage {
  flex: 1;
  min-width: 0;
  outline: none;
}

.mobile-topbar {
  display: none;
}

.mobile-nav-list {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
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
    font-weight: 700;
    letter-spacing: -0.02em;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sidebar,
  .collapse-btn,
  .utility-btn {
    transition: none;
  }
}
</style>
