# V1.2.0 需求规格说明书增强（Backlog #2–#7）多 Agent 任务清单

> 依赖设计文档：[docs/design.md](design.md)  
> 依赖接口协议：[docs/openapi.yaml](openapi.yaml)  
> 范围：Backlog #2、#3、#4、#5、#6、#7（#1 项目容器解耦暂不做）

---

## 一、后端开发任务（委派给 Codex 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`  
> **禁止修改目录**：`manual-factory-codex/frontend/`、`docs/`

- [ ] **BE-1 Schema 4 → 5 增量迁移（`prd_schema.py`, `database.py`, `deployment.py`）**
  - 为 `prd_product_lines` 幂等新增 `enabled INTEGER NOT NULL DEFAULT 1` 列。
  - 新增 `prd_import_rule_templates` 表，并幂等种子化内置默认模板 `pir_builtin_default`。
  - 为 `prd_import_batches` 幂等新增 `rule_template_id`、`rule_template_name`、`rule_template_snapshot_json` 列。
  - 首次升级至 Schema 5 时自动热备 `before-prd-v12-schema-<uuid>.sqlite3`；更新 `database.py`、`deployment.py` 与迁移测试对 Schema 5 的支持。
- [ ] **BE-2 产品线动态维护与删除保护（Backlog #3：`prd_library.py`, `prd_api.py`）**
  - 扩展 `GET /api/v1/prd/product-lines`（`include_disabled`、返回 `enabled`/`requirement_count`/`batch_count`/`can_delete`）。
  - 实现 `POST /api/v1/prd/product-lines`、`PUT /api/v1/prd/product-lines/{line_id}`（锁定 `code_prefix` 返回 400 `PRD_CODE_PREFIX_IMMUTABLE`）、`DELETE /api/v1/prd/product-lines/{line_id}`（有引用返回 409 `PRD_PRODUCT_LINE_IN_USE`），严格限 `admin`。
- [ ] **BE-3 需求导入规则模板与解析器注入（Backlog #2：`prd_parser.py`, `prd_library.py`, `prd_worker.py`, `prd_api.py`）**
  - 在 `prd_parser.py` 导出 `DEFAULT_IMPORT_RULES` 与 `normalize_import_rules`，使 `extract_candidates` 支持自定义规则（三节同义词、历史章节映射、容器忽略词、状态关键词）。
  - 实现 `GET/POST/PUT/DELETE /api/v1/prd/import-rules`，内置模板保护（409 `PRD_RULE_BUILTIN`）与引用保护（409 `PRD_RULE_IN_USE`），写操作严格限 `admin`。
  - 扩展 `POST /api/v1/prd/imports/upload` 支持可选 `rule_template_id`，冻结快照写入批次，`prd_worker.py` 解析时使用快照规则。
- [ ] **BE-4 客户 Word 目录同级原子排序与防成环（Backlog #5：`prd_project.py`, `prd_api.py`）**
  - 实现 `POST /api/v1/prd/projects/{project_id}/toc/reorder`，单事务校验同父节点集合完整一致、规范化 `position = 0..N-1`、递增 `draft_revision`、返回 `{ toc, draft_revision }`。
  - 增强 `update_toc_node` 防止父节点移动成环。
- [ ] **BE-5 后端单元测试与回归（`tests/test_prd_v12_enhancements.py` + 既有测试）**
  - 覆盖 Schema 4→5 升级与幂等重启、产品线增改启停与引用删除保护、`code_prefix` 不可改、导入规则 CRUD 与自定义规则真实解析 DOCX、目录原子排序与防环、RBAC 鉴权与 `MF_ENABLE_PRD=0` 隔离。
  - 运行 PRD 全套 + `test_api` + `test_deployment` 全部通过并提交。

---

