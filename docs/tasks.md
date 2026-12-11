# V1.2.3 需求规格导入与标准库编辑流程简化任务清单

> 依赖设计文档：[docs/design.md](design.md)  
> 依赖接口协议：[docs/openapi.yaml](openapi.yaml)

---

## 一、后端开发任务（委派给 Codex 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`  
> **禁止修改目录**：`manual-factory-codex/frontend/`、`docs/`

- [ ] **BE-1 Schema 6 → 7 幂等迁移（`prd_schema.py`, `database.py`, `deployment.py`）**
  - 新增 `prd_import_publish_receipts` 表与索引，首次升级至 Schema 7 自动热备 `before-prd-workflow-schema-<uuid>.sqlite3`；更新 `SCHEMA_VERSION = 7`、`deployment.py` 与既有迁移断言。
- [ ] **BE-2 候选就绪态判定与导入发布强校验/幂等（`prd_library.py`, `prd_api.py`）**
  - `get_import_batch` 为每条候选计算 `readiness_state`（`ready`/`ready_with_pending`/`conflict`/`blocked`/`published`）、`default_selected`、`blocking_reasons`、`published_req_code`、`published_version_no`。
  - `publish_candidates` 支持可选 `idempotency_key`（重复提交幂等返回，不重复建条目/版本）与 `expected_targets`（强校验关键正文缺失报 `422 PRD_IMPORT_VALIDATION_FAILED`、未解决重名冲突报 `409 PRD_IMPORT_CONFLICT`、目标版本并发变更报 `409 PRD_IMPORT_TARGET_CHANGED`，在 `details` 中返回受影响的 `candidate_id` 与原因）；同时保持旧入参 100% 向后兼容。
- [ ] **BE-3 标准需求库原子「保存并发布新版」与「暂存草稿」（`prd_library.py`, `prd_api.py`）**
  - 实现 `POST /api/v1/prd/requirements/{req_id}/save-and-publish`（单事务校验 `expected_latest_version_no`，冲突返回 `409 PRD_VERSION_CONFLICT` 并携带最新版本信息；发布新版本同时保持历史版本只读与旧项目引用不变）。
  - 实现 `PUT /api/v1/prd/requirements/{req_id}/draft`（创建或更新暂存草稿，供「编辑」入口自动恢复）。
- [ ] **BE-4 后端专项测试与全套回归（`tests/test_prd_workflow_simplification.py`）**
  - 覆盖五类候选状态判定、批量发布与跳过继续处理、关键正文缺失拦截、重名冲突拦截、目标版本变更 409、幂等键防重放、标准需求保存并发布新版（v1→v2）、旧项目仍引用 v1、暂存草稿恢复、并发发布 409 冲突、带待确认事项的标准需求在项目草稿/正式 Word 交付中的行为，以及 Schema 2/6→7 迁移。
  - 运行全套 PRD + `test_project_decouple` + `test_deployment` + `test_api` 全部通过并提交。

---

## 二、前端开发任务（委派给 Antigravity 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/frontend/`  
> **禁止修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`、`docs/`

- [ ] **FE-1 类型与错误码扩展（`types.ts`, `api.ts`）**
  - 扩展 `PrdImportCandidate` 增加 `readiness_state`、`default_selected`、`blocking_reasons`、`published_req_code`、`published_version_no`；在 `api.ts` 补充 `PRD_IMPORT_VALIDATION_FAILED`、`PRD_IMPORT_CONFLICT`、`PRD_IMPORT_TARGET_CHANGED`、`PRD_VERSION_CONFLICT` 中文提示。
- [ ] **FE-2 Word 导入页流程收敛（`PrdImportReview.tsx`, `prd.css`）**
  - 批次加载后按后端 `default_selected` 自动勾选正常项与带待确认项，冲突/阻断/已发布项默认不勾选（已发布项禁用复选框并显示已发布编号与版本）。
  - 主按钮统一为 **「确认导入并发布」**，按钮旁实时显示 **「新建 X · 更新 Y · 跳过 Z」**；**移除「存为标准草稿」按钮和审核状态下拉框**；未勾选表示本次跳过。
  - 右侧编辑抽屉内增加原文对照摘要，**仅在存在重名冲突或已绑定更新目标时展示「入库去向」**（默认推荐「更新为新版本」，或改名后新建）；关闭抽屉后保留列表勾选与滚动位置。
  - 提交时自动生成 `idempotency_key` 与 `expected_targets`，遇到 409/422 时保留当前勾选并定位高亮受影响条目。
- [ ] **FE-3 标准需求库编辑收敛（`PrdLibrary.tsx`）**
  - 已发布条目详情页收敛为 **「编辑」** 入口（有暂存草稿时自动恢复继续编辑并展示标识，无草稿时以当前发布版初始化表单）。
  - 编辑态主按钮显示 **「保存并发布新版（v{next}）」**（调用 `POST /prd/requirements/{id}/save-and-publish`），次按钮为 **「暂存草稿」**（调用 `PUT /prd/requirements/{id}/draft`）。
  - 遇到 `409 PRD_VERSION_CONFLICT` 时**完整保留当前表单输入**，展示冲突提示条与查看最新版本入口；历史已发布版本保持只读。
- [ ] **FE-4 单元测试与生产构建（`prdWorkflowSimplification.test.tsx` + 全量 `npm test` & `npm run build`）**
  - 同步适配既有测试并新增覆盖默认勾选、新建/更新/跳过计数、冲突去向、幂等提交、保存并发布新版、暂存草稿恢复与并发冲突保留输入的单测。
  - 运行 `npm.cmd test` 与 `npm.cmd run build` 全部通过并提交。

---

## 三、集成、独立验收与交付（阶段三 & 四）

- [ ] **INT-1 代码审查与集成（编排者）**：集成至 `codex/prd-ai-split-complete`，同步更新 `PROJECT_DECOUPLE_UPGRADE_GUIDE.md`（记录 Schema 6→7）与 `openapi.json`。
- [ ] **QA-1 独立 Codex 测试 Agent 验收**：执行契约核对、后端全套回归、前端全量单测/构建及端到端联合回归验收。
- [ ] **REL-1 刷新本地测试环境（`http://127.0.0.1:8000`）并输出最终交付报告**（不触碰服务端和 `main`）。
