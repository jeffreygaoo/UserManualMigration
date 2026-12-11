"""Structured Tiptap/ProseMirror rich-text JSON helpers for PRD authoring and delivery."""
from __future__ import annotations

import copy
import re
from typing import Any

from .errors import FactoryError

MAX_NODE_COUNT = 25000
MAX_JSON_DEPTH = 48

ALLOWED_NODES = frozenset({
    'doc', 'paragraph', 'heading', 'text', 'hardBreak', 'horizontalRule',
    'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock',
    'table', 'tableRow', 'tableHeader', 'tableCell', 'image',
})
ALLOWED_MARKS = frozenset({'bold', 'italic', 'code', 'link', 'underline', 'strike'})


def empty_doc() -> dict[str, Any]:
    return {'type': 'doc', 'content': [{'type': 'paragraph'}]}


def text_doc(text: str) -> dict[str, Any]:
    lines = [line for line in (text or '').splitlines()]
    if not lines:
        return empty_doc()
    content = []
    for line in lines:
        if line:
            content.append({'type': 'paragraph', 'content': [{'type': 'text', 'text': line}]})
        else:
            content.append({'type': 'paragraph'})
    return {'type': 'doc', 'content': content}


def normalize_doc(value: Any) -> dict[str, Any]:
    """Validate and normalize a Tiptap/ProseMirror JSON document."""
    if value is None or value == '':
        return empty_doc()
    if isinstance(value, str):
        return text_doc(value)
    if not isinstance(value, dict) or value.get('type') != 'doc':
        raise FactoryError('INPUT_INVALID', '富文本内容必须为有效的结构化文档 JSON')
    state = {'count': 0}

    def clean_mark(mark: Any) -> dict[str, Any] | None:
        if not isinstance(mark, dict):
            return None
        mtype = mark.get('type')
        if mtype not in ALLOWED_MARKS:
            return None
        if mtype == 'link':
            href = str((mark.get('attrs') or {}).get('href') or '').strip()
            if not href or href.lower().startswith(('javascript:', 'data:', 'vbscript:')):
                return None
            return {'type': 'link', 'attrs': {'href': href[:2000]}}
        return {'type': mtype}

    def clean_node(node: Any, depth: int) -> dict[str, Any] | None:
        if depth > MAX_JSON_DEPTH:
            raise FactoryError('INPUT_INVALID', '富文本嵌套层级过深')
        if not isinstance(node, dict):
            return None
        ntype = node.get('type')
        if ntype not in ALLOWED_NODES:
            return None
        state['count'] += 1
        if state['count'] > MAX_NODE_COUNT:
            raise FactoryError('INPUT_INVALID', '富文本节点数量超出限制')
        out: dict[str, Any] = {'type': ntype}
        attrs = node.get('attrs') if isinstance(node.get('attrs'), dict) else {}
        if ntype == 'text':
            txt = str(node.get('text') or '')
            if not txt:
                return None
            out['text'] = txt
            if isinstance(node.get('marks'), list):
                marks = [m for m in (clean_mark(x) for x in node['marks']) if m]
                if marks:
                    out['marks'] = marks
            return out
        if ntype == 'heading':
            lvl = int(attrs.get('level') or 3)
            out['attrs'] = {'level': max(1, min(6, lvl))}
        elif ntype == 'orderedList':
            start = attrs.get('start', 1)
            try:
                start_i = max(1, min(1000000, int(start)))
            except (TypeError, ValueError):
                start_i = 1
            out['attrs'] = {'start': start_i}
        elif ntype == 'codeBlock':
            lang = str(attrs.get('language') or '').strip()[:40]
            if lang:
                out['attrs'] = {'language': lang}
        elif ntype in ('tableCell', 'tableHeader'):
            try:
                cs = max(1, min(30, int(attrs.get('colspan') or 1)))
                rs = max(1, min(100, int(attrs.get('rowspan') or 1)))
            except (TypeError, ValueError):
                cs, rs = 1, 1
            cell_attrs: dict[str, Any] = {}
            if cs > 1:
                cell_attrs['colspan'] = cs
            if rs > 1:
                cell_attrs['rowspan'] = rs
            if cell_attrs:
                out['attrs'] = cell_attrs
        elif ntype == 'image':
            asset_id = str(attrs.get('assetId') or attrs.get('asset_id') or '').strip()
            src = str(attrs.get('src') or '').strip()
            alt = str(attrs.get('alt') or '').strip()[:1000]
            caption = str(attrs.get('caption') or alt or '').strip()[:1000]
            if not asset_id and src.startswith('prd-asset://'):
                asset_id = src[len('prd-asset://'):].strip()
            img_attrs: dict[str, Any] = {}
            if asset_id:
                img_attrs['assetId'] = asset_id
                img_attrs['src'] = f'prd-asset://{asset_id}'
            elif src:
                img_attrs['src'] = src[:2000]
            if alt:
                img_attrs['alt'] = alt
            if caption:
                img_attrs['caption'] = caption
            out['attrs'] = img_attrs
            return out
        if isinstance(node.get('content'), list):
            children = [c for c in (clean_node(x, depth + 1) for x in node['content']) if c]
            if children:
                out['content'] = children
        if ntype in ('tableCell', 'tableHeader') and 'content' not in out:
            out['content'] = [{'type': 'paragraph'}]
        return out

    cleaned = clean_node(value, 0)
    if not cleaned or not cleaned.get('content'):
        return empty_doc()
    return cleaned


