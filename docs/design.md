# V1.2.5 PRD 体验与能力增强设计方案（Backlog #10 ～ #16）

> **目标**：一次性交付 [BACKLOG.md](../manual-factory-codex/docs/BACKLOG.md) 中全部 7 项未处理待办（#10 ～ #16），涵盖全局侧栏折叠、客户 Word 目录树交互增强、Word 导入审核联动/大纲化/批次安全删除，以及标准需求多版本按需选配。
> **兼容性与数据库**：**无需数据库 Schema 升级**（保持 Schema 7，零迁移风险，对现有运行版本 100% 向后兼容）。

---

## 一、后端与 API 契约设计（仅涉及 #15、#16）

> 注：经源码核查，**#12** 所需后端能力 `POST /prd/projects/{project_id}/items` 已支持 `parent_toc_id` 参数；**#10 / #11 / #13 / #14** 均为纯前端优化。

### 1.1 导入批次安全删除与磁盘清理（#15）

- **接口**：`DELETE /api/v1/prd/imports/{batch_id}`（`operationId: prdDeleteImportBatch`）
- **权限**：仅维护者（`admin` / `editor`）可调用，`viewer` 返回 `403 FORBIDDEN`；受 `MF_ENABLE_PRD=1` 与 `MF_COMPAT_READONLY=0` 保护。
- **运行中保护**：当 `batch.state in ('queued', 'running')` 时拒绝删除，返回 `409 PRD_IMPORT_BATCH_BUSY`（`批次正在排队或解析中，暂不可删除`）。
- **事务内清理（已入库数据 100% 隔离）**：
  1. 统计并记录 `discarded_pending_count`（`status='pending'` 候选数）与 `published_count`（`status='published'` 候选数）。
  2. 查询 `prd_assets WHERE scope_kind='import' AND scope_id=batch_id`，收集待删磁盘路径（`storage_key`、`thumb_key`）及批次原件 `batch.storage_key`。
  3. 事务内删除：
     - `DELETE FROM prd_assets WHERE scope_kind='import' AND scope_id=?`
     - `DELETE FROM prd_import_batches WHERE id=?`（依托现有外键：`prd_requirement_versions.source_batch_id` 自动 `ON DELETE SET NULL` 完整保留已入库需求与版本；`prd_import_candidates` / `prd_ai_generations` / `prd_import_publish_receipts` 自动 `ON DELETE CASCADE`）。
  4. 写入审计日志 `prd.import.delete`。
- **事务后磁盘清理**：
  - 删除前再次确认无残留 `prd_assets` 记录引用对应 `storage_key` / `thumb_key`（由于入库时 `copy_assets_to_scope` 已深拷贝至 `scope_kind='standard'`，理论上 100% 独占，此校验作为二次防线）。
  - 逐个安全删除文件；若 Windows 下遇到文件占用 `OSError`，不回滚数据库，返回 `cleanup_pending: true`。
- **响应**：
  ```json
  {
    "deleted": true,
    "batch_id": "pib_xxx",
    "discarded_pending_count": 3,
    "preserved_published_count": 12,
    "removed_files": 5,
    "cleanup_pending": false
  }
  ```

### 1.2 选配标准需求按需指定已发布版本（#16）

- **列表查询扩展**：`GET /api/v1/prd/requirements`
  - 每条需求摘要新增 `published_versions: Array<{ id: string; version_no: number; published_at: string | null }>`（按 `version_no DESC` 排序，一次批量 SQL 聚合，零 N+1）。
  - 向后兼容：`latest_version_id`、`latest_version_no` 等原有字段完全不变。
- **选配与创建接口扩展**（全部向后兼容，新增可选 `version_overrides?: Record<string, string>`，键为 `requirement_id`，值为目标 `version_id`）：
  - `POST /api/v1/prd/projects/{project_id}/adopt/preview`
  - `POST /api/v1/prd/projects/{project_id}/adopt/commit`
  - `POST /api/v1/prd/projects`（`initial_version_overrides` / `version_overrides`）
  - `POST /api/v1/projects/container`（`prd.version_overrides`）
  - `POST /api/v1/projects/{project_id}/workspaces/prd`（`version_overrides`）
- **服务端校验规则**：
  - 未传 `version_overrides` 或某条需求未在映射中时，沿用 `req.latest_version_id`（默认最新已发布版本）。
  - 若指定了 `version_id`，校验该版本存在、归属该 `requirement_id` 且 `status == 'published'`；否则返回 `400 INPUT_INVALID`（`指定的标准需求版本不存在或尚未发布`）。
  - 选配落地时，使用该指定版本的标题、三节正文、图片资产（深拷贝至项目作用域）、待确认项与 `source_version_id` / `source_version_no`。若选配了非最新版，项目工作台既有的「有新版可升级」徽标与一键升级链路自动生效。

---

## 二、前端交互与组件设计（#10 ～ #16）

### 2.1 全局左侧菜单栏收起/展开（#10）
- **改造文件**：`frontend/src/App.tsx`、`frontend/src/style.css`
- **交互**：
  - 侧边栏底部/头部新增收起/展开图标按钮（`PanelLeftClose` / `PanelLeftOpen`），支持收起为 **60px 图标窄栏**（隐藏文字与分组标题，所有导航按钮带 `title` / `aria-label` Tooltip，保留图标与高亮态）。
  - 偏好持久化至 `localStorage`（key: `mf_sidebar_collapsed`）。
  - 进入文档编写工作台（`project-hub` 的 `manual` / `prd` 页签或 `material-editor`）时，若用户未手动锁定展开态，可自动收起以释放横向空间，返回列表页自动恢复；用户手动点击切换后优先尊重用户显式偏好。

