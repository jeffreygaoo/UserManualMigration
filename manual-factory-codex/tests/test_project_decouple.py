import hashlib
import os
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from manual_factory.api import create_app
from manual_factory.database import Database, SCHEMA
from manual_factory.errors import FactoryError
from manual_factory.material_schema import migrate as migrate_v2
from manual_factory.prd_richtext import text_doc
from manual_factory.prd_schema import PROJECTS_V3, migrate as migrate_v3, migrate_ai, migrate_v12
from manual_factory.worker import Worker
from tests import test_api


class ProjectDecoupleMigrationTests(unittest.TestCase):
    def test_backups_backfill_and_restart_from_each_supported_schema(self):
        for version in (2, 3, 4, 5):
            with self.subTest(version=version), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                storage = root / 'storage'
                storage.mkdir()
                path = storage / 'factory.sqlite3'
                with closing(sqlite3.connect(path)) as old:
                    old.row_factory = sqlite3.Row
                    old.execute('PRAGMA journal_mode=WAL')
                    old.executescript(SCHEMA)
                    migrate_v2(old)
                    if version >= 3:
                        migrate_v3(old)
                    if version >= 4:
                        migrate_ai(old, path, backup_existing=False)
                    if version == 5:
                        migrate_v12(old, path, backup_existing=False)
                    old.execute("INSERT INTO sources VALUES('src','Legacy','local','{}','owner','created')")
                    old.execute("INSERT INTO baselines VALUES('base','src','{}','created')")
                    for status in ('draft', 'archived', 'deleted'):
                        old.execute("""INSERT INTO projects VALUES(?, 'owner','base','Legacy','Client','Platform',
                            ?, '{"historical":true}',7,'created','updated','standard')""", (status, status))
                    old.execute("INSERT INTO memberships VALUES('draft','collaborator','write')")
                    old.commit()
                    original = [tuple(row) for row in old.execute('SELECT * FROM projects ORDER BY id')]
                    legacy_columns = [row['name'] for row in old.execute('PRAGMA table_info(projects)')]
                    db = Database(storage)

                backups = list(storage.glob('before-project-decouple-schema-*.sqlite3'))
                self.assertEqual(len(backups), 1)
                restored = root / 'restored.sqlite3'
                shutil.copy2(backups[0], restored)
                with closing(sqlite3.connect(restored)) as backup:
                    self.assertEqual(backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], version)
                    self.assertEqual(backup.execute('SELECT * FROM projects ORDER BY id').fetchall(), original)
                    self.assertIsNone(backup.execute("SELECT 1 FROM sqlite_master WHERE name='manual_workspaces'").fetchone())
                with db.read() as con:
                    self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 8)
                    self.assertEqual([row['name'] for row in con.execute('PRAGMA table_info(projects)')], legacy_columns)
                    self.assertEqual([tuple(row) for row in con.execute('SELECT * FROM projects ORDER BY id')], original)
                    self.assertEqual([tuple(row) for row in con.execute('SELECT * FROM manual_workspaces ORDER BY project_id')],
                                     [(status, 'base', '{"historical":true}', 7, 'created', 'updated')
                                      for status in ('archived', 'draft')])
                    self.assertEqual(con.execute("SELECT access FROM memberships WHERE project_id='draft'").fetchone()[0], 'write')
                    self.assertEqual(con.execute('PRAGMA foreign_key_check').fetchall(), [])
                Database(storage)
                self.assertEqual(list(storage.glob('before-project-decouple-schema-*.sqlite3')), backups)
                before = hashlib.sha256(path.read_bytes()).hexdigest()
                with patch('manual_factory.database.SCHEMA_VERSION', 5):
                    with self.assertRaises(FactoryError) as caught:
                        Database(storage)
                self.assertEqual(caught.exception.code, 'SCHEMA_TOO_NEW')
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)


