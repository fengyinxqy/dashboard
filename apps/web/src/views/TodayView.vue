<script setup lang="ts">
import type { Event, HabitWithStats, Link, Task } from '@dashboard/shared';
import {
  ArrowUpRight,
  CalendarClock,
  CalendarPlus,
  Check,
  CheckCircle2,
  Circle,
  Compass,
  ExternalLink,
  Flame,
  Hourglass,
  LayoutGrid,
  ListTodo,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Timer,
} from 'lucide-vue-next';
import type { InputInst } from 'naive-ui';
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NSkeleton,
  NTag,
  NTooltip,
  useMessage,
} from 'naive-ui';
import { type ComponentPublicInstance, computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '@/api/endpoints';
import CountdownModal from '@/components/CountdownModal.vue';
import DayTimelineCard from '@/components/DayTimelineCard.vue';
import EventModal from '@/components/EventModal.vue';
import FocusTimerCard from '@/components/FocusTimerCard.vue';
import HabitModal from '@/components/HabitModal.vue';
import LinkModal from '@/components/LinkModal.vue';
import TaskModal from '@/components/TaskModal.vue';
import TodayWidgetFrame from '@/components/TodayWidgetFrame.vue';
import { useTodayGridInteraction } from '@/composables/useTodayGridInteraction';
import { useDashboardStore } from '@/stores/dashboard';
import { useTodayLayoutStore } from '@/stores/todayLayout';
import {
  formatChineseDateFull,
  formatLocalDate,
  formatRelativeTime,
  formatShortDate,
  getGreeting,
  isPastDate,
} from '@/utils/date';
import { extractNotePreview } from '@/utils/markdown';
import {
  computeWidgetWeightPercent,
  TODAY_GRID_COLS,
  TODAY_GRID_GAP,
  TODAY_GRID_ROW_HEIGHT,
  TODAY_WIDGET_CONSTRAINTS,
  type TodayWidgetId,
} from '@/utils/todayLayout';

const dashboard = useDashboardStore();
const layoutStore = useTodayLayoutStore();
const router = useRouter();
const message = useMessage();

// Layout grid interaction & responsive state
const bentoGridRef = ref<HTMLElement | null>(null);
const isCompactViewport = ref(false);
const layoutAnnouncement = ref('');
let announceTimer: number | null = null;
let compactMediaQuery: MediaQueryList | null = null;

function announceLayout(text: string): void {
  layoutAnnouncement.value = '';
  if (announceTimer !== null) {
    window.clearTimeout(announceTimer);
  }
  announceTimer = window.setTimeout(() => {
    layoutAnnouncement.value = text;
    announceTimer = null;
  }, 60);
}

const {
  displayItems,
  activeId,
  interactionMode,
  activePlaceholder,
  activeDragTransform,
  activeGridRows,
  limitState,
  startDrag,
  startResize,
  cancelInteraction,
} = useTodayGridInteraction({
  gridRef: bentoGridRef,
  items: computed(() => layoutStore.items),
  onCommit: (nextItems) => {
    layoutStore.commitLayout(nextItems);
  },
  onAnnounce: announceLayout,
});

const showGridGuides = computed(
  () => !isCompactViewport.value && (layoutStore.editMode || interactionMode.value !== 'idle'),
);

const bentoGridStyle = computed<Record<string, string>>(() => {
  if (isCompactViewport.value) {
    return {} as Record<string, string>;
  }
  return {
    '--today-grid-cols': String(TODAY_GRID_COLS),
    '--today-row-height': `${TODAY_GRID_ROW_HEIGHT}px`,
    '--today-grid-gap': `${TODAY_GRID_GAP}px`,
    gridTemplateRows: `repeat(${activeGridRows.value}, ${TODAY_GRID_ROW_HEIGHT}px)`,
  };
});

function handleCompactMediaChange(ev?: MediaQueryListEvent): void {
  const matches = ev ? ev.matches : Boolean(compactMediaQuery?.matches);
  isCompactViewport.value = matches;
  if (matches) {
    cancelInteraction();
    if (layoutStore.editMode) {
      layoutStore.setEditMode(false);
    }
  }
}

function handleToggleEditMode(): void {
  if (isCompactViewport.value) {
    message.info('当前屏幕较窄，请在桌面端宽屏下拖拽调整 12 列网格布局');
    return;
  }
  layoutStore.toggleEditMode();
  if (!layoutStore.editMode) {
    cancelInteraction();
  }
}

function handleResetLayout(): void {
  cancelInteraction();
  layoutStore.resetLayout();
  message.success('已恢复默认工作台布局');
  announceLayout('已恢复默认工作台布局');
}

async function restoreWidgetHandleFocus(id: TodayWidgetId): Promise<void> {
  await nextTick();
  const card = bentoGridRef.value?.querySelector<HTMLElement>(`[data-widget-id="${id}"]`);
  card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const handle = card?.querySelector<HTMLButtonElement>('.drag-handle');
  handle?.focus({ preventScroll: true });
}

function handleKeyboardNudge(id: TodayWidgetId, dx: number, dy: number): void {
  layoutStore.nudgeWidget(id, dx, dy);
  const updated = layoutStore.getItem(id);
  if (updated) {
    const title = TODAY_WIDGET_CONSTRAINTS[id].title;
    announceLayout(`已移动「${title}」至第 ${updated.y + 1} 行、第 ${updated.x + 1} 列`);
  }
  void restoreWidgetHandleFocus(id);
}

function handleKeyboardResize(id: TodayWidgetId, dw: number, dh: number): void {
  const result = layoutStore.resizeWidgetByDelta(id, dw, dh);
  const updated = layoutStore.getItem(id);
  if (updated && result) {
    const c = TODAY_WIDGET_CONSTRAINTS[id];
    const pct = computeWidgetWeightPercent(updated.w);
    if (result.limits.hitMinW) {
      announceLayout(`「${c.title}」已达最小宽度 ${c.minW}/${TODAY_GRID_COLS}`);
    } else if (result.limits.hitMinH) {
      announceLayout(`「${c.title}」已达最小高度 ${c.minH} 行`);
    } else {
      announceLayout(
        `已调整「${c.title}」大小为 ${updated.w}/${TODAY_GRID_COLS} (${pct}%) 宽、${updated.h} 行高`,
      );
    }
  }
  void restoreWidgetHandleFocus(id);
}

// Quick inputs
const quickTaskBarRef = ref<HTMLElement | null>(null);
const quickTaskInputRef = ref<InputInst | null>(null);

function setQuickTaskBarRef(el: Element | ComponentPublicInstance | null): void {
  quickTaskBarRef.value = el instanceof HTMLElement ? el : null;
}

function setQuickTaskInputRef(el: Element | ComponentPublicInstance | null): void {
  quickTaskInputRef.value = el ? (el as unknown as InputInst) : null;
}
const quickTaskTitle = ref('');
const quickTaskFocus = ref(false);
const creatingTask = ref(false);

const quickNoteText = ref('');
const savingNote = ref(false);
const showCompleted = ref(false);
const selectedLinkGroup = ref<string>('__all__');

// Modals state
const taskModalOpen = ref(false);
const editingTask = ref<Task | null>(null);
const defaultTaskFocus = ref(false);

const eventModalOpen = ref(false);
const editingEvent = ref<Event | null>(null);
const defaultEventStart = ref('09:00');
const defaultEventEnd = ref('10:00');

const countdownModalOpen = ref(false);
const habitModalOpen = ref(false);
const linkModalOpen = ref(false);
const editingLink = ref<Link | null>(null);

const todayStr = computed(() => dashboard.data?.date ?? formatLocalDate());
const isPastToday = computed(() => isPastDate(todayStr.value));
const greeting = computed(() => getGreeting());
const fullDateLabel = computed(() => formatChineseDateFull(todayStr.value));

const topFocusTasks = computed(() => (dashboard.data?.focus_tasks ?? []).slice(0, 3));

const allGroupsFlat = computed(() => dashboard.data?.link_groups ?? []);

const linkTabs = computed(() => {
  const tabs: Array<{ id: string; name: string; count: number }> = [];
  const totalCount =
    allGroupsFlat.value.reduce((sum, g) => sum + g.links.length, 0) +
    (dashboard.data?.ungrouped_links.length ?? 0);
  tabs.push({ id: '__all__', name: '全部', count: totalCount });
  for (const g of allGroupsFlat.value) {
    tabs.push({ id: g.id, name: g.name, count: g.links.length });
  }
  if ((dashboard.data?.ungrouped_links.length ?? 0) > 0) {
    tabs.push({
      id: '__ungrouped__',
      name: '未分组',
      count: dashboard.data?.ungrouped_links.length ?? 0,
    });
  }
  return tabs;
});

const visibleLinks = computed<Link[]>(() => {
  if (!dashboard.data) return [];
  if (selectedLinkGroup.value === '__all__') {
    return [
      ...dashboard.data.link_groups.flatMap((g) => g.links),
      ...dashboard.data.ungrouped_links,
    ];
  }
  if (selectedLinkGroup.value === '__ungrouped__') {
    return dashboard.data.ungrouped_links;
  }
  return dashboard.data.link_groups.find((g) => g.id === selectedLinkGroup.value)?.links ?? [];
});

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function countdownLabel(days: number): string {
  if (days === 0) return '就是今天';
  if (days > 0) return `还有 ${days} 天`;
  return `已过 ${Math.abs(days)} 天`;
}

async function refresh(): Promise<void> {
  await dashboard.fetchToday({ silent: true });
}

function restoreQuickTaskFocus(): void {
  const activeEl = document.activeElement;
  const shouldRestore =
    !activeEl ||
    activeEl === document.body ||
    activeEl === document.documentElement ||
    Boolean(quickTaskBarRef.value?.contains(activeEl));
  if (shouldRestore) {
    quickTaskInputRef.value?.focus();
  }
}

function handleQuickTaskEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if (!(e.target instanceof HTMLInputElement)) return;
  e.preventDefault();
  void handleQuickAddTask();
}

