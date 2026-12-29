# SQLite 快照恢复指南

[返回 README](../README.md) · [存储与备份说明](reference.md#存储与备份)

本地 SQLite 模式下，服务会在 `<DATA_DIR>/backups/` 中按日自动生成 `dashboard-*.db` 快照（以及 `replace` 导入前的 `dashboard-pre-import-*.db` 快照）。

与页面的 JSON 导入/导出（`/api/export`、`/api/import`）不同，`npm run restore` 是**离线 SQLite 整库快照恢复工具**：它以只读方式校验快照并恢复到一个**全新目录**下的 `dashboard.db`，禁止覆盖已有目录或文件，且绝不触碰当前正在使用的数据库。

## 1. 停止当前服务

切换数据库前，请先停止正在运行的工作台服务（如在终端按 `Ctrl + C` 停止 `npm start` 或 `npm run dev`），避免原库或新目录同时被写入。

## 2. 校验并恢复快照到新目录

在仓库根目录执行：

```bash
npm run restore -- <快照路径> <新目录>
```

示例：

```bash
# 恢复 data/backups/ 中的某份快照到全新目录
npm run restore -- data/backups/dashboard-20261229000000000.db data-restored-20261229
```

脚本会依次执行：

1. 检查 `<新目录>` 尚未存在（若已存在任何文件或目录则立即中止，禁止覆盖）。
2. 以只读模式打开源快照，执行 `PRAGMA integrity_check` 并校验工作台核心表完整。
3. 创建 `<新目录>`，将快照写入 `<新目录>/dashboard.db`，并对恢复后的文件再次做只读完整性复核。

> 说明：若此前有本地缓存的需求/AI 委派附件文件（`<原 DATA_DIR>/attachments/`），可在核验需要时手动复制到 `<新目录>/attachments/`；数据库内保存的附件二进制会随快照一并恢复。

## 3. 切换 `DATA_DIR` 并启动验证

将仓库根目录 `.env` 中的 `DATA_DIR` 改为新目录的**绝对路径**（或仅在当前终端临时设置），确认未配置 `DATABASE_URL`（否则会连向 PostgreSQL），然后重启服务：

- **写入 `.env`（持久化切换）**：

  ```env
  DATA_DIR=/path/to/dashboard/data-restored-20261229
  ```

- **或临时启动验证（不改 `.env`）**：

  - Windows PowerShell：

    ```powershell
    $env:DATA_DIR = (Resolve-Path .\data-restored-20261229).Path
    npm start
    ```

  - macOS / Linux / Git Bash：

    ```bash
    DATA_DIR="$(pwd)/data-restored-20261229" npm start
    ```

启动后访问 `http://127.0.0.1:3001/api/health` 确认返回 `{"data":{"status":"ok"}}`，并在页面核对任务、日程、便签、习惯与洞察数据。若快照来自较早的 schema 版本，服务启动时会自动执行后续迁移。

## 4. 回退到原数据库

由于恢复过程从未修改过原有 `data/dashboard.db`，发现任何异常均可随时无损回退：

1. 停止当前工作台服务（`Ctrl + C`）。
2. 将 `.env` 中的 `DATA_DIR` 改回原目录（使用默认 `data/` 时直接删除或注释 `DATA_DIR` 行即可）。
3. 重新启动服务并确认页面恢复为原数据；确认不再需要后可手动删除新建的恢复目录。
