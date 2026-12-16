# V1.2.8 前端体验修复与打磨方案（Backlog #42 ～ #46）

> **范围**：纯前端修复与交互打磨，零数据库变更、零后端改动。

1. **#42 修复「项目 PRD 工作台」顶栏下拉菜单裁切**（`prd.css`）：
   - 移除 `.prd-author-project-bar` 的 `overflow: hidden`（改为 `overflow: visible; position: relative; z-index: 30;`），确保「切换项目页签」与「更多」向下展开的绝对定位下拉菜单完整可见且不被正文区遮挡；
   - 保持 `.prd-project-bar-left` 的 `min-width: 0; overflow: hidden;` 与 `.prd-project-bar-title` 的 `text-overflow: ellipsis`，确保缩窄窗口（含 390px）时标题正常省略且无整页横向溢出。
2. **#43「标准需求库」详情页完整显示模块与子模块路径**（`PrdLibrary.tsx`、`prd.css`）：
   - 只读态将分类路径（产品线 / 模块 / 子模块）渲染为可自然换行的富文本路径标签（`white-space: normal; word-break: break-word;`），不再截断；
   - 编辑态分类属性行允许 `flex-wrap: wrap` 并在窄屏下自然折行，输入框 `min-width` 合理且支持完整查看，绝不挤压「实现状态」与「更多属性」按钮。
3. **#44「跨产品线选配标准需求」禁用并标记当前项目已纳入的需求**（`PrdRequirementTreeSelect.tsx`、`PrdWorkspace.tsx`、`prd.css`）：
   - `PrdRequirementTreeSelect` 新增可选 `disabledIds?: string[]`（或 `alreadyAdoptedIds?: string[]`）：
     - 已纳入条目展示柔和「已纳入」徽标并禁用单行复选框，不计入新选数；
     - 父节点三态复选框与「全选当前结果」仅统计和勾选**未纳入**的叶子条目（全部已纳入的分支自动禁用复选框）；
     - 顶部工具栏新增「隐藏已纳入」勾选开关（当 `alreadyAdoptedIds.length > 0` 时显示），一键只看尚未选配的需求。
   - `PrdWorkspace.tsx` 将当前项目 `data.items` 中所有非空 `source_requirement_id` 传入 `PrdRequirementTreeSelect`。
4. **#45「评审、校验与交付」阻断项跳转编辑后提供上下文返回条**（`PrdWorkspace.tsx`、`prd.css`）：
   - 维护 `returnFromDeliveryIssue: { message: string; code?: string; itemId?: string } | null`；
   - 在评审交付页点击阻断项跳转到对应需求时记录该上下文并切回 `author` 页签；
   - 编辑区顶部（需求栏下方或项目栏下方）渲染醒目但轻量的上下文返回条（`正在处理交付阻断项：{message}` + `[返回评审交付]` + 关闭 `×`）；
   - 点击「返回评审交付」走 `confirmLeaveIfDirty` 离开保护，切回 `delivery` 页签后自动触发一次 `runValidation()` 重新校验刷新阻断列表。
5. **#46「PRD 编写工作台」来源与差异栏「已定制字段」中文汉化**（`PrdWorkspace.tsx`、`types.ts`）：
   - 新增 `CUSTOMIZED_FIELD_LABELS` 映射：`title`→`子功能名称`、`preconditions`→`前提条件`、`description`→`需求说明`、`constraints`→`约束及异常管理`、`implementation_status`→`实现状态`、`pending_items`→`待确认事项`（未知键回退原值），替换右侧「来源、版本与差异」面板中原始英文键展示。


---

## V1.2.10 健壮性与编辑体验闭环方案（Backlog #48 ~ #52）

> 覆盖范围：`#48`（目录移动与导出勾选一致）、`#49`（创建/选配切换前未保存保护）、`#50`（自由章节并发冲突校验）、`#51`（浏览器前进/后退统一离开保护）、`#52`（表格快捷栏选区命令可用态与范围提示）。
> 数据库兼容性：保持 **Schema 7**，零迁移。

