"""Integration tests for reversible PRD hierarchy normalization."""
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from manual_factory.prd_library import _encode
from manual_factory.prd_richtext import text_doc
from tests.test_prd_p0_conversion import _png_bytes
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdTocNormalizeTests(PrdWorkflowFixture):
    def setUp(self):
        super().setUp()
        self.project = f'/prd/projects/{self.project_a}'
        self.route = f'{self.project}/toc/normalize'
        toc = self.req('GET', self.project)['toc']
        self.parent = next(row['id'] for row in toc if row['preset_key'] == 'functional')

    def section(self, title, parent=None, content=None):
        return self.req('POST', f'{self.project}/toc', {
            'title': title, 'parent_id': parent or self.parent, 'free_content': content,
        }, status=201)['node']['id']

    def legacy(self, segments, *, body=None, enabled=True):
        leaf = self.section(' / '.join(segments))
        requirement = self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'module_name': 'Module', 'title': segments[-1] + ' rule',
            'submodule_path': segments, 'description': text_doc('Requirement details'), 'publish': True,
        }, status=201)
        adopted = self.req('POST', f'{self.project}/adopt/commit', {
            'requirement_ids': [requirement['id']], 'parent_toc_id': leaf,
        }, status=201)['adopted'][0]
        with self.service.db.transaction() as con:
            con.execute("UPDATE prd_toc_node_meta SET origin='auto' WHERE node_id=?", (leaf,))
            if body is not None:
                con.execute('UPDATE prd_project_toc SET free_content_json=? WHERE id=?', (_encode(body), leaf))
        self.req('PUT', f"{self.project}/items/{adopted['item_id']}", {
            'expected_revision': 1, 'constraints': text_doc('Project customization'),
        })
        if not enabled:
            self.req('PUT', f'{self.project}/toc/{leaf}', {'enabled': False, 'cascade': True})
        return leaf, adopted['toc_id']

    def snapshot(self):
        with self.service.db.read(snapshot=True) as con:
            return {
                table: [dict(row) for row in con.execute(f'SELECT * FROM {table} ORDER BY rowid')]
                for table in ('prd_projects', 'prd_project_toc', 'prd_project_items',
                              'prd_toc_node_meta', 'prd_toc_normalize_history', 'audit_events')
            }

    def preview(self):
        return self.req('POST', f'{self.route}/preview')

    def payload(self, preview, **extra):
        return dict(
            expected_revision=preview['project_revision'], plan_digest=preview['plan_digest'],
            selected_group_ids=[group['group_id'] for group in preview['groups'] if group['default_selected']],
            **extra,
        )

    def test_roundtrip_preserves_old_content_scope_order_and_references(self):
        image = self.client.post(
            f'/api/v1/prd/assets/upload?scope_kind=project&scope_id={self.project_a}',
            content=_png_bytes(), headers=self.headers(),
        )
        self.assertEqual(image.status_code, 201, image.text)
        asset = image.json()
        body = text_doc('Original chapter')
        body['content'].extend([
            {'type': 'image', 'attrs': {'assetId': asset['id'], 'src': asset['src']}},
            {'type': 'table', 'content': [{'type': 'tableRow', 'content': [
                {'type': 'tableCell', 'content': text_doc('Cell')['content']},
            ]}]},
        ])
        before_sibling = self.section('Before')
        logs, logs_req = self.legacy(['Common', 'Logs'], body=body)
        middle = self.section('Between')
        access, access_req = self.legacy(['Common', 'Access'], enabled=False)
        manual = self.section('Input / Output', content=text_doc('Manual heading'))
        before = self.snapshot()
        preview = self.preview()
        self.assertEqual(self.preview(), preview)
        self.assertEqual(before, self.snapshot())
        groups = {g['node_id']: g for g in preview['groups']}
        self.assertEqual(groups[logs]['free_content_excerpt'][:16], 'Original chapter')
        self.assertEqual(groups[manual]['status'], 'needs_confirmation')
        self.assertEqual(groups[manual]['source_kind'], 'legacy_text')
        self.assertEqual(preview['summary']['split_section_count'], 2)
        self.assertEqual(preview['summary']['reused_parent_count'], 1)
        self.assertEqual(preview['summary']['affected_requirement_count'], 2)
        payload = self.payload(preview, request_id='roundtrip', decisions={manual: {'action': 'keep_single'}})
        payload['selected_group_ids'].append(manual)
        applied = self.req('POST', f'{self.route}/apply', payload)
        self.assertEqual(applied['applied_count'], 3)
        self.assertEqual(applied['draft_revision'], preview['project_revision'] + 1)
        self.assertEqual(self.req('POST', f'{self.route}/apply', payload), applied)
        self.assertEqual(self.req('POST', f'{self.route}/apply', payload, actor='admin1'), applied)
        toc = {node['id']: node for node in applied['toc']}
        common = toc[logs]['parent_id']
        self.assertEqual(toc[access]['parent_id'], common)
        self.assertEqual([n['id'] for n in applied['toc'] if n['parent_id'] == self.parent],
                         [before_sibling, common, middle, manual])
        self.assertEqual([n['id'] for n in applied['toc'] if n['parent_id'] == common], [logs, access])
        self.assertEqual(toc[logs]['free_content'], body)
        self.assertEqual(self.client.get(asset['url'], headers=self.headers()).status_code, 200)
        self.assertEqual(toc[manual]['title'], 'Input / Output')
        self.assertEqual(toc[logs_req]['parent_id'], logs)
        self.assertEqual(toc[access_req]['parent_id'], access)
        self.assertFalse(toc[access_req]['enabled'])
        self.assertFalse(toc[access]['enabled'])
        self.assertEqual(self.snapshot()['prd_project_items'], before['prd_project_items'])

        repeated = self.preview()
        self.assertEqual(repeated['groups'], [])
        self.assertTrue(repeated['latest_undo']['can_undo'])
        self.assertEqual(repeated['latest_undo']['history_id'], applied['history_id'])
        undo = {'history_id': applied['history_id'], 'expected_revision': applied['draft_revision']}
        undone = self.req('POST', f'{self.route}/undo', undo)
        self.assertTrue(undone['undone'])
        self.assertEqual(undone['toc'], preview['current_toc'])
        self.assertEqual(undone['draft_revision'], applied['draft_revision'] + 1)
        restored = self.snapshot()
        for table in ('prd_project_toc', 'prd_project_items', 'prd_toc_node_meta'):
            self.assertEqual(sorted(map(_encode, before[table])), sorted(map(_encode, restored[table])))
        self.assertEqual([row['action'] for row in restored['audit_events'][-2:]],
                         ['prd.toc.normalize.apply', 'prd.toc.normalize.undo'])
        self.assertIsNone(self.preview()['latest_undo'])
        self.assertEqual(self.req('POST', f'{self.route}/apply', payload), applied)
        self.req('POST', f'{self.route}/undo', undo, status=409)

    def test_concurrent_editors_drag_and_stale_undo(self):
        leaf, _ = self.legacy(['Common', 'Logs'])
        movable = self.section('Movable')
        stale = self.payload(self.preview())
        self.req('POST', f'{self.project}/toc/move', {
            'node_id': movable, 'target_parent_id': self.parent, 'target_position': 0,
        })
        result = self.req('POST', f'{self.route}/apply', stale, status=409)
        self.assertEqual(result['error']['code'], 'REVISION_CONFLICT')
        payload = self.payload(self.preview())
        wrong_digest = dict(payload, plan_digest='invalid')
        self.assertEqual(self.req('POST', f'{self.route}/apply', wrong_digest, status=409)['error']['code'],
                         'REVISION_CONFLICT')

        def apply(actor):
            return self.client.post(f'/api/v1{self.route}/apply', json=payload, headers=self.headers(actor))

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(apply, ['editor1', 'admin1']))
        self.assertEqual(sorted(response.status_code for response in responses), [200, 409])
        winner = next(response.json() for response in responses if response.status_code == 200)
        loser = next(response.json() for response in responses if response.status_code == 409)
        self.assertEqual(loser['error']['code'], 'REVISION_CONFLICT')
        self.req('PUT', f'{self.project}/toc/{leaf}', {'title': 'Later edit'})
        preview = self.preview()
        self.assertFalse(preview['latest_undo']['can_undo'])
        for revision in (winner['draft_revision'], preview['project_revision']):
            error = self.req('POST', f'{self.route}/undo', {
                'history_id': winner['history_id'], 'expected_revision': revision,
            }, status=409)
            self.assertEqual(error['error']['code'], 'REVISION_CONFLICT')

    def test_rollback_and_readonly_permissions(self):
        self.legacy(['Common', 'Logs'])
        preview = self.preview()
        payload = self.payload(preview, request_id='retry')
        self.req('POST', f'{self.route}/preview', actor='viewer1', status=403)
        self.req('POST', f'{self.route}/apply', payload, actor='viewer1', status=403)
        before = self.snapshot()
        with patch('manual_factory.prd_toc_normalize.audit', side_effect=RuntimeError('fault after TOC writes')):
            with self.assertRaisesRegex(RuntimeError, 'fault after TOC writes'):
                self.req('POST', f'{self.route}/apply', payload)
        self.assertEqual(self.snapshot(), before)
        applied = self.req('POST', f'{self.route}/apply', payload)
        undo = {'history_id': applied['history_id'], 'expected_revision': applied['draft_revision']}
        self.req('POST', f'{self.route}/undo', undo, actor='viewer1', status=403)
        before_undo = self.snapshot()
        with patch('manual_factory.prd_toc_normalize.audit', side_effect=RuntimeError('fault after undo writes')):
            with self.assertRaisesRegex(RuntimeError, 'fault after undo writes'):
                self.req('POST', f'{self.route}/undo', undo)
        self.assertEqual(self.snapshot(), before_undo)
        self.req('POST', f'{self.route}/undo', undo)

    def test_conflicts_and_edited_segments(self):
        parent = self.section('Common')
        existing = self.section('Logs', parent, text_doc('Existing body'))
        leaf, _ = self.legacy(['Common', 'Logs'], body=text_doc('Legacy body'))
        legacy = self.section('Input / Output / SDK')
        req = self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'module_name': 'Module', 'title': 'API rule',
            'submodule_path': ['Input / Output'], 'description': text_doc('Details'), 'publish': True,
        }, status=201)
        self.req('POST', f'{self.project}/adopt/commit', {'requirement_ids': [req['id']]}, status=201)
        preview = self.preview()
        groups = {group['node_id']: group for group in preview['groups']}
        self.assertNotIn('Input / Output', [group['original_title'] for group in preview['groups']])
        self.assertEqual(groups[leaf]['conflict_node_id'], existing)
        self.assertEqual(groups[leaf]['status'], 'conflict')
        self.assertFalse(groups[leaf]['default_selected'])
        self.assertEqual(groups[leaf]['conflict_excerpt'], 'Existing body')
        self.assertEqual(groups[leaf]['free_content_excerpt'], 'Legacy body')
        payload = self.payload(preview)
        payload['selected_group_ids'] = [leaf, legacy]
        before = self.snapshot()
        self.req('POST', f'{self.route}/apply', payload, status=400)
        self.assertEqual(self.snapshot(), before)
        payload['decisions'] = {
            leaf: {'segments': ['Common', 'Legacy Logs']},
            legacy: {'action': 'skip'},
        }
        applied = self.req('POST', f'{self.route}/apply', payload)
        toc = {node['id']: node for node in applied['toc']}
        self.assertEqual(toc[leaf]['title'], 'Legacy Logs')
        self.assertEqual(toc[leaf]['parent_id'], parent)
        self.assertEqual(toc[existing]['free_content'], text_doc('Existing body'))
        second = self.payload(self.preview(), decisions={legacy: {'segments': ['Input / Output', 'SDK']}})
        second['selected_group_ids'] = [legacy]
        final = self.req('POST', f'{self.route}/apply', second)
        toc = {node['id']: node for node in final['toc']}
        self.assertEqual(toc[toc[legacy]['parent_id']]['title'], 'Input / Output')
        self.assertEqual(self.preview()['groups'], [])

    def test_depth_warnings_and_empty_selection_retry(self):
        self.legacy([f'Level {i}' for i in range(1, 9)])
        preview = self.preview()
        self.assertEqual(preview['summary']['max_depth'], 10)
        self.assertEqual(sorted(row['depth'] for row in preview['depth_warnings']), [9, 10])
        payload = self.payload(preview, request_id='empty')
        payload['selected_group_ids'] = []
        response = self.req('POST', f'{self.route}/apply', payload)
        self.assertEqual(response['applied_count'], 0)
        self.assertIsNone(response['history_id'])
        self.assertEqual(response['draft_revision'], preview['project_revision'])
        self.section('Later edit')
        self.assertEqual(self.req('POST', f'{self.route}/apply', payload), response)
