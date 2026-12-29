import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  ssrContextKey,
  unref,
  type Ref,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { ApiError } from '@/api/client';
import { api, type ImportDataResult } from '@/api/endpoints';
import { useDashboardStore } from '@/stores/dashboard';

interface DialogWarningOptions {
  title?: string;
  content?: string;
  positiveText?: string;
  negativeText?: string;
  onPositiveClick?: () => unknown;
  onNegativeClick?: () => unknown;
  onClose?: () => unknown;
  onMaskClick?: () => unknown;
  onEsc?: () => unknown;
}

const messageMocks = {
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
};

const dialogMocks = {
  warning: vi.fn<(options: DialogWarningOptions) => void>(),
};

vi.mock('naive-ui', () => ({
  NAlert: defineComponent({
    name: 'NAlert',
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-alert-stub' }, [slots.default?.()]);
    },
  }),
  NButton: defineComponent({
    name: 'NButton',
    props: { loading: Boolean, disabled: Boolean, type: String, secondary: Boolean },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            'data-loading': props.loading ? 'true' : 'false',
            onClick: (e: unknown) => {
              if (!props.disabled && !props.loading) emit('click', e);
            },
          },
          [slots.icon?.(), slots.default?.()],
        );
    },
  }),
  NModal: defineComponent({
    name: 'NModal',
    props: { show: Boolean, title: String },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub', 'data-title': props.title ?? '' }, [
              props.title ? h('div', { class: 'n-modal-title' }, props.title) : null,
              slots.default?.(),
            ])
          : null;
    },
  }),
  NRadio: defineComponent({
    name: 'NRadio',
    props: { value: String },
    setup(_props, { slots }) {
      return () => h('label', { class: 'n-radio-stub' }, [slots.default?.()]);
    },
  }),
  NRadioGroup: defineComponent({
    name: 'NRadioGroup',
    props: { value: String },
    emits: ['update:value'],
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-radio-group-stub' }, [slots.default?.()]);
    },
  }),
  NSpace: defineComponent({
    name: 'NSpace',
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-space-stub' }, [slots.default?.()]);
    },
  }),
  useMessage: () => messageMocks,
  useDialog: () => dialogMocks,
}));

import DataBackupModal from '@/components/DataBackupModal.vue';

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

