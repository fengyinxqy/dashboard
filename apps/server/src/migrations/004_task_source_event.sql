-- 004_task_source_event.sql — 任务关联来源日程（日程创建时可选同步生成待办）

ALTER TABLE tasks ADD COLUMN source_event_id TEXT REFERENCES events(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX idx_tasks_source_event_id ON tasks(source_event_id) WHERE source_event_id IS NOT NULL;
