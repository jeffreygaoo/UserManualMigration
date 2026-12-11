# V1.1.0 需求规格说明书 P0 转换验证报告

## 1. 现有能力核对结论

| 模块 | 现有能力 | V1.1.0 需规差距与对策 |
| --- | --- | --- |
| DOCX 解析 (`material_parser.py`) | 扁平提取标题、段落、表格和块级图片；合并单元格会展平并记录 `MERGED_TABLE_FLATTENED`；表内图脱离单元格；无列表层级还原 | 新增 `manual_factory/prd_parser.py`：基于 `lxml` 安全解析（禁 DTD/外部实体/宏），保留 `gridSpan`/`vMerge` 合并单元格、表内图片、有序/无序列表、图注绑定，并支持三节结构与超算历史章节自动映射 |
| 富文本编辑 (`RichEditor.tsx` / Tiptap v3) | `@tiptap/extension-table` 原生支持 `colspan`/`rowspan` 与单元格内富内容，但原手册序列化为 Markdown 会丢失合并单元格 | 新增结构化富文本 JSON 模型（`manual_factory/prd_richtext.py`）与专用 JSON 编辑器，避免 Markdown 往返导致复杂表格退化 |
| Word 渲染 (`word_renderer.py` / `word_tables.py`) | 已有合并单元格网格规划与表内图片渲染，但面向 Markdown->HTML 管线 | 新增 `manual_factory/prd_word.py` 直接消费冻结的 Tiptap JSON 快照，内置 `prd-zh-v1` 需求规格模板并兼容自定义模板 |

## 2. 转换支持矩阵

| 内容对象 | 导入解析 | 网页编辑 (Tiptap JSON) | Word 导出 (`prd-zh-v1`) | 降级与报告策略 |
| --- | --- | --- | --- | --- |
| 中文多级标题 (H1–H9) | 支持 (`pStyle` + `outlineLvl`) | 支持 | 支持（按项目目录动态重排） | 超过 9 级自动夹紧至 9 级 |
| 段落、加粗、斜体、下划线、删除线、行内代码、超链接 | 支持 | 支持 | 支持 | 仅放行 `http/https/mailto` 外部链接 |
| 有序/无序列表 | 支持 (`word/numbering.xml`) | 支持 | 支持 | 超过 3 级列表沿用缩进排版 |
| 合并单元格 (`colspan`/`rowspan`) | 支持 (`w:gridSpan` + `w:vMerge`) | 支持 | 支持（含跨页重复表头） | 嵌套子表展平并写入 `NESTED_TABLE_FLATTENED` 诊断 |
| 嵌入图片、表内图片与图注 | 支持（SHA256 去重、自动生成缩略图、识别后续 `图 X` 图注） | 支持（受权资源 ID `pas_*`） | 支持（超大图自动缩放至 2400px） | 外部图片不抓取并记录 `EXTERNAL_IMAGE_NOT_FETCHED`；非 PNG/JPEG 自动转 PNG |
| 浮动图形/SmartArt/矢量流程图/修订痕迹/批注/嵌入 OLE | 保留定位并输出结构化诊断 | 审核页展示诊断，可人工截图补录 | 不默默丢弃，正式版前校验 | 输出对应诊断码与 `body_index` 定位 |

## 3. 真实样例与合成夹具验证基线

在本地受控环境使用两份真实提取稿及合成测试夹具验证：

- **智算需求规格说明书（提取稿）**：解析耗时 **2.45s**，提取 1117 块、57 张去重图片、469 个大纲节点、**77 条候选子功能**（含「创建开发环境」及 3 处合并表格子功能）。
- **超算需求规格说明书（提取稿）**：解析耗时 **1.68s**，提取 411 块、16 张图片、158 个大纲节点、**32 条候选子功能**（含「图形化桌面」及超算历史四节自动合并）。
- **跨产品线合成导出**：7 条代表性子功能（含合并表格与追加客户定制约束）渲染为 2.89 MiB Word 文档耗时 **4.73s**；OOXML 复检通过，保留 `gridSpan=4`、`vMerge=21`，无损重开无需修复。
- **仓库自动化验证**：`tests/test_prd_p0_conversion.py` 使用脱敏合成夹具覆盖多级标题、列表、横纵合并单元格、表内图、图注及历史章节合并。

## 4. 模板限制

- 内置模板 `prd-zh-v1` 沿用已验证的中文字体、原生目录域、表头底色与标题层级样式，支持占位符 `{{PROJECT_NAME}}`、`{{CUSTOMER}}`、`{{PLATFORM}}`、`{{DOC_STATUS}}`、`{{CONTENT_VERSION}}`、`{{RELEASE_DATE}}`。
- 客户自定义模板需先通过现有「Word 模板」中心上传校验；若自定义模板缺少 `Factory Table` 等样式，渲染器会自动降级至安全默认表格边框与字体样式并保持可读性。