function findNode(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode | undefined {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return undefined;
}

async function flushPromises(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function createJsonFileEvent(payload: unknown): Event {
  const text = JSON.stringify(payload);
  const input = {
    value: 'backup.json',
    files: [
      {
        text: async () => text,
      },
    ],
  };
  return { target: input } as unknown as Event;
}

const DataBackupModalWithRender = {
  ...DataBackupModal,
  render(_ctx: unknown, _cache: unknown, _props: unknown, $setup: Record<string, unknown>) {
    const importing = unref($setup.importing as Ref<boolean> | boolean);
    const importMode = unref($setup.importMode as Ref<'merge' | 'replace'> | 'merge' | 'replace');
    const handleFileChange = $setup.handleFileChange as (e: Event) => Promise<void>;

    return h('div', { class: 'backup-modal-test-root' }, [
      h('button', {
        type: 'button',
        class: 'mode-merge-btn',
        onClick: () => {
          $setup.importMode = 'merge';
        },
      }),
      h('button', {
        type: 'button',
        class: 'mode-replace-btn',
        onClick: () => {
          $setup.importMode = 'replace';
        },
      }),
      h('button', {
        type: 'button',
        class: 'import-btn',
        disabled: Boolean(importing),
        'data-loading': importing ? 'true' : 'false',
        'data-mode': importMode,
      }),
      h('input', {
        class: 'file-input',
        type: 'file',
        onChange: (e: Event) => void handleFileChange(e),
      }),
    ]);
  },
};

const mountedApps: Array<() => void> = [];

function mountBackupModal() {
  const renderer = createFakeRenderer();
  const root: FakeNode = { type: 'el', tag: 'root', text: '', props: {}, children: [], parent: null };
  const emittedShow: boolean[] = [];

  const Host = defineComponent({
    setup() {
      return () =>
        h(DataBackupModalWithRender as never, {
          show: true,
          'onUpdate:show': (value: boolean) => {
            emittedShow.push(value);
          },
        });
    },
  });

  const app = renderer.createApp(Host);
  app.provide(ssrContextKey, { modules: new Set() });
  app.mount(root);

  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    app.unmount();
  };
  mountedApps.push(unmount);

  const getImportBtn = () => findNode(root, (n) => n.props.class === 'import-btn');
  const getFileInput = () => findNode(root, (n) => n.props.class === 'file-input');

  function setMode(mode: 'merge' | 'replace') {
    const btn = findNode(root, (n) => n.props.class === `mode-${mode}-btn`);
    (btn?.props.onClick as (() => void) | undefined)?.();
  }

  async function pickRawEvent(event: Event) {
    const input = getFileInput();
    (input?.props.onChange as ((e: Event) => void) | undefined)?.(event);
    await flushPromises();
  }

  async function pickFile(payload: unknown = { version: 1, data: {} }) {
    await pickRawEvent(createJsonFileEvent(payload));
  }

  return {
    emittedShow,
    getImportBtn,
    setMode,
    pickFile,
    pickRawEvent,
    unmount,
  };
}

describe('DataBackupModal JSON 导入弹窗行为回归', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    vi.spyOn(useDashboardStore(), 'fetchToday').mockResolvedValue(undefined);
  });

  afterEach(() => {
    while (mountedApps.length > 0) {
      mountedApps.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('replace 模式取消或关闭二次确认后恢复可操作，并可再次选择文件重试', async () => {
    const importSpy = vi.spyOn(api, 'importData').mockResolvedValue({
      mode: 'replace',
      counts: { tasks: 2 },
      snapshot_created: true,
      snapshot_file: 'dashboard-pre-import-20261229.db',
    });

    const modal = mountBackupModal();
    modal.setMode('replace');
    await nextTick();

    // 1. 选文件弹出确认框后点击「取消」
    await modal.pickFile({ version: 1, data: { tasks: [] } });
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const firstDialog = dialogMocks.warning.mock.calls[0]![0];
    firstDialog.onNegativeClick?.();
    await flushPromises();

    expect(importSpy).not.toHaveBeenCalled();
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.getImportBtn()?.props.disabled).toBe(false);

    // 2. 再次选文件后直接关闭确认框（onClose）与点击遮罩（onMaskClick）
    await modal.pickFile({ version: 1, data: { tasks: [] } });
    expect(dialogMocks.warning).toHaveBeenCalledTimes(2);
    const secondDialog = dialogMocks.warning.mock.calls[1]![0];
    secondDialog.onClose?.();
    await flushPromises();

    expect(importSpy).not.toHaveBeenCalled();
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.getImportBtn()?.props.disabled).toBe(false);

    await modal.pickFile({ version: 1, data: { tasks: [] } });
    expect(dialogMocks.warning).toHaveBeenCalledTimes(3);
    dialogMocks.warning.mock.calls[2]![0].onMaskClick?.();
    await flushPromises();

    expect(importSpy).not.toHaveBeenCalled();
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.getImportBtn()?.props.disabled).toBe(false);

    // 3. 第四次选文件并确认 -> 正常完成覆盖恢复
    await modal.pickFile({ version: 1, data: { tasks: [] } });
    expect(dialogMocks.warning).toHaveBeenCalledTimes(4);
    const fourthDialog = dialogMocks.warning.mock.calls[3]![0];
    await fourthDialog.onPositiveClick?.();
    await flushPromises();

    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.emittedShow).toEqual([false]);
  });

  it('merge 导入完成后按钮恢复可操作状态，不滞留在 loading', async () => {
    const importSpy = vi.spyOn(api, 'importData').mockResolvedValue({
      mode: 'merge',
      counts: { tasks: 1, notes: 2 },
      snapshot_created: false,
    });

    const modal = mountBackupModal();
    modal.setMode('merge');
    await nextTick();

    await modal.pickFile({ version: 1, data: {} });

    expect(importSpy).toHaveBeenCalledWith({ version: 1, data: {} }, 'merge');
    expect(messageMocks.success).toHaveBeenCalledWith('已合并导入 3 条记录');
    expect(modal.emittedShow).toEqual([false]);
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.getImportBtn()?.props.disabled).toBe(false);
  });

  it('replace 返回 409 冲突错误时正常弹出错误提示，不误报成功且恢复可操作', async () => {
    const conflictError = new ApiError(
      409,
      'CONFLICT',
      '存在备份未覆盖的记录（daily_plans、ai_delegations），已拒绝覆盖导入',
    );
    vi.spyOn(api, 'importData').mockRejectedValue(conflictError);

    const modal = mountBackupModal();
    modal.setMode('replace');
    await nextTick();

    await modal.pickFile({ version: 1, data: {} });
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const confirmOpts = dialogMocks.warning.mock.calls[0]![0];
    await confirmOpts.onPositiveClick?.();
    await flushPromises();

    expect(messageMocks.success).not.toHaveBeenCalled();
    expect(messageMocks.error).toHaveBeenCalledWith(conflictError.message);
    expect(modal.emittedShow).toEqual([]);
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
    expect(modal.getImportBtn()?.props.disabled).toBe(false);
  });

  it('replace 成功但服务端未生成快照时，不声称已留存快照', async () => {
    const noSnapshotResult: ImportDataResult = {
      mode: 'replace',
      counts: { tasks: 4, notes: 1 },
      snapshot_created: false,
    };
    vi.spyOn(api, 'importData').mockResolvedValue(noSnapshotResult);

    const modal = mountBackupModal();
    modal.setMode('replace');
    await nextTick();

    await modal.pickFile({ version: 1, data: {} });
    const confirmOpts = dialogMocks.warning.mock.calls[0]![0];
    await confirmOpts.onPositiveClick?.();
    await flushPromises();

    expect(messageMocks.error).not.toHaveBeenCalled();
    expect(messageMocks.success).toHaveBeenCalledTimes(1);
    const successText = String(messageMocks.success.mock.calls[0]?.[0] ?? '');
    expect(successText).toContain('已覆盖恢复 5 条记录');
    expect(successText).toContain('未生成快照');
    expect(successText).not.toContain('已自动留存覆盖前快照');
    expect(modal.getImportBtn()?.props['data-loading']).toBe('false');
  });

  it('读取文件前固定 mode：异步读取或等待确认期间切换模式不会漂移', async () => {
    const importSpy = vi.spyOn(api, 'importData').mockResolvedValue({
      mode: 'replace',
      counts: { tasks: 1 },
      snapshot_created: true,
      snapshot_file: 'dashboard-pre-import-20261229.db',
    });

    const modal = mountBackupModal();
    modal.setMode('replace');
    await nextTick();

    let resolveFileText!: (text: string) => void;
    const pendingFileEvent = {
      target: {
        value: 'backup.json',
        files: [
          {
            text: () =>
              new Promise<string>((resolve) => {
                resolveFileText = resolve;
              }),
          },
        ],
      },
    } as unknown as Event;

    // 触发文件读取（尚未 resolve）
    const modalRootInput = modal.getImportBtn();
    expect(modalRootInput?.props['data-mode']).toBe('replace');
    await modal.pickRawEvent(pendingFileEvent);

    // 读取期间用户把模式切成了 merge
    modal.setMode('merge');
    await nextTick();
    resolveFileText(JSON.stringify({ version: 1, data: {} }));
    await flushPromises();

    // 仍应按开始读取前锁定的 replace 弹出确认，并以 replace 调用接口
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const confirmOpts = dialogMocks.warning.mock.calls[0]![0];
    expect(confirmOpts.content).toContain('不影响 AI 模型配置');
    await confirmOpts.onPositiveClick?.();
    await flushPromises();

    expect(importSpy).toHaveBeenCalledWith({ version: 1, data: {} }, 'replace');
    expect(messageMocks.success).toHaveBeenCalledWith(
      '已覆盖恢复 1 条记录（已自动留存覆盖前快照 dashboard-pre-import-20261229.db）',
    );
  });

  it('api.importData 正确解析服务端 meta.snapshot_created 与 meta.snapshot_file', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { mode: 'replace', counts: { tasks: 2 } },
            meta: { snapshot_created: true, snapshot_file: 'dashboard-pre-import-1.db' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { mode: 'replace', counts: { tasks: 2 } },
            meta: { snapshot_created: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const withSnap = await api.importData({ version: 1, data: {} }, 'replace');
    expect(withSnap).toEqual({
      mode: 'replace',
      counts: { tasks: 2 },
      snapshot_created: true,
      snapshot_file: 'dashboard-pre-import-1.db',
    });

    const withoutSnap = await api.importData({ version: 1, data: {} }, 'replace');
    expect(withoutSnap).toEqual({
      mode: 'replace',
      counts: { tasks: 2 },
      snapshot_created: false,
      snapshot_file: undefined,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('真实模板 SSR 渲染包含准确的覆盖清空范围说明', async () => {
    const app = createSSRApp(DataBackupModal, { show: true });
    app.use(createPinia());
    const html = await renderToString(app);
    expect(html).toContain('数据备份与恢复');
    expect(html).toContain('导出快照（JSON，部分数据）');
  });
});
