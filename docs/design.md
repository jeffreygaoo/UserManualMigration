# PRD「AI 拆分与补写」功能技术设计方案

> 版本：V1.1.1（基于 V1.1.0 需求规格说明书模块增量扩展）  
> 状态：待确认（阶段一方案设计）  
> 目标目录：前端 `manual-factory-codex/frontend`，后端 `manual-factory-codex/manual_factory`，测试 `manual-factory-codex/tests`

---

## 一、背景与需求目标

在 V1.1.0 需求规格说明书工作区中，用户已可通过本地 DOCX 导入沉淀标准需求、在标准需求库维护版本、并在项目工作台中选配和编写三段式需求（前提条件、需求说明、约束及异常管理）。

但在真实业务（如超算历史 PRD、智算补充稿导入及跨产品线定制）中仍存在两大高频痛点：
1. **大段候选拆分耗时长**：历史文档中经常出现一个大章节包含多个独立子功能，手工逐一计算块位置并拆分的效率较低。
2. **三段式结构补齐繁琐**：历史文档常缺失「前提条件」或「约束及异常管理」，或仅有简略功能点描述，编写人需要反复补全标准三节内容与待确认事项。

本次需求实现 **AI 拆分** 与 **AI 补写** 两项能力，全面复用平台已有的共享 AI 服务管理（`AIConnections`、并发租约、限流、调用审计），并严格遵循 **「预览确认 → 显式应用」** 原则，确保 AI 绝不静默覆盖正文、绝不破坏受权图片（`prd-asset://`）与合并表格。

---

## 二、需求影响范围分析

### 2.1 受影响的模块与边界

| 层次 | 影响范围 | 变更性质 |
| --- | --- | --- |
| **后端核心（`manual_factory/`）** | 新增 `prd_ai.py`（AI 拆分、AI 补写、Markdown↔Tiptap 转换与资产保护、提示词构建、结果校验） | 新增 |
| **后端路由（`prd_api.py`）** | 挂载 `/prd/ai/...` 与 `/prd/imports/.../ai-split/...`、`/prd/ai/complete` 等接口 | 增量修改 |
| **后端数据库（`prd_schema.py`）** | Schema 3 → 4 增量迁移：新增 `prd_ai_generations` 表（自动热备、不改旧表） | 增量修改 |
| **后端共享 AI（`ai_connections.py`, `service.py`）** | `service._project` / `AIConnections.execute` 与 `preference` 支持 `project_kind='prd'` | 小幅兼容扩展 |
| **前端 PRD 模块（`frontend/src/prd/`）** | 新增 `PrdAiServicePicker.tsx`、`PrdAiSplitModal.tsx`、`PrdAiCompleteDrawer.tsx`；在 `PrdImportReview.tsx`、`PrdLibrary.tsx`、`PrdWorkspace.tsx` 增加入口与预览应用交互；更新 `types.ts`、`prd.css` | 新增 + 增量修改 |
| **原手册功能** | 不改动原 Docusaurus 手册编辑、导出、AI 写作逻辑；仅确保 `service._project` 兼容扩展不影响标准手册与素材项目 | 回归保障 |

### 2.2 重要前提与分支基线说明

- 当前仓库 `codex/prd-v1.1.0` worktree 中存在尚未提交的 V1.1.0 PRD 完整代码，而主工作区位于 `codex/post-v1.0.0`。
- **进入阶段二并行开发前**，需先确认将 `codex/prd-v1.1.0` 现有代码提交为干净基线（或基于该提交切出需求分支 `codex/prd-ai-split-complete`），以确保前后端子 Agent 的独立 Git Worktree 均包含 V1.1.0 PRD 基础代码。

---

## 三、核心业务流程与功能设计

### 3.1 AI 拆分（导入审核阶段）

**适用场景**：`PrdImportReview` 中状态为 `pending` 且正文块数 `>= 2` 的导入候选条目。

**无损块索引拆分机制（核心设计）**：
- 绝不让大模型重写整段富文本（否则极易丢失合并单元格、表内图和 `prd-asset://` 图片引用）。
- 后端将目标候选 `description.content` 的顶层块按索引 `0 .. N-1` 序列化为精简块清单（每块包含序号、节点类型、标题级别/表格行列数/图片标注/前 200 字摘要）。
- 大模型仅输出结构化 JSON 拆分方案：
  ```json
  {
    "segments": [
      {
        "title": "子功能标题 A",
        "module_name": "可选模块名",
        "submodule_name": "可选子模块名",
        "start_block": 0,
        "end_block": 4,
        "reason": "该段落完整描述了图形化桌面创建流程"
      },
      {
        "title": "子功能标题 B",
        "start_block": 5,
        "end_block": 11,
        "reason": "该段落开始描述桌面会话连接与断开管理"
      }
    ]
  }
  ```
