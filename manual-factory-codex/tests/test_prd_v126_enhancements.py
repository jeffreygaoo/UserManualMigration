import json
import os
from io import BytesIO
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from manual_factory.api import create_app
from manual_factory.prd_richtext import extract_plain_text, text_doc
from tests.test_prd_p0_conversion import _build_synthetic_prd_docx
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdV126Tests(PrdWorkflowFixture):
    def create_requirement(self, title, **fields):
        return self.req('POST', '/prd/requirements', {
            'product_line_id': 'agent', 'module_name': 'Module', 'title': title,
            'description': text_doc(title), 'publish': True, **fields,
        }, status=201)

    def test_toc_cascade_and_ancestor_chain(self):
        path = f'/prd/projects/{self.project_a}/toc'
        parent = self.req('POST', path, {'title': 'Parent'}, status=201)['node']['id']
        child = self.req('POST', path, {'title': 'Child', 'parent_id': parent}, status=201)['node']['id']
        leaf = self.req('POST', path, {'title': 'Leaf', 'parent_id': child}, status=201)['node']['id']

        def set_enabled(node, enabled, **fields):
            result = self.req('PUT', f'{path}/{node}', {'enabled': enabled, **fields})
            self.assertEqual(result['node']['id'], node)
            return result['draft_revision'], {n['id']: n['enabled'] for n in result['toc']}

        rev, states = set_enabled(parent, False)
        self.assertEqual([states[i] for i in (parent, child, leaf)], [False, True, True])
        next_rev, states = set_enabled(parent, False, cascade=True)
        self.assertEqual(next_rev, rev + 1)
        self.assertEqual([states[i] for i in (parent, child, leaf)], [False, False, False])
        _, states = set_enabled(child, True, cascade=True)
        self.assertEqual([states[i] for i in (parent, child, leaf)], [True, True, True])
        self.req('PUT', f'{path}/{parent}', {'parent_id': leaf, 'cascade': True}, status=400)
        self.req('PUT', f"{path}/ptn_{'0' * 32}", {'enabled': False, 'cascade': True}, status=404)

    def test_adoption_and_delete_reference_protection(self):
        requirement = self.create_requirement('Adopted', submodule_name='Submodule')
        rid = requirement['id']
        for project in (self.project_a, self.project_b):
            path = f'/prd/projects/{project}'
            self.req('POST', f'{path}/adopt/commit', {'requirement_ids': [rid]}, status=201)
            toc = self.req('GET', path)['toc']
            by_id = {node['id']: node for node in toc}
            item = next(node for node in toc if node['title'] == 'Adopted')
            sub = by_id[item['parent_id']]
            self.assertEqual(sub['title'], 'Submodule')
            self.assertEqual(by_id[sub['parent_id']]['title'], 'Module')
        path = f'/prd/requirements/{rid}'
        for actor in ('editor1', 'viewer1'):
            self.assertEqual(self.req('DELETE', path, actor=actor, status=403)['error']['code'], 'FORBIDDEN')
        error = self.req('DELETE', path, actor='admin1', status=409)['error']
        self.assertEqual(error['code'], 'PRD_REQUIREMENT_IN_USE')
        self.assertIn('2 个项目', error['message'])
        with patch.dict(os.environ, {'MF_COMPAT_READONLY': '1'}):
            self.req('DELETE', path, actor='admin1', status=503)
        with patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
            client = TestClient(create_app(self.settings))
            self.assertEqual(client.delete('/api/v1' + path, headers=self.headers('admin1')).status_code, 403)

    def test_delete_preserves_shared_assets_and_reports_unlink_failure(self):
        image = BytesIO()
        Image.new('RGB', (24, 24)).save(image, 'PNG')

        def upload(scope):
            response = self.client.post(
                f'/api/v1/prd/assets/upload?scope_kind=standard&scope_id={scope}',
                content=image.getvalue(), headers=self.headers(),
            )
            self.assertEqual(response.status_code, 201, response.text)
            return response.json()

        shared = upload('agent')
        exclusive = upload('ai_compute')
        self.assertNotEqual(shared['id'], exclusive['id'])

        def doc(*assets):
            return {'type': 'doc', 'content': [
                {'type': 'image', 'attrs': {'src': asset['src'], 'assetId': asset['id']}}
                for asset in assets
            ]}

        first = self.create_requirement('First', description=doc(shared, exclusive))
        second = self.create_requirement('Second', description=doc(shared))
        path = f"/prd/requirements/{first['id']}"
        self.req('POST', f'{path}/drafts', status=201)
        result = self.req('DELETE', path, actor='admin1')
        self.assertEqual(result, dict(deleted=True, id=first['id'], removed_versions=2,
                                      removed_assets=1, cleanup_pending=False))
        self.req('DELETE', path, actor='admin1', status=404)
        self.assertEqual(self.client.get(shared['url'], headers=self.headers()).status_code, 200)
        self.assertEqual(self.client.get(exclusive['url'], headers=self.headers()).status_code, 404)
        with patch('manual_factory.prd_library.Path.unlink', side_effect=PermissionError):
            result = self.req('DELETE', f"/prd/requirements/{second['id']}", actor='admin1')
        self.assertEqual(result['removed_assets'], 1)
        self.assertTrue(result['cleanup_pending'])

    def test_batch_delete_mixed_selection_and_distinct_project_counts(self):
        adopted = self.create_requirement('Adopted')
        unused = self.create_requirement('Unused')
        rid = adopted['id']
        for project in (self.project_a, self.project_b):
            self.req('POST', f'/prd/projects/{project}/adopt/commit', {'requirement_ids': [rid]}, status=201)
        with self.service.db.transaction() as con:
            con.execute(
                """INSERT INTO prd_project_items (
                       id, project_id, source_requirement_id, title, preconditions_json,
                       description_json, constraints_json, created_by, created_at, updated_at
                   )
                   SELECT id || '_copy', project_id, source_requirement_id, title, preconditions_json,
                          description_json, constraints_json, created_by, created_at, updated_at
                   FROM prd_project_items WHERE project_id=? AND source_requirement_id=?""",
                (self.project_a, rid),
            )
        rows = self.req('GET', '/prd/requirements', actor='viewer1')
        self.assertEqual(
            {row['id']: row['referenced_project_count'] for row in rows},
            {rid: 2, unused['id']: 0},
        )
        missing = 'req_' + '0' * 32
        result = self.req('POST', '/prd/requirements/batch-delete', {
            'requirement_ids': [missing, rid, unused['id'], rid, missing],
        }, actor='admin1')
        self.assertEqual(result, dict(
            deleted_ids=[unused['id']], deleted_count=1, removed_versions=1, removed_assets=0,
            skipped_in_use=[dict(id=rid, req_code=adopted['req_code'], title=adopted['title'], project_count=2)],
            not_found_ids=[missing], cleanup_pending=False,
        ))
        self.req('GET', f'/prd/requirements/{rid}')
        self.req('GET', f"/prd/requirements/{unused['id']}", status=404)

    def test_batch_delete_cleans_versions_and_assets(self):
        def upload(color):
            image = BytesIO()
            Image.new('RGB', (24, 24), color).save(image, 'PNG')
            response = self.client.post(
                '/api/v1/prd/assets/upload?scope_kind=standard&scope_id=agent',
                content=image.getvalue(), headers=self.headers(),
            )
            self.assertEqual(response.status_code, 201, response.text)
            return response.json()

        exclusive = upload('red')
        shared = upload('blue')

        def doc(*assets):
            return {'type': 'doc', 'content': [
                {'type': 'image', 'attrs': {'src': asset['src'], 'assetId': asset['id']}}
                for asset in assets
            ]}

        first = self.create_requirement('First', description=doc(shared, exclusive))
        second = self.create_requirement('Second', description=doc(exclusive))
        kept = self.create_requirement('Kept', description=doc(shared))
        self.req('POST', f"/prd/requirements/{first['id']}/drafts", status=201)
        with self.service.db.read() as con:
            asset_files = {
                row['id']: [self.storage / row[key] for key in ('storage_key', 'thumb_key')]
                for row in con.execute('SELECT id, storage_key, thumb_key FROM prd_assets')
            }
        for paths in asset_files.values():
            self.assertTrue(all(path.is_file() for path in paths))

        deleted_ids = [second['id'], first['id']]
        result = self.req('POST', '/prd/requirements/batch-delete', {
            'requirement_ids': [*deleted_ids, second['id']],
        }, actor='admin1')
        self.assertEqual(result, dict(
            deleted_ids=deleted_ids, deleted_count=2, removed_versions=3, removed_assets=1,
            skipped_in_use=[], not_found_ids=[], cleanup_pending=False,
        ))
        with self.service.db.read() as con:
            self.assertEqual([row[0] for row in con.execute('SELECT id FROM prd_requirements')], [kept['id']])
            self.assertEqual([row[0] for row in con.execute(
                'SELECT requirement_id FROM prd_requirement_versions',
            )], [kept['id']])
            self.assertEqual([row[0] for row in con.execute('SELECT id FROM prd_assets')], [shared['id']])
            records = con.execute(
                "SELECT object_ref FROM audit_events WHERE action='prd.requirement.batch_delete'",
            ).fetchall()
            self.assertEqual([json.loads(row[0]) for row in records], [deleted_ids])
        self.assertTrue(all(not path.exists() for path in asset_files[exclusive['id']]))
        self.assertTrue(all(path.is_file() for path in asset_files[shared['id']]))

    def test_batch_delete_permissions_validation_and_flags(self):
        path = '/prd/requirements/batch-delete'
        payload = {'requirement_ids': [self.create_requirement('Kept')['id']]}
        for actor in ('editor1', 'viewer1'):
            result = self.req('POST', path, payload, actor=actor, status=403)
            self.assertEqual(result['error']['code'], 'FORBIDDEN')
        for ids in ([], [f'req_{n:032x}' for n in range(501)]):
            result = self.req('POST', path, {'requirement_ids': ids}, actor='admin1', status=400)
            self.assertEqual(result['error']['code'], 'INPUT_INVALID')
        with patch.dict(os.environ, {'MF_COMPAT_READONLY': '1'}):
            self.req('POST', path, payload, actor='admin1', status=503)
        with patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
            with TestClient(create_app(self.settings)) as client:
                response = client.post('/api/v1' + path, json=payload, headers=self.headers('admin1'))
                self.assertEqual(response.status_code, 403)
        self.req('GET', f"/prd/requirements/{payload['requirement_ids'][0]}")

    def test_merge_deduplicates_only_preconditions_and_constraints(self):
        source = self.root / 'merge.docx'
        _build_synthetic_prd_docx(source)
        response = self.client.post(
            '/api/v1/prd/imports/upload?product_line_id=ai_compute&filename=merge.docx',
            content=source.read_bytes(), headers=self.headers(),
        )
        self.assertEqual(response.status_code, 202, response.text)
        self.drain_prd_worker()
        path = f"/prd/imports/{response.json()['id']}/candidates"
        ids = [candidate['id'] for candidate in self.req('GET', path.rsplit('/', 1)[0])['candidates']]
        for cid, text, none in zip(ids, (' Rule ', 'Rule'), ('无', '无。')):
            self.req('PUT', f'{path}/{cid}', {
                'preconditions': {'type': 'doc', 'content': text_doc(text)['content'] + text_doc(none)['content']},
                'constraints': text_doc(none),
                'description': text_doc('Keep both'),
            })
        self.req('POST', f'{path}/merge', {'candidate_ids': [ids[0], ids[0]]}, status=400)
        merged = self.req('POST', f'{path}/merge', {'candidate_ids': ids, 'merged_title': 'Merged'})
        self.assertEqual(extract_plain_text(merged['preconditions']).strip(), 'Rule')
        self.assertEqual(len(merged['constraints']['content']), 2)
        self.assertEqual(len(merged['description']['content']), 2)
        self.req('POST', f'{path}/merge', {'candidate_ids': ids}, status=404)

    def test_replacements_preview_apply_and_conflict(self):
        path = f'/prd/projects/{self.project_a}'
        first = self.req('POST', f'{path}/items', {
            'title': 'Need title', 'preconditions': text_doc('need'),
            'description': text_doc('Need need'), 'constraints': text_doc('Need'),
        }, status=201)['item']
        self.req('POST', f'{path}/items', {'title': 'Other', 'description': text_doc('need')}, status=201)
        body = {'find': 'Need', 'replace': '', 'item_ids': [first['id']]}
        preview_path = f'{path}/replacements/preview'
        apply_path = f'{path}/replacements/apply'
        preview = self.req('POST', preview_path, body)
        self.assertEqual(preview['total_matches'], 4)
        self.assertEqual(preview['matched_items'][0]['item_id'], first['id'])
        self.assertEqual(self.req('POST', preview_path, {**body, 'case_sensitive': True})['total_matches'], 2)
        self.assertEqual(self.req('POST', preview_path, {**body, 'item_ids': []})['total_matches'], 0)
        self.req('POST', preview_path, body, actor='viewer1', status=403)
        self.req('POST', apply_path, {**body, 'find': ''}, status=422)
        self.req('POST', apply_path, {**body, 'replace': 'x' * 501}, status=422)
        with patch.dict(os.environ, {'MF_COMPAT_READONLY': '1'}):
            self.req('POST', preview_path, body, status=503)
        result = self.req('POST', apply_path, {**body, 'expected_revision': preview['draft_revision']})
        self.assertEqual(result, dict(replaced_items=1, total_replacements=4,
                                      draft_revision=preview['draft_revision'] + 1))
        self.req('POST', apply_path, {**body, 'expected_revision': preview['draft_revision']}, status=409)
        item = self.req('GET', f"{path}/items/{first['id']}")['item']
        self.assertEqual(item['title'], 'Need title')
        self.assertEqual(item['revision'], first['revision'] + 1)
        self.assertEqual(extract_plain_text(item['description']).strip(), '')
        self.assertEqual(self.req('POST', apply_path, body)['draft_revision'], result['draft_revision'])

    def test_replacement_preserves_rich_text_structure_and_attributes(self):
        path = f'/prd/projects/{self.project_a}'
        image = {'type': 'image', 'attrs': {'src': 'prd-asset://Need', 'alt': 'Need'}}
        table = {'type': 'table', 'content': [{'type': 'tableRow', 'content': [
            {'type': 'tableCell', 'attrs': {'colspan': 2}, 'content': text_doc('Need')['content']},
        ]}]}
        result = self.req('POST', f'{path}/items', {
            'title': 'Rich item', 'description': {'type': 'doc', 'content': [image, table]},
        }, status=201)
        item = result['item']
        before_image, before_table = item['description']['content']
        payload = {'find': 'Need', 'replace': r'\1', 'item_ids': [item['id']]}
        result = self.req('POST', f'{path}/replacements/apply', payload)
        self.assertEqual(result['total_replacements'], 1)
        detail = self.req('GET', f"{path}/items/{item['id']}")['item']
        after_image, after_table = detail['description']['content']
        self.assertEqual(after_image, before_image)
        self.assertEqual(after_table['content'][0]['content'][0]['attrs'],
                         before_table['content'][0]['content'][0]['attrs'])
        self.assertEqual(extract_plain_text(after_table), r'\1')
