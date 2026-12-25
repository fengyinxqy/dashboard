<script setup lang="ts">
import type { SearchResult } from '@dashboard/shared';
import {
  Bot,
  Calendar,
  CheckSquare,
  Compass,
  ExternalLink,
  FileText,
  Flame,
  MessageSquarePlus,
  Moon,
  Play,
  Plus,
  Rows3,
  Search,
  Sun,
  Timer,
} from 'lucide-vue-next';
import { NModal, NSpin } from 'naive-ui';
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api/endpoints';
import { useFocusTimerStore } from '@/stores/focusTimer';
import { useThemeStore } from '@/stores/theme';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  'quick-new-task': [];
  'quick-new-note': [];
  'quick-new-event': [];
  'quick-feature-request': [];
  'quick-ai-delegate': [];
}>();

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sublabel?: string;
  icon:
    | 'task'
    | 'note'
    | 'event'
    | 'link'
    | 'habit'
    | 'action'
    | 'nav'
    | 'theme'
    | 'density'
    | 'timer'
    | 'request'
    | 'ai';
  external?: boolean;
  run: () => void;
}

const router = useRouter();
const themeStore = useThemeStore();
const focusStore = useFocusTimerStore();

const query = ref('');
const loading = ref(false);
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const results = ref<SearchResult>({
  tasks: [],
  notes: [],
  events: [],
  links: [],
  habits: [],
});

let debounceTimer: number | null = null;

function close(): void {
  emit('update:show', false);
}

const quickItems = computed<PaletteItem[]>(() => [
  {
    id: 'act-new-task',
    group: '快捷操作',
    label: '新建任务',
    sublabel: '快速添加待办事项',
    icon: 'action',
    run: () => {
      close();
      emit('quick-new-task');
    },
  },
  {
    id: 'act-new-note',
    group: '快捷操作',
    label: '记录一条闪念',
    sublabel: '前往闪念与便签新建',
    icon: 'action',
    run: () => {
      close();
      emit('quick-new-note');
    },
  },
  {
    id: 'act-new-event',
    group: '快捷操作',
    label: '新建日程',
    sublabel: '安排时间块或全天事件',
    icon: 'action',
    run: () => {
      close();
      emit('quick-new-event');
    },
  },
  {
    id: 'act-ai-delegate',
    group: '快捷操作',
    label: '交给 AI 执行',
    sublabel: '自然语言描述任务，预览确认后派发给 AI',
    icon: 'ai',
    run: () => {
      close();
      emit('quick-ai-delegate');
    },
  },
  {
    id: 'act-feature-request',
    group: '快捷操作',
    label: '提需求 / 反馈想法',
    sublabel: '提交需求并由开发小队自动领取',
    icon: 'request',
    run: () => {
      close();
      emit('quick-feature-request');
    },
  },
  {
    id: 'act-toggle-timer',
    group: '快捷操作',
    label: focusStore.isRunning ? '暂停专注计时器' : '启动专注计时器',
    sublabel: `${focusStore.formattedRemaining} · ${focusStore.mode === 'focus' ? '专注模式' : '休息模式'}`,
    icon: 'timer',
    run: () => {
      focusStore.toggle();
      close();
    },
  },
  {
    id: 'act-toggle-theme',
    group: '快捷操作',
    label: themeStore.isDark ? '切换为浅色模式' : '切换为深色模式',
    sublabel: '立即切换界面主题',
    icon: 'theme',
    run: () => {
      themeStore.toggle();
      close();
    },
  },
  {
    id: 'act-toggle-density',
    group: '快捷操作',
    label: themeStore.isCompact ? '切换为舒适视图密度' : '切换为紧凑视图密度',
    sublabel: `当前：${themeStore.isCompact ? '紧凑驾驶舱' : '舒适留白'}`,
    icon: 'density',
    run: () => {
      themeStore.toggleDensity();
      close();
    },
  },
  {
    id: 'nav-today',
    group: '页面导航',
    label: '今日工作台',
    sublabel: '/',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/');
    },
  },
  {
    id: 'nav-insights',
    group: '页面导航',
    label: '洞察',
    sublabel: '/insights',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/insights');
    },
  },
  {
    id: 'nav-tasks',
    group: '页面导航',
    label: '任务与习惯',
    sublabel: '/tasks',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/tasks');
    },
  },
  {
    id: 'nav-ai-tasks',
    group: '页面导航',
    label: 'AI 任务中心',
    sublabel: '/ai-tasks',
    icon: 'ai',
    run: () => {
      close();
      void router.push('/ai-tasks');
    },
  },
  {
    id: 'nav-calendar',
    group: '页面导航',
    label: '日程时间线',
    sublabel: '/calendar',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/calendar');
    },
  },
  {
    id: 'nav-notes',
    group: '页面导航',
    label: '闪念与便签',
    sublabel: '/notes',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/notes');
    },
  },
  {
    id: 'nav-links',
    group: '页面导航',
    label: '高频导航',
    sublabel: '/links',
    icon: 'nav',
    run: () => {
      close();
      void router.push('/links');
    },
  },
]);

