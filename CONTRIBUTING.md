# 参与 Daily Cockpit

## 反馈问题

请先搜索 [GitHub Issues](https://github.com/fengyinxqy/dashboard/issues)。应用内「提需求」会尝试联系配置的 Multica 工作区，向本仓库反馈请使用 GitHub。

- 报告故障时，请提供操作系统、Node.js 与 npm 版本、浏览器、存储类型、最短复现步骤、期望和实际结果。
- 建议新功能时，请说明你在什么场景下遇到了什么困难。较大的改动建议先开 Issue 讨论。
- 用虚构数据复现。请勿上传个人数据库、导出文件、真实任务、密钥、连接串或包含这些信息的日志和截图。涉及敏感信息的安全问题请先联系维护者确认私下报告方式。

## 提交改动

1. 按 [README](README.md#快速开始) 准备环境。没有写权限时先 Fork 并克隆自己的副本。从最新的 `master` 创建独立分支，例如 `git switch -c docs/first-run`。
2. 每个 PR 聚焦一个可验证的改动。修改接口时同步检查 [共享契约](packages/shared/src)、[服务端路由](apps/server/src/routes)和[前端调用](apps/web/src/api)。行为变化请补充测试，配置或操作变化请更新文档。
3. 在根目录按下方命令验证代码。仅改文档时请核对命令、相对链接和图片，涉及启动步骤时用空数据目录验证。测试前检查终端和根目录环境文件，避免连接真实数据库或触发外部派单。
4. 推送自己的分支，向 [上游仓库](https://github.com/fengyinxqy/dashboard) 的 `master` 发起 PR。说明改动原因、关联 Issue、验证结果和未验证项。界面改动请附脱敏截图。有对应 Multica 任务时，标题以实际任务号和冒号开头，例如 `ARIE-55: 完善首次运行说明`。

```bash
npm run typecheck
npm test
npm run deps:ensure
npx vitest run --root apps/web
npm run build
git diff --check
```

服务端与前端测试分别位于 [apps/server/test](apps/server/test) 和 [apps/web/test](apps/web/test)。使用多个 Git 工作树时，可参考[依赖复用说明](docs/reference.md)。

仓库尚未提供许可证。提交第三方代码或素材前请确认来源和授权，并在 PR 中说明。
