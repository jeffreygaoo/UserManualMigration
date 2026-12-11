import hashlib
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from manual_factory.database import Database, SCHEMA
from manual_factory.material_schema import migrate as migrate_v2
from manual_factory.prd_richtext import extract_plain_text
from manual_factory.prd_schema import migrate as migrate_v3, migrate_ai, migrate_v12, migrate_v6
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdWorkflowSimplificationTests(PrdWorkflowFixture):
    def upload_batch(self, name='requirements.docx'):
        template = self.client.get('/api/v1/prd/imports/template', headers=self.headers())
        self.assertEqual(template.status_code, 200)
        upload = self.client.post(
            '/api/v1/prd/imports/upload',
            params={'product_line_id': 'ai_compute', 'filename': name},
            content=template.content,
            headers=self.headers(),
        )
        self.assertEqual(upload.status_code, 202, upload.text)
        self.drain_prd_worker()
        route = f"/prd/imports/{upload.json()['id']}"
        return route, self.req('GET', route)['candidates']

    def update_candidate(self, route, candidate, **fields):
        self.req('PUT', f"{route}/candidates/{candidate['id']}", fields)

    def publish(self, route, *candidates, status=200, **fields):
        return self.req('POST', f'{route}/publish', {
            'candidate_ids': [candidate['id'] for candidate in candidates],
            'expected_targets': {},
            **fields,
        }, status=status)

    def test_readiness_and_batch_validation_before_any_write(self):
        route, (ready, other) = self.upload_batch()
        self.update_candidate(route, other, description='TBD')
        candidates = self.req('GET', route)['candidates']
        self.assertEqual([(c['readiness_state'], c['default_selected']) for c in candidates],
                         [('ready', True), ('blocked', False)])
        self.assertTrue(candidates[1]['blocking_reasons'])
        error = self.publish(route, ready, other, status=422, idempotency_key='retry-after-edit')['error']
        self.assertEqual(error['code'], 'PRD_IMPORT_VALIDATION_FAILED')
        self.assertEqual([issue['candidate_id'] for issue in error['details']['issues']], [other['id']])
        self.assertEqual(self.req('GET', '/prd/requirements?product_line_id=ai_compute'), [])

        pending_marker = '\u5f85\u786e\u8ba4\uff1a'
        self.update_candidate(
            route, other, description=f'Valid description.\n{pending_marker} Confirm file format',
            implementation_status='implemented', pending_items=[],
        )
        candidate = self.req('GET', route)['candidates'][1]
        self.assertEqual(candidate['readiness_state'], 'ready_with_pending')
        self.assertTrue(candidate['default_selected'])
        self.assertEqual(candidate['blocking_reasons'], [])

        # An unselected candidate remains available for a later submission.
        original = self.publish(route, ready, idempotency_key='retry-after-edit')['published'][0]
        published, skipped = self.req('GET', route)['candidates']
        self.assertEqual(published['readiness_state'], 'published')
        self.assertFalse(published['default_selected'])
        self.assertEqual(published['published_req_code'], original['req_code'])
        self.assertEqual(published['published_version_no'], original['version_no'])
        self.assertEqual(skipped['readiness_state'], 'ready_with_pending')
        self.assertIsNone(skipped['published_req_code'])
        self.assertIsNone(skipped['published_version_no'])
        self.assertEqual(self.publish(route, other)['published'][0]['action'], 'created')

    def test_idempotency_key_rejects_changed_selection_in_same_batch(self):
        route, (first, second) = self.upload_batch()
        self.publish(route, first, idempotency_key='same-key')
        error = self.publish(route, second, status=409, idempotency_key='same-key')['error']
        self.assertEqual(error['code'], 'PRD_IMPORT_IDEMPOTENCY_CONFLICT')
        self.assertEqual(self.req('GET', route)['candidates'][1]['readiness_state'], 'ready')
        self.assertTrue(self.publish(route, first, idempotency_key='same-key')['idempotent_replay'])

    def test_name_conflict_rename_confirm_target_and_replay(self):
        original_route, originals = self.upload_batch()
        original_a, original_b = self.publish(original_route, *originals)['published']
        route, (update, rename) = self.upload_batch('repeat.docx')
        for candidate in (update, rename):
            self.assertEqual(candidate['readiness_state'], 'conflict')
            self.assertFalse(candidate['default_selected'])
        failure = self.publish(route, update, rename, status=409, expected_targets=None)['error']
        self.assertEqual(failure['code'], 'PRD_IMPORT_CONFLICT')
        self.assertEqual(
            [(issue['candidate_id'], issue['matched_requirement']['id']) for issue in failure['details']['issues']],
            [(update['id'], original_a['requirement_id']), (rename['id'], original_b['requirement_id'])],
        )
        self.update_candidate(route, update, target_req_id=original_a['requirement_id'])
        self.update_candidate(route, rename, title='New requirement title')
        for candidate in self.req('GET', route)['candidates']:
            self.assertTrue(candidate['default_selected'])

        expected = {update['id']: {'target_req_id': original_a['requirement_id'], 'expected_version_no': 1}}
        with ThreadPoolExecutor(max_workers=2) as executor:
            calls = [executor.submit(
                self.publish, route, update, rename,
                expected_targets=expected, idempotency_key='confirmed-update',
            ) for _ in range(2)]
            first, replay = sorted((call.result() for call in calls), key=lambda result: result['idempotent_replay'])
        self.assertIs(first['idempotent_replay'], False)
        self.assertEqual(replay, {**first, 'idempotent_replay': True})
        updated, created = first['published']
        self.assertEqual((updated['action'], updated['version_no'], updated['requirement_id']),
                         ('updated', 2, original_a['requirement_id']))
        self.assertEqual((created['action'], created['version_no']), ('created', 1))
        self.assertEqual(len(self.req('GET', '/prd/requirements?product_line_id=ai_compute')), 3)
        # Replay is read before validation of current targets and candidate state.
        cross_batch = self.publish(
            original_route, originals[0], status=400, idempotency_key='confirmed-update',
        )
        self.assertEqual(cross_batch['error']['code'], 'INPUT_INVALID')

    def test_import_rejects_stale_target_without_publishing_other_candidates(self):
        base_route, (original, _) = self.upload_batch()
        first = self.publish(base_route, original)['published'][0]
        route, (update, create) = self.upload_batch('update.docx')
        target_id = first['requirement_id']
        self.update_candidate(route, update, target_req_id=target_id)
        self.req('POST', f'/prd/requirements/{target_id}/save-and-publish', {
            'expected_latest_version_no': 1, 'title': original['title'],
            'module_name': original['module_name'], 'description': 'Version two',
        })
        for targets in (None, {}, {update['id']: {'target_req_id': target_id}}):
            missing = self.publish(route, create, update, status=409, expected_targets=targets)['error']
            self.assertEqual(missing['code'], 'PRD_IMPORT_TARGET_CHANGED')
            self.assertEqual(missing['details']['issues'][0]['actual_version_no'], 2)
        error = self.publish(route, create, update, status=409, expected_targets={
            update['id']: {'target_req_id': target_id, 'expected_version_no': 1},
        })['error']
        self.assertEqual(error['code'], 'PRD_IMPORT_TARGET_CHANGED')
        self.assertEqual(error['details']['issues'], [{
            'candidate_id': update['id'], 'target_req_id': target_id,
            'expected_version_no': 1, 'actual_version_no': 2,
        }])
        self.assertTrue(all(c['status'] == 'pending' for c in self.req('GET', route)['candidates']))
        self.assertEqual(len(self.req('GET', '/prd/requirements?product_line_id=ai_compute')), 1)

    def test_upsert_publish_and_version_conflict_preserve_project_reference(self):
        req = self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'title': 'Original', 'module_name': 'Compute',
            'description': 'Original text', 'publish': True,
        }, status=201)
        route = f"/prd/requirements/{req['id']}"
        project = f'/prd/projects/{self.project_a}'
        adoption = self.req('POST', f'{project}/adopt/commit', {'requirement_ids': [req['id']]}, status=201)
        item = f"{project}/items/{adoption['adopted'][0]['item_id']}"

        edit = {'expected_latest_version_no': 1, 'title': 'Edited', 'module_name': 'Compute'}
        staged = self.req('PUT', f'{route}/draft', edit)
        draft = staged['versions'][0]
        self.assertEqual((staged['latest_version_no'], draft['status']), (1, 'draft'))
        self.assertEqual(extract_plain_text(draft['description']), 'Original text')
        reopened = self.req('GET', route)
        self.assertEqual(reopened['versions'][0], draft)

        staged = self.req('PUT', f'{route}/draft', {**edit, 'description': 'Updated draft'})
        self.assertEqual([v['id'] for v in staged['versions']], [draft['id'], req['latest_version_id']])
        saved = self.req('POST', f'{route}/save-and-publish', {
            **edit, 'draft_version_id': draft['id'], 'description': 'New published text',
        })
        self.assertEqual(saved['latest_version_id'], draft['id'])
        self.assertEqual([(v['status'], v['version_no']) for v in saved['versions']],
                         [('published', 2), ('published', 1)])
        self.assertEqual(extract_plain_text(saved['versions'][1]['description']), 'Original text')
        still_pinned = self.req('GET', item)['item']
        self.assertEqual(still_pinned['source_version_no'], 1)
        self.assertEqual(extract_plain_text(still_pinned['description']), 'Original text')

        for method, endpoint in [('POST', 'save-and-publish'), ('PUT', 'draft')]:
            error = self.req(method, f'{route}/{endpoint}', edit, status=409)['error']
            self.assertEqual(error['code'], 'PRD_VERSION_CONFLICT')
            self.assertEqual(error['details'], {
                'latest_version_no': 2,
                'latest_version_id': draft['id'],
                'published_by': saved['versions'][0]['published_by'],
                'published_at': saved['versions'][0]['published_at'],
            })
        self.assertEqual(self.req('GET', route), saved)

    def test_concurrent_save_and_publish_creates_only_one_new_version(self):
        req = self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'title': 'Concurrent edits',
            'module_name': 'Compute', 'description': 'Version one', 'publish': True,
        }, status=201)
        route = f"/api/v1/prd/requirements/{req['id']}/save-and-publish"
        with ThreadPoolExecutor(max_workers=2) as executor:
            calls = [executor.submit(self.client.post, route, headers=self.headers(), json={
                'expected_latest_version_no': 1, 'title': title, 'module_name': 'Compute',
            }) for title in ('Editor A', 'Editor B')]
            winner, conflict = sorted((call.result() for call in calls), key=lambda response: response.status_code)
        self.assertEqual((winner.status_code, conflict.status_code), (200, 409))
        saved = winner.json()
        self.assertEqual(len(saved['versions']), 2)
        self.assertEqual(saved['latest_version_no'], 2)
        self.assertEqual(conflict.json()['error']['code'], 'PRD_VERSION_CONFLICT')
        self.assertEqual(conflict.json()['error']['details']['latest_version_id'], saved['latest_version_id'])

    def test_imported_pending_requirement_draft_and_formal_word_delivery(self):
        no_constraints = '\u65e0'
        route, (candidate, _) = self.upload_batch()
        self.update_candidate(
            route, candidate, pending_items=['Confirm file format'],
            implementation_status='pending_confirmation', preconditions=no_constraints,
            constraints=no_constraints,
        )
        published = self.publish(route, candidate)['published'][0]
        project = f'/prd/projects/{self.project_a}'
        adopted = self.req('POST', f'{project}/adopt/commit', {
            'requirement_ids': [published['requirement_id']],
        }, status=201)
        item_id = adopted['adopted'][0]['item_id']
        rev = self.req('GET', project)['workspace']['draft_revision']
        self.req('POST', f'{project}/reviews', {'expected_revision': rev, 'status': 'approved'}, status=201)
        validation = self.req('GET', f'{project}/validation')
        self.assertFalse(validation['valid_for_formal'])
        self.assertTrue(any(
            issue.get('item_id') == item_id and issue['code'] == 'PENDING_ITEMS_UNRESOLVED'
            for issue in validation['issues']
        ))
        self.req('POST', f'{project}/deliveries', {
            'delivery_kind': 'formal', 'expected_revision': rev,
        }, status=400)

        draft = self.req('POST', f'{project}/deliveries', {
            'delivery_kind': 'draft', 'expected_revision': rev,
        }, status=202)
        self.drain_prd_worker()
        draft_url = f"{project}/deliveries/{draft['id']}/download"
        historical = self.req('GET', draft_url).content
        self.assertTrue(historical.startswith(b'PK'))

        item = self.req('GET', f'{project}/items/{item_id}')['item']
        self.req('PUT', f'{project}/items/{item_id}', {
            'expected_revision': item['revision'], 'pending_items': [], 'implementation_status': 'implemented',
        })
        rev = self.req('GET', project)['workspace']['draft_revision']
        self.req('POST', f'{project}/reviews', {'expected_revision': rev, 'status': 'approved'}, status=201)
        formal = self.req('POST', f'{project}/deliveries', {
            'delivery_kind': 'formal', 'expected_revision': rev,
        }, status=202)
        self.drain_prd_worker()
        response = self.req('GET', f"{project}/deliveries/{formal['id']}/download")
        self.assertTrue(response.content.startswith(b'PK'))
        self.assertEqual(hashlib.sha256(self.req('GET', draft_url).content).digest(),
                         hashlib.sha256(historical).digest())


