# 项目容器解耦（V1.2.3 / Schema 7）升级与回退方案

> 正式 V1.2.0（Schema 8）发布请使用 [V1.2.0 服务器专项手册](SERVER_UPGRADE_V1_2_0.md)，本页保留 Schema 6/7 历史升级规则。

> **文档维护约定**：本文档为项目容器解耦及 Schema 6、7 演进的**唯一权威升级手册**。后续若数据结构、迁移脚本、兼容开关、接口契约或回退步骤发生任何变更，**必须同步更新本文档及文末「变更记录」**。

> **适用范围**：从 V1.0.0（Schema 2）、V1.1.0（Schema 3）、V1.1.1（Schema 4）、V1.2.0（Schema 5）或 V1.2.1（Schema 6）平滑升级至 V1.2.3（Schema 7）。

---

## 一、升级架构与零破坏兼容性设计

### 1.1 Schema 变更总览（Schema 2/3/4/5 → Schema 6）
1. **自动热备保护**：应用首次检测到 `schema_version < 6` 且存在 `projects` 表时，在执行任何 DDL 前自动通过 SQLite Online Backup API 在 `MF_STORAGE` 目录生成完整热备文件：
   - `before-project-decouple-schema-<uuid>.sqlite3`
2. **只增不删 + 约束放宽**：
   - 新增工作区表 `manual_workspaces(project_id, baseline_id, config, edit_version, created_at, updated_at)` 及索引 `manual_workspaces_baseline(baseline_id)`。
   - 放宽 `projects` 表 `CHECK` 约束为 `project_kind IN ('standard','material','prd','container')`（仅约束 `material` 必须 `baseline_id IS NULL`），**完整保留 `projects` 全部既有列与历史行数据**。
   - **自动幂等回填**：所有 `projects` 中 `baseline_id IS NOT NULL AND status != 'deleted'`（含已归档项目）自动回填至 `manual_workspaces`。
3. **事务内双写同步**：
   - 创建带基线的项目、为已有项目按需开启用户手册（`POST /api/v1/projects/{id}/workspaces/manual`）或修改手册配置/修订时，均在同一数据库事务内双写 `manual_workspaces` 与 `projects(baseline_id, config, edit_version)`，确保所有既有手册编译、Word/ZIP 导出、Git 推送、源删除保护与历史交付物完全兼容。
4. **安全护栏**：
   - `SCHEMA_TOO_NEW`：旧版程序（`SCHEMA_VERSION < 6`）尝试打开 Schema 6 数据库时会直接拒绝启动并报错，避免损坏新库。
   - `MF_COMPAT_READONLY=1`：兼容只读模式保持可用，紧急情况下可先切只读保查看与下载。
   - `MF_ENABLE_PRD=0`：可独立关闭全部需规工作区入口与 `/prd/*`、`/workspaces/prd` 接口，不影响用户手册核心业务。

### 1.2 Schema 7 增量迁移

启动时检测到现有数据库版本低于 7，应用会在迁移前通过 SQLite Online Backup API 在 `MF_STORAGE` 生成 `before-prd-workflow-schema-<uuid>.sqlite3`。热备保留升级前的 Schema 版本和数据。Schema 7 新增 `prd_import_publish_receipts` 表及其索引，用于保存批量发布请求的幂等回执。直接从 Schema 2–5 升级时也会生成 §1.1 的 Schema 6 热备。

调用批量发布接口更新现有标准需求时，每个更新候选都须通过 `expected_targets` 提交已确认的目标 ID 和最新版本号。若旧幂等回执缺少请求指纹，服务端返回 `409 PRD_IMPORT_IDEMPOTENCY_CONFLICT`。客户端应先重新读取批次，确认已发布条目，再对待处理条目发起新提交。

