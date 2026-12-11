# PRD「AI 拆分与补写」多 Agent 任务拆分清单

> 依赖设计文档：[docs/design.md](design.md)  
> 依赖接口协议：[docs/openapi.yaml](openapi.yaml)  
> 约束：进入阶段二前需确认需求基线分支（包含 V1.1.0 PRD 代码）；后端 Agent 仅修改后端目录，前端 Agent 仅修改前端目录；所有子 Agent 均在独立 Git Worktree 开发并提交。

---

## 一、前置准备（技术负责人 / 编排者）

- [ ] **P0-1 基线分支确认**：确认将 `codex/prd-v1.1.0` 当前未提交代码整理提交为基线，并基于该基线创建本次需求集成分支（如 `codex/prd-ai-split-complete`），同步纳入已确认的 `docs/design.md`、`docs/openapi.yaml`、`docs/tasks.md`。
- [ ] **P0-2 Provider 与委派能力检查**：调用 `orchestrator_capabilities` 确认 Antigravity（前端）与 Codex（后端、测试）可用。

---

## 二、后端开发任务（委派给 Codex 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`  
> **禁止修改目录**：`manual-factory-codex/frontend/`

- [ ] **BE-1 数据库增量迁移（Schema 3 → 4）**
  - 在 `manual_factory/prd_schema.py` 新增 `prd_ai_generations` 表及索引。
  - 升级逻辑遵循幂等与自动热备原则（`before-prd-ai-schema-<uuid>.sqlite3`），不改动旧表结构。
- [ ] **BE-2 共享 AI 兼容 PRD 项目**
  - 在 `manual_factory/service.py` 的 `_project` 增加 `allow_prd: bool = False` 支持 `project_kind='prd'`。
  - 在 `manual_factory/ai_connections.py` 的 `execute` / `preference` 透传 `allow_prd`，确保 PRD 调用自动纳入 `ai_leases` 并发租约、每分钟限流及 `ai_call_records` 统计。
- [ ] **BE-3 实现 `manual_factory/prd_ai.py` 核心服务**
  - `list_ai_services(actor)`：返回当前用户可用的共享 AI 服务与模型列表。
  - `preview_ai_split(actor, batch_id, cand_id, ...)`：提取顶层块摘要与 `blocks_sha256`，构造 Prompt 调用 `ai_provider.complete`，严格校验 `segments` 连续完整覆盖 `[0, N-1]`、数量 `2..20`、无密钥泄露，落库 `prd_ai_generations`。
  - `apply_ai_split(actor, batch_id, cand_id, ...)`：校验 `generation_id` 与 `blocks_sha256`（变更则返回 409 `PRD_AI_SPLIT_STALE`），在单事务内完成原候选截断 + 新候选批量创建 + `position` 重排 + 审计日志。
  - `complete_requirement(actor, ...)`：支持 `candidate` / `standard_draft` / `project_item` 三种 scope 鉴权与状态校验（拒绝已发布候选/版本、归档项目）；实现 `[[PRD_ASSET:...]]` 与 `[[PRD_TABLE:...]]` 占位符保护；实现 `markdown_to_tiptap_doc()` 转换并经 `normalize_doc()` 清洗；落库 `prd_ai_generations` 并返回结构化预览与纯文本对照。
  - `record_feedback(actor, generation_id, status)` 与 `list_generations(actor, scope_kind, scope_id, limit)`。
- [ ] **BE-4 挂载 API 路由（`manual_factory/prd_api.py`）**
  - 按 `docs/openapi.yaml` 严格实现 6 个接口及 Pydantic `StrictModel` 请求校验与错误码映射。
- [ ] **BE-5 后端单元测试（`tests/test_prd_ai.py`）**
  - 通过 mock/monkeypatch 模拟模型输出，覆盖：AI 拆分预览与应用（含表格/图片无损保留）、非法区间/过期哈希 409/422 拦截、三种 scope 的 AI 补写（`fill_missing`/`expand`/`rewrite`）、资产占位符破坏拦截、密钥泄露拦截、RBAC 与跨项目隔离、Schema 3→4 迁移与幂等重启。
  - 运行 `python -m unittest tests/test_prd_ai.py tests/test_prd_workflow.py tests/test_prd_migration_and_flags.py` 全部通过。
