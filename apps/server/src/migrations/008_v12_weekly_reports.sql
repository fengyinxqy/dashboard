-- 008_v12_weekly_reports.sql — 洞察周报与 AI 解读缓存（G18）
-- 按用户 + 自然周（周一为 week_start）唯一；只保存聚合输入摘要、基础周报快照与已校验建议，不保存私密原文。

CREATE TABLE weekly_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  week_start TEXT NOT NULL,
  week_end TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  channel TEXT NOT NULL,
  report_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  suggestions_json TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, week_start)
);

CREATE INDEX idx_weekly_reports_user_week ON weekly_reports(user_id, week_start);
