import unittest
from tests import test_users

class UserActionTests(unittest.TestCase):
    setUp=test_users.UserTests.setUp
    tearDown=test_users.UserTests.tearDown
    request=test_users.UserTests.request
    create=test_users.UserTests.create
    login=test_users.UserTests.login
    call=test_users.UserTests.call

    def test_delete_requires_fresh_confirmation_preserves_projects_and_revokes_access(self):
        user=self.create();token=self.login()['token']
        project=self.call(token,'/projects','POST',{'name':'Owned project','baseline_id':self.baseline},status=201)
        self.request('POST',self.base+'/members',{'actor_id':user['id'],'access':'write'},'a')
        preview=self.request('GET','/users/'+user['id']+'/deletion-preview',account='a')
        self.assertEqual(preview['membership_count'],1);self.assertEqual(preview['owned_projects'][0]['id'],project['id'])
        endpoint='/users/'+user['id']+'/delete'
        body={key:preview[key] for key in ('confirmation','plan_token')}
        self.request('POST',endpoint,{**body,'confirmation':'delete'},'a',400)
        self.request('POST',endpoint,{**body,'plan_token':'0'*64},'a',409)
        self.request('POST',endpoint,body,'b',403)
        self.request('PUT','/users/'+user['id'],{'expected_version':1,'role':'viewer','active':True},'a')
        self.request('POST',endpoint,body,'a',409)
        preview=self.request('GET','/users/'+user['id']+'/deletion-preview',account='a')
        token=self.login()['token']
        self.call(token,'/me')
        self.request('POST',endpoint,{key:preview[key] for key in ('confirmation','plan_token')},'a')
        self.call(token,'/me',status=401);self.login(status=401)
        self.assertNotIn(user['id'],[u['id'] for u in self.request('GET','/users',account='a')])
        self.assertEqual(self.request('GET','/projects/'+project['id'],account='a')['owner'],user['id'])
        self.assertEqual(self.request('GET',self.base,account='a')['owner'],'alice')
        self.request('PUT','/users/'+user['id'],{'expected_version':3,'role':'editor','active':True},'a',404)
        self.request('PUT','/users/'+user['id']+'/password',{'password':'New-password-123'},'a',404)
        self.request('POST',endpoint,body,'a',404)
        self.request('POST','/users',{'username':'colleague','password':'New-password-123'},'a',409)
        with self.service.db.read() as con:
            row=con.execute('SELECT * FROM users WHERE id=?',(user['id'],)).fetchone()
            self.assertTrue(row['deleted_at']);self.assertIsNone(row['password_hash'])
            self.assertFalse(con.execute('SELECT 1 FROM memberships WHERE actor=?',(user['id'],)).fetchone())

    def test_delete_self_rejected_and_configured_identity_not_restored(self):
        self.request('GET','/users/admin/deletion-preview',account='a',status=400)
        preview=self.request('GET','/users/alice/deletion-preview',account='a')
        self.request('POST','/users/alice/delete',{key:preview[key] for key in ('confirmation','plan_token')},'a')
        from manual_factory.users import Users
        self.service.users=Users(self.service)
        self.request('GET','/me',account='b',status=401)
        self.assertEqual(self.request('GET',self.base,account='a')['owner'],'alice')

    def test_membership_batch_is_atomic_and_protects_owner(self):
        one=self.create('one');two=self.create('two')
        endpoint=self.base+'/members/batch'
        self.request('POST',endpoint,{'user_ids':[one['id'],'missing'],'action':'add'},'a',400)
        self.assertEqual(self.request('GET',self.base+'/members',account='a'),[])
        self.request('POST',endpoint,{'user_ids':[one['id'],two['id']],'action':'add','access':'write'},'b',403)
        self.request('POST',endpoint,{'user_ids':[one['id'],two['id']],'action':'add','access':'write'},'a')
        members=self.request('GET',self.base+'/members',account='a')
        self.assertEqual({m['actor'] for m in members},{one['id'],two['id']})
        self.request('POST',endpoint,{'user_ids':[one['id'],'alice'],'action':'remove'},'a',400)
        self.assertEqual(len(self.request('GET',self.base+'/members',account='a')),2)
        self.request('POST',endpoint,{'user_ids':[one['id'],'bob'],'action':'remove'},'a',409)
        self.assertEqual(len(self.request('GET',self.base+'/members',account='a')),2)
        self.request('POST',endpoint,{'user_ids':[one['id'],two['id']],'action':'remove'},'a')
        self.assertEqual(self.request('GET',self.base+'/members',account='a'),[])
        self.request('POST',endpoint,{'user_ids':[one['id'],one['id']],'action':'add'},'a',400)
