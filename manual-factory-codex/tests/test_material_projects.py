from contextlib import closing
import json
import sqlite3
import unittest
from unittest.mock import patch
from manual_factory.database import Database
from tests import test_api as fixtures


class MaterialProjectTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def create(self):
        return self.request('POST','/material-projects',dict(name='运营手册',audience='运营人员',purpose='操作指导'),status=201)

    def chapter(self, digit='1', **values):
        return dict(id='mch_'+digit*32,title='用户管理',content='独立正文',**values)

    def test_independent_creation_listing_and_capability_boundary(self):
        with patch('manual_factory.service.read_snapshot',side_effect=AssertionError('No baseline read')):
            p=self.create()
        self.assertIsNone(p['baseline_id']);self.assertEqual(p['project_kind'],'material')
        self.assertEqual(p['config']['audience'],'运营人员')
        self.assertNotIn(p['id'],[r['id'] for r in self.request('GET','/projects')])
        self.assertEqual([r['id'] for r in self.request('GET','/material-projects')],[p['id']])
        self.assertEqual(self.request('GET','/projects/'+self.pid)['project_kind'],'standard')
        for suffix in ('tree','quality-report','assets/catalog'):
            r=self.request('GET','/projects/'+p['id']+'/'+suffix,status=400)
            self.assertEqual(r['error']['code'],'PROJECT_KIND_UNSUPPORTED')
        self.request('GET','/material-projects/'+self.pid+'/content',status=400)
        self.request('POST','/material-projects',dict(name='Denied'),account='d',status=403)
        self.request('POST','/material-projects',dict(name='Invalid',baseline_id=self.baseline),status=422)
        self.request('POST','/projects/'+p['id']+'/exports',dict(expected_revision=1,outputs=['docx']),status=400)

    def test_content_is_independent_versioned_and_keeps_ids(self):
        p=self.create();path='/material-projects/'+p['id']+'/content'
        self.assertEqual(self.request('GET',path)['chapters'],[])
        with patch('manual_factory.service.merge',side_effect=AssertionError('No overlay')):
            self.request('PUT',path,dict(expected_revision=1,chapters=[self.chapter()]))
        self.request('PUT',path,dict(expected_revision=1,chapters=[]),status=409)
        self.request('PUT',path,dict(expected_revision=2,chapters=[{**self.chapter(), 'title':'改名'}]))
        chapters=self.request('GET',path)['chapters']
        self.assertEqual(chapters[0]['id'],self.chapter()['id']);self.assertEqual(chapters[0]['revision'],2)
        self.assertEqual(self.request('GET',path)['outputs'],['docx'])
        self.assertEqual(self.request('GET','/projects/'+self.pid)['edit_version'],1)

    def test_permissions_membership_and_archive_shared(self):
        p=self.create();path='/material-projects/'+p['id']+'/content'
        self.request('GET',path,account='c',status=404)
        self.request('GET','/projects/'+p['id'],account='c',status=404)
        with self.service.db.transaction() as con:
            con.execute('INSERT INTO memberships VALUES(?,?,?)',(p['id'],self.bob.id,'read'))
        self.request('GET',path,account='c')
        self.request('PUT',path,dict(expected_revision=1,chapters=[]),account='c',status=403)
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.bob.id],action='add',access='write'),account='a')
        self.request('GET','/projects/'+p['id']+'/members',account='a')
        self.request('PUT',path,dict(expected_revision=1,chapters=[]),account='c')
        self.request('PUT','/projects/'+p['id']+'/name',dict(expected_revision=2,name='新名称'))
        self.request('PUT','/projects/'+p['id']+'/archive',dict(expected_revision=3,archived=True))
        self.request('PUT',path,dict(expected_revision=4,chapters=[]),status=400)

    def test_hierarchy_rejects_cycles_foreign_ids_and_partial_writes(self):
        p=self.create();path='/material-projects/'+p['id']+'/content'
        self.request('PUT',path,dict(expected_revision=1,chapters=[self.chapter(parent_id=self.chapter()['id'])]),status=400)
        self.request('PUT',path,dict(expected_revision=1,chapters=[self.chapter(),self.chapter()]),status=400)
        self.request('PUT',path,dict(expected_revision=1,chapters=[self.chapter(parent_id='mch_'+'2'*32)]),status=400)
        self.request('PUT',path,dict(expected_revision=1,chapters=[self.chapter()]))
        q=self.create();qpath='/material-projects/'+q['id']+'/content'
        self.request('PUT',qpath,dict(expected_revision=1,chapters=[self.chapter('2'),self.chapter()]),status=400)
        self.assertEqual(self.request('GET',qpath)['chapters'],[])
        self.assertEqual(self.request('GET',qpath)['edit_version'],1)

    def test_database_kind_invariants_and_restart(self):
        p=self.create()
        with self.assertRaises(sqlite3.IntegrityError):
            with self.service.db.transaction() as con:con.execute('UPDATE projects SET baseline_id=? WHERE id=?',(self.baseline,p['id']))
        with self.service.db.transaction() as con:
            con.execute("INSERT INTO projects SELECT 'empty_standard',owner,NULL,name,customer,platform_name,"
                        "status,config,edit_version,created_at,updated_at,project_kind FROM projects WHERE id=?", (self.pid,))
        Database(self.settings.storage)
        with self.service.db.read() as con:
            self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0],7)
            self.assertIsNone(con.execute("SELECT baseline_id FROM projects WHERE id='empty_standard'").fetchone()[0])
            self.assertEqual(con.execute('PRAGMA foreign_keys').fetchone()[0],1)
            self.assertEqual(con.execute('PRAGMA foreign_key_check').fetchall(),[])

    def test_legacy_migration_preserves_rows_and_foreign_keys(self):
        from manual_factory.database import SCHEMA
        storage=self.root/'legacy';storage.mkdir()
        with closing(sqlite3.connect(storage/'factory.sqlite3')) as con:
            con.executescript(SCHEMA)
            con.execute('INSERT INTO sources VALUES(?,?,?,?,?,?)',('s','source','local','{}','alice','now'))
            con.execute('INSERT INTO baselines VALUES(?,?,?,?)',('b','s','{}','now'))
            con.execute('INSERT INTO projects VALUES(?,?,?,?,?,?,?,?,?,?,?)',('p','alice','b','name','','','draft','{}',7,'now','now'))
            con.execute('INSERT INTO memberships VALUES(?,?,?)',('p','bob','write'))
            con.commit()
        db=Database(storage)
        with db.read() as con:
            self.assertEqual(con.execute('SELECT baseline_id,edit_version,project_kind FROM projects').fetchone()[:],('b',7,'standard'))
            self.assertEqual(con.execute('SELECT count(*) FROM memberships').fetchone()[0],1)
            self.assertEqual(con.execute('PRAGMA foreign_key_check').fetchall(),[])
        self.assertEqual(len(list(storage.glob('before-material-schema-*.sqlite3'))),1)
        Database(storage)
        self.assertEqual(len(list(storage.glob('before-material-schema-*.sqlite3'))),1)

    def test_migration_failure_rolls_back_schema_and_version(self):
        from manual_factory.database import SCHEMA
        storage=self.root/'failed-upgrade';storage.mkdir()
        with closing(sqlite3.connect(storage/'factory.sqlite3')) as con:
            con.executescript(SCHEMA)
        with patch('manual_factory.material_schema.TABLES',['CREATE TABLE temporary_change(id TEXT)','INVALID SQL']):
            with self.assertRaises(sqlite3.OperationalError):Database(storage)
        with closing(sqlite3.connect(storage/'factory.sqlite3')) as con:
            self.assertNotIn('project_kind',[r[1] for r in con.execute('PRAGMA table_info(projects)')])
            self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0],1)
            self.assertIsNone(con.execute("SELECT name FROM sqlite_master WHERE name='temporary_change'").fetchone())
        Database(storage)
