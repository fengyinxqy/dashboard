# 周报 AI 模型配置（服务端）

[返回 README](../README.md) · [示例配置](../.env.example)

## 本地环境变量（.env）

本地启动（`npm run dev` / `npm run dev:server` / `npm start`）时，服务端会依次读取仓库根目录的 `.env.local`、`.env`（文件不存在则跳过）。优先级：进程环境变量 > `.env.local` > `.env`。`npm run dev` 下服务进程的工作目录是 `apps/server`，但 `.env` 固定从仓库根目录读取，不要放到 `apps/server/` 下。`.env` 与 `.env.local` 已被 `.gitignore` 忽略，切勿提交真实密钥。

保存/读取周报 AI 模型 API Key 必须配置 `AI_CONFIG_ENCRYPTION_KEY`（至少 16 个字符，缺失时保存返回 `503 SERVICE_UNAVAILABLE`）。本地配置步骤：

```bash
cp .env.example .env   # 仅在 .env 不存在时复制，已有文件请直接编辑
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
# 将输出写入 .env：AI_CONFIG_ENCRYPTION_KEY=<上一步生成值>
npm run dev
```

也可以只对当前终端临时设置：PowerShell 执行 `$env:AI_CONFIG_ENCRYPTION_KEY = "<生成值>"; npm run dev`；Git Bash / macOS / Linux 执行 `export AI_CONFIG_ENCRYPTION_KEY=<生成值> && npm run dev`。

- 修改 `.env` 后需重启后端进程；`tsx watch` 只监听源码，不会监听 `.env`。
- 更换 `AI_CONFIG_ENCRYPTION_KEY` 后，之前保存的 API Key 密文无法解密，需要在页面重新保存 API Key。
- 未配置密钥时服务仍可启动，但启动日志会打印告警，保存模型配置返回 `503`。

## 协议与配置

周报 AI 解读支持用户在前端自行填写模型地址、模型 ID 与 API Key，按用户隔离保存在 `ai_model_configs`（迁移 `009_v12_ai_model_config.sql`），支持两种协议：

- **OpenAI Chat Completions**：`Authorization: Bearer <key>`；Base URL 未以 `/chat/completions` 结尾时追加 `/chat/completions`（`https://api.openai.com/v1` → `/v1/chat/completions`；DeepSeek `https://api.deepseek.com` → `/chat/completions`）。
- **Anthropic Messages**：`x-api-key: <key>` + `anthropic-version`；Base URL 已以 `/messages` 结尾则原样使用，以 `/v1` 结尾追加 `/messages`，否则追加 `/v1/messages`（`https://api.anthropic.com` → `/v1/messages`；DeepSeek `https://api.deepseek.com/anthropic` → `/anthropic/v1/messages`）。

前端可直接复用 `@dashboard/shared` 中的契约：`AI_PROVIDER_PRESETS`、`AI_BASE_URL_EXAMPLES`（含 DeepSeek 两种协议示例）、`aiModelConfigSaveSchema`、`AiModelConfigView` 与 `AI_API_KEY_MASK`。

## 接口契约

- `GET /api/insights/ai-config`：返回当前受信用户的配置视图 `{ data: { configured, provider, provider_label, base_url, model, api_key_configured, api_key_mask, updated_at } }`；未配置时 `configured: false`、`api_key_mask: null`。**绝不返回 API Key 明文或片段**，只返回固定掩码 `••••••••`；读取不会发起任何模型请求。
- `PUT /api/insights/ai-config`：请求体 `{ provider: 'openai' | 'anthropic', base_url, model, api_key? }`（严格校验，拒绝未知字段与空白字符）。
  - 首次保存必须提供 `api_key`。
  - 修改 `provider` 或规范化后的 `base_url` 时必须重新提供 `api_key`，旧 Key 绝不会发送到新地址（返回 `400 BAD_REQUEST` 提示）。
  - 协议与地址不变时可用新 Key 替换，或仅修改 `model` 并沿用已保存密钥。
  - 保存/清除都会清空该用户的周报建议缓存；**保存配置本身不触发推理**。
  - 地址不符合安全要求返回 `400 BAD_REQUEST`；部署未配置 `AI_CONFIG_ENCRYPTION_KEY` 时返回 `503 SERVICE_UNAVAILABLE`。
