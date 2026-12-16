"""High-fidelity offline DOCX parser and candidate extractor for PRD V1.1.0.

Preserves:
- Chinese multi-level headings (style name, outlineLvl, numbering)
- Inline marks (bold, italic, code, underline, strike, hyperlink, line breaks)
- Lists (ordered/unordered from word/numbering.xml)
- Complex tables (colspan via gridSpan, rowspan via vMerge, header rows, images & paragraphs inside cells)
- Embedded images with deduplication, thumbnails, and figure captions
- Explicit degradation diagnostics with source body-index locators
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from lxml import etree
from PIL import Image

from .errors import FactoryError
from .images import inspect_image
from .prd_richtext import empty_doc, extract_plain_text, merge_docs, normalize_doc, text_doc, unresolved_markers
from .storage import read_archive, safe_relative

PARSER_VERSION = 'prd-docx-v1'
DEFAULT_FILE_LIMIT = 50 * 1024**2
DEFAULT_EXPANDED_LIMIT = 200 * 1024**2
DEFAULT_MAX_IMAGES = 400
DEFAULT_MAX_BLOCKS = 30000

W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
W = '{' + W_NS + '}'
R = '{' + R_NS + '}'
A = '{' + A_NS + '}'

SECTION_PRECONDITIONS = 'preconditions'
SECTION_DESCRIPTION = 'description'
SECTION_CONSTRAINTS = 'constraints'

_CAPTION_RE = re.compile(r'^(图\s*[0-9一二三四五六七八九十]+|表\s*[0-9一二三四五六七八九十]+|Figure\s*\d+|Table\s*\d+)', re.I)
_HEADING_NUM_PREFIX_RE = re.compile(r'^\s*(?:第[一二三四五六七八九十百\d]+[章节条款]\s*|[0-9]+(?:\.[0-9]+)*[\s、.．]+|[（(][一二三四五六七八九十\d]+[）)]\s*|[一二三四五六七八九十]+[、.．]\s*)')


def _safe_xml(data: bytes) -> etree._Element:
    if len(data) > 20 * 1024**2 or b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper():
        raise FactoryError('PRD_XML_UNSAFE', '不支持或超出限制的 XML 内容')
    root = etree.fromstring(
        data,
        etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, huge_tree=False),
    )
    if root.getroottree().docinfo.doctype:
        raise FactoryError('PRD_XML_UNSAFE', '不允许包含 DOCTYPE 的文档')
    return root


def _parse_numbering(files: dict[str, bytes]) -> dict[str, dict[int, str]]:
    """Map numId -> {ilvl: 'ordered' | 'bullet'}."""
    if 'word/numbering.xml' not in files:
        return {}
    root = _safe_xml(files['word/numbering.xml'])
    abstract_map: dict[str, dict[int, str]] = {}
    for ab in root.findall(W + 'abstractNum'):
        aid = ab.get(W + 'abstractNumId')
        if not aid:
            continue
        levels: dict[int, str] = {}
        for lvl in ab.findall(W + 'lvl'):
            ilvl_raw = lvl.get(W + 'ilvl')
            if ilvl_raw is None:
                continue
            fmt_el = lvl.find(W + 'numFmt')
            fmt = (fmt_el.get(W + 'val', '') if fmt_el is not None else '').lower()
            levels[int(ilvl_raw)] = 'bullet' if fmt in ('bullet', 'none', '') else 'ordered'
        abstract_map[aid] = levels
    num_map: dict[str, dict[int, str]] = {}
    for num in root.findall(W + 'num'):
        nid = num.get(W + 'numId')
        ref = num.find(W + 'abstractNumId')
        if nid and ref is not None:
            aid = ref.get(W + 'val')
            if aid in abstract_map:
                num_map[nid] = abstract_map[aid]
    return num_map


def _parse_styles(files: dict[str, bytes]) -> tuple[dict[str, int], set[str]]:
    styles: dict[str, int] = {}
    numbered_styles: set[str] = set()
    if 'word/styles.xml' not in files:
        return styles, numbered_styles
    root = _safe_xml(files['word/styles.xml'])
    for style in root.findall(W + 'style'):
        sid = style.get(W + 'styleId')
        if not sid:
            continue
        if style.find('.//' + W + 'numPr') is not None:
            numbered_styles.add(sid)
        name_el = style.find(W + 'name')
        outline_el = style.find('.//' + W + 'outlineLvl')
        label = name_el.get(W + 'val', '') if name_el is not None else ''
        match = re.search(r'(?:heading|标题)\s*(\d)', label, re.I)
        level = None
        if outline_el is not None:
            try:
                val = int(outline_el.get(W + 'val', '9'))
                if 0 <= val <= 8:
                    level = val + 1
            except ValueError:
                pass
        if level is None and match:
            level = int(match.group(1))
        if level and 1 <= level <= 9:
            styles[sid] = level
    return styles, numbered_styles


def _parse_rels(files: dict[str, bytes]) -> dict[str, tuple[str, bool, str]]:
    rels: dict[str, tuple[str, bool, str]] = {}
    if 'word/_rels/document.xml.rels' not in files:
        return rels
    for rel in _safe_xml(files['word/_rels/document.xml.rels']):
        rid = rel.get('Id')
        if rid:
            rels[rid] = (rel.get('Target', ''), rel.get('TargetMode') == 'External', rel.get('Type', ''))
    return rels


def parse_docx(
    path: str | Path,
    output_dir: str | Path,
    *,
    file_limit: int = DEFAULT_FILE_LIMIT,
    expanded_limit: int = DEFAULT_EXPANDED_LIMIT,
    max_images: int = DEFAULT_MAX_IMAGES,
) -> dict[str, Any]:
    """Parse a DOCX file into structured outline blocks, rich Tiptap nodes, images, and diagnostics."""
    src_path = Path(path)
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    if src_path.stat().st_size > file_limit:
        raise FactoryError('PRD_FILE_LIMIT', f'文件大小超过限制 ({file_limit // (1024**2)} MiB)')

    files = read_archive(src_path, max_files=4000, max_bytes=expanded_limit)
    if any('vbaproject' in p.lower() for p in files):
        raise FactoryError('PRD_MACRO_UNSUPPORTED', '不支持包含宏的 Word 文档')
    if 'word/document.xml' not in files or '[Content_Types].xml' not in files:
        raise FactoryError('PRD_DOCX_INVALID', '不是有效的 DOCX 文档')

    document = _safe_xml(files['word/document.xml'])
    styles, numbered_styles = _parse_styles(files)
    numbering = _parse_numbering(files)
    rels = _parse_rels(files)

    body = document.find(W + 'body')
    if body is None:
        raise FactoryError('PRD_DOCX_INVALID', '缺少文档正文')

    images: list[dict[str, Any]] = []
    image_by_sha: dict[str, int] = {}
    diagnostics: list[dict[str, Any]] = []
    diag_seen: set[tuple[str, int | None]] = set()

    def add_diag(code: str, message: str, body_index: int | None = None, severity: str = 'WARNING'):
        key = (code, body_index)
        if key in diag_seen:
            return
        diag_seen.add(key)
        diagnostics.append({
            'code': code,
            'severity': severity,
            'message': message,
            'locator': {'body_index': body_index} if body_index is not None else {},
        })

    def register_image(data: bytes, caption: str, body_index: int) -> int | None:
        sha = hashlib.sha256(data).hexdigest()
        if sha in image_by_sha:
            idx = image_by_sha[sha]
            if caption and not images[idx].get('caption'):
                images[idx]['caption'] = caption
            return idx
        try:
            info = inspect_image(data)
        except FactoryError:
            add_diag('IMAGE_UNSUPPORTED_OR_INVALID', '存在无法识别或超限的嵌入图片', body_index)
            return None
        if info['format'] not in ('PNG', 'JPEG', 'WEBP', 'GIF'):
            # Convert unsupported formats like EMF/WMF/BMP if Pillow supports them, else warn
            try:
                with Image.open(io.BytesIO(data)) as im:
                    buf = io.BytesIO()
                    im.convert('RGBA' if 'A' in im.getbands() else 'RGB').save(buf, format='PNG')
                    data = buf.getvalue()
                    info = inspect_image(data)
            except Exception:
                add_diag('IMAGE_FORMAT_UNSUPPORTED', f"不支持的图片格式: {info.get('format')}", body_index)
                return None
        if len(images) >= max_images:
            raise FactoryError('PRD_IMAGE_LIMIT', f'文档内图片数量超过限制 ({max_images})')
        idx = len(images)
        image_by_sha[sha] = idx
        filename = f'image-{idx}'
        (out_dir / filename).write_bytes(data)
        thumb_name = filename + '.webp'
        try:
            with Image.open(io.BytesIO(data)) as im:
                im.thumbnail((480, 480))
                im.convert('RGB').save(out_dir / thumb_name, 'WEBP', quality=85)
        except Exception:
            thumb_name = filename
        images.append({
            'index': idx,
            'file': filename,
            'thumb': thumb_name,
            'sha256': sha,
            'width': info['width'],
            'height': info['height'],
            'mime': info['mime'],
            'caption': caption,
            'locator': {'body_index': body_index},
        })
        return idx

    def extract_blip_images(element: etree._Element, body_index: int, caption: str = '') -> list[dict[str, Any]]:
        nodes: list[dict[str, Any]] = []
        for blip in element.iter(A + 'blip'):
            rid = blip.get(R + 'embed') or blip.get(R + 'link')
            target, external, _ = rels.get(rid or '', ('', True, ''))
            if external:
                add_diag('EXTERNAL_IMAGE_NOT_FETCHED', f'跳过外部图片引用: {target or rid}', body_index)
                continue
            try:
                resource = safe_relative('word/' + unquote(target))
            except FactoryError:
                add_diag('IMAGE_REFERENCE_UNSAFE', f'跳过不安全的图片路径: {target}', body_index)
                continue
            if resource not in files:
                add_diag('IMAGE_REFERENCE_MISSING', f'缺少嵌入图片资源: {resource}', body_index)
                continue
            idx = register_image(files[resource], caption, body_index)
            if idx is not None:
                nodes.append({
                    'type': 'image',
                    'attrs': {
                        'assetId': f'img-{idx}',
                        'src': f'prd-asset://img-{idx}',
                        'alt': caption or f'图片 {idx + 1}',
                        'caption': caption,
                    },
                })
        return nodes

    def run_marks(r_el: etree._Element) -> list[dict[str, Any]]:
        marks: list[dict[str, Any]] = []
        rpr = r_el.find(W + 'rPr')
        if rpr is None:
            return marks
        def flag_on(tag: str) -> bool:
            el = rpr.find(W + tag)
            if el is None:
                return False
            val = el.get(W + 'val')
            return val not in ('0', 'false', 'none')
        if flag_on('b'):
            marks.append({'type': 'bold'})
        if flag_on('i'):
            marks.append({'type': 'italic'})
        if flag_on('u'):
            marks.append({'type': 'underline'})
        if flag_on('strike'):
            marks.append({'type': 'strike'})
        rfonts = rpr.find(W + 'rFonts')
        if rfonts is not None:
            font_name = (rfonts.get(W + 'ascii') or rfonts.get(W + 'hAnsi') or '').lower()
            if any(m in font_name for m in ('consolas', 'courier', 'mono', 'menlo')):
                marks.append({'type': 'code'})
        return marks

    def paragraph_inlines(p_el: etree._Element, body_index: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Return (inline_nodes, block_image_nodes) for a w:p element."""
        inlines: list[dict[str, Any]] = []
        img_nodes: list[dict[str, Any]] = []

        def emit_run(r_el: etree._Element, extra_marks: list[dict[str, Any]] | None = None):
            marks = run_marks(r_el) + (extra_marks or [])
            # Check for embedded images inside this run
            if r_el.find('.//' + A + 'blip') is not None:
                img_nodes.extend(extract_blip_images(r_el, body_index))
            buf: list[str] = []
            for child in r_el:
                if child.tag == W + 't':
                    buf.append(child.text or '')
                elif child.tag == W + 'tab':
                    buf.append('\t')
                elif child.tag in (W + 'br', W + 'cr'):
                    if buf:
                        txt = ''.join(buf)
                        node: dict[str, Any] = {'type': 'text', 'text': txt}
                        if marks:
                            node['marks'] = marks
                        inlines.append(node)
                        buf.clear()
                    inlines.append({'type': 'hardBreak'})
            if buf:
                txt = ''.join(buf)
                node = {'type': 'text', 'text': txt}
                if marks:
                    node['marks'] = marks
                inlines.append(node)

        for child in p_el:
            if child.tag == W + 'r':
                emit_run(child)
            elif child.tag == W + 'hyperlink':
                rid = child.get(R + 'id')
                href = ''
                if rid and rid in rels:
                    target, external, _ = rels[rid]
                    if external and target.startswith(('http://', 'https://', 'mailto:')):
                        href = target
                extra = [{'type': 'link', 'attrs': {'href': href}}] if href else []
                for sub_r in child.findall('.//' + W + 'r'):
                    emit_run(sub_r, extra)
            elif child.tag in (W + 'ins', W + 'smartTag', W + 'sdt'):
                for sub_r in child.findall('.//' + W + 'r'):
                    emit_run(sub_r)
        return inlines, img_nodes

    def plain_text_of(el: etree._Element) -> str:
        return ''.join(
            (e.text or '') if e.tag == W + 't'
            else '\n' if e.tag in (W + 'br', W + 'cr')
            else '\t' if e.tag == W + 'tab'
            else ''
            for e in el.iter()
        )

    def parse_table(tbl_el: etree._Element, body_index: int) -> dict[str, Any]:
        """Convert w:tbl to Tiptap table node preserving colspan, rowspan, header rows, and cell images."""
        if tbl_el.find('.//' + W + 'tbl') is not None:
            add_diag('NESTED_TABLE_FLATTENED', '表格内嵌套子表已展平处理，请核对', body_index)

        tr_list = tbl_el.findall(W + 'tr')
        # First pass: build raw grid with logical column indices and track vMerge spans
        grid_rows: list[list[dict[str, Any] | None]] = []
        active_vmerge: dict[int, dict[str, Any]] = {}  # col -> cell_meta dict
        max_cols = 0

        for r_idx, tr in enumerate(tr_list):
            is_header = tr.find('./' + W + 'trPr/' + W + 'tblHeader') is not None or r_idx == 0
            row_cells: list[dict[str, Any] | None] = []
            col = 0
            for tc in tr.findall(W + 'tc'):
                tc_pr = tc.find(W + 'tcPr')
                colspan = 1
                vmerge_state: str | None = None
                if tc_pr is not None:
                    gs = tc_pr.find(W + 'gridSpan')
                    if gs is not None:
                        try:
                            colspan = max(1, min(30, int(gs.get(W + 'val', '1'))))
                        except ValueError:
                            colspan = 1
                    vm = tc_pr.find(W + 'vMerge')
                    if vm is not None:
                        val = vm.get(W + 'val')
                        vmerge_state = 'restart' if val == 'restart' else 'continue'

                if vmerge_state == 'continue' and col in active_vmerge:
                    anchor = active_vmerge[col]
                    anchor['rowspan'] = min(100, anchor['rowspan'] + 1)
                    # Append any stray text/images in continuation cell to anchor just in case
                    extra_blocks = parse_cell_blocks(tc, body_index)
                    if extra_blocks and any(b.get('content') or b.get('type') == 'image' for b in extra_blocks):
                        anchor['blocks'].extend(extra_blocks)
                    for _ in range(colspan):
                        row_cells.append(None)
                    col += colspan
                    continue

                # Clear expired vmerge entries for spanned columns
                for c in range(col, col + colspan):
                    active_vmerge.pop(c, None)

                cell_blocks = parse_cell_blocks(tc, body_index)
                cell_meta = {
                    'type': 'tableHeader' if is_header else 'tableCell',
                    'colspan': colspan,
                    'rowspan': 1,
                    'blocks': cell_blocks or [{'type': 'paragraph'}],
                }
                row_cells.append(cell_meta)
                for _ in range(colspan - 1):
                    row_cells.append(None)
                if vmerge_state == 'restart':
                    for c in range(col, col + colspan):
                        active_vmerge[c] = cell_meta
                col += colspan
            max_cols = max(max_cols, col)
            grid_rows.append(row_cells)

        # Convert grid_rows into Tiptap tableRow nodes
        tiptap_rows: list[dict[str, Any]] = []
        for row_cells in grid_rows:
            t_cells: list[dict[str, Any]] = []
            for cell_meta in row_cells:
                if cell_meta is None:
                    continue
                attrs: dict[str, Any] = {}
                if cell_meta['colspan'] > 1:
                    attrs['colspan'] = cell_meta['colspan']
                if cell_meta['rowspan'] > 1:
                    attrs['rowspan'] = cell_meta['rowspan']
                cell_node: dict[str, Any] = {
                    'type': cell_meta['type'],
                    'content': cell_meta['blocks'],
                }
                if attrs:
                    cell_node['attrs'] = attrs
                t_cells.append(cell_node)
            if t_cells:
                tiptap_rows.append({'type': 'tableRow', 'content': t_cells})
        return {'type': 'table', 'content': tiptap_rows}

    def parse_cell_blocks(tc_el: etree._Element, body_index: int) -> list[dict[str, Any]]:
        blocks: list[dict[str, Any]] = []
        for child in tc_el:
            if child.tag == W + 'p':
                inlines, imgs = paragraph_inlines(child, body_index)
                if inlines:
                    blocks.append({'type': 'paragraph', 'content': inlines})
                for img in imgs:
                    blocks.append(img)
            elif child.tag == W + 'tbl':
                # Flatten nested table rows as paragraphs
                for sub_tr in child.findall(W + 'tr'):
                    cells_txt = [plain_text_of(sub_tc).strip() for sub_tc in sub_tr.findall(W + 'tc')]
                    line = ' | '.join(c for c in cells_txt if c)
                    if line:
                        blocks.append({'type': 'paragraph', 'content': [{'type': 'text', 'text': line}]})
        return blocks

    body_children = list(body)
    raw_blocks: list[dict[str, Any]] = []
    skip_indices: set[int] = set()

    for idx, node in enumerate(body_children):
        if idx in skip_indices:
            continue
        if len(raw_blocks) >= DEFAULT_MAX_BLOCKS:
            raise FactoryError('PRD_CONTENT_LIMIT', '文档解析块数超过限制')
        if node.tag == W + 'p':
            p_pr = node.find(W + 'pPr')
            style_el = p_pr.find(W + 'pStyle') if p_pr is not None else None
            outline_el = p_pr.find(W + 'outlineLvl') if p_pr is not None else None
            style_id = style_el.get(W + 'val') if style_el is not None else None
            level = styles.get(style_id) if style_id else None
            if outline_el is not None:
                try:
                    val = int(outline_el.get(W + 'val', '9'))
                    if 0 <= val <= 8:
                        level = val + 1
                except ValueError:
                    pass
            inlines, imgs = paragraph_inlines(node, idx)
            plain = plain_text_of(node).strip()

            # Check if next paragraph is a caption for images in this paragraph
            caption = ''
            if imgs and idx + 1 < len(body_children) and body_children[idx + 1].tag == W + 'p':
                nxt = plain_text_of(body_children[idx + 1]).strip()
                if _CAPTION_RE.match(nxt) and body_children[idx + 1].find('.//' + A + 'blip') is None:
                    caption = nxt[:1000]
                    skip_indices.add(idx + 1)
                    for img in imgs:
                        img['attrs']['caption'] = caption
                        img['attrs']['alt'] = caption
                        aid = img['attrs'].get('assetId', '')
                        if aid.startswith('img-'):
                            try:
                                images[int(aid[4:])]['caption'] = caption
                            except (ValueError, IndexError):
                                pass

            if level and 1 <= level <= 9 and plain:
                raw_blocks.append({
                    'kind': 'heading',
                    'level': level,
                    'text': plain,
                    'locator': {'body_index': idx},
                })
                for img in imgs:
                    raw_blocks.append({'kind': 'image', 'node': img, 'locator': {'body_index': idx}})
                continue

            # Check list numbering
            num_pr = p_pr.find(W + 'numPr') if p_pr is not None else None
            list_kind: str | None = None
            list_level = 0
            if num_pr is not None:
                num_id_el = num_pr.find(W + 'numId')
                ilvl_el = num_pr.find(W + 'ilvl')
                nid = num_id_el.get(W + 'val') if num_id_el is not None else None
                ilvl = int(ilvl_el.get(W + 'val', '0')) if ilvl_el is not None else 0
                if nid and nid != '0':
                    list_kind = numbering.get(nid, {}).get(ilvl, 'bullet')
                    list_level = ilvl
            elif style_id and style_id in numbered_styles:
                list_kind = 'ordered'

            if inlines:
                if list_kind:
                    raw_blocks.append({
                        'kind': 'list_item',
                        'list_kind': list_kind,
                        'list_level': list_level,
                        'node': {'type': 'paragraph', 'content': inlines},
                        'text': plain,
                        'locator': {'body_index': idx},
                    })
                else:
                    raw_blocks.append({
                        'kind': 'paragraph',
                        'node': {'type': 'paragraph', 'content': inlines},
                        'text': plain,
                        'locator': {'body_index': idx},
                    })
            for img in imgs:
                raw_blocks.append({'kind': 'image', 'node': img, 'locator': {'body_index': idx}})
        elif node.tag == W + 'tbl':
            tbl_node = parse_table(node, idx)
            raw_blocks.append({
                'kind': 'table',
                'node': tbl_node,
                'text': plain_text_of(node).strip()[:400],
                'locator': {'body_index': idx},
            })
        elif node.tag != W + 'sectPr':
            add_diag('DOCUMENT_STRUCTURE_UNSUPPORTED', f'未识别的文档顶层结构: {etree.QName(node).localname}', idx)

    # Document-wide degradation diagnostics
    if any(p.startswith('word/embeddings/') for p in files):
        add_diag('EMBEDDED_OBJECT_NOT_IMPORTED', '文档包含嵌入对象(OLE/附件)，请人工核对是否需要补录')
    if any(document.find('.//' + W + tag) is not None for tag in ('footnoteReference', 'endnoteReference', 'commentReference', 'commentRangeStart')):
        add_diag('FOOTNOTE_ENDNOTE_OR_COMMENT_NOT_IMPORTED', '文档包含脚注、尾注或批注，未自动导入正文')
    tags = {etree.QName(e).localname for e in document.iter() if isinstance(e.tag, str)}
    if tags & {'chart', 'relIds', 'graphicFrame'}:
        add_diag('CHART_OR_SMARTART_NOT_IMPORTED', '文档包含图表或 SmartArt 图形，建议截图后以图片形式补录')
    if tags & {'wsp', 'txbxContent', 'pict'}:
        add_diag('FLOATING_SHAPE_OR_FLOWCHART_REQUIRES_REVIEW', '文档包含浮动图形/文本框/矢量流程图，请核对是否需要补录截图')
    if tags & {'ins', 'del'}:
        add_diag('TRACKED_CHANGES_PRESENT', '文档包含 Word 修订痕迹，请核对提取结果')
    if not raw_blocks:
        add_diag('NO_CONTENT_EXTRACTED', '未从文档中提取到有效内容')

    return {
        'parser_version': PARSER_VERSION,
        'blocks': raw_blocks,
        'images': images,
        'diagnostics': diagnostics,
    }