def extract_plain_text(doc: Any) -> str:
    """Extract readable plain text from a Tiptap JSON document."""
    if not isinstance(doc, dict):
        return str(doc or '')
    parts: list[str] = []

    def walk(node: Any):
        if not isinstance(node, dict):
            return
        ntype = node.get('type')
        if ntype == 'text':
            parts.append(str(node.get('text') or ''))
            return
        if ntype == 'hardBreak':
            parts.append('\n')
            return
        if ntype == 'image':
            cap = (node.get('attrs') or {}).get('caption') or (node.get('attrs') or {}).get('alt') or ''
            if cap:
                parts.append(f'[图: {cap}]')
            return
        for child in node.get('content') or []:
            walk(child)
        if ntype in ('paragraph', 'heading', 'listItem', 'codeBlock', 'tableRow'):
            parts.append('\n')

    walk(doc)
    return re.sub(r'\n{3,}', '\n\n', ''.join(parts)).strip()


def unresolved_markers(text: str, keywords: list[str] | None = None) -> list[str]:
    """Recognize explicit review markers while leaving ordinary prose intact."""
    if keywords is None:
        keywords = ['待确认', '待补充', '待验证']
    if not keywords:
        return []
    marker = '(?:' + '|'.join(re.escape(word) for word in keywords) + ')'
    pattern = rf'(^\s*[【\[（(]?\s*{marker}(?:\s*[:：】\]）)]|\s*$)|[（(【\[]{marker}[）)】\]]|[。；;]\s*{marker}[:：])'
    return list(dict.fromkeys(
        line.strip()
        for line in text.splitlines()
        if re.search(pattern, line)
    ))


def extract_asset_ids(doc: Any) -> list[str]:
    """Return ordered unique prd asset IDs referenced by image nodes."""
    seen: set[str] = set()
    ordered: list[str] = []

    def walk(node: Any):
        if not isinstance(node, dict):
            return
        if node.get('type') == 'image':
            attrs = node.get('attrs') or {}
            aid = str(attrs.get('assetId') or '').strip()
            if not aid:
                src = str(attrs.get('src') or '')
                if src.startswith('prd-asset://'):
                    aid = src[len('prd-asset://'):].strip()
                elif '/prd/assets/' in src:
                    m = re.search(r'/prd/assets/(pas_[0-9a-f]{32})', src)
                    if m:
                        aid = m.group(1)
            if aid and aid not in seen:
                seen.add(aid)
                ordered.append(aid)
            return
        for child in node.get('content') or []:
            walk(child)

    walk(doc)
    return ordered


def remap_asset_ids(doc: dict[str, Any], mapping: dict[str, str]) -> dict[str, Any]:
    """Return a deep copy of doc with image assetIds remapped using mapping."""
    cloned = copy.deepcopy(doc)

    def walk(node: Any):
        if not isinstance(node, dict):
            return
        if node.get('type') == 'image':
            attrs = node.setdefault('attrs', {})
            aid = str(attrs.get('assetId') or '').strip()
            if not aid and str(attrs.get('src') or '').startswith('prd-asset://'):
                aid = str(attrs['src'])[len('prd-asset://'):].strip()
            if aid in mapping:
                new_id = mapping[aid]
                attrs['assetId'] = new_id
                attrs['src'] = f'prd-asset://{new_id}'
            return
        for child in node.get('content') or []:
            walk(child)

    walk(cloned)
    return cloned


def count_images_and_tables(doc: Any) -> tuple[int, int]:
    images = 0
    tables = 0

    def walk(node: Any):
        nonlocal images, tables
        if not isinstance(node, dict):
            return
        t = node.get('type')
        if t == 'image':
            images += 1
            return
        if t == 'table':
            tables += 1
        for child in node.get('content') or []:
            walk(child)

    walk(doc)
    return images, tables


def has_substantive_content(doc: Any, *, allow_explicit_none: bool = False) -> bool:
    """Check whether a section has substantive content (text, table, or image).

    For preconditions/constraints, explicit '无' (or '无。') is accepted as substantive.
    Placeholder strings like '待补充', 'TBD', 'TODO', '待确认' are rejected.
    """
    imgs, tbls = count_images_and_tables(doc)
    if imgs > 0 or tbls > 0:
        return True
    plain = extract_plain_text(doc).strip()
    if not plain:
        return False
    compact = re.sub(r'[\s。.,，；;：:！!？?]+', '', plain).lower()
    if not compact:
        return False
    if compact in ('待补充', '待完善', '待确认', 'tbd', 'todo', 'xxx', '暂无内容', '空'):
        return False
    if compact in ('无', '暂无', 'none', 'n/a'):
        return allow_explicit_none
    return True


def merge_docs(docs: list[dict[str, Any]]) -> dict[str, Any]:
    """Concatenate multiple Tiptap docs into a single doc."""
    content: list[dict[str, Any]] = []
    for doc in docs:
        if not isinstance(doc, dict):
            continue
        nodes = doc.get('content') or []
        for node in nodes:
            if node.get('type') == 'paragraph' and not node.get('content'):
                continue
            content.append(copy.deepcopy(node))
    return {'type': 'doc', 'content': content or [{'type': 'paragraph'}]}
