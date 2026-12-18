"""Standard requirement library, catalog directory, DOCX import batches, candidate review & assets."""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
from pathlib import Path
from typing import Any

from PIL import Image

from .database import audit, decode, identifier, now
from .errors import FactoryError
from .images import inspect_image
from .prd_parser import DEFAULT_FILE_LIMIT, normalize_import_rules
from .prd_richtext import (
    empty_doc,
    extract_asset_ids,
    extract_plain_text,
    has_substantive_content,
    merge_docs,
    normalize_doc,
    remap_asset_ids,
    unresolved_markers,
)
from .prd_schema import DEFAULT_IMPORT_RULE_ID
from .storage import digest

VALID_EDIT_STATUS = frozenset({'draft', 'published', 'archived'})
VALID_IMPL_STATUS = frozenset({'implemented', 'pending_confirmation', 'not_developed'})

PRODUCT_LINE_SELECT = """
    SELECT pl.*,
        (SELECT COUNT(*) FROM prd_requirements WHERE product_line_id=pl.id) AS requirement_count,
        (SELECT COUNT(*) FROM prd_import_batches WHERE product_line_id=pl.id) AS batch_count,
        EXISTS(SELECT 1 FROM prd_catalog_nodes WHERE product_line_id=pl.id) AS has_catalog
    FROM prd_product_lines pl
"""
IMPORT_RULE_SELECT = """
    SELECT rt.*,
        (SELECT COUNT(*) FROM prd_import_batches WHERE rule_template_id=rt.id) AS batch_count
    FROM prd_import_rule_templates rt
"""


