# V1.2.7 精准导入、新建直发与体验抛光设计方案（Backlog #32 ～ #39）

> **目标**：一次性交付 [BACKLOG.md](../manual-factory-codex/docs/BACKLOG.md) 中 `#32 ～ #39` 共 8 项待办，覆盖导入范围/合并范围隔离、异常项防误勾、跨模块同名区分、三段式缺失提示、新建标准需求直接插图与直发 v1、以及批量替换弹窗与侧栏图标抛光。
> **兼容性与数据库**：**保持 Schema 7 零迁移**，所有接口扩展均向后兼容。

---

## 一、后端契约与逻辑设计（#34、#36、#37、#38、#39）

### 1.1 新建标准子功能插图归属（#34）
- `POST /api/v1/prd/assets` 在 `scope_kind='standard'` 时支持维护者使用新建暂存 `scope_id`（如 `staging_<hex>`）上传图片。
- `POST /api/v1/prd/requirements` 创建需求时，扫描三节正文中引用的 `prd-asset://{asset_id}`，将其中属于 `scope_kind='standard'` 且 `scope_id LIKE 'staging_%'` 的资产原子重绑为 `scope_id = new_req_id`，确保后续删除/治理隔离完整。

### 1.2 跨模块同名区分（#37）与三段式缺失提示（#39）
- **路径优先匹配（#37）**：
  - 精确匹配键：`(product_line_id, normalized(module_name), normalized(submodule_name), normalized(title))`；
  - 仅当 `module_name` 非空且精确匹配唯一命中时，判定 `readiness_state = 'conflict'` 并推荐更新（仍需用户显式确认 `target_req_id`）；
  - 不同模块/子模块下的同名需求（如 `开发环境 / 删除` 与 `模型管理 / 删除`）**不判为冲突**，可独立新建；同时在候选响应中附带 `similar_matches: [{ id, req_code, title, module_name, submodule_name, latest_version_no }]` 供参考或手动绑定；
  - 若 `module_name` 缺失且同产品线存在多条同名标准需求，不自动指定 `target_req_id`，判为 `conflict` 并在 `similar_matches` 中展示完整路径、编号与版本，要求用户明确选择目标或补齐模块路径。
- **三段式结构缺失提示（#39）**：
  - 候选对象新增 `missing_sections: list[str]`（取值 `'title' | 'preconditions' | 'description' | 'constraints'`）；
  - `title` 或 `description` 缺失 → `readiness_state = 'blocked'`（阻断入库）；
  - `preconditions` 或 `constraints` 为空 → 写入 `missing_sections` 并归为 `readiness_state = 'ready_with_pending'`（允许带待确认标记入库，不阻断）；两节中明确填写 `无`（或 `无。`）视为已确认，不计入缺失；
  - 每次保存候选后动态重算 `missing_sections` 与 `readiness_state`，保留人工记录的 `pending_items`。

### 1.3 导入发布后端强复核（#36）
- `POST /api/v1/prd/imports/{batch_id}/publish` 严格复核所有勾选候选的实时状态：任何 `conflict`、`blocked` 或 `published` 均拒绝提交（返回 `409 PRD_IMPORT_CONFLICT` / `422 PRD_IMPORT_VALIDATION_FAILED` 及 `issues[]`）；仅含待确认事项或缺少前提/约束（`ready_with_pending`）的条目允许入库。

### 1.4 标准需求库手动新建直接发布首版（#38）
- 扩展 `POST /api/v1/prd/requirements` 请求体增加可选 `publish: bool = False`（默认 `False` 兼容旧调用）：
  - `publish=True`：在单一事务内复用发布校验（标题与需求说明必填等），校验通过直接创建需求与已发布 `v1`（`edit_status='published'`, `latest_version_no=1`, `published_by`, `published_at`），项目可立即选配；校验失败整事务回滚（返回 `422`），不产生孤儿草稿，重试不重复建条目；
  - `publish=False`：创建 `v1` 草稿（`edit_status='draft'`），项目不可选配。

---

## 二、前端交互与样式设计（#32 ～ #39）

- **#32（`PrdWorkspace.tsx` + `prd.css`）**：跨需求批量替换弹窗设为 Flex 固定高度容器（`max-height: 85vh; overflow: hidden`），头部、查找替换区与底部操作栏固定，仅中间命中预览列表独立滚动，彻底消除外层嵌套滚动条。
- **#33（`App.tsx`）**：侧边栏「标准需求库」图标由 `Layers` 改为 `ClipboardList`，「标准手册源」保留 `Layers`。
- **#34（`PrdLibrary.tsx`）**：新建标准需求抽屉生成会话级 `staging_<id>` 作为 `uploadScope={{ kind: 'standard', id }}` 传给 `PrdDocumentEditor`，开放「插图」与 `Ctrl+V` 粘贴截图。
- **#38（`PrdLibrary.tsx`）**：新建抽屉头部主按钮升级为 **「保存并发布 v1」**（`publish: true`），次按钮 **「暂存草稿」**（`publish: false`）；校验失败保留输入不重复创建。
- **#35（`PrdImportReview.tsx`）**：引入独立 `mergeMode` 与 `mergeSelectedIds`，进入合并模式从空选择开始、保留原 `selectedIds` 并暂停发布；允许勾选任意未发布碎片（含正文不完整项）；取消恢复原导入勾选；合并成功后从 `selectedIds` 移除失效碎片 ID、保留其余勾选并提示复核合并后的主候选。
- **#36（`PrdImportReview.tsx`）**：普通导入模式下禁用 `conflict`、`blocked`、`published` 行的单行复选框，异常行清晰展示原因且仍可点「编辑」修复；状态变更后自动剔除失效勾选。
- **#37 & #39（`PrdImportReview.tsx`）**：展示 `similar_matches` 完整路径/编号/版本，支持跨模块同名直接新建或显式选择目标；行内与抽屉清晰展示 `missing_sections` 具体缺失小节提示，编辑保存后即时重算。