const items = computed<PaletteItem[]>(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return quickItems.value;

  const list: PaletteItem[] = [];

  for (const link of results.value.links) {
    list.push({
      id: `link-${link.id}`,
      group: '高频导航',
      label: link.title,
      sublabel: link.description || link.url,
      icon: 'link',
      external: true,
      run: () => {
        window.open(link.url, '_blank', 'noopener,noreferrer');
        close();
      },
    });
  }

  for (const task of results.value.tasks) {
    list.push({
      id: `task-${task.id}`,
      group: '任务',
      label: task.title,
      sublabel: `${task.status === 'done' ? '已完成' : '待办'}${task.due_date ? ` · 截止 ${task.due_date}` : ''}`,
      icon: 'task',
      run: () => {
        close();
        void router.push({ path: '/tasks', query: { q: task.title } });
      },
    });
  }

  for (const note of results.value.notes) {
    list.push({
      id: `note-${note.id}`,
      group: '闪念与便签',
      label: note.title || note.content.slice(0, 48) || '未命名便签',
      sublabel: note.tags.length ? note.tags.map((t) => `#${t}`).join(' ') : undefined,
      icon: 'note',
      run: () => {
        close();
        void router.push({ path: '/notes', query: { id: note.id } });
      },
    });
  }

  for (const ev of results.value.events) {
    list.push({
      id: `event-${ev.id}`,
      group: '日程',
      label: ev.title,
      sublabel: ev.all_day ? `${ev.date} · 全天` : `${ev.date} · ${ev.start_time}-${ev.end_time}`,
      icon: 'event',
      run: () => {
        close();
        void router.push({ path: '/calendar', query: { date: ev.date } });
      },
    });
  }

  for (const habit of results.value.habits) {
    list.push({
      id: `habit-${habit.id}`,
      group: '习惯',
      label: habit.name,
      sublabel: `每周目标 ${habit.target_days_per_week} 天`,
      icon: 'habit',
      run: () => {
        close();
        void router.push('/tasks');
      },
    });
  }

  const matchedActions = quickItems.value.filter(
    (item) =>
      item.label.toLowerCase().includes(q) || (item.sublabel?.toLowerCase().includes(q) ?? false),
  );
  list.push(...matchedActions);

  return list;
});

const groupedItems = computed(() => {
  const groups: Array<{ name: string; entries: Array<{ item: PaletteItem; flatIndex: number }> }> =
    [];
  const map = new Map<string, Array<{ item: PaletteItem; flatIndex: number }>>();
  items.value.forEach((item, flatIndex) => {
    let arr = map.get(item.group);
    if (!arr) {
      arr = [];
      map.set(item.group, arr);
      groups.push({ name: item.group, entries: arr });
    }
    arr.push({ item, flatIndex });
  });
  return groups;
});

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      query.value = '';
      activeIndex.value = 0;
      results.value = { tasks: [], notes: [], events: [], links: [], habits: [] };
      void nextTick(() => inputRef.value?.focus());
    }
  },
);

