# V1.2.3 需求规格导入与标准库编辑流程简化方案

> 需求来源：[V1_1_0_PRD_WORKFLOW_SIMPLIFICATION.md](file:///D:/Codex/UserManual/manual-factory-codex/docs/V1_1_0_PRD_WORKFLOW_SIMPLIFICATION.md)  
> 基线分支：`codex/prd-ai-split-complete`（`2261268`）  
> 目标：将 Word 导入收敛为「上传 Word → 核对候选列表并确认导入」，将标准需求维护收敛为「编辑 → 保存并发布新版」，全面向后兼容既有接口与数据。  
> 状态：待确认（阶段一方案设计）

---

## 一、核心流程改造设计

### 1.1 Word 导入与发布收敛（导入审核页）

#### 五类候选状态判定（后端统一计算 `import_readiness`）
后端在 `GET /api/v1/prd/imports/{batch_id}` 为每条候选补充结构化字段：
- `readiness_state`: `'ready' | 'ready_with_pending' | 'conflict' | 'blocked' | 'published'`
- `default_selected`: `boolean`
- `blocking_reasons`: `string[]`（仅 `blocked` 时非空，例如「关键正文（需求说明）缺失，请补齐后再发布」）
- `published_req_code`: `string | null`、`published_version_no`: `int | null`（已发布条目展示用）

判定规则：
| 候选情况 | `readiness_state` | `default_selected` | 处理行为 |
| --- | --- | --- | --- |
| 解析正常且无冲突 | `ready` | `true` | 批量入库并发布首版 |
| 结构完整，部分内容待确认（有 `pending_items` / 正文待确认标记 / `implementation_status='pending_confirmation'`） | `ready_with_pending` | `true` | 带「待确认」标记发布，供项目选用（项目正式版继续阻断直至解决） |
| 检测到重名冲突（存在 `matched_requirement` 且未显式确认 `target_req_id`） | `conflict` | `false` | 抽屉中展示现有条目与当前版本，默认推荐「更新为新版本」（确认目标后变为可勾选），也可改名后新建 |
| 关键正文解析失败或缺失（`description` 无实质文本/表格/图片） | `blocked` | `false` | 列表与抽屉展示阻断原因及原文位置，补齐保存后才可勾选发布 |
| 已从本批次发布（`status='published'`） | `published` | `false` | 禁用勾选，显示对应标准条目编号与版本，防止重复发布 |

#### 交互与主操作收敛
- 主页面保持全高候选列表 + 右侧宽抽屉（复用 V1.2.2 抽屉架构），在抽屉内增加**原文对照区块**（展示该候选对应原文章节路径与大纲正文摘要），关闭抽屉后保留列表勾选状态与滚动位置。
- 顶部主按钮统一为 **「确认导入并发布」**，按钮旁实时显示 **「新建 X · 更新 Y · 跳过 Z」**。
- **移除**「存为标准草稿」按钮与「审核状态（`pending`/`ignored`）下拉框」；未勾选仅表示本次跳过，候选保留在批次中可继续处理。
- **入库去向（更新已有需求选择器）仅在检测到重名冲突或已绑定 `target_req_id` 时在抽屉中展示**。

#### 提交强校验、并发目标变更检测与幂等防重
- 扩展 `POST /api/v1/prd/imports/{batch_id}/publish`（100% 兼容原有入参）：
  - 新增可选 `idempotency_key: str | None`（64 字符内）：写入轻量表 `prd_import_publish_receipts`，重复点击或网络重试同一次提交直接返回原成功结果，**绝不重复创建标准条目或新版本**。
  - 新增可选 `expected_targets: dict[str, { target_req_id, expected_version_no }]`：
    - 校验期间若关键正文缺失 → 返回 `422 PRD_IMPORT_VALIDATION_FAILED`，在 `error.details.issues` 返回精确 `candidate_id` 与原因；
    - 若未确认 `target_req_id` 但存在重名冲突 → 返回 `409 PRD_IMPORT_CONFLICT`，返回受影响的 `candidate_id` 与冲突目标条目；
    - 若指定了 `target_req_id` 且目标标准需求的 `latest_version_no` 与 `expected_version_no` 不一致 → 返回 `409 PRD_IMPORT_TARGET_CHANGED`，返回受影响的 `candidate_id`、期望版本与当前最新版本；
    - 前端收到上述 409/422 后，**保留用户当前勾选**，高亮并定位到首个受影响条目供重新确认。

---

### 1.2 标准需求库编辑收敛（「编辑 → 保存并发布新版」）

#### 后端原子接口（保留旧接口向后兼容）
1. **`POST /api/v1/prd/requirements/{req_id}/save-and-publish`**：
   - 入参：`expected_latest_version_no: int`、可选 `draft_version_id: str | None` + 全量需求字段（`title`, `module_name`, `submodule_name`, `preconditions`, `description`, `constraints`, `applicable_versions`, `dependencies`, `pending_items`, `implementation_status`）。
   - 单事务执行：
     - 校验 `req.latest_version_no == expected_latest_version_no`，若已被他人发布新版则返回 `409 PRD_VERSION_CONFLICT`（带 `latest_version_no`、`latest_version_id`、`published_by`、`published_at`），不覆盖数据；
     - 若存在暂存草稿（`status='draft'`）则就地更新并发布为新不可变版本（版本号调整为 `latest_version_no + 1`），否则直接新建并发布 `v(latest_version_no + 1)`；
     - 更新 `prd_requirements` 指向新版本，旧已发布版本严格保持只读，旧项目仍引用采用时固定的版本。
2. **`PUT /api/v1/prd/requirements/{req_id}/draft`**（暂存草稿）：
   - 入参同上（含 `expected_latest_version_no`）。
   - 若已有草稿则更新之，否则基于当前发布版新建一条 `status='draft'` 暂存草稿；用于中途退出后下次点「编辑」自动恢复继续编辑。

#### 前端 `PrdLibrary.tsx` 交互改造
- 打开已发布条目默认只读浏览，顶部提供单一入口 **「编辑」**（若有未发布暂存草稿则显示「有暂存草稿」徽标，点击「编辑」自动载入该草稿继续编辑，否则以当前发布版作为初始表单）。
- 编辑态操作栏：
  - 主按钮：**「保存并发布新版（v{latest_version_no + 1}）」**，一次点击完成保存与发布，成功后切换展示新发布版本；
  - 次按钮：**「暂存草稿」**，保存草稿不发布，退出后下次点「编辑」可继续；
  - 遇到 `409 PRD_VERSION_CONFLICT` 时，**保留当前表单全部输入**，展示明确版本冲突提示条，允许用户查看最新已发布版本后再决定如何发布。
- 已发布历史版本保持只读；编辑态继续支持「AI 补写」。

---

### 1.3 数据库增量迁移（Schema 6 → 7）
- 新增 `prd_import_publish_receipts` 表：
  ```sql
  CREATE TABLE IF NOT EXISTS prd_import_publish_receipts(
      idempotency_key TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL REFERENCES prd_import_batches(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS prd_publish_receipts_batch ON prd_import_publish_receipts(batch_id, created_at);
  ```
- 首次从 `< 7` 升级至 Schema 7 时自动生成 `before-prd-workflow-schema-<uuid>.sqlite3` 热备，不修改任何旧表。
- 更新 `database.py`（`SCHEMA_VERSION = 7`）、`deployment.py` 及 [PROJECT_DECOUPLE_UPGRADE_GUIDE.md](file:///C:/Users/leinao/.t3/worktrees/UserManual/codex-prd-ai-split-comp-526a740f753eeea2/manual-factory-codex/docs/PROJECT_DECOUPLE_UPGRADE_GUIDE.md) 变更记录。

---

### 1.4 待确认事项与项目交付回归核验
- 确认带待确认事项或 `implementation_status='pending_confirmation'` 的标准需求发布后：
  - 在标准需求库与项目三态树选配中清晰可见；
  - 可纳入项目并生成草稿 Word；
  - 正式 Word 交付校验准确阻断并定位到具体条目；
  - 解决待确认事项后可顺利正式交付，历史文件 SHA-256 保持不变。
