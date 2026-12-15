# 「客户 Word 目录」拖拽调整顺序与层级设计及开发方案（Backlog #47）

> **定位**：为「PRD 编写工作台」左侧「客户 Word 目录」提供直观、防误操作的拖拽重排与跨层级移动能力，同时保留现有 `···` 菜单（上移 / 下移 / 移动到）与键盘操作作为精准兜底。
> **兼容性**：**无需数据库 Schema 变更**（保持 Schema 7）。后端建议补充 1 个原子移动+重排接口（或在现有 `PUT /toc/{node_id}` + `POST /toc/reorder` 基础上收敛为单事务接口，避免跨层级移动产生两次修订号递增）。

---

## 一、核心业务约束与防呆规则

| 规则编号 | 约束说明 | 交互反馈 |
|---|---|---|
| **R1 仅编辑态可拖** | 仅 `data.can_edit === true` 且未在搜索/状态筛选态（`!tocQuery.trim() && tocStatusFilter === 'all'`）下启用拖拽 | 搜索/筛选态隐藏拖拽手柄，悬浮提示「清空搜索与筛选后可拖拽调整目录」 |
| **R2 需求条目不可作为父节点** | `node_kind === 'requirement'` 只能作为叶子节点，禁止拖入其内部（仅允许拖到其上方 `before` 或下方 `after`） | 悬停在需求行中部时自动降级为 `before`（上半区）或 `after`（下半区）蓝线 |
| **R3 严禁拖入自身或自身后代** | 禁止将节点 `A` 拖到 `A` 自身或其任意子树后代上（防止形成环） | 命中自身/后代时取消高亮、光标显示 `not-allowed`，松手无操作 |
| **R4 保护未保存草稿** | 拖拽只改目录树位置（`parent_id` / `position`），**不切换当前正在编辑的右侧条目**，也不会触发右侧编辑区重新加载或丢失未保存输入 | 拖拽前后 `activeTocId` 与 `itemSession` 保持不变 |
| **R5 折叠章节自动展开（悬停延迟）** | 拖着节点悬停在**已折叠的自由章节**中部超过 `500ms` 时，自动展开该章节，方便继续精准放入其子节点之间 | 500ms 定时器在离开该行或松手时自动清理 |
| **R6 预设顶层章节保护** | 允许调整同级顺序，禁止把预设顶层章节误删；如业务要求「功能需求」等预设节点不可移入其他章节，可在 `preset_key` 非空时仅允许同级重排（默认允许同级排序） | 清晰的插入线反馈 |

---

## 二、三区命中判定与视觉交互设计

### 2.1 三区命中算法（针对任意目录行 DOM `rect = el.getBoundingClientRect()`）

设指针纵坐标相对当前行顶部比例 `ratio = (clientY - rect.top) / rect.height`：
- **当目标行是自由章节（`node_kind === 'section'`）**：
  - `ratio < 0.25` → **`before`**（插入到目标节点之前，成为目标节点的同级前驱）
  - `0.25 <= ratio <= 0.75` → **`inside`**（移入目标自由章节内部末尾，成为其子节点）
  - `ratio > 0.75` → **`after`**（插入到目标节点之后，成为目标节点的同级后继）
- **当目标行是需求条目（`node_kind === 'requirement'`）**：
  - `ratio < 0.5` → **`before`**
  - `ratio >= 0.5` → **`after`**
- **无效目标过滤**：
  - 若 `target.id === draggedId` 或 `isDescendant(draggedId, target.id)` → 判定为 `null`（无效放置）。
  - 若最终计算的 `(newParentId, newIndex)` 与原位置完全等价（无实际变化）→ 判定为无操作（不发请求、不递增 `draft_revision`）。

### 2.2 视觉反馈（零抖动、高辨识度）
1. **拖拽源**：仅通过行首/悬停轻量抓手（`GripVertical`）或整行触发，拖拽中源行半透明（`opacity: 0.45`）并显示轻量拖拽预览胶囊（显示节点标题）。
2. **`before` / `after` 指示线**：在目标行顶部或底部渲染 `2px` 高亮蓝线（`#0284c7`），左侧带 `6px` 实心圆点，圆点左偏移量与目标节点的实际缩进对齐，让用户一眼看清“松手后落在哪一层”。
3. **`inside` 容器高亮**：目标自由章节行整行呈现淡蓝背景（`#e0f2fe`）+ `1.5px` 实线蓝框（`#0284c7`），右侧显示微标「移入子级」。
4. **边缘自动滚动**：拖动指针靠近目录滚动容器顶部/底部 `36px` 区域时，触发 `requestAnimationFrame` 平滑自动滚动目录树。

---

## 三、前后端接口与数据一致性设计

### 3.1 后端原子移动接口（推荐新增，避免双请求双修订号）
- **接口**：`POST /api/v1/prd/projects/{project_id}/toc/move`（`operationId: prdProjectTocMove`）
- **请求体**：
  ```json
  {
    "node_id": "ptn_xxx",
    "target_parent_id": "ptn_parent_or_null",
    "target_position": 2
  }
  ```
