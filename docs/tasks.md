# V1.2.7 任务拆分清单（Backlog #32 ～ #39）

## 后端任务（Codex — `manual-factory-codex/manual_factory/` & `tests/` & `docs/openapi.json`）

- [ ] **BE-1（#34）**：支持 `standard` 暂存作用域（`staging_*`）上传图片，并在 `create_requirement` 时将正文引用的暂存图片重绑至新建 `req_id`。
- [ ] **BE-2（#37）**：升级候选重名匹配逻辑，优先按 `(product_line_id, module_name, submodule_name, title)` 精确匹配；跨模块同名允许独立新建并返回 `similar_matches`（含完整路径、编号、版本）；模块缺失且多条同名时不自动指定 `target_req_id`。
- [ ] **BE-3（#39 & #36）**：候选返回 `missing_sections`（`title`/`description` 缺失阻断；`preconditions`/`constraints` 留空标缺失并允许带待确认入库，「无」视为已确认）；发布接口严格拒绝 `conflict`/`blocked`/`published`。
- [ ] **BE-4（#38）**：扩展 `POST /prd/requirements` 支持可选 `publish: bool = False`，`publish=True` 单事务校验并直接发布 v1，校验失败回滚不产生孤儿条目。
- [ ] **BE-5**：同步 `docs/openapi.json`，新增 `tests/test_prd_v127_enhancements.py` 覆盖 #34/#36/#37/#38/#39 全部边界并通过全量 PRD 回归。

## 前端任务（Antigravity — `manual-factory-codex/frontend/`）

- [ ] **FE-1（#32、#33）**：修复「跨需求批量替换」弹窗双层嵌套滚动条（仅中间预览列表滚动）；侧边栏「标准需求库」改用 `ClipboardList` 图标与「标准手册源」区分。
- [ ] **FE-2（#34、#38）**：`PrdLibrary.tsx` 新建抽屉传入 `staging_*` `uploadScope` 开放插图与粘贴截图；头部主按钮改为「保存并发布 v1」+ 次按钮「暂存草稿」，校验失败保留输入。
- [ ] **FE-3（#35、#36、#37、#39）**：`PrdImportReview.tsx` 实现合并模式独立选择（空选进入、取消恢复导入勾选、允许选残缺碎片、合并后清理失效 ID）；普通导入模式禁用 `conflict`/`blocked`/`published` 单行复选框；展示 `similar_matches` 完整路径/编号/版本与 `missing_sections` 三段式缺失提示。
- [ ] **FE-4**：新增 `src/prd/prdV127.test.tsx` 覆盖 #32 ～ #39 全部交互，确保全量 `npm.cmd test -- --maxWorkers=4` 与 `npm.cmd run build` 零错误通过。

## 独立验收（Codex QA — 独立 Worktree）

- [ ] **QA-1**：合入前后端后执行全量前后端回归、OpenAPI 契约核对及 #32 ～ #39 逐项验收。