### 1.3 接口向后兼容性矩阵
| 接口类别 | 兼容性结论 | 说明 |
| --- | --- | --- |
| `GET /api/v1/projects` | **100% 向后兼容** | 默认 `view=legacy` 仍返回含手册工作区的项目；新增 `view=unified&workspace_filter=all\|manual\|prd` 供统一「项目管理」使用。 |
| `POST /api/v1/projects` | **100% 向后兼容** | 保持原有入参与返回；新容器创建走 `POST /api/v1/projects/container`。 |
| `GET/POST /api/v1/prd/projects` | **100% 向后兼容** | 既有接口完整保留；新工作区挂载走 `POST /api/v1/projects/{id}/workspaces/prd`。 |
| `/exports`、`/deliveries`、`/members`、`/archive` | **100% 向后兼容** | 全部历史交付物（ZIP/Word）路径与 SHA-256 保持不变；成员授权在同项目下自然共享给用户手册与需求规格。 |

---

## 二、升级前置检查清单

在执行任何正式/测试环境升级前，必须逐项确认：

1. **检查在途任务**：确认当前无正在运行或排队的导出任务（`jobs.state IN ('queued','running')`）、PRD 导入批次（`prd_import_batches.state IN ('queued','running')`）及 PRD 交付任务（`prd_deliveries.state IN ('queued','running')`）。
2. **磁盘空间预留**：确认 `MF_STORAGE` 所在磁盘剩余空间至少为当前 `factory.sqlite3` 体积的 **3 倍以上**（用于手工停机冷备 + 应用自动热备 + WAL 日志）。
3. **手工冷备（推荐与自动热备双保险）**：
   - 停止旧版 API 与 Worker 进程；
   - 备份完整 `MF_STORAGE` 目录（含 `factory.sqlite3`、`baseline/`、`exports/`、`revisions/`、`prd/` 及密钥目录），记录备份文件 SHA-256 与时间戳。
4. **演练验证（强制）**：先在生产数据副本（本地或预发隔离目录）走通一次完整升级与回退演练，再操作线上环境。

---

## 三、标准升级操作步骤

### 3.1 本地 / 单机环境升级步骤
```powershell
# 1. 停止当前运行中的 API 与 Worker（Ctrl+C 或停止服务）
# 2. 手工备份当前数据目录
Copy-Item -Recurse "<MF_STORAGE>" "<MF_STORAGE>_backup_before_v123"

# 3. 更新代码并重新构建前端生产产物
cd manual-factory-codex/frontend
npm ci
npm run build

# 4. 启动新版服务（首次启动自动生成 before-prd-workflow-schema-*.sqlite3 热备并幂等升级至 Schema 7）
cd ..
python -m manual_factory.launcher --host 127.0.0.1 --port 8000
```

### 3.2 容器 / 服务端升级步骤（待正式发布确认后执行）
1. 停止旧版服务容器（确保 API 与 Worker 均已退出，避免并发写入 SQLite）。
2. 对挂载的持久化卷执行快照/冷备。
3. 切换至包含 V1.2.3 前端构建产物与后端代码的新版本镜像（保持原有 `MF_STORAGE`、`MF_ENABLE_PRD` 等环境变量不变）。
4. 启动新版本容器，观察启动日志无 `SCHEMA_TOO_NEW` 或外键校验错误。
5. 核对 `MF_STORAGE` 下已生成 `before-prd-workflow-schema-*.sqlite3`。在热备中确认 `schema_version` 最大值与升级前一致，在运行库中确认最大值为 `7`。

---

## 四、升级后验收清单

1. **数据库与迁移检查**：
   - `SELECT MAX(version) FROM schema_version;` 返回 `7`；
   - `prd_import_publish_receipts` 表及 `prd_publish_receipts_batch` 索引存在；
   - `PRAGMA foreign_key_check;` 返回空；
   - `manual_workspaces` 行数与历史 `projects WHERE baseline_id IS NOT NULL AND status != 'deleted'` 一致。
2. **存量数据零回归**：
   - 原「项目手册」项目全部出现在统一 **「项目管理」** 列表且带 `用户手册` 徽标，可正常打开编辑、导出 Word/ZIP，历史交付物可正常下载且 SHA-256 不变；
   - 原「项目需求规格」项目全部出现在统一 **「项目管理」** 列表且带 `需求规格` 徽标，历史评审与交付物无损；
   - 原项目成员授权（`memberships`）在手册与需规页签间共享生效。
