import type { AiDelegation } from '@dashboard/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSSRApp, defineComponent, h, onServerPrefetch } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { api } from '@/api/endpoints';
import {
  formatSyncTimestamp,
  getBlockingNotice,
  getDelegationStatusGuidance,
  getDeliverableRefs,
  getMissingRemoteLinkHint,
  isRawRemoteCommentOrTruncated,
  normalizeExternalUrl,
} from '@/utils/aiDelegationDetail';

const messageMocks = {
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
};

vi.mock('naive-ui', () => ({
  NAlert: defineComponent({
    name: 'NAlert',
    props: { type: String, title: String, bordered: Boolean },
    setup(props, { slots, attrs }) {
      return () =>
        h(
          'div',
          { ...attrs, class: ['n-alert-stub', props.type], 'data-alert-title': props.title },
          [props.title ? h('div', { class: 'n-alert-title' }, props.title) : null, slots.default?.()],
        );
    },
  }),
  NButton: defineComponent({
    name: 'NButton',
    props: {
      tag: { type: String, default: 'button' },
      href: String,
      target: String,
      rel: String,
      type: String,
      size: String,
      secondary: Boolean,
      block: Boolean,
      loading: Boolean,
      disabled: Boolean,
    },
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () => {
        if (props.tag === 'a') {
          return h(
            'a',
            {
              ...attrs,
              href: props.href,
              target: props.target,
              rel: props.rel,
            },
            [slots.icon?.(), slots.default?.()],
          );
        }
        return h(
          'button',
          {
            ...attrs,
            type: 'button',
            disabled: props.disabled,
            onClick: (e: unknown) => emit('click', e),
          },
          [slots.icon?.(), slots.default?.()],
        );
      };
    },
  }),
  NCheckbox: defineComponent({
    name: 'NCheckbox',
    props: { checked: Boolean },
    setup(_props, { slots }) {
      return () => h('label', { class: 'n-checkbox-stub' }, [slots.default?.()]);
    },
  }),
  NDrawer: defineComponent({
    name: 'NDrawer',
    props: { show: Boolean, placement: String, width: Number },
    setup(props, { slots }) {
      return () => (props.show ? h('div', { class: 'n-drawer-stub' }, [slots.default?.()]) : null);
    },
  }),
  NDrawerContent: defineComponent({
    name: 'NDrawerContent',
    props: { title: String, closable: Boolean },
    setup(props, { slots }) {
      return () =>
        h('div', { class: 'n-drawer-content-stub' }, [
          h('header', props.title),
          slots.default?.(),
        ]);
    },
  }),
  NImage: defineComponent({
    name: 'NImage',
    props: {
      src: String,
      alt: String,
      objectFit: String,
      lazy: Boolean,
      showToolbarTooltip: Boolean,
    },
    setup(props, { slots, attrs }) {
      return () =>
        h('div', { ...attrs, class: ['n-image-stub'] }, [
          h('img', { src: props.src, alt: props.alt }),
          slots.error ? h('div', { class: 'n-image-error-slot-stub' }, [slots.error()]) : null,
        ]);
    },
  }),
  NImageGroup: defineComponent({
    name: 'NImageGroup',
    props: { showToolbarTooltip: Boolean },
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-image-group-stub' }, [slots.default?.()]);
    },
  }),
  NInput: defineComponent({
    name: 'NInput',
    props: { value: String, type: String, placeholder: String },
    setup(props) {
      return () => h('textarea', { placeholder: props.placeholder }, props.value ?? '');
    },
  }),
  NPopconfirm: defineComponent({
    name: 'NPopconfirm',
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-popconfirm-stub' }, [slots.trigger?.()]);
    },
  }),
  NSkeleton: defineComponent({
    name: 'NSkeleton',
    setup() {
      return () => h('div', { class: 'n-skeleton-stub' });
    },
  }),
  NTag: defineComponent({
    name: 'NTag',
    props: { type: String, size: String, bordered: Boolean },
    setup(props, { slots, attrs }) {
      return () => h('span', { ...attrs, class: ['n-tag-stub', props.type] }, [slots.default?.()]);
    },
  }),
  useMessage: () => messageMocks,
}));

import AiDelegationDetailDrawer from '@/components/AiDelegationDetailDrawer.vue';

const LONG_MARKDOWN_SNIPPET = [
  '## 一、评估对象界定与官方入口（核查日期：2026-12-27）',
  '',
  '- **Orca（明确选定）**：官网 **[https://orca.dev/](https://orca.dev/)**',
  '- **Multica**：面向人机混合团队的工作台',
  '> **评估方式**：三者核心共性均为 **BYOS / ...',
].join('\n');

