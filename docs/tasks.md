# V1.2.2 「Word 导入与审核」体验升级（Backlog #8–#9）任务清单

> 依赖设计文档：[docs/design.md](design.md)  
> 范围：纯前端改造（无后端或 DB 变更）

---

## 一、前端开发任务（委派给 Antigravity 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/frontend/`  
> **禁止修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`、`docs/`

- [ ] **FE-1 工具栏两行分组与排队加载态（Backlog #8：`PrdImportReview.tsx`, `prd.css`）**
  - 顶部工具栏分为「上传新文档」与「当前批次」两行，所有 `<label>` 与按钮禁止折行，批次下拉框自适应撑满、操作按钮同行右对齐。
  - `queued` / `running` 状态右侧展示明确解析加载态替代空态文案；双栏卡片 `align-items: stretch` 保持等高对齐。
- [ ] **FE-2 全高紧凑候选列表 + 右侧宽抽屉按需编辑（Backlog #9：`PrdImportReview.tsx`, `prd.css`）**
  - 右栏移除底部常驻大表单，改为全高紧凑候选列表，行内提供复选框、标题/路径、状态与待确认徽标及快捷操作（`编辑` / `AI 拆分` / `忽略`/`恢复`）。
  - 点击「编辑」滑出右侧宽抽屉（55%–65% 屏宽），吸顶头部含当前条目标题与序号、「上一条 / 下一条」「保存修改」「保存并下一条」「AI 补写」「AI 智能拆分」，保留未保存草稿保护。
- [ ] **FE-3 前端单元测试、构建与提交**
  - 同步更新受布局变更影响的既有测试（`prdAi.test.tsx`、`prdV12.test.tsx`），新增 `prdImportUx.test.tsx` 覆盖 #8 与 #9 全部交互与边界。
  - 执行 `npm.cmd test` 与 `npm.cmd run build` 全部通过并提交。

---

## 二、集成与独立验收（阶段三 & 四）

- [ ] **INT-1 代码审查与集成（编排者）**：同步 `BACKLOG.md`（#8–#9）并集成前端提交至 `codex/prd-ai-split-complete`。
- [ ] **QA-1 独立 Codex 测试 Agent 验收**：执行全量前端单测、构建及回归复核，确保无 P0/P1 缺陷。
- [ ] **REL-1 重建本地前端构建并刷新本地测试环境（`http://127.0.0.1:8000`）与输出交付报告**。