- **后端强校验**：
  - `segments` 数量必须 `>= 2` 且 `<= 20`；
  - 区间必须**连续、无重叠、完整覆盖** `[0, N-1]`（`seg[0].start_block == 0`，`seg[i].start_block == seg[i-1].end_block + 1`，`seg[-1].end_block == N-1`）；
  - 任一不合规均返回 `AI_OUTPUT_INVALID`，不修改原候选。
- **两步确认流程**：
  1. **预览（`POST /prd/imports/{batch_id}/candidates/{cand_id}/ai-split/preview`）**：调用 AI 生成拆分方案，保存到 `prd_ai_generations`（`status='previewed'`），返回 `generation_id` 与带块摘要的 `segments`。
  2. **确认应用（`POST /prd/imports/{batch_id}/candidates/{cand_id}/ai-split/apply`）**：前端允许用户微调各段 `title`、`module_name`、`submodule_name` 及 `start_block`/`end_block` 边界，点击「确认拆分」后，后端在单个数据库事务内：
     - 将第 1 段内容写回原候选（`mapping_mode='ai_split'`）；
     - 依次创建第 `2..K` 个新候选（继承 `source_path`、`source_locator`、`preconditions_json`、`constraints_json`、`pending_items_json`、`diagnostics_json`，`mapping_mode='ai_split'`）；
     - 重排批次候选 `position` 使拆出的子条目紧邻原条目之后；
     - 更新 `prd_ai_generations.status = 'applied'` 并写审计日志 `prd.import.candidate.ai_split`。

### 3.2 AI 补写（导入候选 / 标准需求草稿 / 项目需规条目）

**适用场景**：
1. **导入候选（`scope_kind='candidate'`）**：权限同需求库维护者（`admin` / `editor`），候选状态不可为 `published`。
2. **标准需求草稿（`scope_kind='standard_draft'`）**：权限同需求库维护者（`admin` / `editor`），仅允许 `status='draft'` 的版本（已发布版本不可变）。
3. **项目需规条目（`scope_kind='project_item'`）**：权限同项目编写人（项目创建者、`admin` 或 `memberships.access='write'`，且项目未归档）。

**补写模式（`mode`）**：
- `fill_missing`：仅补齐空白或含「待确认/待补充」占位的小节，保持其他小节原样。
- `expand`：在保留原有事实、参数表和图片引用的前提下，细化业务流程、输入输出与异常处理。
- `rewrite`：按用户自定义指令（`instruction`）改写指定小节。

**目标小节（`target_sections`）**：
- 支持多选：`['preconditions', 'description', 'constraints']`（至少选 1 项）。

**结构化输出与资产保护**：
- 后端提取当前条目的标题、模块、三节纯文本（对其中的 `image` 节点生成不可变占位符 `[[PRD_ASSET:pas_xxx]]`，对其中的复杂 `table` 节点生成只读参考摘要或占位符 `[[PRD_TABLE:0]]`），连同产品线/项目上下文（客户名、平台名）一并构造 System + User Prompt。
- Prompt 明确约束：
  - 只输出严格 JSON 对象：`{"preconditions_md": "...", "description_md": "...", "constraints_md": "...", "pending_items": ["..."]}`；
  - 区分通用工程规范与平台专属事实，禁止捏造未提供的菜单路径、端口、默认值；确实缺失的关键信息归入 `pending_items`（最多 5 条）；
  - 必须原样保留输入中出现的所有 `[[PRD_ASSET:...]]` 与 `[[PRD_TABLE:...]]` 占位符，不得新增或篡改。
- 后端校验与转换：
  - 校验密钥泄露（`SECRET_DETECTED`）、JSON 格式与必需键（`AI_OUTPUT_INVALID`）、占位符完整性（`AI_STRUCTURE_CHANGED`）；
  - 通过 `markdown_to_tiptap_doc()` 将各节 Markdown（支持段落、标题、有序/无序列表、代码块、标准 Markdown 表格、粗体/斜体/行内代码）转为 Tiptap JSON，并将占位符还原为原始 `image` / `table` 节点；
  - 全部通过 `prd_richtext.normalize_doc()` 清洗，确保 100% 兼容前端 Tiptap 编辑器与 Word 渲染器。
