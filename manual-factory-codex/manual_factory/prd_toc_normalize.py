"""Plan and atomically apply reversible changes to existing PRD outlines."""
from collections import defaultdict
import json

from .database import audit, identifier, now
from .errors import FactoryError
from .prd_library import _clean_text, _encode
from .prd_richtext import count_images_and_tables, empty_doc, extract_plain_text
from .storage import canonical, digest


def _outline_rows(con, project_id):
    return [dict(row) for row in con.execute(
        'SELECT * FROM prd_project_toc WHERE project_id=? ORDER BY position, id', (project_id,),
    )]


def _body(node):
    content = json.loads(node['free_content_json'] or '{}')
    text = extract_plain_text(content).strip()
    images, tables = count_images_and_tables(content)
    return bool(text or images or tables), text[:120] or ('[图片或表格]' if images or tables else '')


def _source_segments(title, paths):
    matches = set()
    for path in paths:
        for start in range(len(path)):
            for stop in range(start + 1, len(path) + 1):
                segments = tuple(path[start:stop])
                label = ' / '.join(segments)
                if label == title:
                    matches.add(segments)
                    break
                if not title.startswith(label + ' / '):
                    break
    return matches


class _Outline:
    def __init__(self, rows):
        self.nodes = {row['id']: row.copy() for row in rows}
        self.children = defaultdict(list)
        self.created_ids = []
        self.touched = set()
        for row in rows:
            self.children[row['parent_id']].append(row['id'])

    def split(self, node_id, segments, new_id, *, preview_only=False):
        node = self.nodes[node_id]
        parent = original_parent = node['parent_id']
        reused = []
        # Resolve the existing prefix before mutating the tree.
        for index, title in enumerate(segments):
            matches = [
                self.nodes[child] for child in self.children[parent]
                if child != node_id and self.nodes[child]['title'] == title
                and (self.nodes[child]['node_kind'] == 'section' or index == len(segments) - 1)
            ]
            if not matches:
                break
            match = matches[0]
            if (index == len(segments) - 1 or len(matches) > 1
                    or (node['enabled'] and not match['enabled'])
                    or (_body(node)[0] and _body(match)[0])):
                return match, []
            parent = match['id']
            reused.append(parent)

        if preview_only:
            return None, reused

        siblings = self.children[original_parent]
        slot = siblings.index(node_id)
        siblings.remove(node_id)
        self.touched.add(original_parent)
        if reused and siblings.index(reused[0]) > slot:
            siblings.remove(reused[0])
            siblings.insert(slot, reused[0])

        for index, title in enumerate(segments[len(reused):-1], start=len(reused)):
            ancestor_id = new_id(node_id, index)
            self.created_ids.append(ancestor_id)
            self.nodes[ancestor_id] = dict(
                id=ancestor_id, project_id=node['project_id'], parent_id=parent, position=0,
                node_kind='section', title=title, item_id=None, free_content_json=_encode(empty_doc()),
                enabled=1, preset_key='', updated_at=node['updated_at'],
            )
            children = self.children[parent]
            children.insert(slot if parent == original_parent else len(children), ancestor_id)
            self.touched.add(parent)
            parent = ancestor_id

        node.update(parent_id=parent, title=segments[-1])
        self.children[parent].append(node_id)
        self.touched.add(parent)
        return None, reused

    def rows(self):
        for parent in self.touched:
            for position, child in enumerate(self.children[parent]):
                self.nodes[child]['position'] = position
        return sorted(self.nodes.values(), key=lambda row: (row['position'], row['id']))


