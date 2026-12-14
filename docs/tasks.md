# V1.2.4 全站 UI / UX 交互优化任务清单（UX-01 ~ UX-10）

> 依赖设计文档：[docs/design.md](design.md)  
> 范围：纯前端改造（`manual-factory-codex/frontend/`），无后端 API 或数据库 Schema 变更

---

## 一、前端第一波：基础组件、全局导航与项目列表（Antigravity 子 Agent，独立 Worktree）

> 仅修改 `manual-factory-codex/frontend/`

- [ ] **UX-04**：`ui.tsx` 的 `Modal` 增加 `Escape` 键关闭（受 `closeDisabled` 约束、嵌套弹窗仅关顶层）与基础焦点管理（打开聚焦、关闭恢复）。
- [ ] **UX-10**：`ui.tsx` 的 `Field` 自动识别 `required` 显示 `*`；新增 `PasswordInput` 支持显隐切换并应用于登录页（`App.tsx`）和改密页（`Account.tsx`）；`Account.tsx` 新密码补 `hint="10～256 个字符"`。
- [ ] **UX-09**：新增 `roles.ts` 统一 `ROLE_LABELS`（「管理员 / 内容编辑 / 只读用户」），同步 `App.tsx` 与 `Users.tsx`。
- [ ] **UX-07**：`App.tsx` 侧边栏分为「内容工作台」与「系统与账户」两组，配置独立语义图标（`GitBranch`、`Sparkles`、`Users`、`UserCog`）。
- [ ] **UX-05 & UX-08**：`Projects.tsx` 单基线自动预选、基线清单加载态、关闭重置表单与排除项、弹窗错误与列表页隔离；新增状态筛选（全部 / 进行中 / 已归档）与排序切换。
- [ ] **UX-06**：在 `ui.tsx` 封装 `DialogProvider`（`ConfirmDialog` / `PromptDialog`）与 `ToastProvider`（`Toast`），替换全站所有 `window.confirm` 与 `window.prompt`（包括「修改文章地址」带 `/` 校验弹窗），实现全站生产代码零 `window.confirm` / `window.prompt`。

---

## 二、前端第二波：轻量 Hash 路由、编辑器顶部收口与「检查与导出」闭环（Antigravity 子 Agent，独立 Worktree）

> 基于第一波提交，仅修改 `manual-factory-codex/frontend/`

- [ ] **UX-01**：新增 `router.ts` 实现轻量 Hash 路由，在 `App.tsx`、`ProjectHub.tsx`、`Editor.tsx` 同步页面、项目、工作区页签与章节 ID；支持刷新自动恢复、浏览器前进/后退及未保存修改拦截。
- [ ] **UX-02**：重构 `Editor.tsx` 顶部 `.heading-actions` 为 4 组结构化入口（`AI 写作 ▾`、`内容工具 ▾`、`项目设置 ▾`、`检查与导出` 主按钮 + `帮助`），1280px 及以上单行无换行。
- [ ] **UX-03**：将 `DeliveryPanel.tsx` 整合进 `Exports.tsx`（「检查与导出」弹窗双 Tab），移除编辑器内联条；用标准 `Button`/`Field`/`Badge` 替换原生控件；移除 `JSON.stringify(report.summary)` 改为阻断/警告/提示徽章；保存交付信息给出成功反馈。
- [ ] **测试与构建**：新增 `uxOptimization.test.tsx`，更新受影响的既有单测，确保全量 `npm.cmd test` 与 `npm.cmd run build` 零错误通过。

---

## 三、独立验收与本地环境刷新（阶段三 & 四）

- [ ] **QA-1 独立 Codex QA 验收**：全量前端单测与构建、静态检查零 `window.confirm`/`window.prompt`、检查 10 项 UX 验收标准及响应式/键盘无障碍走查。
- [ ] **REL-1 刷新本机 `http://127.0.0.1:8000` 前端构建产物并输出交付报告**（不触碰服务端和 `main`）。