class PrdWorkflowSchemaTests(unittest.TestCase):
    def test_migrate_each_supported_schema_and_keep_original_hot_backup(self):
        for version in range(2, 7):
            with self.subTest(version=version), tempfile.TemporaryDirectory() as tmp:
                storage = Path(tmp)
                path = storage / 'factory.sqlite3'
                with closing(sqlite3.connect(path)) as con:
                    con.row_factory = sqlite3.Row
                    con.execute('PRAGMA journal_mode=WAL')
                    con.executescript(SCHEMA)
                    migrate_v2(con)
                    if version >= 3:
                        migrate_v3(con)
                    if version >= 4:
                        migrate_ai(con, path, backup_existing=False)
                    if version >= 5:
                        migrate_v12(con, path, backup_existing=False)
                    if version >= 6:
                        migrate_v6(con)
                    with con:
                        con.execute("INSERT INTO sources VALUES('src_keep','Keep me','local','/tmp','admin','2026-01-01')")
                    self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], version)
                    database = Database(storage)

                backups = list(storage.glob('before-prd-workflow-schema-*.sqlite3'))
                self.assertEqual(len(backups), 1)
                with closing(sqlite3.connect(backups[0])) as backup:
                    self.assertEqual(backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], version)
                    self.assertEqual(backup.execute('SELECT id FROM sources').fetchone()[0], 'src_keep')
                    self.assertIsNone(backup.execute(
                        "SELECT name FROM sqlite_master WHERE name='prd_import_publish_receipts'",
                    ).fetchone())
                with database.read() as upgraded:
                    self.assertEqual(upgraded.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 7)
                    self.assertEqual(upgraded.execute('SELECT id FROM sources').fetchone()[0], 'src_keep')
                    self.assertEqual(upgraded.execute('SELECT count(*) FROM prd_import_publish_receipts').fetchone()[0], 0)
                    self.assertIsNotNone(upgraded.execute(
                        "SELECT name FROM sqlite_master WHERE name='prd_publish_receipts_batch'",
                    ).fetchone())
                    self.assertEqual(upgraded.execute('PRAGMA foreign_key_check').fetchall(), [])
                Database(storage)
                self.assertEqual(list(storage.glob('before-prd-workflow-schema-*.sqlite3')), backups)
