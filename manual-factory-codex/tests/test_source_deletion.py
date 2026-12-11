import unittest
from unittest.mock import patch
from tests import test_api as fixtures
from manual_factory.source_deletion import SourceDeletion
from manual_factory.project_deletion import ProjectDeletion
from manual_factory.errors import FactoryError


class SourceDeletionTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def unused(self):
        (self.source/'docs/unused.md').write_text('# Unused source\n',encoding='utf8')
        return self.request('POST','/sources/import/local',{'display_name':'Unused 手册','directory':str(self.source)},'a',201)['baseline_id']

    def preview(self,bid):
        return self.request('GET','/baselines/'+bid+'/deletion-preview',account='a')

    def remove(self,bid,plan=None,status=200):
        plan=plan or self.preview(bid)
        return self.request('DELETE','/baselines/'+bid,{k:plan[k] for k in ('confirmation','plan_token')},'a',status)

    def test_used_and_archived_block_deletion_even_for_other_owner(self):
        plan=self.preview(self.baseline)
        self.assertFalse(plan['can_delete']);self.assertEqual(plan['projects'][0]['id'],self.pid)
        self.remove(self.baseline,plan,409)
        with self.service.db.transaction() as con:con.execute("UPDATE projects SET status='archived' WHERE id=?",(self.pid,))
        self.remove(self.baseline,plan,409)
        self.assertTrue((self.settings.storage/'baseline'/self.baseline).exists())

    def test_confirmation_role_cleanup_and_reimport(self):
        bid=self.unused();route='/baselines/'+bid
        for account in ('b','c','d'):
            self.request('GET',route+'/deletion-preview',account=account,status=403)
            self.request('DELETE',route,{'confirmation':'x','plan_token':'a'*64},account,status=403)
        plan=self.preview(bid);self.assertNotIn(' ',plan['confirmation'])
        self.remove(bid,dict(plan,confirmation='wrong'),400)
        self.remove(bid,dict(plan,plan_token='0'*64),409)
        self.assertEqual(self.remove(bid,plan),{'deleted':True,'cleanup_pending':False})
        self.request('GET',route,account='a',status=404)
        self.request('GET',route+'/summary',account='a',status=404)
        self.assertNotIn(bid,[b['id'] for b in self.request('GET','/baselines')])
        self.assertNotIn('Unused 手册',[s['name'] for s in self.request('GET','/sources',account='a')])
        self.assertFalse((self.settings.storage/'baseline'/bid).exists())
        self.assertTrue((self.source/'docs/unused.md').exists())
        self.assertEqual(self.request('GET',self.base)['baseline_id'],self.baseline)
        self.request('POST','/projects',{'name':'stale','baseline_id':bid},status=404)
        self.remove(bid,plan,404)
        imported=self.request('POST','/sources/import/local',{'display_name':'Unused 手册','directory':str(self.source)},'a',201)
        self.assertEqual(imported['baseline_id'],bid)
        self.remove(bid,plan,409)  # Old confirmation cannot delete a new registration.
        self.request('POST','/projects',{'name':'New','baseline_id':bid},status=201)

    def test_project_created_after_preview_blocks_delete(self):
        bid=self.unused();plan=self.preview(bid)
        self.request('POST','/projects',{'name':'New reference','baseline_id':bid},status=201)
        self.remove(bid,plan,409)

    def test_deleted_project_does_not_block_and_historical_fk_remains(self):
        plan=ProjectDeletion(self.service).preview(self.admin,self.pid)
        ProjectDeletion(self.service).delete(self.admin,self.pid,plan['confirmation'],plan['plan_token'])
        self.remove(self.baseline)
        with self.service.db.read() as con:
            self.assertEqual(con.execute('PRAGMA foreign_key_check').fetchall(),[])
            self.assertEqual(con.execute('SELECT baseline_id FROM projects WHERE id=?',(self.pid,)).fetchone()[0],self.baseline)

    def test_failed_cleanup_is_durable_and_worker_retry_is_safe(self):
        bid=self.unused();plan=self.preview(bid)
        with patch('manual_factory.source_deletion.shutil.rmtree',side_effect=OSError('locked')):
            self.assertTrue(self.remove(bid,plan)['cleanup_pending'])
        self.request('GET','/baselines/'+bid,account='a',status=404)
        self.request('POST','/sources/import/local',{'display_name':'Retry','directory':str(self.source)},'a',409)
        SourceDeletion(self.service).cleanup_pending()
        self.assertFalse((self.settings.storage/'baseline'/bid).exists())
        self.assertTrue((self.settings.storage/'baseline'/self.baseline).exists())

    def test_deleted_during_project_preparation_cannot_create_reference(self):
        bid=self.unused();plan=self.preview(bid)
        from manual_factory.overlay import merge
        def delete_before_insert(*args,**kwargs):
            result=merge(*args,**kwargs);self.remove(bid,plan);return result
        with patch('manual_factory.service.merge',side_effect=delete_before_insert):
            self.request('POST','/projects',{'name':'Race','baseline_id':bid},status=404)

    def test_snapshot_disappearing_during_creation_returns_structured_error(self):
        with patch('manual_factory.service.read_snapshot',side_effect=FileNotFoundError):
            result=self.request('POST','/projects',{'name':'Race','baseline_id':self.baseline},status=400)
        self.assertEqual(result['error']['code'],'SOURCE_CHANGED')

    def test_linked_snapshot_is_not_followed(self):
        bid=self.unused();plan=self.preview(bid)
        with patch('manual_factory.source_deletion.safe_directory',side_effect=FactoryError('SYMLINK','linked')):
            self.assertTrue(self.remove(bid,plan)['cleanup_pending'])
        self.assertTrue((self.source/'docs/unused.md').exists())
        SourceDeletion(self.service).cleanup_pending()

    def test_entry_page_always_refreshes_despite_matching_static_metadata(self):
        # A backend-only checkout may not have a prebuilt frontend.
        if not any(getattr(route, 'name', None) == 'workbench' for route in self.app.routes):
            from fastapi.staticfiles import StaticFiles
            frontend = self.root / 'frontend-fixture'
            frontend.mkdir()
            (frontend / 'index.html').write_text('<!doctype html><title>Workbench</title>', encoding='utf-8')
            self.app.mount('/', StaticFiles(directory=frontend, html=True), name='workbench')
        for route in ('/','/index.html'):
            first=self.client.get(route)
            self.assertEqual(first.status_code,200)
            self.assertEqual(first.headers['cache-control'],'no-store')
            stale=self.client.get(route,headers={'If-None-Match':first.headers['etag'],'If-Modified-Since':first.headers['last-modified']})
            self.assertEqual(stale.status_code,200)
            self.assertEqual(stale.content,first.content)
            head=self.client.head(route,headers={'If-None-Match':first.headers['etag']})
            self.assertEqual(head.status_code,200)
            self.assertEqual(head.headers['cache-control'],'no-store')
