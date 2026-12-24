import type {
  Countdown,
  CountdownWithDays,
  Event,
  FeatureRequest,
  FeatureRequestAttachment,
  FeatureRequestStatus,
  FocusSession,
  Habit,
  Link,
  LinkGroup,
  Note,
  Task,
  TaskPriority,
  TaskStatus,
} from '@dashboard/shared';

export interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  is_today_focus: number;
  due_date: string | null;
  sort_order: number;
  completed_at: string | null;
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

export function mapTask(row: TaskRow): Task {
  return { ...row, is_today_focus: row.is_today_focus === 1 };
}

export function mapHabit(row: HabitRow): Habit {
  return { ...row, archived: row.archived === 1 };
}

export function mapFocusSession(row: FocusSessionRow): FocusSession {
  return { ...row };
}

export function mapNote(row: NoteRow, tags: string[]): Note {
  return { ...row, tags, pinned: row.pinned === 1, archived: row.archived === 1 };
}

export function mapEvent(row: EventRow): Event {
  return { ...row, all_day: row.all_day === 1 };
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