function makeDelegation(overrides: Partial<AiDelegation> = {}): AiDelegation {
  const now = '2026-12-27T12:55:00.000Z';
  return {
    id: 'del-1',
    request_id: 'req-1',
    source_task_id: null,
    title: '对比一下multica、orca、t3code等有什么区别和优缺点',
    description: '对比三款工具优缺点',
    expected_deliverable: '提交可验收的对比结论',
    project_id: 'proj-1',
    assignee_id: 'agent-1',
    assignee_type: 'agent',
    status: 'pending_acceptance',
    remote_issue_id: 'issue-uuid-57',
    remote_issue_identifier: 'ARIE-57',
    remote_issue_url: 'https://multica.ai/ariel/issues/ARIE-57',
    remote_status: 'in_review',
    remote_status_category: 'in_review',
    remote_updated_at: now,
    last_synced_at: now,
    last_sync_error: null,
    latest_progress: LONG_MARKDOWN_SNIPPET,
    blocking_reason: null,
    result_summary: LONG_MARKDOWN_SNIPPET,
    result_refs: [
      {
        type: 'issue',
        url: 'https://multica.ai/ariel/issues/ARIE-57',
        title: 'ARIE-57 对比一下multica、orca、t3code',
      },
      {
        type: 'attachment',
        url: 'https://static.multica.ai/workspaces/demo/compare.html',
        title: 'multica-orca-t3code-compare.html',
      },
    ],
    has_result: true,
    error: null,
    attempts: 1,
    accessible: true,
    archived_at: null,
    returned_to_self_at: null,
    dispatched_at: now,
    created_at: now,
    updated_at: now,
    feedbacks: [],
    ...overrides,
  };
}

// Execute the real compiled SFC setup + template after awaiting loadDetail() during SSR prefetch.
const HydratedDetailDrawer = {
  ...AiDelegationDetailDrawer,
  setup(props: Record<string, unknown>, ctx: Record<string, unknown>) {
    const setupFn = AiDelegationDetailDrawer.setup as (
      p: Record<string, unknown>,
      c: Record<string, unknown>,
    ) => Record<string, unknown>;
    const state = setupFn(props, ctx);
    onServerPrefetch(async () => {
      if (typeof state.loadDetail === 'function') {
        await (state.loadDetail as () => Promise<void>)();
      }
    });
    return state;
  },
};

async function renderHydratedDrawerHtml(delegation: AiDelegation): Promise<string> {
  const pinia = createPinia();
  setActivePinia(pinia);
  vi.spyOn(api, 'getAiDelegation').mockResolvedValue(delegation);

  const app = createSSRApp(HydratedDetailDrawer, {
    show: true,
    delegationId: delegation.id,
  });
  app.use(pinia);
  return renderToString(app, { modules: new Set() });
}

function extractHrefs(html: string): string[] {
  const matches = html.matchAll(/href="([^"]*)"/g);
  return Array.from(matches, (m) => m[1] ?? '');
}

