import unittest
from dataclasses import replace
from unittest.mock import patch
from tests import test_api as fixtures
from tests.test_ai_writing import FAKE_KEY
from manual_factory.service import Service
from manual_factory.errors import FactoryError

class AIServicesTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def test_legacy_policy_is_read_only_and_personal_key_not_published(self):
        self.service.ai.credentials.persistent=False
        self.service.ai.configure(self.alice,FAKE_KEY,'deepseek-flash')
        for account in ('b','c','d'):
            self.request('GET','/system/ai-services',account=account,status=403)
        self.request('GET','/system/ai-services',account='a')
        for method in ('PUT','DELETE'):
            r=self.request(method,'/system/ai-services',(dict(host='allowed.test',name='Old',expected_version=0) if method=='PUT' else dict(host='allowed.test',expected_version=0,confirmation='Old')),account='a',status=400)
            self.assertEqual(r['error']['code'],'AI_CONFIGURATION_MOVED')
        self.assertFalse(self.request('GET','/ai/config')['configured'])
        self.assertTrue(self.request('GET','/ai/config')['legacy_configured'])
        self.assertEqual(self.request('GET','/ai/connections')['services'],[])
        self.request('DELETE','/ai/config')
        self.assertFalse(self.request('GET','/ai/config')['legacy_configured'])

    def test_environment_override_is_durable_and_visible_to_other_instances(self):
        settings=replace(self.settings,ai_hosts=('allowed.test',))
        service=Service(settings);other=Service(settings)
        self.assertIn('allowed.test',other.ai.allowed_hosts)
        entry=service.ai_services.entries()[0]
        service.ai_services.save(self.admin,dict(host=entry['host'],name='Env service',enabled=False,expected_version=0))
        self.assertNotIn('allowed.test',other.ai.allowed_hosts)
        service.ai_services.delete(self.admin,dict(host='allowed.test',expected_version=1,confirmation='删除AI服务Envservice'))
        self.assertEqual(Service(settings).ai_services.entries(),[])
        restored=service.ai_services.save(self.admin,dict(host='ALLOWED.TEST',name='Again',enabled=True,expected_version=0))
        self.assertEqual(restored['host'],'allowed.test');self.assertIn('allowed.test',other.ai.allowed_hosts)
