"""Schema 5 and V1.2 PRD API regression tests."""
import io
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from docx import Document
from fastapi.testclient import TestClient

from manual_factory.api import create_app
from manual_factory.database import Database, SCHEMA
from manual_factory.deployment import status as deployment_status
from manual_factory.material_schema import migrate as migrate_v2
from manual_factory.prd_parser import DEFAULT_IMPORT_RULES
from manual_factory.prd_richtext import extract_plain_text
from manual_factory.prd_schema import DEFAULT_IMPORT_RULE_ID, migrate as migrate_v3, migrate_ai
from manual_factory.prd_worker import PrdWorker
from manual_factory.settings import Principal, Settings


class PrdV12MigrationTests(unittest.TestCase):
    def test_schema4_wal_backup_and_idempotent_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp)
            path = storage / 'factory.sqlite3'
            with closing(sqlite3.connect(path)) as old:
                old.row_factory = sqlite3.Row
                old.execute('PRAGMA journal_mode=WAL')
                old.executescript(SCHEMA)
                migrate_v2(old)
                migrate_v3(old)
                migrate_ai(old, path, backup_existing=False)
                old.execute("UPDATE prd_product_lines SET name='Legacy HPC' WHERE id='hpc'")
                old.execute(
                    """INSERT INTO prd_import_batches(id,product_line_id,filename,sha256,bytes,storage_key,
                       state,created_by,created_at,updated_at)
                       VALUES('old_batch','hpc','legacy.docx','hash',5,'legacy.docx','succeeded','admin','old','old')"""
                )
                old.commit()
                db = Database(storage)
            backups = list(storage.glob('before-prd-v12-schema-*.sqlite3'))
            self.assertEqual(len(backups), 1)
            with closing(sqlite3.connect(backups[0])) as backup:
                self.assertEqual(backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 4)
                self.assertEqual(backup.execute('SELECT filename FROM prd_import_batches').fetchone()[0], 'legacy.docx')
                self.assertNotIn('enabled', {col[1] for col in backup.execute('PRAGMA table_info(prd_product_lines)')})
            with db.read() as con:
                self.assertEqual(tuple(con.execute("SELECT name,enabled FROM prd_product_lines WHERE id='hpc'").fetchone()),
                                 ('Legacy HPC', 1))
                self.assertEqual(tuple(con.execute(
                    'SELECT rule_template_id,rule_template_name,rule_template_snapshot_json FROM prd_import_batches'
                ).fetchone()), (None, '', '{}'))
                self.assertIsNone(con.execute('PRAGMA foreign_key_check').fetchone())
            with Database(storage).read() as con:
                self.assertEqual([tuple(row) for row in con.execute(
                    'SELECT id,is_builtin,enabled FROM prd_import_rule_templates'
                )], [(DEFAULT_IMPORT_RULE_ID, 1, 1)])
            self.assertEqual(list(storage.glob('before-prd-v12-schema-*.sqlite3')), backups)
            self.assertEqual(deployment_status({'storage': storage})['schema'], 6)


