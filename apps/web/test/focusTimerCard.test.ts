import type { Task } from '@dashboard/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, createSSRApp, defineComponent, h, nextTick, ref, ssrContextKey, unref, type Ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { api } from '@/api/endpoints';
import { useFocusTimerStore, type TimerMode } from '@/stores/focusTimer';
import {
  getFocusTimerPresetLockMessage,
  getFocusTimerStatusLabel,
} from '@/utils/focusTimerUi';

const messageMocks = {
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
};

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    props: {
      disabled: Boolean,
      loading: Boolean,
      type: String,
      size: String,
      secondary: Boolean,
      quaternary: Boolean,
    },
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            type: 'button',
            disabled: props.disabled,
            'data-loading': props.loading ? 'true' : 'false',
            onClick: (e: unknown) => {
              if (!props.disabled) emit('click', e);
            },
          },
          [slots.icon?.(), slots.default?.()],
        );
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: {
      disabled: Boolean,
      value: { type: [String, null], default: null },
      options: { type: Array, default: () => [] },
      placeholder: { type: String, default: '' },
      fallbackOption: { type: [Function, Boolean], default: undefined },
    },
    emits: ['update:value'],
    setup(props) {
      return () => {
        const opts = props.options as Array<{ label?: string; value?: string }>;
        const matched = props.value ? opts.find((o) => o.value === props.value) : null;
        let displayLabel = props.placeholder || '';
        if (props.value) {
          if (matched?.label) {
            displayLabel = matched.label;
          } else if (typeof props.fallbackOption === 'function') {
            const fb = props.fallbackOption(props.value) as { label?: string } | undefined;
            displayLabel = fb?.label ?? String(props.value);
          } else if (props.fallbackOption === false) {
            displayLabel = props.placeholder || '';
          } else {
            // Mirrors Naive UI's default fallbackOption: renders raw value (UUID) when not in options
            displayLabel = String(props.value);
          }
        }
        return h(
          'div',
          {
            class: 'n-select-stub',
            'data-disabled': props.disabled ? 'true' : 'false',
            'data-value': props.value ?? '',
          },
          displayLabel,
        );
      };
    },
  }),
  NTooltip: defineComponent({
    name: 'NTooltip',
    setup(_props, { slots }) {
      return () => h('span', { class: 'n-tooltip-stub' }, [slots.trigger?.()]);
    },
  }),
  useMessage: () => messageMocks,
}));

import FocusTimerCard from '@/components/FocusTimerCard.vue';

interface PresetOption {
  label: string;
  shortLabel: string;
  mode: TimerMode;
  minutes: number;
}

interface FakeNode {
  type: 'el' | 'text' | 'comment';
  tag?: string;
  text: string;
  props: Record<string, unknown>;
  children: FakeNode[];
  parent: FakeNode | null;
}

function createFakeRenderer() {
  return createRenderer<FakeNode, FakeNode>({
    patchProp(el, key, _prevValue, nextValue) {
      if (nextValue === undefined || nextValue === null) {
        delete el.props[key];
      } else {
        el.props[key] = nextValue;
      }
    },
    insert(child, parent, anchor) {
      child.parent = parent;
      const idx = anchor ? parent.children.indexOf(anchor) : -1;
      if (idx >= 0) parent.children.splice(idx, 0, child);
      else parent.children.push(child);
    },
    remove(child) {
      if (!child.parent) return;
      const idx = child.parent.children.indexOf(child);
      if (idx >= 0) child.parent.children.splice(idx, 1);
      child.parent = null;
    },
    createElement: (tag) => ({ type: 'el', tag, text: '', props: {}, children: [], parent: null }),
    createText: (text) => ({ type: 'text', text, props: {}, children: [], parent: null }),
    createComment: (text) => ({ type: 'comment', text, props: {}, children: [], parent: null }),
    setText(node, text) {
      node.text = text;
    },
    setElementText(node, text) {
      node.children = text ? [{ type: 'text', text, props: {}, children: [], parent: node }] : [];
    },
    parentNode: (node) => node.parent,
    nextSibling(node) {
      if (!node.parent) return null;
      const idx = node.parent.children.indexOf(node);
      return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
    },
  });
}

