import hashlib
import unittest
from tests import test_users
from manual_factory.errors import FactoryError

class SystemAdminTests(unittest.TestCase):
    setUp=test_users.UserTests.setUp
    tearDown=test_users.UserTests.tearDown
    request=test_users.UserTests.request
    call=test_users.UserTests.call
    def test_protected_system_account_initialization_and_password_login(self):
        user=next(u for u in self.request('GET','/users',account='a') if u['username']=='systemuser')
        self.assertTrue(user['protected']);self.assertEqual(user['role'],'admin')
        self.service.users.bootstrap_system('Synthetic-root-password-123')
        login=self.client.post('/api/v1/auth/login',json={'username':'systemuser','password':'Synthetic-root-password-123'})
        self.assertEqual(login.status_code,200,login.text)
        result={**login.json(),'token':login.cookies.get('manual_factory_session')};self.assertTrue(result['actor']['protected'])
        self.assertIn(self.pid,[p['id'] for p in self.call(result['token'],'/projects')])
        for account in ('a','b'):
            self.request('PUT','/users/'+user['id'],{'expected_version':2,'role':'viewer','active':False},account,403)
            self.request('PUT','/users/'+user['id']+'/password',{'password':'New-password-123'},account,403)
            self.request('GET','/users/'+user['id']+'/deletion-preview',account=account,status=403)
            self.request('POST','/users/'+user['id']+'/delete',{'confirmation':'删除用户 systemuser','plan_token':'0'*64},account,403)
        self.call(result['token'],'/me/password','PUT',{'current_password':'Synthetic-root-password-123','password':'New-password-123'},status=403)
        self.request('POST','/users',{'username':'SYSTEMUSER','password':'New-password-123'},'a',403)
        self.assertFalse(self.service.users.bootstrap_system('Synthetic-root-password-123')['initialized'])
        with self.assertRaises(FactoryError):self.service.users.bootstrap_system('Different-password-123')
        from manual_factory.users import Users
        self.service.users=Users(self.service)
        self.call(result['token'],'/me')

    def test_startup_credentials_are_not_authentication(self):
        from unittest.mock import patch
        from manual_factory.settings import Settings
        with patch.dict('os.environ', {'MF_ACCOUNTS':'[]'}):
            self.assertEqual(Settings.from_env().accounts, ())
        with self.service.db.transaction() as con:
            con.execute('DELETE FROM user_sessions WHERE digest=?',(hashlib.sha256(('a'*32).encode()).hexdigest(),))
        self.request('GET','/me',account='a',status=401)
        self.request('GET','/users',account='a',status=401)
