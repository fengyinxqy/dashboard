<script setup lang="ts">
import type { AiDelegation, Event, HabitWithStats, Task, TaskPriority } from '@dashboard/shared';
import {
  Archive,
  Bot,
  CalendarPlus,
  CalendarRange,
  Check,
  CheckCircle2,
  Circle,
  Flame,
  ListTodo,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-vue-next';
import type { InputInst } from 'naive-ui';
import {
  NButton,
  NEmpty,
  NInput,
  NPopconfirm,
  NSelect,
  NSkeleton,
  NSwitch,
  NTag,
  NTooltip,
  useMessage,
} from 'naive-ui';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@/api/endpoints';
import AiDelegateModal from '@/components/AiDelegateModal.vue';
import AiDelegationDetailDrawer from '@/components/AiDelegationDetailDrawer.vue';
import EventModal from '@/components/EventModal.vue';
import HabitModal from '@/components/HabitModal.vue';
import TaskModal from '@/components/TaskModal.vue';
import WeeklyPlanModal from '@/modules/goals/WeeklyPlanModal.vue';
import { getAiStatusMeta, useAiDelegationsStore } from '@/stores/aiDelegations';
import { formatLocalDate, formatShortDate, getRecentDates, getWeekdayLabel } from '@/utils/date';

const route = useRoute();
const message = useMessage();
const aiStore = useAiDelegationsStore();

const MOBILE_BREAKPOINT_QUERY = '(max-width: 767px)';
const isMobileViewport = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_BREAKPOINT_QUERY).matches
    : false,
);
let mobileMediaQuery: MediaQueryList | null = null;

function handleMobileMediaChange(ev?: MediaQueryListEvent): void {
  isMobileViewport.value = ev ? ev.matches : Boolean(mobileMediaQuery?.matches);
}

function scrollToSection(sectionId: string): void {
  const el = document.getElementById(sectionId);
  if (!el) return;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
}

// Tasks state
const scope = ref<'today' | 'todo' | 'done' | 'all'>('todo');
const priorityFilter = ref<TaskPriority | null>(null);
const focusOnly = ref(false);
const searchQuery = ref(typeof route.query.q === 'string' ? route.query.q : '');
const tasks = ref<Task[]>([]);
const tasksLoading = ref(false);
const quickTaskBarRef = ref<HTMLElement | null>(null);
const quickTaskInputRef = ref<InputInst | null>(null);
const quickTitle = ref('');
const addingTask = ref(false);

const taskModalOpen = ref(false);
const weeklyPlanModalOpen = ref(false);

function openWeeklyPlan(): void {
  weeklyPlanModalOpen.value = true;
}

function handleWeeklyPlanChanged(): void {
  void loadTasks();
  void loadAuxiliary();
}
const editingTask = ref<Task | null>(null);

// AI delegation & scheduling modals
const activeDelegations = ref<AiDelegation[]>([]);
const todayEvents = ref<Event[]>([]);
const delegateModalOpen = ref(false);
const delegatingTask = ref<Task | null>(null);
const delegationDrawerOpen = ref(false);
const activeDelegationId = ref<string | null>(null);
const scheduleEventModalOpen = ref(false);
const schedulingTask = ref<Task | null>(null);

const delegationByTaskId = computed(() => {
  const map = new Map<string, AiDelegation>();
  for (const d of activeDelegations.value) {
    if (d.source_task_id && !map.has(d.source_task_id)) {
      map.set(d.source_task_id, d);
    }
  }
  return map;
});

async function loadAuxiliary(): Promise<void> {
  const countsToken = aiStore.nextCountsToken();
  try {
    const [delRes, evRes] = await Promise.all([
      api.listAiDelegations({ limit: 200 }),
      api.listEvents({ from: todayStr.value, to: todayStr.value }),
    ]);
    activeDelegations.value = delRes.data;
    aiStore.applyCounts(delRes.counts, countsToken);
    todayEvents.value = evRes;
  } catch {
    // non-blocking auxiliary data
  }
}

