-- 009_v12_ai_model_config.sql — 洞察周报 AI 模型通道配置（按用户隔离）
-- API Key 仅保存 AES-256-GCM 密文（v1:<salt>:<iv>:<tag>:<ciphertext>），不保存明文，也不保存任何明文片段。

CREATE TABLE ai_model_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  api_key_ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id)
);
