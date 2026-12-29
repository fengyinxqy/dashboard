import type { Note } from '@dashboard/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  reactive,
  ssrContextKey,
  unref,
  type Ref,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { api } from '@/api/endpoints';

const messageMocks = {
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
};

const routeState = reactive<{ path: string; query: Record<string, string | undefined> }>({
  path: '/notes',
  query: {},
});

const routerMocks = {
  push: vi.fn(async () => {}),
  replace: vi.fn(async (loc: { path?: string; query?: Record<string, string | undefined> }) => {
    routeState.query = { ...(loc.query ?? {}) };
  }),
};

let routeLeaveGuard: (() => Promise<boolean> | boolean) | null = null;

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => routerMocks,
  onBeforeRouteLeave: (guard: () => Promise<boolean> | boolean) => {
    routeLeaveGuard = guard;
  },
}));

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
  NDatePicker: defineComponent({
    name: 'NDatePicker',
    props: { formattedValue: String, type: String, valueFormat: String, clearable: Boolean },
    emits: ['update:formattedValue'],
    setup(props) {
      return () => h('div', { class: 'n-date-picker-stub' }, props.formattedValue ?? '');
    },
  }),
  NDynamicTags: defineComponent({
    name: 'NDynamicTags',
    props: { value: { type: Array, default: () => [] }, size: String, max: Number },
    emits: ['update:value'],
    setup(props) {
      return () =>
        h('div', { class: 'n-dynamic-tags-stub', 'data-tags': JSON.stringify(props.value) });
    },
  }),
  NEmpty: defineComponent({
    name: 'NEmpty',
    props: { description: String, size: String },
    setup(props, { slots }) {
      return () => h('div', { class: 'n-empty-stub' }, [props.description, slots.extra?.()]);
    },
  }),
  NForm: defineComponent({
    name: 'NForm',
    setup(_props, { slots }) {
      return () => h('form', { class: 'n-form-stub' }, [slots.default?.()]);
    },
  }),
  NFormItem: defineComponent({
    name: 'NFormItem',
    props: { label: String },
    setup(props, { slots }) {
      return () => h('div', { class: 'n-form-item-stub' }, [props.label, slots.default?.()]);
    },
  }),
  NInput: defineComponent({
    name: 'NInput',
    props: { value: String, size: String, clearable: Boolean, placeholder: String, maxlength: String },
    emits: ['update:value', 'clear', 'keyup'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          class: 'n-input-stub',
          value: props.value ?? '',
          placeholder: props.placeholder ?? '',
          onInput: (e: { target?: { value?: string } }) => emit('update:value', e.target?.value ?? ''),
        });
    },
  }),
  NModal: defineComponent({
    name: 'NModal',
    props: { show: Boolean, title: String, preset: String, bordered: Boolean },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub', 'data-modal-title': props.title ?? '' }, [
              slots.default?.(),
              slots.footer?.(),
            ])
          : null;
    },
  }),
  NPopconfirm: defineComponent({
    name: 'NPopconfirm',
    emits: ['positive-click'],
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-popconfirm-stub' }, [slots.trigger?.()]);
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: { value: String, options: Array },
    emits: ['update:value'],
    setup(props) {
      return () => h('div', { class: 'n-select-stub' }, props.value ?? '');
    },
  }),
  NSkeleton: defineComponent({
    name: 'NSkeleton',
    setup() {
      return () => h('div', { class: 'n-skeleton-stub' });
    },
  }),
  NSpace: defineComponent({
    name: 'NSpace',
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-space-stub' }, [slots.default?.()]);
    },
  }),
  NSwitch: defineComponent({
    name: 'NSwitch',
    props: { value: Boolean },
    emits: ['update:value'],
    setup() {
      return () => h('button', { class: 'n-switch-stub', type: 'button' });
    },
  }),
  NTag: defineComponent({
    name: 'NTag',
    setup(_props, { slots }) {
      return () => h('span', { class: 'n-tag-stub' }, [slots.default?.()]);
    },
  }),
  useMessage: () => messageMocks,
}));

vi.mock('@/utils/markdown', () => ({
  extractNotePreview: (content: string, maxLen = 60) => content.trim().slice(0, maxLen) || '空便签',
  renderMarkdownSafe: (content: string) => `<p>${content}</p>`,
}));

