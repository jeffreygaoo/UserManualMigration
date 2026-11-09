# 图片源码路径与部署路径

工程配置 `baseUrl: '/help/'` 时，Markdown 中的图片仍写为 `/img/...`，对应工程内的 `static/img/...`。Docusaurus 负责构建后的部署路径，不能由编辑器提前拼接 `/help`。

本次修复：

- 上传图片和复用图片返回工程源码地址 `/img/...`，不再拼接部署前缀。
- 最终预览和新交付快照会规范已有的 Markdown 图片、静态资源链接和引用定义：只有剥离当前部署前缀后能够找到真实静态文件时，才替换地址。查询参数、锚点、标题和其他格式保留，并记录 `STATIC_LINK_NORMALIZED` 提示。
- 不改动标准源目录、已存储的文章草稿和历史交付产物。代码块、行内代码、注释、JS/JSX 属性和表达式不参与规范化；外部 URL、相对路径、缺失资源不做猜测性修复。JSX 的图片寻址规则与 Markdown 不同，不能统一删除前缀。

已有项目无需逐篇修改。更新工具后，从“检查与导出”重新生成交付文件，再下载新的 ZIP 构建。旧 ZIP 和已冻结任务的重试仍使用旧内容，不能修复已有错误路径。

验证覆盖 `/help/` 配置下的上传、复用、旧引用导出修复、继承文章修复、ZIP 内文件存在性、Word 图片嵌入及草稿/标准源不变。另通过浏览器执行上传、自动保存、重载预览、ZIP/Word 生成五组检查。本轮未执行完整 Docusaurus 站点构建。

自动化：`python -m unittest tests.test_static_links -q`；浏览器测试使用 `scripts/browser_demo.py --scenario image-upload --base-url /help/`，其余参数同工作台验证。

规则依据：[Docusaurus Markdown 静态资源说明](https://docusaurus.io/docs/markdown-features/assets)及[静态资源说明](https://docusaurus.io/docs/static-assets)。
