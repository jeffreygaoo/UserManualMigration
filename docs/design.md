# V1.2.0 需求规格说明书增强（Backlog #2–#7）技术设计方案

> 范围：覆盖 `BACKLOG.md` 第 2、3、4、5、6、7 项（**第 1 项「项目容器解耦」按要求暂不做**）  
> 基线分支：`codex/prd-ai-split-complete`（已包含 V1.1.0 PRD 完整能力与 V1.1.1 AI 拆分与补写能力）  
> 状态：待确认（阶段一方案设计）

---

## 一、需求拆解与影响范围总览

| Backlog 项 | 优先级 | 涉及端 | 核心目标 |
| --- | --- | --- | --- |
| **#2 需求导入规则模板可配置** | 中 | 后端 + 前端 + DB | 管理员可维护 JSON 导入规则模板（三节同义词、历史章节映射、容器忽略词、状态关键词），上传 DOCX 时可选规则并冻结快照。 |
| **#3 管理员字典管理与产品线动态维护** | 中 | 后端 + 前端 + DB | 侧边栏新增仅管理员可见的「字典管理」（含「产品线管理」与「导入规则模板」页签）；支持产品线增改排序启停与引用删除保护。 |
| **#4 标准需求选配升级为三态树形多选** | 高 | 前端 | 打造统一 `PrdRequirementTreeSelect` 组件（`产品线 → 模块 → 子模块 → 子功能`，三态复选框、搜索、全选/展开、已选计数），应用于新建 PRD 与项目选配弹窗。 |
| **#5 客户 Word 目录排序与新增子章节** | 高 | 后端 + 前端 | 后端新增同级原子排序接口及防成环校验；前端左侧目录支持树形缩进展示、同级上移/下移、任意自由章节下新增子章节。 |
| **#6 PRD 编写工作台沉浸式宽屏与一体化文档流** | 高 | 前端 | 右侧来源/差异改为默认收起抽屉、左侧目录可折叠、顶部紧凑属性栏、吸顶共享格式工具栏 + 三节自然流自动撑高、Ctrl+V 粘贴截图自动上传、全屏专注模式、表格悬浮快捷操作条。 |
| **#7 Word 导入与审核视觉修复与交互优化** | 高 | 前端 | 修复长诊断码溢出与汉化、去除链接按钮下划线、单行对齐顶部工具栏、移除重复返回按钮、全量状态汉化与语义配色、全选待发布 + 状态筛选、右侧候选联动左侧大纲滚动高亮。 |

---

## 二、数据库结构设计（Schema 4 → 5）

遵循 `prd_schema.py` 增量原则：从 Schema 4 升级到 Schema 5 时，若存储目录存在旧库，自动热备 `before-prd-v12-schema-<uuid>.sqlite3`，全部为幂等增量操作，不破坏旧表数据。

### 2.1 `prd_product_lines` 增量字段（Backlog #3）
```sql
-- 幂等检查 prd_product_lines 是否已有 enabled 列，不存在则执行：
ALTER TABLE prd_product_lines ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
```

### 2.2 新增 `prd_import_rule_templates` 表（Backlog #2）
```sql
CREATE TABLE IF NOT EXISTS prd_import_rule_templates(
    id TEXT PRIMARY KEY,                              -- 内置: pir_builtin_default，自定义: pir_<32hex>
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    rules_json TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0,1)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
```
升级时幂等写入内置默认规则模板 `pir_builtin_default`（「默认三节与超算历史规则」，`is_builtin=1, enabled=1`），其 `rules_json` 与当前 `prd_parser.py` 内置规则完全一致，保证零回归。

### 2.3 `prd_import_batches` 增量字段（Backlog #2）
```sql
-- 幂等检查后增量添加：
ALTER TABLE prd_import_batches ADD COLUMN rule_template_id TEXT REFERENCES prd_import_rule_templates(id) ON DELETE SET NULL;
ALTER TABLE prd_import_batches ADD COLUMN rule_template_name TEXT NOT NULL DEFAULT '';
ALTER TABLE prd_import_batches ADD COLUMN rule_template_snapshot_json TEXT NOT NULL DEFAULT '{}';
```

---

## 三、后端技术方案（`manual-factory-codex/manual_factory/`）

### 3.1 导入规则模板管理与解析器注入（Backlog #2）
- **规则结构校验**（白名单键 + 字符串列表上限控制，防超长或非法正则）：
  - `preconditions_headings: list[str]`（前提条件同义词，非空，最多 50 项）
  - `description_headings: list[str]`（需求说明同义词，非空，最多 50 项）
  - `constraints_headings: list[str]`（约束及异常管理同义词，非空，最多 50 项）
  - `historical_description_headings: list[str]`（归入需求说明的历史章节标题，最多 80 项）
  - `container_ignore_headings: list[str]`（提取模块/子模块路径时忽略的容器标题，如「功能需求」「需求说明」，最多 50 项）
  - `not_developed_keywords: list[str]`（识别为 `not_developed` 的文件名/标题关键词，最多 30 项）
  - `pending_confirmation_keywords: list[str]`（识别为 `pending_confirmation` 的关键词，最多 30 项）
