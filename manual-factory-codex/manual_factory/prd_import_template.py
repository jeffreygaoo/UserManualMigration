"""Generate the standard PRD Word (.docx) import template for users to download and fill."""
from __future__ import annotations

import io
from functools import lru_cache

from docx import Document
from docx.shared import RGBColor


@lru_cache(maxsize=1)
def build_import_template_bytes() -> bytes:
    """Build a clean, self-documenting DOCX template that parses 100% cleanly with prd_parser."""
    doc = Document()

    doc.add_heading('【产品线名称】需求规格说明书（标准导入模板）', level=1)
    note = doc.add_paragraph()
    r = note.add_run(
        '【填写说明】请保留 Word 原生标题样式（标题 1–5），系统依据父子标题层级自动识别「模块 → 子模块 → 子功能 → 三节正文」。'
        '每个子功能下固定包含「前提条件」「需求说明」「约束及异常管理」三个小节；无前置条件或无约束时可明确填写「无」。'
        '若某功能尚未开发，请在子功能标题中标注「（未开发）」。支持嵌入本地图片与合并单元格表格，导入审核页可进一步拆分、合并或关联更新已有需求。'
    )
    r.font.color.rgb = RGBColor(71, 85, 105)

    doc.add_heading('示例模块（如：用户操作子系统）', level=2)
    doc.add_heading('示例子模块（如：开发环境）', level=3)

    # Example 1: Standard 3-section subfeature with list and merged-cell parameter table
    doc.add_heading('创建开发环境', level=4)
    doc.add_heading('前提条件', level=5)
    doc.add_paragraph('用户已登录平台并已分配所属项目的算力与存储配额。')

    doc.add_heading('需求说明', level=5)
    doc.add_paragraph('支持用户按计算规格、镜像版本与存储卷配置创建交互式开发环境实例：')
    doc.add_paragraph('第一步：选择计算资源规格（CPU / GPU / 内存）。', style='List Bullet')
    doc.add_paragraph('第二步：选择基础镜像并挂载持久化数据目录。', style='List Bullet')
    doc.add_paragraph('第三步：确认配额校验后提交创建。', style='List Bullet')

    tbl = doc.add_table(rows=4, cols=3)
    tbl.cell(0, 0).text = '配置分组'
    tbl.cell(0, 1).text = '参数名称'
    tbl.cell(0, 2).text = '说明与约束'
    tbl.cell(1, 0).text = '基础信息'
    tbl.cell(1, 1).text = '实例名称'
    tbl.cell(1, 2).text = '长度 2–64 字符，同一项目内不可重复。'
    tbl.cell(2, 0).text = '资源配置'
    tbl.cell(2, 1).text = '计算规格'
    tbl.cell(2, 2).text = '支持按卡型与数量选择，自动校验剩余配额。'
    tbl.cell(2, 0).merge(tbl.cell(3, 0))
    tbl.cell(3, 1).text = '持久化存储'
    tbl.cell(3, 2).text = '支持挂载项目共享目录与个人工作目录。'

    doc.add_heading('约束及异常管理', level=5)
    doc.add_paragraph('当项目剩余配额不足时阻止提交并明确提示差额；镜像拉取超时 5 分钟自动终止并释放预占资源。')

    # Example 2: Subfeature marked as not_developed with explicit '无'
    doc.add_heading('系统日志（未开发）', level=4)
    doc.add_heading('前提条件', level=5)
    doc.add_paragraph('无')

    doc.add_heading('需求说明', level=5)
    doc.add_paragraph('提供按时间范围、操作人与事件类型检索系统审计日志及导出能力。')

    doc.add_heading('约束及异常管理', level=5)
    doc.add_paragraph('单次查询时间跨度不超过 90 天；仅管理员具备导出权限。')

    doc.core_properties.title = '标准需求规格导入模板'
    doc.core_properties.author = ''
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()
