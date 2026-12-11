# V1.2.1 项目容器解耦（零破坏兼容升级）技术设计方案

> 对应 Backlog：`BACKLOG.md` 第 1 项「项目容器解耦（高优先级）」  
> 核心红线：**严格保障向后兼容与平滑升级，绝不影响正在运行的 V1.0.0 / V1.1.0 / V1.2.0 线上数据、接口与回退能力**  
> 基线分支：`codex/prd-ai-split-complete`（`5affa74`）  
> 状态：待确认（阶段一方案设计）

---

## 一、背景与设计原则

### 1.1 当前耦合痛点
1. `projects` 表通过 `project_kind`（`standard` / `material` / `prd`）和 `CHECK` 约束将项目容器与文档类型强绑定，导致：
   - 独立创建的需规项目（`project_kind='prd'`）无法后续补绑 Docusaurus 手册基线；
   - 侧边栏被迫拆分「项目手册」「项目需求规格」两个入口，同一客户项目难以自然共享手册与需规的元数据与成员授权；
   - 「用户管理 → 项目成员维护」与项目删除/归档逻辑对 `prd` / 容器项目支持不一致。

### 1.2 零破坏兼容升级三大原则（Expand & Dual-Write）
1. **数据库只增不删、双写兼容（Expand-Only + Dual-Write）**：
   - 新增独立工作区表 `manual_workspaces(project_id, baseline_id, config, edit_version, created_at, updated_at)`，与现有 `prd_projects(project_id, ...)` 并列作为项目下的按需文档工作区。
   - **绝不删除或重命名 `projects` 现有任何列**（`baseline_id`、`config`、`edit_version`、`project_kind` 全部保留），并在开启/更新用户手册工作区时保持 `manual_workspaces` 与 `projects` 事务内双写一致，确保所有既有手册编译、导出、Git 推送、源删除保护、AI 写作与历史交付逻辑零改动兼容。
   - 首次从 Schema 2/3/4/5 升级至 **Schema 6** 时，自动生成 `before-project-decouple-schema-<uuid>.sqlite3` 完整热备；支持幂等重启；`SCHEMA_TOO_NEW` 护栏确保旧版镜像不会误读写新库；`MF_COMPAT_READONLY=1` 只读回退模式保持可用。
2. **API 100% 向后兼容**：
   - 所有既有接口路径、入参、出参及错误码保持不变（`GET/POST /api/v1/projects`、`GET/POST /api/v1/prd/projects`、`/exports`、`/deliveries`、`/members`、`/archive` 等老客户端与测试脚本无需修改即可继续运行）。
   - 通过新增可选查询参数（`GET /api/v1/projects?view=unified`）与新增工作区挂载接口（`POST /api/v1/projects/{id}/workspaces/manual`、`POST /api/v1/projects/{id}/workspaces/prd`、`GET /api/v1/projects/{id}/overview`、`PUT /api/v1/projects/{id}/metadata`）实现统一容器编排。
3. **线上灰度与回退无损**：
   - 历史 `standard` 项目升级后自动回填 `manual_workspaces`，所有既有 `overrides` / `revisions` / `jobs` / `artifacts` / `memberships` 原封不动；
   - 历史 `prd` 项目保留 `prd_projects` / `prd_project_items` / `prd_deliveries`，并可随时按需补开「用户手册」工作区；
   - 历史 `material` 项目完全不受影响（`MF_ENABLE_MATERIAL` 行为不变）。

---

## 二、数据库结构与迁移设计（Schema 5 → 6）

### 2.1 新增 `manual_workspaces` 表
```sql
CREATE TABLE IF NOT EXISTS manual_workspaces(
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    baseline_id TEXT NOT NULL REFERENCES baselines(id),
    config TEXT NOT NULL,
    edit_version INTEGER NOT NULL DEFAULT 1 CHECK(edit_version > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS manual_workspaces_baseline ON manual_workspaces(baseline_id);
```

### 2.2 放宽 `projects` 表 `CHECK` 约束（保留全部既有列）
```sql
CREATE TABLE projects_v6(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, baseline_id TEXT REFERENCES baselines(id),
 name TEXT NOT NULL, customer TEXT NOT NULL, platform_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', config TEXT NOT NULL,
 edit_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 project_kind TEXT NOT NULL DEFAULT 'standard' CHECK(project_kind IN ('standard','material','prd','container')),
 CHECK(project_kind!='material' OR baseline_id IS NULL)
);
```
> **兼容性说明**：
> - 既有 `standard` 行（`baseline_id IS NOT NULL`）和 `prd` 行（`baseline_id IS NULL`）均 100% 满足 `projects_v6` 约束，无需改写历史 `project_kind` 值；
> - 允许 `prd` 或 `container` 项目后续开启「用户手册」工作区时，同步写入 `manual_workspaces` 并双写 `projects.baseline_id`、`projects.config`、`projects.edit_version`；
> - `material` 项目仍严格保持 `baseline_id IS NULL`，不影响素材项目隔离。