async function handleQuickAddTask(): Promise<void> {
  const title = quickTaskTitle.value.trim();
  if (!title || creatingTask.value) return;
  creatingTask.value = true;
  try {
    await api.createTask({
      title,
      due_date: todayStr.value,
      is_today_focus: quickTaskFocus.value,
      priority: quickTaskFocus.value ? 'high' : 'medium',
    });
    quickTaskTitle.value = '';
    quickTaskFocus.value = false;
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '添加任务失败');
  } finally {
    creatingTask.value = false;
    await nextTick();
    restoreQuickTaskFocus();
  }
}

async function toggleTaskStatus(task: Task): Promise<void> {
  const nextStatus = task.status === 'done' ? 'todo' : 'done';
  try {
    await api.updateTask(task.id, { status: nextStatus });
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新任务状态失败');
  }
}

async function toggleTaskFocus(task: Task): Promise<void> {
  try {
    await api.updateTask(task.id, { is_today_focus: !task.is_today_focus });
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新焦点状态失败');
  }
}

async function toggleHabitToday(habit: HabitWithStats): Promise<void> {
  try {
    if (habit.checked_today) {
      await api.uncheckinHabit(habit.id, todayStr.value);
    } else {
      await api.checkinHabit(habit.id, todayStr.value);
    }
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打卡操作失败');
  }
}