function openDelegateTask(task: Task): void {
  const existing = delegationByTaskId.value.get(task.id);
  if (existing) {
    activeDelegationId.value = existing.id;
    delegationDrawerOpen.value = true;
    return;
  }
  delegatingTask.value = task;
  delegateModalOpen.value = true;
}

function openScheduleTask(task: Task): void {
  schedulingTask.value = task;
  scheduleEventModalOpen.value = true;
}

// Habits state
const habits = ref<HabitWithStats[]>([]);
const habitsLoading = ref(false);
const includeArchivedHabits = ref(false);
const habitModalOpen = ref(false);
const editingHabit = ref<HabitWithStats | null>(null);

const todayStr = computed(() => formatLocalDate());
const recent14Days = computed(() => getRecentDates(14, todayStr.value));

const scopeTabs: Array<{ key: 'today' | 'todo' | 'done' | 'all'; label: string }> = [
  { key: 'today', label: '今日' },
  { key: 'todo', label: '全部待办' },
  { key: 'done', label: '已完成' },
  { key: 'all', label: '全部' },
];

const priorityOptions = [
  { label: '高优先级', value: 'high' },
  { label: '中优先级', value: 'medium' },
  { label: '低优先级', value: 'low' },
];

const priorityLabelMap: Record<TaskPriority, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

const priorityTagType: Record<TaskPriority, 'error' | 'warning' | 'default'> = {
  high: 'error',
  medium: 'warning',
  low: 'default',
};

async function loadTasks(): Promise<void> {
  tasksLoading.value = true;
  try {
    const res = await api.listTasks({
      scope: scope.value,
      date: todayStr.value,
      priority: priorityFilter.value ?? undefined,
      is_today_focus: focusOnly.value ? true : undefined,
      q: searchQuery.value.trim() || undefined,
      sort: scope.value === 'done' ? 'created_at' : 'due_date',
      order: scope.value === 'done' ? 'desc' : 'asc',
    });
    tasks.value = res.data;
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载任务失败');
  } finally {
    tasksLoading.value = false;
  }
}

async function loadHabits(): Promise<void> {
  habitsLoading.value = true;
  try {
    const days = recent14Days.value;
    habits.value = await api.listHabits({
      from: days[0],
      to: days[days.length - 1],
      include_archived: includeArchivedHabits.value,
    });
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载习惯失败');
  } finally {
    habitsLoading.value = false;
  }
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

function handleQuickAddEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if (!(e.target instanceof HTMLInputElement)) return;
  e.preventDefault();
  void handleQuickAdd();
}

async function handleQuickAdd(): Promise<void> {
  const title = quickTitle.value.trim();
  if (!title || addingTask.value) return;
  addingTask.value = true;
  try {
    await api.createTask({
      title,
      due_date: scope.value === 'today' ? todayStr.value : null,
      is_today_focus: focusOnly.value,
    });
    quickTitle.value = '';
    await loadTasks();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '创建任务失败');
  } finally {
    addingTask.value = false;
    await nextTick();
    restoreQuickTaskFocus();
  }
}

async function toggleTaskStatus(task: Task): Promise<void> {
  try {
    await api.updateTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' });
    await loadTasks();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新任务失败');
  }
}

async function toggleFocus(task: Task): Promise<void> {
  try {
    await api.updateTask(task.id, { is_today_focus: !task.is_today_focus });
    await loadTasks();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新焦点失败');
  }
}

async function deleteTask(id: string): Promise<void> {
  try {
    await api.deleteTask(id);
    message.success('任务已删除');
    await loadTasks();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除任务失败');
  }
}

async function toggleHabitDay(habit: HabitWithStats, date: string): Promise<void> {
  const checked = habit.checkins.includes(date);
  try {
    if (checked) {
      await api.uncheckinHabit(habit.id, date);
    } else {
      await api.checkinHabit(habit.id, date);
    }
    await loadHabits();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新打卡失败');
  }
}

async function toggleArchiveHabit(habit: HabitWithStats): Promise<void> {
  try {
    await api.updateHabit(habit.id, { archived: !habit.archived });
    message.success(habit.archived ? '已恢复习惯' : '已归档习惯');
    await loadHabits();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新习惯失败');
  }
}

