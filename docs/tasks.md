# V1.2.1 项目容器解耦（零破坏兼容升级）多 Agent 任务清单

> 依赖设计文档：[docs/design.md](design.md)  
> 依赖接口协议：[docs/openapi.yaml](openapi.yaml)  
> 红线：保障 Schema 2/3/4/5 平滑升级至 Schema 6，老接口与老数据 100% 兼容，支持安全回退。

---

## 一、后端开发任务（委派给 Codex 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`  
> **禁止修改目录**：`manual-factory-codex/frontend/`、`docs/`

- [ ] **BE-1 Schema 5 → 6 零破坏迁移与回填（`prd_schema.py`, `database.py`, `deployment.py`）**
  - 首次升级至 Schema 6 时自动热备 `before-project-decouple-schema-<uuid>.sqlite3`。
  - 放宽 `projects` 表 `CHECK` 约束支持 `project_kind IN ('standard','material','prd','container')`（仅约束 `material` 必须 `baseline_id IS NULL`），保留全部既有列与历史数据。
  - 新增 `manual_workspaces(project_id, baseline_id, config, edit_version, created_at, updated_at)` 表及索引，并将所有 `baseline_id IS NOT NULL` 的历史项目幂等回填至 `manual_workspaces`。
  - 更新 `database.py`（`SCHEMA_VERSION = 6`）、`deployment.py` 及既有迁移测试断言，确保从 Schema 2/3/4/5 均能幂等升级至 Schema 6。
- [ ] **BE-2 容器权限解耦、双写同步与删除保护（`service.py`, `project_deletion.py`, `source_deletion.py`, `prd_project.py`）**
  - 升级 `service._project(...)`：凡需要手册基线的操作改为校验 `baseline_id IS NOT NULL AND project_kind != 'material'`，使开启手册工作区的 `prd`/`container` 项目无缝获得全部手册编辑与交付能力；同时支持容器级操作（概览、元数据、归档、成员、删除）覆盖 `standard`/`prd`/`container`。
  - 实现 `_sync_manual_workspace(con, project_id)`，在 `create_project`、手册编辑保存/配置修改及 `enable_manual_workspace` 时保持 `manual_workspaces` 与 `projects` 事务内双写一致。
  - `ProjectDeletion` 支持统一容器项目删除（同时校验 `prd_deliveries` 运行中任务并清理 `manual_workspaces` / `prd_*`）；`SourceDeletion` 同时校验 `projects.baseline_id` 与 `manual_workspaces.baseline_id`。
- [ ] **BE-3 实现 6 个统一容器与工作区接口（`api.py`, `schemas.py`, `service.py`）**
  - 扩展 `GET /api/v1/projects` 支持 `view=legacy|unified` 与 `workspace_filter=all|manual|prd`（默认 `legacy` 保持 100% 向后兼容）。
  - 实现 `POST /api/v1/projects/container`、`GET /api/v1/projects/{project_id}/overview`、`PUT /api/v1/projects/{project_id}/metadata`、`POST /api/v1/projects/{project_id}/workspaces/manual`、`POST /api/v1/projects/{project_id}/workspaces/prd`。
  - 确保 `MF_ENABLE_PRD=0` 时关闭 `enable_prd` / `workspaces/prd` 入口并返回 `403 FEATURE_DISABLED`。
- [ ] **BE-4 兼容升级与容器解耦专项测试（`tests/test_project_decouple.py` + 既有回归）**
  - 覆盖：Schema 2/3/5 数据副本热备升级至 Schema 6 与回填校验、幂等重启、`SCHEMA_TOO_NEW` 护栏、`MF_COMPAT_READONLY=1` 只读回退、老 `standard` 项目开启 PRD、老 `prd` 项目绑定基线开启手册并导出 Word/ZIP、新建容器项目共享成员权限、容器元数据编辑/归档/删除保护、老接口向后兼容。
  - 运行全套 PRD + `test_project_decouple` + `test_api` + `test_deployment` + `test_project_deletion` + `test_source_deletion` + `test_users` 全部通过并提交。

---

## 二、前端开发任务（委派给 Antigravity 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/frontend/`  
> **禁止修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`、`docs/`

- [ ] **FE-1 类型与错误码扩展（`types.ts`, `api.ts`）**
  - 新增 `ManualWorkspaceSummary`、`PrdWorkspaceSummary`、`UnifiedProjectSummary`、`UnifiedProjectOverview` 等类型定义；在 `api.ts` 补充 `WORKSPACE_ALREADY_ENABLED` 中文错误提示。
- [ ] **FE-2 侧边栏收拢与统一项目列表（`App.tsx`, `Projects.tsx`, `Users.tsx`）**
  - `App.tsx`：将侧边栏「项目手册」与「项目需求规格」收拢为统一的 **「项目管理」**，点击项目进入 `ProjectHub`；保留「标准需求库」「字典管理」「标准手册源」「Word 模板」等入口。
  - `Projects.tsx`：升级为调用 `GET /projects?view=unified`，展示已开启工作区徽标（`用户手册` / `需求规格`）与工作区筛选；重构「新建项目」弹窗为统一容器向导（基本信息 + 按需勾选「开启用户手册（选基线）」和/或「开启需求规格（用 `PrdRequirementTreeSelect` 预选标准需求）」）。
  - `Users.tsx`：项目成员维护列表改为拉取统一项目（`GET /projects?view=unified`），支持对所有统一项目维护成员。
- [ ] **FE-3 统一项目工作区壳（新增 `ProjectHub.tsx`，微调 `Editor.tsx` & `PrdWorkspace.tsx`）**
  - 新增 `ProjectHub.tsx`：顶部统一头部 + 共享元数据 + 三个页签：
    - **需求规格**（`prdEnabled` 时显示）：已开启则嵌入 `PrdWorkspace`（支持 `embedded` 模式隐藏重复返回栏），未开启则展示一键开启引导卡（可选配标准需求）。
    - **用户手册**：已开启则嵌入 `Editor`（支持 `embedded` 模式隐藏重复返回栏），未开启则展示选择基线并一键开启引导卡。
    - **成员与设置**：共享元数据编辑（`PUT /projects/{id}/metadata`）、统一成员授权（复用 `/projects/{id}/members`）、项目归档/恢复与删除。
- [ ] **FE-4 前端单元测试与生产构建（`projectDecouple.test.tsx` + 全量 `npm test` & `npm run build`）**
  - 覆盖统一项目列表与筛选、统一容器创建（仅手册 / 仅需规 / 双工作区 / 空容器）、`ProjectHub` 页签切换与按需开启工作区、成员与元数据设置。
  - 运行 `npm.cmd test`（确保既有 168 条 + 新增用例全部通过）与 `npm.cmd run build` 并提交。

---

## 三、集成、独立验收与交付（阶段三 & 四）

- [ ] **INT-1 代码审查与集成（编排者）**：检查目录边界与 OpenAPI 契约一致性，集成到需求分支。
- [ ] **QA-1 独立 Codex 测试 Agent 验收**：执行前后端契约核对、全量后端回归（含 Schema 2/5 升级演练与只读回退）、全量前端单测与构建、端到端双工作区联调验收；发现问题分配修复并复测。
- [ ] **REL-1 输出最终交付报告**（不未经确认修改 `main` 或执行生产部署）。