async function handleQuickCapture(): Promise<void> {
  const content = quickNoteText.value.trim();
  if (!content || savingNote.value) return;
  savingNote.value = true;
  try {
    await api.createNote({ content });
    quickNoteText.value = '';
    message.success('已存入闪念收集箱');
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存闪念失败');
  } finally {
    savingNote.value = false;
  }
}

function handleNoteKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void handleQuickCapture();
  }
}

async function handleConvertNote(noteId: string): Promise<void> {
  try {
    await api.convertNoteToTask(noteId, { due_date: todayStr.value });
    message.success('已转为今日待办任务');
    await refresh();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '转为任务失败');
  }
}

function openCreateTask(focus = false): void {
  editingTask.value = null;
  defaultTaskFocus.value = focus;
  taskModalOpen.value = true;
}

function openEditTask(task: Task): void {
  editingTask.value = task;
  defaultTaskFocus.value = task.is_today_focus;
  taskModalOpen.value = true;
}

function openCreateEventAt(start: string, end: string): void {
  editingEvent.value = null;
  defaultEventStart.value = start;
  defaultEventEnd.value = end;
  eventModalOpen.value = true;
}

function openEditEvent(ev: Event): void {
  editingEvent.value = ev;
  eventModalOpen.value = true;
}

function openCreateLink(): void {
  editingLink.value = null;
  linkModalOpen.value = true;
}

function openEditLink(link: Link): void {
  editingLink.value = link;
  linkModalOpen.value = true;
}

onMounted(() => {
  void dashboard.fetchToday();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    compactMediaQuery = window.matchMedia('(max-width: 1024px)');
    handleCompactMediaChange();
    compactMediaQuery.addEventListener('change', handleCompactMediaChange);
  }
});

onUnmounted(() => {
  compactMediaQuery?.removeEventListener('change', handleCompactMediaChange);
  if (announceTimer !== null) {
    window.clearTimeout(announceTimer);
    announceTimer = null;
  }
});
</script>

