-- 003_feature_request_attachments.sql — 提需求附带的图片附件元数据

CREATE TABLE feature_request_attachments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES feature_requests(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_feature_request_attachments_request ON feature_request_attachments(request_id, sort_order);