async function deleteHabit(id: string): Promise<void> {
  try {
    await api.deleteHabit(id);
    message.success('习惯已删除');
    await loadHabits();
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除习惯失败');
  }
}

function openCreateTask(): void {
  editingTask.value = null;
  taskModalOpen.value = true;
}

function openEditTask(task: Task): void {
  editingTask.value = task;
  taskModalOpen.value = true;
}

function openCreateHabit(): void {
  editingHabit.value = null;
  habitModalOpen.value = true;
}

function openEditHabit(habit: HabitWithStats): void {
  editingHabit.value = habit;
  habitModalOpen.value = true;
}

function habitRate14(habit: HabitWithStats): number {
  const totalDays = recent14Days.value.length;
  if (totalDays === 0) return 0;
  const count = recent14Days.value.filter((d) => habit.checkins.includes(d)).length;
  return Math.round((count / totalDays) * 100);
}

watch([scope, priorityFilter, focusOnly], () => {
  void loadTasks();
});

watch(includeArchivedHabits, () => {
  void loadHabits();
});

watch(
  () => route.query.q,
  (q) => {
    if (typeof q === 'string' && q !== searchQuery.value) {
      searchQuery.value = q;
      scope.value = 'all';
      void loadTasks();
    }
  },
);

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mobileMediaQuery = window.matchMedia(MOBILE_BREAKPOINT_QUERY);
    handleMobileMediaChange();
    mobileMediaQuery.addEventListener('change', handleMobileMediaChange);
  }
  if (searchQuery.value) {
    scope.value = 'all';
  }
  void Promise.all([loadTasks(), loadHabits(), loadAuxiliary()]);
});