<template>
  <div class="page-container">
    <!-- Loading Skeleton -->
    <div v-if="dashboard.loading && !dashboard.data" class="skeleton-layout">
      <div class="surface-card" style="padding: 18px 20px">
        <NSkeleton text :repeat="2" />
      </div>
      <div class="bento-grid">
        <div class="bento-col">
          <div class="surface-card" style="padding: 20px"><NSkeleton text :repeat="6" /></div>
          <div class="surface-card" style="padding: 20px"><NSkeleton text :repeat="4" /></div>
        </div>
        <div class="bento-col">
          <div class="surface-card" style="padding: 20px"><NSkeleton text :repeat="4" /></div>
          <div class="surface-card" style="padding: 20px"><NSkeleton text :repeat="5" /></div>
        </div>
      </div>
    </div>

    <!-- Error State -->
    <NAlert
      v-else-if="dashboard.error && !dashboard.data"
      type="error"
      title="无法连接到本地工作台服务"
    >
      <div style="margin-bottom: 10px">{{ dashboard.error }}</div>
      <NButton size="small" @click="dashboard.fetchToday()">
        <template #icon><RefreshCw :size="14" /></template>
        重试连接
      </NButton>
    </NAlert>

    <!-- Main Daily Cockpit -->
    <template v-else-if="dashboard.data">
      <!-- Top Status Strip -->
      <header class="surface-card top-strip">
        <div class="strip-head">
          <div>
            <div class="date-row">
              <h1 class="greeting-title">{{ greeting }}</h1>
              <span class="date-label">{{ fullDateLabel }}</span>
            </div>
            <div class="metrics-row tabular-nums">
              <span>待办 {{ dashboard.data.today_tasks.length }}</span>
              <span class="dot-sep">·</span>
              <span>今日已完成 {{ dashboard.data.today_completed.length }}</span>
              <span class="dot-sep">·</span>
              <span>
                专注 {{ dashboard.data.focus_summary.completed_sessions }} 次 ({{
                  dashboard.data.focus_summary.focus_minutes
                }}m)
              </span>
            </div>
          </div>

          <div class="strip-actions">
            <NTooltip v-if="!isCompactViewport" trigger="hover">
              <template #trigger>
                <NButton
                  size="small"
                  :type="layoutStore.editMode ? 'primary' : 'default'"
                  :secondary="layoutStore.editMode"
                  :quaternary="!layoutStore.editMode"
                  @click="handleToggleEditMode"
                >
                  <template #icon>
                    <Check v-if="layoutStore.editMode" :size="14" />
                    <LayoutGrid v-else :size="14" />
                  </template>
                  {{ layoutStore.editMode ? '完成布局' : '调整布局' }}
                </NButton>
              </template>
              {{
                layoutStore.editMode
                  ? '退出网格参考线视图（更改已自动保存）'
                  : '显示 12 列网格参考线并微调各模块位置与宽高占比'
              }}
            </NTooltip>
            <NButton
              v-if="!isCompactViewport && (layoutStore.editMode || layoutStore.isCustomized)"
              size="small"
              quaternary
              :disabled="!layoutStore.isCustomized"
              @click="handleResetLayout"
            >
              <template #icon><RotateCcw :size="14" /></template>
              恢复默认
            </NButton>
            <NButton size="small" secondary @click="openCreateEventAt('09:00', '10:00')">
              <template #icon><CalendarPlus :size="14" /></template>
              排日程
            </NButton>
            <NButton size="small" type="primary" @click="openCreateTask(false)">
              <template #icon><Plus :size="14" /></template>
              新建任务
            </NButton>
          </div>
        </div>

        <div class="strip-pills-row">
          <!-- Top 3 Focus -->
          <div class="focus-group">
            <span class="strip-kicker">
              <Star :size="12" />
              今日焦点
            </span>
            <button
              v-for="task in topFocusTasks"
              :key="task.id"
              type="button"
              class="focus-pill"
              @click="toggleTaskStatus(task)"
              title="点击完成此焦点任务"
            >
              <Circle :size="13" class="focus-circle" />
              <span class="focus-pill-text">{{ task.title }}</span>
            </button>
            <button
              v-if="topFocusTasks.length < 3"
              type="button"
              class="pill-add"
              @click="openCreateTask(true)"
            >
              <Plus :size="12" />
              添加焦点
            </button>
          </div>

          <!-- Pinned Countdowns -->
          <div class="countdown-group">
            <RouterLink
              v-for="cd in dashboard.data.countdowns"
              :key="cd.id"
              to="/calendar"
              class="countdown-pill"
              :class="{ urgent: cd.days_remaining >= 0 && cd.days_remaining <= 3 }"
            >
              <Hourglass :size="12" />
              <span>{{ cd.title }}</span>
              <strong class="tabular-nums">{{ countdownLabel(cd.days_remaining) }}</strong>
            </RouterLink>
            <button
              type="button"
              class="pill-add"
              @click="countdownModalOpen = true"
            >
              <Plus :size="12" />
              倒计时
            </button>
          </div>
        </div>
      </header>

      <!-- Layout Edit Hint Bar -->
      <div v-if="layoutStore.editMode && !isCompactViewport" class="layout-edit-banner">
        <span>
          拖拽模块标题左侧手柄调整位置；拖拽左右/底部边缘或右下角调整宽高占比（12 列网格，自动防重叠与最小宽高约束，修改自动保存）。
        </span>
        <span class="layout-edit-kbd">按 Esc 取消当前拖拽</span>
      </div>

      <!-- 12-Col Draggable & Resizable Bento Grid -->
      <div
        ref="bentoGridRef"
        class="today-bento-grid"
        :class="{
          'is-edit-mode': layoutStore.editMode,
          'is-interacting': interactionMode !== 'idle',
          'is-compact-viewport': isCompactViewport,
        }"
        :style="bentoGridStyle"
      >
        <!-- 12-Column Visual Grid Guide -->
        <div v-if="showGridGuides" class="grid-guide-overlay" aria-hidden="true">
          <div v-for="col in TODAY_GRID_COLS" :key="col" class="grid-guide-col" />
        </div>

        <!-- Live Snapped Target Slot Placeholder -->
        <div
          v-if="activePlaceholder && !isCompactViewport"
          class="drop-placeholder"
          :style="{
            gridColumn: `${activePlaceholder.x + 1} / span ${activePlaceholder.w}`,
            gridRow: `${activePlaceholder.y + 1} / span ${activePlaceholder.h}`,
          }"
          aria-hidden="true"
        />

        <!-- Dynamic Widgets in Reading Order -->
        <TodayWidgetFrame
          v-for="widgetItem in displayItems"
          :key="widgetItem.id"
          :item="widgetItem"
          :edit-mode="layoutStore.editMode"
          :is-dragging="interactionMode === 'drag' && activeId === widgetItem.id"
          :is-resizing="interactionMode === 'resize' && activeId === widgetItem.id"
          :is-compact-viewport="isCompactViewport"
          :drag-transform="
            interactionMode === 'drag' && activeId === widgetItem.id ? activeDragTransform : ''
          "
          :limit-state="
            interactionMode === 'resize' && activeId === widgetItem.id ? limitState : null
          "
          @drag-start="startDrag"
          @resize-start="startResize"
          @keyboard-nudge="handleKeyboardNudge"
          @keyboard-resize="handleKeyboardResize"
          @keyboard-announce="announceLayout"
        >
          <template #title>
            <template v-if="widgetItem.id === 'tasks'">
              <ListTodo :size="15" />
              今日任务与习惯
            </template>
            <template v-else-if="widgetItem.id === 'links'">
              <Compass :size="15" />
              高频快捷导航
            </template>
            <template v-else-if="widgetItem.id === 'focus'">
              <Timer :size="15" />
              专注番茄钟
            </template>
            <template v-else-if="widgetItem.id === 'timeline'">
              <CalendarClock :size="15" />
              今日日程时间线
            </template>
            <template v-else-if="widgetItem.id === 'notes'">
              <Sparkles :size="15" />
              闪念收集箱
            </template>
          </template>

          <template #actions>
            <RouterLink v-if="widgetItem.id === 'tasks'" to="/tasks" class="more-link">
              全部任务 →
            </RouterLink>
            <div v-else-if="widgetItem.id === 'links'" class="header-right">
              <NButton size="tiny" quaternary @click="openCreateLink">
                <template #icon><Plus :size="13" /></template>
                添加
              </NButton>
              <RouterLink to="/links" class="more-link">管理 →</RouterLink>
            </div>
            <span
              v-else-if="widgetItem.id === 'focus'"
              class="section-meta tabular-nums focus-meta-text"
            >
              今日 {{ dashboard.data.focus_summary.completed_sessions }} 次 ·
              {{ dashboard.data.focus_summary.focus_minutes }} 分钟
            </span>
            <div v-else-if="widgetItem.id === 'timeline'" class="header-right">
              <NButton
                size="tiny"
                quaternary
                :disabled="isPastToday"
                @click="openCreateEventAt('09:00', '10:00')"
              >
                <template #icon><Plus :size="13" /></template>
                排期
              </NButton>
              <RouterLink to="/calendar" class="more-link">周视图 →</RouterLink>
            </div>
            <RouterLink v-else-if="widgetItem.id === 'notes'" to="/notes" class="more-link">
              全部便签 →
            </RouterLink>
          </template>

          <!-- Module: Today Tasks & Habits -->
          <template v-if="widgetItem.id === 'tasks'">
            <!-- Inline Quick Add -->
            <div :ref="setQuickTaskBarRef" class="quick-task-bar">
              <NInput
                :ref="setQuickTaskInputRef"
                v-model:value="quickTaskTitle"
                placeholder="输入任务标题，回车直接加入今日待办…"
                :readonly="creatingTask"
                @keydown.enter="handleQuickTaskEnter"
              >
                <template #suffix>
                  <NTooltip trigger="hover">
                    <template #trigger>
                      <button
                        type="button"
                        class="inline-star-btn"
                        :class="{ active: quickTaskFocus }"
                        @click="quickTaskFocus = !quickTaskFocus"
                      >
                        <Star :size="14" :fill="quickTaskFocus ? 'currentColor' : 'none'" />
                      </button>
                    </template>
                    {{ quickTaskFocus ? '取消设为今日焦点' : '同时设为今日焦点' }}
                  </NTooltip>
                </template>
              </NInput>
              <NButton
                type="primary"
                secondary
                :loading="creatingTask"
                :disabled="!quickTaskTitle.trim()"
                @click="handleQuickAddTask"
              >
                添加
              </NButton>
            </div>

            <!-- Active Today Tasks -->
            <div v-if="dashboard.data.today_tasks.length > 0" class="task-list">
              <div
                v-for="task in dashboard.data.today_tasks"
                :key="task.id"
                class="task-row"
              >
                <button
                  type="button"
                  class="task-check"
                  title="标记完成"
                  @click="toggleTaskStatus(task)"
                >
                  <Circle :size="16" />
                </button>

                <button type="button" class="task-body" @click="openEditTask(task)">
                  <span class="task-title">{{ task.title }}</span>
                  <span class="task-meta">
                    <span
                      class="priority-dot"
                      :class="`p-${task.priority}`"
                      :title="`优先级：${task.priority}`"
                    />
                    <span
                      v-if="task.due_date"
                      class="due-text tabular-nums"
                      :class="{ overdue: task.due_date < todayStr }"
                    >
                      {{ task.due_date === todayStr ? '今天' : formatShortDate(task.due_date) }}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  class="row-action-btn"
                  :class="{ starred: task.is_today_focus }"
                  :title="task.is_today_focus ? '移出今日焦点' : '设为今日焦点'"
                  @click="toggleTaskFocus(task)"
                >
                  <Star :size="14" :fill="task.is_today_focus ? 'currentColor' : 'none'" />
                </button>
              </div>
            </div>

            <div v-else class="compact-empty">
              <NEmpty size="small" description="今日待办已清空，保持节奏或添加新任务" />
            </div>

            <!-- Completed Today Collapsible -->
            <div v-if="dashboard.data.today_completed.length > 0" class="completed-section">
              <button
                type="button"
                class="completed-toggle"
                @click="showCompleted = !showCompleted"
              >
                <CheckCircle2 :size="13" />
                今日已完成 {{ dashboard.data.today_completed.length }} 项
                <span>{{ showCompleted ? '收起' : '展开' }}</span>
              </button>
              <div v-if="showCompleted" class="completed-list">
                <div
                  v-for="task in dashboard.data.today_completed"
                  :key="task.id"
                  class="task-row done"
                >
                  <button
                    type="button"
                    class="task-check done"
                    title="恢复为待办"
                    @click="toggleTaskStatus(task)"
                  >
                    <CheckCircle2 :size="16" />
                  </button>
                  <span class="task-title done">{{ task.title }}</span>
                </div>
              </div>
            </div>

            <!-- Compact Habit Check-in Strip -->
            <div class="habits-strip">
              <div class="habits-strip-head">
                <span class="habits-label">
                  <Flame :size="13" />
                  今日习惯打卡
                </span>
                <button type="button" class="text-action" @click="habitModalOpen = true">
                  + 新增习惯
                </button>
              </div>
              <div v-if="dashboard.data.habits.length > 0" class="habit-pills">
                <button
                  v-for="habit in dashboard.data.habits"
                  :key="habit.id"
                  type="button"
                  class="habit-pill"
                  :class="{ checked: habit.checked_today }"
                  :style="{ '--habit-color': habit.color || '#059669' }"
                  @click="toggleHabitToday(habit)"
                >
                  <span class="habit-indicator">
                    <Check v-if="habit.checked_today" :size="11" />
                  </span>
                  <span class="habit-name">{{ habit.name }}</span>
                  <span v-if="habit.streak > 0" class="habit-streak tabular-nums">
                    {{ habit.streak }}天
                  </span>
                </button>
              </div>
              <div v-else class="habits-empty">
                还没有设置每日习惯，点击右上角「+ 新增习惯」开始记录连续打卡。
              </div>
            </div>
          </template>

          <!-- Module: Quick Links -->
          <template v-else-if="widgetItem.id === 'links'">
            <div v-if="linkTabs.length > 1" class="link-tabs">
              <button
                v-for="tab in linkTabs"
                :key="tab.id"
                type="button"
                class="link-tab"
                :class="{ active: selectedLinkGroup === tab.id }"
                @click="selectedLinkGroup = tab.id"
              >
                {{ tab.name }}
                <span class="tab-count tabular-nums">{{ tab.count }}</span>
              </button>
            </div>

            <div v-if="visibleLinks.length > 0" class="links-grid">
              <div v-for="link in visibleLinks" :key="link.id" class="link-tile">
                <a
                  :href="link.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="link-anchor"
                >
                  <span class="link-monogram">{{ link.title.slice(0, 1).toUpperCase() }}</span>
                  <span class="link-info">
                    <span class="link-name">{{ link.title }}</span>
                    <span class="link-host">{{ link.description || hostnameOf(link.url) }}</span>
                  </span>
                  <ExternalLink :size="12" class="link-ext" />
                </a>
                <button
                  type="button"
                  class="link-edit-btn"
                  title="编辑书签"
                  @click.stop="openEditLink(link)"
                >
                  <Pencil :size="12" />
                </button>
              </div>
            </div>

            <div v-else class="compact-empty">
              <NEmpty size="small" description="暂无常用导航入口">
                <template #extra>
                  <NButton size="tiny" secondary @click="openCreateLink">添加第一个书签</NButton>
                </template>
              </NEmpty>
            </div>
          </template>

          <!-- Module: Pomodoro Focus Timer -->
          <template v-else-if="widgetItem.id === 'focus'">
            <FocusTimerCard
              embedded
              :tasks="dashboard.data.today_tasks"
              :completed-sessions="dashboard.data.focus_summary.completed_sessions"
              :focus-minutes="dashboard.data.focus_summary.focus_minutes"
            />
          </template>

          <!-- Module: Today Timeline -->
          <template v-else-if="widgetItem.id === 'timeline'">
            <DayTimelineCard
              embedded
              :date="todayStr"
              :events="dashboard.data.events"
              @create-at="openCreateEventAt"
              @edit-event="openEditEvent"
            />
          </template>

          <!-- Module: Quick Capture Inbox -->
          <template v-else-if="widgetItem.id === 'notes'">
            <div class="capture-box">
              <NInput
                v-model:value="quickNoteText"
                type="textarea"
                :autosize="{ minRows: 2, maxRows: 5 }"
                placeholder="随时记录一个灵感、待跟进事项或 Markdown 片段…（Ctrl+Enter 保存）"
                @keydown="handleNoteKeydown"
              />
              <div class="capture-footer">
                <span class="capture-hint">支持 Markdown · Ctrl + Enter 速存</span>
                <NButton
                  size="small"
                  type="primary"
                  secondary
                  :loading="savingNote"
                  :disabled="!quickNoteText.trim()"
                  @click="handleQuickCapture"
                >
                  <template #icon><Send :size="13" /></template>
                  存入收集箱
                </NButton>
              </div>
            </div>

            <div v-if="dashboard.data.recent_notes.length > 0" class="recent-notes">
              <div
                v-for="note in dashboard.data.recent_notes"
                :key="note.id"
                class="note-mini"
              >
                <button
                  type="button"
                  class="note-mini-body"
                  @click="router.push({ path: '/notes', query: { id: note.id } })"
                >
                  <div class="note-mini-title">
                    {{ note.title || extractNotePreview(note.content, 42) }}
                  </div>
                  <div v-if="note.title" class="note-mini-preview">
                    {{ extractNotePreview(note.content, 68) }}
                  </div>
                  <div class="note-mini-meta">
                    <span>{{ formatRelativeTime(note.updated_at) }}</span>
                    <NTag
                      v-for="tag in note.tags.slice(0, 2)"
                      :key="tag"
                      size="tiny"
                      :bordered="false"
                    >
                      #{{ tag }}
                    </NTag>
                  </div>
                </button>
                <NTooltip trigger="hover">
                  <template #trigger>
                    <button
                      type="button"
                      class="note-convert-btn"
                      @click="handleConvertNote(note.id)"
                    >
                      <ArrowUpRight :size="14" />
                    </button>
                  </template>
                  一键转为今日任务
                </NTooltip>
              </div>
            </div>
            <div v-else class="habits-empty" style="margin-top: 10px">
              暂无闪念记录，先随手写下今天冒出来的想法吧。
            </div>
          </template>
        </TodayWidgetFrame>
      </div>

      <div class="sr-only" aria-live="polite">{{ layoutAnnouncement }}</div>
    </template>

    <!-- Modals -->
    <TaskModal
      v-model:show="taskModalOpen"
      :task="editingTask"
      :default-focus="defaultTaskFocus"
      :default-due-date="todayStr"
      @saved="refresh"
    />
    <EventModal
      v-model:show="eventModalOpen"
      :event="editingEvent"
      :default-date="todayStr"
      :default-start-time="defaultEventStart"
      :default-end-time="defaultEventEnd"
      @saved="refresh"
      @deleted="refresh"
    />
    <CountdownModal v-model:show="countdownModalOpen" @saved="refresh" />
    <HabitModal v-model:show="habitModalOpen" @saved="refresh" />
    <LinkModal
      v-model:show="linkModalOpen"
      :link="editingLink"
      :groups="allGroupsFlat"
      @saved="refresh"
    />
  </div>