class PrdTocNormalization:
    """Normalization operations using the workspace's permissions and revision lifecycle."""

    def _normalization_plan(self, con, project_id):
        workspace = con.execute(
            'SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,),
        ).fetchone()
        revision = workspace['draft_revision'] if workspace else 1
        rows = _outline_rows(con, project_id)
        metadata = {row['node_id']: dict(row) for row in con.execute(
            'SELECT * FROM prd_toc_node_meta WHERE project_id=? ORDER BY node_id', (project_id,),
        )}
        items = {row['id']: row for row in con.execute(
            '''SELECT id, submodule_path_json FROM prd_project_items WHERE project_id=?''', (project_id,),
        )}
        outline = _Outline(rows)
        chains = {node_id: self._toc_ancestry(outline.nodes, node_id) for node_id in outline.nodes}
        descendants = defaultdict(list)
        for row in rows:
            if row['node_kind'] == 'requirement':
                for ancestor in chains[row['id']][:-1]:
                    descendants[ancestor['id']].append(items[row['item_id']] if row['item_id'] else None)

        groups = []
        reused_parents = set()
        affected = set()
        # Visit ancestors first, with siblings in their original order.
        ordered = sorted(rows, key=lambda row: [(part['position'], part['id']) for part in chains[row['id']]])
        for row in ordered:
            node_id, title = row['id'], row['title']
            meta = metadata.get(node_id, {})
            origin = meta.get('origin')
            if row['node_kind'] != 'section' or row['preset_key'] or origin == 'normalized':
                continue
            if ' / ' not in title:
                continue
            requirements = descendants[node_id]
            paths = [
                json.loads(item['submodule_path_json']) for item in requirements
                if item is not None and item['submodule_path_json'] is not None
            ]
            matches = _source_segments(title, paths)
            source_path = json.loads(meta.get('source_path_json') or '[]')
            # A legacy adoption can have a flat source_path even when the items now have
            # structured provenance. Only a multi-segment metadata match is positive evidence.
            matches.update(match for match in _source_segments(title, [source_path]) if len(match) > 1)
            if matches == {(title,)} and origin != 'manual' and len(paths) == len(requirements):
                continue
            explicit = len(matches) == 1 and len(next(iter(matches))) > 1
            segments = list(next(iter(matches))) if explicit else [
                segment.strip() for segment in title.split(' / ') if segment.strip()
            ]
            if len(segments) < 2:
                continue
            ready = explicit and origin in (None, 'auto') and (
                origin == 'auto' or any(item is not None for item in requirements)
            )
            has_body, excerpt = _body(row)
            resulting_depth = len(self._toc_ancestry(outline.nodes, row['parent_id'])) + len(segments)
            conflict, reused = outline.split(
                node_id, segments, lambda leaf, level: f'normalize:{leaf}:{level}',
                preview_only=not ready,
            )
            status = 'conflict' if conflict else 'ready' if ready else 'needs_confirmation'
            reason = {
                'conflict': '目标路径存在同名章节、正文冲突或启用范围冲突',
                'ready': '结构化来源与旧标题一致',
                'needs_confirmation': '请确认手工章节、来源或标题分隔位置',
            }[status]
            if ready and not conflict:
                reused_parents.update(reused)
                affected.update(item['id'] for item in requirements if item is not None)
            groups.append(dict(
                group_id=node_id, node_id=node_id, parent_id=row['parent_id'], original_title=title,
                suggested_segments=segments, source_kind='structured' if explicit else 'legacy_text',
                default_selected=status == 'ready', status=status, reason=reason,
                has_free_content=has_body, free_content_excerpt=excerpt,
                conflict_node_id=conflict['id'] if conflict else None,
                conflict_excerpt=_body(conflict)[1] if conflict else '',
                affected_requirement_count=len(requirements),
                resulting_depth=resulting_depth,
            ))

        suggested = outline.rows()
        suggested_chains = [self._toc_ancestry(outline.nodes, row['id']) for row in suggested]
        max_depth = max(map(len, suggested_chains), default=0)
        history = con.execute(
            '''SELECT id AS history_id, applied_revision, created_by, created_at FROM prd_toc_normalize_history
               WHERE project_id=? AND undone=0 ORDER BY applied_revision DESC LIMIT 1''', (project_id,),
        ).fetchone()
        plan = dict(
            project_revision=revision,
            summary=dict(
                split_section_count=sum(group['default_selected'] for group in groups),
                reused_parent_count=len(reused_parents), affected_requirement_count=len(affected),
                needs_confirmation_count=sum(not group['default_selected'] for group in groups), max_depth=max_depth,
            ),
            current_toc=[self._public_toc(row) for row in rows],
            suggested_toc=[self._public_toc(row) for row in suggested],
            groups=groups,
            depth_warnings=[
                dict(node_id=chain[-1]['id'], **self._depth_warning(len(chain), [part['title'] for part in chain]))
                for chain in suggested_chains if len(chain) > 8
            ],
            latest_undo=dict(history, can_undo=revision == history['applied_revision']) if history else None,
        )
        plan['plan_digest'] = digest(canonical((project_id, revision, rows, metadata, groups)))
        return plan, rows, metadata

    def preview_toc_normalization(self, actor, project_id):
        with self.db.read(snapshot=True) as con:
            self.lib.require_project_edit(con, actor, project_id)
            plan, _, _ = self._normalization_plan(con, project_id)
        return plan

    def apply_toc_normalization(self, actor, project_id, expected_revision, plan_digest,
                                selected_group_ids, decisions, request_id):
        history_id = (
            'ptnh_' + digest(canonical((project_id, request_id)))
            if request_id is not None else identifier('ptnh')
        )
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            receipt = con.execute(
                'SELECT summary_json FROM prd_toc_normalize_history WHERE id=? AND project_id=?',
                (history_id, project_id),
            ).fetchone()
            if receipt:
                return json.loads(receipt['summary_json'])['response']

            plan, rows, metadata = self._normalization_plan(con, project_id)
            if expected_revision != plan['project_revision'] or plan_digest != plan['plan_digest']:
                raise FactoryError('REVISION_CONFLICT', '项目目录已更新，请重新预览整理方案')

            selected = set(selected_group_ids)
            decisions = decisions or {}
            if selected - {group['group_id'] for group in plan['groups']}:
                raise FactoryError('INPUT_INVALID', '整理分组不在本次选定方案中')
            outline = _Outline(rows)
            resolved = []
            for group in plan['groups']:
                group_id = group['group_id']
                if group_id not in selected:
                    continue
                decision = decisions.get(group_id, {})
                action = decision.get('action', 'apply')
                if action == 'skip':
                    continue
                node_id = group['node_id']
                if action == 'apply':
                    raw_segments = decision.get('segments')
                    if raw_segments is None:
                        raw_segments = group['suggested_segments']
                    segments = [_clean_text(segment, '章节标题', required=True) for segment in raw_segments]
                    if len(segments) < 2:
                        raise FactoryError('INPUT_INVALID', '拆分章节至少需要两个路径段')
                    conflict, _ = outline.split(
                        node_id, segments, lambda *_: identifier('ptn'),
                    )
                    if conflict:
                        raise FactoryError('INPUT_INVALID', '目标路径存在冲突，请调整章节名称或跳过')
                resolved.append(node_id)

            timestamp = now()
            next_revision = expected_revision + bool(resolved)
            response = dict(toc=[], draft_revision=next_revision,
                            history_id=history_id if resolved else None, applied_count=len(resolved))
            if resolved or request_id is not None:
                con.execute(
                    '''INSERT INTO prd_toc_normalize_history
                       (id, project_id, applied_revision, before_toc_json, before_meta_json, summary_json,
                        undone, created_by, created_at) VALUES(?,?,?,?,?,?,?,?,?)''',
                    (history_id, project_id, next_revision, _encode(rows if resolved else []),
                     _encode(list(metadata.values()) if resolved else []),
                     _encode(plan['summary']), int(not resolved), actor.id, timestamp),
                )
            if resolved:
                self._write_normalized_outline(con, project_id, outline, rows, resolved, timestamp)
                self._bump_revision(con, project_id, actor.id)
                audit(con, actor.id, project_id, 'prd.toc.normalize.apply', history_id)
            response['toc'] = [self._public_toc(row) for row in _outline_rows(con, project_id)]
            if resolved or request_id is not None:
                con.execute(
                    'UPDATE prd_toc_normalize_history SET summary_json=? WHERE id=?',
                    (_encode(dict(plan['summary'], applied_group_ids=resolved, response=response)), history_id),
                )
        return response

    def _write_normalized_outline(self, con, project_id, outline, before, resolved, timestamp):
        outline.rows()
        for node_id in outline.created_ids:
            row = outline.nodes[node_id]
            con.execute(
                '''INSERT INTO prd_project_toc
                   (id,project_id,parent_id,position,node_kind,title,item_id,free_content_json,enabled,preset_key,updated_at)
                   VALUES(:id,:project_id,:parent_id,:position,:node_kind,:title,:item_id,
                          :free_content_json,:enabled,:preset_key,:updated_at)''',
                dict(row, updated_at=timestamp),
            )
            path = [part['title'] for part in self._toc_ancestry(outline.nodes, node_id)]
            self._mark_toc_origin(con, project_id, node_id, 'normalized', timestamp, path)
        for row in before:
            new = outline.nodes[row['id']]
            fields = ('parent_id', 'position', 'title')
            if any(new[field] != row[field] for field in fields):
                con.execute(
                    '''UPDATE prd_project_toc SET parent_id=:parent_id, position=:position,
                       title=:title, updated_at=:updated_at WHERE id=:id AND project_id=:project_id''',
                    dict(new, updated_at=timestamp),
                )
        for node_id in resolved:
            path = [part['title'] for part in self._toc_ancestry(outline.nodes, node_id)]
            self._mark_toc_origin(con, project_id, node_id, 'normalized', timestamp, path)
            con.execute('UPDATE prd_toc_node_meta SET source_path_json=? WHERE node_id=?', (_encode(path), node_id))

    def undo_toc_normalization(self, actor, project_id, history_id, expected_revision):
        with self.db.transaction() as con:
            self.lib.require_project_edit(con, actor, project_id)
            history = con.execute(
                'SELECT * FROM prd_toc_normalize_history WHERE project_id=? AND id=?', (project_id, history_id),
            ).fetchone()
            workspace = con.execute(
                'SELECT draft_revision FROM prd_projects WHERE project_id=?', (project_id,),
            ).fetchone()
            if (not history or history['undone'] or not workspace
                    or workspace['draft_revision'] != history['applied_revision']
                    or expected_revision != history['applied_revision']):
                raise FactoryError('REVISION_CONFLICT', '目录已有后续改动或已撤销，无法自动恢复')

            before = json.loads(history['before_toc_json'])
            original_ids = {row['id'] for row in before}
            new_ids = [row['id'] for row in _outline_rows(con, project_id) if row['id'] not in original_ids]
            # Restore the existing nodes' links before deleting new ancestors with cascading FKs.
            con.executemany(
                '''UPDATE prd_project_toc SET parent_id=:parent_id, position=:position, node_kind=:node_kind,
                   title=:title, item_id=:item_id, free_content_json=:free_content_json, enabled=:enabled,
                   preset_key=:preset_key, updated_at=:updated_at WHERE project_id=:project_id AND id=:id''',
                before,
            )
            con.executemany('DELETE FROM prd_project_toc WHERE project_id=? AND id=?',
                            ((project_id, node_id) for node_id in new_ids))
            con.execute('DELETE FROM prd_toc_node_meta WHERE project_id=?', (project_id,))
            con.executemany(
                '''INSERT INTO prd_toc_node_meta (node_id, project_id, origin, source_path_json, updated_at)
                   VALUES (:node_id, :project_id, :origin, :source_path_json, :updated_at)''',
                json.loads(history['before_meta_json']),
            )
            con.execute('UPDATE prd_toc_normalize_history SET undone=1 WHERE id=?', (history_id,))
            revision = self._bump_revision(con, project_id, actor.id)
            audit(con, actor.id, project_id, 'prd.toc.normalize.undo', history_id)
            toc = [self._public_toc(row) for row in _outline_rows(con, project_id)]
        return dict(toc=toc, draft_revision=revision, undone=True)