class ProjectDecoupleApiTests(unittest.TestCase):
    setUp = test_api.ApiTests.setUp
    tearDown = test_api.ApiTests.tearDown
    request = test_api.ApiTests.request

    def container(self, **options):
        return self.request('POST', '/projects/container', {'name': 'Unified', **options}, status=201)

    def assert_synced(self, pid):
        with self.service.db.read() as con:
            fields = 'baseline_id,config,edit_version,updated_at'
            project = con.execute(f'SELECT {fields} FROM projects WHERE id=?', (pid,)).fetchone()
            manual = con.execute(f'SELECT {fields} FROM manual_workspaces WHERE project_id=?', (pid,)).fetchone()
            self.assertEqual(tuple(project), tuple(manual))

    def test_legacy_standard_mounts_prd_and_legacy_prd_exports_manual(self):
        legacy = self.request('GET', '/projects')
        self.assertEqual([project['id'] for project in legacy], [self.pid])
        self.assertNotIn('workspaces', legacy[0])
        prd = self.request('POST', self.base+'/workspaces/prd', {'document_title': 'Specs'}, status=201)
        self.assertEqual(prd['workspaces']['prd']['document_title'], 'Specs')
        self.assertTrue(prd['workspaces']['manual']['enabled'])
        self.assertEqual([item['id'] for item in self.request('GET', '/projects?workspace_filter=prd')], [self.pid])
        self.assertEqual(self.request('POST', self.base+'/workspaces/prd', {}, status=409)['error']['code'],
                         'WORKSPACE_ALREADY_ENABLED')
        standalone = self.request('POST', '/prd/projects', {'name': 'Existing PRD'}, status=201)
        pid = standalone['project']['id']
        base = '/projects/'+pid
        self.assertNotIn(pid, [item['id'] for item in self.request('GET', '/projects')])
        overview = self.request('POST', base+'/workspaces/manual', {'baseline_id': self.baseline}, status=201)
        self.assertEqual(overview['project_kind'], 'prd')
        duplicate = self.request('POST', base+'/workspaces/manual', {'baseline_id': self.baseline}, status=409)
        self.assertEqual(duplicate['error']['code'], 'WORKSPACE_ALREADY_ENABLED')
        self.assert_synced(pid)
        edited = self.request('PUT', base+'/docs/'+self.doc['id'],
                              {'expected_revision': overview['edit_version'], 'content': 'Edited on a PRD project'})
        self.assert_synced(pid)
        outputs = ['zip', 'docx'] if self.settings.node else ['zip']
        job = self.request('POST', base+'/exports', {'expected_revision': edited['edit_version'], 'outputs': outputs}, status=202)
        Worker(self.settings).run_once()
        finished = self.request('GET', '/exports/'+job['id'])
        self.assertEqual(finished['state'], 'succeeded', finished)
        for kind in outputs:
            result = self.client.get(f"/api/v1/exports/{job['id']}/artifacts/{kind}",
                                     headers={'Authorization': 'Bearer '+'b'*32})
            self.assertEqual(result.status_code, 200, result.text)
            self.assertTrue(result.content.startswith(b'PK'))
        self.assertIn(pid, [item['id'] for item in self.request('GET', '/prd/projects')])

    def test_container_shared_membership_metadata_archive_and_deletion(self):
        project = self.container()
        pid = project['id']
        base = '/projects/'+pid
        prd_route = '/prd'+base
        self.assertEqual(project['project_kind'], 'container')
        self.assertFalse(project['workspaces']['manual']['enabled'])
        self.assertFalse(project['workspaces']['prd']['enabled'])
        self.assertNotIn(pid, [item['id'] for item in self.request('GET', '/projects?view=unified&workspace_filter=manual')])
        self.request('GET', base+'/overview', account='c', status=404)
        manual = self.request('POST', base+'/workspaces/manual', {'baseline_id': self.baseline}, status=201)
        self.assertTrue(manual['workspaces']['manual']['enabled'])
        self.request('POST', base+'/members', {'actor_id': 'bob', 'access': 'read'}, account='a')
        self.request('POST', base+'/workspaces/prd', {}, account='c', status=403)
        self.request('POST', base+'/members', {'actor_id': 'bob', 'access': 'write'}, account='a')
        prd = self.request('POST', base+'/workspaces/prd', {}, account='c', status=201)
        self.assertTrue(prd['workspaces']['prd']['enabled'])
        self.assertFalse(prd['can_delete'])
        self.assertEqual(prd['member_count'], 1)
        self.assertTrue(self.request('GET', base+'/overview', account='a')['can_manage_members'])
        self.assertTrue(self.request('GET', prd_route, account='c')['can_edit'])
        self.request('POST', prd_route+'/toc', {'title': 'Shared section'}, account='c', status=201)
        filtered = self.request('GET', '/projects?view=unified&workspace_filter=prd', account='c')
        self.assertEqual([item['id'] for item in filtered], [pid])
        self.assertNotIn('config', filtered[0])
        metadata = self.request('PUT', base+'/metadata', {'name': 'Updated', 'customer': 'Client', 'platform_name': 'Platform'}, 'c')
        with self.service.db.read() as con:
            raw = con.execute('SELECT config FROM manual_workspaces WHERE project_id=?', (pid,)).fetchone()[0]
            self.assertIn('"customer":"Client"', raw)
        self.assert_synced(pid)
        baseline_plan = self.request('GET', '/baselines/'+self.baseline+'/deletion-preview', account='a')
        self.assertIn(pid, [row['id'] for row in baseline_plan['projects']])
        with self.service.db.transaction() as con:
            con.execute('UPDATE projects SET baseline_id=NULL WHERE id=?', (pid,))
        workspace_reference = self.request('GET', '/baselines/'+self.baseline+'/deletion-preview', account='a')
        self.assertIn(pid, [row['id'] for row in workspace_reference['projects']])
        with self.service.db.transaction() as con:
            con.execute('UPDATE projects SET baseline_id=? WHERE id=?', (self.baseline, pid))

        job = self.request('POST', prd_route+'/deliveries',
                           {'delivery_kind': 'draft', 'expected_revision': metadata['workspaces']['prd']['draft_revision']}, status=202)
        self.assertEqual(self.request('GET', base+'/deletion-preview', status=409)['error']['code'], 'JOB_BUSY')
        Worker(self.settings).run_once()
        self.assertEqual(self.request('GET', prd_route+'/deliveries/'+job['id'])['state'], 'succeeded')
        self.request('PUT', base+'/archive', {'expected_revision': metadata['edit_version'], 'archived': True})
        for method, suffix, body in (('PUT','/metadata',{'name':'Blocked'}),
                                     ('POST','/workspaces/manual',{'baseline_id':self.baseline}),
                                     ('POST','/workspaces/prd',{})):
            self.assertEqual(self.request(method, base+suffix, body, status=409)['error']['code'], 'PROJECT_ARCHIVED')
        plan = self.request('GET', base+'/deletion-preview')
        self.assertEqual(plan['delivery_count'], 1)
        self.assertFalse(self.request('POST', base+'/delete', {key: plan[key] for key in ('confirmation', 'plan_token')})['cleanup_pending'])
        self.request('GET', base+'/overview', status=404)
        with self.service.db.read() as con:
            for table in ('manual_workspaces', 'prd_projects', 'prd_deliveries', 'memberships'):
                self.assertIsNone(con.execute(f'SELECT 1 FROM {table} WHERE project_id=?', (pid,)).fetchone())

    def test_strict_inputs_atomic_creation_flags_and_readonly(self):
        self.request('POST','/projects/container',{'name':'Invalid','enable_manual':'yes'},status=422)
        self.request('POST','/projects/container',{'name':'No baseline','enable_manual':True},status=400)
        self.request('POST','/projects/container',{'name':'Unknown baseline','enable_manual':True,'baseline_id':'base_'+'0'*32},status=404)
        self.request('POST','/projects/container',{'name':'Invalid adoption','enable_prd':True,'requirement_ids':['missing']},status=400)
        self.assertEqual([item['id'] for item in self.request('GET','/projects?view=unified')], [self.pid])
        req = self.request('POST', '/prd/requirements', {
            'product_line_id': 'agent', 'module_name': 'Module', 'title': 'Published requirement', 'description': text_doc('A requirement'),
            'publish': True,
        }, status=201)
        both = self.container(enable_prd=True, enable_manual=True, baseline_id=self.baseline, requirement_ids=[req['id']])
        self.assertEqual(both['workspaces']['prd']['item_count'], 1)
        self.assertTrue(all(workspace['enabled'] for workspace in both['workspaces'].values()))
        base = '/projects/'+both['id']
        with patch.dict(os.environ, {'MF_COMPAT_READONLY':'1'}):
            overview = self.request('GET', base+'/overview')
            self.assertFalse(overview['can_write'])
            self.assertFalse(self.request('GET', '/prd'+base)['can_edit'])
            self.request('GET', '/prd'+self.base, status=404)
            with self.service.db.read() as con:
                self.assertIsNone(con.execute('SELECT 1 FROM prd_projects WHERE project_id=?', (self.pid,)).fetchone())
            self.assertEqual(self.request('PUT', base+'/metadata', {'name':'Blocked'}, status=503)['error']['code'], 'COMPAT_READONLY')
        with patch.dict(os.environ, {'MF_ENABLE_PRD':'0'}), TestClient(create_app(self.settings)) as disabled:
            for route, body in (('/projects/container', {'name':'Disabled','enable_prd':True}),
                                (self.base+'/workspaces/prd', {})):
                result = disabled.post('/api/v1'+route, json=body,
                                       headers={'Authorization':'Bearer '+'b'*32,'X-Requested-With':'ManualFactory'})
                self.assertEqual(result.status_code, 403, result.text)
                self.assertEqual(result.json()['error']['code'], 'FEATURE_DISABLED')

    def test_material_remains_isolated(self):
        with patch.dict(os.environ, {'MF_ENABLE_MATERIALS': '1'}), TestClient(create_app(self.settings)) as client:
            headers = {'Authorization': 'Bearer '+'b'*32, 'X-Requested-With': 'ManualFactory'}
            material = client.post('/api/v1/material-projects', json={'name': 'Material'}, headers=headers)
            self.assertEqual(material.status_code, 201, material.text)
            pid = material.json()['id']
            for workspace, body in (('manual', {'baseline_id': self.baseline}), ('prd', {})):
                result = client.post(f'/api/v1/projects/{pid}/workspaces/{workspace}', json=body, headers=headers)
                self.assertEqual(result.status_code, 400, result.text)
                self.assertEqual(result.json()['error']['code'], 'PROJECT_KIND_UNSUPPORTED')
            unified = client.get('/api/v1/projects?view=unified', headers=headers)
            self.assertNotIn(pid, [row['id'] for row in unified.json()])
            legacy = client.get('/api/v1/material-projects', headers=headers)
            self.assertIn(pid, [row['id'] for row in legacy.json()])

    def test_migration_preserves_download_bytes_and_membership(self):
        self.request('POST', self.base+'/members', {'actor_id': 'bob', 'access': 'read'}, account='a')
        job = self.request('POST', self.base+'/exports', {'expected_revision': 1, 'outputs': ['zip']}, status=202)
        Worker(self.settings).run_once()
        route = f"/api/v1/exports/{job['id']}/artifacts/zip"
        headers = {'Authorization': 'Bearer '+'c'*32}
        original = self.client.get(route, headers=headers)
        self.assertEqual(original.status_code, 200, original.text)
        digest = hashlib.sha256(original.content).hexdigest()

        # Build a Schema 5 replica with real frozen revision, job and artifact rows.
        replica = self.root / 'legacy-storage'
        shutil.copytree(self.settings.storage, replica, ignore=shutil.ignore_patterns('factory.sqlite3*'))
        with self.service.db.read() as current, closing(sqlite3.connect(replica/'factory.sqlite3')) as old:
            current.backup(old)
            with old:
                old.execute('DROP TABLE manual_workspaces')
                old.execute(PROJECTS_V3)
                old.execute('INSERT INTO projects_v3 SELECT * FROM projects')
                old.execute('DROP TABLE projects')
                old.execute('ALTER TABLE projects_v3 RENAME TO projects')
                old.execute('DROP TABLE prd_import_publish_receipts')
                old.execute('DELETE FROM schema_version WHERE version>=6')

        with TestClient(create_app(replace(self.settings, storage=replica))) as upgraded:
            updated = upgraded.get(route, headers=headers)
            self.assertEqual(updated.status_code, 200, updated.text)
            self.assertEqual(hashlib.sha256(updated.content).hexdigest(), digest)
            overview = upgraded.get('/api/v1'+self.base+'/overview', headers=headers).json()
            self.assertTrue(overview['workspaces']['manual']['enabled'])
            self.assertEqual(overview['member_count'], 1)
            self.assertFalse(overview['can_write'])
