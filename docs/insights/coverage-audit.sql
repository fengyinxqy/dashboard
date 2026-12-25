-- ARIE-40 数据覆盖与缺口审计查询（SQLite 方言，可直接用节点脚本 validate-fixture.mjs 或 sqlite3 执行）。
--
-- 时区约定：时间戳列为 UTC ISO-8601，业务日期列为本地自然日 YYYY-MM-DD。
-- 本文件按样例账本的 Asia/Shanghai（UTC+8，meta.offset_minutes=480）用 date(ts, '+8 hours') 换算。
-- PostgreSQL 等价写法：timezone('Asia/Shanghai', ts::timestamptz)::date（请在只读副本或只读事务中执行）。
-- 生产审计时把 '+8 hours' 替换为实际部署时区，且确认与应用 TZ 一致。
--
-- 每个查询以 `-- name: <标识>` 开头，validate-fixture.mjs 按名称拆分执行。
-- 注意：daily_reviews.snapshot_json 是不可变事实来源，但其可被后续 PUT 覆盖；本文件只统计现状，不能恢复旧版本。

-- name: table_row_counts
-- 内部审计查询：保留全表行数（含不可访问 AI 委派及其反馈），不得作为用户侧指标输出。
SELECT 'tasks' AS table_name, COUNT(*) AS row_count FROM tasks
UNION ALL SELECT 'events', COUNT(*) FROM events
UNION ALL SELECT 'focus_sessions', COUNT(*) FROM focus_sessions
UNION ALL SELECT 'habits', COUNT(*) FROM habits
UNION ALL SELECT 'habit_checkins', COUNT(*) FROM habit_checkins
UNION ALL SELECT 'daily_plans', COUNT(*) FROM daily_plans
UNION ALL SELECT 'daily_plan_carryovers', COUNT(*) FROM daily_plan_carryovers
UNION ALL SELECT 'daily_task_snapshots', COUNT(*) FROM daily_task_snapshots
UNION ALL SELECT 'daily_reviews', COUNT(*) FROM daily_reviews
UNION ALL SELECT 'schedule_suggestions', COUNT(*) FROM schedule_suggestions
UNION ALL SELECT 'ai_delegations', COUNT(*) FROM ai_delegations
UNION ALL SELECT 'ai_delegation_feedback', COUNT(*) FROM ai_delegation_feedback
ORDER BY table_name;

-- name: schema_tables_columns
SELECT m.name AS table_name, p.name AS column_name, p.type AS column_type, p.pk AS primary_key
FROM sqlite_master m
JOIN pragma_table_info(m.name) p
WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
ORDER BY m.name, p.cid;

-- name: audit_tables_present
-- 洞察 v1.2 若需要真正历史，这些审计/历史表当前（v1.1 schema）并不存在；返回空即代表缺失。
SELECT name
FROM sqlite_master
WHERE type = 'table'
  AND name IN (
    'task_history', 'task_status_history', 'event_history',
    'habit_schedule', 'habit_schedule_history',
    'ai_delegation_events', 'weekly_reports', 'ai_interpretations'
  )
ORDER BY name;

-- name: earliest_dates_by_source
SELECT 'tasks' AS source, MIN(date(created_at, '+8 hours')) AS earliest, MAX(date(created_at, '+8 hours')) AS latest FROM tasks
UNION ALL SELECT 'events', MIN(date), MAX(date) FROM events
UNION ALL SELECT 'focus_sessions', MIN(date(started_at, '+8 hours')), MAX(date(started_at, '+8 hours')) FROM focus_sessions
UNION ALL SELECT 'habits', MIN(date(created_at, '+8 hours')), MAX(date(created_at, '+8 hours')) FROM habits
UNION ALL SELECT 'habit_checkins', MIN(date), MAX(date) FROM habit_checkins
UNION ALL SELECT 'daily_plans', MIN(date), MAX(date) FROM daily_plans
UNION ALL SELECT 'daily_plan_carryovers', MIN(date), MAX(date) FROM daily_plan_carryovers
UNION ALL SELECT 'daily_task_snapshots', MIN(date), MAX(date) FROM daily_task_snapshots
UNION ALL SELECT 'daily_reviews', MIN(date), MAX(date) FROM daily_reviews
UNION ALL SELECT 'schedule_suggestions', MIN(plan_date), MAX(plan_date) FROM schedule_suggestions
UNION ALL SELECT 'ai_delegations', MIN(date(created_at, '+8 hours')), MAX(date(created_at, '+8 hours')) FROM ai_delegations WHERE accessible = 1
UNION ALL SELECT 'ai_delegation_feedback', MIN(date(f.created_at, '+8 hours')), MAX(date(f.created_at, '+8 hours')) FROM ai_delegation_feedback f WHERE EXISTS (SELECT 1 FROM ai_delegations d WHERE d.id = f.delegation_id AND d.accessible = 1)
ORDER BY source;

