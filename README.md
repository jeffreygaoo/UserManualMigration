# 项目手册管理工具

基于标准 Docusaurus 手册进行项目定制，生成源码 ZIP 与 Word 文档。

应用源码、运行说明和开发记录位于 [manual-factory-codex](manual-factory-codex/README.md)。

## 开发协作

- main 保存经过验证的稳定代码，不直接在 main 开发新功能。
- 新功能、修复使用 codex/<简短任务名> 分支。
- 提交前运行与变更相关的检查；提交说明采用 feat:、fix:、docs:、test: 或 chore: 前缀。
- 完成阶段工作后推送同名远程分支，通过 Pull Request 合并到 main。
- 不提交 API Key、账户令牌、本地配置、数据库、原始手册副本、测试产物和生成的交付文件。
- 提交报告写明变更、验证结果与限制；未执行的检查明确注明。

本次为已有代码首次纳入版本管理，后续按上述流程管理。
