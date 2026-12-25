-- 007_v11_daily_planning_ai.sql — v1.1 每日计划/复盘与 AI 任务中心

ALTER TABLE tasks ADD COLUMN estimated_minutes INTEGER;
ALTER TABLE tasks ADD COLUMN cancelled_at TEXT;
CREATE INDEX idx_tasks_cancelled_at ON tasks(cancelled_at);

ALTER TABLE events ADD COLUMN task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX idx_events_task_id ON events(task_id);

ALTER TABLE focus_sessions ADD COLUMN intervals TEXT;

-- 兼容 ARIE-25 的 source_event_id 单条关联：回填到新字段，后续同一任务可关联多个日程
UPDATE events
SET task_id = (SELECT t.id FROM tasks t WHERE t.source_event_id = events.id LIMIT 1)
WHERE task_id IS NULL AND EXISTS (SELECT 1 FROM tasks t WHERE t.source_event_id = events.id);

CREATE TABLE daily_plans (
  date TEXT PRIMARY KEY,
  work_start TEXT NOT NULL DEFAULT '09:00',
  work_end TEXT NOT NULL DEFAULT '18:00',
  focus_task_ids TEXT,
  skipped_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE daily_plan_carryovers (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('move', 'keep', 'cancel')),
  target_date TEXT,
  previous_due_date TEXT,
  task_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (date, task_id)
);

CREATE INDEX idx_daily_plan_carryovers_date ON daily_plan_carryovers(date);

CREATE TABLE daily_task_snapshots (
  date TEXT NOT NULL,
  task_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (date, task_id)
) WITHOUT ROWID;

CREATE TABLE daily_reviews (
  date TEXT PRIMARY KEY,
  reflection TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
  skipped_at TEXT,
  snapshot_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE schedule_suggestions (
  id TEXT PRIMARY KEY,
  plan_date TEXT NOT NULL,
  items_json TEXT NOT NULL,
  unscheduled_json TEXT NOT NULL DEFAULT '[]',
  confirmed_at TEXT,
  created_events_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE ai_delegations (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  source_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  expected_deliverable TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  assignee_id TEXT,
  assignee_type TEXT CHECK (assignee_type IS NULL OR assignee_type IN ('member', 'agent', 'squad')),
  status TEXT NOT NULL CHECK (
    status IN ('awaiting_pickup', 'running', 'needs_user', 'pending_acceptance', 'archived', 'failed', 'cancelled')
  ),
  remote_issue_id TEXT,
  remote_issue_identifier TEXT,
  remote_issue_url TEXT,
  remote_status TEXT,
  remote_status_category TEXT,
  remote_updated_at TEXT,
  last_synced_at TEXT,
  last_sync_error TEXT,
  latest_progress TEXT,
  blocking_reason TEXT,
  result_summary TEXT,
  result_refs TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  accessible INTEGER NOT NULL DEFAULT 1 CHECK (accessible IN (0, 1)),
  archived_at TEXT,
  returned_to_self_at TEXT,
  dispatch_lock_until TEXT,
  dispatched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_ai_delegations_remote_issue ON ai_delegations(remote_issue_id) WHERE remote_issue_id IS NOT NULL;
CREATE INDEX idx_ai_delegations_status ON ai_delegations(status, updated_at);
CREATE INDEX idx_ai_delegations_source_task ON ai_delegations(source_task_id);

CREATE TABLE ai_delegation_feedback (
  id TEXT PRIMARY KEY,
  delegation_id TEXT NOT NULL REFERENCES ai_delegations(id) ON DELETE CASCADE,
  request_id TEXT,
  content TEXT NOT NULL,
  remote_comment_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (delegation_id, request_id)
);

CREATE INDEX idx_ai_delegation_feedback_delegation ON ai_delegation_feedback(delegation_id, created_at);
