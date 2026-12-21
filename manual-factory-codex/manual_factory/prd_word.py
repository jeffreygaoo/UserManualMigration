"""Structured Tiptap-JSON to Microsoft Word (.docx) renderer for PRD V1.1.0.

Renders a frozen PRD snapshot (project TOC + subfeatures with 3 fixed sections:
前提条件 / 需求说明 / 约束及异常管理) into a clean, repair-free OOXML .docx using
either the built-in PRD Word template (prd-zh-v1) or a verified custom Word template.
"""
from __future__ import annotations

import io
import json
import os
from copy import deepcopy
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from PIL import Image, UnidentifiedImageError

from .errors import FactoryError, diagnostic
from .images import inspect_image
from .storage import digest
from .word_fields import native_toc, refresh as refresh_word_fields

PRD_BUILTIN_TEMPLATE_ID = 'prd-zh-v1'
PRD_RENDERER_VERSION = 1
PRD_TEMPLATE_ROOT = Path(__file__).with_name('resources') / 'word' / PRD_BUILTIN_TEMPLATE_ID


def load_prd_builtin_template() -> tuple[dict[str, Any], bytes]:
    manifest_path = PRD_TEMPLATE_ROOT / 'manifest.json'
    docx_path = PRD_TEMPLATE_ROOT / 'reference.docx'
    if not manifest_path.exists() or not docx_path.exists():
        raise FactoryError('WORD_TEMPLATE_MISSING', '内置需求规格 Word 模板不可用')
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    data = docx_path.read_bytes()
    identity = {'id': PRD_BUILTIN_TEMPLATE_ID, 'sha256': digest(data), 'renderer_version': PRD_RENDERER_VERSION}
    if manifest.get('identity') != identity:
        raise FactoryError('WORD_TEMPLATE_CHANGED', '内置需求规格 Word 模板校验不一致')
    return identity, data


def _add_hyperlink(paragraph, url: str, label: str):
    parsed = urlsplit(url)
    if parsed.scheme not in ('http', 'https', 'mailto') or parsed.username or parsed.password:
        paragraph.add_run(label)
        return
    link = OxmlElement('w:hyperlink')
    link.set(qn('r:id'), paragraph.part.relate_to(url, RT.HYPERLINK, is_external=True))
    run = OxmlElement('w:r')
    prop = OxmlElement('w:rPr')
    color = OxmlElement('w:color')
    color.set(qn('w:val'), '245D8C')
    prop.append(color)
    underline = OxmlElement('w:u')
    underline.set(qn('w:val'), 'single')
    prop.append(underline)
    run.append(prop)
    value = OxmlElement('w:t')
    value.text = label
    run.append(value)
    link.append(run)
    paragraph._p.append(link)


def _table_layout_plan(table_node: dict[str, Any]) -> tuple[list[list[dict[str, Any]]], list[tuple[int, int, int, int, dict[str, Any]]], int]:
    """Compute a bounded (rows, placements, col_count) grid for a Tiptap table node."""
    raw_rows = [r for r in (table_node.get('content') or []) if isinstance(r, dict) and r.get('type') == 'tableRow']
    if len(raw_rows) > 2000:
        raise FactoryError('TABLE_LIMIT', '表格行数超出 2000 行限制')
    grid: dict[tuple[int, int], dict[str, Any]] = {}
    placements: list[tuple[int, int, int, int, dict[str, Any]]] = []
    for y, row in enumerate(raw_rows):
        col = 0
        for cell in row.get('content') or []:
            if not isinstance(cell, dict) or cell.get('type') not in ('tableCell', 'tableHeader'):
                continue
            while (y, col) in grid:
                col += 1
            attrs = cell.get('attrs') or {}
            rs = max(1, min(100, int(attrs.get('rowspan') or 1)))
            cs = max(1, min(30, int(attrs.get('colspan') or 1)))
            if y + rs > len(raw_rows):
                rs = len(raw_rows) - y
            if col + cs > 30:
                raise FactoryError('TABLE_LIMIT', '表格列数超出 30 列限制')
            for ty in range(y, y + rs):
                for tx in range(col, col + cs):
                    if (ty, tx) in grid:
                        raise FactoryError('TABLE_SPAN_UNSUPPORTED', '表格合并单元格存在重叠')
                    grid[ty, tx] = cell
            placements.append((y, col, rs, cs, cell))
            col += cs
    col_count = max((x for _, x in grid), default=0) + 1 if grid else 0
    return raw_rows, placements, col_count


