import unittest
from unittest.mock import patch
from manual_factory.errors import FactoryError
from manual_factory.material_library import MaterialLibrary
from manual_factory.material_management import MaterialManagement
from manual_factory.material_worker import MaterialWorker
from tests import test_api as fixtures, test_material_ingestion as ingestion


class MaterialManagementTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    upload=ingestion.MaterialIngestionTests.upload
    drain=ingestion.MaterialIngestionTests.drain
    docx=ingestion.MaterialIngestionTests.docx

    def plan(self,mid):return self.request('GET','/materials/'+mid+'/deletion-preview')
    def remove(self,mid,plan):return self.request('DELETE','/materials/'+mid,dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']))

    def test_catalog_filters_and_private_scope(self):
        a=self.upload(b'hello','alpha.txt');b=self.upload(b'# Heading','guide.md');self.drain()
        r=self.request('GET','/materials/catalog?file_type=txt&query=alpha&state=succeeded')
        self.assertEqual(r['total'],1);self.assertEqual(r['items'][0]['id'],a['material_id']);self.assertTrue(r['can_write'])
        self.assertEqual(self.request('GET','/materials/catalog',account='c')['total'],0)
        self.assertEqual(self.request('GET','/materials/catalog?query=%25')['total'],0)
        self.assertEqual(len(self.request('GET','/materials/catalog?limit=1')['items']),1)

    def test_rename_version_history_and_stale_confirmation(self):
        a=self.upload();self.drain();mid=a['material_id'];detail=self.request('GET','/materials/'+mid)
        plan=self.plan(mid)
        r=self.request('PUT','/materials/'+mid+'/name',dict(name='资料说明',expected_name=detail['name']))
        self.assertEqual(r['name'],'资料说明');self.assertEqual(r['versions'][0]['filename'],'notes.md')
        self.request('PUT','/materials/'+mid+'/name',dict(name='重复',expected_name=detail['name']),status=409)
        self.request('DELETE','/materials/'+mid,dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']),status=409)

    def test_confirmed_deletion_hides_immediately_and_cleans_later(self):
        a=self.upload(self.docx(),'guide.docx');self.drain();mid=a['material_id'];library=MaterialLibrary(self.service)
        with self.service.db.read() as con:version=library.version(con,self.alice,a['version_id'])
        original=library.path(version['storage_key']);plan=self.plan(mid)
        self.request('DELETE','/materials/'+mid,dict(confirmation='wrong',plan_token=plan['plan_token']),status=400)
        self.remove(mid,plan)
        self.request('GET','/materials/'+mid,status=404)
        self.request('GET','/materials/versions/'+a['version_id']+'/original',status=404)
        self.assertEqual(self.request('GET','/materials/catalog')['total'],0)
        MaterialManagement(self.service).cleanup();self.assertFalse(original.exists())
        with self.service.db.read() as con:
            self.assertEqual(con.execute('SELECT count(*) FROM material_blocks').fetchone()[0],0)
            self.assertEqual(con.execute('SELECT pending FROM material_deletions').fetchone()[0],0)

    def test_copy_requires_consent_is_independent_and_keeps_private_original_private(self):
        a=self.upload(b'private source','manual.txt');self.drain();mid=a['material_id']
        p=self.request('POST','/material-projects',dict(name='运营 项目'),status=201)
        values=dict(version_id=a['version_id'],project_id=p['id'],confirmation='wrong')
        self.request('POST','/materials/'+mid+'/copy-to-project',values,status=400)
        values['confirmation']='复制到项目运营项目'
        copied=self.request('POST','/materials/'+mid+'/copy-to-project',values,status=202);self.drain()
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.bob.id],action='add',access='read'),account='a')
        self.request('GET','/materials/versions/'+a['version_id']+'/original',account='c',status=404)
        self.request('GET','/materials/versions/'+copied['version_id']+'/parse',account='c')
        plan=self.plan(mid);self.assertEqual(plan['copy_count'],1);self.remove(mid,plan)
        MaterialManagement(self.service).cleanup()
        data,_,_=MaterialLibrary(self.service).original(self.bob,copied['version_id'])
        self.assertEqual(data,b'private source')

    def test_references_retain_files_and_cleanup_retries_failures(self):
        a=self.upload(b'hello','manual.txt');self.drain();mid=a['material_id']
        p=self.request('POST','/material-projects',dict(name='项目'),status=201)
        with self.service.db.transaction() as con:
            con.execute('INSERT INTO project_materials VALUES(?,?,?,?,?)',(p['id'],a['version_id'],a['job_id'],self.alice.id,'now'))
        manager=MaterialManagement(self.service);self.assertEqual(self.plan(mid)['references']['project_materials'],1)
        self.remove(mid,self.plan(mid));manager.cleanup()
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT pending FROM material_deletions').fetchone()[0],1)
        with self.service.db.transaction() as con:con.execute('DELETE FROM project_materials')
        with patch('pathlib.Path.unlink',side_effect=PermissionError('fixture lock')):manager.cleanup()
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT pending FROM material_deletions').fetchone()[0],1)
        manager.cleanup()
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT pending FROM material_deletions').fetchone()[0],0)

    def test_read_members_cannot_manage_and_deletion_cancels_publication(self):
        p=self.request('POST','/material-projects',dict(name='项目'),status=201)
        a=self.upload(project_id=p['id']);mid=a['material_id'];worker=MaterialWorker(self.service);job=worker.claim()
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.bob.id],action='add',access='read'),account='a')
        self.assertFalse(self.request('GET','/materials/catalog?project_id='+p['id'],account='c')['can_write'])
        self.request('GET','/materials/'+mid+'/deletion-preview',account='c',status=403)
        self.remove(mid,self.plan(mid))
        with self.assertRaises(FactoryError):worker.parse_job(job)

    def test_diagnostic_locations_and_outline_have_source_positions(self):
        a=self.upload(self.docx(),'guide.docx');self.drain()
        r=self.request('GET','/materials/versions/'+a['version_id']+'/parse')
        self.assertEqual(r['outline'][0]['position'],0)
        self.assertTrue(any(d['code']=='LIST_NUMBERING_NOT_RECONSTRUCTED' and d['position'] is not None for d in r['diagnostic_locations']))

    def test_shared_zip_survives_until_all_imported_materials_are_deleted(self):
        archive=ingestion.MaterialIngestionTests.archive(self,[('one.txt',b'one'),('two.txt',b'two')])
        batch=self.upload(archive,'source.zip');self.drain();manager=MaterialManagement(self.service)
        with self.service.db.read() as con:
            source=con.execute('SELECT source_key FROM material_batches WHERE id=?',(batch['id'],)).fetchone()[0]
            mids=[r[0] for r in con.execute('SELECT v.material_id FROM material_entries e JOIN material_versions v ON v.id=e.version_id WHERE e.batch_id=?',(batch['id'],))]
        path=MaterialLibrary(self.service).path(source)
        self.remove(mids[0],self.plan(mids[0]));manager.cleanup();self.assertTrue(path.exists())
        self.remove(mids[1],self.plan(mids[1]));manager.cleanup();self.assertFalse(path.exists())
        entries=self.request('GET','/materials/batches/'+batch['id'])['entries']
        self.assertTrue(all(e['state']=='deleted' for e in entries))

    def test_project_delete_cancels_materials_without_removing_personal_files(self):
        p=self.request('POST','/material-projects',dict(name='项目'),status=201)
        a=self.upload(project_id=p['id']);job=MaterialWorker(self.service).claim()
        personal=self.upload(b'private','private.txt')
        library=MaterialLibrary(self.service)
        with self.service.db.read() as con:key=library.version(con,self.alice,a['version_id'])['storage_key']
        plan=self.request('GET','/projects/'+p['id']+'/deletion-preview')
        self.assertEqual(plan['counts']['materials'],1)
        result=self.request('POST','/projects/'+p['id']+'/delete',dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']))
        self.assertTrue(result['cleanup_pending'])
        MaterialManagement(self.service).cleanup();self.assertFalse(library.path(key).exists())
        with self.assertRaises(FactoryError):MaterialWorker(self.service).parse_job(job)
        self.request('GET','/materials/versions/'+personal['version_id']+'/parse')

    def test_project_delete_cleans_zip_before_any_file_was_imported(self):
        p=self.request('POST','/material-projects',dict(name='项目'),status=201)
        archive=ingestion.MaterialIngestionTests.archive(self,[('one.txt',b'one')])
        batch=self.upload(archive,'queued.zip',project_id=p['id'])
        with self.service.db.read() as con:key=con.execute('SELECT source_key FROM material_batches WHERE id=?',(batch['id'],)).fetchone()[0]
        plan=self.request('GET','/projects/'+p['id']+'/deletion-preview')
        result=self.request('POST','/projects/'+p['id']+'/delete',dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']))
        self.assertTrue(result['cleanup_pending']);MaterialManagement(self.service).cleanup()
        self.assertFalse(MaterialLibrary(self.service).path(key).exists())
