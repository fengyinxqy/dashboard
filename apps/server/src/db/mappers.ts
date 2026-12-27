import type {
  AiDelegation,
  AiDelegationAttachment,
  AiDelegationResultRef,
  AiDelegationStatus,
  AssigneeType,
  CarryoverAction,
  Countdown,
  CountdownWithDays,
  DailyReviewStatus,
  Event,
  FeatureRequest,
  FeatureRequestAttachment,
  FeatureRequestStatus,
  FocusInterval,
  FocusSession,
  Habit,
  Link,
  LinkGroup,
  Note,
  Task,
  TaskPriority,
} from '@dashboard/shared';

export interface TaskRow {
  id: string;
  title: string;
  description: string;
  /** 数据库中只存 todo/done；取消通过 cancelled_at 表示，映射为 Task.status = 'cancelled' */
  status: 'todo' | 'done';
  priority: TaskPriority;
  is_today_focus: number;
  due_date: string | null;
  sort_order: number;
  estimated_minutes: number | null;
  completed_at: string | null;
  cancelled_at: string | null;
  source_note_id: string | null;
  source_event_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface HabitRow {
  id: string;
  name: string;
  icon: string;
  color: string;
  target_days_per_week: number;
  archived: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface HabitCheckinRow {
  habit_id: string;
  date: string;
  created_at: string;
}

export interface FocusSessionRow {
  id: string;
  task_id: string | null;
  mode: FocusSession['mode'];
  planned_minutes: number;
  actual_minutes: number | null;
  status: FocusSession['status'];
  started_at: string;
  ended_at: string | null;
  intervals: string | null;
  created_at: string;
}

export interface NoteRow {
  id: string;
  title: string;
  content: string;
  pinned: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface NoteTagRow {
  note_id: string;
  tag: string;
}

export interface EventRow {
  id: string;
  title: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: number;
  color: string;
  note: string;
  task_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CountdownRow {
  id: string;
  title: string;
  target_date: string;
  pinned: number;
  created_at: string;
  updated_at: string;
}

export interface LinkGroupRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface LinkRow {
  id: string;
  group_id: string | null;
  title: string;
  url: string;
  icon: string;
  description: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface FeatureRequestRow {
  id: string;
  title: string;
  description: string;
  status: FeatureRequestStatus;
  issue_id: string | null;
  issue_identifier: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  claimed_at: string | null;
}

export interface DailyPlanRow {
  date: string;
  work_start: string;
  work_end: string;
  focus_task_ids: string | null;
  skipped_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CarryoverRow {
  id: string;
  date: string;
  task_id: string;
  action: CarryoverAction;
  target_date: string | null;
  previous_due_date: string | null;
  task_snapshot: string;
  created_at: string;
}

export interface ScheduleSuggestionRow {
  id: string;
  plan_date: string;
  items_json: string;
  unscheduled_json: string;
  confirmed_at: string | null;
  created_events_json: string | null;
  created_at: string;
}

export interface DailyReviewRow {
  date: string;
  reflection: string;
  status: DailyReviewStatus;
  skipped_at: string | null;
  snapshot_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiDelegationRow {
  id: string;
  request_id: string;
  source_task_id: string | null;
  title: string;
  description: string;
  expected_deliverable: string;
  project_id: string | null;
  assignee_id: string | null;
  assignee_type: AssigneeType | null;
  status: AiDelegationStatus;
  remote_issue_id: string | null;
  remote_issue_identifier: string | null;
  remote_issue_url: string | null;
  remote_status: string | null;
  remote_status_category: string | null;
  remote_updated_at: string | null;
  last_synced_at: string | null;
  last_sync_error: string | null;
  latest_progress: string | null;
  blocking_reason: string | null;
  result_summary: string | null;
  result_refs: string;
  error: string | null;
  attempts: number;
  accessible: number;
  archived_at: string | null;
  returned_to_self_at: string | null;
  dispatch_lock_until: string | null;
  dispatched_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiDelegationFeedbackRow {
  id: string;
  delegation_id: string;
  request_id: string | null;
  content: string;
  remote_comment_id: string | null;
  created_at: string;
}

export function parseJsonColumn<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function parseFocusIntervals(raw: string | null): FocusInterval[] | null {
  const parsed = parseJsonColumn<unknown>(raw, null);
  if (!Array.isArray(parsed)) return null;
  const intervals: FocusInterval[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.start_at === 'string' && typeof record.end_at === 'string') {
      intervals.push({ start_at: record.start_at, end_at: record.end_at });
    }
  }
  return intervals.length > 0 ? intervals : null;
}

export function mapTask(row: TaskRow): Task {
  return {
    ...row,
    status: row.cancelled_at ? 'cancelled' : row.status,
    is_today_focus: row.is_today_focus === 1,
    estimated_minutes: row.estimated_minutes ?? null,
    cancelled_at: row.cancelled_at ?? null,
  };
}

export function mapHabit(row: HabitRow): Habit {
  return { ...row, archived: row.archived === 1 };
}

export function mapFocusSession(row: FocusSessionRow): FocusSession {
  return { ...row, intervals: parseFocusIntervals(row.intervals) };
}

export function mapNote(row: NoteRow, tags: string[]): Note {
  return { ...row, tags, pinned: row.pinned === 1, archived: row.archived === 1 };
}

export function mapEvent(row: EventRow): Event {
  return { ...row, all_day: row.all_day === 1, task_id: row.task_id ?? null };
}

export function mapCountdown(row: CountdownRow): Countdown {
  return { ...row, pinned: row.pinned === 1 };
}

export function mapCountdownWithDays(row: CountdownRow, daysRemaining: number): CountdownWithDays {
  return { ...mapCountdown(row), days_remaining: daysRemaining };
}

export function mapLinkGroup(row: LinkGroupRow): LinkGroup {
  return { ...row };
}

export function mapLink(row: LinkRow): Link {
  return { ...row };
}

export function mapFeatureRequest(row: FeatureRequestRow): FeatureRequest {
  return { ...row };
}

export function mapAiDelegation(row: AiDelegationRow): AiDelegation {
  const refsRaw = parseJsonColumn<unknown>(row.result_refs, []);
  const resultRefs: AiDelegationResultRef[] = Array.isArray(refsRaw)
    ? refsRaw.filter(
        (item): item is AiDelegationResultRef =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as Record<string, unknown>).type === 'string' &&
          typeof (item as Record<string, unknown>).url === 'string',
      )
    : [];
  return {
    id: row.id,
    request_id: row.request_id,
    source_task_id: row.source_task_id,
    title: row.title,
    description: row.description,
    expected_deliverable: row.expected_deliverable,
    project_id: row.project_id,
    assignee_id: row.assignee_id,
    assignee_type: row.assignee_type,
    status: row.status,
    remote_issue_id: row.remote_issue_id,
    remote_issue_identifier: row.remote_issue_identifier,
    remote_issue_url: row.remote_issue_url,
    remote_status: row.remote_status,
    remote_status_category: row.remote_status_category,
    remote_updated_at: row.remote_updated_at,
    last_synced_at: row.last_synced_at,
    last_sync_error: row.last_sync_error,
    latest_progress: row.latest_progress,
    blocking_reason: row.blocking_reason,
    result_summary: row.result_summary,
    result_refs: resultRefs,
    has_result: Boolean(row.result_summary) || resultRefs.some((item) => item.type !== 'issue'),
    error: row.error,
    attempts: row.attempts,
    accessible: row.accessible === 1,
    archived_at: row.archived_at,
    returned_to_self_at: row.returned_to_self_at,
    dispatched_at: row.dispatched_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface AiDelegationAttachmentRow {
  id: string;
  delegation_id: string;
  filename: string;
  mime_type: string;
  size: number;
  sort_order: number;
  created_at: string;
}

export function mapAiDelegationAttachment(row: AiDelegationAttachmentRow): AiDelegationAttachment {
  return {
    id: row.id,
    filename: row.filename,
    mime_type: row.mime_type,
    size: row.size,
    url: `/api/ai-delegations/${encodeURIComponent(row.delegation_id)}/attachments/${encodeURIComponent(row.id)}`,
  };
}

export interface FeatureRequestAttachmentRow {
  id: string;
  request_id: string;
  filename: string;
  mime_type: string;
  size: number;
  sort_order: number;
  created_at: string;
}

export function mapFeatureRequestAttachment(row: FeatureRequestAttachmentRow): FeatureRequestAttachment {
  return {
    id: row.id,
    filename: row.filename,
    mime_type: row.mime_type,
    size: row.size,
    url: `/api/feature-requests/${encodeURIComponent(row.request_id)}/attachments/${encodeURIComponent(row.id)}`,
  };
}
