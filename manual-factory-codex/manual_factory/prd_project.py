"""Project PRD workspace (P2: selection, pinning, editing, TOC) & P3 (validation, review, frozen delivery, diff)."""
from __future__ import annotations

import json
import os
import re
from contextlib import contextmanager
from datetime import datetime, timedelta
import zipfile
from pathlib import Path
from typing import Any

from .database import audit, decode, identifier, now
from .errors import FactoryError
from .prd_library import PrdLibrary, VALID_IMPL_STATUS, _clean_str_list, _clean_text, _encode, _public_submodule, _submodule_fields, read_submodule_path
from .prd_richtext import (
    empty_doc,
    extract_asset_ids,
    extract_plain_text,
    has_substantive_content,
    normalize_doc,
    remap_asset_ids,
    unresolved_markers,
)
from .prd_toc_normalize import PrdTocNormalization
from .prd_word import PRD_BUILTIN_TEMPLATE_ID, load_prd_builtin_template
from .storage import canonical, digest

PRESET_TOC_SECTIONS = (
    ('overview', '项目概述', True),
    ('references', '参考依据', True),
    ('system_analysis', '系统需求分析', True),
    ('functional', '功能需求', True),
    ('interfaces', '接口集成', True),
    ('non_functional', '非功能需求', True),
    ('appendix', '附录', True),
)
BODY_SECTIONS = ('preconditions', 'description', 'constraints')


