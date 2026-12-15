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
