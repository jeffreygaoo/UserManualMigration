# 原创 Word 模板与导出开发报告

日期：2026-11-05。版本：0.4.0。本轮完成 Phase 3 中的 Word 模板接入和主要内容转换完善，真实站点构建按用户安排延后。

## 交付范围

1. 新设计的中文平台帮助手册模板，包含封面、目录域、正文层级、页眉页码、表格、列表、代码与图片样式。设计说明见 WORD_TEMPLATE_DESIGN.md。旧模板仅作试作历史保留，不视为公司正式模板。
2. 包内 reference.docx 和 manifest.json；模板 ID 为 manual-zh-v1，SHA256 为 cd6715898eb05b8cc857b8367d431b23bd05bbac745bfa30f53d8147facee964，渲染器版本为 2。
3. 新修订固定模板身份；API 队列、worker 与 CLI 导出均使用同一冻结模板。旧快照及已成功产物保持原路径。模板丢失时 Word 失败，ZIP 不受影响。
4. 嵌套列表、编号重置及 start、列表续段顺序、章节链接、HTTP/HTTPS/mailto 链接、普通与合并表格、重复表头、截图图注、字节/像素/尺寸限额。
5. OpenAPI 版本更新至 0.4.0，wheel 包含模板资源；前端无需额外选择模板。

## 主要文件

| 文件 | 用途 |
| --- | --- |
| manual_factory/word_templates.py | 模板身份与摘要校验，受信任资源加载 |
| manual_factory/resources/word/manual-zh-v1/ | 模板 DOCX 与清单 |
| manual_factory/word_renderer.py | 新的静态内容转换与版式设置 |
| manual_factory/exporters.py | 新旧渲染路径分派 |
| manual_factory/overlay.py、service.py | 模板及封面元数据冻结 |
| scripts/create_word_template.py | 生成原创模板，拒绝覆盖已存在版本 |
| scripts/word_demo.py | 真实完整手册的可复现双格式演示 |
| tests/test_word.py、tests/test_api.py | 专项及队列一致性回归 |

## 测试结果

配置 FACTORY_TEST_NODE 和 FACTORY_TEST_PACKAGES 指向受信任运行时，执行 `.venv/Scripts/python.exe -m unittest discover -v`：86 项全部通过，无跳过，耗时 16.413 秒。包含 12 项 Word 专项测试，以及 API 冻结模板与 ZIP/DOCX 身份一致性检查。

compileall 通过。执行无网络的 `pip wheel --no-deps --no-build-isolation .` 成功生成 manual_factory-0.4.0-py3-none-any.whl，并检查其中包含 reference.docx 和 manifest.json；未执行导入仓库的构建脚本。

## 真实手册结果

使用 bundled Python 执行：

```powershell
python -m scripts.word_demo ../exports/heros-portal-docs-original-961cbea1-20261029 --work .poc/phase3-word --node <受信任Node> --node-packages <受信任包目录>
```

最新证据 `.poc/phase3-word/report.json`：

- 完整 ZIP、DOCX 均生成成功；批次 job_cd88beaaa6654164aa5982bc7693b171。
- Word 包含 83 个章节标题、48 张表格、276 张图片及 224 个超链接。
- 原始源码校验和不变；封面未残留项目名占位符。
- 六种核心显式样式及页面几何结构与模板对比零差异，见 `.poc/phase3-word/template-style-audit.json`。
- 已去除列表续段扁平化降级；仍报告反馈控件省略、Hero/卡片/Tabs/步骤静态化、标题锚点省略、两个未解析链接和一个特殊协议链接的文本保留。

上述计数为 OOXML 结构检查，不代表页面视觉效果通过，也不表示所有站点交互特性在 Word 中无损重现。

## 未完成的验收与后续开发

已运行 documents 技能的 render_docx.py，明确失败于缺少 soffice.exe；没有页面 PNG，因此尚未逐页验收。模板目前作为已接入的开发资产，不能称为正式视觉定稿。Word 打开后仍需更新目录域；字体替换、长表跨页、长命令行和截图清晰度需要检查。

用户已安排真实站点构建后续在具备环境的机器执行。本轮未新增部署、SSH 或联网 AI 依赖。

下一开发优先项：统一图片入口像素限额（目前本轮限额仅在 Word 渲染阶段）、导出总执行时限、全局存储配额、孤立修订回收与历史保留策略。远程/私有 Git 和真实构建沙箱的验收继续保留，不因 Word 开发完成而标记通过。