</template>

<style scoped>
.skeleton-layout {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.top-strip {
  padding: 16px 20px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.date-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}

.greeting-title {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.date-label {
  font-size: 13px;
  color: var(--text-secondary);
}

.metrics-row {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
}

.dot-sep {
  opacity: 0.5;
}

.strip-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.strip-pills-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.focus-group,
.countdown-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.strip-kicker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  margin-right: 2px;
}

.focus-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.focus-pill:hover {
  background: var(--bg-active);
}

.focus-circle {
  color: var(--accent);
  flex-shrink: 0;
}

.focus-pill-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.countdown-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
}

.countdown-pill strong {
  color: var(--text-primary);
  font-weight: 600;
}

.countdown-pill.urgent {
  border-color: rgba(180, 83, 9, 0.3);
  background: var(--warning-soft);
  color: var(--warning);
}

.countdown-pill.urgent strong {
  color: var(--warning);
}

.pill-add {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px dashed var(--border-strong);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease;
}

.pill-add:hover {
  color: var(--text-primary);
  border-color: var(--text-secondary);
}

/* Bento Grid */
.bento-grid {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 16px;
  align-items: start;
}

.bento-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.layout-edit-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-primary);
  font-size: 12.5px;
}

.layout-edit-kbd {
  font-size: 11.5px;
  color: var(--accent);
  font-weight: 500;
}

