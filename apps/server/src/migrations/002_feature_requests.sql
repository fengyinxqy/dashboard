-- 002_feature_requests.sql — 页面提交的需求及自动领取状态

CREATE TABLE feature_requests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'failed')),
  issue_id TEXT,
  issue_identifier TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  claimed_at TEXT
);

CREATE INDEX idx_feature_requests_created ON feature_requests(created_at DESC);
CREATE INDEX idx_feature_requests_status ON feature_requests(status);
