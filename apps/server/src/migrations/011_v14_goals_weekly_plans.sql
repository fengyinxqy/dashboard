-- 011_v14_goals_weekly_plans.sql — v1.4 目标管理、周规划、动态重排与自然语言拆解
-- 约定：业务日期为 YYYY-MM-DD 本地自然日；时间戳为 ISO-8601 UTC；布尔用 0/1。
-- 兼容旧数据：全部为新增表，不修改既有业务表结构与历史记录。

CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  period_type TEXT NOT NULL CHECK (period_type IN ('year', 'quarter', 'month', 'custom')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  deadline TEXT,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
  progress_mode TEXT NOT NULL DEFAULT 'task_completion' CHECK (progress_mode IN ('task_completion', 'custom_value')),
  custom_value DOUBLE PRECISION,
  custom_target DOUBLE PRECISION,
  custom_unit TEXT NOT NULL DEFAULT '',
  completed_at TEXT,
  completed_early INTEGER NOT NULL DEFAULT 0 CHECK (completed_early IN (0, 1)),
  paused_at TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (period_end >= period_start),
  CHECK (deadline IS NULL OR (deadline >= period_start AND deadline <= period_end)),
  CHECK (custom_target IS NULL OR custom_target > 0),
  CHECK (custom_value IS NULL OR custom_value >= 0)
);

CREATE INDEX idx_goals_status_period ON goals(status, period_start, period_end);
CREATE INDEX idx_goals_deadline ON goals(deadline);
CREATE INDEX idx_goals_updated ON goals(updated_at);

CREATE TABLE goal_milestones (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_goal_milestones_goal ON goal_milestones(goal_id, sort_order, id);

CREATE TABLE goal_links (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('task', 'habit', 'ai_delegation')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (goal_id, target_type, target_id)
);

-- 同一任务/习惯/AI 任务最多归属一个目标，保证核心投入与非目标占比不重复计数
CREATE UNIQUE INDEX idx_goal_links_target ON goal_links(target_type, target_id);
CREATE INDEX idx_goal_links_goal ON goal_links(goal_id, target_type);

CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id)
) WITHOUT ROWID;

CREATE INDEX idx_task_dependencies_depends_on ON task_dependencies(depends_on_task_id);

CREATE TABLE weekly_plans (
  id TEXT PRIMARY KEY,
  week_start TEXT NOT NULL,
  week_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'confirmed', 'superseded')),
  method TEXT NOT NULL DEFAULT 'local' CHECK (method IN ('local')),
  baseline_version TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (week_end >= week_start)
);

CREATE INDEX idx_weekly_plans_week ON weekly_plans(week_start, status, created_at);
CREATE INDEX idx_weekly_plans_status ON weekly_plans(status);

CREATE TABLE weekly_plan_applications (
  id TEXT PRIMARY KEY,
  plan_id TEXT REFERENCES weekly_plans(id) ON DELETE SET NULL,
  week_start TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('weekly_plan', 'replan')),
  trigger TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_weekly_plan_applications_week ON weekly_plan_applications(week_start, kind, created_at);
CREATE INDEX idx_weekly_plan_applications_plan ON weekly_plan_applications(plan_id);

CREATE TABLE goal_decomposition_applications (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