onUnmounted(() => {
  mobileMediaQuery?.removeEventListener('change', handleMobileMediaChange);
});
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h1 class="page-title">任务与习惯</h1>
        <p class="page-subtitle">管理全部待办事项，并用 14 天矩阵追踪每日习惯连续打卡。</p>
      </div>
      <div class="header-btns">
        <NButton secondary @click="openWeeklyPlan">
          <template #icon><CalendarRange :size="15" aria-hidden="true" /></template>
          周一规划
        </NButton>
        <NButton secondary @click="openCreateHabit">
          <template #icon><Flame :size="15" aria-hidden="true" /></template>
          新建习惯
        </NButton>
        <NButton type="primary" @click="openCreateTask">
          <template #icon><Plus :size="15" aria-hidden="true" /></template>
          新建任务
        </NButton>
      </div>
    </div>

    <nav class="mobile-section-nav" aria-label="页面分区快速跳转">
      <button type="button" class="section-jump-btn" @click="scrollToSection('tasks-section')">
        <CheckCircle2 :size="14" aria-hidden="true" />
        <span>待办任务</span>
        <span class="jump-count tabular-nums">{{ tasks.length }}</span>
      </button>
      <button type="button" class="section-jump-btn" @click="scrollToSection('habits-section')">
        <Flame :size="14" aria-hidden="true" />
        <span>习惯打卡</span>
        <span class="jump-count tabular-nums">{{ habits.length }}</span>
      </button>
    </nav>

    <!-- Tasks Panel -->
    <section id="tasks-section" class="surface-card panel-card section-anchor">
      <div class="toolbar">
        <div class="segmented-control scope-switcher" role="tablist" aria-label="任务范围筛选">
          <button
            v-for="tab in scopeTabs"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="scope === tab.key"
            class="segmented-btn"
            :class="{ active: scope === tab.key }"
            @click="scope = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>

        <div class="filters">
          <NInput
            v-model:value="searchQuery"
            size="small"
            clearable
            placeholder="搜索任务…"
            class="filter-search"
            @keyup.enter="loadTasks"
            @clear="loadTasks"
          >
            <template #prefix><Search :size="13" aria-hidden="true" /></template>
          </NInput>

          <NSelect
            v-model:value="priorityFilter"
            :options="priorityOptions"
            size="small"
            clearable
            placeholder="优先级"
            class="filter-priority"
          />

          <label class="focus-filter">
            <NSwitch v-model:value="focusOnly" size="small" />
            <span>仅看焦点</span>
          </label>
        </div>
      </div>

      <div ref="quickTaskBarRef" class="quick-bar">
        <NInput
          ref="quickTaskInputRef"
          v-model:value="quickTitle"
          placeholder="快速添加一条任务，按回车创建…"
          :readonly="addingTask"
          @keydown.enter="handleQuickAddEnter"
        />
        <NButton
          type="primary"
          secondary
          :loading="addingTask"
          :disabled="!quickTitle.trim()"
          @click="handleQuickAdd"
        >
          添加
        </NButton>
      </div>

      <NSkeleton v-if="tasksLoading && tasks.length === 0" text :repeat="5" />

      <div v-else-if="tasks.length > 0" class="task-table">
        <div
          v-for="task in tasks"
          :key="task.id"
          class="task-item"
          :class="[`prio-${task.priority}`, { done: task.status === 'done' }]"
        >
          <button
            type="button"
            class="check-btn"
            :class="{ done: task.status === 'done' }"
            :aria-label="task.status === 'done' ? `标记「${task.title}」为未完成` : `标记「${task.title}」为已完成`"
            :aria-pressed="task.status === 'done'"
            @click="toggleTaskStatus(task)"
          >
            <CheckCircle2 v-if="task.status === 'done'" :size="17" aria-hidden="true" />
            <Circle v-else :size="17" aria-hidden="true" />
          </button>

          <div class="task-content" @click="openEditTask(task)">
            <div class="task-title-line">
              <span class="title-text">{{ task.title }}</span>
              <NTag
                size="tiny"
                :type="priorityTagType[task.priority]"
                :bordered="false"
              >
                {{ priorityLabelMap[task.priority] }}
              </NTag>
              <span
                v-if="task.estimated_minutes"
                class="due-pill tabular-nums"
              >
                预计 {{ task.estimated_minutes }}m
              </span>
              <span
                v-if="task.due_date"
                class="due-pill tabular-nums"
                :class="{ overdue: task.status !== 'done' && task.due_date < todayStr }"
              >
                截止 {{ task.due_date }}
              </span>
              <NTag
                v-if="delegationByTaskId.get(task.id)"
                size="tiny"
                :type="getAiStatusMeta(delegationByTaskId.get(task.id)!.status).tagType"
                :bordered="false"
                style="cursor: pointer"
                @click.stop="openDelegateTask(task)"
              >
                AI · {{ getAiStatusMeta(delegationByTaskId.get(task.id)!.status).label }}
              </NTag>
            </div>
            <div v-if="task.description" class="task-desc">{{ task.description }}</div>
          </div>

          <div class="task-actions">
            <NTooltip v-if="task.status === 'todo'" trigger="hover">
              <template #trigger>
                <button
                  type="button"
                  class="icon-btn"
                  aria-label="安排时间"
                  @click="openScheduleTask(task)"
                >
                  <CalendarPlus :size="14" aria-hidden="true" />
                </button>
              </template>
              安排日程时间
            </NTooltip>

            <NTooltip v-if="task.status === 'todo'" trigger="hover">
              <template #trigger>
                <button
                  type="button"
                  class="icon-btn"
                  :aria-label="delegationByTaskId.get(task.id) ? '查看 AI 委派进度' : '交给 AI 执行'"
                  @click="openDelegateTask(task)"
                >
                  <Bot :size="14" aria-hidden="true" />
                </button>
              </template>
              {{ delegationByTaskId.get(task.id) ? '查看 AI 委派进度' : '交给 AI 执行' }}
            </NTooltip>

            <NTooltip trigger="hover">
              <template #trigger>
                <button
                  type="button"
                  class="icon-btn"
                  :class="{ starred: task.is_today_focus }"
                  :aria-label="task.is_today_focus ? '取消今日焦点' : '设为今日焦点'"
                  :aria-pressed="task.is_today_focus"
                  @click="toggleFocus(task)"
                >
                  <Star :size="15" :fill="task.is_today_focus ? 'currentColor' : 'none'" aria-hidden="true" />
                </button>
              </template>
              {{ task.is_today_focus ? '取消今日焦点' : '设为今日焦点' }}
            </NTooltip>

            <button
              type="button"
              class="icon-btn"
              title="编辑"
              aria-label="编辑任务"
              @click="openEditTask(task)"
            >
              <Pencil :size="14" aria-hidden="true" />
            </button>

            <NPopconfirm @positive-click="deleteTask(task.id)">
              <template #trigger>
                <button type="button" class="icon-btn danger" title="删除" aria-label="删除任务">
                  <Trash2 :size="14" aria-hidden="true" />
                </button>
              </template>
              确认删除这条任务吗？
            </NPopconfirm>
          </div>
        </div>
      </div>

      <div v-else class="empty-wrap">
        <NEmpty description="当前筛选条件下暂无任务">
          <template #extra>
            <NButton size="small" secondary @click="openCreateTask">新建任务</NButton>
          </template>
        </NEmpty>
      </div>
    </section>

    <!-- Habits 14-day Matrix -->
    <section id="habits-section" class="surface-card panel-card section-anchor" style="margin-top: 16px">
      <div class="section-header habits-header">
        <h2 class="section-title">
          <ListTodo :size="15" aria-hidden="true" />
          习惯打卡追踪（近 14 天）
        </h2>
        <label class="focus-filter">
          <NSwitch v-model:value="includeArchivedHabits" size="small" />
          <span>显示已归档</span>
        </label>
      </div>

      <NSkeleton v-if="habitsLoading && habits.length === 0" text :repeat="4" />

      <div v-else-if="habits.length > 0 && isMobileViewport" class="habit-mobile-list">
        <article
          v-for="habit in habits"
          :key="habit.id"
          class="habit-mobile-card"
          :class="{ archived: habit.archived }"
          :style="{ '--habit-color': habit.color || '#0F766E' }"
        >
          <div class="habit-mobile-head">
            <div class="habit-mobile-title-wrap">
              <span class="habit-dot" :style="{ background: habit.color || '#0F766E' }" />
              <div class="habit-mobile-title-text">
                <div class="habit-name-row">
                  <span class="habit-name-text">{{ habit.name }}</span>
                  <NTag v-if="habit.archived" size="tiny" :bordered="false">已归档</NTag>
                </div>
                <span class="habit-target">每周目标 {{ habit.target_days_per_week }} 天</span>
              </div>
            </div>

            <div class="ops-inline">
              <button
                type="button"
                class="icon-btn"
                title="编辑"
                aria-label="编辑习惯"
                @click="openEditHabit(habit)"
              >
                <Pencil :size="14" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="icon-btn"
                :title="habit.archived ? '恢复' : '归档'"
                :aria-label="habit.archived ? '恢复习惯' : '归档习惯'"
                @click="toggleArchiveHabit(habit)"
              >
                <Archive :size="14" aria-hidden="true" />
              </button>
              <NPopconfirm @positive-click="deleteHabit(habit.id)">
                <template #trigger>
                  <button type="button" class="icon-btn danger" title="删除" aria-label="删除习惯">
                    <Trash2 :size="14" aria-hidden="true" />
                  </button>
                </template>
                删除习惯会同时清空其打卡记录，确认删除吗？
              </NPopconfirm>
            </div>
          </div>

          <div class="habit-mobile-summary">
            <button
              type="button"
              class="habit-today-btn"
              :class="{ checked: habit.checkins.includes(todayStr) }"
              :aria-pressed="habit.checkins.includes(todayStr)"
              @click="toggleHabitDay(habit, todayStr)"
            >
              <CheckCircle2 v-if="habit.checkins.includes(todayStr)" :size="16" aria-hidden="true" />
              <Circle v-else :size="16" aria-hidden="true" />
              <span>{{ habit.checkins.includes(todayStr) ? '今日已打卡' : '今日打卡' }}</span>
            </button>

            <div class="habit-mobile-metrics tabular-nums">
              <div class="mobile-rate-wrap">
                <span class="mobile-metric-label">14天 {{ habitRate14(habit) }}%</span>
                <div class="rate-track mobile-rate-track" aria-hidden="true">
                  <div
                    class="rate-fill"
                    :style="{
                      width: `${habitRate14(habit)}%`,
                      background: habit.color || 'var(--accent)',
                    }"
                  />
                </div>
              </div>
              <span class="streak-badge" :class="{ active: habit.streak > 0 }">
                连续 {{ habit.streak }} 天
              </span>
            </div>
          </div>

          <div class="mobile-days-grid" role="group" :aria-label="`${habit.name} 近 14 天打卡记录`">
            <button
              v-for="day in recent14Days"
              :key="day"
              type="button"
              class="mobile-day-btn tabular-nums"
              :class="{
                checked: habit.checkins.includes(day),
                today: day === todayStr,
              }"
              :aria-pressed="habit.checkins.includes(day)"
              :aria-label="`${habit.name} ${day} ${habit.checkins.includes(day) ? '已打卡' : '未打卡'}`"
              @click="toggleHabitDay(habit, day)"
            >
              <span class="mobile-day-wk">{{ day === todayStr ? '今' : getWeekdayLabel(day).replace('周', '') }}</span>
              <span class="mobile-day-num">{{ formatShortDate(day) }}</span>
              <span class="mobile-day-mark" aria-hidden="true">
                <Check v-if="habit.checkins.includes(day)" :size="11" />
              </span>
            </button>
          </div>
        </article>
      </div>

      <div
        v-else-if="habits.length > 0"
        tabindex="0"
        role="region"
        aria-label="习惯近 14 天打卡矩阵"
        class="matrix-scroll"
      >
        <table class="habit-matrix">
          <thead>
            <tr>
              <th scope="col" class="col-name">习惯</th>
              <th scope="col" class="col-rate">14天达成</th>
              <th scope="col" class="col-streak">连续</th>
              <th
                v-for="day in recent14Days"
                :key="day"
                scope="col"
                class="col-day tabular-nums"
                :class="{ today: day === todayStr }"
              >
                <div class="day-wk">{{ getWeekdayLabel(day).replace('周', '') }}</div>
                <div class="day-num">{{ formatShortDate(day) }}</div>
              </th>
              <th scope="col" class="col-ops">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="habit in habits" :key="habit.id" :class="{ archived: habit.archived }">
              <th scope="row" class="col-name">
                <div class="habit-title-cell">
                  <span
                    class="habit-dot"
                    :style="{ background: habit.color || '#0F766E' }"
                  />
                  <span class="habit-name-text">{{ habit.name }}</span>
                  <span class="habit-target">每周 {{ habit.target_days_per_week }} 天</span>
                </div>
              </th>
              <td class="col-rate tabular-nums">
                <div class="rate-cell">
                  <span class="rate-val">{{ habitRate14(habit) }}%</span>
                  <div class="rate-track" aria-hidden="true">
                    <div
                      class="rate-fill"
                      :style="{
                        width: `${habitRate14(habit)}%`,
                        background: habit.color || 'var(--accent)',
                      }"
                    />
                  </div>
                </div>
              </td>
              <td class="col-streak tabular-nums">
                <span class="streak-badge" :class="{ active: habit.streak > 0 }">
                  {{ habit.streak }} 天
                </span>
              </td>
              <td
                v-for="day in recent14Days"
                :key="day"
                class="col-day"
                :class="{ today: day === todayStr }"
              >
                <button
                  type="button"
                  class="day-cell"
                  :class="{
                    checked: habit.checkins.includes(day),
                    today: day === todayStr,
                  }"
                  :style="{ '--habit-color': habit.color || '#0F766E' }"
                  :aria-pressed="habit.checkins.includes(day)"
                  :aria-label="`${habit.name} ${day}`"
                  :title="`${habit.name} · ${day}`"
                  @click="toggleHabitDay(habit, day)"
                >
                  <Check v-if="habit.checkins.includes(day)" :size="12" aria-hidden="true" />
                </button>
              </td>
              <td class="col-ops">
                <div class="ops-inline">
                  <button
                    type="button"
                    class="icon-btn"
                    title="编辑"
                    aria-label="编辑习惯"
                    @click="openEditHabit(habit)"
                  >
                    <Pencil :size="14" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    :title="habit.archived ? '恢复' : '归档'"
                    :aria-label="habit.archived ? '恢复习惯' : '归档习惯'"
                    @click="toggleArchiveHabit(habit)"
                  >
                    <Archive :size="14" aria-hidden="true" />
                  </button>
                  <NPopconfirm @positive-click="deleteHabit(habit.id)">
                    <template #trigger>
                      <button type="button" class="icon-btn danger" title="删除" aria-label="删除习惯">
                        <Trash2 :size="14" aria-hidden="true" />
                      </button>
                    </template>
                    删除习惯会同时清空其打卡记录，确认删除吗？
                  </NPopconfirm>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="empty-wrap">
        <NEmpty description="尚未创建习惯打卡项">
          <template #extra>
            <NButton size="small" secondary @click="openCreateHabit">创建第一个习惯</NButton>
          </template>
        </NEmpty>
      </div>
    </section>

    <TaskModal v-model:show="taskModalOpen" :task="editingTask" @saved="loadTasks" />
    <HabitModal v-model:show="habitModalOpen" :habit="editingHabit" @saved="loadHabits" />
    <EventModal
      v-model:show="scheduleEventModalOpen"
      :linked-task="schedulingTask"
      :existing-events="todayEvents"
      :default-date="todayStr"
      @saved="loadAuxiliary"
    />
    <AiDelegateModal
      v-model:show="delegateModalOpen"
      :source-task="delegatingTask"
      @created="loadAuxiliary"
    />
    <AiDelegationDetailDrawer
      v-model:show="delegationDrawerOpen"
      :delegation-id="activeDelegationId"
      @updated="() => { loadTasks(); loadAuxiliary(); }"
    />
    <WeeklyPlanModal v-model:show="weeklyPlanModalOpen" @changed="handleWeeklyPlanChanged" />
  </div>