class PrdProjectService(PrdTocNormalization):
    """Service layer for P2 & P3."""

    def __init__(self, service):
        self.service = service
        self.db = service.db
        self.settings = service.settings
        self.lib = PrdLibrary(service)

    # ---------- PRD Project List & Standalone Creation ----------
    def list_projects(self, actor) -> list[dict[str, Any]]:
        with self.db.read() as con:
            rows = con.execute(
                """SELECT p.id, p.name, p.customer, p.platform_name, p.project_kind, p.owner, p.status, p.updated_at,
                          w.document_title, w.draft_revision, w.updated_at AS prd_updated_at,
                          (SELECT count(*) FROM prd_project_items i WHERE i.project_id=p.id) AS item_count,
                          (SELECT count(*) FROM prd_deliveries d WHERE d.project_id=p.id AND d.state='succeeded') AS delivery_count
                   FROM projects p
                   LEFT JOIN prd_projects w ON w.project_id=p.id
                   WHERE p.status!='deleted'
                     AND p.id NOT IN (SELECT project_id FROM project_deletions)
                     AND (p.project_kind IN ('prd','standard') OR (p.project_kind='container' AND w.project_id IS NOT NULL))
                     AND (? OR p.owner=? OR EXISTS(SELECT 1 FROM memberships m WHERE m.project_id=p.id AND m.actor=?))
                   ORDER BY COALESCE(w.updated_at, p.updated_at) DESC""",
                (actor.role == 'admin', actor.id, actor.id),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d['can_edit'] = os.environ.get('MF_COMPAT_READONLY') != '1' and actor.role != 'viewer' and (actor.role == 'admin' or d['owner'] == actor.id or bool(
                    con.execute("SELECT 1 FROM memberships WHERE project_id=? AND actor=? AND access IN ('write','edit')", (d['id'], actor.id)).fetchone()
                ))
                out.append(d)
            return out

    def create_prd_project(
        self,
        actor,
        *,
        name: str,
        customer: str = '',
        platform_name: str = '',
        document_title: str = '',
        requirement_ids: list[str] | None = None,
        version_overrides: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        self.lib.require_maintainer(actor)
        clean_name = _clean_text(name, '项目名称', 200, required=True)
        clean_cust = _clean_text(customer, '客户名称', 200, required=False)
        clean_plat = _clean_text(platform_name, '平台名称', 200, required=False)
        clean_doc_title = _clean_text(document_title, '文档标题', 200, required=False) or f'{clean_name}需求规格说明书'
        pid = identifier('prj')
        ts = now()
        with self.db.transaction() as con:
            con.execute(
                "INSERT INTO projects(id,owner,baseline_id,name,customer,platform_name,status,config,edit_version,created_at,updated_at,project_kind) "
                "VALUES(?,?,NULL,?,?,?,'draft','{}',1,?,?, 'prd')",
                (pid, actor.id, clean_name, clean_cust, clean_plat, ts, ts),
            )
            self._ensure_workspace(con, actor, {'id': pid, 'name': clean_name}, clean_doc_title)
            audit(con, actor.id, pid, 'prd.project.create', pid)
            if requirement_ids:
                project = self.lib.require_project_edit(con, actor, pid)
                self._adopt(con, actor, project, requirement_ids, version_overrides=version_overrides)
        return self.get_workspace(actor, pid)

    # ---------- Workspace Initialization ----------
    def _ensure_workspace(self, con, actor, project: dict[str, Any], document_title: str = '') -> dict[str, Any]:
        pid = project['id']
        ws = con.execute('SELECT * FROM prd_projects WHERE project_id=?', (pid,)).fetchone()
        if ws is None:
            ts = now()
            doc_title = document_title.strip() or f"{project['name']}需求规格说明书"
            con.execute(
                'INSERT INTO prd_projects VALUES(?,?,?,?,?,?,?)',
                (pid, doc_title, PRD_BUILTIN_TEMPLATE_ID, 1, 1, actor.id, ts),
            )
            for pos, (pkey, title, enabled) in enumerate(PRESET_TOC_SECTIONS):
                node_id = identifier('ptn')
                con.execute(
                    'INSERT INTO prd_project_toc VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (node_id, pid, None, pos, 'section', title, None, _encode(empty_doc()), int(enabled), pkey, ts),
                )
                self._mark_toc_origin(con, pid, node_id, 'preset', ts)
            ws = con.execute('SELECT * FROM prd_projects WHERE project_id=?', (pid,)).fetchone()
        return dict(ws)

    @staticmethod
    def _mark_toc_origin(con, project_id, node_id, origin, timestamp, source_path=None):
        con.execute(
            """INSERT INTO prd_toc_node_meta (node_id, project_id, origin, source_path_json, updated_at)
               VALUES(?,?,?,?,?)
               ON CONFLICT(node_id) DO UPDATE SET origin=excluded.origin, updated_at=excluded.updated_at""",
            (node_id, project_id, origin, _encode(source_path) if source_path is not None else None, timestamp),
        )

    def _bump_revision(self, con, project_id: str, actor_id: str) -> int:
        ts = now()
        con.execute(
            'UPDATE prd_projects SET draft_revision=draft_revision+1, updated_by=?, updated_at=? WHERE project_id=?',
            (actor_id, ts, project_id),
        )
        return con.execute('SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,)).fetchone()[0]

    def _public_item(self, row) -> dict[str, Any]:
        d = decode(
            row,
            'preconditions_json',
            'description_json',
            'constraints_json',
            'pending_items_json',
            'customized_fields_json',
        )
        return {
            'id': d['id'],
            'project_id': d['project_id'],
            'source_requirement_id': d['source_requirement_id'],
            'source_version_id': d['source_version_id'],
            'source_version_no': d['source_version_no'],
            'source_product_line_id': d['source_product_line_id'],
            'source_req_code': d['source_req_code'],
            'title': d['title'],
            'module_name': d['module_name'],
            'submodule_name': d['submodule_name'],
            **_public_submodule(d),
            'preconditions': d['preconditions_json'],
            'description': d['description_json'],
            'constraints': d['constraints_json'],
            'pending_items': d['pending_items_json'],
            'implementation_status': d['implementation_status'],
            'customized_fields': d['customized_fields_json'],
            'revision': d['revision'],
            'created_by': d['created_by'],
            'created_at': d['created_at'],
            'updated_at': d['updated_at'],
        }

    def _public_toc(self, row) -> dict[str, Any]:
        d = dict(row)
        return {
            'id': d['id'],
            'project_id': d['project_id'],
            'parent_id': d['parent_id'],
            'position': d['position'],
            'node_kind': d['node_kind'],
            'title': d['title'],
            'item_id': d['item_id'],
            'free_content': json.loads(d['free_content_json']) if d['free_content_json'] else empty_doc(),
            'enabled': bool(d['enabled']),
            'preset_key': d['preset_key'],
            'updated_at': d['updated_at'],
        }

    @contextmanager
    def _read_workspace(self, actor, project_id):
        readonly = os.environ.get('MF_COMPAT_READONLY') == '1'
        with self.db.read(snapshot=True) as con:
            project = self.lib.require_project_read(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_projects WHERE project_id=?', (project_id,)).fetchone()
            if row is not None:
                yield con, project, dict(row)
                return
            if readonly:
                raise FactoryError('NOT_FOUND', 'PRD workspace is not enabled')
        with self.db.transaction() as con:
            project = self.lib.require_project_read(con, actor, project_id)
            yield con, project, self._ensure_workspace(con, actor, project)

    def get_workspace(self, actor, project_id: str) -> dict[str, Any]:
        with self._read_workspace(actor, project_id) as (con, project, ws):
            items = [
                {**self._public_item(row), 'dependencies': json.loads(row['source_dependencies_json'] or '[]')}
                for row in con.execute(
                    """SELECT i.*, v.dependencies_json AS source_dependencies_json
                       FROM prd_project_items i
                       LEFT JOIN prd_requirement_versions v ON v.id=i.source_version_id
                       WHERE i.project_id=? ORDER BY i.created_at, i.id""",
                    (project_id,),
                )
            ]
            latest_versions = dict(con.execute(
                """SELECT id, latest_version_no FROM prd_requirements WHERE id IN (
                       SELECT source_requirement_id FROM prd_project_items WHERE project_id=?
                   )""",
                (project_id,),
            ).fetchall())
            for it in items:
                latest = latest_versions.get(it['source_requirement_id']) if it['source_requirement_id'] else None
                upgrade_available = bool(latest and (it['source_version_no'] or 0) < latest)
                it['upgrade_available'] = upgrade_available
                it['latest_standard_version_no'] = latest if upgrade_available else it['source_version_no']

            toc = [
                self._public_toc(r)
                for r in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,)).fetchall()
            ]
            latest_review = con.execute(
                'SELECT * FROM prd_reviews WHERE project_id=? ORDER BY created_at DESC LIMIT 1',
                (project_id,),
            ).fetchone()
            can_edit = os.environ.get('MF_COMPAT_READONLY') != '1' and actor.role != 'viewer' and (actor.role == 'admin' or project['owner'] == actor.id or bool(
                con.execute("SELECT 1 FROM memberships WHERE project_id=? AND actor=? AND access IN ('write','edit')", (project_id, actor.id)).fetchone()
            ))
            return {
                'project': {
                    'id': project['id'],
                    'name': project['name'],
                    'customer': project['customer'],
                    'platform_name': project['platform_name'],
                },
                'workspace': ws,
                'can_edit': can_edit,
                'items': items,
                'toc': toc,
                'latest_review': dict(latest_review) if latest_review else None,
            }

    def update_workspace_settings(self, actor, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            ws = self._ensure_workspace(con, actor, project)
            doc_title = _clean_text(payload.get('document_title', ws['document_title']), '文档标题', 200, required=True)
            tpl_id = str(payload.get('word_template_id', ws['word_template_id']) or PRD_BUILTIN_TEMPLATE_ID).strip()
            self._resolve_template(con, tpl_id)
            con.execute(
                'UPDATE prd_projects SET document_title=?, word_template_id=?, updated_by=?, updated_at=? WHERE project_id=?',
                (doc_title, tpl_id, actor.id, now(), project_id),
            )
            audit(con, actor.id, project_id, 'prd.workspace.settings', project_id)
        return self.get_workspace(actor, project_id)

    # ---------- P2: Cross-Product Selection Preview & Commit ----------
    def _adoption_version(self, con, req, version_overrides):
        if version_overrides and req['id'] in version_overrides:
            version = con.execute(
                "SELECT * FROM prd_requirement_versions WHERE id=? AND requirement_id=? AND status='published'",
                (version_overrides[req['id']], req['id']),
            ).fetchone()
            if not version:
                raise FactoryError('INPUT_INVALID', '指定的标准需求版本不存在或尚未发布')
            return version
        if not req['latest_version_id']:
            raise FactoryError('PRD_NOT_PUBLISHED', f"标准需求「{req['title']}」尚未发布正式版本，不可选配")
        return con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (req['latest_version_id'],)).fetchone()

    def preview_adopt(
        self, actor, project_id: str, requirement_ids: list[str], *,
        version_overrides=None, confirmed_dependency_ids=None, parent_toc_id=None, section_choices=None,
    ) -> dict[str, Any]:
        with self.db.read(snapshot=True) as con:
            self.lib.require_project_edit(con, actor, project_id)
            plan, _ = self._plan_adopt(
                con, project_id, requirement_ids, confirmed_dependency_ids, parent_toc_id,
                version_overrides, section_choices, missing_code='NOT_FOUND',
            )
            return plan

    @staticmethod
    def _toc_ancestry(nodes, node_id):
        chain = []
        seen = set()
        while node_id is not None:
            if node_id in seen or node_id not in nodes:
                raise FactoryError('INPUT_INVALID', '目录父子关系无效')
            seen.add(node_id)
            node = nodes[node_id]
            chain.append(node)
            node_id = node['parent_id']
        return list(reversed(chain))

    @staticmethod
    def _depth_warning(depth, path):
        return {'depth': depth, 'path': path, 'excess_levels': depth - 8}

    def _plan_adopt(
        self, con, project_id, requirement_ids, confirmed_dependency_ids=None, parent_toc_id=None,
        version_overrides=None, section_choices=None, *, expected_revision=None, missing_code='PRD_NOT_PUBLISHED',
    ):
        workspace = con.execute(
            'SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,),
        ).fetchone()
        revision = workspace['draft_revision'] if workspace else 1
        if expected_revision is not None and expected_revision != revision:
            raise FactoryError('REVISION_CONFLICT', '项目修订已变化，请重新预览', {'project_revision': revision})

        existing_req_ids = {
            r['source_requirement_id']
            for r in con.execute('SELECT source_requirement_id FROM prd_project_items WHERE project_id=? AND source_requirement_id IS NOT NULL', (project_id,)).fetchall()
        }
        unique_ids = list(dict.fromkeys(rid for rid in [*requirement_ids, *(confirmed_dependency_ids or [])] if rid))
        to_adopt = []
        duplicates = []
        suggested_dep_ids: list[str] = []
        pending_summary = []
        selected = {}

        for rid in unique_ids:
            if rid in existing_req_ids and rid not in (version_overrides or {}):
                req = con.execute('SELECT req_code, title FROM prd_requirements WHERE id=?', (rid,)).fetchone()
                duplicates.append({'requirement_id': rid, **dict(req)})
                continue
            req = con.execute(
                'SELECT r.*, pl.name AS product_line_name FROM prd_requirements r JOIN prd_product_lines pl ON pl.id=r.product_line_id WHERE r.id=?',
                (rid,),
            ).fetchone()
            if not req:
                raise FactoryError(missing_code, f'标准需求不存在: {rid}')
            ver = self._adoption_version(con, req, version_overrides)
            if rid in existing_req_ids:
                duplicates.append({'requirement_id': rid, 'req_code': req['req_code'], 'title': req['title']})
                continue
            selected[rid] = (req, ver)
            deps = json.loads(ver['dependencies_json'] or '[]')
            pends = json.loads(ver['pending_items_json'] or '[]')
            for dep_id in deps:
                if dep_id not in unique_ids and dep_id not in existing_req_ids and dep_id not in suggested_dep_ids:
                    suggested_dep_ids.append(dep_id)
            if pends:
                pending_summary.append({'requirement_id': rid, 'title': ver['title'], 'pending_items': pends})
            to_adopt.append({
                'requirement_id': rid,
                'req_code': req['req_code'],
                'product_line_id': req['product_line_id'],
                'product_line_name': req['product_line_name'],
                'module_name': ver['module_name'],
                'submodule_name': ver['submodule_name'],
                **_public_submodule(ver),
                'title': ver['title'],
                'version_id': ver['id'],
                'source_path': ver['source_path'],
                'version_no': ver['version_no'],
                'implementation_status': ver['implementation_status'],
                'pending_items': pends,
                'dependencies': deps,
                'preconditions': json.loads(ver['preconditions_json']),
                'description': json.loads(ver['description_json']),
                'constraints': json.loads(ver['constraints_json']),
            })

        suggested_dependencies = []
        for dep_id in suggested_dep_ids:
            dreq = con.execute(
                'SELECT r.*, pl.name AS product_line_name FROM prd_requirements r JOIN prd_product_lines pl ON pl.id=r.product_line_id WHERE r.id=?',
                (dep_id,),
            ).fetchone()
            if dreq and dreq['latest_version_id']:
                version = self._adoption_version(con, dreq, version_overrides)
                suggested_dependencies.append({
                    'requirement_id': dreq['id'],
                    'req_code': dreq['req_code'],
                    'product_line_name': dreq['product_line_name'],
                    'title': version['title'],
                    'version_no': version['version_no'],
                    'version_id': version['id'],
                    'module_name': version['module_name'],
                    'submodule_name': version['submodule_name'],
                    **_public_submodule(version),
                })

        nodes = {row['id']: dict(row) for row in con.execute(
            """SELECT t.*, m.origin FROM prd_project_toc t
               LEFT JOIN prd_toc_node_meta m ON m.node_id=t.id
               WHERE t.project_id=? ORDER BY t.position, t.id""", (project_id,),
        )}
        if parent_toc_id and parent_toc_id not in nodes:
            raise FactoryError('NOT_FOUND', '目标目录节点不存在')
        functional = next((node['id'] for node in nodes.values() if node['preset_key'] == 'functional'), None)
        restore_functional = workspace is not None and functional is None and bool(selected) and not parent_toc_id
        if workspace is None or restore_functional:
            functional = 'preset:functional'
            nodes[functional] = {
                'id': functional, 'parent_id': None,
                'title': next(title for key, title, _ in PRESET_TOC_SECTIONS if key == 'functional'), 'enabled': 1,
            }
        target_parent = parent_toc_id or functional
        index = {}
        for node in nodes.values():
            if node.get('node_kind') == 'section':
                index.setdefault((node['parent_id'], node['title']), []).append(node['id'])

        planned_nodes = {}
        if restore_functional:
            planned_nodes[functional] = {
                'temp_id': functional, 'parent_id': None, 'title': nodes[functional]['title'],
                'node_kind': 'section', 'depth': 1, 'action': 'create',
                'requirement_id': None, 'source_path': [],
            }
        expansions = {}
        section_conflicts = {}
        for rid, (req, ver) in selected.items():
            parent = target_parent
            path = read_submodule_path(ver)
            if path is None:
                path = [ver['submodule_name']] if ver['submodule_name'] else []
            labels = [req['product_line_name'], ver['module_name'], *path] if not parent_toc_id else []
            source_path = []
            for title in filter(None, labels):
                source_path.append(title)
                key = (parent, title)
                matches = index.get(key, [])
                automatic = [node_id for node_id in matches if nodes[node_id]['origin'] == 'auto']
                planned_match = next((node_id for node_id in matches if node_id in planned_nodes), None)
                if planned_match:
                    chosen = planned_match
                elif len(matches) == 1 and len(automatic) == 1:
                    chosen = automatic[0]
                elif matches:
                    choice_id = digest(canonical(key))
                    chosen = (section_choices or {}).get(choice_id)
                    if chosen != 'create' and chosen not in matches:
                        section_conflicts[choice_id] = {
                            'choice_id': choice_id, 'parent_id': parent, 'title': title, 'node_ids': matches,
                        }
                        chosen = 'create'
                else:
                    chosen = 'create'

                if chosen == 'create':
                    node_id = f'new:{len(planned_nodes)}'
                    nodes[node_id] = {
                        'id': node_id, 'parent_id': parent, 'title': title, 'enabled': 1, 'origin': 'auto',
                    }
                    index[key] = [*matches, node_id]
                    action = 'create'
                else:
                    node_id = chosen
                    action = 'reuse'

                if node_id not in planned_nodes:
                    planned_nodes[node_id] = {
                        'temp_id': node_id, 'parent_id': parent, 'title': title, 'node_kind': 'section',
                        'depth': len(self._toc_ancestry(nodes, node_id)), 'action': action,
                        'requirement_id': None, 'source_path': list(source_path),
                    }
                parent = node_id

            ancestors = self._toc_ancestry(nodes, parent)
            for ancestor in ancestors:
                if not ancestor['enabled']:
                    expansions[ancestor['id']] = {'node_id': ancestor['id'], 'title': ancestor['title']}
            source = [req['product_line_name'], ver['module_name'], *path, ver['title']]
            node_id = f'new:{len(planned_nodes)}'
            nodes[node_id] = {'id': node_id, 'parent_id': parent, 'title': ver['title'], 'enabled': 1}
            planned_nodes[node_id] = {
                'temp_id': node_id, 'parent_id': parent, 'title': ver['title'], 'node_kind': 'requirement',
                'depth': len(ancestors) + 1, 'action': 'create', 'requirement_id': rid, 'source_path': source,
            }

        visible = [node for node in nodes.values() if node['enabled'] or node['id'] in expansions]
        enabled_ids = {node['id'] for node in visible}
        paths = {node['id']: self._toc_ancestry(nodes, node['id']) for node in visible}
        enabled_paths = {
            node_id: chain for node_id, chain in paths.items()
            if all(part['id'] in enabled_ids for part in chain)
        }
        max_depth = max(map(len, enabled_paths.values()), default=0)
        warnings = [
            {'node_id': node_id, **self._depth_warning(len(chain), [part['title'] for part in chain])}
            for node_id, chain in enabled_paths.items() if len(chain) > 8
        ]
        plan = {
            'to_adopt': to_adopt, 'duplicates': duplicates,
            'suggested_dependencies': suggested_dependencies, 'pending_summary': pending_summary,
            'project_revision': revision, 'planned_nodes': list(planned_nodes.values()),
            'depth_warnings': warnings, 'scope_expansions': list(expansions.values()),
            'max_depth': max_depth, 'section_conflicts': list(section_conflicts.values()),
        }
        plan['plan_digest'] = digest(canonical(plan))
        return plan, selected

    @staticmethod
    def _next_toc_position(con, project_id, parent_id):
        return con.execute(
            'SELECT COALESCE(MAX(position), -1) + 1 FROM prd_project_toc WHERE project_id=? AND parent_id IS ?',
            (project_id, parent_id),
        ).fetchone()[0]

    def commit_adopt(
        self, actor, project_id: str, requirement_ids: list[str], *,
        confirmed_dependency_ids=None, parent_toc_id=None, version_overrides=None,
        expected_revision=None, request_id=None, plan_digest=None, section_choices=None,
    ) -> dict[str, Any]:
        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            request_digest = digest(canonical([
                requirement_ids, confirmed_dependency_ids, parent_toc_id, version_overrides,
                expected_revision, plan_digest, section_choices,
            ]))
            receipt_key = (project_id, actor.id, request_id)
            if request_id is not None:
                receipt = con.execute(
                    """SELECT request_digest, response_json FROM prd_adopt_receipts
                       WHERE project_id=? AND actor_id=? AND request_id=?""", receipt_key,
                ).fetchone()
                if receipt:
                    if receipt['request_digest'] != request_digest:
                        raise FactoryError('REVISION_CONFLICT', '请求 ID 已用于另一组选配参数')
                    return json.loads(receipt['response_json'])
            result = self._adopt(
                con, actor, project, requirement_ids, confirmed_dependency_ids, parent_toc_id,
                version_overrides=version_overrides, expected_revision=expected_revision,
                plan_digest=plan_digest, section_choices=section_choices,
            )
            if request_id is not None:
                con.execute(
                    """INSERT INTO prd_adopt_receipts
                       (project_id, actor_id, request_id, request_digest, response_json) VALUES(?,?,?,?,?)""",
                    (*receipt_key, request_digest, _encode(result)),
                )
            return result

    def _adopt(
        self, con, actor, project, requirement_ids, confirmed_dependency_ids=None, parent_toc_id=None, *,
        version_overrides=None, expected_revision=None, plan_digest=None, section_choices=None,
    ):
        project_id = project['id']
        if not any(requirement_ids or []) and not any(confirmed_dependency_ids or []):
            raise FactoryError('INPUT_INVALID', '请选择至少一条标准需求')
        plan, requirements = self._plan_adopt(
            con, project_id, requirement_ids, confirmed_dependency_ids, parent_toc_id,
            version_overrides, section_choices, expected_revision=expected_revision,
        )
        revision = plan['project_revision']
        if plan_digest is not None and plan_digest != plan['plan_digest']:
            raise FactoryError('REVISION_CONFLICT', '选配计划已变化，请重新预览', {'project_revision': revision})
        if plan['section_conflicts']:
            raise FactoryError('REVISION_CONFLICT', '请选择复用同名章节或新建章节',
                               {'section_conflicts': plan['section_conflicts']})
        self._ensure_workspace(con, actor, project)
        functional = con.execute(
            "SELECT id FROM prd_project_toc WHERE project_id=? AND preset_key='functional'", (project_id,),
        ).fetchone()
        node_ids = {'preset:functional': functional['id']} if functional else {}
        adopted = []
        ts = now()
        for expansion in plan['scope_expansions']:
            con.execute('UPDATE prd_project_toc SET enabled=1, updated_at=? WHERE id=?', (ts, expansion['node_id']))
        for node in plan['planned_nodes']:
            if node['action'] == 'reuse':
                continue
            parent = node_ids.get(node['parent_id'], node['parent_id'])
            toc_id = identifier('ptn')
            node_ids[node['temp_id']] = toc_id
            pos = self._next_toc_position(con, project_id, parent)
            if node['node_kind'] == 'section':
                preset_key = 'functional' if node['temp_id'] == 'preset:functional' else ''
                con.execute(
                    'INSERT INTO prd_project_toc VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (toc_id, project_id, parent, pos, 'section', node['title'], None, _encode(empty_doc()), 1, preset_key, ts),
                )
                self._mark_toc_origin(
                    con, project_id, toc_id, 'preset' if preset_key else 'auto', ts, node['source_path'],
                )
                continue
            req, ver = requirements[node['requirement_id']]
            rid = req['id']
            pre = json.loads(ver['preconditions_json'])
            desc = json.loads(ver['description_json'])
            cons = json.loads(ver['constraints_json'])
            # Copy standard assets into project-scoped assets for isolation
            aids = list(dict.fromkeys(extract_asset_ids(pre) + extract_asset_ids(desc) + extract_asset_ids(cons)))
            mapping = self.lib.copy_assets_to_scope(con, actor.id, aids, 'project', project_id)
            if mapping:
                pre = remap_asset_ids(pre, mapping)
                desc = remap_asset_ids(desc, mapping)
                cons = remap_asset_ids(cons, mapping)

            item_id = identifier('pri')
            con.execute(
                """INSERT INTO prd_project_items (id, project_id, source_requirement_id, source_version_id, source_version_no,
                    source_product_line_id, source_req_code, title, module_name, submodule_name,
                    preconditions_json, description_json, constraints_json, pending_items_json, implementation_status,
                    customized_fields_json, revision, created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    item_id, project_id, req['id'], ver['id'], ver['version_no'],
                    req['product_line_id'], req['req_code'],
                    ver['title'], ver['module_name'], ver['submodule_name'],
                    _encode(pre), _encode(desc), _encode(cons),
                    ver['pending_items_json'], ver['implementation_status'],
                    '[]', 1, actor.id, ts, ts,
                    ver['submodule_path_json'],
                ),
            )
            con.execute(
                'INSERT INTO prd_project_toc VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (toc_id, project_id, parent, pos, 'requirement', ver['title'], item_id, '', 1, '', ts),
            )
            adopted.append({'item_id': item_id, 'toc_id': toc_id, 'requirement_id': rid, 'version_no': ver['version_no'], 'title': ver['title']})

        rev = self._bump_revision(con, project_id, actor.id) if adopted else revision
        audit(con, actor.id, project_id, 'prd.project.adopt', f'{len(adopted)} items')
        return {'adopted': adopted, 'skipped_duplicates': [row['requirement_id'] for row in plan['duplicates']], 'draft_revision': rev}

    def create_custom_item(self, actor, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        title = _clean_text(payload.get('title'), '子功能名称', 200, required=True)
        mod = _clean_text(payload.get('module_name', '项目专属'), '模块名称', 120, required=False) or '项目专属'
        sub, path_json = _submodule_fields(payload)
        impl = payload.get('implementation_status', 'implemented')
        if impl not in VALID_IMPL_STATUS:
            raise FactoryError('INPUT_INVALID', '无效的实现状态')
        pre = normalize_doc(payload.get('preconditions'))
        desc = normalize_doc(payload.get('description'))
        cons = normalize_doc(payload.get('constraints'))
        pend = _clean_str_list(payload.get('pending_items'))
        parent_toc_id = payload.get('parent_toc_id')

        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            self._ensure_workspace(con, actor, project)
            if parent_toc_id:
                if not con.execute('SELECT 1 FROM prd_project_toc WHERE id=? AND project_id=?', (parent_toc_id, project_id)).fetchone():
                    raise FactoryError('NOT_FOUND', '目标目录节点不存在')
                target_parent = parent_toc_id
            else:
                func_row = con.execute("SELECT id FROM prd_project_toc WHERE project_id=? AND preset_key='functional' LIMIT 1", (project_id,)).fetchone()
                target_parent = func_row['id'] if func_row else None
            pos = con.execute(
                'SELECT COALESCE(MAX(position), -1) + 1 FROM prd_project_toc WHERE project_id=? AND parent_id IS ?',
                (project_id, target_parent),
            ).fetchone()[0]
            item_id = identifier('pri')
            toc_id = identifier('ptn')
            ts = now()
            con.execute(
                """INSERT INTO prd_project_items (id, project_id, source_requirement_id, source_version_id, source_version_no,
                    source_product_line_id, source_req_code, title, module_name, submodule_name,
                    preconditions_json, description_json, constraints_json, pending_items_json, implementation_status,
                    customized_fields_json, revision, created_by, created_at, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    item_id, project_id, None, None, None, '', '',
                    title, mod, sub, _encode(pre), _encode(desc), _encode(cons),
                    _encode(pend), impl, '["title","preconditions","description","constraints"]',
                    1, actor.id, ts, ts,
                    path_json,
                ),
            )
            con.execute(
                'INSERT INTO prd_project_toc VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (toc_id, project_id, target_parent, pos, 'requirement', title, item_id, '', 1, '', ts),
            )
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.project.custom_item', item_id)
            item = self._public_item(con.execute('SELECT * FROM prd_project_items WHERE id=?', (item_id,)).fetchone())
        return {'item': item, 'toc_id': toc_id, 'draft_revision': rev}

    # ---------- P2: Item Detail, Diff, Optimistic Save, Standard Upgrade ----------
    def get_item_detail(self, actor, project_id: str, item_id: str) -> dict[str, Any]:
        with self.db.read() as con:
            self.lib.require_project_read(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_project_items WHERE id=? AND project_id=?', (item_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '项目需求条目不存在')
            item = self._public_item(row)
            pinned = None
            latest = None
            if item['source_version_id']:
                v = con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (item['source_version_id'],)).fetchone()
                if v:
                    pinned = self.lib._public_version(v)
            if item['source_requirement_id']:
                req = con.execute('SELECT latest_version_id FROM prd_requirements WHERE id=?', (item['source_requirement_id'],)).fetchone()
                if req and req['latest_version_id'] and req['latest_version_id'] != item['source_version_id']:
                    lv = con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (req['latest_version_id'],)).fetchone()
                    if lv:
                        latest = self.lib._public_version(lv)

            diff_vs_pinned = {}
            if pinned:
                for field in ('title', 'preconditions', 'description', 'constraints'):
                    p_txt = item[field] if field == 'title' else extract_plain_text(item[field])
                    s_txt = pinned[field] if field == 'title' else extract_plain_text(pinned[field])
                    diff_vs_pinned[field] = {'changed': p_txt != s_txt, 'standard_text': s_txt, 'project_text': p_txt}

            upgrade_diff = None
            if latest:
                upgrade_diff = {
                    'from_version_no': item['source_version_no'],
                    'to_version_no': latest['version_no'],
                    'fields': {},
                }
                for field in ('title', 'preconditions', 'description', 'constraints'):
                    p_txt = item[field] if field == 'title' else extract_plain_text(item[field])
                    l_txt = latest[field] if field == 'title' else extract_plain_text(latest[field])
                    upgrade_diff['fields'][field] = {
                        'customized_in_project': field in item['customized_fields'],
                        'differs_from_latest': p_txt != l_txt,
                        'project_text': p_txt,
                        'latest_text': l_txt,
                    }

            return {
                'item': item,
                'pinned_standard': pinned,
                'latest_standard': latest,
                'diff_vs_pinned': diff_vs_pinned,
                'upgrade_diff': upgrade_diff,
            }

    def update_item(self, actor, project_id: str, item_id: str, expected_revision: int, payload: dict[str, Any]) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_project_items WHERE id=? AND project_id=?', (item_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '项目需求条目不存在')
            if row['revision'] != expected_revision:
                raise FactoryError(
                    'REVISION_CONFLICT',
                    f"条目已被其他操作更新（当前修订 {row['revision']}，提交基于 {expected_revision}），请保留本地修改并重新核对",
                )

            title = _clean_text(payload.get('title', row['title']), '子功能名称', 200, required=True)
            mod = _clean_text(payload.get('module_name', row['module_name']), '模块名称', 120, required=False)
            sub, path_json = _submodule_fields(payload, row)
            impl = payload.get('implementation_status', row['implementation_status'])
            if impl not in VALID_IMPL_STATUS:
                raise FactoryError('INPUT_INVALID', '无效的实现状态')
            pre = normalize_doc(payload['preconditions']) if 'preconditions' in payload else json.loads(row['preconditions_json'])
            desc = normalize_doc(payload['description']) if 'description' in payload else json.loads(row['description_json'])
            cons = normalize_doc(payload['constraints']) if 'constraints' in payload else json.loads(row['constraints_json'])
            pend = _clean_str_list(payload['pending_items']) if 'pending_items' in payload else json.loads(row['pending_items_json'])

            customized = set(json.loads(row['customized_fields_json'] or '[]'))
            if row['source_version_id']:
                sv = con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (row['source_version_id'],)).fetchone()
                if sv:
                    if title != sv['title']:
                        customized.add('title')
                    if extract_plain_text(pre) != extract_plain_text(json.loads(sv['preconditions_json'])):
                        customized.add('preconditions')
                    if extract_plain_text(desc) != extract_plain_text(json.loads(sv['description_json'])):
                        customized.add('description')
                    if extract_plain_text(cons) != extract_plain_text(json.loads(sv['constraints_json'])):
                        customized.add('constraints')
            else:
                customized.update(('title', 'preconditions', 'description', 'constraints'))

            ts = now()
            con.execute(
                """UPDATE prd_project_items
                   SET title=?, module_name=?, submodule_name=?, submodule_path_json=?, preconditions_json=?, description_json=?,
                       constraints_json=?, pending_items_json=?, implementation_status=?,
                       customized_fields_json=?, revision=revision+1, updated_at=?
                   WHERE id=? AND revision=?""",
                (
                    title, mod, sub, path_json, _encode(pre), _encode(desc), _encode(cons),
                    _encode(pend), impl, _encode(sorted(customized)), ts, item_id, expected_revision,
                ),
            )
            con.execute('UPDATE prd_project_toc SET title=?, updated_at=? WHERE project_id=? AND item_id=?', (title, ts, project_id, item_id))
            draft_rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.project.item.update', item_id)
            updated = self._public_item(con.execute('SELECT * FROM prd_project_items WHERE id=?', (item_id,)).fetchone())
        return {'item': updated, 'draft_revision': draft_rev}

    def preview_replacements(self, actor, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._replace_project_text(actor, project_id, payload, apply=False)

    def apply_replacements(self, actor, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._replace_project_text(actor, project_id, payload, apply=True)

    def _replace_project_text(self, actor, project_id, payload, *, apply):
        find, replacement = payload['find'], payload['replace']
        if not 1 <= len(find) <= 200 or len(replacement) > 500:
            raise FactoryError('INPUT_INVALID', '查找或替换文本长度无效')
        flags = 0 if payload.get('case_sensitive') else re.IGNORECASE
        pattern = re.compile(re.escape(find), flags)
        selected = payload.get('item_ids')
        selected = None if selected is None else set(selected)
        matches = []
        total = 0
        connection = self.db.transaction() if apply else self.db.read(snapshot=True)
        with connection as con:
            self.lib.require_project_edit(con, actor, project_id)
            workspace = con.execute(
                'SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,),
            ).fetchone()
            if workspace is None:
                raise FactoryError('NOT_FOUND', 'PRD 工作台不存在')
            revision = workspace['draft_revision']
            expected = payload.get('expected_revision')
            if apply and expected is not None and expected != revision:
                raise FactoryError('REVISION_CONFLICT', '项目草稿已更新，请重新预览')
            rows = con.execute('SELECT * FROM prd_project_items WHERE project_id=? ORDER BY id', (project_id,))
            for row in rows.fetchall():
                if selected is not None and row['id'] not in selected:
                    continue
                documents = {}
                samples = []
                count = 0
                for section in BODY_SECTIONS:
                    doc = json.loads(row[f'{section}_json'])
                    section_count = self._replace_text_nodes(doc, pattern, replacement, section, samples)
                    if section_count:
                        documents[section] = doc
                        count += section_count
                if not count:
                    continue
                total += count
                matches.append(dict(item_id=row['id'], title=row['title'], match_count=count, samples=samples))
                if apply:
                    customized = set(json.loads(row['customized_fields_json'] or '[]'))
                    customized.update(documents)
                    con.execute(
                        """UPDATE prd_project_items SET preconditions_json=?, description_json=?,
                           constraints_json=?, customized_fields_json=?, revision=revision+1, updated_at=?
                           WHERE id=?""",
                        (*(_encode(documents[s]) if s in documents else row[f'{s}_json'] for s in BODY_SECTIONS),
                         _encode(sorted(customized)), now(), row['id']),
                    )
            if apply:
                if matches:
                    revision = self._bump_revision(con, project_id, actor.id)
                    audit(con, actor.id, project_id, 'prd.project.replacements.apply', project_id)
                return dict(replaced_items=len(matches), total_replacements=total, draft_revision=revision)
        return dict(total_matches=total, matched_items=matches, draft_revision=revision)

    @staticmethod
    def _replace_text_nodes(node, pattern, replacement, section, samples):
        count = 0
        children = node.get('content')
        if not isinstance(children, list):
            return count
        kept = []
        for child in children:
            if isinstance(child, dict) and child.get('type') == 'text' and isinstance(child.get('text'), str):
                before = child['text']
                after, hits = pattern.subn(lambda _: replacement, before)
                if hits:
                    count += hits
                    if len(samples) < 5:
                        samples.append(dict(section=section, before=before, after=after))
                    if not after:
                        continue
                    child['text'] = after
            elif isinstance(child, dict):
                count += PrdProjectService._replace_text_nodes(child, pattern, replacement, section, samples)
            kept.append(child)
        if count:
            node['content'] = kept
        return count

    def apply_upgrade_item(
        self,
        actor,
        project_id: str,
        item_id: str,
        expected_revision: int,
        field_strategies: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Upgrade a pinned project item to the latest published standard version with per-field choices."""
        strategies = field_strategies or {}
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_project_items WHERE id=? AND project_id=?', (item_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '项目需求条目不存在')
            if not row['source_requirement_id']:
                raise FactoryError('INPUT_INVALID', '项目专属需求无对应标准版本')
            if row['revision'] != expected_revision:
                raise FactoryError('REVISION_CONFLICT', '条目修订已变化，请刷新后重新核对升级差异')
            req = con.execute('SELECT latest_version_id FROM prd_requirements WHERE id=?', (row['source_requirement_id'],)).fetchone()
            if not req or not req['latest_version_id']:
                raise FactoryError('NOT_FOUND', '标准需求最新正式版本不存在')
            lv = con.execute('SELECT * FROM prd_requirement_versions WHERE id=?', (req['latest_version_id'],)).fetchone()

            customized = set(json.loads(row['customized_fields_json'] or '[]'))
            # Default: take_standard for non-customized fields, keep_project for customized fields unless user chooses take_standard
            def pick(field: str, proj_val, std_val):
                choice = strategies.get(field) or ('keep_project' if field in customized else 'take_standard')
                if choice == 'take_standard':
                    customized.discard(field)
                    return std_val
                customized.add(field)
                return proj_val

            std_pre = json.loads(lv['preconditions_json'])
            std_desc = json.loads(lv['description_json'])
            std_cons = json.loads(lv['constraints_json'])
            aids = list(dict.fromkeys(extract_asset_ids(std_pre) + extract_asset_ids(std_desc) + extract_asset_ids(std_cons)))
            mapping = self.lib.copy_assets_to_scope(con, actor.id, aids, 'project', project_id)
            if mapping:
                std_pre = remap_asset_ids(std_pre, mapping)
                std_desc = remap_asset_ids(std_desc, mapping)
                std_cons = remap_asset_ids(std_cons, mapping)

            new_title = pick('title', row['title'], lv['title'])
            new_pre = pick('preconditions', json.loads(row['preconditions_json']), std_pre)
            new_desc = pick('description', json.loads(row['description_json']), std_desc)
            new_cons = pick('constraints', json.loads(row['constraints_json']), std_cons)
            ts = now()
            con.execute(
                """UPDATE prd_project_items
                   SET source_version_id=?, source_version_no=?, title=?, preconditions_json=?, description_json=?,
                       constraints_json=?, customized_fields_json=?, revision=revision+1, updated_at=?
                   WHERE id=? AND revision=?""",
                (
                    lv['id'], lv['version_no'], new_title, _encode(new_pre), _encode(new_desc), _encode(new_cons),
                    _encode(sorted(customized)), ts, item_id, expected_revision,
                ),
            )
            con.execute('UPDATE prd_project_toc SET title=?, updated_at=? WHERE project_id=? AND item_id=?', (new_title, ts, project_id, item_id))
            draft_rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.project.item.upgrade', f"{item_id}->v{lv['version_no']}")
            updated = self._public_item(con.execute('SELECT * FROM prd_project_items WHERE id=?', (item_id,)).fetchone())
        return {'item': updated, 'draft_revision': draft_rev}

    # ---------- P2: Independent Project TOC ----------
    def create_toc_section(self, actor, project_id: str, title: str, parent_id: str | None = None, free_content: Any = None) -> dict[str, Any]:
        clean_title = _clean_text(title, '章节标题', 200, required=True)
        content_doc = normalize_doc(free_content)
        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            self._ensure_workspace(con, actor, project)
            if parent_id:
                if not con.execute('SELECT 1 FROM prd_project_toc WHERE id=? AND project_id=?', (parent_id, project_id)).fetchone():
                    raise FactoryError('NOT_FOUND', '父目录节点不存在')
            pos = con.execute(
                'SELECT COALESCE(MAX(position), -1) + 1 FROM prd_project_toc WHERE project_id=? AND parent_id IS ?',
                (project_id, parent_id),
            ).fetchone()[0]
            tid = identifier('ptn')
            ts = now()
            con.execute(
                'INSERT INTO prd_project_toc VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (tid, project_id, parent_id, pos, 'section', clean_title, None, _encode(content_doc), 1, '', ts),
            )
            rev = self._bump_revision(con, project_id, actor.id)
            self._mark_toc_origin(con, project_id, tid, 'manual', ts)
            audit(con, actor.id, project_id, 'prd.toc.create', tid)
            node = self._public_toc(con.execute('SELECT * FROM prd_project_toc WHERE id=?', (tid,)).fetchone())
        return {'node': node, 'draft_revision': rev}

    def reorder_toc(self, actor, project_id: str, parent_id: str | None,
                    ordered_node_ids: list[str]) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            siblings = {
                row['id'] for row in con.execute(
                    'SELECT id FROM prd_project_toc WHERE project_id=? AND parent_id IS ?',
                    (project_id, parent_id),
                )
            }
            if not siblings or len(ordered_node_ids) != len(siblings) or set(ordered_node_ids) != siblings:
                raise FactoryError('INPUT_INVALID', '排序必须包含全部同级目录节点，且每个节点仅出现一次')
            ts = now()
            con.executemany(
                'UPDATE prd_project_toc SET position=?, updated_at=? WHERE project_id=? AND id=?',
                ((position, ts, project_id, node_id) for position, node_id in enumerate(ordered_node_ids)),
            )
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.reorder', parent_id or project_id)
            toc = [
                self._public_toc(row)
                for row in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,))
            ]
        return {'toc': toc, 'draft_revision': rev}

    def move_toc_node(self, project_id: str, node_id: str, target_parent_id: str | None,
                      target_position: int, *, actor) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            rows = con.execute(
                'SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id',
                (project_id,),
            ).fetchall()
            nodes = {row['id']: row for row in rows}
            if node_id not in nodes:
                raise FactoryError('NOT_FOUND', '目录节点不存在')

            ancestor_id = target_parent_id
            visited = {node_id}
            while ancestor_id is not None:
                if ancestor_id in visited:
                    raise FactoryError('INPUT_INVALID', '目录节点移动会形成环')
                ancestor = nodes.get(ancestor_id)
                if ancestor is None:
                    raise FactoryError('NOT_FOUND', '父目录节点不存在')
                if ancestor_id == target_parent_id and ancestor['node_kind'] != 'section':
                    raise FactoryError('INPUT_INVALID', '只能将目录节点移到章节下')
                visited.add(ancestor_id)
                ancestor_id = ancestor['parent_id']

            old_parent_id = nodes[node_id]['parent_id']
            source_siblings = [row['id'] for row in rows if row['parent_id'] == old_parent_id]
            old_position = source_siblings.index(node_id)
            source_siblings.pop(old_position)
            same_parent = old_parent_id == target_parent_id
            target_siblings = source_siblings if same_parent else [
                row['id'] for row in rows if row['parent_id'] == target_parent_id
            ]
            clamped_pos = max(0, min(int(target_position), len(target_siblings)))
            position_changed = not same_parent or clamped_pos != old_position
            enable_ancestors = False
            if target_parent_id is not None and any(
                not nodes[ancestor_id]['enabled'] for ancestor_id in visited - {node_id}
            ):
                enable_ancestors = con.execute(
                    """WITH RECURSIVE descendants(id) AS (
                           SELECT ? UNION SELECT t.id FROM prd_project_toc t
                           JOIN descendants d ON t.parent_id=d.id WHERE t.project_id=?
                       )
                       SELECT 1 FROM prd_project_toc
                       WHERE project_id=? AND enabled=1 AND id IN (SELECT id FROM descendants)
                       LIMIT 1""",
                    (node_id, project_id, project_id),
                ).fetchone() is not None

            if not position_changed and not enable_ancestors:
                rev = con.execute(
                    'SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,),
                ).fetchone()[0]
                return {'toc': [self._public_toc(row) for row in rows], 'draft_revision': rev}

            ts = now()
            if position_changed:
                target_siblings.insert(clamped_pos, node_id)
                con.execute(
                    'UPDATE prd_project_toc SET parent_id=? WHERE project_id=? AND id=?',
                    (target_parent_id, project_id, node_id),
                )
                sibling_groups = (target_siblings,) if same_parent else (source_siblings, target_siblings)
                con.executemany(
                    'UPDATE prd_project_toc SET position=?, updated_at=? WHERE project_id=? AND id=?',
                    ((position, ts, project_id, sibling_id)
                     for siblings in sibling_groups for position, sibling_id in enumerate(siblings)),
                )
            if enable_ancestors:
                con.execute(
                    """WITH RECURSIVE ancestors(id) AS (
                           SELECT ? UNION SELECT t.parent_id FROM prd_project_toc t
                           JOIN ancestors a ON t.id=a.id WHERE t.project_id=?
                       )
                       UPDATE prd_project_toc SET enabled=1, updated_at=?
                       WHERE project_id=? AND enabled=0 AND id IN (SELECT id FROM ancestors)""",
                    (target_parent_id, project_id, ts, project_id),
                )
            if position_changed and nodes[node_id]['node_kind'] == 'section' and not nodes[node_id]['preset_key']:
                self._mark_toc_origin(con, project_id, node_id, 'manual', ts)
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.move', node_id)
            toc = [
                self._public_toc(row)
                for row in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,))
            ]
        return {'toc': toc, 'draft_revision': rev}

    def unwrap_toc_node(self, actor, project_id: str, node_id: str) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            rows = con.execute(
                'SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id',
                (project_id,),
            ).fetchall()
            node = next((row for row in rows if row['id'] == node_id), None)
            if node is None:
                raise FactoryError('NOT_FOUND', '目录节点不存在')
            if node['node_kind'] != 'section':
                raise FactoryError('INPUT_INVALID', '需求条目不支持移除本层上提')
            if (node['preset_key'] or '').strip():
                raise FactoryError('INPUT_INVALID', '预设顶层章节不可移除本层')

            parent_id = node['parent_id']
            parent_siblings = [row['id'] for row in rows if row['parent_id'] == parent_id]
            idx = parent_siblings.index(node_id)
            direct_children = [row['id'] for row in rows if row['parent_id'] == node_id]
            new_siblings = parent_siblings[:idx] + direct_children + parent_siblings[idx + 1:]
            ts = now()
            if parent_id is not None and direct_children:
                con.execute(
                    """WITH RECURSIVE descendants(id) AS (
                           SELECT id FROM prd_project_toc WHERE project_id=? AND parent_id=?
                           UNION SELECT t.id FROM prd_project_toc t
                           JOIN descendants d ON t.parent_id=d.id WHERE t.project_id=?
                       ), ancestors(id) AS (
                           SELECT ? UNION SELECT t.parent_id FROM prd_project_toc t
                           JOIN ancestors a ON t.id=a.id WHERE t.project_id=?
                       )
                       UPDATE prd_project_toc SET enabled=1, updated_at=?
                       WHERE project_id=? AND enabled=0 AND id IN (SELECT id FROM ancestors)
                         AND EXISTS (
                             SELECT 1 FROM prd_project_toc t JOIN descendants d ON t.id=d.id
                             WHERE t.enabled=1
                         )""",
                    (project_id, node_id, project_id, parent_id, project_id, ts, project_id),
                )
            con.executemany(
                'UPDATE prd_project_toc SET parent_id=?, position=?, updated_at=? WHERE project_id=? AND id=?',
                ((parent_id, position, ts, project_id, sibling_id)
                 for position, sibling_id in enumerate(new_siblings)),
            )
            con.execute('DELETE FROM prd_project_toc WHERE id=? AND project_id=?', (node_id, project_id))
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.unwrap', node_id)
            toc = [
                self._public_toc(row)
                for row in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,))
            ]
        return {'unwrapped_id': node_id, 'promoted_count': len(direct_children), 'toc': toc, 'draft_revision': rev}

    def update_toc_node(self, actor, project_id: str, node_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_project_toc WHERE id=? AND project_id=?', (node_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '目录节点不存在')
            expected_updated_at = payload.get('expected_updated_at')
            if expected_updated_at and row['updated_at'] != expected_updated_at:
                raise FactoryError('REVISION_CONFLICT', '目录节点已更新，请刷新后重试')
            title = _clean_text(payload.get('title', row['title']), '章节标题', 200, required=True)
            enabled = int(bool(payload['enabled'])) if 'enabled' in payload else row['enabled']
            parent_id = payload.get('parent_id', row['parent_id'])
            ancestor_id = parent_id
            visited = {node_id}
            while 'parent_id' in payload and ancestor_id is not None:
                if ancestor_id in visited:
                    raise FactoryError('INPUT_INVALID', '目录节点移动会形成环')
                visited.add(ancestor_id)
                ancestor = con.execute(
                    'SELECT parent_id FROM prd_project_toc WHERE id=? AND project_id=?',
                    (ancestor_id, project_id),
                ).fetchone()
                if not ancestor:
                    raise FactoryError('NOT_FOUND', '父目录节点不存在')
                ancestor_id = ancestor['parent_id']
            position = int(payload['position']) if 'position' in payload else row['position']
            free_json = _encode(normalize_doc(payload['free_content'])) if ('free_content' in payload and row['node_kind'] == 'section') else row['free_content_json']
            ts = max(
                datetime.fromisoformat(now()),
                datetime.fromisoformat(row['updated_at']) + timedelta(microseconds=1),
            ).isoformat()
            con.execute(
                'UPDATE prd_project_toc SET title=?, enabled=?, parent_id=?, position=?, free_content_json=?, updated_at=? WHERE id=?',
                (title, enabled, parent_id, position, free_json, ts, node_id),
            )
            if row['node_kind'] == 'section' and not row['preset_key'] and (
                title != row['title'] or parent_id != row['parent_id'] or free_json != row['free_content_json']
            ):
                self._mark_toc_origin(con, project_id, node_id, 'manual', ts)
            if payload.get('cascade') and 'enabled' in payload:
                con.execute(
                    """WITH RECURSIVE descendants(id) AS (
                           SELECT ? UNION SELECT t.id FROM prd_project_toc t
                           JOIN descendants d ON t.parent_id=d.id WHERE t.project_id=?
                       )
                       UPDATE prd_project_toc SET enabled=?, updated_at=?
                       WHERE id IN (SELECT id FROM descendants)""",
                    (node_id, project_id, enabled, ts),
                )
                if enabled:
                    con.execute(
                        """WITH RECURSIVE ancestors(id) AS (
                               SELECT ? UNION SELECT t.parent_id FROM prd_project_toc t
                               JOIN ancestors a ON t.id=a.id WHERE t.project_id=?
                           )
                           UPDATE prd_project_toc SET enabled=1, updated_at=?
                           WHERE project_id=? AND id IN (SELECT id FROM ancestors)""",
                        (parent_id, project_id, ts, project_id),
                    )
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.update', node_id)
            node = self._public_toc(con.execute('SELECT * FROM prd_project_toc WHERE id=?', (node_id,)).fetchone())
            toc = [
                self._public_toc(row) for row in con.execute(
                    'SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,),
                )
            ]
        return {'node': node, 'toc': toc, 'draft_revision': rev}

    def delete_toc_node(self, actor, project_id: str, node_id: str) -> dict[str, Any]:
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_project_toc WHERE id=? AND project_id=?', (node_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '目录节点不存在')
            item_ids = con.execute(
                """WITH RECURSIVE descendants(id, item_id) AS (
                       SELECT id, item_id FROM prd_project_toc WHERE project_id=? AND id=?
                       UNION SELECT t.id, t.item_id FROM prd_project_toc t
                       JOIN descendants d ON t.parent_id=d.id WHERE t.project_id=?
                   )
                   SELECT DISTINCT item_id FROM descendants WHERE item_id IS NOT NULL AND item_id<>''""",
                (project_id, node_id, project_id),
            ).fetchall()
            con.execute('DELETE FROM prd_project_toc WHERE id=? AND project_id=?', (node_id, project_id))
            con.executemany(
                """DELETE FROM prd_project_items WHERE project_id=? AND id=?
                   AND NOT EXISTS (SELECT 1 FROM prd_project_toc WHERE item_id=prd_project_items.id)""",
                ((project_id, item['item_id']) for item in item_ids),
            )
            rev = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.delete', node_id)
        return {'deleted': True, 'id': node_id, 'draft_revision': rev}

    # ---------- P3: Validation, Revision-Bound Review, Frozen Delivery & Diff ----------
    def _resolve_template(self, con, template_id: str) -> tuple[dict[str, Any], bytes]:
        if not template_id or template_id == PRD_BUILTIN_TEMPLATE_ID:
            return load_prd_builtin_template()
        return self.service.templates.resolve(template_id, con)

    def _walk_enabled_toc(self, toc_rows: list[dict[str, Any]]) -> list[tuple[int, dict[str, Any]]]:
        by_parent: dict[str | None, list[dict[str, Any]]] = {}
        for r in toc_rows:
            if not r['enabled']:
                continue
            by_parent.setdefault(r['parent_id'], []).append(r)
        for lst in by_parent.values():
            lst.sort(key=lambda x: (x['position'], x['id']))
        ordered: list[tuple[int, dict[str, Any]]] = []
        stack = [(1, node) for node in reversed(by_parent.get(None, []))]
        while stack:
            depth, node = stack.pop()
            ordered.append((depth, node))
            stack.extend((depth + 1, child) for child in reversed(by_parent.get(node['id'], [])))
        return ordered

    def validate_project(self, actor, project_id: str) -> dict[str, Any]:
        with self._read_workspace(actor, project_id) as (con, project, ws):
            toc_rows = [dict(r) for r in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,)).fetchall()]
            items_by_id = {
                r['id']: self._public_item(r)
                for r in con.execute('SELECT * FROM prd_project_items WHERE project_id=?', (project_id,)).fetchall()
            }
            ordered = self._walk_enabled_toc(toc_rows)
            issues: list[dict[str, Any]] = []

            req_nodes = [(lvl, n) for lvl, n in ordered if n['node_kind'] == 'requirement']
            if not ordered:
                issues.append({'code': 'TOC_EMPTY', 'severity': 'BLOCKER', 'scope': 'both', 'message': '项目目录为空，请至少启用一个章节或需求条目'})
            if not req_nodes:
                issues.append({'code': 'NO_REQUIREMENTS', 'severity': 'WARNING', 'scope': 'formal', 'message': '当前目录未包含任何需求条目'})

            # Check template availability
            try:
                self._resolve_template(con, ws['word_template_id'])
            except FactoryError as exc:
                issues.append({'code': exc.code, 'severity': 'BLOCKER', 'scope': 'both', 'message': str(exc)})

            # Check review matches current draft_revision
            latest_review = con.execute(
                'SELECT * FROM prd_reviews WHERE project_id=? ORDER BY created_at DESC LIMIT 1',
                (project_id,),
            ).fetchone()
            review_matches = bool(latest_review and latest_review['status'] == 'approved' and latest_review['reviewed_revision'] == ws['draft_revision'])
            if not review_matches:
                if latest_review and latest_review['status'] == 'approved':
                    msg = f"评审已过期（上次通过修订为 R{latest_review['reviewed_revision']}，当前修订为 R{ws['draft_revision']}），请重新评审"
                    code = 'REVIEW_STALE'
                else:
                    msg = f"当前修订 R{ws['draft_revision']} 尚未通过评审确认，正式版交付被阻断"
                    code = 'REVIEW_REQUIRED'
                issues.append({'code': code, 'severity': 'BLOCKER', 'scope': 'formal', 'message': msg})

            # Check each enabled node's content & assets
            nodes = {node['id']: node for node in toc_rows}
            for lvl, node in ordered:
                if lvl > 8:
                    path = [part['title'] for part in self._toc_ancestry(nodes, node['id'])]
                    issues.append({
                        'code': 'TOC_DEPTH_EXCEEDED', 'severity': 'WARNING', 'scope': 'both',
                        'message': f"\u76ee\u5f55\u8282\u70b9\u300c{' / '.join(path)}\u300d\u4e3a\u7b2c {lvl} \u7ea7\uff0c\u8d85\u51fa {lvl - 8} \u7ea7",
                        'toc_node_id': node['id'], **self._depth_warning(lvl, path),
                    })
                free_doc = json.loads(node['free_content_json']) if node['free_content_json'] else empty_doc()
                if unresolved_markers(node['title']) or unresolved_markers(extract_plain_text(free_doc)):
                    issues.append({
                        'code': 'PENDING_TEXT_IN_FORMAL', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{node['title']}」仍有待确认文字", 'toc_node_id': node['id'],
                    })
                if node['node_kind'] == 'section':
                    for aid in extract_asset_ids(free_doc):
                        self._check_asset_present(con, aid, issues, toc_node_id=node['id'], label=node['title'])
                    continue

                item = items_by_id.get(node['item_id'])
                if not item:
                    issues.append({
                        'code': 'ITEM_MISSING', 'severity': 'BLOCKER', 'scope': 'both',
                        'message': f"目录引用了不存在的需求条目: {node['title']}", 'toc_node_id': node['id'],
                    })
                    continue

                if item['implementation_status'] == 'not_developed':
                    issues.append({
                        'code': 'NOT_DEVELOPED_IN_FORMAL', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」标记为未开发，正式版仅可纳入已确认交付范围",
                        'item_id': item['id'], 'toc_node_id': node['id'],
                    })
                if item['implementation_status'] == 'pending_confirmation':
                    issues.append({
                        'code': 'PENDING_IMPLEMENTATION', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」的实现状态待确认",
                        'item_id': item['id'], 'toc_node_id': node['id'],
                    })
                for section in ('preconditions', 'description', 'constraints'):
                    if unresolved_markers(extract_plain_text(item[section])):
                        issues.append({
                            'code': 'PENDING_TEXT_IN_FORMAL', 'severity': 'BLOCKER', 'scope': 'formal',
                            'message': f"「{item['title']}」正文仍有待确认文字",
                            'item_id': item['id'], 'toc_node_id': node['id'], 'section': section,
                        })
                if item['pending_items']:
                    issues.append({
                        'code': 'PENDING_ITEMS_UNRESOLVED', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」存在 {len(item['pending_items'])} 项待确认事项尚未处理",
                        'item_id': item['id'], 'toc_node_id': node['id'],
                    })
                if not has_substantive_content(item['preconditions'], allow_explicit_none=True):
                    issues.append({
                        'code': 'SECTION_EMPTY', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」缺少「前提条件」实质内容（若无请明确填写「无」）",
                        'item_id': item['id'], 'toc_node_id': node['id'], 'section': 'preconditions',
                    })
                if not has_substantive_content(item['description'], allow_explicit_none=False):
                    issues.append({
                        'code': 'SECTION_EMPTY', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」缺少「需求说明」实质内容",
                        'item_id': item['id'], 'toc_node_id': node['id'], 'section': 'description',
                    })
                if not has_substantive_content(item['constraints'], allow_explicit_none=True):
                    issues.append({
                        'code': 'SECTION_EMPTY', 'severity': 'BLOCKER', 'scope': 'formal',
                        'message': f"「{item['title']}」缺少「约束及异常管理」实质内容（若无请明确填写「无」）",
                        'item_id': item['id'], 'toc_node_id': node['id'], 'section': 'constraints',
                    })
                for sec_key in ('preconditions', 'description', 'constraints'):
                    for aid in extract_asset_ids(item[sec_key]):
                        self._check_asset_present(con, aid, issues, item_id=item['id'], toc_node_id=node['id'], section=sec_key, label=item['title'])

            valid_for_draft = not any(i['severity'] == 'BLOCKER' and i['scope'] == 'both' for i in issues)
            valid_for_formal = not any(i['severity'] == 'BLOCKER' for i in issues)
            return {
                'project_id': project_id,
                'draft_revision': ws['draft_revision'],
                'valid_for_draft': valid_for_draft,
                'valid_for_formal': valid_for_formal,
                'review_matches_revision': review_matches,
                'latest_review': dict(latest_review) if latest_review else None,
                'issues': issues,
            }

    def _check_asset_present(self, con, asset_id: str, issues: list[dict[str, Any]], **loc) -> None:
        row = con.execute('SELECT storage_key FROM prd_assets WHERE id=?', (asset_id,)).fetchone()
        if not row or not (self.settings.storage / row['storage_key']).exists():
            issues.append({
                'code': 'ASSET_MISSING',
                'severity': 'BLOCKER',
                'scope': 'formal',
                'message': f"「{loc.get('label', '')}」引用的图片资源缺失: {asset_id}",
                **{k: v for k, v in loc.items() if k != 'label'},
            })

    def submit_review(self, actor, project_id: str, expected_revision: int, status: str = 'approved', comment: str = '') -> dict[str, Any]:
        if status not in ('approved', 'rejected'):
            raise FactoryError('INPUT_INVALID', '评审结果仅支持 approved 或 rejected')
        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            ws = self._ensure_workspace(con, actor, project)
            if ws['draft_revision'] != expected_revision:
                raise FactoryError(
                    'REVISION_CONFLICT',
                    f"项目内容已更新至修订 R{ws['draft_revision']}，无法评审旧修订 R{expected_revision}",
                )
            rid = identifier('prv')
            ts = now()
            con.execute(
                'INSERT INTO prd_reviews VALUES(?,?,?,?,?,?,?)',
                (rid, project_id, expected_revision, status, (comment or '').strip()[:1000], actor.id, ts),
            )
            audit(con, actor.id, project_id, f'prd.review.{status}', f'{rid}@R{expected_revision}')
            return dict(con.execute('SELECT * FROM prd_reviews WHERE id=?', (rid,)).fetchone())

    def list_reviews(self, actor, project_id: str) -> list[dict[str, Any]]:
        with self.db.read() as con:
            self.lib.require_project_read(con, actor, project_id)
            return [
                dict(r)
                for r in con.execute('SELECT * FROM prd_reviews WHERE project_id=? ORDER BY created_at DESC LIMIT 50', (project_id,)).fetchall()
            ]

    def enqueue_delivery(
        self,
        actor,
        project_id: str,
        *,
        delivery_kind: str = 'draft',
        expected_revision: int | None = None,
        word_template_id: str | None = None,
        version_label: str = '',
        release_date: str = '',
    ) -> dict[str, Any]:
        if delivery_kind not in ('draft', 'formal'):
            raise FactoryError('INPUT_INVALID', '交付类型仅支持 draft 或 formal')
        validation = self.validate_project(actor, project_id)
        if expected_revision is not None and validation['draft_revision'] != expected_revision:
            raise FactoryError('REVISION_CONFLICT', f"项目内容已更新至 R{validation['draft_revision']}，请重新校验后再生成")
        if delivery_kind == 'formal' and not validation['valid_for_formal']:
            blockers = [i['message'] for i in validation['issues'] if i['severity'] == 'BLOCKER']
            raise FactoryError('PRD_VALIDATION_FAILED', '正式版校验未通过：' + '；'.join(blockers[:5]))
        if delivery_kind == 'draft' and not validation['valid_for_draft']:
            blockers = [i['message'] for i in validation['issues'] if i['severity'] == 'BLOCKER' and i['scope'] == 'both']
            raise FactoryError('PRD_VALIDATION_FAILED', '草稿校验未通过：' + '；'.join(blockers[:5]))

        with self.db.transaction() as con:
            project = self.lib.require_project_edit(con, actor, project_id)
            ws = self._ensure_workspace(con, actor, project)
            if ws['draft_revision'] != validation['draft_revision']:
                raise FactoryError('REVISION_CONFLICT', '项目内容在提交期间发生变化，请重试')

            tpl_id = (word_template_id or ws['word_template_id'] or PRD_BUILTIN_TEMPLATE_ID).strip()
            tpl_identity, tpl_bytes = self._resolve_template(con, tpl_id)
            toc_rows = [dict(r) for r in con.execute('SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,)).fetchall()]
            items_by_id = {
                r['id']: self._public_item(r)
                for r in con.execute('SELECT * FROM prd_project_items WHERE project_id=?', (project_id,)).fetchall()
            }
            ordered = self._walk_enabled_toc(toc_rows)

            frozen_outline = []
            referenced_aids: list[str] = []
            for lvl, node in ordered:
                if node['node_kind'] == 'section':
                    content = json.loads(node['free_content_json']) if node['free_content_json'] else empty_doc()
                    referenced_aids.extend(extract_asset_ids(content))
                    frozen_outline.append({
                        'toc_id': node['id'],
                        'level': lvl,
                        'node_kind': 'section',
                        'title': node['title'],
                        'content': content,
                    })
                else:
                    it = items_by_id[node['item_id']]
                    referenced_aids.extend(extract_asset_ids(it['preconditions']))
                    referenced_aids.extend(extract_asset_ids(it['description']))
                    referenced_aids.extend(extract_asset_ids(it['constraints']))
                    frozen_outline.append({
                        'toc_id': node['id'],
                        'item_id': it['id'],
                        'level': lvl,
                        'node_kind': 'requirement',
                        'title': node['title'],
                        'source_requirement_id': it['source_requirement_id'],
                        'source_version_id': it['source_version_id'],
                        'source_version_no': it['source_version_no'],
                        'source_req_code': it['source_req_code'],
                        'implementation_status': it['implementation_status'],
                        'pending_items': it['pending_items'],
                        'preconditions': it['preconditions'],
                        'description': it['description'],
                        'constraints': it['constraints'],
                    })

            did = identifier('pdl')
            snap_rel = (Path('prd') / 'snapshots' / did).as_posix()
            snap_dir = self.settings.storage / snap_rel
            snap_dir.mkdir(parents=True, exist_ok=True)

            asset_checksums: dict[str, str] = {}
            with zipfile.ZipFile(snap_dir / 'assets.zip', 'w', zipfile.ZIP_DEFLATED) as z:
                for aid in dict.fromkeys(referenced_aids):
                    arow = con.execute('SELECT storage_key, sha256 FROM prd_assets WHERE id=?', (aid,)).fetchone()
                    if arow:
                        apath = self.settings.storage / arow['storage_key']
                        if apath.exists():
                            blob = apath.read_bytes()
                            z.writestr(aid, blob)
                            asset_checksums[aid] = digest(blob)

            (snap_dir / 'word-template.docx').write_bytes(tpl_bytes)
            review_id = validation['latest_review']['id'] if (validation['review_matches_revision'] and validation['latest_review']) else None
            snapshot = {
                'delivery_id': did,
                'project_id': project_id,
                'project_name': project['name'],
                'document_title': ws['document_title'] or f"{project['name']}需求规格说明书",
                'delivery_kind': delivery_kind,
                'draft_revision': ws['draft_revision'],
                'review_id': review_id,
                'word_template': tpl_identity,
                'metadata': {
                    'customer': project['customer'],
                    'platform_name': project['platform_name'],
                    'version_label': (version_label or '').strip()[:64],
                    'release_date': (release_date or '').strip()[:32],
                    'review_revision': ws['draft_revision'] if review_id else None,
                },
                'outline': frozen_outline,
                'assets': asset_checksums,
            }
            snap_bytes = canonical(snapshot)
            snap_sha = digest(snap_bytes)
            (snap_dir / 'snapshot.json').write_bytes(snap_bytes)

            ts = now()
            con.execute(
                """INSERT INTO prd_deliveries VALUES(
                    ?,?,?,?,?,?,?,?,?,?,
                    'queued',NULL,NULL,0,NULL,NULL,NULL,'{}',?,NULL,NULL,?,?,NULL,NULL
                )""",
                (
                    did, project_id, delivery_kind, ws['draft_revision'], review_id,
                    _encode(tpl_identity), (version_label or '').strip()[:64], (release_date or '').strip()[:32],
                    snap_rel, snap_sha, _encode(validation), actor.id, ts,
                ),
            )
            audit(con, actor.id, project_id, f'prd.delivery.enqueue.{delivery_kind}', did)
            return self._public_delivery(con.execute('SELECT * FROM prd_deliveries WHERE id=?', (did,)).fetchone())

    def retry_delivery(self, actor, project_id: str, delivery_id: str) -> dict[str, Any]:
        """Safely retry a failed delivery using the exact same frozen snapshot."""
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_deliveries WHERE id=? AND project_id=?', (delivery_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '交付记录不存在')
            if row['state'] in ('queued', 'running'):
                raise FactoryError('JOB_BUSY', '交付任务正在执行中')
            if row['state'] == 'succeeded':
                raise FactoryError('INPUT_INVALID', '已成功的交付不可覆盖，请直接下载或发起新交付')
            con.execute(
                "UPDATE prd_deliveries SET state='queued', claim=NULL, lease_until=NULL, error_code=NULL, error_message=NULL WHERE id=?",
                (delivery_id,),
            )
            audit(con, actor.id, project_id, 'prd.delivery.retry', delivery_id)
            return self._public_delivery(con.execute('SELECT * FROM prd_deliveries WHERE id=?', (delivery_id,)).fetchone())

    def _public_delivery(self, row) -> dict[str, Any]:
        d = decode(row, 'word_template_json', 'render_report_json', 'validation_report_json')
        return {
            'id': d['id'],
            'project_id': d['project_id'],
            'delivery_kind': d['delivery_kind'],
            'draft_revision': d['draft_revision'],
            'review_id': d['review_id'],
            'word_template': d['word_template_json'],
            'version_label': d['version_label'],
            'release_date': d['release_date'],
            'snapshot_sha256': d['snapshot_sha256'],
            'state': d['state'],
            'attempts': d['attempts'],
            'artifact_sha256': d['artifact_sha256'],
            'artifact_bytes': d['artifact_bytes'],
            'render_report': d['render_report_json'],
            'validation_report': d['validation_report_json'],
            'error_code': d['error_code'],
            'error_message': d['error_message'],
            'created_by': d['created_by'],
            'created_at': d['created_at'],
            'started_at': d['started_at'],
            'finished_at': d['finished_at'],
        }

    def list_deliveries(self, actor, project_id: str) -> list[dict[str, Any]]:
        with self.db.read() as con:
            self.lib.require_project_read(con, actor, project_id)
            rows = con.execute('SELECT * FROM prd_deliveries WHERE project_id=? ORDER BY created_at DESC LIMIT 100', (project_id,)).fetchall()
            return [self._public_delivery(r) for r in rows]

    def get_delivery(self, actor, project_id: str, delivery_id: str) -> dict[str, Any]:
        with self.db.read() as con:
            self.lib.require_project_read(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_deliveries WHERE id=? AND project_id=?', (delivery_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '交付记录不存在')
            return self._public_delivery(row)

    def download_delivery(self, actor, project_id: str, delivery_id: str) -> tuple[bytes, str, str]:
        with self.db.read() as con:
            project = self.lib.require_project_read(con, actor, project_id)
            row = con.execute('SELECT * FROM prd_deliveries WHERE id=? AND project_id=?', (delivery_id, project_id)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', '交付记录不存在')
            if row['state'] != 'succeeded' or not row['artifact_path']:
                raise FactoryError('ARTIFACT_NOT_READY', '交付文件尚未生成完成')
            path = self.settings.storage / row['artifact_path']
            if not path.exists():
                raise FactoryError('ARTIFACT_EXPIRED', '交付文件缺失')
            data = path.read_bytes()
            actual_sha = digest(data)
            if row['artifact_sha256'] and actual_sha != row['artifact_sha256']:
                raise FactoryError('ARTIFACT_CHANGED', '交付文件完整性校验失败')
            tag = 'formal' if row['delivery_kind'] == 'formal' else 'draft'
            ver = row['version_label'] or f"R{row['draft_revision']}"
            filename = f"{project['name']}-需求规格说明书-{ver}-{tag}.docx"
            return data, filename, actual_sha

    def compare_deliveries(self, actor, project_id: str, base_id: str, target_id: str) -> dict[str, Any]:
        with self.db.read() as con:
            self.lib.require_project_read(con, actor, project_id)
            base_row = con.execute('SELECT * FROM prd_deliveries WHERE id=? AND project_id=?', (base_id, project_id)).fetchone()
            tgt_row = con.execute('SELECT * FROM prd_deliveries WHERE id=? AND project_id=?', (target_id, project_id)).fetchone()
            if not base_row or not tgt_row:
                raise FactoryError('NOT_FOUND', '对比的交付版本不存在')
            base_snap = json.loads((self.settings.storage / base_row['snapshot_dir'] / 'snapshot.json').read_text(encoding='utf-8'))
            tgt_snap = json.loads((self.settings.storage / tgt_row['snapshot_dir'] / 'snapshot.json').read_text(encoding='utf-8'))

        def req_map(snap):
            out = {}
            for entry in snap.get('outline') or []:
                if entry.get('node_kind') == 'requirement':
                    key = entry.get('item_id') or entry.get('source_requirement_id') or entry.get('title')
                    out[key] = entry
            return out

        bm, tm = req_map(base_snap), req_map(tgt_snap)
        added, removed, modified = [], [], []
        for k, entry in tm.items():
            if k not in bm:
                added.append({'key': k, 'title': entry['title'], 'req_code': entry.get('source_req_code', ''), 'version_no': entry.get('source_version_no')})
            else:
                old = bm[k]
                changed_sections = []
                if old.get('title') != entry.get('title'):
                    changed_sections.append('title')
                if old.get('source_version_no') != entry.get('source_version_no'):
                    changed_sections.append('standard_version')
                for sec in ('preconditions', 'description', 'constraints'):
                    if extract_plain_text(old.get(sec)) != extract_plain_text(entry.get(sec)):
                        changed_sections.append(sec)
                if changed_sections:
                    modified.append({
                        'key': k,
                        'title': entry['title'],
                        'req_code': entry.get('source_req_code', ''),
                        'from_version_no': old.get('source_version_no'),
                        'to_version_no': entry.get('source_version_no'),
                        'changed_sections': changed_sections,
                    })
        for k, entry in bm.items():
            if k not in tm:
                removed.append({'key': k, 'title': entry['title'], 'req_code': entry.get('source_req_code', ''), 'version_no': entry.get('source_version_no')})

        return {
            'base_delivery_id': base_id,
            'target_delivery_id': target_id,
            'base_revision': base_row['draft_revision'],
            'target_revision': tgt_row['draft_revision'],
            'added': added,
            'removed': removed,
            'modified': modified,
        }