def _plain_text_of_node(node: dict[str, Any]) -> str:
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    return ''.join(_plain_text_of_node(c) for c in (node.get('content') or []) if isinstance(c, dict))


def render_prd_word(
    snapshot: dict[str, Any],
    assets: dict[str, bytes],
    target: str | Path,
    template_bytes: bytes | None = None,
) -> dict[str, Any]:
    """Render a frozen PRD snapshot to target .docx path and return rendering stats/diagnostics."""
    is_builtin = template_bytes is None or (snapshot.get('word_template') or {}).get('id') == PRD_BUILTIN_TEMPLATE_ID
    if template_bytes is None:
        identity, template_bytes = load_prd_builtin_template()
    else:
        identity = snapshot.get('word_template') or {'id': 'custom', 'sha256': digest(template_bytes), 'renderer_version': PRD_RENDERER_VERSION}

    doc = Document(io.BytesIO(template_bytes))

    def shade_style(name: str, default: str) -> str:
        if name not in doc.styles:
            return default
        nodes = doc.styles[name].element.xpath('./w:pPr/w:shd')
        return nodes[0].get(qn('w:fill'), default) if nodes else default

    header_fill = shade_style('Factory Table Header', '1F4E79')
    stripe_fill = shade_style('Factory Table Alternate', 'F3F6F9')
    header_color = doc.styles['Factory Table Header'].font.color.rgb if 'Factory Table Header' in doc.styles else RGBColor(255, 255, 255)
    has_factory_table = 'Factory Table' in doc.styles

    @cache
    def factory_table_style_id():
        return doc.styles.get_style_id(doc.styles['Factory Table'], WD_STYLE_TYPE.PARAGRAPH)

    table_borders = OxmlElement('w:tblBorders')
    for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        border = OxmlElement('w:' + side)
        border.set(qn('w:val'), 'single')
        border.set(qn('w:sz'), '4')
        border.set(qn('w:color'), 'D0D7DE')
        table_borders.append(border)
    cell_margins = OxmlElement('w:tcMar')
    for side in ('top', 'left', 'bottom', 'right'):
        margin = OxmlElement('w:' + side)
        margin.set(qn('w:w'), '90')
        margin.set(qn('w:type'), 'dxa')
        cell_margins.append(margin)
    cell_shading = {}
    for fill in (header_fill, stripe_fill, 'FFFFFF'):
        shading = OxmlElement('w:shd')
        shading.set(qn('w:fill'), fill)
        cell_shading[fill] = shading
    has_factory_code = 'Factory Code' in doc.styles
    has_factory_figure = 'Factory Figure' in doc.styles
    has_caption = 'Caption' in doc.styles

    delivery_kind = snapshot.get('delivery_kind', 'draft')
    status_label = '正式交付版' if delivery_kind == 'formal' else '草稿版（含待确认项，仅供评审）'
    meta = snapshot.get('metadata') or {}
    version_parts = []
    if meta.get('version_label'):
        version_parts.append(f"文档版本：{meta['version_label']}")
    if meta.get('release_date'):
        version_parts.append(f"发布日期：{meta['release_date']}")
    if meta.get('review_revision'):
        version_parts.append(f"评审修订：R{meta['review_revision']}")
    version_parts.append(f"状态：{status_label}")

    replacements = {
        '{{PROJECT_NAME}}': snapshot.get('document_title') or snapshot.get('project_name') or '需求规格说明书',
        '{{CUSTOMER}}': f"客户：{meta['customer']}" if meta.get('customer') else '',
        '{{PLATFORM}}': f"平台：{meta['platform_name']}" if meta.get('platform_name') else '',
        '{{DOC_STATUS}}': status_label,
        '{{CONTENT_VERSION}}': '；'.join(version_parts),
        '{{RELEASE_DATE}}': meta.get('release_date', ''),
        '{{MANUAL_VERSION}}': meta.get('version_label', ''),
    }

    all_template_paragraphs = [
        *doc.paragraphs,
        *[p for sec in doc.sections for part in (sec.header, sec.first_page_header, sec.even_page_header,
                                                 sec.footer, sec.first_page_footer, sec.even_page_footer)
          for p in part.paragraphs],
        *[p for tbl in doc.tables for row in tbl.rows for cell in row.cells for p in cell.paragraphs],
    ]
    toc_marker = next((p for p in doc.paragraphs if p.text.strip() == '{{WORD_TOC}}'), None)
    for paragraph in dict.fromkeys(p._p for p in all_template_paragraphs):
        p = Paragraph(paragraph, doc)
        original = p.text
        revised = original
        if is_builtin:
            revised = revised.replace('用户操作手册', '').rstrip()
        for key, value in replacements.items():
            revised = revised.replace(key, value)
        if revised != original:
            p.text = revised
            parent = p._p.getparent()
            if not revised and parent is not None and parent.tag == qn('w:body') and not p._p.xpath('./w:pPr/w:sectPr'):
                parent.remove(p._p)

    # Draft banner notice at start of body when exporting a draft
    if delivery_kind != 'formal':
        banner = doc.add_paragraph()
        run = banner.add_run(f'【{status_label}】本文档为草稿导出，可能包含待确认事项或未开发功能标记，不可作为最终正式验收依据。')
        run.bold = True
        run.font.color.rgb = RGBColor(180, 83, 9)

    width_cm = (doc.sections[0].page_width - doc.sections[0].left_margin - doc.sections[0].right_margin) / 360000
    diagnostics: list[dict[str, Any]] = []
    image_count = 0
    table_count = 0
    heading_count = 0

    @cache
    def heading_style_id(lvl):
        style_name = f'Heading {lvl}'
        if style_name not in doc.styles:
            style = doc.styles.add_style(style_name, WD_STYLE_TYPE.PARAGRAPH, builtin=True)
            outline_level = OxmlElement('w:outlineLvl')
            outline_level.set(qn('w:val'), str(lvl - 1))
            style.element.get_or_add_pPr().append(outline_level)
        return doc.styles.get_style_id(style_name, WD_STYLE_TYPE.PARAGRAPH)

    def add_heading_safe(container, text_val: str, level: int):
        nonlocal heading_count
        heading_count += 1
        lvl = max(1, min(9, int(level)))
        style_id = heading_style_id(lvl)
        if level > 9:
            diagnostics.append(diagnostic('WORD_HEADING_DEPTH_CAPPED', f'标题「{text_val}」为第 {level} 级，Word 最多渲染到第 9 级'))
        paragraph = container.add_paragraph(text_val)
        paragraph._p.style = style_id
        return paragraph

    @cache
    def section_label_style_id():
        style_name = 'PRD Section Label'
        if style_name not in doc.styles:
            style = doc.styles.add_style(style_name, WD_STYLE_TYPE.PARAGRAPH)
            style.base_style = doc.styles['Normal']
            style.paragraph_format.space_before = Pt(6)
            style.paragraph_format.space_after = Pt(2)
            style.paragraph_format.keep_with_next = True
            style.font.bold = True
            style.font.size = Pt(10.5)
            style.font.color.rgb = RGBColor(30, 41, 59)
        return doc.styles.get_style_id(style_name, WD_STYLE_TYPE.PARAGRAPH)

    def add_section_label(container, text_val: str):
        paragraph = container.add_paragraph()
        paragraph._p.style = section_label_style_id()
        run = paragraph.add_run(text_val)
        run.bold = True
        return paragraph

    def render_image(paragraph, attrs: dict[str, Any], available_cm: float, container=None, add_caption: bool = True):
        nonlocal image_count
        asset_id = str(attrs.get('assetId') or '').strip()
        if not asset_id:
            src = str(attrs.get('src') or '')
            if src.startswith('prd-asset://'):
                asset_id = src[len('prd-asset://'):].strip()
        if not asset_id or asset_id not in assets:
            diagnostics.append(diagnostic('IMAGE_MISSING', f'图片资源缺失: {asset_id or attrs.get("src", "")}'))
            run = paragraph.add_run(f'[图片缺失: {attrs.get("caption") or attrs.get("alt") or asset_id}]')
            run.italic = True
            return
        data = assets[asset_id]
        inspect_image(data)
        try:
            with Image.open(io.BytesIO(data)) as im:
                if im.width * im.height > 40_000_000:
                    raise FactoryError('IMAGE_LIMIT', 'Word 图片像素超出 4000 万限制')
                w_cm = min(available_cm, 14.0 * im.width / max(1, im.height), im.width / 96.0 * 2.54)
                w_cm = max(1.0, min(available_cm, w_cm))
                im.load()
                if max(im.size) > 2400 or im.format not in ('PNG', 'JPEG'):
                    if max(im.size) > 2400:
                        im.thumbnail((2400, 2400))
                        diagnostics.append(diagnostic('WORD_IMAGE_DOWNSAMPLED', f'大图已自动缩放至 2400px: {asset_id}'))
                    buf = io.BytesIO()
                    im.convert('RGBA' if 'A' in im.getbands() else 'RGB').save(buf, format='PNG')
                    data = buf.getvalue()
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
            raise FactoryError('IMAGE_INVALID', f'图片格式损坏或不受支持: {asset_id}') from None

        paragraph.add_run().add_picture(io.BytesIO(data), width=Cm(w_cm))
        image_count += 1
        cap = (attrs.get('caption') or attrs.get('alt') or '').strip()
        if add_caption and container is not None and cap:
            cap_text = cap if cap.startswith(('图', 'Figure')) else f'图 {image_count}  {cap}'
            cp = container.add_paragraph(cap_text)
            if has_caption:
                cp.style = doc.styles['Caption']
            else:
                cp.alignment = WD_ALIGN_PARAGRAPH.CENTER

    def render_inlines(paragraph, nodes: list[dict[str, Any]], available_cm: float):
        for child in nodes:
            if not isinstance(child, dict):
                continue
            ntype = child.get('type')
            if ntype == 'text':
                txt = str(child.get('text') or '')
                marks = {m.get('type'): m for m in (child.get('marks') or []) if isinstance(m, dict)}
                if 'link' in marks and (marks['link'].get('attrs') or {}).get('href'):
                    _add_hyperlink(paragraph, str(marks['link']['attrs']['href']), txt)
                    continue
                run = paragraph.add_run(txt)
                if 'bold' in marks:
                    run.bold = True
                if 'italic' in marks:
                    run.italic = True
                if 'underline' in marks:
                    run.underline = True
                if 'strike' in marks:
                    run.font.strike = True
                if 'code' in marks:
                    run.font.name = 'Consolas'
                    run.font.size = Pt(9.5)
            elif ntype == 'hardBreak':
                paragraph.add_run().add_break()
            elif ntype == 'image':
                render_image(paragraph, child.get('attrs') or {}, available_cm, container=None, add_caption=False)

    def render_table(table_node: dict[str, Any], container, available_cm: float):
        nonlocal table_count
        raw_rows, placements, col_count = _table_layout_plan(table_node)
        if not raw_rows or col_count == 0:
            return
        table_count += 1
        tbl = container.add_table(rows=len(raw_rows), cols=col_count)
        tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
        tbl.autofit = False

        weights = [
            max(6.0, min(45.0, max((len(_plain_text_of_node(c)) / max(1, cs) for _, x, _, cs, c in placements if x == col), default=6.0) ** 0.5 * 5.0))
            for col in range(col_count)
        ]
        total_w = sum(weights) or 1.0
        widths = [available_cm * w / total_w for w in weights]
        for col_obj, w in zip(tbl.columns, widths):
            col_obj.width = Cm(w)

        tbl._tbl.tblPr.append(deepcopy(table_borders))

        # Repeat header row across pages if row 0 contains tableHeader
        if any(c.get('type') == 'tableHeader' for c in (raw_rows[0].get('content') or [])):
            tbl.rows[0]._tr.get_or_add_trPr().append(OxmlElement('w:tblHeader'))

        # Placements never overlap, so each merge leaves later placements' cells intact.
        cells = [row.cells for row in tbl.rows]
        for y, x, rs, cs, cell_node in placements:
            cell = cells[y][x]
            if rs > 1 or cs > 1:
                cell = cell.merge(cells[y + rs - 1][x + cs - 1])
            cell_width = max(0.8, sum(widths[x:x + cs]))
            cell.width = Cm(cell_width)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            is_header = cell_node.get('type') == 'tableHeader'

            tc_pr = cell._tc.get_or_add_tcPr()
            fill = header_fill if is_header else (stripe_fill if y % 2 else 'FFFFFF')
            tc_pr.append(deepcopy(cell_shading[fill]))
            tc_pr.append(deepcopy(cell_margins))

            cell_children = cell_node.get('content') or []
            render_blocks(cell_children, cell, max(0.8, cell_width - 0.35), base_heading_level=6, in_cell=True)
            # Remove the default empty first paragraph if we added content paragraphs
            paragraphs = cell.paragraphs
            if len(paragraphs) > 1 and not paragraphs[0].text and not paragraphs[0]._p.xpath('.//w:drawing'):
                first = paragraphs.pop(0)._p
                cell._tc.remove(first)

            for p in paragraphs:
                if has_factory_table:
                    p._p.style = factory_table_style_id()
                if is_header:
                    for run in p.runs:
                        run.bold = True
                        if header_color is not None:
                            run.font.color.rgb = header_color
        if container is doc:
            doc.add_paragraph()

    def render_list(list_node: dict[str, Any], container, available_cm: float, depth: int = 0, base_heading_level: int = 5):
        ordered = list_node.get('type') == 'orderedList'
        start_val = int((list_node.get('attrs') or {}).get('start') or 1)
        style_base = 'List Number' if ordered else 'List Bullet'
        level = min(depth + 1, 3)
        style_name = style_base + (f' {level}' if level > 1 else '')
        use_style = style_name if style_name in doc.styles else (style_base if style_base in doc.styles else None)

        for idx_item, item in enumerate(list_node.get('content') or []):
            if not isinstance(item, dict) or item.get('type') != 'listItem':
                continue
            item_blocks = item.get('content') or []
            first = True
            for sub in item_blocks:
                stype = sub.get('type')
                if stype in ('bulletList', 'orderedList'):
                    render_list(sub, container, max(1.0, available_cm - 0.55), depth + 1, base_heading_level)
                elif stype == 'table':
                    render_table(sub, container, max(1.0, available_cm - 0.55))
                elif stype == 'image':
                    p = container.add_paragraph()
                    p.paragraph_format.left_indent = Cm(0.55 * (depth + 1))
                    render_image(p, sub.get('attrs') or {}, max(1.0, available_cm - 0.55), container=container)
                else:
                    p = container.add_paragraph(style=use_style) if (first and use_style) else container.add_paragraph()
                    p.paragraph_format.left_indent = Cm(0.55 * (depth + 1))
                    if first and not use_style:
                        prefix = f'{start_val + idx_item}. ' if ordered else '• '
                        p.add_run(prefix)
                    render_inlines(p, sub.get('content') or [], max(1.0, available_cm - 0.55))
                    first = False

    def render_blocks(nodes: list[dict[str, Any]], container, available_cm: float, base_heading_level: int = 4, in_cell: bool = False):
        for node in nodes:
            if not isinstance(node, dict):
                continue
            ntype = node.get('type')
            if ntype == 'paragraph':
                children = node.get('content') or []
                if len(children) == 1 and children[0].get('type') == 'image':
                    p = container.add_paragraph(style=doc.styles['Factory Figure'] if (has_factory_figure and not in_cell) else None)
                    render_image(p, children[0].get('attrs') or {}, available_cm, container=None if in_cell else container, add_caption=not in_cell)
                else:
                    p = container.add_paragraph()
                    render_inlines(p, children, available_cm)
            elif ntype == 'heading':
                rel = int((node.get('attrs') or {}).get('level') or 3)
                target_lvl = base_heading_level + max(0, rel - 3)
                txt = _plain_text_of_node(node).strip()
                if txt:
                    if in_cell:
                        p = container.add_paragraph()
                        r = p.add_run(txt)
                        r.bold = True
                    else:
                        add_heading_safe(container, txt, target_lvl)
            elif ntype == 'image':
                p = container.add_paragraph(style=doc.styles['Factory Figure'] if (has_factory_figure and not in_cell) else None)
                render_image(p, node.get('attrs') or {}, available_cm, container=None if in_cell else container, add_caption=not in_cell)
            elif ntype == 'table':
                render_table(node, container, available_cm)
            elif ntype in ('bulletList', 'orderedList'):
                render_list(node, container, available_cm, depth=0, base_heading_level=base_heading_level)
            elif ntype == 'codeBlock':
                txt = _plain_text_of_node(node)
                p = container.add_paragraph(txt)
                if has_factory_code:
                    p.style = doc.styles['Factory Code']
                else:
                    for run in p.runs:
                        run.font.name = 'Consolas'
                        run.font.size = Pt(9.5)
            elif ntype == 'blockquote':
                render_blocks(node.get('content') or [], container, available_cm, base_heading_level, in_cell)
            elif ntype == 'horizontalRule':
                container.add_paragraph()

    def render_doc(tiptap_doc: dict[str, Any] | None, base_heading_level: int):
        if not isinstance(tiptap_doc, dict):
            return
        render_blocks(tiptap_doc.get('content') or [], doc, width_cm, base_heading_level=base_heading_level)

    # Walk frozen TOC nodes in order
    outline = snapshot.get('outline') or []
    deepest_level = max((int(entry.get('level') or 1) for entry in outline), default=1)
    for entry in outline:
        level = max(1, int(entry.get('level') or 1))
        title = entry.get('title') or '未命名章节'
        kind = entry.get('node_kind') or 'section'
        if kind == 'requirement':
            impl_tag = ''
            if delivery_kind != 'formal' and entry.get('implementation_status') == 'not_developed':
                impl_tag = '（未开发）'
            add_heading_safe(doc, title + impl_tag, level)
            if delivery_kind != 'formal' and entry.get('pending_items'):
                p_warn = doc.add_paragraph()
                r = p_warn.add_run('【待确认事项】' + '；'.join(entry['pending_items']))
                r.italic = True
                r.font.color.rgb = RGBColor(180, 83, 9)
            for sec_title, sec_key in (
                ('前提条件', 'preconditions'),
                ('需求说明', 'description'),
                ('约束及异常管理', 'constraints'),
            ):
                add_section_label(doc, sec_title)
                render_doc(entry.get(sec_key), base_heading_level=level + 1)
        else:
            add_heading_safe(doc, title, level)
            if entry.get('content'):
                render_doc(entry.get('content'), base_heading_level=level + 1)

    if toc_marker is not None:
        native_toc(doc, toc_marker, max_level=max(6, min(8, deepest_level)))
        settings = doc.settings.element
        update = settings.find(qn('w:updateFields'))
        if update is None:
            update = OxmlElement('w:updateFields')
            settings.append(update)
        update.set(qn('w:val'), 'true')

    doc.core_properties.title = snapshot.get('document_title') or snapshot.get('project_name') or '需求规格说明书'
    doc.core_properties.author = ''
    doc.core_properties.last_modified_by = ''
    out_path = Path(target)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(out_path)
    toc_mode = 'none'
    if toc_marker is not None:
        if os.environ.get('MF_SKIP_WORD_FIELD_REFRESH') == '1':
            toc_mode = 'native_multilevel_skipped'
        else:
            status = refresh_word_fields(out_path)
            toc_mode = f'native_multilevel_{status}'
            if status != 'updated':
                diagnostics.append(
                    diagnostic(
                        'WORD_TOC_UPDATE_REQUIRED',
                        '目录为原生Word目录，自动排版不可用或失败；请在Word中选择更新整个目录以显示准确页码',
                        'WARNING',
                    )
                )
    return {
        'template': identity,
        'headings': heading_count,
        'tables': table_count,
        'images': image_count,
        'diagnostics': diagnostics,
        'toc': toc_mode,
        'sha256': digest(out_path.read_bytes()),
    }