</template>

<style scoped>
.header-btns {
  display: flex;
  gap: 8px;
}

.mobile-section-nav {
  display: none;
}

.section-anchor {
  scroll-margin-top: calc(var(--topbar-height) + 12px);
}

.panel-card {
  padding: var(--card-pad-y) var(--card-pad-x);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.filter-search {
  width: 190px;
}

.filter-priority {
  width: 112px;
}

.focus-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.quick-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}

.task-table {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap);
}

.task-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: calc(var(--row-pad-y) + 2px) 10px;
  border: 1px solid var(--border-subtle);
  border-left-width: 3px;
  border-radius: var(--radius-sm);
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease;
}

.task-item.prio-high {
  border-left-color: var(--danger);
}

.task-item.prio-medium {
  border-left-color: var(--warning);
}

.task-item.prio-low {
  border-left-color: var(--border-strong);
}

.task-item.done {
  border-left-color: var(--success);
}

.task-item:hover {
  background: var(--bg-subtle);
}

.check-btn {
  margin-top: 2px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  display: inline-flex;
}

.check-btn:hover {
  color: var(--accent);
}

.check-btn.done {
  color: var(--success);
}

.task-content {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}

.task-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.title-text {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
}

.task-item.done .title-text {
  color: var(--text-muted);
  text-decoration: line-through;
}

