# V1.2.6 任务拆分清单（Backlog #17 ～ #28）

## 后端任务（Codex — `manual-factory-codex/manual_factory/` & `tests/` & `docs/openapi.json`）

- [ ] **BE-1（#17）**：扩展 `PUT /prd/projects/{project_id}/toc/{node_id}` 支持 `cascade: bool = False`，级联更新后代 `enabled`（启用时同步勾选祖先链）并返回最新 `toc` 与 `draft_revision`。
- [ ] **BE-2（#20）**：新增 `DELETE /api/v1/prd/requirements/{req_id}`（仅 `admin`；被项目引用返回 `409 PRD_REQUIREMENT_IN_USE`；未引用时级联删需求/版本并清理独占 `standard` 图片资产与磁盘文件；受 `MF_ENABLE_PRD` 与 `MF_COMPAT_READONLY` 保护）。
- [ ] **BE-3（#24）**：改造 `merge_candidates`：对 `preconditions` / `constraints` 做精确块级去重并剔除孤立「无」（`description` 保持原顺序拼接），物理删除被合入的次级候选条目。
- [ ] **BE-4（#26）**：修改 `_adopt` 默认目录链，移除硬编码的冗余「需求说明」空层级。
- [ ] **BE-5（#28）**：新增 `POST /prd/projects/{project_id}/replacements/preview` 与 `apply`，仅替换三节富文本纯文本节点、保护图片与表格结构、支持 `expected_revision` 乐观锁与审计。
- [ ] **BE-6**：同步更新 `docs/openapi.json`，新增 `tests/test_prd_v126_enhancements.py` 全面覆盖 #17/#20/#24/#26/#28 全部正反边界并通过全量 PRD 回归。

## 前端任务（Antigravity — `manual-factory-codex/frontend/`）

- [ ] **FE-1（#17、#18、#21、#25、#27、#28）**：`PrdWorkspace.tsx` + `prd.css` + `api.ts` 实现全宽视口锁定双栏独立滚动、目录栏拖拽调宽、悬停浮层 `+`/`···` 更多菜单、紧凑缩进与引导线、复选框三态级联与 Tooltip、目录标题搜索 + 状态筛选、跨需求「批量替换」弹窗。
- [ ] **FE-2（#19、#20）**：`PrdLibrary.tsx` + `prd.css` 升级为全高紧凑列表 + 新增/查看/编辑统一右侧宽抽屉（支持全屏切换、上一条/下一条、吸顶共享工具栏与一体化三节文档流）+ 管理员安全删除按钮与 `PRD_REQUIREMENT_IN_USE` 提示。
- [ ] **FE-3（#22、#23、#24、#25）**：`PrdImportReview.tsx` + `prd.css` 实现全宽布局与消除右侧底部留白、新增「可直接导入 / 需处理」筛选胶囊与「全选可导入」收紧、「合并所选」确认弹窗（支持微调标题）与合并后自动高亮定位。
- [ ] **FE-4**：新增 `src/prd/prdV126.test.tsx` 覆盖 #17 ～ #28 核心交互，确保全量 `npm.cmd test` 与 `npm.cmd run build` 零错误通过。

## 独立验收（Codex QA — 独立 Worktree）

- [ ] **QA-1**：合入前后端后执行全量前后端回归、OpenAPI 契约核对、真实浏览器/接口端到端联调与构建验收。