.today-bento-grid {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--today-grid-cols, 12), minmax(0, 1fr));
  grid-auto-rows: var(--today-row-height, 48px);
  gap: var(--today-grid-gap, 16px);
  align-items: stretch;
}

.today-bento-grid.is-compact-viewport {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.grid-guide-overlay {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  display: grid;
  grid-template-columns: repeat(var(--today-grid-cols, 12), minmax(0, 1fr));
  gap: var(--today-grid-gap, 16px);
}

.grid-guide-col {
  height: 100%;
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--accent) 4%, transparent);
  border: 1px dashed color-mix(in srgb, var(--border-strong) 45%, transparent);
}

.drop-placeholder {
  z-index: 1;
  border-radius: var(--radius-lg);
  border: 1.5px dashed var(--accent);
  background: var(--accent-soft);
  pointer-events: none;
  transition: all 0.12s ease;
}

.today-bento-grid > :deep(.widget-frame) {
  z-index: 2;
}

.today-bento-grid > :deep(.widget-frame.is-resizing) {
  z-index: 25;
}

.today-bento-grid > :deep(.widget-frame.is-dragging) {
  z-index: 30;
}

.focus-meta-text {
  white-space: nowrap;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@container (max-width: 340px) {
  .links-grid {
    grid-template-columns: 1fr;
  }

  .focus-meta-text {
    display: none;
  }

  .capture-hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .drop-placeholder {
    transition: none;
  }
}

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.more-link {
  font-size: 12px;
  color: var(--text-muted);
  transition: color 0.14s ease;
}

.more-link:hover {
  color: var(--accent);
}

/* Tasks */
.quick-task-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.inline-star-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 2px;
}

