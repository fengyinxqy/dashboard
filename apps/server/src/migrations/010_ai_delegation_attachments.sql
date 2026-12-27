-- 010_ai_delegation_attachments.sql — AI 任务中心附件（含从提需求迁移的历史附件）

CREATE TABLE ai_delegation_attachments (
  id TEXT PRIMARY KEY,
  delegation_id TEXT NOT NULL REFERENCES ai_delegations(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  data BLOB
);

CREATE INDEX idx_ai_delegation_attachments_delegation ON ai_delegation_attachments(delegation_id, sort_order);