### 2.3 Schema 5 → 6 幂等迁移步骤
1. 若 `current_schema < 6` 且存在 `projects` 表：在 `storage` 目录生成 `before-project-decouple-schema-<uuid>.sqlite3` 完整热备。
2. 事务内（`PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE`）：
   - 若 `projects` 的 DDL 尚未包含 `'container'`，执行 `projects_v6` 平滑重建并完整拷贝全部行。
   - 执行 `CREATE TABLE IF NOT EXISTS manual_workspaces(...)` 及索引。
   - **自动回填**：将所有 `projects` 中 `baseline_id IS NOT NULL AND status != 'deleted'`（含归档项目）的行幂等回填至 `manual_workspaces`（`INSERT OR IGNORE`）。
   - 执行 `PRAGMA foreign_key_check` 校验外键完整性。
   - 写入 `INSERT OR IGNORE INTO schema_version VALUES(6)`。
3. 同步更新 `database.py`（`SCHEMA_VERSION = 6`）与 `deployment.py` 支持 Schema 6。

---

## 三、后端技术方案（`manual-factory-codex/manual_factory/`）

### 3.1 项目容器与工作区权限解耦（`service.py`, `prd_library.py`）
- **统一项目可见性与写权限**：
  - `service._project(con, project_id, actor, write=False, allow_material=False, allow_prd=False, allow_container=False)`：
    - 当 `allow_container=True`（或 `allow_any=True`）时允许 `standard`/`prd`/`container`；
    - 凡是**需要手册基线的操作**（如文档树、编辑覆盖、Docusaurus/Word 手册导出），判断依据升级为：**`projects.baseline_id IS NOT NULL`（或存在 `manual_workspaces` 记录）且 `project_kind != 'material'`**，而不再僵硬要求 `project_kind == 'standard'`！因此，原 `prd` 或 `container` 项目在开启「用户手册」工作区后，立刻自动获得全部标准手册编辑与交付能力！
  - `service.project(actor, project_id)`、`archive_project`、`rename_project`、`members` / `add_member` / `remove_member`、`ProjectDeletion` 全部支持 `standard`/`prd`/`container` 项目（`ProjectDeletion.plan` 同时检查 `prd_deliveries` 是否有 `queued`/`running` 任务，删除时同步清理 `manual_workspaces` 与 `prd_*` 关联状态）。
  - `source_deletion.py` 校验基线引用时同时检查 `projects.baseline_id` 与 `manual_workspaces.baseline_id`。
- **双写一致性**：
  - `create_project`（绑定基线时）和新增 `enable_manual_workspace` 在单事务内同时写入 `manual_workspaces` 与 `projects(baseline_id, config, edit_version)`；
  - 现有手册操作修改 `projects.config` / `projects.edit_version` 时，同步更新 `manual_workspaces(config, edit_version, updated_at)`（封装辅助函数 `_sync_manual_workspace(con, project_id)`）。

### 3.2 新增与扩展 API（完整协议见 `docs/openapi.yaml`）
| 方法 | 路径 | 兼容性与用途 |
| --- | --- | --- |
| `GET` | `/api/v1/projects` | **向后兼容**：默认保持原行为（返回有手册基线的项目）；新增 `view=unified`（返回所有可访问的 `standard`/`prd`/`container` 项目，每项附带 `workspaces: { manual, prd }` 状态汇总）及可选 `workspace_filter=all|manual|prd`。 |
| `POST` | `/api/v1/projects/container` | 新增：创建统一客户项目容器（`name`, `customer`, `platform_name`），可选同时开启用户手册（传 `baseline_id`）和/或开启需求规格（`enable_prd=true`, `document_title`, `requirement_ids`），一步到位。 |
| `GET` | `/api/v1/projects/{project_id}/overview` | 新增：返回统一项目容器详情，含共享元数据、`can_write`、`can_manage_members`、`member_count`、`workspaces.manual` 与 `workspaces.prd` 完整状态摘要。 |
| `PUT` | `/api/v1/projects/{project_id}/metadata` | 新增：修改项目共享元数据（`name`, `customer`, `platform_name`），不依赖是否开启手册基线，同步刷新相关显示字段。 |
| `POST` | `/api/v1/projects/{project_id}/workspaces/manual` | 新增：为已有项目按需开启「用户手册」工作区（绑定 `baseline_id`，已开启返回 409 `WORKSPACE_ALREADY_ENABLED`，`material` 项目返回 400）。 |
| `POST` | `/api/v1/projects/{project_id}/workspaces/prd` | 新增：为已有项目按需开启「需求规格」工作区（可选传入 `document_title` 与 `requirement_ids`，已开启幂等返回或 409，受 `MF_ENABLE_PRD` 开关控制）。 |

> **旧接口 100% 保留**：`POST /api/v1/projects`、`GET /api/v1/prd/projects`、`POST /api/v1/prd/projects` 全部保留且行为不变，确保零破坏。

---

