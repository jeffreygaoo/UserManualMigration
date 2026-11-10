import unittest,time
from tests import test_api

class UserTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def create(self,name='colleague',role='editor'):
        return self.request('POST','/users',{'username':name,'password':'Example-password-123','role':role},'a',201)
    def login(self,name='colleague',password='Example-password-123',status=200):
        result=self.client.post('/api/v1/auth/login',json={'username':name,'password':password});self.assertEqual(result.status_code,status,result.text);return {**result.json(),**({'token':result.cookies.get('manual_factory_session')} if result.status_code==200 else {})}
    def call(self,token,path,method='GET',body=None,status=200):
        result=self.client.request(method,'/api/v1'+path,json=body,headers={'Authorization':'Bearer '+token});self.assertEqual(result.status_code,status,result.text);return result.json()
    def test_login_project_isolation_members_and_disable(self):
        user=self.create();token=self.login()['token']
        self.assertEqual(self.call(token,'/projects'),[])
        self.call(token,self.base,status=404)
        self.request('POST',self.base+'/members',{'actor_id':user['id'],'access':'read'},'a')
        self.assertEqual(len(self.call(token,'/projects')),1)
        self.assertFalse(self.call(token,self.base)['can_write'])
        self.request('DELETE',self.base+'/members/'+user['id'],account='a')
        self.call(token,self.base,status=404)
        self.request('PUT','/users/'+user['id'],{'expected_version':1,'role':'editor','active':False},'a')
        self.call(token,'/me',status=401);self.login(status=401)
        self.assertEqual(self.request('GET',self.base)['owner'],'alice')
    def test_password_reset_change_and_logout_revoke_sessions(self):
        user=self.create();token=self.login()['token']
        self.call(token,'/me/password','PUT',{'current_password':'wrong','password':'New-password-123'},status=401)
        self.call(token,'/me/password','PUT',{'current_password':'Example-password-123','password':'New-password-123'})
        self.call(token,'/me',status=401)
        token=self.login(password='New-password-123')['token']
        self.request('PUT','/users/'+user['id']+'/password',{'password':'Reset-password-123'},'a')
        self.call(token,'/me',status=401)
        token=self.login(password='Reset-password-123')['token'];self.call(token,'/auth/logout','POST',{});self.call(token,'/me',status=401)
        with self.service.db.read() as con:
            hashed=con.execute('SELECT password_hash FROM users WHERE id=?',(user['id'],)).fetchone()[0]
            self.assertNotIn('Reset-password',hashed)
            self.assertEqual(con.execute('SELECT count(*) FROM user_sessions WHERE user_id=?',(user['id'],)).fetchone()[0],0)
    def test_admin_controls_conflicts_and_legacy_disable(self):
        self.request('GET','/users',account='b',status=403)
        self.request('POST','/users',{'username':'x','password':'Example-password-123'},'b',403)
        user=self.create()
        self.request('POST','/users',{'username':'COLLEAGUE','password':'Example-password-123'},'a',409)
        self.request('PUT','/users/admin',{'expected_version':1,'role':'editor','active':True},'a',400)
        self.request('PUT','/users/'+user['id'],{'expected_version':99,'role':'editor','active':True},'a',409)
        self.request('PUT','/users/alice',{'expected_version':1,'role':'editor','active':False},'a')
        from manual_factory.users import Users
        self.service.users=Users(self.service)  # Restart must not re-enable configured accounts.
        self.request('GET','/me',account='b',status=401)
        self.assertIn(self.pid,[p['id'] for p in self.request('GET','/projects',account='a')])
    def test_rate_limit_and_session_expiry(self):
        self.create()
        for _ in range(5):self.login(password='Wrong-password',status=401)
        self.login(status=429)
        with self.service.db.transaction() as con:con.execute('DELETE FROM login_attempts')
        token=self.login()['token']
        with self.service.db.transaction() as con:con.execute('UPDATE user_sessions SET expires=?',(time.time()-1,))
        self.call(token,'/me',status=401)

    def test_role_change_rechecks_permissions_and_revokes_previous_session(self):
        user=self.create();token=self.login()['token']
        project=self.call(token,'/projects','POST',{'name':'Owned','baseline_id':self.baseline},status=201)
        self.assertTrue(project['can_write'])
        self.request('PUT','/users/'+user['id'],{'expected_version':1,'role':'viewer','active':True},'a')
        self.call(token,'/me',status=401)
        new=self.login();self.assertEqual(new['actor']['role'],'viewer')
        self.assertFalse(self.call(new['token'],'/projects/'+project['id'])['can_write'])
