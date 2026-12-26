# 个人工作台 · Daily Cockpit

本地全栈效率启动台：Vue 3（Naive UI）前端 + Node.js（Fastify）本地服务 + SQLite / PostgreSQL 存储。首期 5 大模块（今日工作台与专注计时、任务与习惯打卡、闪念与 Markdown 便签、高频导航与 `Ctrl/Cmd + K` 命令面板、日程时间线与倒计时）已完整打通。

## 目录结构

```text
apps/
  server/        Fastify + node:sqlite 本地服务（API + 静态托管）
  web/           Vue 3 + Vite 前端（开发态 proxy /api -> :3001）
packages/
  shared/        Zod 校验 schema 与 TS 类型（前后端唯一契约来源）
data/            运行期 SQLite 数据库与备份（已 gitignore）
```

## 快速开始

环境：Node.js >= 22（本机 v22.23.2）、npm 11。

```bash
npm install          # 安装全部 workspace 依赖

npm run dev          # 开发：server(:3001) + web(:5173) 并行，/api 由 Vite 代理
npm run dev:server   # 仅启动后端（tsx watch）
npm run build        # 构建前端（apps/web/dist）
npm start            # 单命令：构建前端并启动服务，访问 http://127.0.0.1:3001
npm test             # 服务端单元/接口测试（Vitest）
npm run typecheck    # TypeScript 严格类型检查
```

环境变量：`PORT`（默认 `3001`）、`HOST`（默认 `127.0.0.1`）、`DATA_DIR`（默认仓库根 `data/`）、`LOG_LEVEL`（默认 `info`）、`DATABASE_URL`（可选，设置后改用 PostgreSQL/Neon 存储）、`AI_CONFIG_ENCRYPTION_KEY`（至少 16 个字符；保存/读取周报 AI 模型 API Key 时必需，未配置时保存返回 `503 SERVICE_UNAVAILABLE`，不会降级为明文存储）、`AI_LOCAL_MODEL_ENDPOINTS`（可选，可信本地运行时允许访问的本机模型端点白名单，见「本机模型服务（仅可信本地运行）」）。本地开发可写入仓库根目录 `.env`，启动时自动加载（见「本地环境变量（.env）」）。

生产形态下服务端同时托管 `/api` 与 `apps/web/dist`，非 `/api` 的 GET 请求回退到 `index.html`。

## 本地环境变量（.env）

本地启动（`npm run dev` / `npm run dev:server` / `npm start`）时，服务端会依次读取仓库根目录的 `.env.local`、`.env`（文件不存在则跳过）。优先级：进程环境变量 > `.env.local` > `.env`。`npm run dev` 下服务进程的工作目录是 `apps/server`，但 `.env` 固定从仓库根目录读取，不要放到 `apps/server/` 下。`.env` 与 `.env.local` 已被 `.gitignore` 忽略，切勿提交真实密钥。

保存/读取周报 AI 模型 API Key 必须配置 `AI_CONFIG_ENCRYPTION_KEY`（至少 16 个字符，缺失时保存返回 `503 SERVICE_UNAVAILABLE`）。本地配置步骤：

```bash
cp .env.example .env   # Windows 可手动新建仓库根目录 .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
# 将输出写入 .env：AI_CONFIG_ENCRYPTION_KEY=<上一步生成值>
npm run dev
```

也可以只对当前终端临时设置：PowerShell 执行 `$env:AI_CONFIG_ENCRYPTION_KEY = "<生成值>"; npm run dev`；Git Bash / macOS / Linux 执行 `export AI_CONFIG_ENCRYPTION_KEY=<生成值> && npm run dev`。

- 修改 `.env` 后需重启后端进程；`tsx watch` 只监听源码，不会监听 `.env`。
- 更换 `AI_CONFIG_ENCRYPTION_KEY` 后，之前保存的 API Key 密文无法解密，需要在页面重新保存 API Key。
- 未配置密钥时服务仍可启动，但启动日志会打印告警，保存模型配置返回 `503`。

## 任务 worktree 依赖复用

在 linked worktree（包括 Multica 任务 worktree）中运行项目脚本时，会先执行 `npm run deps:ensure`，复用主工作区已安装的 `node_modules`，避免每次运行都重新 `npm ci`：