- **服务端原子事务逻辑**：
  1. 校验 `require_project_edit`、受 `MF_ENABLE_PRD=1` 与 `MF_COMPAT_READONLY=0` 保护；
  2. 校验 `node_id` 存在；若 `target_parent_id` 非空，校验其存在、属于当前项目、**`node_kind == 'section'`**（拒绝挂到需求条目下，返回 `400 INPUT_INVALID`），并沿祖先链检查**无环**（否则返回 `400 INPUT_INVALID`）；
  3. 从旧父节点同级列表中移除 `node_id` 并重排旧父节点连续 `position`（`0..k-1`）；
  4. 将 `node_id` 插入 `target_parent_id` 同级列表的 `clamp(target_position, 0, len)` 位置，更新 `parent_id` 并重排新父节点连续 `position`（`0..m-1`）；
  5. **级联启用一致性（联动 #17）**：若新父节点当前 `enabled == 0` 而被移入节点 `enabled == 1`，保持各自 `enabled` 不强制改写或由前端三态复选框自然呈现半选；
  6. 递增 `draft_revision` 一次，记录审计 `prd.toc.move`；
  7. 返回 `{ toc: [...], draft_revision }`。

### 3.2 前端乐观更新与失败回滚
1. 松手确认有效移动后，前端先在本地计算新 `toc` 顺序做**即时乐观渲染**（零卡顿），同时记录 `prevToc` 快照；
2. 调用 `POST /prd/projects/{project_id}/toc/move`：
   - 成功：用服务端返回的 `toc` 与 `draft_revision` 覆盖同步；若移入了一个原本折叠的父章节，自动将该父章节从 `collapsedTocIds` 移除（确保用户立刻看到刚移入的节点）；
   - 失败：立即回滚至 `prevToc`，通过 `<Toast tone="error">` 展示失败原因。
3. 请求在途期间禁用二次拖拽，防止并发乱序。

### 3.3 键盘与菜单无障碍兜底
- 保留 `···` 菜单中的「上移」「下移」，并补充 **「移动到…」** 弹窗（选择目标父自由章节，复用同一 `POST /toc/move` 接口），确保触控板、小屏与纯键盘用户都能精准调整层级。

---

## 四、技术选型与模块拆分

- **拖拽方案**：采用原生 **Pointer Events（`pointerdown` / `pointermove` / `pointerup`，超过 `5px` 阈值激活拖拽）** 而非 HTML5 Drag & Drop API，原因：
  - 避免浏览器原生半透明快照偏移与各浏览器 `dragover` 闪烁问题；
  - 可精确控制 `ratio` 三区计算、边缘平滑自动滚动、ESC 随时取消拖拽，且在 Vitest/jsdom 下完全可测。
- **前端新增/改动文件**：
  1. `frontend/src/prd/tocDragDrop.ts`（纯函数模块）：`isTocDescendant`、`computeDropTarget`、`applyOptimisticTocMove`，100% 单元测试覆盖；
  2. `frontend/src/prd/PrdWorkspace.tsx` & `prd.css`：接入拖拽手柄、Pointer 事件、500ms 折叠自动展开、三区蓝线/高亮框、「移动到…」菜单项与乐观回滚；
  3. `manual_factory/prd_project.py` & `prd_api.py` & `docs/openapi.json`：新增 `move_toc_node` 与 `POST /prd/projects/{id}/toc/move`；
  4. `tests/test_prd_toc_move.py` & `frontend/src/prd/tocDragDrop.test.ts`：覆盖同级前后移、跨级移入/移出、防环、防需求作父级、搜索态禁拖、失败回滚与 Word 导出层级顺序一致。

---

## 五、验收测试矩阵

| 编号 | 场景 | 预期结果 |
|---|---|---|
| D01 | 同级向下/向上拖动需求或章节 | 蓝线准确对齐缩进，松手后顺序更新，`draft_revision` 仅 +1，刷新持久化 |
| D02 | 拖动需求条目至另一自由章节中部（`inside`） | 自由章节呈现淡蓝框，松手后成为其子节点，目标章节自动展开 |
| D03 | 拖动节点悬停在已折叠章节中部 500ms | 章节自动展开，可继续放入其子节点之间 |
| D04 | 尝试将父章节拖入自身子章节，或将节点拖入需求条目内部 | 禁止形成环、禁止需求作为父节点（需求行自动降级为 before/after） |
| D05 | 右侧编辑区存在未保存修改时拖动左侧目录 | 移动成功，右侧正在编辑的标题与正文未保存输入完整保留 |
| D06 | 搜索或状态筛选激活时尝试拖拽 | 拖拽禁用并给出明确提示 |
| D07 | 接口返回错误（如 403/500） | 目录立即回滚至拖拽前顺序，弹出错误提示 |
| D08 | 跨层级移动后导出 Word | `python-docx` 读回标题顺序与 Heading 层级与调整后的目录树 100% 一致 |
