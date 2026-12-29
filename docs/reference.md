# 开发与运行参考

[返回 README](../README.md) · [SQLite 快照恢复指南](restore.md) · [周报模型配置与排障](weekly-ai.md)

## 任务 worktree 依赖复用

在 linked worktree（包括 Multica 任务 worktree）中运行根目录的开发、测试、类型检查和常规构建脚本时，会先执行 `npm run deps:ensure`，复用主工作区已安装的 `node_modules`，避免每次运行都重新 `npm ci`：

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
- SQLite 驱动：使用 Node.js 内置 `node:sqlite`（零原生依赖；启动会打印 ExperimentalWarning，功能实测可用）。
- 方言翻译：PostgreSQL 驱动会把命名参数 `@name` / 位置参数 `?` 转为 `$n`，`INSERT OR IGNORE` 转为 `ON CONFLICT DO NOTHING`，`LIKE` 转为大小写不敏感的 `ILIKE`（与 SQLite 默认行为一致）。
- 备份：SQLite 模式下服务启动时若 `data/backups/` 最新快照超过 24 小时，则用 `VACUUM INTO` 生成快照，保留最近 7 份（离线整库恢复见 [SQLite 快照恢复指南](restore.md)）；`POST /api/import?mode=replace` 通过预检后执行一次 `pre-import` 快照。PostgreSQL 模式不支持本地快照，相关步骤自动跳过。
- 可移植备份：`GET /api/export` 导出部分 JSON 快照（任务、习惯与打卡、专注、笔记、日程、倒计时、导航分组与链接，不含每日计划、任务快照、结转记录、日程建议、每日复盘、AI 委派含反馈与附件、周报、模型配置与旧提需求表），`POST /api/import?mode=merge|replace` 恢复。
- replace 保护：`mode=replace` 仅清空并还原上述 JSON 覆盖的表，不清空也不拦截 AI 模型配置与旧提需求表。在生成 `pre-import` 快照前先执行事务外预检（并在事务内复核），若检测到每日计划、任务快照、结转记录、日程建议、每日复盘、AI 委派（含反馈与附件）或周报存在记录，直接返回 `409 CONFLICT`（`details.tables` 列出受影响数据类别）且不生成快照，引导改用 `merge`；通过后快照结果按真实情况返回在 `meta.snapshot_created` / `meta.snapshot_file`（PostgreSQL 模式为 `false` 且无文件名）。

## 接口约定

- 成功：`{ "data": <payload> }`，列表可带 `meta: { "total": n }`；创建 `201`，删除 `204`（取消打卡返回 `200` + 状态）。
- 失败：`{ "error": { "code", "message", "details"? } }`，`code` 为 `VALIDATION_ERROR` / `NOT_FOUND` / `CONFLICT` / `BAD_REQUEST` / `BRIDGE_UNAVAILABLE` / `SERVICE_UNAVAILABLE` / `INTERNAL_ERROR`。
- `GET /api/export` 例外：直接返回快照对象 `{ version, exported_at, data }`。
- 主键为服务端生成 UUID；时间戳为 ISO-8601 UTC；业务日期为本地 `YYYY-MM-DD`；时刻为 `HH:mm`。
- 输入在路由边界用 `packages/shared` 的 Zod schema 严格校验（拒绝未知字段）；所有 SQL 参数绑定。
- 响应/请求字段类型统一从 `@dashboard/shared` 导入，前端 `apps/web/package.json` 添加 `"@dashboard/shared": "*"` 后即可直接复用。

常用接口（完整定义见 [服务端路由](../apps/server/src/routes)）：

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

## 分支清理

任务分支合并进 `master` 后应及时删除，避免本地残留堆积：

```bash
npm run branches:clean         # 预演：列出已合并进 origin/master（退回 master）的本地分支
npm run branches:clean:apply   # 实际执行 git branch -d 删除
```

- 脚本 `scripts/cleanup-merged-branches.mjs` 只删除已合并进主线且未被任何 worktree 占用的本地分支，使用 `git branch -d` 安全删除；未合并或被 worktree 占用的分支会跳过并列出。
- 可用 `node scripts/cleanup-merged-branches.mjs --base <ref>` 指定对比基线，`--fetch` 先执行 `git fetch --prune origin` 再扫描。
- 约定：PR 合并后先移除对应 worktree，再运行 `npm run branches:clean` / `branches:clean:apply` 清理本地分支；远端分支建议在 GitHub 仓库设置中开启 `Delete head branches`（`delete_branch_on_merge`），随 PR 合并自动删除。