### 1. 后端方案（BE-1 ~ BE-3）
- **BE-1（#48）**：`prd_project.py::move_toc_node` 移动节点时，若被移动节点自身或其后代存在 `enabled=1` 节点且 `target_parent_id` 非空，同事务内递归启用 `target_parent_id` 及其祖先链（不改写目标章节下其他原有子节点勾选态），确保目录、校验与 Word 导出范围 100% 一致。
- **BE-2（#50）**：`PUT /api/v1/prd/projects/{project_id}/toc/{node_id}` 扩展可选参数 `expected_updated_at: str | None = None`。传入时与当前行 `updated_at` 比对，不一致则抛出 `409 REVISION_CONFLICT`（附最新服务端节点摘要）；更新写入时保证 `updated_at` 严格递增（同毫秒防碰撞）。同步刷新 `docs/openapi.json`。
- **BE-3（单元测试）**：扩展 `tests/test_prd_toc_move.py` 与新增 `tests/test_prd_v1210_enhancements.py`，覆盖 #48（移入未勾选章节后祖先链自动启用、其他兄弟未勾选状态保持、Word 导出包含该需求）与 #50（并发保存自由章节第二次返回 409 且不覆盖首写）。

### 2. 前端方案（FE-1 ~ FE-5）
- **FE-1（#48）**：`tocDragDrop.ts::applyOptimisticTocMove` 同步实现乐观启用祖先链逻辑，避免拖拽与「移动到…」瞬间闪烁。
- **FE-2（#49）**：`PrdWorkspace.tsx` 中 `addTopSection`、`submitAddChildModal`、`createCustomItem`、`commitAdopt` 提交前统一调用 `confirmLeaveCurrent(...)`（三选弹窗：保存并继续 / 放弃修改 / 取消），取消或保存失败留在原条目并保留输入。
- **FE-3（#50）**：`PrdWorkspace.tsx` 自由章节保存携带 `expected_updated_at`，遇 409 时进入 `sectionSession` 的 `conflict` 态，保留本地标题与正文，展示冲突横幅并提供「查看最新内容」与「重新加载最新内容」。
- **FE-4（#51）**：新增全局轻量离开守卫注册表 `frontend/src/unsavedGuard.ts`，`PrdWorkspace` / `PrdLibrary` / `PrdImportReview` 脏态自动注册三选守卫；`App.tsx` 的 `hashchange`（浏览器前进/后退）与主菜单切页统一接入该守卫并兼容 `window.onbeforeunload`，取消后恢复原路由且保留正文。
- **FE-5（#52）**：`PrdSharedToolbar.tsx` 表格快捷栏实时绑定 `editor.can().mergeCells()` / `splitCell()` / 行列增删等命令可用态并配禁用提示；当处于 `CellSelection` 时展示选中范围（如 `已选 2×2 单元格`），点击命令保留选区。


---

## V1.2.11 目录章节「移除本层并上提下级（Unwrap）」与防误删方案

> 解决单产品线冗余壳层、局部功能裁剪及 Word 标题深度压缩时「去掉中间章节、保留下级全部内容」的高频需求，零数据库 Schema 变更（保持 Schema 8）。

### 1. 后端方案
- 新增接口 `POST /api/v1/prd/projects/{project_id}/toc/{node_id}/unwrap`（`operation_id="prdProjectTocUnwrap"`，需 `require_project_edit`）。
- 仅允许对非预设（`preset_key == ''`）的 `section` 节点执行；需求节点或预设顶层章节返回 `400 INPUT_INVALID`。
- 单事务原子操作：将 `node_id` 的所有直接子节点按原顺序**原位上提**至 `node.parent_id` 下（插在 `node_id` 原索引位置），连续重排同级 `position`，删除 `node_id`；若上提子树含已启用节点且新父级非空则自动启用祖先链；递增 `draft_revision` 一次，记录审计 `prd.toc.unwrap`，返回 `{ unwrapped_id, promoted_count, toc, draft_revision }`。
- 同步增强 `DELETE /toc/{node_id}`：级联删除子树时一并清理后代关联的 `prd_project_items`，消除孤儿条目。

### 2. 前端方案
- 目录 `···` 菜单：对非预设且有子节点的自由章节新增 **「移除本层（上提下级）」**。
- 防误删双选项：对有子节点的自由章节点击 **「删除」** 时，弹出三选一 `<Modal>`——**「仅移除本层（保留下级上提）」** / **「删除本层及全部下级」** / **「取消」**；若本层含自由正文则明确警告仅本层正文将被丢弃。
- 上提成功后若当前编辑对象位于被上提的子树中，保持 `activeTocId` 与未保存内容不变，面包屑自动刷新。
