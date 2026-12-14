import os
from unittest.mock import patch

from fastapi.testclient import TestClient

from manual_factory.api import create_app
from manual_factory.prd_richtext import text_doc
from tests.test_prd_p0_conversion import _build_synthetic_prd_docx
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdV125Tests(PrdWorkflowFixture):
    def upload_batch(self):
        source = self.root / 'sample.docx'
        _build_synthetic_prd_docx(source)
        response = self.client.post(
            '/api/v1/prd/imports/upload?product_line_id=ai_compute&filename=sample.docx',
            content=source.read_bytes(), headers=self.headers(),
        )
        self.assertEqual(response.status_code, 202, response.text)
        return response.json()['id']

    def test_delete_batch_preserves_published_requirement_and_assets(self):
        batch_id = self.upload_batch()
        self.drain_prd_worker()
        path = f'/prd/imports/{batch_id}'
        candidates = self.req('GET', path)['candidates']
        published = self.req('POST', f'{path}/publish', {
            'candidate_ids': [candidates[0]['id']], 'publish_immediately': True,
        })['published'][0]
        with self.service.db.transaction() as con:
            con.execute("UPDATE prd_import_batches SET state='succeeded' WHERE id=?", (batch_id,))
            original = con.execute('SELECT storage_key FROM prd_import_batches WHERE id=?', (batch_id,)).fetchone()[0]
            temporary = {key for row in con.execute(
                "SELECT storage_key, thumb_key FROM prd_assets WHERE scope_kind='import' AND scope_id=?", (batch_id,),
            ) for key in row}
            standard = {key for row in con.execute(
                "SELECT storage_key, thumb_key FROM prd_assets WHERE scope_kind='standard'",
            ) for key in row}
        self.assertTrue(temporary)
        self.assertTrue(standard)
        result = self.req('DELETE', path)
        self.assertEqual(result, {
            'deleted': True, 'batch_id': batch_id, 'discarded_pending_count': 1,
            'preserved_published_count': 1, 'removed_files': len(temporary | {original}), 'cleanup_pending': False,
        })
        for key in temporary | {original}:
            self.assertFalse((self.storage / key).exists())
        for key in standard:
            self.assertTrue((self.storage / key).is_file())
        detail = self.req('GET', f"/prd/requirements/{published['requirement_id']}")
        self.assertIsNone(detail['versions'][0]['source_batch_id'])
        self.assertEqual(detail['versions'][0]['status'], 'published')
        self.req('DELETE', path, status=404)

    def test_delete_busy_permissions_flags_and_terminal_states(self):
        for final_state in ('partial', 'failed'):
            with self.subTest(state=final_state):
                batch_id = self.upload_batch()
                path = f'/prd/imports/{batch_id}'
                for state in ('queued', 'running'):
                    with self.service.db.transaction() as con:
                        con.execute('UPDATE prd_import_batches SET state=? WHERE id=?', (state, batch_id))
                    self.assertEqual(self.req('DELETE', path, status=409)['error']['code'], 'PRD_IMPORT_BATCH_BUSY')
                with self.service.db.transaction() as con:
                    con.execute('UPDATE prd_import_batches SET state=? WHERE id=?', (final_state, batch_id))
                self.assertEqual(self.req('DELETE', path, actor='viewer1', status=403)['error']['code'], 'FORBIDDEN')
                with patch.dict(os.environ, {'MF_COMPAT_READONLY': '1'}):
                    self.assertEqual(self.req('DELETE', path, status=503)['error']['code'], 'COMPAT_READONLY')
                with patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
                    disabled = TestClient(create_app(self.settings))
                    response = disabled.delete('/api/v1' + path, headers=self.headers())
                    self.assertEqual(response.status_code, 403)
                self.assertTrue(self.req('DELETE', path)['deleted'])

    def test_delete_reports_file_cleanup_failure_after_commit(self):
        batch_id = self.upload_batch()
        with self.service.db.transaction() as con:
            con.execute("UPDATE prd_import_batches SET state='failed' WHERE id=?", (batch_id,))
        path = f'/prd/imports/{batch_id}'
        with patch('manual_factory.prd_library.Path.unlink', side_effect=PermissionError):
            result = self.req('DELETE', path)
        self.assertTrue(result['cleanup_pending'])
        self.assertEqual(result['removed_files'], 0)
        self.req('GET', path, status=404)

    def create_requirement(self, title, **fields):
        return self.req('POST', '/prd/requirements', {
            'product_line_id': 'agent', 'module_name': 'Module', 'title': title,
            'description': text_doc(title), 'publish': True, **fields,
        }, status=201)

    def test_published_versions_and_historical_adoption(self):
        other = self.create_requirement('Other requirement')
        requirement = self.create_requirement(
            'Historical title', dependencies=[other['id']], pending_items=['Historical question'],
        )
        rid = requirement['id']
        v1 = requirement['versions'][0]['id']
        base = f'/prd/requirements/{rid}'
        v2 = self.req('POST', f'{base}/drafts', status=201)['id']
        self.req('PUT', f'{base}/versions/{v2}', {'title': 'Current title', 'dependencies': [], 'pending_items': []})
        self.req('POST', f'{base}/versions/{v2}/publish')
        draft = self.req('POST', f'{base}/drafts', status=201)['id']
        summary = next(row for row in self.req('GET', '/prd/requirements?product_line_id=agent') if row['id'] == rid)
        self.assertEqual([(v['id'], v['version_no']) for v in summary['published_versions']], [(v2, 2), (v1, 1)])
        self.assertTrue(all(v['published_at'] for v in summary['published_versions']))

        selected = {'requirement_ids': [rid], 'version_overrides': {rid: v1}}
        project = self.req('POST', '/prd/projects', {'name': 'Adopt'}, status=201)['project']['id']
        workspace = f'/prd/projects/{project}'
        for invalid in ('missing', other['versions'][0]['id'], draft):
            body = {**selected, 'version_overrides': {rid: invalid}}
            for operation in ('preview', 'commit'):
                error = self.req('POST', f'{workspace}/adopt/{operation}', body, status=400)
                self.assertEqual(error['error']['code'], 'INPUT_INVALID')

        result = self.req('POST', f'{workspace}/adopt/preview', selected)
        self.assertEqual([dep['requirement_id'] for dep in result['suggested_dependencies']], [other['id']])
        preview = result['to_adopt'][0]
        self.assertEqual((preview['version_id'], preview['version_no'], preview['title']), (v1, 1, 'Historical title'))
        self.assertEqual(preview['description'], text_doc('Historical title'))
        self.req('POST', f'{workspace}/adopt/commit', selected, status=201)

        initial = self.req('POST', '/prd/projects', {
            'name': 'Initial selection', 'requirement_ids': [rid], 'initial_version_overrides': {rid: v1},
        }, status=201)['project']['id']
        container = self.req('POST', '/projects/container', {
            'name': 'Container selection', 'enable_prd': True, 'prd': selected,
        }, status=201)['id']
        empty = self.req('POST', '/projects/container', {'name': 'Empty container'}, status=201)['id']
        self.req('POST', f'/projects/{empty}/workspaces/prd', selected, status=201)

        for pid in (project, initial, container, empty):
            item = self.req('GET', f'/prd/projects/{pid}')['items'][0]
            self.assertEqual((item['source_version_id'], item['source_version_no'], item['title']), (v1, 1, 'Historical title'))
            self.assertEqual(item['dependencies'], [other['id']])
            self.assertEqual(item['pending_items'], ['Historical question'])
            self.assertTrue(item['upgrade_available'])
            self.assertEqual(item['latest_standard_version_no'], 2)

        latest = self.req('POST', '/prd/projects', {'name': 'Latest', 'requirement_ids': [rid]}, status=201)['items'][0]
        self.assertEqual((latest['source_version_id'], latest['source_version_no']), (v2, 2))
        self.assertFalse(latest['upgrade_available'])