## Vercel 构建与运行

Vercel 侧通过 Build Output API 部署：前端 `apps/web/dist` 作为静态资源，服务端 Fastify 应用由 esbuild 打成单个 Node Function（`api.func`），`/api/*` 路由到函数，其余 GET 回退 `index.html`。

```bash
npm run build:vercel   # 构建前端并把函数与静态资源写入 .vercel/output
```

仓库根目录的 `vercel.json` 已配置 `buildCommand: npm run build:vercel`、`installCommand: npm ci`、`fluid: true`，在 Vercel 导入仓库后无需额外填写 Framework / Output Directory（检测到 `.vercel/output` 即直接使用）。

项目环境变量：

| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串（如 Neon），设置后数据持久化在 Postgres；也兼容 Vercel/Neon 集成写入的 `POSTGRES_URL` / `DATABASE_URL_UNPOOLED` / `POSTGRES_URL_NON_POOLING` |
| `DASHBOARD_BASIC_USER` / `DASHBOARD_BASIC_PASSWORD` | 同时设置后对 Vercel 的 API 函数启用 HTTP Basic 认证。静态页面不经过该函数，整站访问控制需另行配置 |
| `DATA_DIR` | 本地数据库（SQLite 模式）与附件目录，Vercel 上默认 `/tmp/dashboard`（见下方存储限制） |
| `MULTICA_API_TOKEN` | Multica 个人访问令牌（`mul_...`，即 `multica login --token` 使用的令牌）。配置后页面提需求通过 Multica HTTP API 自动创建 issue 并上传附件；Vercel 函数内无法使用本机 CLI，必须配置该变量才能自动领取 |
| `MULTICA_SERVER_URL` | Multica API 地址，默认 `https://api.multica.ai` |
| `AI_CONFIG_ENCRYPTION_KEY` | 周报 AI 模型 API Key 加密密钥（至少 16 字符，建议 `openssl rand -base64 32` 生成随机值）。未配置时无法保存模型配置并返回 `503 SERVICE_UNAVAILABLE`；更换后需用户在模型设置中重新保存 API Key |
| `MULTICA_WORKSPACE_ID` / `MULTICA_PROJECT_ID` / `MULTICA_ASSIGNEE_ID` | 可选，覆盖默认工作区、项目与领取人（小队/成员/Agent）；未设置时沿用内置默认值 |
| `TZ` | 业务日期按本地时区计算，未设置时默认为 `Asia/Shanghai` |
| `LOG_LEVEL` | 函数日志级别，默认 `error`（本地默认 `info`） |

存储与功能限制（Vercel 无服务器运行时）：

- 配置 `DATABASE_URL` 指向 Neon 等 PostgreSQL 后，业务数据（任务、便签、日程、习惯、导航等）持久化在数据库中；首次启动自动执行迁移并写入默认高频导航。
- 提需求附件的二进制与元数据均保存在数据库（`feature_request_attachments.data`，PostgreSQL `BYTEA`），`/tmp/dashboard/attachments` 仅作为当前实例的临时缓存，冷启动或重试时会自动从数据库回填；`GET /api/export` / `POST /api/import` 可备份和恢复任务、便签等数据，不含这些附件。
- 页面提需求自动领取：配置 `MULTICA_API_TOKEN` 后由服务端直接调用 Multica HTTP API（解析领取人、上传附件、创建 issue），不再依赖本机 `multica` CLI；未配置令牌时提交的需求会被记录为 `failed` 并提示配置令牌，可后续点击「重试领取」。本地开发未设置 `MULTICA_API_TOKEN` 时仍沿用本机 `multica` CLI。
- AI 任务中心支持随委派上传最多 5 张 5MB 图片（png/jpeg/webp/gif），二进制同时落库（`ai_delegation_attachments.data`）并缓存到 `DATA_DIR/attachments/ai-delegations/<委派ID>`，通过 `GET /api/ai-delegations/:id/attachments/:attachmentId` 读取；服务启动迁移与每次同步会按原需求 ID 幂等并入历史提需求记录（保留状态、附件与可见性，不新建远端工单），已有记录重复同步不会重复迁移。
- 函数临时目录无法保证跨实例持久化。上线前检查访问保护，避免公开个人数据和可派单的接口。