- [ ] **BE-6 提交并交付报告**
  - 在独立 Worktree 提交代码，返回分支名、Commit ID、变更清单、测试结果与未解决问题。

---

## 三、前端开发任务（委派给 Antigravity 子 Agent，独立 Worktree）

> **允许修改目录**：`manual-factory-codex/frontend/`  
> **禁止修改目录**：`manual-factory-codex/manual_factory/`、`manual-factory-codex/tests/`

- [ ] **FE-1 类型定义与样式（`frontend/src/prd/types.ts`, `prd.css`）**
  - 按 `docs/openapi.yaml` 新增 `PrdAiServiceItem`、`AiSplitSegment`、`AiSplitPreviewResponse`、`AiSplitApplyResponse`、`AiCompleteRequest`、`AiCompleteResponse`、`PrdAiGenerationSummary` 等 TypeScript 类型。
  - 补充 AI 弹窗、补写抽屉、左右对照差异预览及分段编辑卡片的样式。
- [ ] **FE-2 共享 AI 服务选择器组件（`frontend/src/prd/PrdAiServicePicker.tsx`）**
  - 调用 `GET /prd/ai/services`，支持选择共享服务与模型，自动记忆最近选择（`localStorage`），无可用服务时给出清晰引导。
- [ ] **FE-3 AI 智能拆分弹窗（`frontend/src/prd/PrdAiSplitModal.tsx`）**
  - 支持输入可选拆分指令、发起 `POST .../ai-split/preview`、展示分段卡片（可修改各段标题、模块/子模块、调整起止块号、查看块摘要与拆分理由），校验区间合法性后提交 `POST .../ai-split/apply`。
- [ ] **FE-4 AI 补写抽屉组件（`frontend/src/prd/PrdAiCompleteDrawer.tsx`）**
  - 支持 `candidate` / `standard_draft` / `project_item` 三种场景。
  - 支持选择模式（仅补缺失 / 扩写细化 / 按指令改写）、目标小节多选、补充指令输入；展示「原内容 vs AI 建议」分节对比、待确认事项与警告；支持逐节勾选采纳到编辑器或丢弃（上报 `/feedback`）。
- [ ] **FE-5 集成到三个 PRD 页面**
  - `PrdImportReview.tsx`：在 pending 候选区集成「AI 智能拆分」（块数 `>= 2` 可用）与「AI 补写」入口。
  - `PrdLibrary.tsx`：在 `activeVer.status === 'draft'` 且具备维护权限时集成「AI 补写」入口。
  - `PrdWorkspace.tsx`：在项目需规条目编辑区（具写权限时）集成「AI 补写」入口，采纳后不自动提交，保留原有乐观锁保存流程。
- [ ] **FE-6 前端单元测试与构建**
  - 新增 `frontend/src/prd/prdAi.test.tsx`，基于 Mock API 覆盖服务选择器、AI 拆分预览/微调/应用、AI 补写多小节采纳与错误提示。
  - 运行 `npm test` 与 `npm run build` 全部通过。
- [ ] **FE-7 提交并交付报告**
  - 在独立 Worktree 提交代码，返回分支名、Commit ID、变更清单、测试结果与未解决问题。

---

## 四、集成与独立测试验收（阶段三）

- [ ] **INT-1 代码审查与集成（编排者）**
  - 检查前后端子 Agent 的 Diff、目录边界与 OpenAPI 契约一致性，将双方提交集成到需求分支 `codex/prd-ai-split-complete`。
- [ ] **QA-1 独立测试与联调验收（委派给独立 Codex 测试 Agent）**
  - 执行全量后端 PRD 测试 + 原手册回归测试（`python -m unittest discover -s tests`）。
  - 执行前端 `npm test` 与 `npm run build`。
  - 启动本地前后端联调验证：Mock/真实 AI 端到端走通「导入候选 AI 拆分 → 标准草稿 AI 补写 → 项目条目 AI 补写 → 乐观锁保存 → 冻结导出 Word 校验图片与表格无损」。
  - 输出测试验收报告与缺陷清单；若发现问题，分发给对应开发 Agent 修复并回归。

---

## 五、交付（阶段四）

- [ ] **REL-1 交付总结**
  - 输出需求实现情况、代码变更清单、测试结果、遗留问题和部署/回退说明（不自动修改 `main` 分支，不执行生产部署）。