- 若主工作区已安装依赖、`package-lock.json` 一致且安装未过期，则直接复用：优先以目录联接 / 符号链接接入（`@dashboard/*` 等 workspace 包重新指向当前 worktree 的源码目录）；运行环境禁止链接到工作区外时，回退为多线程快速复制已安装的 `node_modules`（Windows `robocopy /MT`），同样不重新安装。
- 若主工作区依赖缺失、`package-lock.json` 不一致或已过期，则自动回退到当前 worktree 的 `npm ci`，保证依赖版本正确。
- 在新机器/新环境首次使用前，先在主工作区执行一次 `npm install` 作为依赖来源；更新依赖版本后同样在主工作区重新安装。

需要单独准备依赖（例如直接执行 `npx vitest`）时，先运行一次：

```bash
npm run deps:ensure
```

## 存储与备份

- 数据库：未设置 `DATABASE_URL` 时使用本地 SQLite `data/dashboard.db`，启动时执行 `PRAGMA journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000`；设置 `DATABASE_URL`（`postgres://...`）时切换为 PostgreSQL 驱动（`pg` 连接池），服务层与路由代码保持同一套 SQL。
- 迁移：`apps/server/src/migrations/*.sql`，SQLite 按 `PRAGMA user_version` 顺序执行；PostgreSQL 使用 `schema_migrations` 记录版本并以事务级咨询锁串行化并发迁移。
- SQLite 驱动：使用 Node 22 内置 `node:sqlite`（零原生依赖；启动会打印 ExperimentalWarning，功能实测可用）。本机缺少原生编译工具链，`better-sqlite3` 安装失败，故采用该内置方案。
- 方言翻译：PostgreSQL 驱动会把命名参数 `@name` / 位置参数 `?` 转为 `$n`，`INSERT OR IGNORE` 转为 `ON CONFLICT DO NOTHING`，`LIKE` 转为大小写不敏感的 `ILIKE`（与 SQLite 默认行为一致）。
- 备份：SQLite 模式下服务启动时若 `data/backups/` 最新快照超过 24 小时，则用 `VACUUM INTO` 生成快照，保留最近 7 份；`POST /api/import?mode=replace` 前强制执行一次 `pre-import` 快照。PostgreSQL 模式不支持本地快照，相关步骤自动跳过。
- 可移植备份：`GET /api/export` 导出 JSON 全量快照，`POST /api/import?mode=merge|replace` 恢复。

## 接口约定

- 成功：`{ "data": <payload> }`，列表可带 `meta: { "total": n }`；创建 `201`，删除 `204`（取消打卡返回 `200` + 状态）。
- 失败：`{ "error": { "code", "message", "details"? } }`，`code` 为 `VALIDATION_ERROR` / `NOT_FOUND` / `CONFLICT` / `BAD_REQUEST` / `BRIDGE_UNAVAILABLE` / `SERVICE_UNAVAILABLE` / `INTERNAL_ERROR`。
- `GET /api/export` 例外：直接返回快照对象 `{ version, exported_at, data }`。
- 主键为服务端生成 UUID；时间戳为 ISO-8601 UTC；业务日期为本地 `YYYY-MM-DD`；时刻为 `HH:mm`。
- 输入在路由边界用 `packages/shared` 的 Zod schema 严格校验（拒绝未知字段）；所有 SQL 参数绑定。
- 响应/请求字段类型统一从 `@dashboard/shared` 导入，前端 `apps/web/package.json` 添加 `"@dashboard/shared": "*"` 后即可直接复用。

接口一览：

| 领域 | 接口 |
| --- | --- |
| 今日聚合 | `GET /api/dashboard/today?date=YYYY-MM-DD` |
| 任务 | `GET/POST /api/tasks`、`PATCH/DELETE /api/tasks/:id` |
| 习惯与打卡 | `GET/POST /api/habits`、`PATCH/DELETE /api/habits/:id`、`PUT/DELETE /api/habits/:id/checkins/:date` |
| 专注计时 | `GET/POST /api/focus-sessions` |
| 闪念与便签 | `GET/POST /api/notes`、`PATCH/DELETE /api/notes/:id`、`POST /api/notes/:id/convert-to-task` |
| 日程与倒计时 | `GET/POST /api/events`、`PATCH/DELETE /api/events/:id`、`GET/POST /api/countdowns`、`PATCH/DELETE /api/countdowns/:id` |
| 高频导航 | `GET/POST /api/link-groups`、`PATCH/DELETE /api/link-groups/:id`、`PUT /api/link-groups/reorder`、`GET/POST /api/links`、`PATCH/DELETE /api/links/:id`、`PUT /api/links/reorder` |
| 洞察与周报 | `GET /api/insights/weekly-report`、`POST /api/insights/weekly-report/ai`、`GET/PUT/DELETE /api/insights/ai-config` |
| 搜索与系统 | `GET /api/search?q=&limit=`、`GET /api/export`、`POST /api/import?mode=merge\|replace`、`GET /api/health` |