- **预览与前端采纳（非破坏性）**：
  - `POST /prd/ai/complete` **不直接修改业务表**，仅持久化到 `prd_ai_generations` 并返回：
    - `generation_id`
    - `sections`: `{ preconditions?: RichDoc, description?: RichDoc, constraints?: RichDoc }`
    - `plain_preview`: `{ preconditions?: string, description?: string, constraints?: string }`
    - `original_plain`: 对应原小节纯文本（便于前端展示对照差异）
    - `pending_items`: `string[]`
    - `warnings`: `string[]`（例如提示哪些待确认事项需人工核对）
    - `usage`: `{ input_tokens, output_tokens, duration_ms, model, service_name }`
  - 用户在前端抽屉中可逐节勾选采纳，点击「采纳到编辑器」后更新编辑器状态，并上报 `POST /prd/ai/generations/{generation_id}/feedback`（`status='applied' | 'discarded'`）；实际落库仍由用户点击原有「保存」按钮触发（项目条目继续走 `expected_revision` 乐观锁）。

---

## 四、数据库结构设计（Schema 3 → 4）

遵循 `prd_schema.py` 增量原则：从 Schema 3 升级到 Schema 4 时，若存储目录存在旧库，自动热备 `before-prd-ai-schema-<uuid>.sqlite3` 后执行 `CREATE TABLE IF NOT EXISTS`，不修改任何历史表。

### 新增表：`prd_ai_generations`

```sql
CREATE TABLE IF NOT EXISTS prd_ai_generations(
    id TEXT PRIMARY KEY,                              -- 前缀 pai_<32hex>
    kind TEXT NOT NULL CHECK(kind IN ('split','complete')),
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('candidate','standard_draft','project_item')),
    scope_id TEXT NOT NULL,                           -- cand_id / version_id / item_id
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    batch_id TEXT REFERENCES prd_import_batches(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    service_name TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT '',                    -- split / fill_missing / expand / rewrite
    instruction TEXT NOT NULL DEFAULT '',
    input_summary_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL CHECK(status IN ('previewed','applied','discarded','failed')) DEFAULT 'previewed',
    error_code TEXT,
    error_message TEXT,
    applied_by TEXT,
    applied_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prd_ai_gen_scope ON prd_ai_generations(scope_kind, scope_id, created_at);
CREATE INDEX IF NOT EXISTS prd_ai_gen_actor ON prd_ai_generations(actor_id, created_at);
```

### 共享 AI 兼容改动

- `service._project(con, project_id, actor, write=False, allow_material=False, allow_prd=False)`：当 `allow_prd=True` 时允许 `project_kind='prd'`。
- `AIConnections.execute(..., allow_prd=False)` 与 `AIConnections.preference(..., allow_prd=False)` 透传该标志，使 PRD 项目可直接复用平台共享 AI 服务、并发租约、限流及 `ai_call_records` 调用记录。

---

## 五、API 接口设计概要