import NotesView from '@/views/NotesView.vue';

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
  function walk(node: FakeNode) {
    if (predicate(node)) result.push(node);
    for (const child of node.children) walk(child);
  }
  walk(root);
  return result;
}

function hasClass(node: FakeNode, className: string): boolean {
  const cls = node.props.class;
  if (typeof cls === 'string') return cls.split(/\s+/).includes(className);
  if (Array.isArray(cls)) return cls.some((c) => typeof c === 'string' && c.split(/\s+/).includes(className));
  return false;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeNote(overrides: Partial<Note> & { id: string }): Note {
  const now = '2026-12-29T06:00:00.000Z';
  return {
    title: `便签 ${overrides.id}`,
    content: `正文 ${overrides.id}`,
    tags: [],
    pinned: false,
    archived: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

async function flushPromises(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

type WindowListener = (e: unknown) => void;

function createWindowStub() {
  const listeners = new Map<string, Set<WindowListener>>();
  return {
    addEventListener(type: string, fn: WindowListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: WindowListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

// Wrap the real compiled NotesView SFC with a lightweight client render bridge
// (same pattern as focusTimerCard.test.ts) so Vitest's Node environment executes
// NotesView's real <script setup> state, watchers, route guards, and handlers.
const NotesViewWithRender = {
  ...NotesView,
  render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
    const notes = unref($setup.notes as Ref<Note[]>) ?? [];
    const activeNote = unref($setup.activeNote as Ref<Note | null>);
    const activeNoteId = unref($setup.activeNoteId as Ref<string | null>);
    const showArchived = unref($setup.showArchived as Ref<boolean>);
    const selectedTag = unref($setup.selectedTag as Ref<string | null>);
    const allTags = unref($setup.allTags as Ref<string[]>) ?? [];
    const searchQuery = unref($setup.searchQuery as Ref<string> | string) ?? '';
    const draft = $setup.draft as { title: string; content: string; tags: string[] };
    const isDirty = unref($setup.isDirty as Ref<boolean>);
    const saving = unref($setup.saving as Ref<boolean>);
    const convertModalOpen = unref($setup.convertModalOpen as Ref<boolean>);
    const unsavedModalOpen = unref($setup.unsavedModalOpen as Ref<boolean>);
    const unsavedActionLabel = unref($setup.unsavedActionLabel as Ref<string>);
    const lastSaveError = unref($setup.lastSaveError as Ref<string | null>);

    const createNewNote = $setup.createNewNote as () => Promise<void>;
    const selectNote = $setup.selectNote as (note: Note) => Promise<void>;
    const saveActiveNote = $setup.saveActiveNote as () => Promise<boolean>;
    const togglePin = $setup.togglePin as () => Promise<void>;
    const toggleArchive = $setup.toggleArchive as () => Promise<void>;
    const deleteActiveNote = $setup.deleteActiveNote as () => Promise<void>;
    const openConvertModal = $setup.openConvertModal as () => void;
    const handleConvertConfirm = $setup.handleConvertConfirm as () => Promise<void>;
    const handleSelectArchiveTab = $setup.handleSelectArchiveTab as (archived: boolean) => Promise<void>;
    const handleSelectTag = $setup.handleSelectTag as (tag: string | null) => Promise<void>;
    const handleSearch = $setup.handleSearch as () => Promise<void>;
    const handleClearSearch = $setup.handleClearSearch as () => Promise<void>;
    const handleUnsavedModalRetry = $setup.handleUnsavedModalRetry as () => Promise<void>;
    const handleUnsavedModalDiscard = $setup.handleUnsavedModalDiscard as () => void;
    const handleUnsavedModalCancel = $setup.handleUnsavedModalCancel as () => void;
    const handleUnsavedModalVisibility = $setup.handleUnsavedModalVisibility as (v: boolean) => void;

    return h('div', { class: 'notes-view-test-root' }, [
      h('button', { type: 'button', onClick: () => void createNewNote() }, '新建便签'),
      h('input', {
        class: 'search-input',
        value: searchQuery,
        onInput: (e: { target: { value: string } }) => {
          $setup.searchQuery = e.target.value;
        },
        onSearchEnter: () => void handleSearch(),
        onSearchClear: () => {
          $setup.searchQuery = '';
          void handleClearSearch();
        },
      }),
      h(
        'button',
        {
          type: 'button',
          class: 'archive-tab',
          'aria-selected': !showArchived,
          onClick: () => void handleSelectArchiveTab(false),
        },
        '收集箱',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'archive-tab',
          'aria-selected': showArchived,
          onClick: () => void handleSelectArchiveTab(true),
        },
        '已归档',
      ),
      ...allTags.map((tag) =>
        h(
          'button',
          {
            key: tag,
            type: 'button',
            class: 'tag-chip',
            'aria-pressed': selectedTag === tag,
            onClick: () => void handleSelectTag(tag),
          },
          `#${tag}`,
        ),
      ),
      ...notes.map((note) =>
        h(
          'button',
          {
            key: note.id,
            type: 'button',
            class: ['note-row', note.id === activeNoteId ? 'active' : ''],
            'data-note-id': note.id,
            onClick: () => void selectNote(note),
          },
          note.title || note.id,
        ),
      ),
      activeNote
        ? h('section', { class: 'editor-pane', 'data-active-id': activeNote.id }, [
            h(
              'span',
              { class: 'editor-status' },
              saving ? '正在保存…' : isDirty ? '有未保存修改' : '已同步',
            ),
            h('button', { type: 'button', disabled: !isDirty, onClick: () => void saveActiveNote() }, isDirty ? '保存' : '已保存'),
            h('button', { type: 'button', onClick: () => void togglePin() }, '置顶'),
            h('button', { type: 'button', onClick: () => void toggleArchive() }, '归档'),
            h('button', { type: 'button', onClick: () => void deleteActiveNote() }, '删除'),
            h('button', { type: 'button', onClick: () => openConvertModal() }, '转为任务'),
            h('input', {
              class: 'title-input',
              value: draft.title,
              onInput: (e: { target: { value: string } }) => {
                draft.title = e.target.value;
              },
            }),
            h('textarea', {
              class: 'md-textarea',
              value: draft.content,
              onInput: (e: { target: { value: string } }) => {
                draft.content = e.target.value;
              },
            }),
          ])
        : h('div', { class: 'editor-empty' }, '空状态'),
      convertModalOpen
        ? h('div', { 'data-modal-title': '将便签转为待办任务' }, [
            h('button', { type: 'button', onClick: () => void handleConvertConfirm() }, '确认转换'),
          ])
        : null,
      unsavedModalOpen
        ? h(
            'div',
            {
              'data-modal-title': '未保存修改尚未同步',
              'data-action-label': unsavedActionLabel,
              'data-error': lastSaveError ?? '',
              onCloseModal: () => handleUnsavedModalVisibility(false),
            },
            [
              h('button', { type: 'button', onClick: () => handleUnsavedModalCancel() }, '留在此便签'),
              h(
                'button',
                { type: 'button', disabled: saving, onClick: () => handleUnsavedModalDiscard() },
                '放弃修改并继续',
              ),
              h('button', { type: 'button', onClick: () => void handleUnsavedModalRetry() }, '重试保存'),
            ],
          )
        : null,
    ]);
  },
};

const mountedApps: Array<() => void> = [];

function mountNotesView() {
  const renderer = createFakeRenderer();
  const root: FakeNode = { type: 'el', tag: 'root', text: '', props: {}, children: [], parent: null };
  const app = renderer.createApp(NotesViewWithRender);
  app.provide(ssrContextKey, { modules: new Set() });
  app.mount(root);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    app.unmount();
  };
  mountedApps.push(unmount);

  const getTitleInput = () =>
    findNodes(root, (n) => n.tag === 'input' && hasClass(n, 'title-input'))[0];
  const getTextarea = () =>
    findNodes(root, (n) => n.tag === 'textarea' && hasClass(n, 'md-textarea'))[0];
  const getSearchInput = () =>
    findNodes(root, (n) => n.tag === 'input' && hasClass(n, 'search-input'))[0];
  const getNoteRows = () =>
    findNodes(root, (n) => n.tag === 'button' && hasClass(n, 'note-row'));
  const getButtonByText = (text: string) =>
    findNodes(root, (n) => n.tag === 'button' && collectText(n).trim() === text)[0];
  const getUnsavedModal = () =>
    findNodes(root, (n) => n.props['data-modal-title'] === '未保存修改尚未同步')[0];
  const getStatusText = () => {
    const el = findNodes(root, (n) => hasClass(n, 'editor-status'))[0];
    return el ? collectText(el) : '';
  };

  function editContent(value: string) {
    const ta = getTextarea();
    if (!ta) throw new Error('textarea not mounted');
    const onInput = ta.props.onInput as ((e: { target: { value: string } }) => void) | undefined;
    if (!onInput) throw new Error('textarea missing onInput');
    onInput({ target: { value } });
  }

  function editTitle(value: string) {
    const input = getTitleInput();
    if (!input) throw new Error('title input not mounted');
    const onInput = input.props.onInput as ((e: { target: { value: string } }) => void) | undefined;
    if (!onInput) throw new Error('title input missing onInput');
    onInput({ target: { value } });
  }

  function clickNode(node: FakeNode | undefined) {
    if (!node) throw new Error('clickable node not found');
    const onClick = node.props.onClick as ((e?: unknown) => void) | undefined;
    if (!onClick) throw new Error(`node <${node.tag}> missing onClick`);
    onClick({});
  }

  return {
    root,
    unmount,
    getTitleInput,
    getTextarea,
    getSearchInput,
    getNoteRows,
    getButtonByText,
    getUnsavedModal,
    getStatusText,
    editContent,
    editTitle,
    clickNode,
  };
}

describe('NotesView 未保存内容保护与异步竞态', () => {
  let windowStub: ReturnType<typeof createWindowStub>;
  let originalWindow: unknown;

  beforeEach(() => {
    vi.clearAllMocks();
    routeState.path = '/notes';
    routeState.query = {};
    routeLeaveGuard = null;
    originalWindow = (globalThis as Record<string, unknown>).window;
    windowStub = createWindowStub();
    (globalThis as Record<string, unknown>).window = windowStub;
  });

  afterEach(() => {
    while (mountedApps.length > 0) {
      mountedApps.pop()?.();
    }
    vi.restoreAllMocks();
    (globalThis as Record<string, unknown>).window = originalWindow;
  });

  it('真实 SFC 模板可正常 SSR 渲染', async () => {
    const app = createSSRApp(NotesView);
    const html = await renderToString(app);
    expect(html).toContain('闪念与便签');
    expect(html).toContain('新建便签');
  });

  it('切换便签前自动保存当前未保存修改，且再次点击当前便签不会覆写草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始内容A', tags: ['work'] });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: '原始内容B', tags: ['idea'] });

    vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA, noteB], total: 2 });
    const updateSpy = vi.spyOn(api, 'updateNote').mockImplementation(async (id, input) => ({
      ...noteA,
      id,
      title: input.title ?? noteA.title,
      content: input.content ?? noteA.content,
      tags: input.tags ?? noteA.tags,
      updated_at: '2026-12-29T07:00:00.000Z',
    }));

    const view = mountNotesView();
    await flushPromises();

    // 编辑笔记 A
    view.editContent('修改后的A');
    await nextTick();
    expect(view.getStatusText()).toContain('有未保存修改');

    // 再次点击当前已选中的笔记 A，不得覆写草稿
    view.clickNode(view.getNoteRows()[0]);
    await flushPromises();
    expect(view.getTextarea()?.props.value).toBe('修改后的A');
    expect(updateSpy).not.toHaveBeenCalled();

    // 切换到笔记 B：先保存 A，再切到 B
    view.clickNode(view.getNoteRows()[1]);
    await flushPromises();

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith('note-a', {
      title: '笔记A',
      content: '修改后的A',
      tags: ['work'],
    });
    expect(view.getTextarea()?.props.value).toBe('原始内容B');
    expect(view.getStatusText()).toContain('已同步');

    view.unmount();
  });

  it('切换便签时保存失败会保留草稿并弹窗确认：支持留在此便签、重试保存或放弃修改', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始A' });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: '原始B' });

    vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA, noteB], total: 2 });
    const updateSpy = vi
      .spyOn(api, 'updateNote')
      .mockRejectedValueOnce(new Error('网络断开'))
      .mockRejectedValueOnce(new Error('服务不可用'))
      .mockResolvedValueOnce({ ...noteA, content: '未保存的重要草稿' });

    const view = mountNotesView();
    await flushPromises();

    view.editContent('未保存的重要草稿');
    await nextTick();

    // 1. 首次切换失败 -> 留在 A 且弹出确认框
    view.clickNode(view.getNoteRows()[1]);
    await flushPromises();

    expect(view.getUnsavedModal()).toBeTruthy();
    expect(view.getTextarea()?.props.value).toBe('未保存的重要草稿');
    expect(messageMocks.error).toHaveBeenCalledWith('网络断开');

    // 选择「留在此便签」 -> 关闭弹窗，草稿保持原样
    view.clickNode(view.getButtonByText('留在此便签'));
    await flushPromises();
    expect(view.getUnsavedModal()).toBeUndefined();
    expect(view.getTextarea()?.props.value).toBe('未保存的重要草稿');

    // 2. 再次尝试切换并失败 -> 在弹窗中点击「重试保存」成功后自动完成切换
    view.clickNode(view.getNoteRows()[1]);
    await flushPromises();
    expect(view.getUnsavedModal()).toBeTruthy();

    view.clickNode(view.getButtonByText('重试保存'));
    await flushPromises();

    expect(updateSpy).toHaveBeenCalledTimes(3);
    expect(view.getUnsavedModal()).toBeUndefined();
    expect(view.getTextarea()?.props.value).toBe('原始B');

    view.unmount();
  });

  it('新建便签前先保存未保存草稿；保存失败时不会调用 createNote，且可选择放弃修改后继续新建', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始A' });
    const noteNew = makeNote({ id: 'note-new', title: '', content: '' });

    const listSpy = vi
      .spyOn(api, 'listNotes')
      .mockResolvedValueOnce({ data: [noteA], total: 1 })
      .mockResolvedValueOnce({ data: [noteNew, noteA], total: 2 });
    vi.spyOn(api, 'updateNote').mockRejectedValue(new Error('保存失败'));
    const createSpy = vi.spyOn(api, 'createNote').mockResolvedValue(noteNew);

    const view = mountNotesView();
    await flushPromises();

    view.editContent('新建前尚未保存的内容');
    await nextTick();

    view.clickNode(view.getButtonByText('新建便签'));
    await flushPromises();

    expect(createSpy).not.toHaveBeenCalled();
    expect(view.getUnsavedModal()).toBeTruthy();
    expect(view.getTextarea()?.props.value).toBe('新建前尚未保存的内容');

    // 放弃修改并继续 -> 此时才创建新便签并选中
    view.clickNode(view.getButtonByText('放弃修改并继续'));
    await flushPromises();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(view.getTextarea()?.props.value).toBe('');

    view.unmount();
  });

  it('过滤分类、筛选标签与搜索刷新列表前保护未保存编辑，取消时不漂移筛选状态也不覆盖草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始A', tags: ['work'] });

    const listSpy = vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA], total: 1 });
    const updateSpy = vi
      .spyOn(api, 'updateNote')
      .mockRejectedValueOnce(new Error('保存超时'))
      .mockResolvedValueOnce({ ...noteA, content: '筛选前的新内容' });

    const view = mountNotesView();
    await flushPromises();
    expect(listSpy).toHaveBeenCalledTimes(1);

    view.editContent('筛选前的新内容');
    await nextTick();

    // 1. 点击「已归档」时保存失败并选择「留在此便签」：不触发 listNotes，标签态也不切到已归档
    view.clickNode(view.getButtonByText('已归档'));
    await flushPromises();
    expect(view.getUnsavedModal()).toBeTruthy();
    expect(listSpy).toHaveBeenCalledTimes(1);

    view.clickNode(view.getButtonByText('留在此便签'));
    await flushPromises();
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(view.getButtonByText('收集箱')?.props['aria-selected']).toBe(true);
    expect(view.getTextarea()?.props.value).toBe('筛选前的新内容');

    // 2. 点击标签 #work：此时保存成功，再按标签拉取列表
    view.clickNode(view.getButtonByText('#work'));
    await flushPromises();

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(listSpy).toHaveBeenLastCalledWith({
      archived: false,
      tag: 'work',
      q: undefined,
      limit: 200,
    });

    // 3. 搜索框输入并触发搜索/清空前若保存失败且取消，恢复原搜索词并保留草稿
    updateSpy.mockRejectedValueOnce(new Error('网络异常'));
    view.editContent('搜索前未保存');
    await nextTick();
    const searchInput = view.getSearchInput();
    (searchInput?.props.onInput as (e: { target: { value: string } }) => void)({
      target: { value: 'keyword' },
    });
    (searchInput?.props.onSearchEnter as () => void)();
    await flushPromises();
    expect(view.getUnsavedModal()).toBeTruthy();
    view.clickNode(view.getButtonByText('留在此便签'));
    await flushPromises();
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(view.getSearchInput()?.props.value).toBe('');
    expect(view.getTextarea()?.props.value).toBe('搜索前未保存');

    view.unmount();
  });

  it('置顶与归档前会先保存未保存内容，保存失败时不会丢失草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始A' });
    vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA], total: 1 });
    const updateSpy = vi
      .spyOn(api, 'updateNote')
      .mockRejectedValueOnce(new Error('保存失败'))
      .mockResolvedValueOnce({ ...noteA, content: '置顶前修改' })
      .mockResolvedValueOnce({ ...noteA, content: '置顶前修改', pinned: true });

    const view = mountNotesView();
    await flushPromises();

    view.editContent('置顶前修改');
    await nextTick();

    // 首次点击置顶：保存失败，不发 pinned 更新，选择留在此便签
    view.clickNode(view.getButtonByText('置顶'));
    await flushPromises();
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(view.getUnsavedModal()).toBeTruthy();
    view.clickNode(view.getButtonByText('留在此便签'));
    await flushPromises();
    expect(view.getTextarea()?.props.value).toBe('置顶前修改');

    // 再次点击置顶：先保存内容，再更新 pinned
    view.clickNode(view.getButtonByText('置顶'));
    await flushPromises();
    expect(updateSpy).toHaveBeenNthCalledWith(2, 'note-a', {
      title: '笔记A',
      content: '置顶前修改',
      tags: [],
    });
    expect(updateSpy).toHaveBeenNthCalledWith(3, 'note-a', { pinned: true });

    view.unmount();
  });

  it('路由离开与关闭页面（beforeunload）均保护未保存编辑', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: '原始A' });
    vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA], total: 1 });
    const updateSpy = vi
      .spyOn(api, 'updateNote')
      .mockRejectedValueOnce(new Error('后端离线'))
      .mockResolvedValueOnce({ ...noteA, content: '准备离开前的内容' });

    const view = mountNotesView();
    await flushPromises();

    // 干净状态下 beforeunload 不拦截
    const cleanUnload = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    windowStub.dispatch('beforeunload', cleanUnload);
    expect(cleanUnload.preventDefault).not.toHaveBeenCalled();

    // 产生未保存修改后 beforeunload 触发拦截
    view.editContent('准备离开前的内容');
    await nextTick();

    const dirtyUnload = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    windowStub.dispatch('beforeunload', dirtyUnload);
    expect(dirtyUnload.preventDefault).toHaveBeenCalledTimes(1);
    expect(dirtyUnload.returnValue).toBe('');

    // 路由离开：保存失败 -> 选择「留在此便签」返回 false 阻止离开
    expect(routeLeaveGuard).toBeTypeOf('function');
    const leavePromise1 = Promise.resolve(routeLeaveGuard!());
    await flushPromises();
    expect(view.getUnsavedModal()).toBeTruthy();

    view.clickNode(view.getButtonByText('留在此便签'));
    expect(await leavePromise1).toBe(false);
    expect(view.getTextarea()?.props.value).toBe('准备离开前的内容');

    // 再次离开：自动保存成功后返回 true 允许放行
    const leaveResult2 = await routeLeaveGuard!();
    expect(leaveResult2).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(2);

    // 卸载后移除 beforeunload 与 keydown 监听
    view.unmount();
    expect(windowStub.listenerCount('beforeunload')).toBe(0);
    expect(windowStub.listenerCount('keydown')).toBe(0);
  });

  it('异步竞态 1：保存请求进行中用户继续输入，返回旧响应时绝不静默覆盖新草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: 'v0' });
    vi.spyOn(api, 'listNotes').mockResolvedValue({ data: [noteA], total: 1 });

    const saveDeferred = deferred<Note>();
    vi.spyOn(api, 'updateNote').mockReturnValueOnce(saveDeferred.promise);

    const view = mountNotesView();
    await flushPromises();

    view.editContent('v1');
    await nextTick();

    // 触发手动保存（保持 pending）
    view.clickNode(view.getButtonByText('保存'));
    await nextTick();

    // 保存进行中 beforeunload 也应拦截
    const savingUnload = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    windowStub.dispatch('beforeunload', savingUnload);
    expect(savingUnload.preventDefault).toHaveBeenCalledTimes(1);

    // 保存尚未返回期间，用户继续输入 v2
    view.editContent('v2');
    await nextTick();

    // v1 的响应回来
    saveDeferred.resolve({ ...noteA, content: 'v1', updated_at: '2026-12-29T07:01:00.000Z' });
    await flushPromises();

    // 草稿必须保留 v2，且仍标记为有未保存修改
    expect(view.getTextarea()?.props.value).toBe('v2');
    expect(view.getStatusText()).toContain('有未保存修改');

    view.unmount();
  });

  it('异步竞态 2：保存中连续点击 B 再点 C 只发一次保存并停在 C；乱序 listNotes 返回不会覆盖新列表与草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: 'A0' });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: 'B0' });
    const noteC = makeNote({ id: 'note-c', title: '笔记C', content: 'C0' });

    const slowList = deferred<{ data: Note[]; total: number }>();
    const fastList = deferred<{ data: Note[]; total: number }>();

    const listSpy = vi
      .spyOn(api, 'listNotes')
      .mockReturnValueOnce(Promise.resolve({ data: [noteA, noteB, noteC], total: 3 }))
      .mockReturnValueOnce(slowList.promise)
      .mockReturnValueOnce(fastList.promise);

    const saveDeferred = deferred<Note>();
    const updateSpy = vi.spyOn(api, 'updateNote').mockReturnValueOnce(saveDeferred.promise);

    const view = mountNotesView();
    await flushPromises();

    // 编辑 A 后快速连点 B -> C
    view.editContent('A1');
    await nextTick();

    view.clickNode(view.getNoteRows()[1]); // 点 B
    await nextTick();
    view.clickNode(view.getNoteRows()[2]); // 立即点 C
    await nextTick();

    expect(updateSpy).toHaveBeenCalledTimes(1);

    saveDeferred.resolve({ ...noteA, content: 'A1' });
    await flushPromises();

    // 应落在最后点击的 C
    expect(view.getTextarea()?.props.value).toBe('C0');

    // 触发两次筛选请求，让第 2 次先返回、第 1 次后返回
    view.clickNode(view.getButtonByText('已归档'));
    await nextTick();
    view.clickNode(view.getButtonByText('收集箱'));
    await nextTick();
    expect(listSpy).toHaveBeenCalledTimes(3);

    fastList.resolve({ data: [noteC], total: 1 });
    await flushPromises();
    expect(view.getTextarea()?.props.value).toBe('C0');

    // 用户开始编辑 C，此时迟到的旧列表响应回来
    view.editContent('C_unsaved');
    await nextTick();

    slowList.resolve({ data: [noteB], total: 1 });
    await flushPromises();

    // 乱序旧列表被丢弃，且 C 的未保存草稿完全保留
    expect(view.getTextarea()?.props.value).toBe('C_unsaved');

    view.unmount();
  });

  it('异步竞态 3：列表刷新进行中用户开始编辑不会被覆写；转为任务时保存失败不会继续转换', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: 'A0' });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: 'B0' });

    const refreshDeferred = deferred<{ data: Note[]; total: number }>();
    vi.spyOn(api, 'listNotes')
      .mockResolvedValueOnce({ data: [noteA, noteB], total: 2 })
      .mockReturnValueOnce(refreshDeferred.promise);

    const view = mountNotesView();
    await flushPromises();

    // 干净状态下触发搜索刷新（请求 pending）
    const searchInput = view.getSearchInput();
    (searchInput?.props.onSearchEnter as () => void)();
    await nextTick();

    // 刷新尚未返回时，用户开始在 A 中输入
    view.editContent('刷新期间输入的新内容');
    await nextTick();

    // 刷新返回另一份列表
    refreshDeferred.resolve({ data: [noteB], total: 1 });
    await flushPromises();

    // A 的未保存草稿不得被 B 覆盖
    expect(view.getTextarea()?.props.value).toBe('刷新期间输入的新内容');

    // 转为任务时若保存失败，不得调用 convertNoteToTask
    vi.spyOn(api, 'updateNote').mockRejectedValueOnce(new Error('保存失败'));
    const convertSpy = vi.spyOn(api, 'convertNoteToTask').mockResolvedValue({
      task: {} as never,
      note: noteA,
    });

    view.clickNode(view.getButtonByText('转为任务'));
    await nextTick();
    view.clickNode(view.getButtonByText('确认转换'));
    await flushPromises();

    expect(convertSpy).not.toHaveBeenCalled();
    expect(view.getTextarea()?.props.value).toBe('刷新期间输入的新内容');

    view.unmount();
  });

  it('异步竞态 4：删除便签时若有在途保存，迟到的保存响应不会覆盖切换后的新便签草稿', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: 'A0' });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: 'B0' });

    vi.spyOn(api, 'listNotes')
      .mockResolvedValueOnce({ data: [noteA, noteB], total: 2 })
      .mockResolvedValueOnce({ data: [noteB], total: 1 });

    const saveDeferred = deferred<Note>();
    vi.spyOn(api, 'updateNote').mockReturnValueOnce(saveDeferred.promise);
    vi.spyOn(api, 'deleteNote').mockResolvedValueOnce(undefined);

    const view = mountNotesView();
    await flushPromises();

    view.editContent('A1');
    await nextTick();
    view.clickNode(view.getButtonByText('保存'));
    await nextTick();

    // 保存未返回时删除 A -> 切到 B
    view.clickNode(view.getButtonByText('删除'));
    await flushPromises();
    expect(view.getTextarea()?.props.value).toBe('B0');

    // A 的在途保存迟到返回，不得污染 B
    saveDeferred.resolve({ ...noteA, content: 'A1' });
    await flushPromises();
    expect(view.getTextarea()?.props.value).toBe('B0');

    view.unmount();
  });

  it('路由 query 变更（?id=... 与 ?new=1）同样在切换或新建前保护未保存修改', async () => {
    const noteA = makeNote({ id: 'note-a', title: '笔记A', content: 'A0' });
    const noteB = makeNote({ id: 'note-b', title: '笔记B', content: 'B0' });
    const noteNew = makeNote({ id: 'note-new', title: '', content: '' });

    vi.spyOn(api, 'listNotes')
      .mockResolvedValueOnce({ data: [noteA, noteB], total: 2 })
      .mockResolvedValueOnce({ data: [noteA, noteB], total: 2 })
      .mockResolvedValueOnce({ data: [noteNew, noteA, noteB], total: 3 });

    const updateSpy = vi
      .spyOn(api, 'updateNote')
      .mockResolvedValueOnce({ ...noteA, content: '从命令面板切换前的内容' })
      .mockResolvedValueOnce({ ...noteB, content: '快捷新建前保存的内容' });
    const createSpy = vi.spyOn(api, 'createNote').mockResolvedValueOnce(noteNew);

    const view = mountNotesView();
    await flushPromises();

    view.editContent('从命令面板切换前的内容');
    await nextTick();

    // 模拟 CommandPalette 跳转到 /notes?id=note-b
    routeState.query = { id: 'note-b' };
    await flushPromises();

    expect(updateSpy).toHaveBeenNthCalledWith(1, 'note-a', {
      title: '笔记A',
      content: '从命令面板切换前的内容',
      tags: [],
    });
    expect(view.getTextarea()?.props.value).toBe('B0');

    // 编辑 B 后模拟 Ctrl+K 快捷新建 /notes?new=1
    view.editContent('快捷新建前保存的内容');
    await nextTick();
    routeState.query = { new: '1' };
    await flushPromises();

    expect(updateSpy).toHaveBeenNthCalledWith(2, 'note-b', {
      title: '笔记B',
      content: '快捷新建前保存的内容',
      tags: [],
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(view.getTextarea()?.props.value).toBe('');

    view.unmount();
  });
});
