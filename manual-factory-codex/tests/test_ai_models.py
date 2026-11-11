import unittest
from unittest.mock import patch
import httpx
from tests import test_api as fixtures
from tests.test_ai_writing import FAKE_KEY
from manual_factory.errors import FactoryError
from tests.shared_ai_support import DNS

class AIModelTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def allow(self):
        self.service.ai_shared.keys.persistent=False
        dns=patch('manual_factory.ai_network.socket.getaddrinfo',return_value=DNS);dns.start();self.addCleanup(dns.stop)
    def body(self,key=FAKE_KEY):return dict(provider='custom',base_url='https://allowed.test/v1',api_key=key)
    def transport(self,handler):
        original=httpx.Client
        return patch('manual_factory.ai_provider.ai_client',side_effect=lambda config,timeout:original(transport=httpx.MockTransport(handler),timeout=timeout,trust_env=False))

    def test_query_unsaved_key_is_read_only_and_normalizes_ids(self):
        self.allow()
        def handler(r):
            self.assertEqual(r.method,'GET');self.assertEqual(str(r.url),'https://allowed.test/v1/models');self.assertEqual(r.headers['authorization'],'Bearer '+FAKE_KEY)
            return httpx.Response(200,json={'data':[{'id':'model-b'},{'id':'model-a'},{'id':'model-a'},{'id':'display name'}, {'id':FAKE_KEY},{'id':'sk-secret-value'}]})
        with self.transport(handler):result=self.request('POST','/ai/connections/discover',self.body(),account='a')
        self.assertEqual(result,dict(models=['model-a','model-b'],skipped=3))
        self.assertFalse(self.request('GET','/ai/config')['configured'])

    def test_saved_key_reused_only_for_admin_and_same_endpoint(self):
        self.allow()
        item=self.request('POST','/ai/connections',dict(self.body(),name='Models',models=['model-a'],default_model='model-a'),account='a',status=201)
        probe=dict(self.body(''),connection_id=item['id'],expected_version=1)
        with self.transport(lambda r:httpx.Response(200,json={'data':[{'id':'model-a'}]})):
            self.assertEqual(self.request('POST','/ai/connections/discover',probe,account='a')['models'],['model-a'])
            self.request('POST','/ai/connections/discover',probe,account='c',status=403)
            self.request('POST','/ai/connections/discover',dict(probe,base_url='https://allowed.test/other'),account='a',status=400)
        self.assertEqual(self.request('GET','/ai/connections',account='a')['services'][0]['default_model'],'model-a')

    def test_roles_and_unsafe_address_block_before_network(self):
        self.allow()
        for account in ('b','c','d'):
            self.request('POST','/ai/connections/discover',self.body(),account=account,status=403)
        with patch('manual_factory.ai_provider.list_models') as query:
            self.request('POST','/ai/connections/discover',dict(self.body(),base_url='https://127.0.0.1/v1'),account='a',status=400)
            query.assert_not_called()

    def test_errors_limits_and_redirects_never_expose_upstream(self):
        self.allow()
        for status,code in ((401,'AI_AUTH'),(429,'AI_RATE_LIMIT'),(404,'AI_MODELS_UNAVAILABLE'),(302,'AI_PROVIDER_ERROR')):
            with self.transport(lambda r:httpx.Response(status,text=FAKE_KEY,headers={'location':'https://other.test/models'})):
                result=self.request('POST','/ai/connections/discover',self.body(),account='a',status=400)
            self.assertEqual(result['error']['code'],code);self.assertNotIn(FAKE_KEY,str(result))
        for content,code in ((b'x'*1048577,'AI_MODELS_LIMIT'),(b'not-json','AI_MODELS_INVALID'),(b'{}','AI_MODELS_INVALID')):
            with self.transport(lambda r:httpx.Response(200,content=content)):
                result=self.request('POST','/ai/connections/discover',self.body(),account='a',status=400)
            self.assertEqual(result['error']['code'],code)

    def test_timeout_and_busy_release_discovery_guard(self):
        self.allow()
        def timeout(r):raise httpx.ReadTimeout('private '+FAKE_KEY)
        with self.transport(timeout):
            self.assertEqual(self.request('POST','/ai/connections/discover',self.body(),account='a',status=400)['error']['code'],'AI_TIMEOUT')
        self.assertNotIn(self.admin.id,self.service.ai.active)
        self.service.ai.active.add(self.admin.id)
        self.assertEqual(self.request('POST','/ai/connections/discover',self.body(),account='a',status=400)['error']['code'],'AI_BUSY')
        self.service.ai.active.clear()

    def test_empty_list_and_model_count_limit(self):
        self.allow()
        with self.transport(lambda r:httpx.Response(200,json={'data':[]})):
            self.assertEqual(self.request('POST','/ai/connections/discover',self.body(),account='a')['models'],[])
        with self.transport(lambda r:httpx.Response(200,json={'data':[{'id':f'model-{i}'} for i in range(1001)]})):
            self.assertEqual(self.request('POST','/ai/connections/discover',self.body(),account='a',status=400)['error']['code'],'AI_MODELS_LIMIT')
