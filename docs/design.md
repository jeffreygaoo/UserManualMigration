# V1.2.6 综合体验与能力升级设计方案（Backlog #17 ～ #28）

> **目标**：一次性交付 [BACKLOG.md](../manual-factory-codex/docs/BACKLOG.md) 中新增的全部 12 项待办（#17 ～ #28），全面升级「PRD 编写工作台」「标准需求库」与「Word 导入与审核」的布局、检索、数据治理与批量编辑体验。
> **兼容性与数据库**：**保持 Schema 7 零迁移**，无表结构变更，对存量项目与历史数据 100% 向后兼容。

---

## 一、后端与 API 契约设计（#17、#20、#24、#26、#28）

### 1.1 目录复选框父子级联联动（#17）
- **接口**：`PUT /api/v1/prd/projects/{project_id}/toc/{node_id}`
- **请求扩展**：`TocNodeUpdate` 新增可选字段 `cascade: bool = False`（默认 `False` 兼容旧调用）。
- **行为**：
  - 当 `cascade=True` 且包含 `enabled` 字段时：
    - `enabled=False`：递归将当前节点及所有后代节点置 `enabled=0`；
    - `enabled=True`：递归将当前节点及所有后代节点置 `enabled=1`，并将当前节点的全部祖先节点同步置 `enabled=1`（确保祖先链可导出）；
  - 返回结果除原有字段外附带更新后的完整 `toc` 列表与最新 `draft_revision`。

### 1.2 标准需求库安全删除未引用需求 · 保守版（#20）
- **接口**：`DELETE /api/v1/prd/requirements/{req_id}`（`operationId: prdDeleteRequirement`）
- **权限与开关**：仅管理员 `admin` 可调用（`editor`/`viewer` 返回 `403 FORBIDDEN`）；受 `MF_ENABLE_PRD=1`（403）与 `MF_COMPAT_READONLY=0`（503）保护；不存在返回 `404 NOT_FOUND`。
- **引用保护**：查询 `prd_project_items WHERE source_requirement_id=?` 的不重复项目数；若 `> 0`，返回 `409 PRD_REQUIREMENT_IN_USE`（`该标准需求已被 N 个项目引用，暂不支持物理删除，请改用归档`）。
- **安全清理**：未引用时，收集所有版本正文中引用的 `scope_kind='standard'` 图片资产 ID，事务内删除 `prd_requirements`（级联删 `prd_requirement_versions`），对不再被任何其它需求版本或候选引用的 `standard` 资产删除记录并在事务后清理磁盘文件（遇占用置 `cleanup_pending: True`），写入审计 `prd.requirement.delete`。
- **响应**：`{ deleted: True, id: req_id, removed_versions: int, removed_assets: int, cleanup_pending: bool }`。

### 1.3 导入候选合并优化：前提/约束去重 + 物理移除碎片（#24）
- **接口**：沿用 `POST /api/v1/prd/imports/{batch_id}/candidates/merge`（支持可选 `merged_title`）。
- **去重规则**：
  - `preconditions`、`constraints`：按顶层块精确去重（比较规范化文本/JSON，忽略首尾空白重复块保留首条；若合并后同时包含实质内容块与孤立纯文本「无」块，自动剔除孤立「无」块）；
  - `description`：保持原顺序完整拼接，不做自动去重。
- **物理移除**：事务内直接 `DELETE FROM prd_import_candidates WHERE id=?` 删除被合入的次级候选条目，保留 `prd.import.candidate.merge` 审计日志。

### 1.4 选配入目录移除冗余「需求说明」空层级（#26）
- 修改 `prd_project.py` `_adopt`：默认自动创建目录链由 `(line['name'], ver['module_name'], ver['submodule_name'], '需求说明')` 精简为 `(line['name'], ver['module_name'], ver['submodule_name'])`（自动跳过空层级）。存量项目已生成的目录保持不变。

### 1.5 PRD 工作台跨需求「批量替换」（#28）
- **接口**：
  - `POST /api/v1/prd/projects/{project_id}/replacements/preview`（`operationId: prdProjectReplacementsPreview`）
  - `POST /api/v1/prd/projects/{project_id}/replacements/apply`（`operationId: prdProjectReplacementsApply`）
