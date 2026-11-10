import time,unittest
from fastapi.testclient import TestClient
from tests import test_api

class CookieSessionsTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def login(self,client):return client.post('/api/v1/auth/login',json={'username':'colleague','password':'Example-password-123'})
    def user(self):return self.request('POST','/users',{'username':'colleague','password':'Example-password-123'},'a',201)

    def test_cookie_attributes_restore_logout_no_token_in_json(self):
        self.user()
        with TestClient(self.app,headers={'X-Requested-With':'ManualFactory'}) as c:
            response=self.login(c);self.assertEqual(response.status_code,200,response.text)
            self.assertNotIn('token',response.json());header=response.headers['set-cookie']
            self.assertIn('HttpOnly',header);self.assertIn('SameSite=strict',header);self.assertIn('Max-Age=28800',header);self.assertIn('Path=/api/v1',header);self.assertNotIn('Domain=',header)
            self.assertEqual(c.get('/api/v1/me').json()['username'],'colleague')
            token=c.cookies.get('manual_factory_session')
            self.assertEqual(c.get('/api/v1/me').headers['cache-control'],'no-store')
            self.assertEqual(c.post('/api/v1/auth/logout').status_code,200)
            self.assertIsNone(c.cookies.get('manual_factory_session'))
            self.assertEqual(c.get('/api/v1/me').status_code,401)
            self.assertEqual(c.get('/api/v1/me',headers={'Authorization':'Bearer '+token}).status_code,401)
            self.assertEqual(c.post('/api/v1/auth/logout').status_code,200)

    def test_cross_site_login_and_mutation_are_rejected(self):
        self.user()
        with TestClient(self.app) as c:
            self.assertEqual(self.login(c).status_code,403)
            self.assertEqual(c.post('/api/v1/auth/login',headers={'Origin':'https://evil.test'},json={'username':'colleague','password':'Example-password-123'}).status_code,403)
            self.assertEqual(c.post('/api/v1/auth/login',headers={'Origin':'http://testserver'},json={'username':'colleague','password':'Example-password-123'}).status_code,200)
            self.assertEqual(c.post('/api/v1/auth/logout',headers={'X-Requested-With':'ManualFactory','Origin':'https://evil.test'}).status_code,403)
            self.assertEqual(c.post('/api/v1/auth/logout').status_code,403)
            self.assertEqual(c.get('/api/v1/me').status_code,200)
            self.assertEqual(c.post('/api/v1/auth/logout',headers={'X-Requested-With':'ManualFactory','Sec-Fetch-Site':'cross-site'}).status_code,403)

    def test_expiry_disable_password_reset_and_https(self):
        user=self.user()
        with TestClient(self.app,base_url='https://testserver',headers={'X-Requested-With':'ManualFactory'}) as c:
            response=self.login(c);self.assertIn('Secure',response.headers['set-cookie']);self.assertEqual(c.get('/api/v1/me').status_code,200)
            self.request('PUT','/users/'+user['id']+'/password',{'password':'Changed-password-123'},'a')
            self.assertEqual(c.get('/api/v1/me').status_code,401);self.assertIsNone(c.cookies.get('manual_factory_session'))
        with TestClient(self.app,headers={'X-Requested-With':'ManualFactory'}) as c:
            c.post('/api/v1/auth/login',json={'username':'colleague','password':'Changed-password-123'})
            with self.service.db.transaction() as con:con.execute('UPDATE user_sessions SET expires=? WHERE user_id=?',(time.time()-1,user['id']))
            self.assertEqual(c.get('/api/v1/me').status_code,401)
            c.post('/api/v1/auth/login',json={'username':'colleague','password':'Changed-password-123'})
            current=next(u for u in self.request('GET','/users',account='a') if u['id']==user['id'])
            self.request('PUT','/users/'+user['id'],{'expected_version':current['version'],'role':'editor','active':False},'a')
            self.assertEqual(c.get('/api/v1/me').status_code,401)
