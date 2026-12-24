# 个人工作台 · Daily Cockpit

本地全栈效率启动台：Vue 3（Naive UI）前端 + Node.js（Fastify）本地服务 + SQLite 存储。首期 5 大模块（今日工作台与专注计时、任务与习惯打卡、闪念与 Markdown 便签、高频导航与 `Ctrl/Cmd + K` 命令面板、日程时间线与倒计时）已完整打通。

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

环境变量：`PORT`（默认 `3001`）、`HOST`（默认 `127.0.0.1`）、`DATA_DIR`（默认仓库根 `data/`）、`LOG_LEVEL`（默认 `info`）。

生产形态下服务端同时托管 `/api` 与 `apps/web/dist`，非 `/api` 的 GET 请求回退到 `index.html`。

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

- 数据库：`data/dashboard.db`，启动时执行 `PRAGMA journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000`。
- 迁移：`apps/server/src/migrations/*.sql`，按 `PRAGMA user_version` 顺序单事务执行。
- SQLite 驱动：使用 Node 22 内置 `node:sqlite`（零原生依赖；启动会打印 ExperimentalWarning，功能实测可用）。本机缺少原生编译工具链，`better-sqlite3` 安装失败，故采用该内置方案。
- 备份：服务启动时若 `data/backups/` 最新快照超过 24 小时，则用 `VACUUM INTO` 生成快照，保留最近 7 份；`POST /api/import?mode=replace` 前强制执行一次 `pre-import` 快照。
- 可移植备份：`GET /api/export` 导出 JSON 全量快照，`POST /api/import?mode=merge|replace` 恢复。

## 接口约定

- 成功：`{ "data": <payload> }`，列表可带 `meta: { "total": n }`；创建 `201`，删除 `204`（取消打卡返回 `200` + 状态）。
- 失败：`{ "error": { "code", "message", "details"? } }`，`code` 为 `VALIDATION_ERROR` / `NOT_FOUND` / `CONFLICT` / `BAD_REQUEST` / `INTERNAL_ERROR`。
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

## 验证

```bash
npm run typecheck
npm test
```

服务端测试覆盖：响应信封与校验错误、任务状态联动 `completed_at`、习惯打卡幂等与 streak、专注会话、日程时段校验、倒计时 `days_remaining`、链接分组/批量排序、今日聚合、跨模块搜索、导出导入（replace 快照 / merge / 失败回滚）。