- `DELETE /api/insights/ai-config`：清除当前用户配置与周报建议缓存，幂等，返回未配置视图。

## 密钥保护与上游请求安全

- API Key 使用 AES-256-GCM 加密后落库（每行独立随机 salt + scrypt 派生密钥 + 随机 IV，格式 `v1:<salt>:<iv>:<tag>:<ciphertext>`），数据库、接口响应与错误信息均不出现明文，也不记录到日志。
- 使用模型配置时必须配置 `AI_CONFIG_ENCRYPTION_KEY`（至少 16 字符，建议如 `openssl rand -base64 32`）；缺失或长度不足时 fail closed（保存返回 503，已保存配置调用模型返回 `offline` 并提示重新保存），不会回退明文存储。更换该密钥后需用户重新保存 API Key。
- 受信用户隔离沿用 `x-dashboard-user`：Vercel 开启 Basic Auth 时由登录用户名覆盖该头，否则删除客户端传入值；本地/未开启 Basic Auth 时回退 `local`（或用 `DASHBOARD_BASIC_USER` 派生）。周报缓存与模型配置都按该标识隔离。
- 上游地址仅允许 `https://`（生产默认策略）；拒绝 `localhost`、内网/保留 IP、元数据域名、内网后缀与单标签主机名、URL 中的用户名密码/查询参数/锚点。发起请求前会对域名重新解析并校验**全部**解析结果均为公网地址，连接固定到已校验 IP（HTTPS 仍按真实主机名校验 SNI/证书）。
- 不跟随任何重定向（3xx 直接拒绝并提示），响应体上限 1 MiB，单次请求 15 秒超时；错误分类为鉴权失败（401/403）、限流（429）、HTTP 错误、超时、网络、重定向、目标地址不合规、响应无法解析、配置不可用，并转为可操作提示，均保留基础周报。
- 提示词只发送周报聚合指标快照（不含任务标题、笔记、复盘原文等私密内容）；模型输出仍经过既有行动枚举与数值证据严格校验，无法解析为合法 JSON 时判定 `validation_failed`。
- 周报 AI 通道名称为 `model:<provider>:<model>`，每次请求按当前用户最新配置动态解析；配置变更或清除后不会复用旧缓存。

## 本机模型服务（仅可信本地运行）

默认服务端只允许公网 `https://` 上游。后端与模型服务运行在同一台机器时（例如本地 Ollama、LM Studio 或自建兼容服务），通过环境变量 `AI_LOCAL_MODEL_ENDPOINTS` 显式开启受控本机端点白名单：

```bash
# 仓库根目录 .env（或进程环境变量）；多个端点用逗号分隔
AI_LOCAL_MODEL_ENDPOINTS=http://127.0.0.1:11434/v1
```