### 2.2 客户 Word 目录节点级折叠 & 就地新增需求条目（#11、#12）
- **改造文件**：`frontend/src/prd/PrdWorkspace.tsx`、`frontend/src/prd/prd.css`
- **节点折叠（#11）**：
  - 维护 `collapsedTocIds: Set<string>`，预先计算每个节点是否有子节点（`hasChildren`）。
  - 仅 `hasChildren === true` 的章节渲染 `<button aria-expanded={!collapsed}>`（展开 `▾`，收起 `▸`），点击时 `e.stopPropagation()` 仅切换折叠态，不触发右侧切换编辑节点；无子节点节点渲染等宽占位符保持缩进对齐。
- **就地新增需求条目 & 行操作精简（#12）**：
  - 点击章节行 `+` 打开「新增子节点」弹窗，顶部提供 **「自由章节 / 需求条目」** 分段切换：
    - 选「自由章节」：沿用 `POST /prd/projects/{id}/toc`（传 `parent_id`）。
    - 选「需求条目」：填写子功能名称、实现状态，调用 `POST /prd/projects/{id}/items`（传入 `parent_toc_id: currentSectionId`），创建成功后自动展开父章节并选中该新需求进入编辑。
  - 目录行操作区将常驻文字按钮收敛为紧凑图标按钮（上移、下移、新增子节点、删除），默认低对比度/悬停或当前选中行清晰显露，释放横向宽度给章节标题（配 `title` 悬浮完整标题）。

### 2.3 Word 导入与审核：产品线联动、原文章节大纲化与批次删除（#13、#14、#15）
- **改造文件**：`frontend/src/prd/PrdImportReview.tsx`、`frontend/src/prd/types.ts`、`frontend/src/prd/prd.css`、`frontend/src/api.ts`
- **产品线与批次联动（#13）**：
  - 顶部「产品线」切换时，下方「当前批次」下拉列表按 `b.product_line_id === selectedLineId` 过滤，自动选中该产品线最新批次（若无批次则清空 `activeBatchId` 与详情，展示引导上传空态卡片）。
  - 上传新 DOCX 后自动保留当前产品线并选中刚创建的批次。
- **Word 原文章节预览大纲化与双向联动（#14）**：
  - 顶部移除技术字段（`parser_version`、英文诊断码）；诊断列表收敛为默认折叠的提醒条（如 `1 条解析提示 · 展开`）。
  - 左侧新增轻量关键字搜索框（过滤匹配标题/正文）。
  - 按 `level`（1~6）渲染缩进与字号层级（去除显眼 `H5/H6` 前缀），默认仅展示标题 + 单行摘要，支持按节点展开/收起完整正文块。
  - 比对 `candidates` 的 `source_locator` / `source_path`，已识别为候选需求的原文节点展示轻量「已提取」标记；点击该原文节点时反向高亮并滚动右侧候选列表到对应条目（与既有的右→左高亮形成双向联动）。
- **批次安全删除（#15）**：
  - 当前批次工具栏右侧新增「删除批次」按钮（`queued`/`running` 时禁用并提示原因）。
  - 点击后通过 `useDialog().confirm(...)` 二次确认（若当前批次存在 `pending` 候选，明确提示「将丢弃 N 条未入库候选，已发布到标准需求库的 M 条不受影响」）。
  - 确认后调用 `DELETE /prd/imports/{batch_id}`，弹出 `<Toast>` 成功提示并自动切换至该产品线下一条最新批次或空态。

### 2.4 选配标准需求按需指定已发布版本（#16）
- **改造文件**：`frontend/src/prd/PrdRequirementTreeSelect.tsx`、`frontend/src/prd/PrdWorkspace.tsx`、`frontend/src/Projects.tsx`、`frontend/src/prd/types.ts`、`frontend/src/prd/prd.css`
- **组件扩展**：
  - `PrdRequirementTreeSelect` 新增可选受控属性 `versionOverrides?: Record<string, string>` 与 `onVersionOverridesChange?: (next: Record<string, string>) => void`。
  - 未勾选或仅有 1 个已发布版本时：右侧维持只读静态徽标（如 `v1`）。
  - 已勾选且 `published_versions.length > 1` 时：右侧展示紧凑版本下拉框（`v3 (最新)` / `v2` / `v1`），选中非最新版时在旁展示柔和琥珀色「非最新」标记；取消勾选时自动清理对应 override。
  - 在 `Projects.tsx`（新建项目容器）与 `PrdWorkspace.tsx`（跨产品线选配弹窗）透传 `versionOverrides` 至对应 API。

---

## 三、并行执行与独立验收策略

1. **后端开发（Codex，独立 Worktree）**：实现 #15（`DELETE /prd/imports/{batch_id}` + 安全磁盘清理）与 #16（`published_versions` + `version_overrides` 全链路）+ OpenAPI 更新 + 后端单测。
2. **前端开发（Antigravity，独立 Worktree）**：按契约并行实现 #10 ～ #16 全部 UI 与交互 + Vitest 单元测试 + 生产构建。
3. **集成与独立 QA 验收（Codex QA，独立 Worktree）**：合并前后端提交至 `codex/prd-ai-split-complete`，由 Codex QA 执行前后端全量回归、静态检查与端到端联调验收。