.due-pill {
  font-size: 12px;
  color: var(--text-muted);
}

.due-pill.overdue {
  color: var(--danger);
  font-weight: 500;
}

.task-desc {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.task-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 28px;
  height: 28px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-btn.starred {
  color: var(--warning);
}

.icon-btn.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.empty-wrap {
  padding: 28px 0;
}

/* Matrix */
.matrix-scroll {
  overflow-x: auto;
  overscroll-behavior-x: contain;
}

.habit-matrix {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  min-width: 720px;
}

.habit-matrix th,
.habit-matrix td {
  padding: 9px 6px;
  border-bottom: 1px solid var(--border-subtle);
  text-align: center;
}

.habit-matrix thead th {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
}

.habit-matrix .col-name {
  text-align: left;
  min-width: 176px;
  position: sticky;
  inset-inline-start: 0;
  z-index: 2;
  background: var(--bg-surface);
  font-weight: 500;
}

.habit-matrix thead .col-name {
  z-index: 3;
}

.habit-matrix .col-rate {
  width: 90px;
}

.habit-matrix .col-streak {
  width: 64px;
}

.habit-matrix .col-ops {
  width: 96px;
}

.col-day.today {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
}

.rate-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.rate-val {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.rate-track {
  width: 58px;
  height: 4px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.rate-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.2s ease;
}

.day-wk {
  font-size: 10.5px;
  opacity: 0.75;
}

.day-num {
  font-size: 11px;
}

.habit-title-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.habit-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.habit-name-text {
  font-size: 13.5px;
  font-weight: 500;
}

.habit-target {
  font-size: 11.5px;
  color: var(--text-muted);
}

tr.archived {
  opacity: 0.55;
}

.streak-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11.5px;
  background: var(--bg-subtle);
  color: var(--text-muted);
}

.streak-badge.active {
  background: var(--success-soft);
  color: var(--success);
  font-weight: 600;
}

.day-cell {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.12s ease;
}

.day-cell.today {
  border-color: var(--accent-border);
}

.day-cell:hover {
  border-color: var(--habit-color);
}

.day-cell.checked {
  background: var(--habit-color);
  border-color: var(--habit-color);
}

.ops-inline {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

/* Mobile Habit Cards */
.habit-mobile-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.habit-mobile-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.habit-mobile-card.archived {
  opacity: 0.62;
}

.habit-mobile-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.habit-mobile-title-wrap {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.habit-mobile-title-wrap .habit-dot {
  margin-top: 6px;
}

.habit-mobile-title-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.habit-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.habit-mobile-card .habit-name-text {
  overflow-wrap: break-word;
}

.habit-mobile-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.habit-today-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 40px;
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.habit-today-btn.checked {
  background: var(--habit-color);
  border-color: var(--habit-color);
  color: #ffffff;
}

.habit-mobile-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.mobile-rate-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}

.mobile-metric-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.mobile-rate-track {
  width: 64px;
}

.mobile-days-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
}

.mobile-day-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  min-height: 48px;
  padding: 4px 2px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.mobile-day-btn.today {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}

.mobile-day-btn.checked {
  background: var(--habit-color);
  border-color: var(--habit-color);
  color: #ffffff;
}

.mobile-day-wk {
  font-size: 10px;
  line-height: 1.2;
  opacity: 0.8;
}

.mobile-day-num {
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
}

.mobile-day-mark {
  height: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 767px) {
  .header-btns {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }

  .mobile-section-nav {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 12px;
  }

  .section-jump-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 40px;
    padding: 6px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: var(--shadow-xs);
  }

  .jump-count {
    font-size: 11.5px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--bg-subtle);
    color: var(--text-secondary);
  }

  .panel-card {
    padding: 12px;
  }

  .toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .scope-switcher {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    width: 100%;
  }

  .scope-switcher .segmented-btn {
    min-height: 36px;
    padding: 6px 4px;
  }

  .filters {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    width: 100%;
  }

  .filter-search {
    grid-column: 1 / -1;
    width: 100%;
  }

  .filter-priority {
    width: 100%;
    min-width: 0;
  }

  .focus-filter {
    min-height: 34px;
    white-space: nowrap;
  }

  .habits-header {
    flex-wrap: wrap;
    gap: 8px;
  }

  .task-item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 8px 10px;
    padding: 10px;
  }

  .check-btn {
    margin-top: 0;
    width: 36px;
    height: 36px;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
  }

  .task-actions {
    grid-column: 1 / -1;
    justify-content: flex-end;
    gap: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border-subtle);
  }

  .icon-btn {
    width: 36px;
    height: 36px;
  }
}

@media (max-width: 360px) {
  .mobile-days-grid {
    gap: 3px;
  }

  .mobile-day-num {
    font-size: 9.5px;
  }
}

@media (pointer: coarse) {
  .habit-today-btn {
    min-height: 44px;
  }

  .icon-btn,
  .check-btn {
    min-width: 40px;
    min-height: 40px;
  }
}
</style>
