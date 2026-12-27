import type {
  AiDelegation,
  AiDelegationStatusCounts,
  AiDelegationSummary,
  DashboardToday,
} from '@dashboard/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { api } from '@/api/endpoints';
import { useAiDelegationsStore } from '@/stores/aiDelegations';
import { useDashboardStore } from '@/stores/dashboard';

vi.mock('vue-router', () => ({
  RouterLink: defineComponent({
    name: 'RouterLink',
    props: { to: { type: [String, Object], required: true } },
    setup(props, { slots, attrs }) {
      return () =>
        h(
          'a',
          { ...attrs, href: typeof props.to === 'string' ? props.to : '/' },
          slots.default?.(),
        );
    },
  }),
  RouterView: defineComponent({
    name: 'RouterView',
    setup() {
      return () => h('div', { class: 'router-view-stub' });
    },
  }),
  useRoute: () => ({ path: '/ai-tasks', query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    setup(_props, { slots, attrs }) {
      return () => h('button', attrs, [slots.icon?.(), slots.default?.()]);
    },
  }),
  NDrawer: defineComponent({
    name: 'NDrawer',
    props: { show: Boolean },
    setup(props, { slots }) {
      return () => (props.show ? h('div', slots.default?.()) : null);
    },
  }),
  NDrawerContent: defineComponent({
    name: 'NDrawerContent',
    setup(_props, { slots }) {
      return () => h('div', slots.default?.());
    },
  }),
  NTooltip: defineComponent({
    name: 'NTooltip',
    setup(_props, { slots }) {
      return () => h('span', [slots.trigger?.()]);
    },
  }),
  useMessage: () => ({
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/components/AiDelegateModal.vue', () => ({
  default: defineComponent({ name: 'AiDelegateModal', setup: () => () => null }),
}));
vi.mock('@/components/CommandPalette.vue', () => ({
  default: defineComponent({ name: 'CommandPalette', setup: () => () => null }),
}));
vi.mock('@/components/DataBackupModal.vue', () => ({
  default: defineComponent({ name: 'DataBackupModal', setup: () => () => null }),
}));
vi.mock('@/components/EventModal.vue', () => ({
  default: defineComponent({ name: 'EventModal', setup: () => () => null }),
}));
vi.mock('@/components/GlobalPointerGlow.vue', () => ({
  default: defineComponent({ name: 'GlobalPointerGlow', setup: () => () => null }),
}));
vi.mock('@/components/TaskModal.vue', () => ({
  default: defineComponent({ name: 'TaskModal', setup: () => () => null }),
}));

import AppShell from '@/layouts/AppShell.vue';

function makeCounts(overrides: Partial<AiDelegationStatusCounts> = {}): AiDelegationStatusCounts {
  return {
    awaiting_pickup: 0,
    running: 0,
    needs_user: 0,
    pending_acceptance: 0,
    archived: 0,
    failed: 0,
    cancelled: 0,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<AiDelegationSummary> = {}): AiDelegationSummary {
  const base = {
    needs_user: 0,
    pending_acceptance: 0,
    running: 0,
    awaiting_pickup: 0,
    failed: 0,
    cancelled: 0,
    ...overrides,
  };
  return {
    ...base,
    total:
      overrides.total ??
      base.needs_user +
        base.pending_acceptance +
        base.running +
        base.awaiting_pickup +
        base.failed +
        base.cancelled,
  };
}

function makeDashboard(summary: AiDelegationSummary): DashboardToday {
  return {
    date: '2026-12-27',
    date_start: '2026-12-26T16:00:00.000Z',
    date_end: '2026-12-27T16:00:00.000Z',
    focus_tasks: [],
    task_focus_minutes: {},
    today_tasks: [],
    today_completed: [],
    habits: [],
    events: [],
    countdowns: [],
    recent_notes: [],
    link_groups: [],
    ungrouped_links: [],
    focus_summary: { completed_sessions: 0, focus_minutes: 0 },
    daily_plan: {
      date: '2026-12-27',
      work_start: '09:00',
      work_end: '18:00',
      focus_configured: true,
      focus_count: 0,
      carryover_count: 0,
      planned_minutes: 0,
      available_minutes: 480,
      remaining_minutes: 480,
      skipped_at: null,
    },
    ai_delegations: [],
    ai_delegations_summary: summary,
  };
}

function makeDelegation(id: string, status: AiDelegation['status']): AiDelegation {
  const now = '2026-12-27T14:00:00.000Z';
  return {
    id,
    request_id: `req-${id}`,
    source_task_id: null,
    title: `任务 ${id}`,
    description: '',
    expected_deliverable: '交付说明',
    project_id: 'proj-1',
    assignee_id: 'agent-1',
    assignee_type: 'agent',
    status,
    remote_issue_id: `issue-${id}`,
    remote_issue_identifier: `ARIE-${id}`,
    remote_issue_url: `https://multica.test/issues/ARIE-${id}`,
    remote_status: status === 'pending_acceptance' ? 'in_review' : 'done',
    remote_status_category: status === 'pending_acceptance' ? 'in_review' : 'done',
    remote_updated_at: now,
    last_synced_at: now,
    last_sync_error: null,
    latest_progress: null,
    blocking_reason: null,
    result_summary: null,
    result_refs: [],
    has_result: status === 'pending_acceptance',
    error: null,
    attempts: 1,
    accessible: true,
    archived_at: status === 'archived' ? now : null,
    returned_to_self_at: null,
    dispatched_at: now,
    created_at: now,
    updated_at: now,
  };
}

async function renderShellSidebarBadge(pinia: ReturnType<typeof createPinia>): Promise<string | null> {
  const app = createSSRApp(AppShell);
  app.component('RouterView', defineComponent({ name: 'RouterView', setup: () => () => h('div') }));
  app.use(pinia);
  const html = await renderToString(app, { modules: new Set() });
  const match = html.match(/class="nav-badge[^"]*"[^>]*>([^<]*)<\/span>/);
  return match ? match[1].trim() : null;
}

describe('ARIE-61 sidebar AI attention badge synchronization', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('decrements sidebar badge immediately on each acceptance, clears at zero, and recovers on new pending item', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const dashboard = useDashboardStore();
    const aiStore = useAiDelegationsStore();

    // 1. User visits TodayView first, populating dashboardStore.data with 2 pending items
    vi.spyOn(api, 'getDashboardToday').mockResolvedValueOnce(
      makeDashboard(makeSummary({ pending_acceptance: 2 })),
    );
    await dashboard.fetchToday();
    expect(await renderShellSidebarBadge(pinia)).toBe('2');

    // 2. User navigates to AiTasksView and archives first item -> fetchList returns 1 remaining
    const listSpy = vi
      .spyOn(api, 'listAiDelegations')
      .mockResolvedValueOnce({
        data: [makeDelegation('2', 'pending_acceptance')],
        total: 1,
        counts: makeCounts({ pending_acceptance: 1, archived: 1 }),
      })
      .mockResolvedValueOnce({
        data: [],
        total: 0,
        counts: makeCounts({ pending_acceptance: 0, archived: 2 }),
      })
      .mockResolvedValueOnce({
        data: [makeDelegation('3', 'pending_acceptance')],
        total: 1,
        counts: makeCounts({ pending_acceptance: 1, archived: 2 }),
      });

    await aiStore.fetchList({ status: 'pending_acceptance', silent: true });
    expect(await renderShellSidebarBadge(pinia)).toBe('1');
    expect(dashboard.data?.ai_delegations_summary.pending_acceptance).toBe(1);

    // 3. User archives last item -> badge disappears (zero)
    await aiStore.fetchList({ status: 'pending_acceptance', silent: true });
    expect(await renderShellSidebarBadge(pinia)).toBeNull();
    expect(dashboard.data?.ai_delegations_summary.pending_acceptance).toBe(0);

    // 4. A new pending_acceptance item arrives -> badge recovers to 1
    await aiStore.fetchList({ status: 'pending_acceptance', silent: true });
    expect(await renderShellSidebarBadge(pinia)).toBe('1');
    expect(dashboard.data?.ai_delegations_summary.pending_acceptance).toBe(1);
    expect(listSpy).toHaveBeenCalledTimes(3);
  });

  it('ignores stale dashboard summary response that finishes after a newer list fetch', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const dashboard = useDashboardStore();
    const aiStore = useAiDelegationsStore();

    let resolveSlowDashboard!: (value: DashboardToday) => void;
    const slowDashboardPromise = new Promise<DashboardToday>((resolve) => {
      resolveSlowDashboard = resolve;
    });

    vi.spyOn(api, 'getDashboardToday').mockReturnValueOnce(slowDashboardPromise);
    vi.spyOn(api, 'listAiDelegations').mockResolvedValueOnce({
      data: [makeDelegation('2', 'pending_acceptance')],
      total: 1,
      counts: makeCounts({ pending_acceptance: 1, archived: 1 }),
    });

    const slowFetch = dashboard.fetchToday({ silent: true });
    await aiStore.fetchList({ status: 'pending_acceptance', silent: true });
    expect(await renderShellSidebarBadge(pinia)).toBe('1');

    // Stale dashboard response resolves later with old count 2
    resolveSlowDashboard(makeDashboard(makeSummary({ pending_acceptance: 2 })));
    await slowFetch;

    expect(await renderShellSidebarBadge(pinia)).toBe('1');
    expect(dashboard.data?.ai_delegations_summary.pending_acceptance).toBe(1);
  });

  it('refreshes active AiTasksView list automatically when background syncNow finishes', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const aiStore = useAiDelegationsStore();

    vi.spyOn(api, 'syncAiDelegations').mockResolvedValueOnce({
      synced: 1,
      changed: 1,
      skipped: 0,
      offline: false,
      errors: [],
    });
    vi.spyOn(api, 'getDashboardToday').mockResolvedValueOnce(
      makeDashboard(makeSummary({ pending_acceptance: 1 })),
    );
    const listSpy = vi
      .spyOn(api, 'listAiDelegations')
      .mockResolvedValueOnce({
        data: [],
        total: 0,
        counts: makeCounts({ pending_acceptance: 0 }),
      })
      .mockResolvedValueOnce({
        data: [makeDelegation('3', 'pending_acceptance')],
        total: 1,
        counts: makeCounts({ pending_acceptance: 1 }),
      });

    // Simulate AiTasksView mounted & viewing pending_acceptance tab
    aiStore.setListViewActive(true);
    await aiStore.fetchList({ status: 'pending_acceptance' });
    expect(aiStore.items).toHaveLength(0);

    // Background polling runs syncNow({ refreshDashboard: true })
    await aiStore.syncNow({ refreshDashboard: true });

    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(aiStore.items).toHaveLength(1);
    expect(aiStore.counts.pending_acceptance).toBe(1);
    expect(await renderShellSidebarBadge(pinia)).toBe('1');

    aiStore.setListViewActive(false);
  });
});