def blocks_to_tiptap_doc(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    """Group sequential raw blocks (including list_items) into a normalized Tiptap JSON doc."""
    content: list[dict[str, Any]] = []
    i = 0
    while i < len(blocks):
        b = blocks[i]
        kind = b.get('kind')
        if kind == 'list_item':
            list_kind = b.get('list_kind', 'bullet')
            list_type = 'orderedList' if list_kind == 'ordered' else 'bulletList'
            items: list[dict[str, Any]] = []
            while i < len(blocks) and blocks[i].get('kind') == 'list_item' and blocks[i].get('list_kind') == list_kind:
                items.append({'type': 'listItem', 'content': [blocks[i]['node']]})
                i += 1
            list_node: dict[str, Any] = {'type': list_type, 'content': items}
            if list_type == 'orderedList':
                list_node['attrs'] = {'start': 1}
            content.append(list_node)
            continue
        if kind == 'heading':
            lvl = max(2, min(6, int(b.get('level') or 3)))
            content.append({
                'type': 'heading',
                'attrs': {'level': lvl},
                'content': [{'type': 'text', 'text': b.get('text') or ''}],
            })
        elif kind in ('paragraph', 'table', 'image') and b.get('node'):
            content.append(b['node'])
        i += 1
    return normalize_doc({'type': 'doc', 'content': content or [{'type': 'paragraph'}]})


def _clean_heading_title(title: str) -> str:
    cleaned = _HEADING_NUM_PREFIX_RE.sub('', (title or '').strip()).strip()
    return cleaned or (title or '').strip()


DEFAULT_IMPORT_RULES = {
    'preconditions_headings': ['前提条件', '前置条件', '使用前提', '前提'],
    'description_headings': ['需求说明', '功能说明', '需求描述', '详细说明', '功能需求'],
    'constraints_headings': ['约束及异常管理', '约束与异常管理', '约束及异常处理', '异常处理', '约束条件', '约束说明'],
    'historical_description_headings': ['需求概述', '输入输出', '主要流程描述', '业务流程', '流程描述', '需求背景', '需求目标', '交互说明', '页面交互', '功能详情'],
    'container_ignore_headings': ['需求说明'],
    'not_developed_keywords': ['未开发'],
    'pending_confirmation_keywords': ['待确认', '待补充', '待验证'],
}
RULE_SECTIONS = {
    'preconditions_headings': SECTION_PRECONDITIONS,
    'description_headings': SECTION_DESCRIPTION,
    'constraints_headings': SECTION_CONSTRAINTS,
    'historical_description_headings': 'description_historical',
}
IMPORT_RULE_LIMITS = {
    'preconditions_headings': (1, 50),
    'description_headings': (1, 50),
    'constraints_headings': (1, 50),
    'historical_description_headings': (0, 80),
    'container_ignore_headings': (0, 50),
    'not_developed_keywords': (0, 30),
    'pending_confirmation_keywords': (0, 30),
}


def normalize_import_rules(raw: dict[str, Any] | None) -> dict[str, list[str]]:
    if raw is None:
        raw = DEFAULT_IMPORT_RULES
    if not isinstance(raw, dict) or raw.keys() != IMPORT_RULE_LIMITS.keys():
        raise FactoryError('INPUT_INVALID', '导入规则字段不完整或包含未知字段')
    rules = {}
    for key, (minimum, maximum) in IMPORT_RULE_LIMITS.items():
        words = raw[key]
        if not isinstance(words, list) or not minimum <= len(words) <= maximum:
            raise FactoryError('INPUT_INVALID', f'{key} 词条数量无效')
        if any(not isinstance(word, str) or len(word) > 40 or not word.strip() for word in words):
            raise FactoryError('INPUT_INVALID', f'{key} 包含无效词条')
        rules[key] = list(dict.fromkeys(word.strip() for word in words))
    return rules


def extract_candidates(
    parsed: dict[str, Any],
    *,
    filename: str = '',
    product_line: str = '',
    rules: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Build source outline sections and mapped PRD subfeature candidates from parsed DOCX blocks.

    Returns (outline_sections, candidates).
    """
    blocks = parsed.get('blocks') or []
    config = normalize_import_rules(rules)
    section_by_heading = {
        _clean_heading_title(heading).replace(' ', ''): section
        for key, section in reversed(RULE_SECTIONS.items())
        for heading in config[key]
    }
    not_developed = config['not_developed_keywords']
    pending_words = config['pending_confirmation_keywords']
    custom_pending_words = set(pending_words) - set(DEFAULT_IMPORT_RULES['pending_confirmation_keywords'])
    custom_not_developed = set(not_developed) - set(DEFAULT_IMPORT_RULES['not_developed_keywords'])
    file_not_developed = any(word in filename for word in not_developed)
    ignored_headings = {_clean_heading_title(title).replace(' ', '') for title in config['container_ignore_headings']}

    # Build a flat list of heading sections with their heading path and owned body blocks
    sections: list[dict[str, Any]] = []
    heading_stack: list[tuple[int, str]] = []
    current_blocks: list[dict[str, Any]] = []
    current_heading: dict[str, Any] | None = None

    def flush_section():
        nonlocal current_heading, current_blocks
        if current_heading is not None:
            sections.append({
                **current_heading,
                'blocks': current_blocks,
            })
        elif current_blocks:
            sections.append({
                'level': 0,
                'title': _clean_heading_title(Path(filename).stem) if filename else '文档正文',
                'raw_title': Path(filename).stem if filename else '文档正文',
                'path': [],
                'locator': current_blocks[0].get('locator') or {},
                'blocks': current_blocks,
            })
        current_blocks = []

    for b in blocks:
        if b.get('kind') == 'heading':
            flush_section()
            lvl = int(b.get('level') or 1)
            raw_title = (b.get('text') or '').strip()
            clean_title = _clean_heading_title(raw_title)
            while heading_stack and heading_stack[-1][0] >= lvl:
                heading_stack.pop()
            heading_stack.append((lvl, clean_title))
            current_heading = {
                'level': lvl,
                'title': clean_title,
                'raw_title': raw_title,
                'path': [t for _, t in heading_stack],
                'locator': b.get('locator') or {},
            }
        else:
            current_blocks.append(b)
    flush_section()

    # Group child sections into subfeature candidates
    # A parent heading whose direct child headings match the 3 fixed sections (or historical sections)
    # becomes a subfeature candidate!
    by_parent_path: dict[tuple[str, ...], list[dict[str, Any]]] = {}
    for sec in sections:
        path = tuple(sec['path'])
        if len(path) >= 2:
            parent = path[:-1]
            by_parent_path.setdefault(parent, []).append(sec)

    candidates: list[dict[str, Any]] = []
    consumed_paths: set[tuple[str, ...]] = set()

    for sec in sections:
        path = tuple(sec['path'])
        if not path or path in consumed_paths:
            continue
        children = by_parent_path.get(path, [])
        if not children:
            continue
        classified = [
            (child, section_by_heading.get(_clean_heading_title(child['title']).replace(' ', '')))
            for child in children
        ]
        matched = [c for c in classified if c[1] is not None]
        if not matched:
            continue
        # Only treat as a subfeature if it has at least 2 recognized sections OR has description+constraints OR preconditions+description
        kinds = {k for _, k in matched}
        if not (
            (SECTION_PRECONDITIONS in kinds and SECTION_DESCRIPTION in kinds)
            or (SECTION_DESCRIPTION in kinds and SECTION_CONSTRAINTS in kinds)
            or ('description_historical' in kinds and len(matched) >= 2)
        ):
            continue

        pre_blocks: list[dict[str, Any]] = []
        desc_blocks: list[dict[str, Any]] = []
        cons_blocks: list[dict[str, Any]] = []
        pending_items: list[str] = []
        is_historical = 'description_historical' in kinds and SECTION_DESCRIPTION not in kinds

        # Include any intro blocks directly under the subfeature heading into description
        if sec['blocks']:
            desc_blocks.extend(sec['blocks'])

        for child, ckind in classified:
            child_path = tuple(child['path'])
            consumed_paths.add(child_path)
            if ckind == SECTION_PRECONDITIONS:
                pre_blocks.extend(child['blocks'])
            elif ckind == SECTION_DESCRIPTION:
                desc_blocks.extend(child['blocks'])
            elif ckind == SECTION_CONSTRAINTS:
                cons_blocks.extend(child['blocks'])
            elif ckind == 'description_historical':
                # Preserve historical sub-heading as an H4 inside description
                desc_blocks.append({
                    'kind': 'heading',
                    'level': 4,
                    'text': child['title'],
                    'locator': child['locator'],
                })
                desc_blocks.extend(child['blocks'])
            else:
                # Unclassified sibling under subfeature: keep in description with heading so nothing is dropped
                desc_blocks.append({
                    'kind': 'heading',
                    'level': 4,
                    'text': child['title'],
                    'locator': child['locator'],
                })
                desc_blocks.extend(child['blocks'])

        if SECTION_PRECONDITIONS not in kinds:
            pending_items.append('缺少「前提条件」小节，请补充或明确填写「无」')
        if SECTION_CONSTRAINTS not in kinds:
            pending_items.append('缺少「约束及异常管理」小节，请补充或明确填写「无」')

        # Derive module & submodule from ancestor path (ignoring top doc title & '需求说明' container)
        ancestors = [p for p in path[:-1] if p.replace(' ', '') not in ignored_headings and not p.endswith('需求规格说明书')]
        module_name = ancestors[0] if len(ancestors) >= 1 else (product_line or '默认模块')
        submodule_path = ancestors[1:]
        submodule_name = ' / '.join(submodule_path)
        title = path[-1]
        documents = {
            'preconditions': blocks_to_tiptap_doc(pre_blocks) if pre_blocks else empty_doc(),
            'description': blocks_to_tiptap_doc(desc_blocks) if desc_blocks else empty_doc(),
            'constraints': blocks_to_tiptap_doc(cons_blocks) if cons_blocks else empty_doc(),
        }
        flags = unresolved_markers(title, pending_words)
        # Explicit custom keywords also match plain text in file names, headings and body.
        flags.extend(label for label in [filename, *path] if any(word in label for word in custom_pending_words))
        for content in documents.values():
            body_text = extract_plain_text(content)
            flags.extend(unresolved_markers(body_text, pending_words))
            flags.extend(line.strip() for line in body_text.splitlines() if any(word in line for word in custom_pending_words))
        pending_items = list(dict.fromkeys([*pending_items, *flags]))
        not_dev = file_not_developed or any(word in heading for heading in path for word in not_developed)

        candidates.append({
            'title': title,
            'module_name': module_name,
            'submodule_name': submodule_name,
            'submodule_path': submodule_path,
            'source_path': ' / '.join(path),
            'source_locator': sec['locator'],
            'mapping_mode': 'historical_merged' if is_historical else 'three_section',
            'implementation_status': 'not_developed' if not_dev else ('pending_confirmation' if pending_items else 'implemented'),
            **documents,
            'pending_items': pending_items,
            'diagnostics': [],
        })
        consumed_paths.add(path)

    # Fallback: if no structured 3-section/historical subfeatures were detected (e.g. single-feature legacy PRD like 系统日志（未开发）.docx)
    if not candidates and sections:
        all_desc_blocks: list[dict[str, Any]] = []
        for sec in sections:
            if sec['title']:
                all_desc_blocks.append({'kind': 'heading', 'level': 4, 'text': sec['title'], 'locator': sec['locator']})
            all_desc_blocks.extend(sec['blocks'])
        stem = _clean_heading_title(Path(filename).stem) if filename else '未命名需求'
        candidates.append({
            'title': stem,
            'module_name': product_line or '待归类模块',
            'submodule_name': '',
            'submodule_path': [],
            'source_path': stem,
            'source_locator': sections[0].get('locator') or {},
            'mapping_mode': 'single_document_fallback',
            'implementation_status': 'not_developed' if file_not_developed or any(
                word in sec['title'] for sec in sections for word in custom_not_developed
            ) else 'pending_confirmation',
            'preconditions': empty_doc(),
            'description': blocks_to_tiptap_doc(all_desc_blocks),
            'constraints': empty_doc(),
            'pending_items': ['未检测到标准三节结构，已归入「需求说明」，请人工拆分并补充前提条件与约束'],
            'diagnostics': [],
        })

    outline_preview = [
        {
            'index': i,
            'level': s['level'],
            'title': s['title'],
            'raw_title': s['raw_title'],
            'path': ' / '.join(s['path']),
            'locator': s['locator'],
            'block_count': len(s['blocks']),
            'preview': ' '.join(
                (b.get('text') or '') for b in s['blocks'][:4] if b.get('text')
            )[:240],
        }
        for i, s in enumerate(sections)
    ]
    return outline_preview, candidates


def main():
    source, destination = sys.argv[1], sys.argv[2]
    filename = sys.argv[3] if len(sys.argv) > 3 else Path(source).name
    product_line = sys.argv[4] if len(sys.argv) > 4 else ''
    if sys.platform != 'win32':
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (1024 * 1024**2, 1024 * 1024**2))
        resource.setrlimit(resource.RLIMIT_CPU, (90, 90))
    out = Path(destination)
    out.mkdir(parents=True, exist_ok=True)
    try:
        parsed = parse_docx(source, out)
        rules_path = out / 'rules.json'
        rules = json.loads(rules_path.read_text(encoding='utf-8')) if rules_path.exists() else None
        outline, candidates = extract_candidates(parsed, filename=filename, product_line=product_line, rules=rules)
        payload = {
            'ok': True,
            'parser_version': parsed['parser_version'],
            'images': parsed['images'],
            'diagnostics': parsed['diagnostics'],
            'outline': outline,
            'candidates': candidates,
        }
    except Exception as exc:
        payload = {
            'ok': False,
            'error_code': exc.code if isinstance(exc, FactoryError) else 'PRD_PARSE_FAILED',
            'error_message': str(exc) if isinstance(exc, FactoryError) else 'DOCX 解析失败',
        }
    (out / 'result.json').write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