describe('aiDelegationDetail helpers', () => {
  it('validates external URLs strictly to http/https', () => {
    expect(normalizeExternalUrl('https://multica.ai/issues/ARIE-57')).toBe(
      'https://multica.ai/issues/ARIE-57',
    );
    expect(normalizeExternalUrl('  http://127.0.0.1:3000/a  ')).toBe('http://127.0.0.1:3000/a');
    expect(normalizeExternalUrl(null)).toBeNull();
    expect(normalizeExternalUrl('')).toBeNull();
    expect(normalizeExternalUrl('   ')).toBeNull();
    expect(normalizeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeExternalUrl('/relative/path')).toBeNull();
  });

  it('filters deliverable refs to keep attachments and exclude duplicate issue links or invalid URLs', () => {
    const refs = getDeliverableRefs(
      [
        {
          type: 'issue',
          url: 'https://multica.ai/ariel/issues/ARIE-57',
          title: 'ARIE-57 原单',
        },
        {
          type: 'attachment',
          url: 'https://static.multica.ai/file.html',
          title: 'compare.html',
        },
        {
          type: 'attachment',
          url: 'https://static.multica.ai/file.html',
          title: 'compare-dup.html',
        },
        {
          type: 'comment',
          url: 'https://multica.ai/ariel/issues/ARIE-57#c1',
          title: 'comment link',
        },
        {
          type: 'link',
          url: 'javascript:void(0)',
          title: 'bad link',
        },
        {
          type: 'link',
          url: 'https://github.com/fengyinxqy/dashboard/pull/37',
          title: 'PR #37',
        },
      ],
      'https://multica.ai/ariel/issues/ARIE-57',
    );

    expect(refs).toHaveLength(2);
    expect(refs[0]?.title).toBe('compare.html');
    expect(refs[1]?.title).toBe('PR #37');
  });

  it('detects raw Markdown or truncated remote comments in blocking_reason', () => {
    expect(isRawRemoteCommentOrTruncated('需要确认导出字段')).toBe(false);
    expect(isRawRemoteCommentOrTruncated(LONG_MARKDOWN_SNIPPET)).toBe(true);
    expect(isRawRemoteCommentOrTruncated('一段被服务端硬截断的远端回复内容...')).toBe(true);
    expect(isRawRemoteCommentOrTruncated('第一行\n第二行')).toBe(true);
    expect(isRawRemoteCommentOrTruncated('a'.repeat(120))).toBe(true);
  });

  it('builds safe blocking notices for both short plain reasons and long Markdown comments', () => {
    const shortNotice = getBlockingNotice(
      { status: 'needs_user', blocking_reason: '需要确认导出字段' },
      true,
    );
    expect(shortNotice).not.toBeNull();
    expect(shortNotice?.detailLine).toBe('需要确认导出字段');

    const markdownNotice = getBlockingNotice(
      { status: 'needs_user', blocking_reason: LONG_MARKDOWN_SNIPPET },
      true,
    );
    expect(markdownNotice).not.toBeNull();
    expect(markdownNotice?.detailLine).toBeNull();
    expect(markdownNotice?.summary).toContain('去 Multica 查看详情');

    const emptyBlockingNotice = getBlockingNotice(
      { status: 'needs_user', blocking_reason: null },
      false,
    );
    expect(emptyBlockingNotice).not.toBeNull();
    expect(emptyBlockingNotice?.detailLine).toBeNull();
    expect(emptyBlockingNotice?.summary).toContain('缺少原单链接');

    expect(getBlockingNotice({ status: 'running', blocking_reason: null }, true)).toBeNull();
  });

  it('formats sync timestamps and missing-link hints cleanly', () => {
    expect(formatSyncTimestamp(null)).toBe('尚未同步');
    expect(formatSyncTimestamp('invalid-date')).toBe('尚未同步');
    expect(formatSyncTimestamp('2026-12-27T12:55:00.000Z')).toMatch(/（\d{2}:\d{2}）$/);

    expect(
      getMissingRemoteLinkHint({ status: 'failed', remote_issue_identifier: null }),
    ).toContain('安全重试提交');
    expect(
      getMissingRemoteLinkHint({ status: 'running', remote_issue_identifier: 'ARIE-59' }),
    ).toContain('ARIE-59');
    expect(getDelegationStatusGuidance('pending_acceptance', true)).toContain('Multica');
    expect(getDelegationStatusGuidance('running', false)).toContain('缺少 Multica 原单链接');
  });
});

