"""Convert generated PRD Markdown and restore protected rich-text blocks."""
import re
from collections import Counter, defaultdict, deque

from .errors import FactoryError
from .prd_richtext import normalize_doc

TOKEN = re.compile(r'\[\[PRD_(?:ASSET|TABLE):[^\]\r\n]*\]\]')
TOKEN_PREFIX = re.compile(r'\[\[PRD_(?:ASSET|TABLE)', re.IGNORECASE)
MARK = re.compile(r'(\*\*|__|\x60+|\*|_)(.+?)\1')
LIST = re.compile(r'^\s*(?:(\d+)[.)]|[-+*])\s+(.+)$')
HEADING = re.compile(r'^(#{1,6})\s+(.+)$')
FENCE = re.compile(r'^([~]{3,}|[\x60]{3,})(.*)$')
TABLE_RULE = re.compile(r':?-+:?')


def structure_changed():
    return FactoryError('AI_STRUCTURE_CHANGED', '模型必须原样保留当前小节的图片和表格占位符')


def protect_blocks(doc):
    """Serialize editable text and keep the originals of all images and tables."""
    protected = []
    lines = []

    def visit(node):
        kind = node['type']
        if kind in ('table', 'image'):
            asset = node.get('attrs', {}).get('assetId')
            token = f'[[PRD_ASSET:{asset}]]' if kind == 'image' and asset else f'[[PRD_TABLE:{len(protected)}]]'
            protected.append((token, node))
            lines.extend(('\n', token, '\n'))
        elif kind == 'text':
            lines.append(node['text'])
        else:
            for child in node.get('content', []):
                visit(child)
            if kind in ('paragraph', 'heading', 'codeBlock', 'hardBreak', 'listItem'):
                lines.append('\n')

    visit(doc)
    return ''.join(lines).strip(), protected


def _inline(text):
    parts = []
    start = 0
    for match in MARK.finditer(text):
        if start < match.start():
            parts.append({'type': 'text', 'text': text[start:match.start()]})
        delimiter, value = match.groups()
        kind = 'code' if delimiter.startswith('\x60') else 'bold' if len(delimiter) == 2 else 'italic'
        parts.append({'type': 'text', 'text': value, 'marks': [{'type': kind}]})
        start = match.end()
    if start < len(text):
        parts.append({'type': 'text', 'text': text[start:]})
    return parts


def _paragraph(text):
    return {'type': 'paragraph', 'content': _inline(text)}


def _cells(line):
    line = line.strip().removeprefix('|')
    if line.endswith('|') and not line.endswith(r'\|'):
        line = line[:-1]
    return [cell.strip().replace(r'\|', '|') for cell in re.split(r'(?<!\\)\|', line)]


def _table_row(cells, *, header=False):
    kind = 'tableHeader' if header else 'tableCell'
    return {'type': 'tableRow', 'content': [{'type': kind, 'content': [_paragraph(cell)]} for cell in cells]}


def _table_header(lines, index):
    if index + 1 >= len(lines) or '|' not in lines[index]:
        return False
    rules = _cells(lines[index + 1])
    return len(rules) == len(_cells(lines[index])) and all(TABLE_RULE.fullmatch(rule) for rule in rules)


def markdown_to_tiptap_doc(markdown, protected=()):
    blocks = defaultdict(deque)
    for token, node in protected:
        blocks[token].append(node)
    if (Counter(TOKEN.findall(markdown)) != Counter(token for token, _ in protected)
            or TOKEN_PREFIX.search(TOKEN.sub('', markdown))):
        raise structure_changed()

    result = []
    lines = markdown.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index].strip()
        if not line:
            index += 1
            continue
        if line in blocks:
            result.append(blocks[line].popleft())
        elif fence := FENCE.fullmatch(line):
            marker, language = fence.groups()
            code = []
            index += 1
            closing = re.compile(re.escape(marker[0]) + '{' + str(len(marker)) + ',}')
            while index < len(lines) and not closing.fullmatch(lines[index].strip()):
                code.append(lines[index])
                index += 1
            result.append({'type': 'codeBlock', 'attrs': {'language': language.strip()},
                           'content': [{'type': 'text', 'text': '\n'.join(code)}]})
        elif heading := HEADING.fullmatch(line):
            result.append({'type': 'heading', 'attrs': {'level': len(heading[1])}, 'content': _inline(heading[2])})
        elif item := LIST.fullmatch(line):
            ordered = item[1] is not None
            entries = []
            start = int(item[1][:7]) if ordered else 1
            while item and (item[1] is not None) == ordered:
                entries.append({'type': 'listItem', 'content': [_paragraph(item[2])]})
                index += 1
                item = LIST.fullmatch(lines[index]) if index < len(lines) else None
            node = {'type': 'orderedList' if ordered else 'bulletList', 'content': entries}
            if ordered:
                node['attrs'] = {'start': start}
            result.append(node)
            continue
        elif _table_header(lines, index):
            cells = _cells(line)
            rows = [_table_row(cells, header=True)]
            index += 2
            while index < len(lines) and '|' in lines[index]:
                body = _cells(lines[index])
                rows.append(_table_row((body + [''] * len(cells))[:len(cells)]))
                index += 1
            result.append({'type': 'table', 'content': rows})
            continue
        else:
            paragraph = [line]
            index += 1
            while index < len(lines):
                following = lines[index].strip()
                if (not following or following in blocks or FENCE.fullmatch(following)
                        or HEADING.fullmatch(following) or LIST.fullmatch(following)
                        or _table_header(lines, index)):
                    break
                paragraph.append(following)
                index += 1
            result.append(_paragraph('\n'.join(paragraph)))
            continue
        index += 1

    if any(blocks.values()):
        raise structure_changed()
    return normalize_doc({'type': 'doc', 'content': result})