-- name: daily_record_markers
-- 一个日期只要有任一来源的“活动记录”即视为 recorded day（与 recompute.mjs 的 recordedSet 同口径）。
-- 未包含 due_date / updated_at / remote_updated_at / last_synced_at 这类非活动或非语义字段；
-- 特别是 events.updated_at 属于纯编辑时间，编辑旧日程不得把原本未记录的日期变为已记录。
-- 不可访问的 AI 委派（accessible != 1）及其关联反馈不参与覆盖日期计算。
-- 局限：focus_sessions.intervals 内部跨多日的中间日期未在 SQL 中展开（样例中无多日中间日）。
WITH markers(record_date, source) AS (
  SELECT date, 'daily_plans' FROM daily_plans
  UNION SELECT date, 'daily_reviews' FROM daily_reviews
  UNION SELECT date, 'daily_plan_carryovers' FROM daily_plan_carryovers
  UNION SELECT date, 'daily_task_snapshots' FROM daily_task_snapshots
  UNION SELECT date, 'events' FROM events
  UNION SELECT date(created_at, '+8 hours'), 'events' FROM events
  UNION SELECT date, 'habit_checkins' FROM habit_checkins
  UNION SELECT date(created_at, '+8 hours'), 'habit_checkins' FROM habit_checkins
  UNION SELECT date(created_at, '+8 hours'), 'tasks' FROM tasks
  UNION SELECT date(completed_at, '+8 hours'), 'tasks' FROM tasks WHERE completed_at IS NOT NULL
  UNION SELECT date(cancelled_at, '+8 hours'), 'tasks' FROM tasks WHERE cancelled_at IS NOT NULL
  UNION SELECT date(started_at, '+8 hours'), 'focus_sessions' FROM focus_sessions
  UNION SELECT date(ended_at, '+8 hours'), 'focus_sessions' FROM focus_sessions WHERE ended_at IS NOT NULL
  UNION SELECT date(created_at, '+8 hours'), 'focus_sessions' FROM focus_sessions
  UNION SELECT date(created_at, '+8 hours'), 'ai_delegations' FROM ai_delegations WHERE accessible = 1
  UNION SELECT date(dispatched_at, '+8 hours'), 'ai_delegations' FROM ai_delegations WHERE accessible = 1 AND dispatched_at IS NOT NULL
  UNION SELECT date(archived_at, '+8 hours'), 'ai_delegations' FROM ai_delegations WHERE accessible = 1 AND archived_at IS NOT NULL
  UNION SELECT date(returned_to_self_at, '+8 hours'), 'ai_delegations' FROM ai_delegations WHERE accessible = 1 AND returned_to_self_at IS NOT NULL
  UNION SELECT date(f.created_at, '+8 hours'), 'ai_delegation_feedback' FROM ai_delegation_feedback f WHERE EXISTS (SELECT 1 FROM ai_delegations d WHERE d.id = f.delegation_id AND d.accessible = 1)
  UNION SELECT plan_date, 'schedule_suggestions' FROM schedule_suggestions
  UNION SELECT date(created_at, '+8 hours'), 'schedule_suggestions' FROM schedule_suggestions
  UNION SELECT date(confirmed_at, '+8 hours'), 'schedule_suggestions' FROM schedule_suggestions WHERE confirmed_at IS NOT NULL
)
SELECT record_date, COUNT(DISTINCT source) AS source_count, GROUP_CONCAT(DISTINCT source) AS sources
FROM markers
WHERE record_date IS NOT NULL
GROUP BY record_date
ORDER BY record_date;