完整 OpenAPI 3.1 协议见 [openapi.yaml](file:///D:/Codex/UserManual/docs/openapi.yaml)。接口一览：

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| `GET` | `/prd/ai/services` | 登录用户 | 返回当前用户可用于 PRD AI 的已启用共享 AI 服务与模型列表（复用 `ai_connections`） |
| `POST` | `/prd/imports/{batch_id}/candidates/{cand_id}/ai-split/preview` | `admin` / `editor` | 调用 AI 分析候选正文块结构，生成拆分预览方案 |
| `POST` | `/prd/imports/{batch_id}/candidates/{cand_id}/ai-split/apply` | `admin` / `editor` | 按用户确认/微调后的分段方案，原子执行多段无损拆分 |
| `POST` | `/prd/ai/complete` | 按 `scope_kind` 校验 | 对导入候选 / 标准需求草稿 / 项目需规条目执行 AI 补写，返回结构化预览 |
| `POST` | `/prd/ai/generations/{generation_id}/feedback` | 生成发起人或 `admin` | 标记某次 AI 生成记录为 `applied` 或 `discarded` |
| `GET` | `/prd/ai/generations` | 按 `scope_kind` 校验 | 查询指定候选/草稿/项目条目最近的 AI 拆分或补写记录 |

**错误码约定**（复用现有 `FactoryError` 结构 `{"code": "...", "message": "..."}`）：
- `AI_SELECTION_REQUIRED`（400）：未选择共享 AI 服务或模型
- `AI_SERVICE_UNAVAILABLE` / `AI_MODEL_UNAVAILABLE`（400）：服务停用或模型不可用
- `AI_BUSY`（429）：用户或平台并发租约已满
- `AI_RATE_LIMIT`（429）：触发每分钟频控
- `AI_TIMEOUT` / `AI_NETWORK` / `AI_PROVIDER_ERROR`（502/504）：模型服务异常
- `AI_OUTPUT_INVALID` / `AI_STRUCTURE_CHANGED`（422）：模型输出不满足 JSON 结构、块覆盖或占位符保护校验
- `PRD_CANDIDATE_PUBLISHED` / `PRD_VERSION_IMMUTABLE`（409）：目标已发布不可修改
- `PRD_AI_SPLIT_STALE`（409）：预览后原候选正文块已发生变化，需重新预览

---

## 六、前端技术方案（`manual-factory-codex/frontend/src/prd/`）

### 6.1 新增组件
1. **`PrdAiServicePicker.tsx`**：
   - 加载 `GET /prd/ai/services`，支持选择共享 AI 服务与模型，记住当前会话/本地上次选择（`localStorage` key `mf_prd_ai_selection`）。
   - 若无可用共享 AI 服务，显示清晰提示引导管理员前往「AI 服务设置」配置。
2. **`PrdAiSplitModal.tsx`**：
   - 在 `PrdImportReview.tsx` 中现有「手工拆分」旁新增「AI 智能拆分」按钮。
   - 弹窗内包含：AI 服务选择 + 可选拆分提示词 → 点击「生成拆分方案」→ 展示建议分段卡片（每段可编辑标题、模块/子模块、调整起止块号、查看块摘要与拆分理由）→ 点击「确认应用拆分」调用 `/ai-split/apply` 并刷新候选列表。
3. **`PrdAiCompleteDrawer.tsx`**：
   - 通用右侧抽屉/弹窗组件，支持 `scopeKind: 'candidate' | 'standard_draft' | 'project_item'`。
   - 配置区：AI 服务/模型选择、补写模式（`仅补缺失` / `扩写细化` / `按指令改写`）、目标小节复选框（前提条件 / 需求说明 / 约束及异常管理）、自定义补充指令。
   - 预览区：分节展示「原内容 vs AI 建议」对比、待确认事项列表与警告提示，支持逐节勾选「采纳到编辑器」或「丢弃」。

### 6.2 现有页面集成点
- **`PrdImportReview.tsx`**：候选操作栏增加「AI 智能拆分」与「AI 补写」入口；采纳补写结果后填入 `editPre` / `editDesc` / `editCons` / `editPending`（不自动保存，提示用户检查后点击保存）。
- **`PrdLibrary.tsx`**：标准需求详情页在 `activeVer.status === 'draft'` 且 `canMaintain` 时显示「AI 补写」按钮；已发布版本不显示/禁用。
- **`PrdWorkspace.tsx`**：项目需求条目编辑器工具栏增加「AI 补写」按钮（仅具备写权限时可用）；采纳后填入 `edPre` / `edDesc` / `edCons` / `edPending`，由用户点击原有「保存」按钮携带 `expected_revision` 提交。

### 6.3 前端 Mock 与独立开发约定
- 前端在独立 Worktree 开发时，可基于 [openapi.yaml](file:///D:/Codex/UserManual/docs/openapi.yaml) 编写 Vitest Mock 测试，不依赖后端真实模型调用即可完成全量交互与状态机单测。

---

## 七、安全、权限与回归保障

1. **权限严格隔离**：
   - `candidate` / `standard_draft` 严格要求 `admin` / `editor`（`viewer` 返回 403）；
   - `project_item` 严格要求项目写权限（只读成员和非成员返回 403/404）；
   - 跨项目/跨批次越权访问 `generation_id` 返回 404/403。
2. **密钥与内容安全**：
   - 严禁在 Prompt、日志、错误消息或前端响应中暴露 API Key；
   - 复用 `ai_provider.complete` 的超时（120s）、响应体上限（1 MiB）与 `SECRET_DETECTED` 检查。
3. **功能开关兼容**：
   - 当 `MF_ENABLE_PRD=0` 时，`/prd/ai/*` 路由随 `/prd/*` 一并关闭，不影响原有手册功能。
4. **回归范围**：
   - 新增后端单元测试 `tests/test_prd_ai.py`（通过 monkeypatch 模拟大模型响应，覆盖成功、边界校验、占位符保护、并发冲突、权限隔离、Schema 3→4 迁移）；
   - 新增前端 Vitest 测试覆盖 `PrdAiSplitModal`、`PrdAiCompleteDrawer` 及三个页面的入口集成；
   - 跑通现有 `test_prd_*.py` 及手册核心回归测试。
