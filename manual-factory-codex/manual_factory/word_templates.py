"""Versioned, administrator-owned Word templates. Client paths are never accepted."""
import io
import json
import re
from pathlib import Path

from .errors import FactoryError
from .storage import digest

ROOT = Path(__file__).with_name('resources') / 'word'
CURRENT = 'manual-zh-v3'
BUILTINS = ((CURRENT, '内置中文手册'), ('manual-zh-v4', '内置用户操作手册'))
SELECTABLE = frozenset(item[0] for item in BUILTINS)
RENDERER = 3


def load_template(identity=None, data=None):
    identifier = (identity or {}).get('id', CURRENT)
    if re.fullmatch(r'wt_[0-9a-f]{32}',identifier):
        if data is None: raise FactoryError('WORD_TEMPLATE_MISSING','Frozen custom Word template is unavailable')
        actual={'id':identifier,'sha256':digest(data),'renderer_version':RENDERER}
        if actual!=identity: raise FactoryError('WORD_TEMPLATE_CHANGED','Custom Word template checksum changed')
        return actual,data
    if not re.fullmatch(r'manual-zh-v[1-9][0-9]*', identifier):
        raise FactoryError('WORD_TEMPLATE_INVALID', 'Unknown Word template identifier')
    try:
        directory = ROOT / identifier
        manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
        data = (directory/'reference.docx').read_bytes()
    except (OSError, ValueError):
        raise FactoryError('WORD_TEMPLATE_MISSING', 'Pinned Word template is unavailable') from None
    actual = {'id':identifier, 'sha256':digest(data), 'renderer_version':{'manual-zh-v1':2,'manual-zh-v2':3}.get(identifier,RENDERER)}
    if manifest.get('identity') != actual or (identity is not None and identity != actual):
        raise FactoryError('WORD_TEMPLATE_CHANGED', 'Pinned Word template or renderer changed')
    return actual, data


def current_template():
    return load_template()[0]


def open_template(identity, data=None):
    from docx import Document
    _, data = load_template(identity,data)
    return Document(io.BytesIO(data))