-- name: coverage_gap_days
-- 从最早记录日到最晚记录日逐日展开，标出 unrecorded 空洞（between 最早与最晚记录日之间没有任何活动记录）。
-- 与 daily_record_markers 同口径：排除 events.updated_at 等纯编辑时间，并过滤不可访问 AI 委派/反馈。
WITH RECURSIVE
markers(record_date) AS (
  SELECT date FROM daily_plans
  UNION SELECT date FROM daily_reviews
  UNION SELECT date FROM daily_plan_carryovers
  UNION SELECT date FROM daily_task_snapshots
  UNION SELECT date FROM events
  UNION SELECT date(created_at, '+8 hours') FROM events
  UNION SELECT date FROM habit_checkins
  UNION SELECT date(created_at, '+8 hours') FROM habit_checkins
  UNION SELECT date(created_at, '+8 hours') FROM tasks
  UNION SELECT date(completed_at, '+8 hours') FROM tasks WHERE completed_at IS NOT NULL
  UNION SELECT date(cancelled_at, '+8 hours') FROM tasks WHERE cancelled_at IS NOT NULL
  UNION SELECT date(started_at, '+8 hours') FROM focus_sessions
  UNION SELECT date(ended_at, '+8 hours') FROM focus_sessions WHERE ended_at IS NOT NULL
  UNION SELECT date(created_at, '+8 hours') FROM focus_sessions
  UNION SELECT date(created_at, '+8 hours') FROM ai_delegations WHERE accessible = 1
  UNION SELECT date(dispatched_at, '+8 hours') FROM ai_delegations WHERE accessible = 1 AND dispatched_at IS NOT NULL
  UNION SELECT date(archived_at, '+8 hours') FROM ai_delegations WHERE accessible = 1 AND archived_at IS NOT NULL
  UNION SELECT date(returned_to_self_at, '+8 hours') FROM ai_delegations WHERE accessible = 1 AND returned_to_self_at IS NOT NULL
  UNION SELECT date(f.created_at, '+8 hours') FROM ai_delegation_feedback f WHERE EXISTS (SELECT 1 FROM ai_delegations d WHERE d.id = f.delegation_id AND d.accessible = 1)
  UNION SELECT plan_date FROM schedule_suggestions
  UNION SELECT date(created_at, '+8 hours') FROM schedule_suggestions
  UNION SELECT date(confirmed_at, '+8 hours') FROM schedule_suggestions WHERE confirmed_at IS NOT NULL
),
bounds AS (
  SELECT MIN(record_date) AS min_date, MAX(record_date) AS max_date
  FROM markers
  WHERE record_date IS NOT NULL
),
days(d) AS (
  SELECT min_date FROM bounds WHERE min_date IS NOT NULL
  UNION ALL
  SELECT date(d, '+1 day') FROM days, bounds WHERE d < max_date
)
SELECT d AS record_date,
       CASE WHEN m.record_date IS NULL THEN 'unrecorded' ELSE 'recorded' END AS state
FROM days
LEFT JOIN (SELECT DISTINCT record_date FROM markers WHERE record_date IS NOT NULL) m ON m.record_date = d
ORDER BY d;

-- name: review_status_counts
SELECT status,
       COUNT(*) AS total,
       SUM(CASE WHEN skipped_at IS NOT NULL THEN 1 ELSE 0 END) AS skipped,
       SUM(CASE WHEN snapshot_json IS NOT NULL AND length(snapshot_json) > 0 THEN 1 ELSE 0 END) AS with_snapshot
FROM daily_reviews
GROUP BY status
ORDER BY status;

-- name: review_snapshot_overwrites
-- final 复盘当前仍会在后续 PUT 时被重算并覆盖 snapshot_json；updated_at > created_at 说明快照被重写。
SELECT COUNT(*) AS total_reviews,
       SUM(CASE WHEN updated_at > created_at THEN 1 ELSE 0 END) AS updated_after_create,
       SUM(CASE WHEN status = 'final' AND updated_at > created_at THEN 1 ELSE 0 END) AS final_updated_after_create