## 周报 AI 模型配置（服务端）

周报 AI 解读支持用户在前端自行填写模型地址、模型 ID 与 API Key，按用户隔离保存在 `ai_model_configs`（迁移 `009_v12_ai_model_config.sql`），支持两种协议：

- **OpenAI Chat Completions**：`Authorization: Bearer <key>`；Base URL 未以 `/chat/completions` 结尾时追加 `/chat/completions`（`https://api.openai.com/v1` → `/v1/chat/completions`；DeepSeek `https://api.deepseek.com` → `/chat/completions`）。
- **Anthropic Messages**：`x-api-key: <key>` + `anthropic-version`；Base URL 已以 `/messages` 结尾则原样使用，以 `/v1` 结尾追加 `/messages`，否则追加 `/v1/messages`（`https://api.anthropic.com` → `/v1/messages`；DeepSeek `https://api.deepseek.com/anthropic` → `/anthropic/v1/messages`）。

前端可直接复用 `@dashboard/shared` 中的契约：`AI_PROVIDER_PRESETS`、`AI_BASE_URL_EXAMPLES`（含 DeepSeek 两种协议示例）、`aiModelConfigSaveSchema`、`AiModelConfigView` 与 `AI_API_KEY_MASK`。

### 接口契约

- `GET /api/insights/ai-config`：返回当前受信用户的配置视图 `{ data: { configured, provider, provider_label, base_url, model, api_key_configured, api_key_mask, updated_at } }`；未配置时 `configured: false`、`api_key_mask: null`。**绝不返回 API Key 明文或片段**，只返回固定掩码 `••••••••`；读取不会发起任何模型请求。
- `PUT /api/insights/ai-config`：请求体 `{ provider: 'openai' | 'anthropic', base_url, model, api_key? }`（严格校验，拒绝未知字段与空白字符）。
  - 首次保存必须提供 `api_key`。
  - 修改 `provider` 或规范化后的 `base_url` 时必须重新提供 `api_key`，旧 Key 绝不会发送到新地址（返回 `400 BAD_REQUEST` 提示）。
  - 协议与地址不变时可用新 Key 替换，或仅修改 `model` 并沿用已保存密钥。
  - 保存/清除都会清空该用户的周报建议缓存；**保存配置本身不触发推理**。
  - 地址不符合安全要求返回 `400 BAD_REQUEST`；部署未配置 `AI_CONFIG_ENCRYPTION_KEY` 时返回 `503 SERVICE_UNAVAILABLE`。
- `DELETE /api/insights/ai-config`：清除当前用户配置与周报建议缓存，幂等，返回未配置视图。

### 密钥保护与上游请求安全

- API Key 使用 AES-256-GCM 加密后落库（每行独立随机 salt + scrypt 派生密钥 + 随机 IV，格式 `v1:<salt>:<iv>:<tag>:<ciphertext>`），数据库、接口响应与错误信息均不出现明文，也不记录到日志。
- 部署必须配置 `AI_CONFIG_ENCRYPTION_KEY`（至少 16 字符，建议如 `openssl rand -base64 32`）；缺失或长度不足时 fail closed（保存返回 503，已保存配置调用模型返回 `offline` 并提示重新保存），不会回退明文存储。更换该密钥后需用户重新保存 API Key。
- 受信用户隔离沿用 `x-dashboard-user`：Vercel 开启 Basic Auth 时由登录用户名覆盖该头，否则删除客户端传入值；本地/未开启 Basic Auth 时回退 `local`（或用 `DASHBOARD_BASIC_USER` 派生）。周报缓存与模型配置都按该标识隔离。
- 上游地址仅允许 `https://`（生产默认策略）；拒绝 `localhost`、内网/保留 IP、元数据域名、内网后缀与单标签主机名、URL 中的用户名密码/查询参数/锚点。发起请求前会对域名重新解析并校验**全部**解析结果均为公网地址，连接固定到已校验 IP（HTTPS 仍按真实主机名校验 SNI/证书）。
- 不跟随任何重定向（3xx 直接拒绝并提示），响应体上限 1 MiB，单次请求 15 秒超时；错误分类为鉴权失败（401/403）、限流（429）、HTTP 错误、超时、网络、重定向、目标地址不合规、响应无法解析、配置不可用，并转为可操作提示，均保留基础周报。
- 提示词只发送周报聚合指标快照（不含任务标题、笔记、复盘原文等私密内容）；模型输出仍经过既有行动枚举与数值证据严格校验，无法解析为合法 JSON 时判定 `validation_failed`。
- 周报 AI 通道名称为 `model:<provider>:<model>`，每次请求按当前用户最新配置动态解析；配置变更或清除后不会复用旧缓存。