.inline-star-btn.active {
  color: var(--warning);
}

.task-list {
  display: flex;
  flex-direction: column;
}

.task-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
  border-radius: 8px;
  transition: background-color 0.12s ease;
}

.task-row:hover {
  background: var(--bg-subtle);
}

.task-check {
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  padding: 2px;
  cursor: pointer;
  flex-shrink: 0;
}

.task-check:hover {
  color: var(--accent);
}

.task-check.done {
  color: var(--success);
}

.task-body {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}

.task-title {
  font-size: 13.5px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-title.done {
  color: var(--text-muted);
  text-decoration: line-through;
}

.task-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.priority-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
}

.priority-dot.p-high {
  background: var(--danger);
}
.priority-dot.p-medium {
  background: var(--warning);
}
.priority-dot.p-low {
  background: var(--border-strong);
}

.due-text {
  font-size: 12px;
  color: var(--text-muted);
}

.due-text.overdue {
  color: var(--danger);
  font-weight: 500;
}

.row-action-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 4px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  opacity: 0.45;
  transition: opacity 0.14s ease, color 0.14s ease;
}

.task-row:hover .row-action-btn,
.row-action-btn.starred {
  opacity: 1;
}

.row-action-btn.starred {
  color: var(--warning);
}

.completed-section {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.completed-toggle {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  padding: 2px 4px;
}

.completed-toggle:hover {
  color: var(--text-primary);
}

.completed-list {
  margin-top: 4px;
}

.compact-empty {
  padding: 18px 0;
}

/* Habits strip */
.habits-strip {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}

.habits-strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.habits-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.text-action {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  padding: 0;
}

.habit-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.habit-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.habit-pill:hover {
  border-color: var(--habit-color);
}

.habit-pill.checked {
  border-color: var(--habit-color);
  background: color-mix(in srgb, var(--habit-color) 13%, var(--bg-surface));
}

.habit-indicator {
  width: 15px;
  height: 15px;
  border-radius: 999px;
  border: 1.5px solid var(--habit-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
}

.habit-pill.checked .habit-indicator {
  background: var(--habit-color);
}

.habit-streak {
  font-size: 11px;
  color: var(--text-muted);
}

.habits-empty {
  font-size: 12.5px;
  color: var(--text-muted);
}

/* Quick Links */
.link-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.link-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.link-tab.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}

.tab-count {
  font-size: 11px;
  opacity: 0.7;
}

.links-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 8px;
}

.link-tile {
  position: relative;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.link-tile:hover {
  border-color: var(--border-strong);
  background: var(--bg-surface);
}

.link-anchor {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  min-width: 0;
}

.link-monogram {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.link-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.link-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.link-host {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.link-ext {
  color: var(--text-muted);
  opacity: 0;
  flex-shrink: 0;
  transition: opacity 0.14s ease;
}

.link-tile:hover .link-ext {
  opacity: 1;
}

.link-edit-btn {
  position: absolute;
  top: 5px;
  right: 5px;
  border: none;
  background: var(--bg-surface);
  color: var(--text-muted);
  width: 22px;
  height: 22px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s ease, color 0.14s ease;
}

.link-tile:hover .link-edit-btn {
  opacity: 1;
}

.link-edit-btn:hover {
  color: var(--accent);
}

/* Quick Capture */
.capture-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.capture-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.capture-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.recent-notes {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.note-mini {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.note-mini-body {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
}

.note-mini-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-mini-preview {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-mini-meta {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.note-convert-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.note-convert-btn:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

@media (max-width: 1024px) {
  .bento-grid {
    grid-template-columns: 1fr;
  }
}
</style>
