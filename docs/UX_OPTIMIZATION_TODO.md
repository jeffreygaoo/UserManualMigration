# 一册・手册编辑交付平台 UI / UX 交互优化待办清单

> 来源：2026-12-11 用户体验与交互易用性审查报告  
> 范围：前端交互体验、信息架构与核心业务流程优化（不涉及底层业务规则、权限控制及数据结构变更）

---

## 第一阶段：低成本、高收益的快速优化（预估 1~2 人日）

- [ ] **UX-04 弹窗快捷键与焦点管理（P1，预估 0.2 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/ui.tsx`
  - 优化内容：为 `Modal` 组件增加 `Escape` 键关闭监听（受 `closeDisabled` 约束）及基础焦点管理。
  - 验收标准：所有弹窗按 `Esc` 可关闭，操作进行中（`closeDisabled=true`）时不误关。

- [ ] **UX-05 新建项目手册弹窗体验修复（P1，预估 0.3 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/Projects.tsx`
  - 优化内容：
    - 仅有 1 个可用标准基线时自动选中；
    - 基线清单（`manifest`）加载中显示 `Busy` 提示；
    - 关闭弹窗时重置表单输入与排除项；
    - 将弹窗内错误状态与列表页错误状态隔离，避免重复报错。
  - 验收标准：单基线自动预选并有加载态，重开弹窗表单干净，弹窗报错不污染背景列表页。

- [ ] **UX-07 侧边栏导航图标语义化与分组（P2，预估 0.2 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/App.tsx`
  - 优化内容：将侧边栏分为「内容工作台」与「系统与账户」两组，为 `Git 服务配置`、`AI服务管理`、`用户管理`、`账户设置` 分别配置独立语义图标（如 `GitBranch`、`Sparkles`、`Users`、`UserCog`），不再共用 `ShieldCheck`。
  - 验收标准：侧边栏分组清晰，4 个设置入口图标各不相同。

- [ ] **UX-09 全站角色术语统一（P2，预估 0.1 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/App.tsx`、`manual-factory-codex/frontend/src/Users.tsx`
  - 优化内容：抽离共享常量 `ROLE_LABELS`，统一角色名称为「管理员 / 内容编辑 / 只读用户」。
  - 验收标准：侧边栏左下角与用户管理页角色名称完全一致。

- [ ] **UX-10 表单必填标识与密码输入体验（P3，预估 0.2 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/ui.tsx`、`manual-factory-codex/frontend/src/Account.tsx`、`manual-factory-codex/frontend/src/App.tsx`
  - 优化内容：
    - `Field` 自动识别子控件 `required` 并展示 `*` 标识；
    - `Account.tsx` 新密码输入框补充 `hint="10～256 个字符"`；
    - 登录页及改密页密码框支持显隐切换。
  - 验收标准：必填字段一眼可辨，改密前即可知晓长度要求。

---

## 第二阶段：核心业务流程及交互体验优化（预估 3~5 人日）

- [ ] **UX-01 引入轻量 URL 路由同步页面、项目与章节（P0，预估 1.5 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/App.tsx`、`manual-factory-codex/frontend/src/Editor.tsx`
  - 优化内容：引入轻量 Hash/History 路由（如 `#/projects/:id/docs/:docId`），将当前页面、打开的项目与选中章节同步至 URL。
  - 验收标准：刷新任意页面可自动恢复原项目与章节；浏览器前进/后退正常生效，存在未保存内容时拦截提示。

- [ ] **UX-02 重构编辑器顶部 13 个平铺按钮为 4 组结构化入口（P1，预估 1.0 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/Editor.tsx`、`manual-factory-codex/frontend/src/style.css`
  - 优化内容：将 `.heading-actions` 中的 13 个按钮收口为：
    1. `AI 写作 ▾`（AI 新增文章、AI 批量改写、AI 草稿、AI 设置）
    2. `内容工具 ▾`（批量替换、外部链接、图片资源、正文高清图片开关）
    3. `项目设置 ▾`（平台配置、Word 模板、保存为标准手册源）
    4. `检查与导出`（唯一主按钮）+ `帮助` 图标按钮
  - 验收标准：1280px 及以上屏幕顶部单行无换行，视觉焦点清晰。

- [ ] **UX-03 整合交付版本与质量报告进「检查与导出」并移除原始 JSON（P1，预估 1.5 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/DeliveryPanel.tsx`、`manual-factory-codex/frontend/src/Exports.tsx`、`manual-factory-codex/frontend/src/Editor.tsx`
  - 优化内容：
    - 将交付版本信息与质量报告合并至「检查与导出」弹窗的独立 Tab，移除编辑器正文上方的内联条；
    - 用标准 `Button`/`Field`/`Badge` 替换原生无样式 HTML 控件；
    - 将 `JSON.stringify(report.summary)` 替换为可读的统计徽章（阻断 / 警告 / 提示）；
    - 保存交付信息后给出明确的成功反馈。
  - 验收标准：界面无原始 JSON 字符串；交付配置、质检与导出在同一弹窗闭环，步骤从 7 步减至 4 步。

- [ ] **UX-08 项目列表增加状态筛选与排序（P2，预估 0.5 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/Projects.tsx`
  - 优化内容：在列表工具栏增加状态筛选分段器（全部 / 进行中 / 已归档）及按最近更新时间排序。
  - 验收标准：可一键隔离已归档项目，快速定位活跃项目。

---

## 第三阶段：系统性设计规范及长期体验优化（预估 2~3 人日）

- [ ] **UX-06 封装统一 `ConfirmDialog` 与 `Toast` 通知组件，替换原生弹窗（P2，预估 1.5 人日）**
  - 涉及文件：`manual-factory-codex/frontend/src/ui.tsx`、`Editor.tsx`、`Projects.tsx`、`Sources.tsx`、`BatchReplace.tsx`
  - 优化内容：
    - 全面替换 `window.confirm` 与 `window.prompt`（特别是「修改文章地址」改为带 `/开头` 实时校验的自定义弹窗）；
    - 替换裸 `<p role="status">` 为带样式和自动消失能力的 `Toast` 通知。
  - 验收标准：全项目零 `window.confirm` / `window.prompt` 调用，操作反馈样式统一。

- [ ] **登录后全页面响应式与键盘无障碍实测走查（P2，预估 1.0 人日）**
  - 涉及范围：全站登录后业务页面（项目列表、编辑器、标准源、用户管理、AI/Git 配置等）
  - 优化内容：使用测试账号登录后，在 1280px / 1440px / 窄屏下核查布局遮挡、溢出、对比度及纯键盘导航体验。
  - 验收标准：各主流分辨率下无遮挡、无横向异常溢出，核心流程可纯键盘完成。