describe('AiDelegationDetailDrawer rendered template', () => {
  beforeEach(() => {
    messageMocks.info.mockReset();
    messageMocks.success.mockReset();
    messageMocks.warning.mockReset();
    messageMocks.error.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('removes remote progress and result Markdown echo in pending_acceptance while keeping CTA, attachments, sync, feedback, and archive', async () => {
    const html = await renderHydratedDrawerHtml(makeDelegation());
    const hrefs = extractHrefs(html);

    expect(html).not.toContain('## 一、评估对象界定');
    expect(html).not.toContain('BYOS / ...');
    expect(html).not.toContain('最新进展');
    expect(html).not.toContain('md-prose');

    expect(html).toContain('待验收');
    expect(html).toContain('最近同步：');
    expect(html).toContain('远端状态：in_review');
    expect(html).toContain('去 Multica 查看详情');
    expect(html).toContain('刷新同步');
    expect(html).toContain('multica-orca-t3code-compare.html');
    expect(html).toContain('确认验收并归档');
    expect(html).toContain('补充意见并继续处理');

    expect(hrefs).toContain('https://multica.ai/ariel/issues/ARIE-57');
    expect(hrefs).toContain('https://static.multica.ai/workspaces/demo/compare.html');
    expect(hrefs.filter((u) => u === 'https://multica.ai/ariel/issues/ARIE-57')).toHaveLength(1);
  });

  it('shows status and Multica link without remote comment echo in running state', async () => {
    const html = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-running',
        status: 'running',
        remote_status: 'in_progress',
        result_summary: null,
        has_result: false,
        result_refs: [],
      }),
    );

    expect(html).toContain('执行中');
    expect(html).toContain('远端状态：in_progress');
    expect(html).toContain('去 Multica 查看详情');
    expect(html).toContain('本地归档');
    expect(html).not.toContain('## 一、评估对象界定');
    expect(html).not.toContain('BYOS / ...');
  });

  it('handles blocked (needs_user) state for both long Markdown and concise plain reasons', async () => {
    const mdHtml = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-blocked-md',
        status: 'needs_user',
        remote_status: 'blocked',
        blocking_reason: LONG_MARKDOWN_SNIPPET,
        result_summary: null,
        has_result: false,
        result_refs: [],
      }),
    );

    expect(mdHtml).toContain('需要我处理');
    expect(mdHtml).toContain('需要您处理 / 任务已阻塞');
    expect(mdHtml).toContain('去 Multica 查看详情');
    expect(mdHtml).not.toContain('## 一、评估对象界定');
    expect(mdHtml).not.toContain('BYOS / ...');

    const shortHtml = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-blocked-short',
        status: 'needs_user',
        remote_status: 'blocked',
        blocking_reason: '需要确认导出字段',
        result_summary: null,
        has_result: false,
        result_refs: [],
      }),
    );

    expect(shortHtml).toContain('需要您处理 / 任务已阻塞');
    expect(shortHtml).toContain('需要确认导出字段');
  });

  it('shows explicit hint and generates no invalid anchor when remote_issue_url is missing or unsafe', async () => {
    const missingHtml = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-missing-link',
        status: 'pending_acceptance',
        remote_issue_url: null,
        remote_issue_identifier: 'ARIE-99',
        result_refs: [],
      }),
    );
    expect(missingHtml).toContain('缺少 Multica 原单链接');
    expect(missingHtml).toContain('ARIE-99');
    expect(missingHtml).not.toContain('去 Multica 查看详情');
    expect(extractHrefs(missingHtml)).toHaveLength(0);

    const unsafeFailedHtml = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-bad-link',
        status: 'failed',
        remote_issue_url: 'javascript:alert(1)',
        remote_issue_identifier: null,
        error: '桥接服务暂不可用',
        result_refs: [],
      }),
    );
    expect(unsafeFailedHtml).toContain('缺少 Multica 原单链接');
    expect(unsafeFailedHtml).toContain('提交失败原因');
    expect(unsafeFailedHtml).toContain('桥接服务暂不可用');
    expect(unsafeFailedHtml).toContain('安全重试提交');
    expect(unsafeFailedHtml).toContain('转回自己处理');
    expect(extractHrefs(unsafeFailedHtml)).toHaveLength(0);
  });

  it('renders submitted image attachments with error fallback while still omitting remote Markdown echo', async () => {
    const html = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-with-images',
        status: 'pending_acceptance',
        attachments: [
          {
            id: 'att-1',
            filename: 'bug-shot.png',
            mime_type: 'image/png',
            size: 2048,
            url: '/api/ai-delegations/del-with-images/attachments/att-1',
          },
          {
            id: 'att-2',
            filename: 'mobile-view.webp',
            mime_type: 'image/webp',
            size: 4096,
            url: '/api/ai-delegations/del-with-images/attachments/att-2',
          },
        ],
      }),
    );

    expect(html).toContain('附带图片');
    expect(html).toContain('/api/ai-delegations/del-with-images/attachments/att-1');
    expect(html).toContain('alt="bug-shot.png"');
    expect(html).toContain('/api/ai-delegations/del-with-images/attachments/att-2');
    expect(html).toContain('alt="mobile-view.webp"');
    expect(html).toContain('加载失败');
    expect(html).toContain('去 Multica 查看详情');
    expect(html).not.toContain('## 一、评估对象界定');
    expect(html).not.toContain('BYOS / ...');
  });

  it('shows attempts count, fallback error copy, and quick retry button in failed state', async () => {
    const html = await renderHydratedDrawerHtml(
      makeDelegation({
        id: 'del-failed-retries',
        status: 'failed',
        remote_issue_id: null,
        remote_issue_identifier: null,
        remote_issue_url: null,
        error: null,
        attempts: 3,
        result_refs: [],
        attachments: [
          {
            id: 'att-failed',
            filename: 'retry-shot.png',
            mime_type: 'image/png',
            size: 1024,
            url: '/api/ai-delegations/del-failed-retries/attachments/att-failed',
          },
        ],
      }),
    );

    expect(html).toContain('提交失败原因');
    expect(html).toContain('委派提交失败，请重试提交或转回自己处理。');
    expect(html).toContain('已尝试 3 次');
    expect(html).toContain('安全重试提交');
    expect(html).toContain('转回自己处理');
    expect(html).toContain('/api/ai-delegations/del-failed-retries/attachments/att-failed');
    expect(html).toContain('缺少 Multica 原单链接');
    expect(extractHrefs(html)).toHaveLength(0);
  });
});
