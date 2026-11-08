# Phase 0 使用说明

在 manual-factory-codex 目录执行。需要 Python 3.11+、Node 22+、Git，以及 pyproject.toml/package.json 中声明的依赖。以下命令中 python、node 代表已安装所需依赖的可信解释器；不要使用导入仓库自带的运行脚本。

```powershell
python -m pip install -e .
npm install --ignore-scripts
python -m manual_factory --help
```

本轮在 Codex 随附 Python、Node 和 marked 上运行，没有执行上述网络安装命令。package.json 固定 marked 17.0.5；npm 的依赖锁文件尚未生成。

## 导入和查看

```powershell
python -m manual_factory --storage storage import-local 'D:/authorized/manual-source' --allow-root 'D:/authorized'
python -m manual_factory --storage storage import-git 'https://git.example.com/team/manual.git' --ref v1.0 --allow-host git.example.com
python -m manual_factory --storage storage inspect base_替换为返回值
```

allow-root 指工具运行机器上的允许目录。Git 目前支持公开 HTTPS 仓库；需要凭据的仓库会失败，不应把 Token 拼进 URL。导入返回基线 ID、文档列表、资源清单、MDX 统计和诊断。CLI 的 inspect 输出可能包含业务正文，应只在授权终端查看。

## 项目差异

创建 project.json，使用 inspect 返回的真实 baseline_id、doc_id 和模块名称。下面为结构示例，示例 ID 不可直接运行：

```json
{
  "name": "项目用户手册",
  "baseline_id": "base_替换为真实基线",
  "remove_modules": ["02-充值与计费"],
  "variables": {"PLATFORM": "项目平台"},
  "operations": [
    {"op": "OVERRIDE", "doc_id": "doc_真实编号", "content": "## 使用说明\n\n欢迎使用 {{PLATFORM}}。"},
    {"op": "REORDER", "doc_id": "doc_真实编号", "position": 3}
  ],
  "asset_overrides": {"static/img/screen.png": "assets/project-screen.png"}
}
```

覆盖可传正文或含 frontmatter 的整篇 Markdown；现阶段不允许改变继承文档的 id/slug。RESTORE 恢复整篇基线内容；REMOVE 排除指定文档；ADD 必须持久保存 new_ 加 32 位 UUID 十六进制编号、docs/ 下的唯一文件路径，以及 title/slug。图片替换文件相对 project.json，最多 20 MiB；仅支持精确替换已有栅格资源。替换共享图片会影响本项目内所有引用该资源的章节。

变量仅替换明确的 {{KEY}} 文本占位符；不批量替换现有品牌名称、代码、链接和 JSX 属性。变量值限单行普通文字。标题中的变量会参与最终标题生成。

## 导出及重试

```powershell
python -m manual_factory --storage storage export project.json --node 'C:/trusted/node.exe' --node-packages 'C:/trusted/node_modules'
python -m manual_factory --storage storage retry job_真实任务ID --node 'C:/trusted/node.exe' --node-packages 'C:/trusted/node_modules'
```

可通过 --outputs zip 或 --outputs docx 单独选择产物。导出任务位于 storage/exports/job_ID/，包含 revision.json、frozen-input.zip、result.json 及成功产物。每种产物有独立状态；CLI 在失败或部分成功时返回 2，输入错误返回 1。retry 默认只重试失败项，使用原冻结快照并生成新的任务目录。

导出 ZIP 保留原工程及锁文件，额外包含构建说明与版本清单。它尚未经过实际构建验证，不能直接宣称可在客户环境构建通过。导出诊断必须由实施人员复核；当前尚无审核与发布门禁。

## 自动测试和演示

```powershell
$env:FACTORY_TEST_NODE='C:/trusted/node.exe'
$env:FACTORY_TEST_PACKAGES='C:/trusted/node_modules'
python -m unittest discover -s tests -v
$env:PYTHONPATH=(Get-Location).Path
python scripts/poc_demo.py --work .poc/demo-new --node $env:FACTORY_TEST_NODE --node-packages $env:FACTORY_TEST_PACKAGES
python scripts/analyze_real.py 'D:/authorized/manual-source' --work .poc/real-new --node $env:FACTORY_TEST_NODE --node-packages $env:FACTORY_TEST_PACKAGES
```

演示使用明确标注的合成样例；样例锁文件是占位内容，不能用于构建验收。真实分析读取指定源码，逐篇检查转换能力，并在没有阻断问题时导出原样源码 ZIP。真实章节演示可使用 scripts/real_demo.py；图片替换演示保留原截图像素，不伪造业务界面。

测试产生的临时 Git 仓库和文档均在临时目录。某些 Windows 沙箱拒绝系统临时目录写入，本轮通过执行审批运行测试；普通本地终端一般无需这一步。