FROM daily_reviews;

-- name: focus_status_counts
SELECT mode, status,
       COUNT(*) AS total,
       SUM(CASE WHEN intervals IS NOT NULL THEN 1 ELSE 0 END) AS with_intervals,
       SUM(CASE WHEN task_id IS NULL THEN 1 ELSE 0 END) AS standalone,
       SUM(CASE WHEN actual_minutes IS NULL THEN 1 ELSE 0 END) AS null_actual
FROM focus_sessions
GROUP BY mode, status
ORDER BY mode, status;

-- name: habit_schema_summary
SELECT COUNT(*) AS total_habits,
       SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END) AS archived_habits,
       MIN(target_days_per_week) AS min_target_per_week,
       MAX(target_days_per_week) AS max_target_per_week
FROM habits;

-- name: habit_checkin_by_archive
SELECT h.archived,
       COUNT(DISTINCT h.id) AS habits,
       COUNT(c.habit_id) AS checkins,
       MIN(c.date) AS earliest_checkin,
       MAX(c.date) AS latest_checkin
FROM habits h
LEFT JOIN habit_checkins c ON c.habit_id = h.id
GROUP BY h.archived
ORDER BY h.archived;

-- name: task_state_counts
SELECT status,
       CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled_at_set' ELSE 'active' END AS cancel_marker,
       COUNT(*) AS total
FROM tasks
GROUP BY status, cancel_marker
ORDER BY status, cancel_marker;

-- name: event_linkage_counts
SELECT all_day,
       CASE WHEN task_id IS NULL THEN 'no_task' ELSE 'task_linked' END AS task_link,
       COUNT(*) AS total
FROM events
GROUP BY all_day, task_link
ORDER BY all_day, task_link;

-- name: carryover_action_counts
SELECT action, COUNT(*) AS total, MIN(date) AS earliest, MAX(date) AS latest
FROM daily_plan_carryovers
GROUP BY action
ORDER BY action;

-- name: ai_status_and_access
-- 内部审计查询：同时列出 accessible=0 行以核对权限隔离；用户侧输出必须过滤 accessible != 1，
-- 且不返回被排除记录的 ID 或数量。
SELECT status, accessible,
       COUNT(*) AS total,
       SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived_at_set,
       SUM(CASE WHEN dispatched_at IS NOT NULL THEN 1 ELSE 0 END) AS dispatched_at_set,
       SUM(CASE WHEN returned_to_self_at IS NOT NULL THEN 1 ELSE 0 END) AS returned_at_set,
       SUM(CASE WHEN attempts > 1 THEN 1 ELSE 0 END) AS retried_rows
FROM ai_delegations
GROUP BY status, accessible
ORDER BY status, accessible;

-- name: ai_archive_cycle_stats
-- 可复核的交付周期替代口径：archived_at - dispatched_at（仅 accessible=1 的已归档记录）。
SELECT COUNT(*) AS archived_accessible,
       ROUND(MIN((julianday(archived_at) - julianday(dispatched_at)) * 1440), 2) AS min_cycle_minutes,
       ROUND(MAX((julianday(archived_at) - julianday(dispatched_at)) * 1440), 2) AS max_cycle_minutes
FROM ai_delegations
WHERE status = 'archived' AND accessible = 1
  AND archived_at IS NOT NULL AND dispatched_at IS NOT NULL;

-- name: ai_timestamp_coverage
-- 内部审计查询：统计全表时间戳缺口（含不可访问行），仅用于数据质量评估。
SELECT COUNT(*) AS total,
       SUM(CASE WHEN dispatched_at IS NULL THEN 1 ELSE 0 END) AS missing_dispatched,
       SUM(CASE WHEN status = 'archived' AND archived_at IS NULL THEN 1 ELSE 0 END) AS archived_without_timestamp,
       SUM(CASE WHEN status IN ('failed', 'cancelled') AND returned_to_self_at IS NULL THEN 1 ELSE 0 END) AS failed_or_cancelled_not_returned
FROM ai_delegations;
