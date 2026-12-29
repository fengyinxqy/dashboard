import type {
  AiDelegation,
  AiDelegationFeedback,
  AiDelegationPreview,
  AiDelegationStatus,
  AiDelegationStatusCounts,
  AiDelegationSyncResult,
  AiModelConfigSaveInput,
  AiModelConfigView,
  AssigneeType,
  CarryoverAction,
  Countdown,
  CountdownWithDays,
  DailyPlanResponse,
  DailyReviewResponse,
  DailyReviewStatus,
  DashboardToday,
  Event,
  ExportPayload,
  FeatureRequest,
  FeatureRequestAttachmentInput,
  FeatureRequestStatus,
  FocusInterval,
  FocusSession,
  Habit,
  HabitCheckinResult,
  HabitWithStats,
  InsightsPeriodQuery,
  InsightsPeriodResponse,
  Link,
  LinkGroup,
  LinkGroupWithLinks,
  Note,
  ScheduleSuggestionConfirmResponse,
  ScheduleSuggestionPreviewResponse,
  SearchResult,
  Task,
  TaskPriority,
  TaskStatus,
  WeeklyReportAiRequest,
  WeeklyReportQuery,
  WeeklyReportResponse,
} from '@dashboard/shared';
import { buildQuery, request, requestEnvelope, requestRaw, requestWithMeta } from './client';

export interface TaskCreateInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  is_today_focus?: boolean;
  due_date?: string | null;
  sort_order?: number;
  estimated_minutes?: number | null;
}

export type TaskUpdateInput = Partial<TaskCreateInput>;

