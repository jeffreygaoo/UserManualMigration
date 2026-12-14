# V1.2.4 全站 UI / UX 交互优化方案（UX-01 ~ UX-10）

> 需求来源：[UX_OPTIMIZATION_TODO.md](file:///D:/Codex/UserManual/docs/UX_OPTIMIZATION_TODO.md)  
> 影响范围：纯前端 UI/UX 改造（`manual-factory-codex/frontend/src/`），**不涉及后端 API 或数据库 Schema 变更**  
> 基线分支：`codex/prd-ai-split-complete`（`4ae612e`）  
> 状态：待确认（阶段一方案设计）

---

## 一、总体架构与分波次实施策略

为避免多文件并发冲突并保证现有 183 条前端单测平滑演进，按依赖关系分为**两个前端开发波次**（均在独立 Worktree 开发并由独立 Codex QA Agent 验收）：

### 第一波：全局基础组件、导航与项目列表（UX-04, UX-05, UX-07, UX-08, UX-09, UX-10, UX-06 基础层）
1. **UX-04 `Modal` 键盘与焦点管理（`ui.tsx`）**
   - 监听 `keydown` `Escape` 关闭弹窗（仅当 `!closeDisabled` 时生效，支持嵌套弹窗仅关闭最顶层）。
   - 打开时保存触发元素并自动将焦点移入弹窗容器/首个可聚焦控件，关闭时恢复焦点至原触发元素。
2. **UX-06 统一 `ConfirmDialog`、`PromptDialog` 与 `Toast` 通知体系（`ui.tsx`, `style.css`）**
   - 封装命令式/声明式统一对话框上下文 `DialogProvider`（提供 `confirm(options) => Promise<boolean>`、`prompt(options) => Promise<string | null>`，支持自定义校验函数如 `validate`）与 `ToastProvider`（提供 `toast(message, tone?)`，支持自动消失、手动关闭及 `role="status"` 无障碍兼容）。
   - 同时保留导出 `ConfirmDialog` / `PromptDialog` / `Toast` 组件供独立单元测试使用。
   - **全站替换所有 `window.confirm` 与 `window.prompt`**（覆盖 `App.tsx`、`Editor.tsx`、`Projects.tsx`、`ProjectHub.tsx`、`BatchReplace.tsx`、`RichEditor.tsx`、`TableToolbar.tsx`、`MaterialProjects.tsx`、`MaterialProjectSources.tsx`、`MaterialWorkspace.tsx`、`PrdDictionary.tsx`、`PrdImportReview.tsx`、`PrdLibrary.tsx`、`PrdWorkspace.tsx`），实现全站零 `window.confirm` / `window.prompt` 调用；特别是「修改文章地址」改用带 `/` 开头实时校验的 `PromptDialog`。
3. **UX-07 侧边栏分组与图标语义化（`App.tsx`, `style.css`）**
   - 侧边栏分为 **「内容工作台」**（项目管理、标准需求库、标准手册源、Word 模板、素材相关）与 **「系统与账户」**（字典管理、Git 服务配置、AI 服务管理、用户管理、账户设置、使用帮助）两组。
   - 图标独立语义化：Git 服务配置 → `GitBranch`、AI 服务管理 → `Sparkles`、用户管理 → `Users`、账户设置 → `UserCog`（不再共用 `ShieldCheck`）。
4. **UX-09 全站角色术语统一（新增 `roles.ts`，更新 `App.tsx`, `Users.tsx`）**
   - 抽离共享常量 `ROLE_LABELS = { admin: '管理员', editor: '内容编辑', viewer: '只读用户' }`，侧边栏左下角与用户管理页完全一致。
5. **UX-10 表单必填标识与密码显隐切换（`ui.tsx`, `Account.tsx`, `App.tsx`）**
   - `Field` 自动检测子控件 `required` 属性并渲染红色 `*` 必填标识（`aria-hidden="true"`）；
   - `Account.tsx` 新密码框补充 `hint="10～256 个字符"`；
   - 新增可复用 `PasswordInput`（带 `Eye` / `EyeOff` 显隐切换按钮），应用于登录页与账户改密页。
6. **UX-05 & UX-08 项目列表与新建弹窗体验升级（`Projects.tsx`）**
   - 仅有 1 个可用标准基线时自动预选；基线清单加载中展示 `<Busy />`；关闭弹窗彻底重置表单与排除项；弹窗内错误状态（`modalError`）与列表页错误状态彻底隔离；
   - 列表工具栏新增状态筛选分段器（`全部 / 进行中 / 已归档`）及排序切换（按最近更新时间降序 / 升序 / 项目名称）。

### 第二波：轻量 URL 路由、编辑器顶部收口与「检查与导出」闭环（UX-01, UX-02, UX-03）
1. **UX-01 轻量 Hash URL 路由同步（新增 `router.ts`，更新 `App.tsx`, `ProjectHub.tsx`, `Editor.tsx`）**
   - 设计简洁无第三方依赖的 Hash 路由协议：
     - `#/projects`（项目管理）
     - `#/projects/:projectId/prd`（项目需求规格）
     - `#/projects/:projectId/manual`（项目用户手册）
     - `#/projects/:projectId/manual/docs/:docId`（项目用户手册指定章节）
     - `#/projects/:projectId/settings`（项目成员与设置）
     - `#/prd-library`、`#/prd-dictionary`、`#/sources`、`#/word-templates`、`#/git-settings`、`#/ai-settings`、`#/users`、`#/account`、`#/help`
   - 刷新任意页面自动恢复原页面、项目、工作区页签与选中章节；监听 `hashchange` 支持浏览器前进/后退；若当前编辑器存在未保存内容，通过统一 `ConfirmDialog` 拦截确认，取消时回退 Hash 保持原页面不丢失。
2. **UX-02 编辑器顶部 13 个平铺按钮收口为 4 组结构化入口（`Editor.tsx`, `style.css`）**
   - 新增轻量化 `DropdownMenu`（点击展开、点击外部或 `Esc` 收起、键盘可达）将 `.heading-actions` 收口为：
     1. `AI 写作 ▾`（AI 新增文章、AI 批量改写、AI 草稿、AI 设置）
     2. `内容工具 ▾`（批量替换、外部链接、图片资源、正文高清图片开关）
     3. `项目设置 ▾`（平台配置、Word 模板、保存为标准手册源）
     4. `检查与导出`（唯一主按钮）+ `帮助` 图标按钮
   - 1280px 及以上屏幕顶部单行无换行，视觉焦点清晰。
3. **UX-03 整合交付版本与质量报告进「检查与导出」并移除原始 JSON（`DeliveryPanel.tsx`, `Exports.tsx`, `Editor.tsx`）**
   - 移除编辑器正文上方的内联 `DeliveryPanel` 条；
   - 在「检查与导出」弹窗（`Exports.tsx`）顶部增加 Tab 切换：**「交付配置与质量报告」** | **「生成与下载交付」**（合并原 7 步为 4 步同弹窗闭环）；
   - `DeliveryPanel.tsx` 全面改用标准 `Button` / `Field` / `Badge` 替换原生无样式 HTML 控件；将 `JSON.stringify(report.summary)` 替换为直观的统计徽章（`阻断 N`、`警告 N`、`提示 N`）；保存交付信息后展示明确成功提示（`Toast` / 状态通知）。

---

## 二、测试与验收计划

1. **全量前端单测与新增专项单测**（`uxOptimization.test.tsx`）：
   - 覆盖 `Modal` `Esc` 与 `closeDisabled`、`Field` 自动 `*` 与 `PasswordInput` 显隐、`ConfirmDialog` / `PromptDialog`（含 `/` 地址校验）与 `Toast`、侧边栏分组/图标/角色术语、`Projects` 单基线预选/错误隔离/状态筛选排序、Hash 路由刷新恢复与前进后退、编辑器 4 组下拉菜单、检查与导出双 Tab 无原始 JSON。
   - 代码静态扫描确认 `manual-factory-codex/frontend/src/`（不含测试文件）**零 `window.confirm` / `window.prompt` 调用**。
2. **独立 Codex QA 验收与全页面响应式/键盘走查**：
   - 执行 `npm.cmd test` 与 `npm.cmd run build` 零错误通过；
   - 核查 1280px / 1440px / 窄屏下布局无遮挡溢出及核心流程纯键盘可达性。