- **解析器解耦**：
  - `prd_parser.py` 导出 `DEFAULT_IMPORT_RULES` 与 `normalize_import_rules(raw)`。
  - `extract_candidates(parsed, filename=..., product_line=..., rules=None)` 使用传入的 `rules` 替换硬编码集合；未传时默认回退 `DEFAULT_IMPORT_RULES`。
- **上传与 Worker 执行**：
  - `POST /api/v1/prd/imports/upload` 支持可选查询参数 `rule_template_id`（缺省取 `pir_builtin_default`）；校验模板存在且 `enabled=1`，将规则快照写入 `rule_template_snapshot_json` 并在批次详情返回 `rule_template_id`、`rule_template_name`。
  - `prd_worker.py` 解析批次时读取 `rule_template_snapshot_json` 传入 `extract_candidates`。
- **删改保护**：
  - 内置模板 `is_builtin=1` 禁止删除（409 `PRD_RULE_BUILTIN`）；已被 `prd_import_batches` 引用的自定义模板禁止物理删除（409 `PRD_RULE_IN_USE`），仅允许停用。

### 3.2 产品线动态维护与删除保护（Backlog #3）
- `GET /api/v1/prd/product-lines?include_disabled=false`：
  - 默认只返回 `enabled=1`（按 `position ASC, created_at ASC`）；
  - `include_disabled=true` 返回全部产品线（含停用项），用于管理员字典页和历史追溯展示；
  - 每项补充统计字段：`enabled: bool`、`requirement_count: int`、`batch_count: int`、`can_delete: bool`。
- `POST /api/v1/prd/product-lines`（仅 `admin`）：
  - 字段：`name`（1–60 字符唯一）、`code_prefix`（正则 `^[A-Z][A-Z0-9]{1,11}$` 唯一，创建后锁定）、`position`（默认末尾+1）、`enabled`（默认 `true`）；ID 自动生成 `pl_<12hex>` 或校验安全 slug。
- `PUT /api/v1/prd/product-lines/{line_id}`（仅 `admin`）：
  - 允许更新 `name`、`position`、`enabled`；若传入 `code_prefix` 且与现值不同则返回 400 `PRD_CODE_PREFIX_IMMUTABLE`。
  - 停用产品线不影响已有标准需求、导入批次和项目历史追溯。
- `DELETE /api/v1/prd/product-lines/{line_id}`（仅 `admin`）：
  - 检查 `prd_requirements`、`prd_import_batches`、`prd_catalog_nodes` 关联计数；任一 `> 0` 返回 `409 PRD_PRODUCT_LINE_IN_USE`，仅空产品线允许物理删除。

### 3.3 客户 Word 目录同级原子排序与防成环（Backlog #5）
- 新增 `POST /api/v1/prd/projects/{project_id}/toc/reorder`（需项目写权限）：
  - 入参：`{ parent_id: string | null, ordered_node_ids: string[] }`。
  - 在单事务内校验 `ordered_node_ids` 与当前 `project_id + parent_id` 下全部同级节点集合完全一致（无遗漏、无重复、无跨父节点），按顺序重写 `position = 0, 1, 2, ...`，递增 `draft_revision`，写审计日志 `prd.toc.reorder`，返回 `{ toc, draft_revision }`。
- 增强 `update_toc_node`：当更新 `parent_id` 时沿祖先链检查防环，成环则返回 400 `INPUT_INVALID`。
- `deployment.py` 同步识别 Schema 5。

---

## 四、前端技术方案（`manual-factory-codex/frontend/src/`）

### 4.1 管理员字典管理页（Backlog #2 & #3）
- 新增 `frontend/src/prd/PrdDictionary.tsx`，在 `App.tsx` 侧边栏（仅 `actor.role === 'admin'` 且 `prdEnabled`）增加 **「字典管理」** 入口。
- 内部包含两个页签：
  1. **产品线管理**：展示名称、编号前缀（锁定徽标）、排序、关联需求/批次数、启用状态；支持新建、行内/弹窗编辑（编号前缀只读锁定）、启停切换、空产品线删除（已引用禁用删除并提示改用停用）。
  2. **导入规则模板**：展示内置/自定义规则模板列表；支持新建、编辑、复制内置模板为新模板、启停切换、删除保护；提供友好的标签/多行文本编辑器（无需手写原始 JSON，自动按行/逗号切分为词条数组，同时支持 JSON 预览）。

### 4.2 可折叠三态树形多选组件（Backlog #4）
- 新增 `frontend/src/prd/PrdRequirementTreeSelect.tsx`：
  - 顶部栏：产品线快捷筛选、关键字搜索（按编号/标题/模块/子模块过滤并自动展开命中分支）、全选当前结果、清空已选、全部展开/全部收起、实时已选计数。
  - 树结构：`产品线 → 模块 → 子模块（非空时）→ 子功能`。
  - 父节点使用原生 `<input type="checkbox">` 配合 `ref.indeterminate = someSelected && !allSelected` 实现标准三态交互，右侧显示 `已选/总数`。
  - 替换 `PrdProjects.tsx`（新建 PRD 弹窗）与 `PrdWorkspace.tsx`（跨产品线选配需求弹窗）中的扁平多选列表。

