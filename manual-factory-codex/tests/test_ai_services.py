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

    def save(self,**kwargs):
        return self.request('PUT','/system/ai-services',dict(host='dev.bita-api.com',name='公司 模型',enabled=True,expected_version=0,**kwargs),'a')

    def test_admin_only_and_strict_host_validation(self):
        for account in ('b','c','d'):
            self.request('GET','/system/ai-services',account=account,status=403)
            self.request('PUT','/system/ai-services',dict(host='allowed.test',name='x'),account,403)
            self.request('DELETE','/system/ai-services',dict(host='allowed.test',expected_version=0,confirmation='x'),account,403)
        for host in ('*','https://dev.bita-api.com','dev.bita-api.com/v1','dev.bita-api.com:443','user@allowed.test','a..test'):
            self.request('PUT','/system/ai-services',dict(host=host,name='Invalid'),'a',400)

    def test_live_policy_configure_disable_reenable_delete(self):
        config=dict(api_key=FAKE_KEY,model='zkln',provider='custom',base_url='https://dev.bita-api.com/v1')
        self.request('PUT','/ai/config',config,status=400)
        entry=self.save();self.assertEqual(entry['version'],1)
        self.request('PUT','/ai/config',config)
        self.assertIn(entry['host'],self.request('GET','/ai/config')['custom_hosts'])
        with patch.object(self.service.ai,'_complete',return_value='OK') as complete:
            self.service.ai.generate(self.alice,'test',test=True);complete.assert_called_once()
        entry=self.request('PUT','/system/ai-services',dict(host=entry['host'],name=entry['name'],enabled=False,expected_version=1),'a')
        self.assertNotIn(entry['host'],self.request('GET','/ai/config')['custom_hosts'])
        with patch.object(self.service.ai,'_complete') as complete:
            with self.assertRaises(FactoryError):self.service.ai.generate(self.alice,'test',test=True)
            complete.assert_not_called()
        self.assertTrue(self.request('GET','/ai/config')['configured'])
        entry=self.request('PUT','/system/ai-services',dict(host=entry['host'],name=entry['name'],enabled=True,expected_version=2),'a')
        self.request('DELETE','/system/ai-services',dict(host=entry['host'],expected_version=3,confirmation='wrong'),'a',400)
        self.request('DELETE','/system/ai-services',dict(host=entry['host'],expected_version=2,confirmation='删除AI服务公司模型'),'a',409)
        self.request('DELETE','/system/ai-services',dict(host=entry['host'],expected_version=3,confirmation='删除AI服务公司模型'),'a')
        self.assertEqual(self.request('GET','/system/ai-services',account='a'),[])
        self.request('PUT','/ai/config',config,status=400)
        restored=self.save();self.assertEqual(restored['version'],5)
        self.request('DELETE','/system/ai-services',dict(host=entry['host'],expected_version=3,confirmation='删除AI服务公司模型'),'a',409)
        self.request('PUT','/ai/config',config)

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

    def test_stale_updates_and_keys_never_exposed_in_service_list(self):
        self.save()
        self.request('PUT','/system/ai-services',dict(host='dev.bita-api.com',name='Stale',expected_version=0),'a',409)
        self.request('PUT','/ai/config',dict(api_key=FAKE_KEY,model='zkln',provider='custom',base_url='https://dev.bita-api.com/v1'))
        self.assertNotIn(FAKE_KEY,str(self.request('GET','/system/ai-services',account='a')))

    def test_limit_applies_to_readding_deleted_hosts_but_allows_existing_edits(self):
        from manual_factory.database import now
        with self.service.db.transaction() as con:
            con.executemany('INSERT INTO ai_services VALUES(?,?,1,0,1,?)',[(f'host{i}.test',f'Item{i}',now()) for i in range(100)])
        self.request('PUT','/system/ai-services',dict(host='extra.test',name='Extra'),'a',400)
        self.request('PUT','/system/ai-services',dict(host='host1.test',name='Edited',expected_version=1),'a')
        self.request('DELETE','/system/ai-services',dict(host='host0.test',expected_version=1,confirmation='删除AI服务Item0'),'a')
        self.request('PUT','/system/ai-services',dict(host='extra.test',name='Extra'),'a')
        result=self.request('PUT','/system/ai-services',dict(host='host0.test',name='Restored'),'a',400)
        self.assertEqual(result['error']['code'],'AI_SERVICE_LIMIT')
