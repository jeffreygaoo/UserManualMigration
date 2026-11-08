# Phase 3 交付加固进展

日期：2026-11-05。本轮完成可自动验证的安全及转换加固，Phase 3 尚未全部验收。

## 本轮变更

- storage.py：严格可移植相对路径、普通文件检查、按实际大小有界读取及源变化检测；统一冻结 ZIP 校验，拒绝重复、大小写冲突、链接、特殊文件、加密、损坏及超限内容。
- worker.py、exporters.py：worker 和失败重试复用同一 ZIP 读取器，防止入口差异。
- importers.py：非法端口返回结构化错误，file 测试适配器拒绝远程主机；隔离继承的 Git 配置，禁用凭据助手、askpass 和 HTTP 代理。
- markdown.cjs：保护行内代码，随机占位标识避免碰撞；识别 Docusaurus 显式标题锚点并报告打印降级，未识别组件和真正表达式继续阻断。
- sandbox.py：独立的离线 Docker 构建验证入口，固定摘要镜像，资源、网络和权限限制，超时清理，无宿主机执行回退。
- maintenance.py：默认 dry-run 的停机暂存清理，不删除历史基线、修订或成功产物。
- scripts/audit_word_styles.py：只读 Word 参考样式差异检查。
- tests/test_hardening.py：12 项安全回归；管理员及实施操作见 ADMIN_GUIDE.md。

## 验证与证据

使用受信任 Node 和包目录设置 FACTORY_TEST_NODE、FACTORY_TEST_PACKAGES，执行 `.venv/Scripts/python.exe -m unittest discover -v`：74 项全部通过，耗时 17.276 秒，没有跳过。覆盖原有多项目隔离、并发冲突、快照历史、权限和双格式生成，并新增安全及超时清理测试。compileall 检查通过；维护命令真实 dry-run 返回零候选、零字节；无引擎的构建命令实际返回 BUILD_SANDBOX_UNAVAILABLE，未执行宿主机脚本。

真实源码静态回归命令：

```powershell
.venv/Scripts/python.exe -m scripts.analyze_real ../exports/heros-portal-docs-original-961cbea1-20261029 --work .poc/phase3-real --node <受信任Node> --node-packages <受信任包目录>
```

结果记录于 `.poc/phase3-real/analysis.json`。83 篇、676 文件；源目录校验和未变；未定制冻结内容逐字节一致。原有五篇转换误阻断已修正，仍保留组件静态化告警及 `/console` 未解析路由告警。本轮未生成完整真实 DOCX，静态预检通过不等于完整 Word 转换或布局通过。

参考模板与既有生成样例的只读对比见 `.poc/phase3-word-style-audit.json`：九项页面/显式样式差异，当前不符合参考模板。render_docx.py 再次失败，原因是缺少 soffice.exe；没有生成可供检查的页面 PNG。

本轮未修改前端，沿用 Phase 2 的浏览器验收证据，未将其计为本轮重跑结果。

## 尚未验收

1. Docker/Podman 未安装，WSL 未安装；真实隔离构建、可信依赖镜像及资源约束尚未实测。sandbox 测试只验证命令参数、失败关闭和模拟超时。
2. Word 模板接入与版本冻结、完整真实文档转换、逐页渲染；复杂合并表格、嵌套列表和超链接仍沿用显式限制。
3. 大图像素限额及更多版式压力测试；空目录条目可安全读取但不会进入基线内容模型，源码不保留无文件的空目录。
4. 远程 HTTPS Git、私有认证、网络出口与 DNS 重绑定隔离、拉取磁盘配额。
5. 导出总时限、全局磁盘配额、历史保留策略及孤立修订回收。清理仅覆盖停机后的旧暂存目录。

本轮不宣称正式生产交付质量通过，不修改原标准手册，也未执行任何导入仓库的构建脚本。