export interface TaskListParams {
  scope?: 'today' | 'all' | 'todo' | 'done';
  date?: string;
  priority?: TaskPriority;
  is_today_focus?: boolean;
  due_from?: string;
  due_to?: string;
  q?: string;
  sort?: 'due_date' | 'priority' | 'created_at' | 'sort_order';
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface ImportDataResult {
  mode: 'merge' | 'replace';
  counts: Record<string, number>;
  /** replace 模式下服务端是否成功生成了 pre-import 快照（PostgreSQL 模式为 false） */
  snapshot_created: boolean;
  /** 快照文件名（如 dashboard-pre-import-20260101T000000000Z.db） */
  snapshot_file?: string;
}

export interface HabitCreateInput {
  name: string;
  icon?: string;
  color?: string;
  target_days_per_week?: number;
  archived?: boolean;
  sort_order?: number;
}

export type HabitUpdateInput = Partial<HabitCreateInput>;

export interface FocusSessionCreateInput {
  session_id?: string;
  task_id?: string | null;
  mode?: 'focus' | 'break';
  planned_minutes: number;
  actual_minutes?: number | null;
  status?: 'completed' | 'abandoned';
  started_at: string;
  ended_at?: string | null;
  intervals?: FocusInterval[];
}

export interface NoteCreateInput {
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
}

export type NoteUpdateInput = Partial<NoteCreateInput>;

export interface ConvertNoteInput {
  title?: string;
  priority?: TaskPriority;
  due_date?: string | null;
  archive_note?: boolean;
}

export interface EventCreateInput {
  title: string;
  date: string;
  start_time?: string | null;
  end_time?: string | null;
  all_day?: boolean;
  color?: string;
  note?: string;
  sync_to_task?: boolean;
  task_id?: string | null;
}

export type EventUpdateInput = Partial<Omit<EventCreateInput, 'sync_to_task' | 'task_id'>>;

export interface EventCreateResult {
  event: Event;
  synced_task: Task | null;
}

export interface CountdownCreateInput {
  title: string;
  target_date: string;
  pinned?: boolean;
}

export type CountdownUpdateInput = Partial<CountdownCreateInput>;

export interface LinkGroupCreateInput {
  name: string;
  sort_order?: number;
}

export type LinkGroupUpdateInput = Partial<LinkGroupCreateInput>;

export interface LinkCreateInput {
  group_id?: string | null;
  title: string;
  url: string;
  icon?: string;
  description?: string;
  sort_order?: number;
}

export type LinkUpdateInput = Partial<LinkCreateInput>;

export interface FeatureRequestCreateInput {
  title: string;
  description?: string;
  attachments?: FeatureRequestAttachmentInput[];
}

export interface FeatureRequestListParams {
  status?: FeatureRequestStatus;
  limit?: number;
  offset?: number;
}

export interface DailyPlanUpdateInput {
  work_start?: string;
  work_end?: string;
  focus_task_ids?: string[] | null;
  skipped?: boolean;
}

export interface CarryoverItemInput {
  task_id: string;
  action: CarryoverAction;
  source_date?: string;
  estimate?: number;
  target_date?: string | null;
}

export interface ScheduleSuggestionCreateInput {
  use_ai?: boolean;
  focus_task_ids?: string[];
  work_start?: string;
  work_end?: string;
}

export interface ScheduleSuggestionConfirmInput {
  items?: Array<{
    task_id: string;
    date?: string;
    start_time: string;
    end_time: string;
  }>;
}

export interface DailyReviewUpdateInput {
  reflection?: string;
  status?: DailyReviewStatus;
  skipped?: boolean;
}

export interface AiDelegationPreviewInput {
  source_task_id?: string;
  title?: string;
  text?: string;
}

export interface AiDelegationCreateInput {
  request_id?: string;
  source_task_id?: string | null;
  title: string;
  description?: string;
  expected_deliverable?: string;
  project_id?: string | null;
  assignee_id?: string | null;
  assignee_type?: AssigneeType | null;
  attachments?: FeatureRequestAttachmentInput[];
}

export interface AiDelegationListParams {
  status?: AiDelegationStatus;
  source_task_id?: string;
  include_archived?: boolean;
  limit?: number;
  offset?: number;
}

export const api = {
  // Dashboard
  getDashboardToday(date?: string): Promise<DashboardToday> {
    return request<DashboardToday>(`/api/dashboard/today${buildQuery({ date })}`);
  },

  // Insights
  getInsightsPeriod(
    params?: Partial<InsightsPeriodQuery>,
    signal?: AbortSignal,
  ): Promise<InsightsPeriodResponse> {
    return request<InsightsPeriodResponse>(
      `/api/insights/period${buildQuery(
        params as Record<string, string | number | boolean | undefined>,
      )}`,
      signal ? { signal } : undefined,
    );
  },
  getInsightsWeeklyReport(
    params?: Partial<WeeklyReportQuery>,
    signal?: AbortSignal,
  ): Promise<WeeklyReportResponse> {
    return request<WeeklyReportResponse>(
      `/api/insights/weekly-report${buildQuery(
        params as Record<string, string | number | boolean | undefined>,
      )}`,
      signal ? { signal } : undefined,
    );
  },
  generateInsightsWeeklyReportAi(
    input?: Partial<WeeklyReportAiRequest>,
    signal?: AbortSignal,
  ): Promise<WeeklyReportResponse> {
    return request<WeeklyReportResponse>('/api/insights/weekly-report/ai', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
      ...(signal ? { signal } : {}),
    });
  },
  getInsightsAiConfig(signal?: AbortSignal): Promise<AiModelConfigView> {
    return request<AiModelConfigView>(
      '/api/insights/ai-config',
      signal ? { signal } : undefined,
    );
  },
  saveInsightsAiConfig(
    input: AiModelConfigSaveInput,
    signal?: AbortSignal,
  ): Promise<AiModelConfigView> {
    return request<AiModelConfigView>('/api/insights/ai-config', {
      method: 'PUT',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  },
  deleteInsightsAiConfig(signal?: AbortSignal): Promise<AiModelConfigView> {
    return request<AiModelConfigView>('/api/insights/ai-config', {
      method: 'DELETE',
      ...(signal ? { signal } : {}),
    });
  },

  // Tasks
  listTasks(params?: TaskListParams): Promise<{ data: Task[]; total: number }> {
    return requestWithMeta<Task[]>(
      `/api/tasks${buildQuery(params as Record<string, string | number | boolean | undefined>)}`,
    );
  },
  createTask(input: TaskCreateInput): Promise<Task> {
    return request<Task>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateTask(id: string, input: TaskUpdateInput): Promise<Task> {
    return request<Task>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteTask(id: string): Promise<void> {
    return request<void>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Habits
  listHabits(
    params?: {
      from?: string;
      to?: string;
      include_archived?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<HabitWithStats[]> {
    return request<HabitWithStats[]>(
      `/api/habits${buildQuery(params)}`,
      signal ? { signal } : undefined,
    );
  },
  createHabit(input: HabitCreateInput): Promise<Habit> {
    return request<Habit>('/api/habits', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateHabit(id: string, input: HabitUpdateInput): Promise<Habit> {
    return request<Habit>(`/api/habits/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteHabit(id: string): Promise<void> {
    return request<void>(`/api/habits/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  checkinHabit(id: string, date: string): Promise<HabitCheckinResult> {
    return request<HabitCheckinResult>(
      `/api/habits/${encodeURIComponent(id)}/checkins/${encodeURIComponent(date)}`,
      { method: 'PUT' },
    );
  },
  uncheckinHabit(id: string, date: string): Promise<HabitCheckinResult> {
    return request<HabitCheckinResult>(
      `/api/habits/${encodeURIComponent(id)}/checkins/${encodeURIComponent(date)}`,
      { method: 'DELETE' },
    );
  },

  // Focus Sessions
  listFocusSessions(params?: {
    from?: string;
    to?: string;
    task_id?: string;
    mode?: 'focus' | 'break';
    limit?: number;
    offset?: number;
  }): Promise<{ data: FocusSession[]; total: number }> {
    return requestWithMeta<FocusSession[]>(`/api/focus-sessions${buildQuery(params)}`);
  },
  createFocusSession(input: FocusSessionCreateInput): Promise<FocusSession> {
    return request<FocusSession>('/api/focus-sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // Notes
  listNotes(params?: {
    tag?: string;
    pinned?: boolean;
    archived?: boolean;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ data: Note[]; total: number }> {
    return requestWithMeta<Note[]>(`/api/notes${buildQuery(params)}`);
  },
  createNote(input: NoteCreateInput): Promise<Note> {
    return request<Note>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateNote(id: string, input: NoteUpdateInput): Promise<Note> {
    return request<Note>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteNote(id: string): Promise<void> {
    return request<void>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  convertNoteToTask(id: string, input?: ConvertNoteInput): Promise<{ task: Task; note: Note }> {
    return request<{ task: Task; note: Note }>(
      `/api/notes/${encodeURIComponent(id)}/convert-to-task`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    );
  },

  // Events
  listEvents(params?: { from?: string; to?: string }): Promise<Event[]> {
    return request<Event[]>(`/api/events${buildQuery(params)}`);
  },
  async createEvent(input: EventCreateInput): Promise<EventCreateResult> {
    const res = await requestEnvelope<Event, { synced_task?: Task }>('/api/events', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return {
      event: res.data,
      synced_task: res.meta?.synced_task ?? null,
    };
  },
  updateEvent(id: string, input: EventUpdateInput): Promise<Event> {
    return request<Event>(`/api/events/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteEvent(id: string): Promise<void> {
    return request<void>(`/api/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Countdowns
  listCountdowns(params?: { pinned?: boolean }): Promise<CountdownWithDays[]> {
    return request<CountdownWithDays[]>(`/api/countdowns${buildQuery(params)}`);
  },
  createCountdown(input: CountdownCreateInput): Promise<Countdown> {
    return request<Countdown>('/api/countdowns', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateCountdown(id: string, input: CountdownUpdateInput): Promise<Countdown> {
    return request<Countdown>(`/api/countdowns/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteCountdown(id: string): Promise<void> {
    return request<void>(`/api/countdowns/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Links & Groups
  listLinkGroupsWithLinks(): Promise<LinkGroupWithLinks[]> {
    return request<LinkGroupWithLinks[]>('/api/link-groups?with_links=true');
  },
  listLinkGroups(): Promise<LinkGroup[]> {
    return request<LinkGroup[]>('/api/link-groups');
  },
  createLinkGroup(input: LinkGroupCreateInput): Promise<LinkGroup> {
    return request<LinkGroup>('/api/link-groups', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateLinkGroup(id: string, input: LinkGroupUpdateInput): Promise<LinkGroup> {
    return request<LinkGroup>(`/api/link-groups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteLinkGroup(id: string): Promise<void> {
    return request<void>(`/api/link-groups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  reorderLinkGroups(ids: string[]): Promise<LinkGroup[]> {
    return request<LinkGroup[]>('/api/link-groups/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    });
  },
  listLinks(params?: { group_id?: string; limit?: number; offset?: number }): Promise<{
    data: Link[];
    total: number;
  }> {
    return requestWithMeta<Link[]>(`/api/links${buildQuery(params)}`);
  },
  createLink(input: LinkCreateInput): Promise<Link> {
    return request<Link>('/api/links', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateLink(id: string, input: LinkUpdateInput): Promise<Link> {
    return request<Link>(`/api/links/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteLink(id: string): Promise<void> {
    return request<void>(`/api/links/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  reorderLinks(
    items: Array<{ id: string; group_id?: string | null; sort_order: number }>,
  ): Promise<Link[]> {
    return request<Link[]>('/api/links/reorder', {
      method: 'PUT',
      body: JSON.stringify({ items }),
    });
  },

  // Feature Requests
  listFeatureRequests(
    params?: FeatureRequestListParams,
  ): Promise<{ data: FeatureRequest[]; total: number }> {
    return requestWithMeta<FeatureRequest[]>(
      `/api/feature-requests${buildQuery(params as Record<string, string | number | boolean | undefined>)}`,
    );
  },
  getFeatureRequest(id: string): Promise<FeatureRequest> {
    return request<FeatureRequest>(`/api/feature-requests/${encodeURIComponent(id)}`);
  },
  createFeatureRequest(input: FeatureRequestCreateInput): Promise<FeatureRequest> {
    return request<FeatureRequest>('/api/feature-requests', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  retryFeatureRequest(id: string): Promise<FeatureRequest> {
    return request<FeatureRequest>(`/api/feature-requests/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    });
  },
  deleteFeatureRequest(id: string): Promise<void> {
    return request<void>(`/api/feature-requests/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Daily Plans & Carryover
  getDailyPlan(date: string): Promise<DailyPlanResponse> {
    return request<DailyPlanResponse>(`/api/daily-plans/${encodeURIComponent(date)}`);
  },
  updateDailyPlan(date: string, input: DailyPlanUpdateInput): Promise<DailyPlanResponse> {
    return request<DailyPlanResponse>(`/api/daily-plans/${encodeURIComponent(date)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  applyCarryover(date: string, items: CarryoverItemInput[]): Promise<DailyPlanResponse> {
    return request<DailyPlanResponse>(`/api/daily-plans/${encodeURIComponent(date)}/carryover`, {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  },
  undoCarryover(date: string, taskId: string): Promise<DailyPlanResponse> {
    return request<DailyPlanResponse>(
      `/api/daily-plans/${encodeURIComponent(date)}/carryover/${encodeURIComponent(taskId)}`,
      { method: 'DELETE' },
    );
  },
  createScheduleSuggestion(
    date: string,
    input?: ScheduleSuggestionCreateInput,
  ): Promise<ScheduleSuggestionPreviewResponse> {
    return request<ScheduleSuggestionPreviewResponse>(
      `/api/daily-plans/${encodeURIComponent(date)}/suggestions`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    );
  },
  confirmScheduleSuggestion(
    date: string,
    suggestionId: string,
    input?: ScheduleSuggestionConfirmInput,
  ): Promise<ScheduleSuggestionConfirmResponse> {
    return request<ScheduleSuggestionConfirmResponse>(
      `/api/daily-plans/${encodeURIComponent(date)}/suggestions/${encodeURIComponent(suggestionId)}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    );
  },

  // Daily Reviews
  getDailyReview(date: string, signal?: AbortSignal): Promise<DailyReviewResponse> {
    return request<DailyReviewResponse>(
      `/api/daily-reviews/${encodeURIComponent(date)}`,
      signal ? { signal } : undefined,
    );
  },
  updateDailyReview(date: string, input: DailyReviewUpdateInput): Promise<DailyReviewResponse> {
    return request<DailyReviewResponse>(`/api/daily-reviews/${encodeURIComponent(date)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  // AI Delegations
  previewAiDelegation(input: AiDelegationPreviewInput): Promise<AiDelegationPreview> {
    return request<AiDelegationPreview>('/api/ai-delegations/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  async createAiDelegation(
    input: AiDelegationCreateInput,
  ): Promise<{ data: AiDelegation; created: boolean }> {
    const res = await requestEnvelope<AiDelegation, { created?: boolean }>('/api/ai-delegations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return {
      data: res.data,
      created: res.meta?.created ?? true,
    };
  },
  async listAiDelegations(params?: AiDelegationListParams): Promise<{
    data: AiDelegation[];
    total: number;
    counts: AiDelegationStatusCounts;
  }> {
    const res = await requestEnvelope<
      AiDelegation[],
      { total?: number; counts?: AiDelegationStatusCounts }
    >(
      `/api/ai-delegations${buildQuery(params as Record<string, string | number | boolean | undefined>)}`,
    );
    return {
      data: res.data,
      total: res.meta?.total ?? res.data.length,
      counts: res.meta?.counts ?? {
        awaiting_pickup: 0,
        running: 0,
        needs_user: 0,
        pending_acceptance: 0,
        archived: 0,
        failed: 0,
        cancelled: 0,
      },
    };
  },
  getAiDelegation(id: string): Promise<AiDelegation> {
    return request<AiDelegation>(`/api/ai-delegations/${encodeURIComponent(id)}`);
  },
  syncAiDelegations(ids?: string[]): Promise<AiDelegationSyncResult> {
    return request<AiDelegationSyncResult>('/api/ai-delegations/sync', {
      method: 'POST',
      body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
    });
  },
  archiveAiDelegation(
    id: string,
    input?: { complete_source_task?: boolean },
  ): Promise<AiDelegation> {
    return request<AiDelegation>(`/api/ai-delegations/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    });
  },
  returnAiDelegation(id: string): Promise<AiDelegation> {
    return request<AiDelegation>(`/api/ai-delegations/${encodeURIComponent(id)}/return`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  retryAiDelegation(id: string): Promise<AiDelegation> {
    return request<AiDelegation>(`/api/ai-delegations/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  async addAiDelegationFeedback(
    id: string,
    input: { content: string; request_id?: string },
  ): Promise<{ data: AiDelegationFeedback; created: boolean }> {
    const res = await requestEnvelope<AiDelegationFeedback, { created?: boolean }>(
      `/api/ai-delegations/${encodeURIComponent(id)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return {
      data: res.data,
      created: res.meta?.created ?? true,
    };
  },

  // Search & System
  search(q: string, limit = 6): Promise<SearchResult> {
    return request<SearchResult>(`/api/search${buildQuery({ q, limit })}`);
  },
  exportData(): Promise<ExportPayload> {
    return requestRaw<ExportPayload>('/api/export');
  },
  importData(
    payload: unknown,
    mode: 'merge' | 'replace',
  ): Promise<ImportDataResult> {
    return requestEnvelope<
      Omit<ImportDataResult, 'snapshot_created' | 'snapshot_file'>,
      { snapshot_created?: boolean; snapshot_file?: string | null }
    >(`/api/import${buildQuery({ mode })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then(({ data, meta }) => ({
      ...data,
      snapshot_created: Boolean(meta?.snapshot_created),
      snapshot_file:
        typeof meta?.snapshot_file === 'string' && meta.snapshot_file.length > 0
          ? meta.snapshot_file
          : undefined,
    }));
  },
};