- **白名单规则**：仅接受回环 IP 字面量（`127.0.0.1` 或 `[::1]`）且必须带显式端口；解析失败的条目直接忽略（fail closed）。放行按 `scheme + 主机 + 端口` 精确匹配，同一主机的其他端口、`localhost` 别名、内网 IP 与元数据地址（如 `169.254.169.254`）仍被拒绝，不会开放任意本机端口。
- **生效范围**：设置/保存（`PUT /api/insights/ai-config`）、生成与重试（`POST /api/insights/weekly-report/ai`）均可使用白名单内 `http://127.0.0.1:<端口>/v1` 等 Base URL，OpenAI Chat Completions 与 Anthropic Messages 两种协议均兼容。未配置该变量时保持严格公网 HTTPS 校验。启动日志会打印已启用的白名单 origin。
- **安全边界**：仍禁止跟随重定向；请求前校验目标地址并固定连接到已校验 IP；API Key 仍 AES-256-GCM 加密落库，修改协议或地址必须重填 Key（旧 Key 不会发往新地址）。
- **错误提示**：区分「地址被安全策略拦截」与「连接失败」——被拦截时会说明当前服务端未开启本机访问、云端后端无法通过回环地址访问用户电脑，以及需在服务端配置 `AI_LOCAL_MODEL_ENDPOINTS`；已放行但连不上时提示检查本机模型服务是否启动、端口是否一致。两种情况都保留基础周报。
- **可复制的配置示例**（前端「模型设置」中也已提供本机示例按钮）：
  - OpenAI 兼容（Ollama / LM Studio 等）：协议 `openai`，Base URL `http://127.0.0.1:11434/v1`，模型 ID 填本机实际模型名，API Key 在服务无需鉴权时可填任意非空本地占位值（如 `local-key`，仍会被加密存储）；服务端请求 `http://127.0.0.1:11434/v1/chat/completions`。
  - Anthropic 兼容：协议 `anthropic`，Base URL `http://127.0.0.1:11434/v1`，模型 ID 填本机实际模型名；服务端请求 `http://127.0.0.1:11434/v1/messages`。
- **使用步骤**：在仓库根目录 `.env` 写入 `AI_CONFIG_ENCRYPTION_KEY` 与 `AI_LOCAL_MODEL_ENDPOINTS` → 启动本机模型服务 → 重启后端（`.env` 修改需重启）→ 前端打开周报「模型设置」选择本机示例或手动填写 → 保存后触发 AI 解读或点击重试。若模型改换了端口，需同步更新白名单并重启后端。
- **云端部署注意**：Vercel 等云端环境不要配置该变量；后端运行在云端时 `127.0.0.1` 指向云主机自身，无法访问你本地电脑，请改用公网 HTTPS 模型地址。

## 排查：官方地址报「模型地址不符合安全要求」

周报 AI 解读在地址校验失败时按失败阶段给出不同提示，不再共用一条笼统文案：

- **地址格式不正确**（`invalid_url`）：Base URL 写法非法，到「模型设置」填写完整 `https://` 地址（如 `https://api.deepseek.com`）。
- **主机名或 IP 属于内网/元数据地址**（`blocked_host` / `blocked_address`）：改用公网 HTTPS 域名即可，无需配置任何白名单。
- **域名 DNS 解析返回内网或保留地址**（`blocked_address`）：提示会给出域名与命中的解析结果。这通常由本机代理 fake-ip（`198.18.0.0/15`）、VPN、hosts 或 DNS 改写导致，并非模型地址填错。最小诊断步骤：

  ```bash
  nslookup api.deepseek.com            # 查看本机实际解析结果，正常应为公网 IP
  nslookup api.deepseek.com 223.5.5.5  # 用公共 DNS 复核
  ```

  若使用 Fake-IP，可将 `api.deepseek.com` 加入代理的真实 DNS 解析例外列表，并用以下命令核对 Node 看到的所有地址（系统 hosts 与 nslookup 结果可能不同）。修正本机 DNS/代理后直接重试即可，无需修改模型设置，也无需配置 `AI_LOCAL_MODEL_ENDPOINTS`。安全策略不会放宽：请求前仍校验全部解析结果均为公网地址，并固定连接到已校验 IP。
- **无法解析域名**（`dns_failed`）：检查模型地址拼写与本机网络/DNS。

```bash
node -e "require('node:dns').lookup('api.deepseek.com',{all:true},console.log)"
```

官方地址 `https://api.deepseek.com`（OpenAI 协议）与 `https://api.deepseek.com/anthropic`（Anthropic 协议）在正常公网 DNS 下解析为公网地址，无需 `AI_LOCAL_MODEL_ENDPOINTS`。