### 本机模型服务（仅可信本地运行）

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
  - OpenAI 兼容（Ollama / LM Studio 等）：协议 `openai`，Base URL `http://127.0.0.1:11434/v1`，模型 ID 填本机实际模型名，API Key 可填任意非空本地占位值（如 `local-key`，仍会被加密存储）；服务端请求 `http://127.0.0.1:11434/v1/chat/completions`。
  - Anthropic 兼容：协议 `anthropic`，Base URL `http://127.0.0.1:11434/v1`，模型 ID 填本机实际模型名；服务端请求 `http://127.0.0.1:11434/v1/messages`。
- **使用步骤**：在仓库根目录 `.env` 写入 `AI_CONFIG_ENCRYPTION_KEY` 与 `AI_LOCAL_MODEL_ENDPOINTS` → 启动本机模型服务 → 重启后端（`.env` 修改需重启）→ 前端打开周报「模型设置」选择本机示例或手动填写 → 保存后触发 AI 解读或点击重试。若模型改换了端口，需同步更新白名单并重启后端。
- **云端部署注意**：Vercel 等云端环境不要配置该变量；后端运行在云端时 `127.0.0.1` 指向云主机自身，无法访问你本地电脑，请改用公网 HTTPS 模型地址。

### 排查：官方地址报「模型地址不符合安全要求」

周报 AI 解读在地址校验失败时按失败阶段给出不同提示，不再共用一条笼统文案：

- **地址格式不正确**（`invalid_url`）：Base URL 写法非法，到「模型设置」填写完整 `https://` 地址（如 `https://api.deepseek.com`）。
- **主机名或 IP 属于内网/元数据地址**（`blocked_host` / `blocked_address`）：改用公网 HTTPS 域名即可，无需配置任何白名单。
- **域名 DNS 解析返回内网或保留地址**（`blocked_address`）：提示会给出域名与命中的解析结果。这通常由本机代理 fake-ip（`198.18.0.0/15`）、VPN、hosts 或 DNS 改写导致，并非模型地址填错。最小诊断步骤：

  ```bash
  nslookup api.deepseek.com            # 查看本机实际解析结果，正常应为公网 IP
  nslookup api.deepseek.com 223.5.5.5  # 用公共 DNS 复核
  ```

  修正本机 DNS/代理后直接重试即可，无需修改模型设置，也无需配置 `AI_LOCAL_MODEL_ENDPOINTS`。安全策略不会放宽：请求前仍校验全部解析结果均为公网地址，并固定连接到已校验 IP。
- **无法解析域名**（`dns_failed`）：检查模型地址拼写与本机网络/DNS。

官方地址 `https://api.deepseek.com`（OpenAI 协议）与 `https://api.deepseek.com/anthropic`（Anthropic 协议）在正常公网 DNS 下解析为公网地址，无需 `AI_LOCAL_MODEL_ENDPOINTS`。

## 分支清理

任务分支合并进 `master` 后应及时删除，避免本地残留堆积：

```bash
npm run branches:clean         # 预演：列出已合并进 origin/master（退回 master）的本地分支
npm run branches:clean:apply   # 实际执行 git branch -d 删除
```

- 脚本 `scripts/cleanup-merged-branches.mjs` 只删除已合并进主线且未被任何 worktree 占用的本地分支，使用 `git branch -d` 安全删除；未合并或被 worktree 占用的分支会跳过并列出。
- 可用 `node scripts/cleanup-merged-branches.mjs --base <ref>` 指定对比基线，`--fetch` 先执行 `git fetch --prune origin` 再扫描。
- 约定：PR 合并后先移除对应 worktree，再运行 `npm run branches:clean` / `branches:clean:apply` 清理本地分支；远端分支建议在 GitHub 仓库设置中开启 `Delete head branches`（`delete_branch_on_merge`），随 PR 合并自动删除。

## 部署到 Vercel

Vercel 侧通过 Build Output API 部署：前端 `apps/web/dist` 作为静态资源，服务端 Fastify 应用由 esbuild 打成单个 Node Function（`api.func`），`/api/*` 路由到函数，其余 GET 回退 `index.html`。

```bash
npm run build:vercel   # 构建前端并把函数与静态资源写入 .vercel/output
```

仓库根目录的 `vercel.json` 已配置 `buildCommand: npm run build:vercel`、`installCommand: npm ci`、`fluid: true`，在 Vercel 导入仓库后无需额外填写 Framework / Output Directory（检测到 `.vercel/output` 即直接使用）。