class PrdV12ApiTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.admin = Principal('admin1', 'admin')
        editor = Principal('editor1', 'editor')
        viewer = Principal('viewer1', 'viewer')
        self.settings = Settings(
            storage=Path(tmp.name),
            accounts=(('a' * 32, self.admin), ('e' * 32, editor), ('v' * 32, viewer)),
        )
        self.enterContext(patch.dict(os.environ, {'MF_ENABLE_PRD': '1'}))
        app = create_app(self.settings)
        self.service = app.state.service
        self.client = self.enterContext(TestClient(app))
        self.headers = {}
        for actor in (self.admin, editor, viewer):
            password = 'V12-Fixture-1234!'
            self.service.users.reset(self.admin, actor.id, password)
            token = self.service.users.login(actor.id, password)['token']
            self.headers[actor.role] = {'Authorization': f'Bearer {token}', 'X-Requested-With': 'ManualFactory'}

    def request(self, method, path, body=None, *, role='admin', status=200, code=None, **kwargs):
        response = self.client.request(method, '/api/v1/prd' + path, json=body, headers=self.headers[role], **kwargs)
        self.assertEqual(response.status_code, status, response.text)
        payload = response.json()
        if code:
            self.assertEqual(payload['error']['code'], code)
        return payload

    def create_line(self, name='New line', prefix='NEW'):
        return self.request('POST', '/product-lines', {'name': name, 'code_prefix': prefix}, status=201)

    def test_product_lines_and_reference_protection(self):
        line = self.create_line()
        line_id = line['id']
        path = f'/product-lines/{line_id}'
        self.assertTrue(line['can_delete'])
        self.assertEqual(line['position'], 5)
        self.request('POST', '/product-lines', {'name': 'New line', 'code_prefix': 'XYZ'},
                     status=409, code='PRD_PRODUCT_LINE_EXISTS')
        self.request('POST', '/product-lines', {'name': 'Other', 'code_prefix': 'NEW'},
                     status=409, code='PRD_PRODUCT_LINE_EXISTS')
        self.request('POST', '/product-lines', {'name': 'Other', 'code_prefix': 'x'},
                     status=422, code='INPUT_INVALID')
        self.request('PUT', path, {'code_prefix': 'OTHER'}, status=400, code='PRD_CODE_PREFIX_IMMUTABLE')
        disabled = self.request('PUT', path, {'name': 'Renamed', 'enabled': False, 'position': 0, 'code_prefix': 'NEW'})
        self.assertFalse(disabled['enabled'])
        self.assertNotIn(line_id, {row['id'] for row in self.request('GET', '/product-lines')})
        self.assertEqual(self.request('GET', '/product-lines?include_disabled=true')[0], disabled)
        self.assertTrue(self.request('PUT', path, {'enabled': True})['enabled'])
        self.assertEqual(self.request('DELETE', path), {'deleted': True, 'id': line_id})
        self.request('DELETE', path, status=404, code='NOT_FOUND')

        catalog_id = self.create_line('Catalog line', 'CAT')['id']
        requirement_id = self.create_line('Requirement line', 'RQ')['id']
        batch_id = self.create_line('Batch line', 'BAT')['id']
        self.request('POST', '/catalog', {'product_line_id': catalog_id, 'name': 'Module', 'node_kind': 'module'},
                     status=201)
        requirement = self.request('POST', '/requirements', {
            'product_line_id': requirement_id, 'module_name': 'Module', 'title': 'Requirement',
        }, status=201)
        upload = self.upload(batch_id)
        self.assertEqual(upload['rule_template_id'], DEFAULT_IMPORT_RULE_ID)
        counts = {row['id']: row for row in self.request('GET', '/product-lines')}
        self.assertEqual(counts[requirement_id]['requirement_count'], 1)
        self.assertEqual(counts[batch_id]['batch_count'], 1)
        for referenced in (catalog_id, requirement_id, batch_id):
            self.assertFalse(counts[referenced]['can_delete'])
            self.request('DELETE', f'/product-lines/{referenced}', status=409, code='PRD_PRODUCT_LINE_IN_USE')
        self.request('PUT', f'/product-lines/{requirement_id}', {'enabled': False})
        self.assertEqual(self.request('GET', f"/requirements/{requirement['id']}")['product_line_id'], requirement_id)

    def upload(self, line_id='hpc', rule_id=None, *, status=202, code=None):
        doc = Document()
        doc.add_heading('Custom container', 1)
        doc.add_heading('Real module', 2)
        for title in ('Future widget', 'Review widget', 'Ready widget'):
            doc.add_heading(title, 3)
            doc.add_heading('Setup', 4)
            doc.add_paragraph('Ready to use')
            doc.add_heading('Behavior', 4)
            doc.add_paragraph('Needs review' if title == 'Review widget' else 'Shows results')
            doc.add_heading('Limits', 4)
            doc.add_paragraph('No limits')
        stream = io.BytesIO()
        doc.save(stream)
        params = {'product_line_id': line_id, 'filename': 'custom.docx'}
        if rule_id:
            params['rule_template_id'] = rule_id
        return self.request('POST', '/imports/upload', status=status, code=code, content=stream.getvalue(), params=params)

    def test_import_rule_crud_and_frozen_worker_rules(self):
        builtin, = self.request('GET', '/import-rules')
        self.assertEqual(builtin['rules'], DEFAULT_IMPORT_RULES)
        self.assertTrue(builtin['is_builtin'])
        self.assertFalse(builtin['can_delete'])
        builtin_path = f'/import-rules/{DEFAULT_IMPORT_RULE_ID}'
        self.request('PUT', builtin_path, {'enabled': False}, status=409, code='PRD_RULE_BUILTIN')
        self.request('DELETE', builtin_path, status=409, code='PRD_RULE_BUILTIN')
        rules = {
            'preconditions_headings': ['Setup'],
            'description_headings': ['Behavior'],
            'constraints_headings': ['Limits'],
            'historical_description_headings': [],
            'container_ignore_headings': ['Custom container'],
            'not_developed_keywords': ['Future'],
            'pending_confirmation_keywords': ['Needs review'],
        }
        self.request('POST', '/import-rules', {'name': 'Invalid', 'rules': {**rules, 'unknown': []}},
                     status=422, code='INPUT_INVALID')
        self.request('POST', '/import-rules', {'name': 'Invalid', 'rules': {**rules, 'preconditions_headings': []}},
                     status=422, code='INPUT_INVALID')
        rule = self.request('POST', '/import-rules', {'name': 'Custom', 'rules': rules}, status=201)
        self.request('POST', '/import-rules', {'name': 'Custom', 'rules': rules}, status=409, code='PRD_RULE_EXISTS')
        rule_id = rule['id']
        rule_path = f'/import-rules/{rule_id}'
        upload = self.upload(rule_id=rule_id)
        self.assertEqual(upload['rule_template_name'], 'Custom')
        self.assertEqual(upload['rule_template_id'], rule_id)
        updated = self.request('PUT', rule_path, {'name': 'Changed', 'enabled': False, 'rules': DEFAULT_IMPORT_RULES})
        self.assertEqual(updated['batch_count'], 1)
        self.assertFalse(updated['can_delete'])
        self.assertNotIn(rule_id, {row['id'] for row in self.request('GET', '/import-rules')})
        self.assertIn(updated, self.request('GET', '/import-rules?include_disabled=true'))
        self.upload(rule_id=rule_id, status=400, code='INPUT_INVALID')
        self.upload(rule_id='pir_missing', status=404, code='NOT_FOUND')
        self.request('DELETE', rule_path, status=409, code='PRD_RULE_IN_USE')
        spare = self.request('POST', '/import-rules', {'name': 'Spare', 'rules': rules}, status=201)
        self.assertEqual(self.request('DELETE', f"/import-rules/{spare['id']}"), {'deleted': True, 'id': spare['id']})

        self.assertEqual(PrdWorker(self.service).run_once(), upload['id'])
        batch = self.request('GET', f"/imports/{upload['id']}")
        self.assertIn(batch['state'], ('succeeded', 'partial'))
        self.assertEqual(batch['rule_template_name'], 'Custom')
        self.assertEqual(batch['rule_template_id'], rule_id)
        candidates = batch['candidates']
        self.assertEqual([item['implementation_status'] for item in candidates],
                         ['not_developed', 'pending_confirmation', 'implemented'])
        self.assertEqual({item['module_name'] for item in candidates}, {'Real module'})
        self.assertEqual(extract_plain_text(candidates[0]['preconditions']), 'Ready to use')
        self.assertIn('Needs review', candidates[1]['pending_items'])

    def test_toc_reorder_is_atomic_and_prevents_cycles(self):
        workspace = self.request('POST', '/projects', {'name': 'TOC'}, role='editor', status=201)
        path = f"/projects/{workspace['project']['id']}"
        toc = path + '/toc'
        reorder = toc + '/reorder'

        def section(title, parent_id=None):
            return self.request('POST', toc, {'title': title, 'parent_id': parent_id}, role='editor', status=201)

        parent = section('Parent')['node']['id']
        a = section('A', parent)['node']['id']
        b = section('B', parent)['node']['id']
        child = section('Grandchild', a)['node']['id']
        initial = self.request('GET', path)
        for ids in ([a], [a, a], [a, child], [a, b, child]):
            self.request('POST', reorder, {'parent_id': parent, 'ordered_node_ids': ids},
                         role='editor', status=400, code='INPUT_INVALID')
        self.request('POST', reorder, {'parent_id': parent, 'ordered_node_ids': [b, a]},
                     role='viewer', status=403, code='FORBIDDEN')
        for new_parent in (parent, child):
            self.request('PUT', toc + '/' + parent, {'parent_id': new_parent},
                         role='editor', status=400, code='INPUT_INVALID')
        self.assertEqual(self.request('GET', path)['toc'], initial['toc'])
        result = self.request('POST', reorder, {'parent_id': parent, 'ordered_node_ids': [b, a]}, role='editor')
        self.assertEqual(result['draft_revision'], initial['workspace']['draft_revision'] + 1)
        self.assertEqual([(row['id'], row['position']) for row in result['toc'] if row['parent_id'] == parent],
                         [(b, 0), (a, 1)])
        self.assertEqual([row for row in result['toc'] if row['parent_id'] != parent],
                         [row for row in initial['toc'] if row['parent_id'] != parent])
        roots = [row['id'] for row in result['toc'] if row['parent_id'] is None][::-1]
        root_result = self.request('POST', reorder, {'ordered_node_ids': roots}, role='editor')
        self.assertEqual([row['id'] for row in root_result['toc'] if row['parent_id'] is None], roots)
        with self.service.db.read() as con:
            self.assertEqual(con.execute("SELECT count(*) FROM audit_events WHERE action='prd.toc.reorder'").fetchone()[0], 2)

    def test_dictionary_rbac_and_prd_feature_flag(self):
        line_body = {'name': 'New', 'code_prefix': 'NEW'}
        rule_body = {'name': 'New', 'rules': DEFAULT_IMPORT_RULES}
        mutations = [
            ('POST', '/product-lines', line_body),
            ('PUT', '/product-lines/hpc', {'enabled': False}),
            ('DELETE', '/product-lines/hpc', None),
            ('POST', '/import-rules', rule_body),
            ('PUT', f'/import-rules/{DEFAULT_IMPORT_RULE_ID}', {'enabled': False}),
            ('DELETE', f'/import-rules/{DEFAULT_IMPORT_RULE_ID}', None),
        ]
        for method, path, body in mutations:
            self.request(method, path, body, role='editor', status=403, code='FORBIDDEN')
        with patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
            self.client = self.enterContext(TestClient(create_app(self.settings)))
            for method, path, body in [
                *mutations,
                ('GET', '/product-lines', None),
                ('GET', '/import-rules', None),
                ('POST', '/imports/upload', None),
                ('POST', '/projects/prj_' + 'a' * 32 + '/toc/reorder', {'ordered_node_ids': ['x']}),
            ]:
                self.request(method, path, body, status=403, code='FEATURE_DISABLED')
