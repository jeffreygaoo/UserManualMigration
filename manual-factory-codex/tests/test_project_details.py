import unittest
from tests import test_api
from manual_factory.settings import Principal

class ProjectDetailsTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    enqueue=test_api.ApiTests.enqueue
    def rename(self,name,version=1,account='b',status=200):
        return self.request('PUT',self.base+'/name',{'name':name,'expected_revision':version},account,status)

    def test_creator_and_rename_preserve_identity_and_frozen_snapshot(self):
        self.assertEqual(self.request('GET',self.base)['creator_name'],'alice')
        job=self.enqueue(['zip'])
        before=self.request('GET',self.base+'/docs/'+self.doc['id'])
        result=self.rename('  New project name  ')
        self.assertEqual(result['name'],'New project name');self.assertEqual(result['config']['name'],result['name'])
        self.assertEqual(result['id'],self.pid);self.assertEqual(result['owner'],'alice');self.assertEqual(result['edit_version'],2)
        after=self.request('GET',self.base+'/docs/'+self.doc['id']);self.assertEqual(before['final_content'],after['final_content']);self.assertEqual(before['draft_content'],after['draft_content'])
        with self.service.db.read() as con:
            import json
            frozen=json.loads(con.execute('SELECT config FROM revisions WHERE id=?',(job['revision_id'],)).fetchone()[0]);self.assertEqual(frozen['name'],'Project A')
        self.assertEqual(next(p for p in self.request('GET','/projects',account='a') if p['id']==self.pid)['creator_name'],'alice')
        self.rename('Conflict',1,status=409);self.rename('   ',2,status=422);self.rename('x'*201,2,status=422)
        self.assertEqual(self.request('GET',self.base)['name'],'New project name')

    def test_access_archive_and_deletion_plan_invalidation(self):
        self.rename('Denied',account='c',status=404)
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},'a')
        self.rename('Denied',account='d',status=403)
        plan=self.request('GET',self.base+'/deletion-preview')
        self.rename('淮矿 测试')
        self.request('POST',self.base+'/delete',{k:plan[k] for k in ('confirmation','plan_token')},status=400)
        plan=self.request('GET',self.base+'/deletion-preview');self.assertEqual(plan['confirmation'],'删除项目淮矿测试')
        self.request('POST',self.base+'/members',{'actor_id':'bob','access':'write'},'a')
        self.rename('Member edit',2,account='c')
        self.request('PUT',self.base+'/archive',{'expected_revision':3,'archived':True})
        self.rename('Archived',4,status=400)

    def test_creator_retained_after_account_retirement_and_legacy_fallback(self):
        with self.service.db.transaction() as con:
            con.execute("UPDATE users SET active=0,deleted_at='retired' WHERE id='alice'")
        self.assertEqual(self.request('GET',self.base,account='a')['creator_name'],'alice')
        with self.service.db.transaction() as con:con.execute("UPDATE projects SET owner='historical-owner' WHERE id=?",(self.pid,))
        self.assertEqual(self.request('GET',self.base,account='a')['creator_name'],'historical-owner')