3. **新增解耦能力验证**：
   - 老手册项目可按需开启「需求规格」工作区；
   - 老需规项目可按需绑定标准基线开启「用户手册」工作区并正常导出；
   - 新建容器项目支持按需勾选开启「用户手册」「需求规格」或空白创建，可在「成员与设置」页签统一修改项目元数据与成员权限。

---

## 五、回退与应急预案

> **重要警告**：旧版程序（Schema 2–6）**无法直接打开 Schema 7 数据库**（会触发 `SCHEMA_TOO_NEW` 保护）。回退时必须**将代码/镜像与数据库备份成对回退**，切勿直接用旧版镜像挂载 Schema 7 数据库，也切勿未归档就覆盖升级期间新产生的数据。

### 5.1 应急只读降级（不回退数据，优先保查询与下载）
若升级后仅发现非数据损坏类写操作异常，可先启用兼容只读模式：
1. 设置环境变量 `MF_COMPAT_READONLY=1` 并重启服务；
2. 此时所有写接口被拒绝，用户仍可浏览项目、查看正文和下载历史交付物。

### 5.2 完整版本回退步骤
1. 停止 V1.2.3 服务（API 与 Worker），确认无进程占用 `factory.sqlite3`。
2. **安全归档新版数据（防止 WAL 丢失）**：
   - 切勿在未落盘 WAL 的情况下直接重命名 `factory.sqlite3` 并删除 `-wal`/`-shm`（异常停机后已提交但尚未 checkpoint 的记录仍存于 `-wal` 中）。
   - **推荐方式**：使用 SQLite Online Backup API 将当前库（自动合并 `-wal`）完整归档为独立只读副本，或先执行 `PRAGMA wal_checkpoint(TRUNCATE);` 并确认返回 `busy=0` 后，再连同主库一起归档：
     ```powershell
     python -c "import sqlite3; from pathlib import Path; src=sqlite3.connect(r'<MF_STORAGE>\factory.sqlite3'); dst=sqlite3.connect(r'<MF_STORAGE>\factory.sqlite3.v123-rolled-back-archive'); src.backup(dst); dst.close(); src.close(); print('Archived OK')"
     ```
   - 如发生异常停机且无法执行上述命令，请将 `factory.sqlite3`、`factory.sqlite3-wal`、`factory.sqlite3-shm` **三文件成套复制**至归档目录，再继续下一步。
3. **恢复升级前数据库**：清理当前 `MF_STORAGE` 下的 `factory.sqlite3` 及残留的 `factory.sqlite3-wal` / `factory.sqlite3-shm`，然后将本次升级生成的 `MF_STORAGE/before-prd-workflow-schema-<uuid>.sqlite3`（或对应的手工冷备）复制恢复为 `MF_STORAGE/factory.sqlite3`。恢复前核对备份时间和 Schema 版本，并确认它们与目标版本匹配。
4. 切回上一版本代码/镜像并启动服务。
5. 验证旧版首页登录、历史项目列表与交付物下载恢复正常。

---

## 六、变更记录

| 日期 | 版本 | 变更内容 | 维护人 |
| --- | --- | --- | --- |
| 2026-12-11 | V1.2.1 (Schema 6) | 初版固化：记录 Schema 5→6 自动热备与 `manual_workspaces` 回填机制、双写兼容策略、升级/验收步骤及完整回退预案。 | 多 Agent 编排团队 |
| 2026-12-11 | V1.2.1 (Schema 6) | 补充 §5.2 回退归档的 SQLite Backup API / WAL checkpoint 安全步骤及异常停机三文件成套留存要求（独立 QA 演练反馈）。 | 多 Agent 编排团队 |
| 2026-12-11 | V1.2.3 (Schema 7) | 增量扩展 Schema 6→7：新增导入发布幂等回执表 `prd_import_publish_receipts`（不修改旧表），首次升至 Schema 7 自动生成 `before-prd-workflow-schema-<uuid>.sqlite3` 热备；完整兼容 Schema 2/3/4/5/6 平滑升级，回退同样遵循 §5.2 成套归档与对应热备恢复流程。 | 多 Agent 编排团队 |