项目环境变量：

| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串（如 Neon），设置后数据持久化在 Postgres；也兼容 Vercel/Neon 集成写入的 `POSTGRES_URL` / `DATABASE_URL_UNPOOLED` / `POSTGRES_URL_NON_POOLING` |
| `DASHBOARD_BASIC_USER` / `DASHBOARD_BASIC_PASSWORD` | 同时设置后对整个站点启用 HTTP Basic 认证；部署到公网时强烈建议配置 |
| `DATA_DIR` | 本地数据库（SQLite 模式）与附件目录，Vercel 上默认 `/tmp/dashboard`（见下方存储限制） |
| `MULTICA_API_TOKEN` | Multica 个人访问令牌（`mul_...`，即 `multica login --token` 使用的令牌）。配置后页面提需求通过 Multica HTTP API 自动创建 issue 并上传附件；Vercel 函数内无法使用本机 CLI，必须配置该变量才能自动领取 |
| `MULTICA_SERVER_URL` | Multica API 地址，默认 `https://api.multica.ai` |
| `AI_CONFIG_ENCRYPTION_KEY` | 周报 AI 模型 API Key 加密密钥（至少 16 字符，建议 `openssl rand -base64 32` 生成随机值）。未配置时无法保存模型配置并返回 `503 SERVICE_UNAVAILABLE`；更换后需用户在模型设置中重新保存 API Key |
| `MULTICA_WORKSPACE_ID` / `MULTICA_PROJECT_ID` / `MULTICA_ASSIGNEE_ID` | 可选，覆盖默认工作区、项目与领取人（小队/成员/Agent）；未设置时沿用内置默认值 |
| `TZ` | 业务日期按本地时区计算，未设置时默认为 `Asia/Shanghai` |
| `LOG_LEVEL` | 函数日志级别，默认 `error`（本地默认 `info`） |

存储与功能限制（Vercel 无服务器运行时）：

- 配置 `DATABASE_URL` 指向 Neon 等 PostgreSQL 后，业务数据（任务、便签、日程、习惯、导航等）持久化在数据库中；首次启动自动执行迁移并写入默认高频导航。
- 提需求附件的二进制与元数据均保存在数据库（`feature_request_attachments.data`，PostgreSQL `BYTEA`），`/tmp/dashboard/attachments` 仅作为当前实例的临时缓存，冷启动或重试时会自动从数据库回填；`GET /api/export` / `POST /api/import` 仍可用于 JSON 全量备份与恢复。
- 页面提需求自动领取：配置 `MULTICA_API_TOKEN` 后由服务端直接调用 Multica HTTP API（解析领取人、上传附件、创建 issue），不再依赖本机 `multica` CLI；未配置令牌时提交的需求会被记录为 `failed` 并提示配置令牌，可后续点击「重试领取」。本地开发未设置 `MULTICA_API_TOKEN` 时仍沿用本机 `multica` CLI。
- Vercel 新项目默认开启 Deployment Protection（Vercel Authentication），直接访问 `*.vercel.app` 会跳转登录 Vercel 账号。如需公网匿名访问，请先在 Vercel 项目 Settings → Deployment Protection 中调整保护策略，并同时配置 `DASHBOARD_BASIC_USER` / `DASHBOARD_BASIC_PASSWORD`。

## 验证

```bash
npm run typecheck
npm test
```

服务端测试覆盖：响应信封与校验错误、任务状态联动 `completed_at`、习惯打卡幂等与 streak、专注会话、日程时段校验、倒计时 `days_remaining`、链接分组/批量排序、今日聚合、跨模块搜索、导出导入（replace 快照 / merge / 失败回滚）、周报自然周聚合与 AI 解读校验/缓存/用户隔离，以及周报 AI 模型配置（AES-256-GCM 加解密、地址规范化与 SSRF/DNS 校验、OpenAI 与 Anthropic 及 DeepSeek 兼容路径、鉴权/限流/超时/重定向/响应大小错误分类、配置保存不触发推理、配置变更清缓存）。模型联调使用本地模拟上游服务，不消耗真实 API Key 与费用。未验证项：未使用真实 OpenAI / Anthropic / DeepSeek 线上 Key 实测；未在真实 Vercel 部署上验证 `AI_CONFIG_ENCRYPTION_KEY` 与 Basic Auth 组合；未验证 PostgreSQL 方言下迁移 009 的线上执行（DDL 与 SQLite 通用，已在测试中通过 SQLite 验证）。