watch(query, (val) => {
  activeIndex.value = 0;
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  const trimmed = val.trim();
  if (!trimmed) {
    loading.value = false;
    results.value = { tasks: [], notes: [], events: [], links: [], habits: [] };
    return;
  }
  loading.value = true;
  debounceTimer = window.setTimeout(async () => {
    try {
      results.value = await api.search(trimmed, 6);
    } catch {
      results.value = { tasks: [], notes: [], events: [], links: [], habits: [] };
    } finally {
      loading.value = false;
    }
  }, 180);
});

function handleKeydown(e: KeyboardEvent): void {
  const total = items.value.length;
  if (total === 0) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % total;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + total) % total;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    items.value[activeIndex.value]?.run();
  }
}
</script>

<template>
  <NModal
    :show="show"
    style="width: 580px; max-width: calc(100vw - 24px); margin-top: 10vh"
    transform-origin="center"
    @update:show="emit('update:show', $event)"
  >
    <div class="palette-shell surface-card" @keydown="handleKeydown">
      <div class="palette-search">
        <Search :size="16" class="search-icon" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="palette-input"
          placeholder="搜索任务、便签、日程、快捷导航，或输入指令…"
        />
        <NSpin v-if="loading" :size="14" />
        <span v-else class="kbd-hint">ESC</span>
      </div>

      <div class="palette-body">
        <div v-if="items.length === 0 && !loading" class="palette-empty">
          没有找到与「{{ query }}」匹配的内容
        </div>

        <div v-for="group in groupedItems" :key="group.name" class="palette-group">
          <div class="palette-group-title">{{ group.name }}</div>
          <button
            v-for="{ item, flatIndex } in group.entries"
            :key="item.id"
            type="button"
            class="palette-row"
            :class="{ active: flatIndex === activeIndex }"
            @mouseenter="activeIndex = flatIndex"
            @click="item.run()"
          >
            <span class="row-icon">
              <CheckSquare v-if="item.icon === 'task'" :size="15" />
              <FileText v-else-if="item.icon === 'note'" :size="15" />
              <Calendar v-else-if="item.icon === 'event'" :size="15" />
              <Compass v-else-if="item.icon === 'link' || item.icon === 'nav'" :size="15" />
              <Flame v-else-if="item.icon === 'habit'" :size="15" />
              <Timer v-else-if="item.icon === 'timer'" :size="15" />
              <Bot v-else-if="item.icon === 'ai'" :size="15" />
              <MessageSquarePlus v-else-if="item.icon === 'request'" :size="15" />
              <component
                :is="themeStore.isDark ? Sun : Moon"
                v-else-if="item.icon === 'theme'"
                :size="15"
              />
              <Rows3 v-else-if="item.icon === 'density'" :size="15" />
              <Plus v-else :size="15" />
            </span>

            <span class="row-main">
              <span class="row-label">{{ item.label }}</span>
              <span v-if="item.sublabel" class="row-sublabel">{{ item.sublabel }}</span>
            </span>

            <ExternalLink v-if="item.external" :size="13" class="row-tail" />
            <Play v-else-if="item.icon === 'timer'" :size="13" class="row-tail" />
          </button>
        </div>
      </div>

      <div class="palette-footer">
        <span><span class="kbd-hint">↑</span> <span class="kbd-hint">↓</span> 选择</span>
        <span><span class="kbd-hint">Enter</span> 执行</span>
        <span><span class="kbd-hint">Esc</span> 关闭</span>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.palette-shell {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  max-height: 70vh;
  box-shadow: var(--shadow-elevated), var(--highlight-top);
}

.palette-search {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.palette-input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 14px;
  font-family: inherit;
}

.palette-input::placeholder {
  color: var(--text-muted);
}

.palette-body {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.palette-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.palette-group {
  display: flex;
  flex-direction: column;
  gap: var(--list-gap-tight);
}

.palette-group + .palette-group {
  margin-top: var(--list-gap);
}

.palette-group-title {
  padding: 6px 10px 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.palette-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.palette-row.active {
  background: var(--bg-hover);
}

.row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.palette-row.active .row-icon {
  background: var(--accent-soft);
  color: var(--accent);
}

.row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.row-label {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-sublabel {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-tail {
  color: var(--text-muted);
  flex-shrink: 0;
}

.palette-footer {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 9px 16px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-muted);
}
</style>