function collectText(node: FakeNode): string {
  if (node.type === 'text') return node.text;
  return node.children.map(collectText).join('');
}

function findNodes(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode[] {
  const result: FakeNode[] = [];
  const walk = (node: FakeNode) => {
    if (predicate(node)) result.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return result;
}

function hasClass(node: FakeNode, className: string): boolean {
  const cls = node.props.class;
  if (typeof cls === 'string') return cls.split(/\s+/).includes(className);
  return false;
}

function clickNode(node: FakeNode): void {
  const handler = node.props.onClick;
  if (typeof handler === 'function') {
    handler({});
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

// Wrap the real compiled FocusTimerCard SFC with a lightweight client render bridge
// (same pattern as insightsWeeklyReport.test.ts) so Vitest's Node environment executes
// FocusTimerCard's real <script setup> bindings (statusLabel, selectPreset, handleFinishEarly, timer).
const FocusTimerCardWithRender = {
  ...FocusTimerCard,
  render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
    const timer = $setup.timer as ReturnType<typeof useFocusTimerStore>;
    const statusLabel = unref($setup.statusLabel as Ref<string> | string);
    const presets = ($setup.PRESETS as PresetOption[]) ?? [];
    const selectPreset = $setup.selectPreset as (preset: PresetOption) => void;
    const handleFinishEarly = $setup.handleFinishEarly as () => Promise<void>;
    const handleTaskChange = $setup.handleTaskChange as (taskId: string | null) => void;
    const handleCompleteLinkedTask = $setup.handleCompleteLinkedTask as () => Promise<void>;
    const taskOptions = unref($setup.taskOptions as Ref<Array<{ label: string; value: string; disabled?: boolean }>> | undefined) ?? [];
    const selectedTaskId = unref(
      ($setup.selectedTaskValue as Ref<string | null> | undefined) ?? timer.linkedTaskId,
    );
    const matchedOption = selectedTaskId
      ? taskOptions.find((option) => option.value === selectedTaskId)
      : null;
    const selectDisplayText = selectedTaskId
      ? (matchedOption?.label ?? String(selectedTaskId))
      : '关联一项今日任务（可选）';

    return h('section', { class: 'focus-card-test-root' }, [
      h('div', { class: 'dial-status' }, statusLabel),
      h(
        'div',
        {
          class: 'task-select-readout',
          'data-value': selectedTaskId ?? '',
          onSelectTask: handleTaskChange,
        },
        selectDisplayText,
      ),
      h(
        'div',
        { class: 'preset-bar' },
        presets.map((preset) =>
          h(
            'button',
            {
              key: preset.label,
              type: 'button',
              class: 'preset-pill',
              onClick: () => selectPreset(preset),
            },
            preset.label,
          ),
        ),
      ),
      timer.saveError
        ? h('span', { role: 'alert' }, '保存失败，已暂停。点 ✓ 重试')
        : null,
      timer.startedAt
        ? h(
            'button',
            {
              type: 'button',
              class: 'finish-or-retry-btn',
              'aria-label': timer.saveError ? '重试保存本次专注记录' : '提前完成并记入今日专注',
              onClick: () => void handleFinishEarly(),
            },
            '✓',
          )
        : null,
      timer.lastCompletedNotice?.mode === 'focus' && timer.lastCompletedNotice?.taskId
        ? h(
            'button',
            {
              type: 'button',
              class: 'complete-linked-task-btn',
              onClick: () => void handleCompleteLinkedTask(),
            },
            '标记完成',
          )
        : null,
    ]);
  },
};

describe('FocusTimerCard status labels, retry flow, and preset locking', () => {
  const storage = new Map<string, string>();
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    storage.clear();
    messageMocks.info.mockReset();
    messageMocks.success.mockReset();
    messageMocks.error.mockReset();
    setActivePinia(createPinia());

    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', { title: '' });
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function makeTask(id: string, title: string): Task {
    return {
      id,
      title,
      description: '',
      status: 'todo',
      priority: 'medium',
      is_today_focus: false,
      due_date: '2026-12-28',
      sort_order: 0,
      estimated_minutes: null,
      completed_at: null,
      cancelled_at: null,
      source_note_id: null,
      source_event_id: null,
      created_at: '2026-12-28T00:00:00.000Z',
      updated_at: '2026-12-28T00:00:00.000Z',
    };
  }

  function mountCard(initialTasks: Task[] = []) {
    const pinia = createPinia();
    setActivePinia(pinia);
    const tasksRef = ref<Task[]>(initialTasks);
    const root: FakeNode = {
      type: 'el',
      tag: 'root',
      text: '',
      props: {},
      children: [],
      parent: null,
    };
    const { createApp } = createFakeRenderer();
    const Host = defineComponent({
      setup() {
        return () =>
          h(FocusTimerCardWithRender, {
            tasks: tasksRef.value,
            completedSessions: 0,
            focusMinutes: 0,
          });
      },
    });
    const app = createApp(Host);
    app.provide(ssrContextKey, { modules: new Set() });
    app.use(pinia);
    app.mount(root);
    cleanups.push(() => app.unmount());

    const timer = useFocusTimerStore(pinia);
    const getStatusText = () => {
      const statusNode = findNodes(root, (n) => n.type === 'el' && hasClass(n, 'dial-status'))[0];
      return statusNode ? collectText(statusNode).trim() : '';
    };
    const getPresetButtons = () =>
      findNodes(root, (n) => n.type === 'el' && n.tag === 'button' && hasClass(n, 'preset-pill'));
    const getRetryOrFinishButton = () =>
      findNodes(root, (n) => n.type === 'el' && hasClass(n, 'finish-or-retry-btn'))[0];
    const getCompleteLinkedTaskButton = () =>
      findNodes(root, (n) => n.type === 'el' && hasClass(n, 'complete-linked-task-btn'))[0];
    const getTaskSelectReadout = () => {
      const node = findNodes(root, (n) => n.type === 'el' && hasClass(n, 'task-select-readout'))[0];
      return {
        text: node ? collectText(node).trim() : '',
        value: String(node?.props['data-value'] ?? ''),
        select: (taskId: string | null) => {
          const fn = node?.props.onSelectTask as ((id: string | null) => void) | undefined;
          fn?.(taskId);
        },
      };
    };
    const getAlertText = () => {
      const alertNode = findNodes(root, (n) => n.type === 'el' && n.props.role === 'alert')[0];
      return alertNode ? collectText(alertNode).trim() : '';
    };

    return {
      root,
      timer,
      tasksRef,
      getStatusText,
      getPresetButtons,
      getRetryOrFinishButton,
      getCompleteLinkedTaskButton,
      getTaskSelectReadout,
      getAlertText,
    };
  }

  it('shows running label only while running and switches to 已暂停 after pause (both focus and break)', async () => {
    const ctx = mountCard();

    expect(ctx.getStatusText()).toBe('待开始');

    ctx.timer.start();
    await nextTick();
    expect(ctx.getStatusText()).toBe('专注中');

    ctx.timer.pause();
    await nextTick();
    expect(ctx.timer.isRunning).toBe(false);
    expect(ctx.timer.hasActiveSession).toBe(true);
    expect(ctx.getStatusText()).toBe('已暂停');

    // Reset to break mode and verify break running -> paused transition
    await ctx.timer.reset(false);
    ctx.timer.setModeAndDuration('break', 5);
    await nextTick();
    expect(ctx.getStatusText()).toBe('休息档');

    ctx.timer.start();
    await nextTick();
    expect(ctx.getStatusText()).toBe('休息中');

    ctx.timer.pause();
    await nextTick();
    expect(ctx.getStatusText()).toBe('已暂停');
  });

  it('shows 保存中 while saving, 保存失败 on error with retry entry, and recovers after retry succeeds', async () => {
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (val: unknown) => void;
    const createFocusSpy = vi
      .spyOn(api, 'createFocusSession')
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    vi.spyOn(api, 'getDashboardToday').mockResolvedValue({} as never);

    const ctx = mountCard();
    ctx.timer.start();
    await nextTick();
    expect(ctx.getStatusText()).toBe('专注中');

    // Trigger finish early -> saving in progress
    const finishPromise = ctx.timer.completeEarly();
    await nextTick();
    expect(ctx.timer.saving).toBe(true);
    expect(ctx.getStatusText()).toBe('保存中');

    // First save fails -> shows 保存失败 (not 专注中) and keeps retry button + alert
    rejectFirst(new Error('network down'));
    await finishPromise;
    await flushMicrotasks();

    expect(ctx.timer.saving).toBe(false);
    expect(ctx.timer.saveError).toBe(true);
    expect(ctx.getStatusText()).toBe('保存失败');
    expect(ctx.getStatusText()).not.toBe('专注中');
    expect(ctx.getAlertText()).toContain('保存失败');

    const retryBtn = ctx.getRetryOrFinishButton();
    expect(retryBtn).toBeDefined();

    // Clicking retry button triggers another save attempt
    clickNode(retryBtn!);
    await nextTick();
    expect(createFocusSpy).toHaveBeenCalledTimes(2);
    expect(ctx.timer.saving).toBe(true);
    expect(ctx.getStatusText()).toBe('保存中');

    resolveSecond({ id: 'session-1' });
    await flushMicrotasks();

    expect(ctx.timer.saving).toBe(false);
    expect(ctx.timer.saveError).toBe(false);
    expect(ctx.timer.hasActiveSession).toBe(false);
    expect(ctx.getStatusText()).toBe('待开始');
    expect(ctx.getAlertText()).toBe('');
  });

  it('shows 保存失败 instead of 专注中 when hydrated with persisted pendingEnd after reload', async () => {
    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: 'sess-pending',
        pendingEnd: '2026-12-27T10:15:00.000Z',
        mode: 'focus',
        plannedMinutes: 25,
        remainingSeconds: 600,
        isRunning: false,
        startedAt: '2026-12-27T10:00:00.000Z',
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [
          { start_at: '2026-12-27T10:00:00.000Z', end_at: '2026-12-27T10:15:00.000Z' },
        ],
        linkedTaskId: null,
        linkedTaskTitle: '',
      }),
    );

    const ctx = mountCard();
    await nextTick();

    expect(ctx.timer.saveError).toBe(true);
    expect(ctx.timer.hasActiveSession).toBe(true);
    expect(ctx.getStatusText()).toBe('保存失败');
    expect(ctx.getStatusText()).not.toBe('专注中');
    expect(ctx.getRetryOrFinishButton()).toBeDefined();
  });

  it('locks preset switching with explicit feedback while paused, saving, or awaiting retry, without altering the session', async () => {
    let rejectSave!: (err: Error) => void;
    vi.spyOn(api, 'createFocusSession').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSave = reject;
        }),
    );

    const ctx = mountCard();
    const presets = ctx.getPresetButtons();
    expect(presets).toHaveLength(4);
    const deep50Preset = presets[1]!;
    const shortBreakPreset = presets[2]!;

    // 1. Paused state: clicking preset shows explicit info and does not mutate session
    ctx.timer.start();
    const initialStartedAt = ctx.timer.startedAt;
    ctx.timer.pause();
    await nextTick();

    clickNode(deep50Preset);
    expect(messageMocks.info).toHaveBeenCalledTimes(1);
    expect(messageMocks.info.mock.calls[0]?.[0]).toContain('请先结束或重置当前计时');
    expect(ctx.timer.mode).toBe('focus');
    expect(ctx.timer.plannedMinutes).toBe(25);
    expect(ctx.timer.startedAt).toBe(initialStartedAt);

    // 2. Saving state: clicking preset shows explicit info and keeps session intact
    const finishPromise = ctx.timer.completeEarly();
    await nextTick();

    clickNode(shortBreakPreset);
    expect(messageMocks.info).toHaveBeenCalledTimes(2);
    expect(messageMocks.info.mock.calls[1]?.[0]).toContain('保存');
    expect(ctx.timer.mode).toBe('focus');
    expect(ctx.timer.plannedMinutes).toBe(25);
    expect(ctx.timer.startedAt).toBe(initialStartedAt);

    // 3. Save error (pending retry) state: clicking preset shows explicit info and keeps session intact
    rejectSave(new Error('timeout'));
    await finishPromise;
    await flushMicrotasks();

    clickNode(shortBreakPreset);
    expect(messageMocks.info).toHaveBeenCalledTimes(3);
    expect(messageMocks.info.mock.calls[2]?.[0]).toContain('重试');
    expect(ctx.timer.mode).toBe('focus');
    expect(ctx.timer.plannedMinutes).toBe(25);
    expect(ctx.timer.startedAt).toBe(initialStartedAt);

    // 4. After reset (idle): preset switching works normally with no lock warning
    await ctx.timer.reset(false);
    await nextTick();
    clickNode(deep50Preset);
    expect(messageMocks.info).toHaveBeenCalledTimes(3);
    expect(ctx.timer.mode).toBe('focus');
    expect(ctx.timer.plannedMinutes).toBe(50);
  });

  it('covers pure status & preset lock helpers across all timer states', () => {
    expect(
      getFocusTimerStatusLabel({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: false,
        startedAt: null,
        saving: false,
        saveError: false,
      }),
    ).toBe('待开始');
    expect(
      getFocusTimerStatusLabel({
        mode: 'break',
        isRunning: false,
        hasActiveSession: false,
        startedAt: null,
        saving: false,
        saveError: false,
      }),
    ).toBe('休息档');
    expect(
      getFocusTimerStatusLabel({
        mode: 'focus',
        isRunning: true,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: false,
      }),
    ).toBe('专注中');
    expect(
      getFocusTimerStatusLabel({
        mode: 'break',
        isRunning: true,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: false,
      }),
    ).toBe('休息中');
    expect(
      getFocusTimerStatusLabel({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: false,
      }),
    ).toBe('已暂停');
    expect(
      getFocusTimerStatusLabel({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: true,
        saveError: false,
      }),
    ).toBe('保存中');
    expect(
      getFocusTimerStatusLabel({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: true,
      }),
    ).toBe('保存失败');

    expect(
      getFocusTimerPresetLockMessage({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: false,
        startedAt: null,
        saving: false,
        saveError: false,
      }),
    ).toBeNull();
    expect(
      getFocusTimerPresetLockMessage({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: false,
      }),
    ).toBe('请先结束或重置当前计时');
    expect(
      getFocusTimerPresetLockMessage({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: true,
        saveError: false,
      }),
    ).toContain('保存');
    expect(
      getFocusTimerPresetLockMessage({
        mode: 'focus',
        isRunning: false,
        hasActiveSession: true,
        startedAt: '2026-12-27T10:00:00.000Z',
        saving: false,
        saveError: true,
      }),
    ).toContain('重试');
  });

  it('renders actual FocusTimerCard template markup for paused and saveError states', async () => {
    const renderSnapshot = async () => {
      const pinia = createPinia();
      setActivePinia(pinia);
      const app = createSSRApp(FocusTimerCard, {
        tasks: [],
        completedSessions: 1,
        focusMinutes: 25,
      });
      app.use(pinia);
      return renderToString(app, { modules: new Set() });
    };

    // Paused state snapshot
    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: 'sess-paused',
        pendingEnd: null,
        mode: 'focus',
        plannedMinutes: 25,
        remainingSeconds: 1200,
        isRunning: false,
        startedAt: '2026-12-27T10:00:00.000Z',
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [],
        linkedTaskId: null,
        linkedTaskTitle: '',
      }),
    );
    const pausedHtml = await renderSnapshot();
    expect(pausedHtml).toContain('已暂停');
    expect(pausedHtml).not.toContain('专注中');
    expect(pausedHtml).toContain('aria-disabled="true"');
    expect(pausedHtml).toContain('title="请先结束或重置当前计时"');

    // Save-error state snapshot
    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: 'sess-err',
        pendingEnd: '2026-12-27T10:15:00.000Z',
        mode: 'focus',
        plannedMinutes: 25,
        remainingSeconds: 600,
        isRunning: false,
        startedAt: '2026-12-27T10:00:00.000Z',
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [],
        linkedTaskId: null,
        linkedTaskTitle: '',
      }),
    );
    const errorHtml = await renderSnapshot();
    expect(errorHtml).toContain('保存失败');
    expect(errorHtml).not.toContain('专注中');
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('重试保存本次专注记录');
  });

  it('clears stale linkedTaskId immediately when the selected task is completed and removed from candidate tasks, allowing task switching and starting focus', async () => {
    const taskA = makeTask('d56562b1-3619-4f2c-a6ff-b53565767cde', '整理周报与复盘数据');
    const taskB = makeTask('84f3bbbc-39d0-4a5e-896d-7f7412f6631e', '评审前端交互细节');

    const ctx = mountCard([taskA, taskB]);
    ctx.getTaskSelectReadout().select(taskA.id);
    await nextTick();

    expect(ctx.timer.linkedTaskId).toBe(taskA.id);
    expect(ctx.getTaskSelectReadout().text).toBe('整理周报与复盘数据');

    // Simulate taskA being completed and removed from today_tasks
    ctx.tasksRef.value = [taskB];
    await flushMicrotasks();

    expect(ctx.timer.linkedTaskId).toBeNull();
    expect(ctx.timer.linkedTaskTitle).toBe('');
    expect(ctx.getTaskSelectReadout().value).toBe('');
    expect(ctx.getTaskSelectReadout().text).toBe('关联一项今日任务（可选）');
    expect(ctx.getTaskSelectReadout().text).not.toContain(taskA.id);

    // Persisted localStorage state is also cleared so a subsequent reload stays clean
    const persisted = JSON.parse(storage.get('daily-cockpit-focus-timer-v1') ?? '{}') as {
      linkedTaskId?: string | null;
      linkedTaskTitle?: string;
    };
    expect(persisted.linkedTaskId).toBeNull();
    expect(persisted.linkedTaskTitle).toBe('');

    // User can immediately switch to taskB and start focusing
    ctx.getTaskSelectReadout().select(taskB.id);
    await nextTick();
    expect(ctx.timer.linkedTaskId).toBe(taskB.id);
    expect(ctx.getTaskSelectReadout().text).toBe('评审前端交互细节');

    ctx.timer.start();
    await nextTick();
    expect(ctx.timer.isRunning).toBe(true);
    expect(ctx.getStatusText()).toBe('专注中');
  });

  it('never renders a raw UUID after reload when localStorage holds a stale completed task ID', async () => {
    const staleId = 'd56562b1-3619-4f2c-a6ff-b53565767cde';
    const remainingTask = makeTask('84f3bbbc-39d0-4a5e-896d-7f7412f6631e', '评审前端交互细节');

    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: null,
        pendingEnd: null,
        mode: 'focus',
        plannedMinutes: 50,
        remainingSeconds: 3000,
        isRunning: false,
        startedAt: null,
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [],
        linkedTaskId: staleId,
        linkedTaskTitle: '已完成的任务',
      }),
    );

    // 1. Real SFC SSR template check (NSelect receives null, not stale UUID)
    const ssrPinia = createPinia();
    setActivePinia(ssrPinia);
    const app = createSSRApp(FocusTimerCard, {
      tasks: [remainingTask],
      completedSessions: 1,
      focusMinutes: 50,
    });
    app.use(ssrPinia);
    const html = await renderToString(app, { modules: new Set() });
    expect(html).not.toContain(staleId);
    expect(html).toContain('关联一项今日任务（可选）');

    // 2. Mounted client check clears store & localStorage even when today_tasks is empty
    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: null,
        pendingEnd: null,
        mode: 'focus',
        plannedMinutes: 50,
        remainingSeconds: 3000,
        isRunning: false,
        startedAt: null,
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [],
        linkedTaskId: staleId,
        linkedTaskTitle: '已完成的任务',
      }),
    );
    const ctx = mountCard([]);
    await flushMicrotasks();

    expect(ctx.timer.linkedTaskId).toBeNull();
    expect(ctx.getTaskSelectReadout().text).toBe('关联一项今日任务（可选）');
    expect(ctx.getTaskSelectReadout().text).not.toContain(staleId);
    const persisted = JSON.parse(storage.get('daily-cockpit-focus-timer-v1') ?? '{}') as {
      linkedTaskId?: string | null;
    };
    expect(persisted.linkedTaskId).toBeNull();
  });

  it('clears linked task when completing from the post-focus banner', async () => {
    const taskA = makeTask('d56562b1-3619-4f2c-a6ff-b53565767cde', '完成设计稿走查');
    vi.spyOn(api, 'createFocusSession').mockResolvedValue({ id: 'sess-1' } as never);
    vi.spyOn(api, 'updateTask').mockResolvedValue({ ...taskA, status: 'done' } as never);
    vi.spyOn(api, 'getDashboardToday').mockResolvedValue({} as never);

    const ctx = mountCard([taskA]);
    ctx.getTaskSelectReadout().select(taskA.id);
    ctx.timer.start();
    await ctx.timer.completeEarly();
    await flushMicrotasks();

    const completeBtn = ctx.getCompleteLinkedTaskButton();
    expect(completeBtn).toBeDefined();

    clickNode(completeBtn!);
    await flushMicrotasks();

    expect(ctx.timer.linkedTaskId).toBeNull();
    expect(ctx.timer.linkedTaskTitle).toBe('');
    expect(ctx.getTaskSelectReadout().text).toBe('关联一项今日任务（可选）');
  });

  it('keeps human-readable task title (never raw UUID) during an active session if the task leaves candidate tasks, and clears once the session ends', async () => {
    const taskA = makeTask('d56562b1-3619-4f2c-a6ff-b53565767cde', '整理周报与复盘数据');
    const ctx = mountCard([taskA]);
    ctx.getTaskSelectReadout().select(taskA.id);
    ctx.timer.start();
    await nextTick();

    // Task leaves today_tasks while session is still active
    ctx.tasksRef.value = [];
    await flushMicrotasks();

    // Active session must keep linkedTaskId for persistence, and UI must show readable title instead of raw UUID
    expect(ctx.timer.linkedTaskId).toBe(taskA.id);
    expect(ctx.getTaskSelectReadout().text).toBe('整理周报与复盘数据');
    expect(ctx.getTaskSelectReadout().text).not.toContain(taskA.id);

    // Once session resets (idle), stale linkedTaskId is cleared automatically
    await ctx.timer.reset(false);
    await flushMicrotasks();

    expect(ctx.timer.linkedTaskId).toBeNull();
    expect(ctx.getTaskSelectReadout().text).toBe('关联一项今日任务（可选）');
  });

  it('syncs linkedTaskTitle on task rename and uses safe fallback label when active session has empty title', async () => {
    const taskA = makeTask('d56562b1-3619-4f2c-a6ff-b53565767cde', '旧任务名称');
    const ctx = mountCard([taskA]);
    ctx.getTaskSelectReadout().select(taskA.id);
    await nextTick();
    expect(ctx.timer.linkedTaskTitle).toBe('旧任务名称');

    // Rename taskA in candidate list
    ctx.tasksRef.value = [{ ...taskA, title: '新任务名称' }];
    await flushMicrotasks();
    expect(ctx.timer.linkedTaskId).toBe(taskA.id);
    expect(ctx.timer.linkedTaskTitle).toBe('新任务名称');
    expect(ctx.getTaskSelectReadout().text).toBe('新任务名称');

    // Edge case: active session hydrated with missing linkedTaskTitle and task absent from today_tasks
    storage.set(
      'daily-cockpit-focus-timer-v1',
      JSON.stringify({
        sessionId: 'sess-empty-title',
        pendingEnd: null,
        mode: 'focus',
        plannedMinutes: 25,
        remainingSeconds: 1200,
        isRunning: false,
        startedAt: '2026-12-28T02:00:00.000Z',
        targetEndMs: null,
        currentIntervalStart: null,
        intervals: [],
        linkedTaskId: taskA.id,
        linkedTaskTitle: '',
      }),
    );
    const activeCtx = mountCard([]);
    await flushMicrotasks();
    expect(activeCtx.timer.linkedTaskId).toBe(taskA.id);
    expect(activeCtx.getTaskSelectReadout().text).toBe('已关联任务');
    expect(activeCtx.getTaskSelectReadout().text).not.toContain(taskA.id);
  });
});
