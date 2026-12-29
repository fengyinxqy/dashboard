# Daily Cockpit · 个人工作台

Daily Cockpit 适合想在自己电脑上管理任务、日程和笔记的人。比如准备周末读书会时，你可以把一条闪念转成任务，给写提纲留出 25 分钟，开着番茄钟专注写作，再对照时间线安排彩排。周末打开「洞察」，就能回顾这一周的投入。

**默认使用本地 SQLite，基础功能无需账号、外部数据库或 AI 密钥。** 你还可以打卡习惯、写 Markdown 便签、设置倒计时，或按 `Ctrl / Cmd + K` 搜索内容和常用链接。

[快速开始](#快速开始) · [本地环境变量](#本地环境变量) · [可选的周报解读](#可选的周报解读) · [开发与测试](#开发与测试) · [贡献指南](CONTRIBUTING.md)

![今日工作台演示数据，左侧是读书会任务与习惯，右侧是专注番茄钟和日程时间线](docs/images/today.png)

*截图来自本地实例，使用虚构的读书会数据。首次启动时请添加自己的任务。*

## 快速开始

准备 Git、Node.js 和 npm。推荐使用本次验证的 Node.js 24.6.0 与 npm 11.5.1，或同系列更新版本。项目声明 Node.js ≥ 22，运行时需要能直接加载内置的 `node:sqlite`。

```bash
git clone https://github.com/fengyinxqy/dashboard.git
cd dashboard
npm ci
npm start
```

1. `npm start` 先构建前端，再启动 Fastify。首次启动会创建 `data/dashboard.db`、自动迁移并写入默认导航链接，无需执行 SQL。
2. 看到 `dashboard server started` 后，打开 [今日工作台](http://127.0.0.1:3001/)。[健康检查](http://127.0.0.1:3001/api/health) 应返回 `{"data":{"status":"ok"}}`。
3. 在「今日任务与习惯」输入任务标题并回车，刷新页面确认任务还在。按 `Ctrl + C` 停止服务，再次运行 `npm start` 会使用原来的数据。

**启动遇到问题时**

- 日志只有 SQLite 的 `ExperimentalWarning` 或未配置 AI 加密密钥的警告时，可继续使用基础功能。
- 若报 `EADDRINUSE`，在根目录 `.env` 写入 `PORT=33055`，重新执行 `npm start` 并访问 `http://127.0.0.1:33055/`。开发模式还要同步修改 Vite 代理目标。
- 若无法加载 SQLite，运行 `node -e "require('node:sqlite')"` 检查当前终端的 Node.js。安装依赖超时时，检查网络能否访问锁文件中使用的 `registry.npmmirror.com`。

## 本地环境变量

本地 SQLite 模式没有必填项。需要自定义时，参照 [.env.example](.env.example) 在仓库根目录创建 `.env`。服务端按进程环境变量、`.env.local`、`.env` 的优先级取值。修改后重启后端。

| 变量 | 默认行为与用途 |
| --- | --- |
| `HOST` / `PORT` | 监听 `127.0.0.1:3001`。本地入口没有登录保护，请保留回环地址。 |
| `DATA_DIR` | 默认在仓库根目录的 `data/` 保存 SQLite、快照和附件。自定义时建议写绝对路径。 |
| `LOG_LEVEL` | 默认 `info`。 |
| `DATABASE_URL` | 留空用 SQLite。切换 PostgreSQL 时，先创建专用数据库，再填入有建表和迁移权限的连接串并重启。服务会自动迁移表结构，已有 SQLite 数据不会自动复制。 |
| `AI_CONFIG_ENCRYPTION_KEY` | 仅保存和使用周报模型凭据时需要，至少 16 个字符。 |
| `AI_LOCAL_MODEL_ENDPOINTS` | 仅使用同机模型时填写。默认只允许公网 HTTPS 模型地址。 |

SQLite 在启动时检查快照，缺失或超过 24 小时会创建一份，保留最近 7 份，可通过 `npm run restore -- <快照路径> <新目录>` 只读校验并恢复到新目录，详见[SQLite 快照恢复指南](docs/restore.md)。页面的 JSON 导出属于**部分数据备份**（任务、习惯、专注、便签、日程、倒计时与导航），不含每日计划、任务快照、结转、日程建议、复盘、AI 委派（含反馈与附件）、周报、模型配置及旧提需求表；存在上述计划/复盘/AI 委派/周报历史时，覆盖导入会被拒绝，请改用合并导入。详见[存储、备份与接口](docs/reference.md#存储与备份)。

## 可选的周报解读

「洞察」里的基础周报可以独立使用。要生成 AI 解读，请先生成一个随机值，写入根目录 `.env` 的 `AI_CONFIG_ENCRYPTION_KEY`，再按下表选择连接方式并重启后端。

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

| 模型运行在哪里 | 「模型设置」中的协议与 Base URL | 服务端配置 |
| --- | --- | --- |
| 本地 Dashboard 直连 DeepSeek 官方 API | OpenAI Chat Completions · `https://api.deepseek.com`，或 Anthropic Messages · `https://api.deepseek.com/anthropic` | 使用官方 API Key 和可用模型 ID，留空 `AI_LOCAL_MODEL_ENDPOINTS`。 |
| 模型和 Dashboard 后端在同一台电脑 | 例如 OpenAI 兼容服务 · `http://127.0.0.1:11434/v1` | 启动模型服务，设置 `AI_LOCAL_MODEL_ENDPOINTS=http://127.0.0.1:11434/v1`。填写实际模型 ID，免鉴权服务可用非空占位值。 |

在「洞察」的周报旁打开「模型设置」，填入上述信息并保存。服务端用加密密钥保护 API Key，页面只回显掩码。密钥更换后需重新保存 API Key。不要把密钥、连接串或 `.env` 放进提交、截图或反馈中。

保存配置不会调用模型。当周至少有 3 个已记录日时，可主动生成解读。模型会收到周报聚合指标，不含任务标题和笔记原文。外部服务可能计费。

如果官方域名被拦截，先在后端所在机器执行 `nslookup api.deepseek.com`。返回 `198.18.0.0/15` 范围的地址时，检查代理的 Fake-IP 设置，让该域名使用真实公网解析后重试。无需放行本机端点。详见[协议、密钥与 DNS 排障](docs/weekly-ai.md)。

### Multica 集成

「提需求」和「交给 AI」可向 Multica 发送内容并创建任务。使用前请核实目标工作区、项目和领取人，代码内有默认值。本地未设置 `MULTICA_API_TOKEN` 时仍可能调用已登录的 Multica CLI。只想体验工作台时可跳过这些操作。配置项见[运行参考](docs/reference.md#vercel-构建与运行)。

## 开发与测试

在仓库根目录运行。先停止占用相同端口的服务。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 同时启动前后端。打开 [Vite 开发页面](http://127.0.0.1:5173/)，`/api` 默认代理至 `127.0.0.1:3001`。 |
| `npm run dev:server` / `npm run dev:web` | 分别启动后端监听或前端开发服务。 |
| `npm run typecheck` | 检查工作区 TypeScript 类型。 |
| `npm test` | 运行服务端 Vitest 测试，模型联调使用模拟上游。 |
| `npm run deps:ensure`，再运行 `npx vitest run --root apps/web` | 单独运行前端测试。 |
| `npm run build` | 检查并构建前端到 `apps/web/dist`。 |

- [apps/web](apps/web) 使用 Vue 3、Naive UI 和 Vite。[代理配置](apps/web/vite.config.ts) 中的目标端口固定。
- [apps/server](apps/server) 提供 Fastify API、[数据库迁移](apps/server/src/migrations)和静态文件托管。
- [packages/shared](packages/shared) 存放前后端共用的 Zod 校验规则和 TypeScript 类型。
- [CI 工作流](.github/workflows/ci.yml) 在对 `master` 提交 PR 或推送时自动使用 Node.js 24 执行 `npm ci`、类型检查、服务端与前端 Vitest、构建及 `git diff --check`。

更多资料见[工作树依赖复用、API、分支清理与 Vercel 构建](docs/reference.md)、[SQLite 快照恢复指南](docs/restore.md)和[洞察指标字典](docs/insights/v1.2-metrics-dictionary.md)。

## 反馈与贡献

在 [GitHub Issues](https://github.com/fengyinxqy/dashboard/issues) 搜索或提交问题。准备改代码时请先阅读[贡献指南](CONTRIBUTING.md)，向 `master` 提交 PR。

## 许可

仓库尚未提供 `LICENSE`。使用和分发授权范围待维护者明确。
