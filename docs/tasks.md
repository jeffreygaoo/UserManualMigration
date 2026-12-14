# V1.2.5 任务拆分清单（Backlog #10 ～ #16）

## 后端任务（Codex — `manual-factory-codex/manual_factory/` & `tests/` & `docs/openapi.json`）

- [ ] **BE-1（#15）**：实现 `PrdLibraryService.delete_import_batch(actor, batch_id)` 与 `DELETE /api/v1/prd/imports/{batch_id}`：
  - 权限校验（`admin`/`editor` 可删，`viewer` 403，`MF_ENABLE_PRD=0` 403，`MF_COMPAT_READONLY=1` 503）；
  - `queued`/`running` 返回 `409 PRD_IMPORT_BATCH_BUSY`；
  - 事务内清理 `prd_assets(scope_kind='import', scope_id=batch_id)` 与 `prd_import_batches`（保留已发布需求及版本 `source_batch_id=NULL`），事务后安全删除独占原件与临时图片文件，审计记录 `prd.import.delete`。
- [ ] **BE-2（#16）**：扩展 `PrdLibraryService.list_requirements` 返回 `published_versions: [{ id, version_no, published_at }]`（按 `version_no DESC` 排序，无 N+1）。
- [ ] **BE-3（#16）**：扩展 `preview_adopt` / `commit_adopt` / `create_prd_project` / `create_project_container` / `enable_prd_workspace` 支持可选 `version_overrides: dict[str, str]`（向后兼容，校验版本归属且为 `published`，非法返回 `400 INPUT_INVALID`）。
- [ ] **BE-4**：更新 `manual-factory-codex/docs/openapi.json` 快照，新增 `tests/test_prd_v125_enhancements.py` 覆盖 #15 全部边界（运行中保护、已入库需求与图片隔离保留、磁盘清理、权限与开关）与 #16 全部边界（指定历史版本选配、非最新升级提示、非法版本拒绝、默认最新兼容）。

## 前端任务（Antigravity — `manual-factory-codex/frontend/`）

- [ ] **FE-1（#10）**：`App.tsx` + `style.css` 实现全局左侧菜单栏收起/展开（60px 图标窄栏、Tooltip、`localStorage` 偏好持久化、进工作台自动收起与返回恢复）。
- [ ] **FE-2（#11 & #12）**：`PrdWorkspace.tsx` + `prd.css` 实现客户 Word 目录节点级折叠（仅含子节点显示 `▾/▸`，点击阻止冒泡）、目录行操作精简为紧凑图标/悬停显露、「新增子节点」弹窗支持切换「自由章节 / 需求条目」就地挂载（传 `parent_toc_id`）。
- [ ] **FE-3（#13 & #14 & #15）**：`PrdImportReview.tsx` + `prd.css` + `types.ts` + `api.ts` 实现产品线切换联动过滤并选中最新批次（无批次展示上传引导）、原文章节预览去噪（折叠诊断条、层级缩进折叠大纲、关键字搜索、「已提取」标记与点击反向高亮右侧候选）、批次安全删除按钮（运行中禁用、`useDialog().confirm` 二次确认与未入库条数提示、删除后 `<Toast>` 通知与列表刷新）。
- [ ] **FE-4（#16）**：`PrdRequirementTreeSelect.tsx` + `Projects.tsx` + `PrdWorkspace.tsx` 实现已勾选多版本需求的按需历史版本下拉切换（单版本只读、选中非最新版展示「非最新」标记），并透传 `version_overrides`。
- [ ] **FE-5**：新增 `src/prd/prdV125.test.tsx` 覆盖 #10 ～ #16 全部交互与边界，确保全量 `npm.cmd test` 与 `npm.cmd run build` 零错误通过。

## 独立验收（Codex QA — 独立 Worktree）

- [ ] **QA-1**：合入前后端后执行全量前后端回归、OpenAPI 契约核对、#15 磁盘与已入库数据隔离实测、#16 多版本选配与升级链路联调及前端构建验证。
