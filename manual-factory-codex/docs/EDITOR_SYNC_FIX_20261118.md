# 编辑器初始化误保存与列表选区同步修复

日期：2026-11-18。仅本地修复与隔离验收，未部署服务器。

## 根因与修复

### 未编辑文章首次打开也保存

RichEditor 的可编辑状态 effect 调用 `setEditable()`，该命令默认发出 update 事件。原回调只校验可编辑状态，随即序列化 Markdown 并提交父组件；格式规范化后的内容与原始源码不同，因此触发自动保存。

修复：调用 `setEditable(value, false)`，并要求 update 对应事务确实修改文档才触发正文同步。继续允许失焦工具栏操作产生的真实内容更新进入保存流程。

### 内容回传重复解析

原内容同步 effect 根据序列化字符串差异调用 setContent，可能重新解析正在编辑的列表空项并重新设置选区。

修复：记录文章身份和最后同步值，父组件回传编辑器自身发出的 Markdown 时跳过重解析；外部内容变更仍执行静默同步。同步使用布局 effect，减少旧属性延后回填窗口。onUpdate 通过最新回调 ref 提交。

### 列表完整链路间歇失败

仅修复内容回传后仍可复现。浏览器事务及按键记录显示：DOM 光标已经位于“保存更改”末尾，但编辑器模型选区仍在上一项合并位置。Enter 使用旧位置拆分，表现为原列表恢复并出现错误空项，实际不是服务端回填旧正文。

修复：列表扩展在 Enter、Backspace、Tab 命令执行前，将编辑器内部有效的浏览器文本选区同步到模型。组合输入、只读、非文本选区和编辑器外选区不执行此同步；忽略已脱离 DOM 的节点。新增 editorCaretSync.test.ts，直接覆盖 DOM 已变而 selectionchange 尚未同步的时序。

## 验收结果

- 前端全量：17 个测试文件、96 项通过。
- TypeScript 和 Vite 构建通过；存在单个产物超过 500 kB 的构建提示，不影响构建成功。
- 最新保存状态浏览器：12 项通过，无页面错误。覆盖未编辑打开不增 revision、不产生保存时间、自动保存、离线与重试、幂等、冲突恢复、切换文章，以及源码和可视化两种模式的延迟保存响应期间继续输入。报告：`.poc/fix-editor-caret-1/browser-report.json`。
- 最新列表完整链路连续两轮：每轮 9 项通过，无页面错误。包括空项退出及后续编号、自动保存、刷新、源码往返和 Esc 后 Tab 焦点退出。报告：`.poc/fix-editor-caret-0/browser-report.json`、`.poc/fix-editor-caret-2/browser-report.json`。
- 本轮标题浏览器：7 项通过，无页面错误；测试目录 `.poc/fix-editor-chapter-title-1`，结果见运行标准输出。
- 本轮表格浏览器：5 项通过，无页面错误；报告 `.poc/fix-editor-table-editing-1/browser-report.json`。

标题和表格浏览器回归运行于列表原生选区同步补丁之前；补丁之后全量单元测试及保存、列表浏览器已再次通过。

## 改动范围

- frontend/src/RichEditor.tsx：过滤非文档更新、跳过自身回传重解析、布局阶段同步。
- frontend/src/editorListBehavior.ts：快捷键前同步原生文本选区。
- frontend/src/editorCaretSync.test.ts：选区时序回归。
- frontend/e2e/save-status.cjs：严格检查未编辑不保存，覆盖两种模式的保存竞态。
- frontend/e2e/editor-lists.cjs：失败时保存合成文章事务与选区诊断。

未改动服务器或真实项目数据；真实中文输入法、Word 视觉排版和真实 Docusaurus 构建仍不包含在本轮验收结论中。