## 四、前端技术方案（`manual-factory-codex/frontend/src/`）

### 4.1 侧边栏收拢为统一「项目管理」
- `App.tsx`：
  - 将原「项目手册」与「项目需求规格」两个侧边栏按钮合并为单一的 **「项目管理」**（`page === 'projects'`），进入项目后路由至统一容器壳 `page === 'project-hub'`（默认按项目已开启工作区自动定位首选页签，也可直接指定初始页签）。
  - 保留「标准需求库」「字典管理（admin）」「标准手册源」「Word 模板」「AI服务管理」「用户管理」等资产与系统入口。
  - 当 `MF_ENABLE_PRD=0` 时，自动隐藏「需求规格」页签与开启入口，仅展示「用户手册」「成员与设置」。

### 4.2 统一项目列表页（升级 `Projects.tsx`）
- 调用 `GET /api/v1/projects?view=unified` 展示全部统一客户项目。
- 列表列展示：项目名称（含客户/平台副标）、**已开启工作区徽标**（`用户手册` 蓝/绿徽标、`需求规格` 紫/青徽标，可同时显示两个）、创建人、状态（草稿/已归档）、最近更新、快捷操作（打开、改名、归档/恢复、删除）。
- 顶部提供工作区筛选胶囊（全部 / 含用户手册 / 含需求规格）与关键字搜索。
- **「新建项目」弹窗**重构为统一容器创建向导：
  1. 填写项目基本信息：项目名称、客户名称、平台名称；
  2. 按需勾选开启工作区（支持单选、多选或全不选）：
     - `[x] 开启用户手册` → 选择标准手册基线；
     - `[ ] 开启需求规格`（`prdEnabled` 时显示）→ 可选文档标题并使用 `PrdRequirementTreeSelect` 预选标准需求；
  3. 调用 `POST /api/v1/projects/container`，创建后直接进入 `ProjectHub`。

### 4.3 统一项目详情壳（新增 `ProjectHub.tsx`）
- 顶部统一头部：返回「项目管理」按钮 + 项目名称/客户/平台 + 状态徽标 + 顶层页签切换：
  - **需求规格**（`prdEnabled` 时显示）：
    - 已开启：嵌入现有 `PrdWorkspace`（新增可选 prop `embedded?: boolean` 隐藏重复的顶部返回条）；
    - 未开启：展示空态引导卡片，有写权限用户可点击「开启需求规格工作区」（调用 `POST /projects/{id}/workspaces/prd`，支持直接选配标准需求）。
  - **用户手册**：
    - 已开启：嵌入现有 `Editor`（新增可选 prop `embedded?: boolean` 隐藏重复返回条）；
    - 未开启：展示空态引导卡片，有写权限用户可选择标准手册基线并点击「绑定基线并开启用户手册」（调用 `POST /projects/{id}/workspaces/manual`）。
  - **成员与设置**：
    - **项目基本信息**：在线修改项目名称、客户名称、平台名称（调用 `PUT /projects/{id}/metadata`）；
    - **成员权限授权**：直接复用 `GET/POST/DELETE /projects/{id}/members`，统一管理项目成员读写权限（同时作用于本项目的用户手册与需求规格）；
    - **项目生命周期**：归档/恢复项目与安全删除项目。
- 同步更新 `Users.tsx`：调用 `GET /api/v1/projects?view=unified` 让管理员在「用户管理 → 项目成员维护」中能看到并管理所有项目（含纯需规和容器项目）。

---

## 五、升级兼容与回退验证矩阵

| 验证维度 | 必须通过的断言 |
| --- | --- |
| **老版本数据平滑升级** | 构造 Schema 2（V1.0.0）、Schema 3（V1.1.0）、Schema 5（V1.2.0）真实数据副本（含 `standard` 手册项目、`prd` 独立需规项目、`material` 素材项目、历史导出/交付产物与成员授权）→ 升级至 Schema 6 → 验证自动生成 `before-project-decouple-schema-*.sqlite3` 热备、`manual_workspaces` 完整回填、所有既有交付物下载与 SHA256 不变、幂等重启不报错。 |
| **老 API 向后兼容** | 既有 `GET/POST /api/v1/projects`、`GET/POST /api/v1/prd/projects`、手册全量 `test_api.py`（57 项）与 PRD 全套（20 项）零破坏全部通过。 |
| **双工作区互通** | 1) 老 `standard` 项目按需开启 PRD 工作区；2) 老 `prd` 项目按需绑定基线开启用户手册工作区并成功导出 Word/ZIP；3) 新建空白容器项目先后开启两个工作区，验证成员权限在手册与需规间实时共享、互不冲突。 |
| **安全回退与只读兼容** | 1) Schema 6 数据库被模拟旧版 `SCHEMA_VERSION=5` 打开时可靠抛出 `SCHEMA_TOO_NEW` 不损坏数据；2) `MF_COMPAT_READONLY=1` 下所有写接口被拒绝而只读访问正常；3) 恢复热备文件可无损回到升级前状态。 |