def _encode(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def _publication_issues(title: str, description: Any) -> list[dict[str, str]]:
    issues = []
    if not title.strip():
        issues.append({'section': 'title', 'code': 'PRD_TITLE_REQUIRED', 'message': '子功能名称缺失，请补齐后再发布'})
    if not has_substantive_content(description):
        issues.append({'section': 'description', 'code': 'PRD_DESCRIPTION_REQUIRED',
                       'message': '关键正文（需求说明）缺失，请补齐后再发布'})
    return issues


def normalize_submodule_path(raw_path: Any) -> list[str] | None:
    if raw_path is None:
        return None
    if not isinstance(raw_path, list):
        raise FactoryError('INPUT_INVALID', '子模块路径必须为数组')
    segments = []
    for segment in raw_path:
        if not isinstance(segment, str) or re.search(r'[\x00-\x1f]', segment):
            raise FactoryError('INPUT_INVALID', '子模块路径段不能包含控制字符')
        cleaned = segment.strip()
        if not cleaned or len(cleaned) > 120:
            raise FactoryError('INPUT_INVALID', '子模块路径段必须为 1 至 120 个字符')
        segments.append(cleaned)
    return segments


def _import_publication_issues(title, description, submodule_path):
    issues = _publication_issues(title, description)
    try:
        normalize_submodule_path(submodule_path)
    except FactoryError as exc:
        issues.append({'section': 'submodule_path', 'code': 'PRD_SUBMODULE_PATH_INVALID', 'message': str(exc)})
    return issues


def read_submodule_path(row) -> list[str] | None:
    return json.loads(row['submodule_path_json']) if row['submodule_path_json'] is not None else None


def _submodule_fields(payload, row=None):
    old_name = row['submodule_name'] if row is not None else ''
    old_json = row['submodule_path_json'] if row is not None else None
    if 'submodule_path' in payload:
        path = normalize_submodule_path(payload['submodule_path'])
        if path is not None:
            return ' / '.join(path), _encode(path)
        old_json = None
    name = payload.get('submodule_name', old_name)
    if name != old_name:
        name = _clean_text(name, '子模块名称', 120)
    return name, old_json


def _public_submodule(row):
    path = read_submodule_path(row)
    return {
        'submodule_path': path,
        'submodule_path_needs_review': path is not None and row['submodule_name'] != ' / '.join(path),
    }


def _requirement_path(item):
    path = item['submodule_path'] if 'submodule_path' in item.keys() else read_submodule_path(item)
    if path is not None:
        return item['module_name'], tuple(path), item['title']
    return item['module_name'].strip().lower(), item['submodule_name'].strip().lower(), item['title'].strip().lower()


def _clean_text(value: str | None, field: str, max_len: int = 200, *, required: bool = False) -> str:
    txt = (value or '').strip()
    if required and not txt:
        raise FactoryError('INPUT_INVALID', f'{field} 不能为空')
    if len(txt) > max_len:
        raise FactoryError('INPUT_INVALID', f'{field} 长度不能超过 {max_len} 个字符')
    return txt


def _clean_str_list(values: Any, max_items: int = 100, max_len: int = 200) -> list[str]:
    if values is None:
        return []
    if not isinstance(values, list):
        raise FactoryError('INPUT_INVALID', '列表字段格式不正确')
    result: list[str] = []
    for item in values[:max_items]:
        txt = str(item or '').strip()
        if txt:
            result.append(txt[:max_len])
    return result


def _merge_deduplicated_docs(docs: list[dict[str, Any]]) -> dict[str, Any]:
    merged = merge_docs(docs)
    unique = {}
    explicit_none = set()
    substantive = False
    for block in merged['content']:
        children = block.get('content') or []
        if block.get('type') in ('paragraph', 'heading') and all(
            child.get('type') == 'text' and isinstance(child.get('text'), str) for child in children
        ):
            value = ''.join(child['text'] for child in children).strip()
            key = ('text', value)
            if value in ('无', '无。'):
                explicit_none.add(key)
        else:
            key = ('json', json.dumps(block, sort_keys=True, ensure_ascii=False))
        unique.setdefault(key, block)
        substantive |= has_substantive_content({'type': 'doc', 'content': [block]}) and key not in explicit_none
    return {'type': 'doc', 'content': [
        block for key, block in unique.items() if not substantive or key not in explicit_none
    ]}


class PrdLibrary:
    """Service layer for P1: product lines, standard requirements, DOCX import & assets."""

    def __init__(self, service):
        self.service = service
        self.db = service.db
        self.settings = service.settings

    # ---------- Permissions ----------
    def require_admin(self, actor) -> None:
        if actor.role != 'admin':
            raise FactoryError('FORBIDDEN', '需要管理员权限')

    def require_maintainer(self, actor) -> None:
        if actor.role not in ('admin', 'editor'):
            raise FactoryError('FORBIDDEN', '需要需求库维护权限（管理员或编辑）')

    def require_project_read(self, con, actor, project_id: str) -> dict[str, Any]:
        row = con.execute('SELECT * FROM projects WHERE id=?', (project_id,)).fetchone()
        if not row or row['status'] == 'deleted':
            raise FactoryError('NOT_FOUND', '项目不存在')
        if con.execute('SELECT 1 FROM project_deletions WHERE project_id=?', (project_id,)).fetchone():
            raise FactoryError('NOT_FOUND', '项目已删除')
        if row['project_kind'] == 'container' and not con.execute(
            'SELECT 1 FROM prd_projects WHERE project_id=?', (project_id,)
        ).fetchone():
            raise FactoryError('NOT_FOUND', 'PRD workspace is not enabled')
        if actor.role == 'admin' or row['owner'] == actor.id:
            return dict(row)
        mem = con.execute('SELECT access FROM memberships WHERE project_id=? AND actor=?', (project_id, actor.id)).fetchone()
        if not mem:
            raise FactoryError('FORBIDDEN', '无权访问该项目的需求规格')
        return dict(row)

    def require_project_edit(self, con, actor, project_id: str) -> dict[str, Any]:
        proj = self.require_project_read(con, actor, project_id)
        if actor.role == 'viewer':
            raise FactoryError('FORBIDDEN', 'Project is read-only for this account')
        if proj['project_kind'] == 'container' and proj['status'] == 'archived':
            raise FactoryError('PROJECT_ARCHIVED', 'Restore the project before editing')
        if actor.role == 'admin' or proj['owner'] == actor.id:
            return proj
        mem = con.execute('SELECT access FROM memberships WHERE project_id=? AND actor=?', (project_id, actor.id)).fetchone()
        if not mem or mem['access'] not in ('write', 'edit'):
            raise FactoryError('FORBIDDEN', '需要项目编写权限')
        return proj

    def _require_product_line(self, con, line_id: str) -> dict[str, Any]:
        row = con.execute('SELECT * FROM prd_product_lines WHERE id=?', (line_id,)).fetchone()
        if not row:
            raise FactoryError('NOT_FOUND', f'产品线不存在: {line_id}')
        return dict(row)

    # ---------- Product Lines & Catalog ----------
    @staticmethod
    def _public_product_line(row) -> dict[str, Any]:
        line = dict(row)
        line['enabled'] = bool(line['enabled'])
        has_catalog = line.pop('has_catalog')
        line['can_delete'] = not (line['requirement_count'] or line['batch_count'] or has_catalog)
        return line

    def _product_line_details(self, con, line_id: str) -> dict[str, Any]:
        row = con.execute(PRODUCT_LINE_SELECT + ' WHERE pl.id=?', (line_id,)).fetchone()
        if not row:
            raise FactoryError('NOT_FOUND', f'产品线不存在: {line_id}')
        return self._public_product_line(row)

    def list_product_lines(self, actor, include_disabled: bool = False) -> list[dict[str, Any]]:
        with self.db.read() as con:
            rows = con.execute(
                PRODUCT_LINE_SELECT + ' WHERE (? OR pl.enabled=1) ORDER BY pl.position, pl.created_at, pl.id',
                (include_disabled,),
            )
            return [self._public_product_line(row) for row in rows]

    def create_product_line(self, actor, name: str, code_prefix: str, position: int | None = None,
                            enabled: bool = True) -> dict[str, Any]:
        self.require_admin(actor)
        name = _clean_text(name, '产品线名称', 60, required=True)
        if not re.fullmatch(r'[A-Z][A-Z0-9]{1,11}', code_prefix):
            raise FactoryError('INPUT_INVALID', '编号前缀格式无效')
        with self.db.transaction() as con:
            if con.execute('SELECT 1 FROM prd_product_lines WHERE name=? OR code_prefix=?', (name, code_prefix)).fetchone():
                raise FactoryError('PRD_PRODUCT_LINE_EXISTS', '产品线名称或编号前缀已存在')
            if position is None:
                position = con.execute('SELECT COALESCE(MAX(position), -1) FROM prd_product_lines').fetchone()[0] + 1
                if position >= 2**63:
                    raise FactoryError('INPUT_INVALID', '请指定产品线排序位置')
            line_id = identifier('pl')[:15]
            con.execute(
                'INSERT INTO prd_product_lines(id,name,code_prefix,position,created_at,enabled) VALUES(?,?,?,?,?,?)',
                (line_id, name, code_prefix, position, now(), enabled),
            )
            audit(con, actor.id, None, 'prd.product_line.create', line_id)
            return self._product_line_details(con, line_id)

    def update_product_line(self, actor, line_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.require_admin(actor)
        with self.db.transaction() as con:
            line = self._require_product_line(con, line_id)
            if payload.get('code_prefix', line['code_prefix']) != line['code_prefix']:
                raise FactoryError('PRD_CODE_PREFIX_IMMUTABLE', '产品线编号前缀不可修改')
            updates = {key: value for key, value in payload.items() if value is not None}
            name = _clean_text(updates.get('name', line['name']), '产品线名称', 60, required=True)
            if con.execute('SELECT 1 FROM prd_product_lines WHERE name=? AND id<>?', (name, line_id)).fetchone():
                raise FactoryError('PRD_PRODUCT_LINE_EXISTS', '产品线名称已存在')
            con.execute(
                'UPDATE prd_product_lines SET name=?, position=?, enabled=? WHERE id=?',
                (name, updates.get('position', line['position']), updates.get('enabled', line['enabled']), line_id),
            )
            audit(con, actor.id, None, 'prd.product_line.update', line_id)
            return self._product_line_details(con, line_id)

    def delete_product_line(self, actor, line_id: str) -> dict[str, Any]:
        self.require_admin(actor)
        with self.db.transaction() as con:
            if not self._product_line_details(con, line_id)['can_delete']:
                raise FactoryError('PRD_PRODUCT_LINE_IN_USE', '产品线已关联需求、导入批次或目录节点')
            con.execute('DELETE FROM prd_product_lines WHERE id=?', (line_id,))
            audit(con, actor.id, None, 'prd.product_line.delete', line_id)
        return {'deleted': True, 'id': line_id}

    # ---------- Import Rule Templates ----------
    @staticmethod
    def _public_import_rule(row) -> dict[str, Any]:
        rule = dict(row)
        rule['rules'] = json.loads(rule.pop('rules_json'))
        rule['enabled'] = bool(rule['enabled'])
        rule['is_builtin'] = bool(rule['is_builtin'])
        rule['can_delete'] = not (rule['is_builtin'] or rule['batch_count'])
        return rule

    def _require_import_rule(self, con, rule_id: str) -> dict[str, Any]:
        row = con.execute(IMPORT_RULE_SELECT + ' WHERE rt.id=?', (rule_id,)).fetchone()
        if not row:
            raise FactoryError('NOT_FOUND', '导入规则模板不存在')
        return self._public_import_rule(row)

    def list_import_rules(self, include_disabled: bool = False) -> list[dict[str, Any]]:
        with self.db.read() as con:
            rows = con.execute(
                IMPORT_RULE_SELECT + ' WHERE (? OR rt.enabled=1) ORDER BY rt.is_builtin DESC, rt.created_at, rt.id',
                (include_disabled,),
            )
            return [self._public_import_rule(row) for row in rows]

    def create_import_rule(self, actor, name: str, rules: dict[str, Any], description: str = '',
                           enabled: bool = True) -> dict[str, Any]:
        self.require_admin(actor)
        name = _clean_text(name, '导入规则模板名称', 80, required=True)
        description = _clean_text(description, '导入规则模板说明', 300)
        rules_json = _encode(normalize_import_rules(rules))
        with self.db.transaction() as con:
            if con.execute('SELECT 1 FROM prd_import_rule_templates WHERE name=?', (name,)).fetchone():
                raise FactoryError('PRD_RULE_EXISTS', '导入规则模板名称已存在')
            rule_id = identifier('pir')
            ts = now()
            con.execute(
                """INSERT INTO prd_import_rule_templates(id,name,description,rules_json,enabled,created_by,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (rule_id, name, description, rules_json, enabled, actor.id, ts, ts),
            )
            audit(con, actor.id, None, 'prd.import_rule.create', rule_id)
            return self._require_import_rule(con, rule_id)

    def update_import_rule(self, actor, rule_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.require_admin(actor)
        with self.db.transaction() as con:
            rule = self._require_import_rule(con, rule_id)
            if rule['is_builtin']:
                raise FactoryError('PRD_RULE_BUILTIN', '内置导入规则模板不可修改')
            updates = {key: value for key, value in payload.items() if value is not None}
            name = _clean_text(updates.get('name', rule['name']), '导入规则模板名称', 80, required=True)
            description = _clean_text(updates.get('description', rule['description']), '导入规则模板说明', 300)
            rules_json = _encode(normalize_import_rules(updates.get('rules', rule['rules'])))
            if con.execute('SELECT 1 FROM prd_import_rule_templates WHERE name=? AND id<>?', (name, rule_id)).fetchone():
                raise FactoryError('PRD_RULE_EXISTS', '导入规则模板名称已存在')
            con.execute(
                'UPDATE prd_import_rule_templates SET name=?, description=?, rules_json=?, enabled=?, updated_at=? WHERE id=?',
                (name, description, rules_json, updates.get('enabled', rule['enabled']), now(), rule_id),
            )
            audit(con, actor.id, None, 'prd.import_rule.update', rule_id)
            return self._require_import_rule(con, rule_id)

    def delete_import_rule(self, actor, rule_id: str) -> dict[str, Any]:
        self.require_admin(actor)
        with self.db.transaction() as con:
            rule = self._require_import_rule(con, rule_id)
            if rule['is_builtin']:
                raise FactoryError('PRD_RULE_BUILTIN', '内置导入规则模板不可删除')
            if not rule['can_delete']:
                raise FactoryError('PRD_RULE_IN_USE', '导入规则模板已关联批次')
            con.execute('DELETE FROM prd_import_rule_templates WHERE id=?', (rule_id,))
            audit(con, actor.id, None, 'prd.import_rule.delete', rule_id)
        return {'deleted': True, 'id': rule_id}

    def list_catalog(self, actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        with self.db.read() as con:
            if product_line_id:
                self._require_product_line(con, product_line_id)
                rows = con.execute(
                    'SELECT * FROM prd_catalog_nodes WHERE product_line_id=? ORDER BY position, name, id',
                    (product_line_id,),
                ).fetchall()
            else:
                rows = con.execute('SELECT * FROM prd_catalog_nodes ORDER BY product_line_id, position, name, id').fetchall()
            return [dict(r) for r in rows]

    def create_catalog_node(self, actor, product_line_id: str, name: str, node_kind: str = 'module', parent_id: str | None = None) -> dict[str, Any]:
        self.require_maintainer(actor)
        clean_name = _clean_text(name, '目录名称', 120, required=True)
        if node_kind not in ('module', 'submodule'):
            raise FactoryError('INPUT_INVALID', '目录类型仅支持 module 或 submodule')
        with self.db.transaction() as con:
            self._require_product_line(con, product_line_id)
            if parent_id:
                parent = con.execute('SELECT * FROM prd_catalog_nodes WHERE id=? AND product_line_id=?', (parent_id, product_line_id)).fetchone()
                if not parent:
                    raise FactoryError('NOT_FOUND', '父目录不存在')
            pos = con.execute(
                'SELECT COALESCE(MAX(position), -1) + 1 FROM prd_catalog_nodes WHERE product_line_id=? AND parent_id IS ?',
                (product_line_id, parent_id),
            ).fetchone()[0]
            nid = identifier('pcat')
            ts = now()
            con.execute(
                'INSERT INTO prd_catalog_nodes VALUES(?,?,?,?,?,?,?,?,?)',
                (nid, product_line_id, parent_id, clean_name, node_kind, pos, actor.id, ts, ts),
            )
            audit(con, actor.id, None, 'prd.catalog.create', nid)
            return dict(con.execute('SELECT * FROM prd_catalog_nodes WHERE id=?', (nid,)).fetchone())

    def delete_catalog_node(self, actor, node_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            row = con.execute('SELECT * FROM prd_catalog_nodes WHERE id=?', (node_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '目录节点不存在')
            con.execute('DELETE FROM prd_catalog_nodes WHERE id=?', (node_id,))
            audit(con, actor.id, None, 'prd.catalog.delete', node_id)
            return {'deleted': True, 'id': node_id}

    # ---------- Assets ----------
    def _store_asset_bytes(self, con, actor_id: str, scope_kind: str, scope_id: str, data: bytes, caption: str = '') -> dict[str, Any]:
        info = inspect_image(data)
        sha = hashlib.sha256(data).hexdigest()
        existing = con.execute(
            'SELECT * FROM prd_assets WHERE scope_kind=? AND scope_id=? AND sha256=?',
            (scope_kind, scope_id, sha),
        ).fetchone()
        if existing:
            return dict(existing)
        aid = identifier('pas')
        rel_dir = Path('prd') / 'assets' / scope_kind / scope_id
        full_dir = self.settings.storage / rel_dir
        full_dir.mkdir(parents=True, exist_ok=True)
        storage_key = (rel_dir / f'{aid}.bin').as_posix()
        (self.settings.storage / storage_key).write_bytes(data)
        thumb_key = (rel_dir / f'{aid}.webp').as_posix()
        try:
            with Image.open(io.BytesIO(data)) as im:
                im.thumbnail((480, 480))
                im.convert('RGB').save(self.settings.storage / thumb_key, 'WEBP', quality=85)
        except Exception:
            thumb_key = storage_key
        ts = now()
        con.execute(
            'INSERT INTO prd_assets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            (aid, scope_kind, scope_id, sha, info['mime'], info['width'], info['height'], storage_key, thumb_key, (caption or '')[:1000], actor_id, ts),
        )
        return dict(con.execute('SELECT * FROM prd_assets WHERE id=?', (aid,)).fetchone())

    def copy_assets_to_scope(self, con, actor_id: str, asset_ids: list[str], target_scope_kind: str, target_scope_id: str) -> dict[str, str]:
        """Copy referenced assets into a new scope so scope permissions & immutability stay isolated."""
        mapping: dict[str, str] = {}
        for old_id in asset_ids:
            row = con.execute('SELECT * FROM prd_assets WHERE id=?', (old_id,)).fetchone()
            if not row:
                continue
            if row['scope_kind'] == target_scope_kind and row['scope_id'] == target_scope_id:
                mapping[old_id] = old_id
                continue
            src_path = self.settings.storage / row['storage_key']
            if not src_path.exists():
                continue
            created = self._store_asset_bytes(con, actor_id, target_scope_kind, target_scope_id, src_path.read_bytes(), row['caption'])
            mapping[old_id] = created['id']
        return mapping

    def upload_asset(self, actor, scope_kind: str, scope_id: str, data: bytes, caption: str = '') -> dict[str, Any]:
        if scope_kind not in ('standard', 'project'):
            raise FactoryError('INPUT_INVALID', '仅支持上传到标准需求库或项目')
        if len(data) == 0 or len(data) > 10 * 1024 * 1024:
            raise FactoryError('ASSET_LIMIT', '图片大小需在 1B 至 10 MiB 之间')
        with self.db.transaction() as con:
            if scope_kind == 'standard':
                self.require_maintainer(actor)
            else:
                self.require_project_edit(con, actor, scope_id)
            row = self._store_asset_bytes(con, actor.id, scope_kind, scope_id, data, caption)
            audit(con, actor.id, scope_id if scope_kind == 'project' else None, 'prd.asset.upload', row['id'])
            return {
                'id': row['id'],
                'url': f"/api/v1/prd/assets/{row['id']}",
                'src': f"prd-asset://{row['id']}",
                'mime': row['mime'],
                'width': row['width'],
                'height': row['height'],
                'caption': row['caption'],
            }

    def read_asset(self, actor, asset_id: str, *, thumb: bool = False) -> tuple[bytes, str]:
        with self.db.read() as con:
            row = con.execute('SELECT * FROM prd_assets WHERE id=?', (asset_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '图片资源不存在')
            if row['scope_kind'] == 'import':
                self.require_maintainer(actor)
            elif row['scope_kind'] == 'project':
                self.require_project_read(con, actor, row['scope_id'])
            # scope_kind == 'standard' is readable by any authenticated user
            key = row['thumb_key'] if (thumb and row['thumb_key']) else row['storage_key']
            path = self.settings.storage / key
            if not path.exists():
                raise FactoryError('NOT_FOUND', '图片文件缺失')
            mime = 'image/webp' if (thumb and key.endswith('.webp')) else row['mime']
            return path.read_bytes(), mime

    # ---------- Standard Requirements & Immutable Versions ----------
    def _next_req_code(self, con, line_prefix: str) -> str:
        prefix = f'REQ-{line_prefix}-'
        rows = con.execute('SELECT req_code FROM prd_requirements WHERE req_code LIKE ?', (prefix + '%',)).fetchall()
        max_num = 0
        for r in rows:
            tail = r['req_code'][len(prefix):]
            if tail.isdigit():
                max_num = max(max_num, int(tail))
        return f'{prefix}{max_num + 1:04d}'

    def _hydrate_version(self, row) -> dict[str, Any]:
        return decode(
            row,
            'preconditions_json',
            'description_json',
            'constraints_json',
            'applicable_versions_json',
            'dependencies_json',
            'pending_items_json',
            'source_locator',
        )

    def _public_version(self, row) -> dict[str, Any]:
        d = self._hydrate_version(row)
        return {
            'id': d['id'],
            'requirement_id': d['requirement_id'],
            'version_no': d['version_no'],
            'status': d['status'],
            'title': d['title'],
            'module_name': d['module_name'],
            'submodule_name': d['submodule_name'],
            **_public_submodule(d),
            'preconditions': d['preconditions_json'],
            'description': d['description_json'],
            'constraints': d['constraints_json'],
            'applicable_versions': d['applicable_versions_json'],
            'dependencies': d['dependencies_json'],
            'pending_items': d['pending_items_json'],
            'implementation_status': d['implementation_status'],
            'source_batch_id': d['source_batch_id'],
            'source_filename': d['source_filename'],
            'source_path': d['source_path'],
            'source_locator': d['source_locator'],
            'published_by': d['published_by'],
            'published_at': d['published_at'],
            'created_by': d['created_by'],
            'created_at': d['created_at'],
            'updated_at': d['updated_at'],
        }

    def list_requirements(
        self,
        actor,
        *,
        product_line_id: str | None = None,
        module_name: str | None = None,
        edit_status: str | None = None,
        implementation_status: str | None = None,
        q: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses = ['1=1']
        params: list[Any] = []
        if actor.role == 'viewer':
            clauses.append("r.edit_status='published'")
        elif edit_status:
            if edit_status not in VALID_EDIT_STATUS:
                raise FactoryError('INPUT_INVALID', '无效的编辑状态')
            clauses.append('r.edit_status=?')
            params.append(edit_status)
        if product_line_id:
            clauses.append('r.product_line_id=?')
            params.append(product_line_id)
        if module_name:
            clauses.append('r.module_name=?')
            params.append(module_name)
        if implementation_status:
            if implementation_status not in VALID_IMPL_STATUS:
                raise FactoryError('INPUT_INVALID', '无效的实现状态')
            clauses.append('r.implementation_status=?')
            params.append(implementation_status)
        if q and q.strip():
            like = f'%{q.strip()}%'
            clauses.append('(r.title LIKE ? OR r.req_code LIKE ? OR r.module_name LIKE ? OR r.submodule_name LIKE ?)')
            params.extend([like, like, like, like])

        sql = f"""
            SELECT r.*, pl.name AS product_line_name,
                   v.pending_items_json AS latest_pending_json,
                   v.source_filename AS source_filename,
                   v.source_path AS source_path,
                   v.dependencies_json AS dependencies_json,
                   v.applicable_versions_json AS applicable_versions_json,
                   (SELECT count(*) FROM prd_requirement_versions dv WHERE dv.requirement_id=r.id AND dv.status='draft') AS draft_count
            FROM prd_requirements r
            JOIN prd_product_lines pl ON pl.id=r.product_line_id
            LEFT JOIN prd_requirement_versions v ON v.id=COALESCE(
                r.latest_version_id,
                (SELECT id FROM prd_requirement_versions x WHERE x.requirement_id=r.id ORDER BY x.version_no DESC LIMIT 1)
            )
            WHERE {' AND '.join(clauses)}
            ORDER BY pl.position, r.module_name, r.submodule_name, r.req_code
        """
        with self.db.read(snapshot=True) as con:
            rows = con.execute(sql, params).fetchall()
            project_counts = dict(con.execute(
                'SELECT source_requirement_id, COUNT(DISTINCT project_id) FROM prd_project_items '
                'WHERE source_requirement_id IS NOT NULL GROUP BY source_requirement_id',
            ).fetchall())
            versions_by_req = {}
            for version in con.execute(
                f"""SELECT pv.requirement_id, pv.id, pv.version_no, pv.published_at, pv.submodule_path_json
                    FROM prd_requirement_versions pv
                    JOIN prd_requirements r ON r.id=pv.requirement_id
                    JOIN prd_product_lines pl ON pl.id=r.product_line_id
                    WHERE pv.status='published' AND {' AND '.join(clauses)}
                    ORDER BY pv.version_no DESC""",
                params,
            ):
                summary = dict(version)
                summary['submodule_path'] = read_submodule_path(summary)
                del summary['submodule_path_json']
                versions_by_req.setdefault(summary.pop('requirement_id'), []).append(summary)
            out = []
            for row in rows:
                d = dict(row)
                d.update(_public_submodule(d))
                del d['submodule_path_json']
                d['published_versions'] = versions_by_req.get(d['id'], [])
                d['referenced_project_count'] = project_counts.get(d['id'], 0)
                d['pending_items'] = json.loads(d.pop('latest_pending_json') or '[]')
                d['dependencies'] = json.loads(d.pop('dependencies_json') or '[]')
                d['applicable_versions'] = json.loads(d.pop('applicable_versions_json') or '[]')
                out.append(d)
            return out

    def get_requirement(self, actor, req_id: str) -> dict[str, Any]:
        with self.db.read() as con:
            return self._get_requirement(con, actor, req_id)

    def _get_requirement(self, con, actor, req_id: str) -> dict[str, Any]:
        row = con.execute(
            'SELECT r.*, pl.name AS product_line_name FROM prd_requirements r JOIN prd_product_lines pl ON pl.id=r.product_line_id WHERE r.id=?',
            (req_id,),
        ).fetchone()
        if not row:
            raise FactoryError('NOT_FOUND', '标准需求不存在')
        if actor.role == 'viewer' and row['edit_status'] != 'published':
            raise FactoryError('FORBIDDEN', '只读账户仅可查看已发布的标准需求')
        ver_sql = 'SELECT * FROM prd_requirement_versions WHERE requirement_id=?'
        if actor.role == 'viewer':
            ver_sql += " AND status='published'"
        ver_sql += ' ORDER BY version_no DESC'
        versions = [self._public_version(v) for v in con.execute(ver_sql, (req_id,)).fetchall()]
        result = {**dict(row), **_public_submodule(row), 'versions': versions}
        del result['submodule_path_json']
        return result

    def create_requirement(
        self,
        actor,
        *,
        product_line_id: str,
        module_name: str,
        submodule_name: str = '',
        submodule_path: list[str] | None = None,
        title: str,
        preconditions: Any = None,
        description: Any = None,
        constraints: Any = None,
        applicable_versions: list[str] | None = None,
        dependencies: list[str] | None = None,
        pending_items: list[str] | None = None,
        implementation_status: str = 'implemented',
        publish: bool = False,
    ) -> dict[str, Any]:
        self.require_maintainer(actor)
        try:
            clean_title = _clean_text(title, '子功能名称', 200, required=not publish)
            clean_mod = _clean_text(module_name, '模块名称', 120, required=True)
            clean_sub, path_json = _submodule_fields({
                'submodule_name': submodule_name, 'submodule_path': submodule_path,
            })
            if implementation_status not in VALID_IMPL_STATUS:
                raise FactoryError('INPUT_INVALID', '无效的实现状态')
            pre_doc = normalize_doc(preconditions)
            desc_doc = normalize_doc(description)
            cons_doc = normalize_doc(constraints)
            app_vers = _clean_str_list(applicable_versions)
            deps = _clean_str_list(dependencies)
            pend = _clean_str_list(pending_items)
        except FactoryError as exc:
            if publish and exc.code == 'INPUT_INVALID':
                raise FactoryError(exc.code, str(exc), exc.details, status=422) from exc
            raise

        with self.db.transaction() as con:
            if publish:
                issues = _publication_issues(clean_title, desc_doc)
                if issues:
                    raise FactoryError('PRD_VALIDATION_FAILED', '标准需求发布校验未通过', {'issues': issues}, status=422)
            line = self._require_product_line(con, product_line_id)
            req_id = identifier('req')
            ver_id = identifier('rqv')
            req_code = self._next_req_code(con, line['code_prefix'])
            ts = now()
            edit_status = 'published' if publish else 'draft'
            con.execute(
                """INSERT INTO prd_requirements (id, req_code, product_line_id, module_name, submodule_name,
                    catalog_node_id, title, edit_status, implementation_status, latest_version_id,
                    latest_version_no, created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    req_id, req_code, product_line_id, clean_mod, clean_sub, None,
                    clean_title, edit_status, implementation_status,
                    ver_id if publish else None, 1 if publish else 0,
                    actor.id, ts, ts,
                    path_json,
                ),
            )
            con.execute(
                """INSERT INTO prd_requirement_versions (id, requirement_id, version_no, status, title,
                    module_name, submodule_name, preconditions_json, description_json, constraints_json,
                    applicable_versions_json, dependencies_json, pending_items_json, implementation_status, source_batch_id,
                    source_filename, source_path, source_locator, published_by, published_at,
                    created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    ver_id, req_id, 1, 'published' if publish else 'draft',
                    clean_title, clean_mod, clean_sub,
                    _encode(pre_doc), _encode(desc_doc), _encode(cons_doc),
                    _encode(app_vers), _encode(deps), _encode(pend),
                    implementation_status,
                    None, '', '', '{}',
                    actor.id if publish else None, ts if publish else None,
                    actor.id, ts, ts,
                    path_json,
                ),
            )
            asset_ids = set(extract_asset_ids(pre_doc) + extract_asset_ids(desc_doc) + extract_asset_ids(cons_doc))
            con.executemany(
                """UPDATE prd_assets SET scope_id=?
                   WHERE id=? AND scope_kind='standard' AND scope_id LIKE 'staging!_%' ESCAPE '!'""",
                ((req_id, asset_id) for asset_id in asset_ids),
            )
            audit(con, actor.id, None, 'prd.requirement.create', req_id)
        return self.get_requirement(actor, req_id)

    def create_draft_version(self, actor, req_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            return self._create_draft_version(con, actor, req_id)

    def _create_draft_version(self, con, actor, req_id: str) -> dict[str, Any]:
        req = con.execute('SELECT * FROM prd_requirements WHERE id=?', (req_id,)).fetchone()
        if not req:
            raise FactoryError('NOT_FOUND', '标准需求不存在')
        existing_draft = con.execute(
            "SELECT * FROM prd_requirement_versions WHERE requirement_id=? AND status='draft' ORDER BY version_no DESC LIMIT 1",
            (req_id,),
        ).fetchone()
        if existing_draft:
            return self._public_version(existing_draft)
        latest = con.execute(
            'SELECT * FROM prd_requirement_versions WHERE requirement_id=? ORDER BY version_no DESC LIMIT 1',
            (req_id,),
        ).fetchone()
        next_no = (latest['version_no'] + 1) if latest else 1
        ver_id = identifier('rqv')
        ts = now()
        con.execute(
            """INSERT INTO prd_requirement_versions (id, requirement_id, version_no, status, title,
                    module_name, submodule_name, preconditions_json, description_json, constraints_json,
                    applicable_versions_json, dependencies_json, pending_items_json, implementation_status, source_batch_id,
                    source_filename, source_path, source_locator, published_by, published_at,
                    created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                ver_id, req_id, next_no, 'draft',
                latest['title'] if latest else req['title'],
                latest['module_name'] if latest else req['module_name'],
                latest['submodule_name'] if latest else req['submodule_name'],
                latest['preconditions_json'] if latest else _encode(empty_doc()),
                latest['description_json'] if latest else _encode(empty_doc()),
                latest['constraints_json'] if latest else _encode(empty_doc()),
                latest['applicable_versions_json'] if latest else '[]',
                latest['dependencies_json'] if latest else '[]',
                latest['pending_items_json'] if latest else '[]',
                latest['implementation_status'] if latest else req['implementation_status'],
                latest['source_batch_id'] if latest else None,
                latest['source_filename'] if latest else '',
                latest['source_path'] if latest else '',
                latest['source_locator'] if latest else '{}',
                None, None, actor.id, ts, ts,
                (latest or req)['submodule_path_json'],
            ),
        )
        audit(con, actor.id, None, 'prd.requirement.draft', ver_id)
        return self._public_version(con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (ver_id,)).fetchone())

    def update_draft_version(self, actor, req_id: str, version_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            return self._update_draft_version(con, actor, req_id, version_id, payload)

    def _update_draft_version(self, con, actor, req_id: str, version_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        ver = con.execute(
            'SELECT * FROM prd_requirement_versions WHERE id=? AND requirement_id=?',
            (version_id, req_id),
        ).fetchone()
        if not ver:
            raise FactoryError('NOT_FOUND', '需求版本不存在')
        if ver['status'] != 'draft':
            raise FactoryError('PRD_VERSION_IMMUTABLE', '已发布的标准需求版本不可编辑，请新建草稿版本')
        title = _clean_text(payload.get('title', ver['title']), '子功能名称', 200, required=True)
        mod = _clean_text(payload.get('module_name', ver['module_name']), '模块名称', 120, required=True)
        sub, path_json = _submodule_fields(payload, ver)
        impl = payload.get('implementation_status', ver['implementation_status'])
        if impl not in VALID_IMPL_STATUS:
            raise FactoryError('INPUT_INVALID', '无效的实现状态')
        pre = _encode(normalize_doc(payload['preconditions'])) if 'preconditions' in payload else ver['preconditions_json']
        desc = _encode(normalize_doc(payload['description'])) if 'description' in payload else ver['description_json']
        cons = _encode(normalize_doc(payload['constraints'])) if 'constraints' in payload else ver['constraints_json']
        app_v = _encode(_clean_str_list(payload['applicable_versions'])) if 'applicable_versions' in payload else ver['applicable_versions_json']
        deps = _encode(_clean_str_list(payload['dependencies'])) if 'dependencies' in payload else ver['dependencies_json']
        pend = _encode(_clean_str_list(payload['pending_items'])) if 'pending_items' in payload else ver['pending_items_json']
        ts = now()
        con.execute(
            """UPDATE prd_requirement_versions
               SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, preconditions_json=?, description_json=?,
                   constraints_json=?, applicable_versions_json=?, dependencies_json=?, pending_items_json=?,
                   implementation_status=?, updated_at=?
               WHERE id=?""",
            (title, mod, sub, path_json, pre, desc, cons, app_v, deps, pend, impl, ts, version_id),
        )
        # If requirement is still a draft (never published), sync top-level metadata
        req = con.execute('SELECT edit_status FROM prd_requirements WHERE id=?', (req_id,)).fetchone()
        if req and req['edit_status'] == 'draft':
            con.execute(
                'UPDATE prd_requirements SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, implementation_status=?, updated_at=? WHERE id=?',
                (title, mod, sub, path_json, impl, ts, req_id),
            )
        audit(con, actor.id, None, 'prd.requirement.update_draft', version_id)
        return self._public_version(con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (version_id,)).fetchone())

    def publish_version(self, actor, req_id: str, version_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            return self._publish_version(con, actor, req_id, version_id)

    def _publish_version(self, con, actor, req_id: str, version_id: str) -> dict[str, Any]:
        ver = con.execute(
            'SELECT * FROM prd_requirement_versions WHERE id=? AND requirement_id=?',
            (version_id, req_id),
        ).fetchone()
        if not ver:
            raise FactoryError('NOT_FOUND', '需求版本不存在')
        if ver['status'] == 'published':
            return self._public_version(ver)
        ts = now()
        con.execute(
            "UPDATE prd_requirement_versions SET status='published', published_by=?, published_at=?, updated_at=? WHERE id=?",
            (actor.id, ts, ts, version_id),
        )
        con.execute(
            """UPDATE prd_requirements
               SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, edit_status='published',
                   implementation_status=?, latest_version_id=?, latest_version_no=?, updated_at=?
               WHERE id=?""",
            (ver['title'], ver['module_name'], ver['submodule_name'], ver['submodule_path_json'], ver['implementation_status'], version_id, ver['version_no'], ts, req_id),
        )
        audit(con, actor.id, None, 'prd.requirement.publish', version_id)
        return self._public_version(con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (version_id,)).fetchone())

    def save_requirement_edit(
        self, actor, req_id: str, payload: dict[str, Any], *,
        expected_latest_version_no: int, draft_version_id: str | None = None,
        publish: bool,
    ) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            latest = con.execute(
                """SELECT r.latest_version_no, r.latest_version_id, v.published_by, v.published_at
                   FROM prd_requirements r LEFT JOIN prd_requirement_versions v ON v.id=r.latest_version_id
                   WHERE r.id=?""",
                (req_id,),
            ).fetchone()
            if latest is None:
                raise FactoryError('NOT_FOUND', 'Standard requirement not found')
            if latest['latest_version_no'] != expected_latest_version_no:
                raise FactoryError('PRD_VERSION_CONFLICT', 'A newer requirement version has been published', dict(latest))

            if draft_version_id is None:
                draft_version_id = self._create_draft_version(con, actor, req_id)['id']
            self._update_draft_version(con, actor, req_id, draft_version_id, payload)
            if publish:
                con.execute(
                    'UPDATE prd_requirement_versions SET version_no=? WHERE id=?',
                    (latest['latest_version_no'] + 1, draft_version_id),
                )
                self._publish_version(con, actor, req_id, draft_version_id)
            return self._get_requirement(con, actor, req_id)

    def archive_requirement(self, actor, req_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            row = con.execute('SELECT id FROM prd_requirements WHERE id=?', (req_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '标准需求不存在')
            con.execute("UPDATE prd_requirements SET edit_status='archived', updated_at=? WHERE id=?", (now(), req_id))
            audit(con, actor.id, None, 'prd.requirement.archive', req_id)
        return self.get_requirement(actor, req_id)

    # ---------- Async DOCX Import & Candidate Review ----------
    def delete_requirement(self, actor, req_id: str) -> dict[str, Any]:
        self.require_admin(actor)
        with self.db.transaction() as con:
            if not con.execute('SELECT 1 FROM prd_requirements WHERE id=?', (req_id,)).fetchone():
                raise FactoryError('NOT_FOUND', '标准需求不存在')
            count = con.execute(
                'SELECT COUNT(DISTINCT project_id) FROM prd_project_items WHERE source_requirement_id=?', (req_id,),
            ).fetchone()[0]
            if count:
                raise FactoryError(
                    'PRD_REQUIREMENT_IN_USE',
                    f'该标准需求已被 {count} 个项目引用，暂不支持物理删除，请改用归档',
                )
            removed_versions, removed_assets, keys = self._delete_requirements(con, [req_id])
            audit(con, actor.id, None, 'prd.requirement.delete', req_id)
        _, cleanup_pending = self._cleanup_asset_files(keys)
        return dict(deleted=True, id=req_id, removed_versions=removed_versions,
                    removed_assets=removed_assets, cleanup_pending=cleanup_pending)

    def batch_delete_requirements(self, actor, requirement_ids: list[str]) -> dict[str, Any]:
        self.require_admin(actor)
        requirement_ids = list(dict.fromkeys(requirement_ids))
        if not 1 <= len(requirement_ids) <= 500:
            raise FactoryError('INPUT_INVALID', '每批请选择 1 至 500 条不同的标准需求')

        deleted_ids = []
        skipped_in_use = []
        not_found_ids = []
        removed_versions = removed_assets = 0
        keys = set()
        placeholders = ','.join('?' for _ in requirement_ids)
        with self.db.transaction() as con:
            requirements = {
                row['id']: row for row in con.execute(
                    f'SELECT id, req_code, title FROM prd_requirements WHERE id IN ({placeholders})',
                    requirement_ids,
                )
            }
            project_counts = dict(con.execute(
                'SELECT source_requirement_id, COUNT(DISTINCT project_id) FROM prd_project_items '
                f'WHERE source_requirement_id IN ({placeholders}) GROUP BY source_requirement_id',
                requirement_ids,
            ).fetchall())
            for req_id in requirement_ids:
                if req_id not in requirements:
                    not_found_ids.append(req_id)
                elif req_id in project_counts:
                    skipped_in_use.append(dict(requirements[req_id], project_count=project_counts[req_id]))
                else:
                    deleted_ids.append(req_id)
            if deleted_ids:
                removed_versions, removed_assets, keys = self._delete_requirements(con, deleted_ids)
                audit(con, actor.id, None, 'prd.requirement.batch_delete', _encode(deleted_ids))
        _, cleanup_pending = self._cleanup_asset_files(keys)
        return dict(deleted_ids=deleted_ids, deleted_count=len(deleted_ids), removed_versions=removed_versions,
                    removed_assets=removed_assets, skipped_in_use=skipped_in_use, not_found_ids=not_found_ids,
                    cleanup_pending=cleanup_pending)

    def _delete_requirements(self, con, requirement_ids: list[str]) -> tuple[int, int, set[str]]:
        body_columns = 'preconditions_json, description_json, constraints_json'
        placeholders = ','.join('?' for _ in requirement_ids)
        versions = con.execute(
            f'SELECT {body_columns} FROM prd_requirement_versions WHERE requirement_id IN ({placeholders})',
            requirement_ids,
        ).fetchall()
        asset_ids = {aid for row in versions for doc in row for aid in extract_asset_ids(json.loads(doc))}
        con.execute(f'DELETE FROM prd_requirements WHERE id IN ({placeholders})', requirement_ids)
        if asset_ids:
            remaining = con.execute(
                f'SELECT {body_columns} FROM prd_requirement_versions UNION ALL '
                f'SELECT {body_columns} FROM prd_import_candidates',
            )
            for row in remaining:
                for doc in row:
                    asset_ids.difference_update(extract_asset_ids(json.loads(doc)))
                if not asset_ids:
                    break
        keys = set()
        removed_assets = 0
        asset_ids = list(asset_ids)
        for start in range(0, len(asset_ids), 400):
            batch = asset_ids[start:start + 400]
            placeholders = ','.join('?' for _ in batch)
            assets = con.execute(
                f"DELETE FROM prd_assets WHERE scope_kind='standard' AND id IN ({placeholders}) "
                "RETURNING storage_key, thumb_key",
                batch,
            ).fetchall()
            removed_assets += len(assets)
            keys.update(key for asset in assets for key in asset if key)
        return len(versions), removed_assets, keys

    def upload_import_batch(self, actor, product_line_id: str, filename: str, data: bytes,
                            rule_template_id: str = DEFAULT_IMPORT_RULE_ID) -> dict[str, Any]:
        self.require_maintainer(actor)
        clean_name = Path(filename or '').name.strip()
        if not clean_name or not clean_name.lower().endswith('.docx'):
            raise FactoryError('PRD_TYPE_UNSUPPORTED', '仅支持上传本地 .docx 需求规格文档')
        limit = int(os.environ.get('MF_PRD_UPLOAD_LIMIT_BYTES', str(DEFAULT_FILE_LIMIT)))
        if len(data) == 0 or len(data) > limit:
            raise FactoryError('PRD_FILE_LIMIT', f'DOCX 文件为空或超出大小限制 ({limit // (1024**2)} MiB)')
        if not data.startswith(b'PK\x03\x04'):
            raise FactoryError('PRD_DOCX_INVALID', '文件内容不是有效的 DOCX/ZIP 容器')

        with self.db.transaction() as con:
            self._require_product_line(con, product_line_id)
            rule = self._require_import_rule(con, rule_template_id)
            if not rule['enabled']:
                raise FactoryError('INPUT_INVALID', '导入规则模板已停用')
            bid = identifier('pimp')
            rel = (Path('prd') / 'imports' / bid / 'original.docx').as_posix()
            full = self.settings.storage / rel
            full.parent.mkdir(parents=True, exist_ok=True)
            full.write_bytes(data)
            sha = digest(data)
            ts = now()
            con.execute(
                """INSERT INTO prd_import_batches(
                    id, product_line_id, filename, sha256, bytes, storage_key, parser_version,
                    state, claim, lease_until, attempts, error_code, error_message,
                    outline_json, diagnostics_json, created_by, created_at, updated_at,
                    rule_template_id, rule_template_name, rule_template_snapshot_json
                ) VALUES(?,?,?,?,?,?,?,?,NULL,NULL,0,NULL,NULL,'[]','[]',?,?,?,?,?,?)""",
                (bid, product_line_id, clean_name[:200], sha, len(data), rel, '', 'queued', actor.id, ts, ts,
                 rule['id'], rule['name'], _encode(rule['rules'])),
            )
            audit(con, actor.id, None, 'prd.import.upload', bid)
            return self._public_batch(con.execute('SELECT * FROM prd_import_batches WHERE id=?', (bid,)).fetchone(), include_detail=False)

    def _public_batch(self, row, *, include_detail: bool = True, candidates: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        d = dict(row)
        out = {
            'id': d['id'],
            'product_line_id': d['product_line_id'],
            'rule_template_id': d['rule_template_id'],
            'rule_template_name': d['rule_template_name'],
            'filename': d['filename'],
            'sha256': d['sha256'],
            'bytes': d['bytes'],
            'parser_version': d['parser_version'],
            'state': d['state'],
            'attempts': d['attempts'],
            'error_code': d['error_code'],
            'error_message': d['error_message'],
            'created_by': d['created_by'],
            'created_at': d['created_at'],
            'updated_at': d['updated_at'],
        }
        if include_detail:
            out['outline'] = json.loads(d['outline_json'] or '[]')
            out['diagnostics'] = json.loads(d['diagnostics_json'] or '[]')
            if candidates is not None:
                out['candidates'] = candidates
        return out

    def _public_candidate(self, con, row, matches=None) -> dict[str, Any]:
        d = decode(
            row,
            'source_locator',
            'preconditions_json',
            'description_json',
            'constraints_json',
            'pending_items_json',
            'diagnostics_json',
        )
        item = {
            'id': d['id'],
            'batch_id': d['batch_id'],
            'position': d['position'],
            'title': d['title'],
            'module_name': d['module_name'],
            'submodule_name': d['submodule_name'],
            **_public_submodule(d),
            'source_path': d['source_path'],
            'source_locator': d['source_locator'],
            'mapping_mode': d['mapping_mode'],
            'implementation_status': d['implementation_status'],
            'target_req_id': d['target_req_id'],
            'preconditions': d['preconditions_json'],
            'description': d['description_json'],
            'constraints': d['constraints_json'],
            'pending_items': d['pending_items_json'],
            'diagnostics': d['diagnostics_json'],
            'status': d['status'],
            'published_req_id': d['published_req_id'],
            'published_version_id': d['published_version_id'],
            'updated_at': d['updated_at'],
        }
        if matches is None:
            line_id = con.execute(
                'SELECT product_line_id FROM prd_import_batches WHERE id=?', (item['batch_id'],),
            ).fetchone()['product_line_id']
            _, matches = self._import_requirement_matches(con, line_id)
        published = item['status'] == 'published'
        matched, similar, conflict = (None, [], False) if published else matches(item)
        issues = _import_publication_issues(item['title'], item['description'], item['submodule_path'])
        missing = {issue['section'] for issue in issues}
        for section in ('preconditions', 'constraints'):
            if not has_substantive_content(item[section], allow_explicit_none=True):
                missing.add(section)
        if published:
            state = 'published'
        elif issues:
            state = 'blocked'
        elif conflict and not item['target_req_id']:
            state = 'conflict'
        elif (
            missing or item['pending_items'] or item['implementation_status'] == 'pending_confirmation'
            or any(unresolved_markers(extract_plain_text(item[section]))
                   for section in ('preconditions', 'description', 'constraints'))
        ):
            state = 'ready_with_pending'
        else:
            state = 'ready'
        item.update(
            matched_requirement=matched, similar_matches=similar, readiness_state=state,
            missing_sections=[section for section in ('title', 'preconditions', 'description', 'constraints')
                              if section in missing],
            default_selected=state in ('ready', 'ready_with_pending'),
            blocking_reasons=[] if published else [issue['message'] for issue in issues],
            published_req_code=d.get('published_req_code'),
            published_version_no=d.get('published_version_no'),
        )
        return item

    def list_import_batches(self, actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        self.require_maintainer(actor)
        with self.db.read() as con:
            if product_line_id:
                rows = con.execute(
                    'SELECT * FROM prd_import_batches WHERE product_line_id=? ORDER BY created_at DESC LIMIT 100',
                    (product_line_id,),
                ).fetchall()
            else:
                rows = con.execute('SELECT * FROM prd_import_batches ORDER BY created_at DESC LIMIT 100').fetchall()
            result = []
            for r in rows:
                b = self._public_batch(r, include_detail=False)
                b['candidate_count'] = con.execute('SELECT count(*) FROM prd_import_candidates WHERE batch_id=?', (r['id'],)).fetchone()[0]
                b['published_count'] = con.execute("SELECT count(*) FROM prd_import_candidates WHERE batch_id=? AND status='published'", (r['id'],)).fetchone()[0]
                result.append(b)
            return result

    def get_import_batch(self, actor, batch_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.read(snapshot=True) as con:
            row = con.execute('SELECT * FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '导入批次不存在')
            existing_rows, matches = self._import_requirement_matches(con, row['product_line_id'])
            candidates = []
            for candidate in con.execute(
                """SELECT c.*, r.req_code AS published_req_code, v.version_no AS published_version_no
                   FROM prd_import_candidates c
                   LEFT JOIN prd_requirements r ON r.id=c.published_req_id
                   LEFT JOIN prd_requirement_versions v ON v.id=c.published_version_id
                   WHERE c.batch_id=? ORDER BY c.position, c.id""",
                (batch_id,),
            ):
                candidates.append(self._public_candidate(con, candidate, matches))
            batch = self._public_batch(row, include_detail=True, candidates=candidates)
            batch['existing_requirements'] = existing_rows
            return batch

    @staticmethod
    def _import_requirement_matches(con, product_line_id: str):
        existing_rows = [
            dict(r)
            for r in con.execute(
                """SELECT id, req_code, title, module_name, submodule_name, submodule_path_json, latest_version_no, edit_status
                   FROM prd_requirements
                   WHERE product_line_id=? AND edit_status!='archived'
                   ORDER BY module_name, req_code""",
                (product_line_id,),
            ).fetchall()
        ]

        by_path = {}
        by_title: dict[str, list[dict[str, Any]]] = {}
        for er in existing_rows:
            path = _requirement_path(er)
            by_path.setdefault(path, []).append(er)
            by_title.setdefault(er['title'].strip().lower(), []).append(er)

        def matches(item):
            path = _requirement_path(item)
            same_title = by_title.get(item['title'].strip().lower(), [])
            exact = by_path.get(path, []) if path[0] else []
            legacy = [row for row in same_title if isinstance(_requirement_path(row)[1], str)]
            unknown = isinstance(path[1], str)
            if not exact and not unknown and path[0]:
                legacy_key = (path[0].lower(), item['submodule_name'].strip().lower(), path[2].lower())
                exact = [row for row in legacy if _requirement_path(row) == legacy_key]
            matched = exact[0] if len(exact) == 1 else None
            similar = [{**{key: value for key, value in row.items() if key not in ('edit_status', 'submodule_path_json')},
                        **_public_submodule(row)}
                       for row in same_title if row != matched]
            conflict = bool(exact) or (
                len(same_title) > 1 and (unknown or not path[0] or len(legacy) > 1)
            )
            if matched is not None:
                matched = {**matched, **_public_submodule(matched)}
                del matched['submodule_path_json']
            return matched, similar, conflict

        return existing_rows, matches

    def retry_import_batch(self, actor, batch_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            row = con.execute('SELECT * FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '导入批次不存在')
            if row['state'] in ('queued', 'running'):
                raise FactoryError('JOB_BUSY', '导入任务正在排队或执行中')
            con.execute('DELETE FROM prd_import_candidates WHERE batch_id=?', (batch_id,))
            con.execute(
                "UPDATE prd_import_batches SET state='queued', claim=NULL, lease_until=NULL, error_code=NULL, error_message=NULL, updated_at=? WHERE id=?",
                (now(), batch_id),
            )
            audit(con, actor.id, None, 'prd.import.retry', batch_id)
        return self.get_import_batch(actor, batch_id)

    def delete_import_batch(self, actor, batch_id: str) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            batch = con.execute('SELECT state, storage_key FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()
            if not batch:
                raise FactoryError('NOT_FOUND', '导入批次不存在')
            if batch['state'] in ('queued', 'running'):
                raise FactoryError('PRD_IMPORT_BATCH_BUSY', '批次正在排队或解析中，暂不可删除')
            counts = dict(con.execute(
                'SELECT status, COUNT(*) FROM prd_import_candidates WHERE batch_id=? GROUP BY status',
                (batch_id,),
            ).fetchall())
            keys = {batch['storage_key']}
            for asset in con.execute(
                "SELECT storage_key, thumb_key FROM prd_assets WHERE scope_kind='import' AND scope_id=?",
                (batch_id,),
            ):
                keys.update(asset)
            con.execute("DELETE FROM prd_assets WHERE scope_kind='import' AND scope_id=?", (batch_id,))
            con.execute('DELETE FROM prd_import_batches WHERE id=?', (batch_id,))
            audit(con, actor.id, None, 'prd.import.delete', batch_id)

        removed_files, cleanup_pending = self._cleanup_asset_files(keys)
        return {
            'deleted': True,
            'batch_id': batch_id,
            'discarded_pending_count': counts.get('pending', 0),
            'preserved_published_count': counts.get('published', 0),
            'removed_files': removed_files,
            'cleanup_pending': cleanup_pending,
        }

    def _cleanup_asset_files(self, keys) -> tuple[int, bool]:
        keys = sorted(set(filter(None, keys or ())))
        if not keys:
            return 0, False
        removed_files = 0
        cleanup_pending = False
        storage = self.settings.storage.resolve()
        # Keep writers out between the reference check and unlink.
        with self.db.transaction() as con:
            referenced = set()
            for start in range(0, len(keys), 400):
                batch = keys[start:start + 400]
                placeholders = ','.join(f'?{index}' for index in range(1, len(batch) + 1))
                rows = con.execute(
                    f'SELECT storage_key, thumb_key FROM prd_assets '
                    f'WHERE storage_key IN ({placeholders}) OR thumb_key IN ({placeholders})',
                    batch,
                )
                referenced.update(key for row in rows for key in row)
            for key in keys:
                if key in referenced:
                    continue
                path = storage / key
                try:
                    if not path.resolve().is_relative_to(storage / 'prd'):
                        cleanup_pending = True
                        continue
                    path.unlink()
                    removed_files += 1
                except FileNotFoundError:
                    continue
                except (OSError, RuntimeError):
                    cleanup_pending = True
        return removed_files, cleanup_pending

    def download_import_original(self, actor, batch_id: str) -> tuple[bytes, str]:
        self.require_maintainer(actor)
        with self.db.read() as con:
            row = con.execute('SELECT filename, storage_key FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '导入批次不存在')
            path = self.settings.storage / row['storage_key']
            if not path.exists():
                raise FactoryError('NOT_FOUND', '原始导入文件缺失')
            return path.read_bytes(), row['filename']

    def update_candidate(self, actor, batch_id: str, cand_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.require_maintainer(actor)
        with self.db.transaction() as con:
            row = con.execute('SELECT * FROM prd_import_candidates WHERE id=? AND batch_id=?', (cand_id, batch_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '候选需求不存在')
            if row['status'] == 'published':
                raise FactoryError('PRD_CANDIDATE_PUBLISHED', '该候选条目已发布，请直接编辑标准需求草稿')
            title = _clean_text(payload.get('title', row['title']), '子功能名称', 200)
            mod = _clean_text(payload.get('module_name', row['module_name']), '模块名称', 120)
            sub, path_json = _submodule_fields(payload, row)
            src_path = row['source_path']
            if 'source_path' in payload and payload['source_path'] != src_path:
                src_path = _clean_text(payload['source_path'], '章节路径', 500)
            impl = payload.get('implementation_status', row['implementation_status'])
            if impl not in VALID_IMPL_STATUS:
                raise FactoryError('INPUT_INVALID', '无效的实现状态')
            status = payload.get('status', row['status'])
            if status not in ('pending', 'ignored'):
                raise FactoryError('INPUT_INVALID', '候选状态仅支持 pending 或 ignored')
            target_req_id = payload.get('target_req_id', row['target_req_id'])
            if target_req_id:
                if not con.execute('SELECT 1 FROM prd_requirements WHERE id=?', (target_req_id,)).fetchone():
                    raise FactoryError('NOT_FOUND', '目标标准需求不存在')
            else:
                target_req_id = None
            pre = _encode(normalize_doc(payload['preconditions'])) if 'preconditions' in payload else row['preconditions_json']
            desc = _encode(normalize_doc(payload['description'])) if 'description' in payload else row['description_json']
            cons = _encode(normalize_doc(payload['constraints'])) if 'constraints' in payload else row['constraints_json']
            pend = _encode(_clean_str_list(payload['pending_items'])) if 'pending_items' in payload else row['pending_items_json']
            con.execute(
                """UPDATE prd_import_candidates
                   SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, source_path=?, implementation_status=?,
                       target_req_id=?, preconditions_json=?, description_json=?, constraints_json=?,
                       pending_items_json=?, status=?, updated_at=?
                   WHERE id=?""",
                (title, mod, sub, path_json, src_path, impl, target_req_id, pre, desc, cons, pend, status, now(), cand_id),
            )
            audit(con, actor.id, None, 'prd.import.candidate.update', cand_id)
            return self._public_candidate(con, con.execute('SELECT * FROM prd_import_candidates WHERE id=?', (cand_id,)).fetchone())

    def split_candidate(self, actor, batch_id: str, cand_id: str, new_title: str, *, split_after: int) -> dict[str, Any]:
        """Move the trailing saved description blocks into a new candidate."""
        self.require_maintainer(actor)
        clean_new = _clean_text(new_title, '拆分后新标题', 200, required=True)
        with self.db.transaction() as con:
            row = con.execute('SELECT * FROM prd_import_candidates WHERE id=? AND batch_id=?', (cand_id, batch_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '候选需求不存在')
            if row['status'] == 'published':
                raise FactoryError('PRD_CANDIDATE_PUBLISHED', '已发布的候选条目不可拆分')
            max_pos = con.execute('SELECT COALESCE(MAX(position), 0) FROM prd_import_candidates WHERE batch_id=?', (batch_id,)).fetchone()[0]
            new_id = identifier('pcnd')
            blocks = json.loads(row['description_json']).get('content', [])
            if not 0 < split_after < len(blocks):
                raise FactoryError('INPUT_INVALID', '请选择正文内部的拆分位置')
            first = _encode({'type': 'doc', 'content': blocks[:split_after]})
            new_desc = _encode({'type': 'doc', 'content': blocks[split_after:]})
            ts = now()
            con.execute(
                "UPDATE prd_import_candidates SET description_json=?, mapping_mode='manual_split', updated_at=? WHERE id=?",
                (first, ts, cand_id),
            )
            con.execute(
                """INSERT INTO prd_import_candidates (id, batch_id, position, title, module_name,
                    submodule_name, source_path, source_locator, mapping_mode, implementation_status,
                    target_req_id, preconditions_json, description_json, constraints_json, pending_items_json,
                    diagnostics_json, status, published_req_id, published_version_id, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    new_id, batch_id, max_pos + 1, clean_new, row['module_name'], row['submodule_name'],
                    row['source_path'], row['source_locator'], 'manual_split', row['implementation_status'],
                    None, row['preconditions_json'], new_desc, row['constraints_json'],
                    row['pending_items_json'], row['diagnostics_json'], 'pending', None, None, ts,
                    row['submodule_path_json'],
                ),
            )
            audit(con, actor.id, None, 'prd.import.candidate.split', new_id)
            return self._public_candidate(con, con.execute('SELECT * FROM prd_import_candidates WHERE id=?', (new_id,)).fetchone())

    def merge_candidates(self, actor, batch_id: str, candidate_ids: list[str], merged_title: str | None = None) -> dict[str, Any]:
        """Merge candidates into the first candidate and remove the absorbed rows."""
        self.require_maintainer(actor)
        if len(candidate_ids) < 2 or len(set(candidate_ids)) != len(candidate_ids):
            raise FactoryError('INPUT_INVALID', '合并至少需要选择 2 条候选需求')
        with self.db.transaction() as con:
            rows = [
                con.execute('SELECT * FROM prd_import_candidates WHERE id=? AND batch_id=?', (cid, batch_id)).fetchone()
                for cid in candidate_ids
            ]
            if any(r is None for r in rows):
                raise FactoryError('NOT_FOUND', '部分候选需求不存在')
            if any(r['status'] == 'published' for r in rows):
                raise FactoryError('PRD_CANDIDATE_PUBLISHED', '已发布的候选条目不可合并')
            primary = rows[0]
            title = _clean_text(merged_title or primary['title'], '合并标题', 200, required=True)
            pre = _merge_deduplicated_docs([json.loads(r['preconditions_json']) for r in rows])
            desc = merge_docs([json.loads(r['description_json']) for r in rows])
            cons = _merge_deduplicated_docs([json.loads(r['constraints_json']) for r in rows])
            pend: list[str] = []
            for r in rows:
                for p in json.loads(r['pending_items_json'] or '[]'):
                    if p not in pend:
                        pend.append(p)
            ts = now()
            con.execute(
                """UPDATE prd_import_candidates
                   SET title=?, preconditions_json=?, description_json=?, constraints_json=?,
                       pending_items_json=?, mapping_mode='manual_merged', updated_at=?
                   WHERE id=?""",
                (title, _encode(pre), _encode(desc), _encode(cons), _encode(pend), ts, primary['id']),
            )
            for secondary in rows[1:]:
                con.execute('DELETE FROM prd_import_candidates WHERE id=?', (secondary['id'],))
            audit(con, actor.id, None, 'prd.import.candidate.merge', primary['id'])
            return self._public_candidate(con, con.execute('SELECT * FROM prd_import_candidates WHERE id=?', (primary['id'],)).fetchone())

    def _validate_import_selection(
        self, con, batch, candidate_ids: list[str],
        expected_targets: dict[str, dict[str, Any]],
    ):
        _, matches = self._import_requirement_matches(con, batch['product_line_id'])
        selection, blocked, conflicts, changed = [], [], [], []
        new_paths = {}
        for cid in dict.fromkeys(candidate_ids):
            cand = con.execute(
                'SELECT * FROM prd_import_candidates WHERE id=? AND batch_id=?', (cid, batch['id']),
            ).fetchone()
            if not cand:
                raise FactoryError('NOT_FOUND', f'Import candidate not found: {cid}')
            if cand['status'] == 'published':
                conflicts.append({'candidate_id': cid, 'code': 'PRD_CANDIDATE_PUBLISHED',
                                  'message': 'The candidate has already been published'})
                continue
            description = json.loads(cand['description_json'])
            blocked.extend(
                {'candidate_id': cid, **issue}
                for issue in _import_publication_issues(cand['title'], description, read_submodule_path(cand))
            )
            target_id = cand['target_req_id']
            req = None
            if target_id:
                req = con.execute('SELECT * FROM prd_requirements WHERE id=?', (target_id,)).fetchone()
                if not req:
                    raise FactoryError('NOT_FOUND', 'Target standard requirement not found')
            else:
                matched, similar, conflict = matches(cand)
                if conflict:
                    conflicts.append({'candidate_id': cid, 'matched_requirement': matched, 'similar_matches': similar})
                path = _requirement_path(cand)
                if path[0]:
                    other_id = new_paths.setdefault(path, cid)
                    if other_id != cid:
                        conflicts.append({'candidate_id': cid, 'conflicting_candidate_id': other_id,
                                          'code': 'PRD_IMPORT_DUPLICATE_PATH'})

            expected = expected_targets.get(cid, {})
            expected_version = expected.get('expected_version_no')
            actual_version = req['latest_version_no'] if req else None
            if (
                expected.get('target_req_id') != target_id
                or expected_version != actual_version
            ):
                changed.append({
                    'candidate_id': cid, 'target_req_id': target_id,
                    'expected_version_no': expected_version, 'actual_version_no': actual_version,
                })
            selection.append((cand, description, req))

        for issues, code, message in (
            (blocked, 'PRD_IMPORT_VALIDATION_FAILED', 'Selected candidates are missing titles or substantive descriptions'),
            (conflicts, 'PRD_IMPORT_CONFLICT', 'Selected candidates conflict with the current import or requirement library'),
            (changed, 'PRD_IMPORT_TARGET_CHANGED', 'An import update target has changed'),
        ):
            if issues:
                raise FactoryError(code, message, {'issues': issues})
        return selection

    def publish_candidates(
        self,
        actor,
        batch_id: str,
        candidate_ids: list[str],
        *,
        publish_immediately: bool = True,
        idempotency_key: str | None = None,
        expected_targets: dict[str, dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Publish selected candidates to the standard requirement library (new or updating existing draft)."""
        self.require_maintainer(actor)
        if not candidate_ids:
            raise FactoryError('INPUT_INVALID', '请至少选择 1 条候选需求')
        candidate_ids = list(dict.fromkeys(candidate_ids))
        expected_targets = {
            cid: {key: target.get(key) for key in ('target_req_id', 'expected_version_no')}
            for cid, target in (expected_targets or {}).items() if cid in candidate_ids
        }
        request_hash = hashlib.sha256(json.dumps({
            'candidate_ids': sorted(candidate_ids),
            'publish_immediately': publish_immediately,
            'expected_targets': expected_targets,
        }, sort_keys=True).encode()).hexdigest()
        created: list[dict[str, Any]] = []
        with self.db.transaction() as con:
            batch = con.execute('SELECT * FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()
            if not batch:
                raise FactoryError('NOT_FOUND', '导入批次不存在')
            if idempotency_key is not None:
                receipt = con.execute(
                    'SELECT batch_id, actor_id, response_json FROM prd_import_publish_receipts WHERE idempotency_key=?',
                    (idempotency_key,),
                ).fetchone()
                if receipt:
                    if receipt['batch_id'] != batch_id:
                        raise FactoryError('INPUT_INVALID', 'The idempotency key belongs to another import batch')
                    stored = json.loads(receipt['response_json'])
                    if receipt['actor_id'] != actor.id or stored.get('request_hash') != request_hash:
                        raise FactoryError('PRD_IMPORT_IDEMPOTENCY_CONFLICT',
                                           'The idempotency key cannot be reused for this import request')
                    return {**stored['response'], 'idempotent_replay': True}

            line = self._require_product_line(con, batch['product_line_id'])
            selection = self._validate_import_selection(
                con, batch, candidate_ids, expected_targets,
            )
            for cand, desc_doc, req in selection:
                cid = cand['id']
                pre_doc = json.loads(cand['preconditions_json'])
                cons_doc = json.loads(cand['constraints_json'])
                ts = now()

                if req:
                    req_id = req['id']
                    req_code = req['req_code']
                else:
                    req_id = identifier('req')
                    req_code = self._next_req_code(con, line['code_prefix'])
                    con.execute(
                        """INSERT INTO prd_requirements (id, req_code, product_line_id, module_name, submodule_name,
                    catalog_node_id, title, edit_status, implementation_status, latest_version_id,
                    latest_version_no, created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (
                            req_id, req_code, batch['product_line_id'], cand['module_name'], cand['submodule_name'], None,
                            cand['title'], 'published' if publish_immediately else 'draft', cand['implementation_status'],
                            None, 0, actor.id, ts, ts,
                            cand['submodule_path_json'],
                        ),
                    )

                # Copy import-scoped assets to standard-scoped assets bound to req_id
                all_aids = extract_asset_ids(pre_doc) + extract_asset_ids(desc_doc) + extract_asset_ids(cons_doc)
                mapping = self.copy_assets_to_scope(con, actor.id, list(dict.fromkeys(all_aids)), 'standard', req_id)
                if mapping:
                    pre_doc = remap_asset_ids(pre_doc, mapping)
                    desc_doc = remap_asset_ids(desc_doc, mapping)
                    cons_doc = remap_asset_ids(cons_doc, mapping)

                # Create a new version (or update existing draft on target_req_id)
                existing_draft = con.execute(
                    "SELECT * FROM prd_requirement_versions WHERE requirement_id=? AND status='draft' ORDER BY version_no DESC LIMIT 1",
                    (req_id,),
                ).fetchone()
                if existing_draft:
                    ver_id = existing_draft['id']
                    ver_no = existing_draft['version_no']
                    con.execute(
                        """UPDATE prd_requirement_versions
                           SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, preconditions_json=?, description_json=?,
                               constraints_json=?, pending_items_json=?, implementation_status=?,
                               source_batch_id=?, source_filename=?, source_path=?, source_locator=?,
                               status=?, published_by=?, published_at=?, updated_at=?
                           WHERE id=?""",
                        (
                            cand['title'], cand['module_name'], cand['submodule_name'], cand['submodule_path_json'],
                            _encode(pre_doc), _encode(desc_doc), _encode(cons_doc),
                            cand['pending_items_json'], cand['implementation_status'],
                            batch_id, batch['filename'], cand['source_path'], cand['source_locator'],
                            'published' if publish_immediately else 'draft',
                            actor.id if publish_immediately else None, ts if publish_immediately else None, ts,
                            ver_id,
                        ),
                    )
                else:
                    ver_no = con.execute(
                        'SELECT COALESCE(MAX(version_no), 0) + 1 FROM prd_requirement_versions WHERE requirement_id=?',
                        (req_id,),
                    ).fetchone()[0]
                    ver_id = identifier('rqv')
                    con.execute(
                        """INSERT INTO prd_requirement_versions (id, requirement_id, version_no, status, title,
                    module_name, submodule_name, preconditions_json, description_json, constraints_json,
                    applicable_versions_json, dependencies_json, pending_items_json, implementation_status, source_batch_id,
                    source_filename, source_path, source_locator, published_by, published_at,
                    created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (
                            ver_id, req_id, ver_no, 'published' if publish_immediately else 'draft',
                            cand['title'], cand['module_name'], cand['submodule_name'],
                            _encode(pre_doc), _encode(desc_doc), _encode(cons_doc),
                            '[]', '[]', cand['pending_items_json'], cand['implementation_status'],
                            batch_id, batch['filename'], cand['source_path'], cand['source_locator'],
                            actor.id if publish_immediately else None, ts if publish_immediately else None,
                            actor.id, ts, ts,
                            cand['submodule_path_json'],
                        ),
                    )

                if publish_immediately:
                    con.execute(
                        """UPDATE prd_requirements
                           SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, edit_status='published',
                               implementation_status=?, latest_version_id=?, latest_version_no=?, updated_at=?
                           WHERE id=?""",
                        (cand['title'], cand['module_name'], cand['submodule_name'], cand['submodule_path_json'], cand['implementation_status'], ver_id, ver_no, ts, req_id),
                    )
                con.execute(
                    "UPDATE prd_import_candidates SET status='published', published_req_id=?, published_version_id=?, updated_at=? WHERE id=?",
                    (req_id, ver_id, ts, cid),
                )
                created.append({
                    'candidate_id': cid, 'requirement_id': req_id, 'req_code': req_code,
                    'version_id': ver_id, 'version_no': ver_no, 'action': 'updated' if req else 'created',
                })
            audit(con, actor.id, None, 'prd.import.publish', batch_id)
            response = {'batch_id': batch_id, 'idempotent_replay': False, 'published': created}
            if idempotency_key is not None:
                con.execute(
                    'INSERT INTO prd_import_publish_receipts VALUES(?,?,?,?,?)',
                    (idempotency_key, batch_id, actor.id,
                     _encode({'request_hash': request_hash, 'response': response}), now()),
                )
            return response
