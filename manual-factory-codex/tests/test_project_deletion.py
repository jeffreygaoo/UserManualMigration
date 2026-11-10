import unittest
from unittest.mock import patch
from tests import test_api
from manual_factory.worker import Worker
from manual_factory.project_deletion import ProjectDeletion

class ProjectDeletionTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    enqueue=test_api.ApiTests.enqueue
    edit=test_api.ApiTests.edit

    def preview(self,account='b',status=200):
        return self.request('GET',self.base+'/deletion-preview',account=account,status=status)
    def delete(self,plan,account='b',status=200,**changes):
        body={k:plan[k] for k in ('confirmation','plan_token')};body.update(changes)
        return self.request('POST',self.base+'/delete',body,account,status)

    def test_confirmation_and_stale_plan(self):
        plan=self.preview();self.delete(plan,status=400,confirmation='wrong')
        self.assertTrue(self.request('GET',self.base))
        self.edit('Changed since preview');self.delete(plan,status=409)
        self.assertTrue(self.request('GET',self.base))

    def test_owner_admin_only_and_busy_project(self):
        self.preview('a');self.preview('c',404);self.preview('d',404)
        self.request('POST',self.base+'/members',{'actor_id':'bob','access':'write'},'a')
        self.preview('c',403)
        job=self.enqueue(['zip']);self.preview(status=409)
        plan={'confirmation':'删除项目 Project A','plan_token':'0'*64};self.delete(plan,status=409)
        Worker(self.settings).run_once();self.assertTrue(self.preview())

    def test_delete_content_deliveries_and_preserve_baseline_other_project(self):
        other=self.request('POST','/projects',{'name':'Other','baseline_id':self.baseline},status=201)
        self.edit('Project draft');job=self.enqueue(['zip'],2);Worker(self.settings).run_once()
        path=self.service.artifact(self.alice,job['id'],'zip');snapshot=self.settings.storage/'revisions'/job['revision_id']
        plan=self.preview();self.assertEqual(plan['delivery_count'],1);self.assertGreater(plan['bytes'],0)
        result=self.delete(plan);self.assertFalse(result['cleanup_pending']);self.assertFalse(path.exists());self.assertFalse(snapshot.exists())
        self.request('GET',self.base,status=404);self.request('GET',self.base+'/docs/'+self.doc['id'],status=404)
        self.request('GET','/exports/'+job['id']+'/artifacts/zip',status=404)
        self.request('POST','/exports/'+job['id']+'/retry',{},status=404)
        self.assertNotIn(self.pid,[p['id'] for p in self.request('GET','/projects','',account='a')])
        self.assertTrue(self.request('GET','/projects/'+other['id']))
        self.assertTrue(self.request('GET','/baselines/'+self.baseline))
        with self.service.db.read() as con:
            for table in ('overrides','assets','asset_overrides','variables','memberships','ai_drafts'):
                self.assertEqual(con.execute('SELECT count(*) FROM '+table+' WHERE project_id=?',(self.pid,)).fetchone()[0],0)
            self.assertEqual(con.execute("SELECT count(*) FROM audit_events WHERE project_id=? AND action='project.delete'",(self.pid,)).fetchone()[0],1)
        self.delete(plan,status=404)

    def test_locked_files_durable_retry_and_archive(self):
        job=self.enqueue(['zip']);Worker(self.settings).run_once();path=self.service.artifact(self.alice,job['id'],'zip')
        self.request('PUT',self.base+'/archive',{'expected_revision':1,'archived':True})
        plan=self.preview()
        with patch('manual_factory.project_deletion.shutil.rmtree',side_effect=PermissionError('busy')):
            self.assertTrue(self.delete(plan)['cleanup_pending'])
        self.assertTrue(path.exists());self.request('GET',self.base,status=404)
        Worker(self.settings).claim();self.assertFalse(path.exists())
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT paths FROM project_deletions WHERE project_id=?',(self.pid,)).fetchone()[0],'[]')