- **权限**：需项目编辑权限（`require_project_edit`）；受 `MF_ENABLE_PRD=1` 与 `MF_COMPAT_READONLY=0` 保护。
- **请求**：`{ find: str (1..200), replace: str (0..500), case_sensitive: bool = False, item_ids?: list[str], expected_revision?: int }`。
- **安全替换规则**：仅递归遍历三节富文本 JSON 中 `type == 'text'` 的文本节点，严禁修改图片 `prd-asset://`、表格结构或节点属性；替换前校验 `expected_revision`（不匹配返回 `409 REVISION_CONFLICT`），事务内更新命中条目的正文、`revision`、`customized_fields_json`、项目 `draft_revision` 并记审计 `prd.project.replacements.apply`。
- **响应**：
  - `preview`：`{ total_matches, matched_items: [{ item_id, title, match_count, samples: [{ section, before, after }] }], draft_revision }`
  - `apply`：`{ replaced_items, total_replacements, draft_revision }`

---

## 二、前端交互与布局设计（#17 ～ #28）

### 2.1 PRD 编写工作台全面升级（#17、#18、#21、#25、#27、#28）
- **全宽流体 + 视口锁定双栏独立滚动（#21、#25）**：取消工作台外层 `max-width` 居中窄容器限制（`width: 100%; max-width: none;`），工作台按剩余视口高度锁定，左栏目录与右栏编辑区各自独立滚动并配 `6px` 淡灰细滚动条，编辑区头部操作栏与共享格式工具栏固定吸顶。
- **目录栏深层显示优化（#18）**：
  - 操作按钮改为**悬停绝对定位浮层**（带左侧渐变遮罩），仅显示 `+` 与 `···` 更多菜单（菜单内含「上移 / 下移 / 新增子节点 / 删除」），非悬停时不占布局宽度；
  - 左右栏之间新增可拖拽调宽分割线（`240px ~ 520px`，`localStorage` 键 `mf_prd_toc_width` 记忆）；
  - 压缩每层缩进至 `12px`（设深层缩进上限）并配淡灰竖向引导线。
- **目录复选框父子级联与三态（#17）**：目录复选框支持全选/半选/未选三态并带 `title="是否纳入 Word 导出"` Tooltip；切换时调用 `PUT /toc/{node_id}`（传 `cascade: true`）。
- **目录快速检索与状态筛选（#27）**：对标用户手册，目录顶部新增按标题模糊搜索框（命中自动展开祖先路径，清空恢复原折叠态）+ 轻量状态筛选（全部 / 含待确认 / 有新版可升级）。
- **跨需求「批量替换」弹窗（#28）**：工作台顶部新增「批量替换」按钮，弹窗支持输入查找/替换词、区分大小写、先预览命中条目与上下文对比、勾选全部或部分条目执行替换，完成后 `<Toast>` 提示并刷新当前条目。

### 2.2 标准需求库交互与安全删除升级（#19、#20）
- **全高紧凑列表 + 统一右侧宽抽屉（#19）**：移除页面底部堆叠详情表单与居中窄弹窗；点击任意列表条目或「新增标准子功能」均滑出右侧宽抽屉（默认 60%～65% 屏宽，支持 `Esc`/遮罩关闭与未保存草稿拦截）；抽屉吸顶头部提供 **「全屏 / 退出全屏」** 切换、「上一条 / 下一条」连续切换及版本/编辑/发布操作；抽屉正文区复用吸顶共享工具栏与一体化三节文档流。
- **管理员安全删除按钮（#20）**：仅管理员可见，点击弹出 `useDialog().confirm(...)` 二次确认，调用 `DELETE /prd/requirements/{req_id}`；若返回 `409 PRD_REQUIREMENT_IN_USE` 展示明确引导归档提示，成功则 `<Toast>` 提示并关闭抽屉刷新列表。

### 2.3 Word 导入与审核体验收尾（#22、#23、#24、#25）
- **全宽布局与消除底部留白（#22、#25）**：导入审核页取消 `max-width` 限制，左右双栏卡片采用纵向 Flex 容器，内部滚动列表（`.prd-outline-list`、`.prd-cand-list`）以 `flex: 1; min-height: 0` 撑满剩余高度。
- **「可直接导入 / 需处理」筛选与「全选可导入」（#23）**：筛选栏新增「可直接导入 (N)」与「需处理 (M)」胶囊；「全选待发布」收紧为「全选可导入」（仅勾 `ready` + `ready_with_pending`）。
- **合并确认与自动定位（#24）**：点击「合并所选」弹出轻量确认弹窗（展示合并目标标题、可微调标题、提示其余 N-1 条碎片将被移除），合并成功后 `<Toast>` 提示并自动高亮滚动到合并后的主候选。