### 4.3 客户 Word 目录排序与新增子章节（Backlog #5）
- 重构 `PrdWorkspace.tsx` 左侧目录树渲染：
  - 按 `parent_id` 构建层级树并按缩进渲染，展示清晰章节层级；
  - 每行节点操作区（具写权限时）：**上移**、**下移**按钮（调用 `POST /prd/projects/{project_id}/toc/reorder`）；
  - 自由章节节点（`node_kind === 'section'`）额外提供 **「+ 子章节」** 按钮，点击弹出/展开行内输入框并传入 `parent_id = node.id` 调用既有 `POST /prd/projects/{project_id}/toc`。

### 4.4 PRD 编写工作台沉浸式宽屏与一体化文档流（Backlog #6）
- 新增 `frontend/src/prd/PrdSharedToolbar.tsx`：吸顶共享格式工具栏（`position: sticky; top: 0`），接收当前活跃的 Tiptap `Editor | null` 与 `uploadScope`，提供加粗、斜体、列表、代码块、插表、插图、撤销/重做，以及在 `editor.isActive('table')` 时浮出的**表格快捷操作条**（合并/拆分单元格、插行、删行、插列、删列、删除表格）。
- 增强 `frontend/src/prd/PrdRichEditor.tsx`：
  - 新增可选 props：`hideToolbar?: boolean`、`autoGrow?: boolean`、`onFocusEditor?: (editor: Editor) => void`（保持向后兼容，供 `PrdLibrary` / `PrdImportReview` 继续默认使用自带工具栏）。
  - 在 `editorProps.handlePaste` 中支持 **Ctrl+V 直接粘贴图片**（检测到 `clipboardData.files` / `items` 中的图片类型时，自动调用 `handleUploadImage` 上传至 `/api/v1/prd/assets/upload` 并插入受权 `prd-asset://` 图片节点）。
  - `autoGrow` 模式下移除内部固定高度与独立滚动条，编辑区随内容自然撑高。
- 重构 `PrdWorkspace.tsx` 编写区布局：
  - **左侧目录可折叠**：一键收起/展开目录栏；
  - **右侧来源/版本/差异改为默认收起抽屉**：顶部属性条保留状态徽标按钮（如 `标准 v1 · 有新版可升级`），点击打开右侧抽屉进行差异对比与版本升级；
  - **顶部属性紧凑化**：子功能标题作为文档大标题输入框，下方一行紧凑属性条放「实现状态」「待确认事项（点击展开编辑）」「AI 补写」「来源与版本」「全屏专注」「保存修改」；
  - **一体化文档流**：吸顶共享工具栏下方依次自然排布「一、前提条件」「二、需求说明」「三、约束及异常管理」三节，整页平滑滚动；
  - **全屏专注模式**：一键切换 `.prd-focus-mode`（隐藏侧栏与目录，居中宽屏编辑，按 `Esc` 或按钮退出）。

### 4.5 Word 导入与审核视觉修复与交互体验优化（Backlog #7）
- `PrdImportReview.tsx` + `PrdLibrary.tsx` + `prd.css`：
  1. **视觉排版**：
     - 诊断卡片加 `overflow-wrap: anywhere`，新增诊断码中文映射表（中文主标题 + 弱化副标展示原始诊断码）；
     - 「下载标准导入模板」「下载原件」`<a>` 按钮去除默认下划线；
     - 顶部工具栏重构为单行整齐对齐布局（产品线选择 + 导入规则模板选择 + 上传 DOCX + 下载模板 + 下载原件）；
     - 去掉右上角与页签重复的「返回标准需求库」按钮。
  2. **状态语义与汉化**：
     - 批次状态映射：`queued`→排队中、`running`→解析中、`partial`→部分成功（含诊断）、`succeeded`→解析完成、`failed`→解析失败；
     - 清晰区分审核状态、实现状态与待确认事项数徽标配色（已发布=绿、待确认=琥珀、未开发=灰）。
  3. **批量审核与左右联动**：
     - 候选列表顶部增加状态筛选（全部 / 待审核 / 已发布 / 已忽略 / 疑似重复）与「全选待发布」一键勾选按钮；
     - 选中右侧候选条目时，根据 `source_path` / `source_locator.body_index` 自动高亮并滚动左侧原文章节大纲对应条目（`scrollIntoView`）。

---

## 五、安全、权限与回归边界

1. **权限控制**：
   - 字典管理（产品线增删改、导入规则增删改）严格要求 `admin`（`editor`/`viewer` 返回 403）；
   - 上传导入与审核维持 `admin`/`editor`；
   - 目录排序维持项目写权限（只读成员/非成员 403/404）。
2. **向后兼容**：
   - 未传 `rule_template_id` 上传 DOCX 时自动使用内置默认规则，完全兼容既有测试与调用方；
   - `GET /api/v1/prd/product-lines` 默认行为与原返回结构向后兼容（仅新增只读统计字段）；
   - `MF_ENABLE_PRD=0` 时所有新增 `/prd/*` 接口一并关闭。