## 二、前端开发任务（委派给 Antigravity 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/frontend/`  
> **禁止修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`、`docs/`

- [ ] **FE-1 管理员字典管理页（Backlog #2 & #3：`PrdDictionary.tsx`, `App.tsx`, `types.ts`, `api.ts`）**
  - 在 `App.tsx` 侧边栏（仅 `admin` 且 `prdEnabled`）新增「字典管理」入口。
  - 实现「产品线管理」页签（增/改/排序/启停/空项删除保护、`code_prefix` 创建后锁定）与「导入规则模板」页签（内置模板查看/复制、自定义模板增改启停与删除保护、友好词条编辑 + JSON 预览）。
- [ ] **FE-2 可折叠三态树形多选组件（Backlog #4：`PrdRequirementTreeSelect.tsx`, `PrdProjects.tsx`, `PrdWorkspace.tsx`）**
  - 构建统一三态树形多选组件（产品线筛选、关键字搜索、全选/清空、展开/收起、实时已选计数、`产品线 → 模块 → 子模块 → 子功能`、三态复选框与 `已选/总数`）。
  - 替换 `PrdProjects.tsx`「基于标准需求库新建 PRD」与 `PrdWorkspace.tsx`「跨产品线选配需求」弹窗中的扁平列表。
- [ ] **FE-3 客户 Word 目录排序与新增子章节（Backlog #5：`PrdWorkspace.tsx`）**
  - 按 `parent_id` 树形缩进渲染目录，每行提供上移/下移按钮（调用 `/toc/reorder`）；自由章节节点行提供「+ 子章节」按钮支持在任意章节下新建子章节。
- [ ] **FE-4 PRD 编写工作台沉浸式宽屏与一体化文档流（Backlog #6：`PrdWorkspace.tsx`, `PrdRichEditor.tsx`, `PrdSharedToolbar.tsx`, `prd.css`）**
  - 右侧来源/版本/差异改为默认收起的可折叠抽屉 + 顶部状态徽标；左侧目录可一键收起/展开；顶部紧凑属性栏。
  - 顶部吸顶共享格式工具栏 + 三节自然流自动撑高（消除嵌套滚动条）；表格内悬浮快捷操作条（合并/拆分、增删行列、删表）。
  - 支持 Ctrl+V 粘贴截图自动上传至 `/api/v1/prd/assets/upload` 并插入受权图片；支持全屏专注模式（`Esc` 可退出）。
- [ ] **FE-5 Word 导入与审核视觉修复与交互优化（Backlog #7：`PrdImportReview.tsx`, `PrdLibrary.tsx`, `prd.css`）**
  - 诊断卡片自动换行 + 诊断码中文主标题与弱化副标；移除模板/原件链接按钮下划线；单行整齐对齐顶部工具栏（含导入规则模板选择）；去掉重复「返回标准需求库」按钮。
  - 批次状态全汉化、区分审核/实现状态与待确认事项数配色；候选列表新增「全选待发布」与状态筛选（全部 / 待审核 / 已发布 / 已忽略 / 疑似重复）；选中右侧候选联动左侧原文章节大纲滚动与高亮。
- [ ] **FE-6 前端单元测试与生产构建（`prdV12.test.tsx` + 全量 `npm test` & `npm run build`）**
  - 覆盖字典管理、三态树形多选、目录排序/新增子章节、一体化文档流/粘贴图片/全屏专注、导入审核筛选与大纲联动。
  - 全部单测与构建通过后提交。

---

## 三、集成与独立测试验收（阶段三）

- [ ] **INT-1 代码审查与集成（编排者）**：检查目录边界与 OpenAPI 契约一致性，集成到需求分支 `codex/prd-v1.2-backlog`。
- [ ] **QA-1 独立 Codex 测试 Agent 验收**：全量后端 PRD + 核心 API 回归、前端全量单测与构建、前后端契约核对及端到端联调验收；发现问题分配对应 Agent 修复并复测。

---

## 四、交付（阶段四）

- [ ] **REL-1 输出最终交付报告**（不未经确认修改 `main` 分支，不执行生产部署）。
