import json,socket,unittest
from unittest.mock import patch
import httpx
from tests import test_api as fixtures
from tests.shared_ai_support import KEY,DNS
from manual_factory.ai_network import validate_url,PinnedBackend
from manual_factory.errors import FactoryError

class SharedAITests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    def create(self,**extra):
        self.service.ai_shared.keys.persistent=False
        body={**dict(name='Company service',provider='custom',base_url='https://models.example.test:8443/v1',api_key=KEY,models=['model-a','model-b'],default_model='model-a',enabled=True),**extra}
        with patch('manual_factory.ai_network.socket.getaddrinfo',return_value=DNS):return self.request('POST','/ai/connections',body,account='a',status=201)
    def generate(self,service,**extra):
        return self.request('POST',self.base+'/ai/generate',dict(connection_id=service['id'],model='model-a',expected_revision=1,mode='new',prompt='说明技术概念',**extra))
    def test_shared_visibility_permissions_and_legacy_not_automatically_published(self):
        self.service.ai.credentials.persistent=False;self.service.ai.configure(self.alice,KEY,'deepseek-flash')
        self.assertFalse(self.request('GET','/ai/config')['configured'])
        s=self.create();catalog=self.request('GET','/ai/connections')
        self.assertEqual(len(catalog['services']),1);self.assertNotIn(KEY,json.dumps(catalog));self.assertNotIn('key_ref',json.dumps(catalog))
        self.request('POST','/ai/connections',dict(name='Denied',models=['x'],default_model='x'),status=403)
        self.request('GET','/ai/calls',status=403)
        self.request('PUT','/ai/config',dict(api_key=KEY),status=400)
        self.request('PUT','/ai/connections/'+s['id']+'/availability',dict(expected_version=1,enabled=False),account='a')
        self.assertEqual(self.request('GET','/ai/connections')['services'],[])
    def test_user_project_preference_does_not_change_shared_project(self):
        s=self.create()
        self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-b'))
        self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-a'),account='a')
        self.assertEqual(self.request('GET',self.base+'/ai/preference')['model'],'model-b')
        self.assertEqual(self.request('GET',self.base+'/ai/preference',account='a')['model'],'model-a')
        self.request('GET',self.base+'/ai/preference',account='c',status=404)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-a'),status=409)
    def test_generation_snapshot_audit_usage_and_no_article_write(self):
        s=self.create()
        def complete(config,messages,max_tokens):config['_usage']({'prompt_tokens':12,'completion_tokens':20});return '# 技术说明\n\n正文。'
        with patch.object(self.service.ai,'_complete',side_effect=complete):result=self.generate(s)
        self.assertEqual(result['service_name'],s['name']);self.assertEqual(result['connection_id'],s['id'])
        records=self.request('GET','/ai/calls',account='a');self.assertEqual(records[0]['input_tokens'],12);self.assertEqual(records[0]['output_tokens'],20);self.assertEqual(records[0]['outcome'],'succeeded')
        self.assertNotIn(KEY,json.dumps(records));self.assertNotIn('说明技术概念',json.dumps(records));self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT COUNT(*) FROM ai_leases').fetchone()[0],0)
    def test_limits_are_shared_across_service_instances_and_expired_calls_recovered(self):
        from manual_factory.ai_connections import AIConnections
        import time
        s=self.create();other=AIConnections(self.service);other.keys=self.service.ai_shared.keys
        values=dict(connection_id=s['id'],model='model-a',mode='new')
        def nested(config):
            with self.assertRaises(FactoryError) as error:other.execute(self.alice,self.pid,values,lambda _:None)
            self.assertEqual(error.exception.code,'AI_BUSY')
        pid=self.base.rsplit('/',1)[-1];self.pid=pid
        self.service.ai_shared.execute(self.alice,pid,values,nested)
        for _ in range(9):self.service.ai_shared.execute(self.alice,pid,values,lambda _:None)
        with self.assertRaises(FactoryError) as error:other.execute(self.alice,pid,values,lambda _:None)
        self.assertEqual(error.exception.code,'AI_RATE_LIMIT')
        with self.service.db.transaction() as con:
            con.execute('UPDATE ai_call_records SET started=?',(time.time()-1000,))
            con.execute("UPDATE ai_call_records SET outcome='running' WHERE id=(SELECT id FROM ai_call_records LIMIT 1)")
            call=con.execute('SELECT id FROM ai_call_records LIMIT 1').fetchone()[0]
            con.execute('INSERT INTO ai_leases VALUES(?,?,?,?,?)',(call,self.alice.id,s['id'],0,time.time()-1))
        other.execute(self.alice,pid,values,lambda _:None)
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT error_code FROM ai_call_records WHERE id=?',(call,)).fetchone()[0],'AI_INTERRUPTED')

    def test_failure_cleanup_and_no_automatic_fallback(self):
        s=self.create()
        with patch.object(self.service.ai,'_complete',side_effect=FactoryError('AI_AUTH','rejected')) as call:
            r=self.request('POST',self.base+'/ai/generate',dict(connection_id=s['id'],model='model-a',expected_revision=1,mode='new',prompt='介绍'),status=400)
        self.assertEqual(r['error']['code'],'AI_AUTH');self.assertEqual(call.call_count,1)
        self.assertEqual(self.request('GET','/ai/calls',account='a')[0]['error_code'],'AI_AUTH')
    def test_model_removal_key_reuse_and_address_change_requires_new_key(self):
        s=self.create();self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-b'))
        body=dict(name=s['name'],provider=s['provider'],base_url=s['base_url'],models=['model-a'],default_model='model-a',enabled=True,expected_version=1)
        with patch('manual_factory.ai_network.socket.getaddrinfo',return_value=DNS):
            self.request('PUT','/ai/connections/'+s['id'],body,account='a',status=400)
            body['models']=['model-a','model-b'];updated=self.request('PUT','/ai/connections/'+s['id'],body,account='a');self.assertEqual(updated['version'],2)
            body.update(expected_version=2,base_url='https://other.example.test/v1');self.request('PUT','/ai/connections/'+s['id'],body,account='a',status=400)
    def test_retired_user_preference_does_not_block_model_removal(self):
        s=self.create();self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-b'))
        with self.service.db.transaction() as con:con.execute("UPDATE users SET active=0,deleted_at='retired' WHERE id=?",(self.alice.id,))
        body=dict(name=s['name'],provider=s['provider'],base_url=s['base_url'],models=['model-a'],default_model='model-a',enabled=True,expected_version=1)
        with patch('manual_factory.ai_network.socket.getaddrinfo',return_value=DNS):self.request('PUT','/ai/connections/'+s['id'],body,account='a')
        self.assertEqual(self.request('GET','/ai/connections/'+s['id']+'/impacts',account='a')['references'],[])

    def test_delete_requires_disable_confirmation_and_no_active_request(self):
        s=self.create();self.request('PUT',self.base+'/ai/preference',dict(connection_id=s['id'],model='model-a'))
        self.request('DELETE','/ai/connections/'+s['id'],dict(expected_version=1,confirmation=s['name']),account='a',status=400)
        self.request('PUT','/ai/connections/'+s['id']+'/availability',dict(expected_version=1,enabled=False),account='a')
        with self.service.db.transaction() as con:con.execute('INSERT INTO ai_leases VALUES(?,?,?,?,?)',('lease','alice',s['id'],0,10**12))
        self.request('DELETE','/ai/connections/'+s['id'],dict(expected_version=2,confirmation=s['name']),account='a',status=400)
        with self.service.db.transaction() as con:con.execute('DELETE FROM ai_leases')
        self.request('DELETE','/ai/connections/'+s['id'],dict(expected_version=2,confirmation='wrong'),account='a',status=400)
        self.request('DELETE','/ai/connections/'+s['id'],dict(expected_version=2,confirmation=s['name']),account='a')
        self.assertFalse(self.request('GET',self.base+'/ai/preference')['valid']);self.assertEqual(self.request('GET','/ai/connections')['services'],[])
        replacement=self.create();self.assertNotEqual(replacement['id'],s['id']);self.assertFalse(self.request('GET',self.base+'/ai/preference')['valid'])
    def test_persistent_limits_and_configuration_change_before_repair(self):
        s=self.create()
        def changed(config,messages,max_tokens):
            self.service.ai_shared.availability(self.admin,s['id'],dict(expected_version=1,enabled=False))
            return '我先查看现有文档目录，再创建正文。\n\n文章。'
        with patch.object(self.service.ai,'_complete',side_effect=changed) as call:
            r=self.request('POST',self.base+'/ai/generate',dict(connection_id=s['id'],model='model-a',expected_revision=1,mode='new',prompt='介绍'),status=400)
        self.assertEqual(r['error']['code'],'AI_SERVICE_CHANGED');self.assertEqual(call.call_count,1)

    def test_call_project_names_survive_rename_and_deletion(self):
        service=self.create()
        pid=self.base.rsplit('/',1)[-1]
        self.service.ai_shared.execute(self.alice,pid,dict(connection_id=service['id'],model='model-a'),lambda _:None)
        with self.service.db.transaction() as con:
            con.execute("UPDATE projects SET name='Renamed manual' WHERE id=?",(pid,))
        record=self.request('GET','/ai/calls',account='a')[0]
        self.assertEqual(record['project_name'],'Renamed manual')
        self.assertFalse(record['project_deleted'])
        with self.service.db.transaction() as con:
            con.execute("INSERT INTO project_deletions VALUES(?,?,?)",(pid,'[]','2026-11-12'))
        record=self.request('GET','/ai/calls',account='a')[0]
        self.assertEqual(record['project_name'],'Renamed manual')
        self.assertTrue(record['project_deleted'])
        with self.service.db.read() as con:
            self.assertTrue(con.execute('SELECT project_name_snapshot FROM ai_call_records').fetchone()[0])

class AddressTests(unittest.TestCase):
    def dns(self,ip):return patch('manual_factory.ai_network.socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',(ip,443))])
    def test_special_addresses_always_rejected_and_private_requires_confirmation(self):
        for ip in ('127.0.0.1','169.254.169.254','0.0.0.0','224.0.0.1','::1','fe80::1'):
            with self.dns(ip),self.assertRaises(FactoryError):validate_url('https://company.example/v1',True)
        with self.dns('10.1.1.1'):
            with self.assertRaises(FactoryError):validate_url('https://company.example/v1')
            self.assertEqual(validate_url('http://company.example:8080/v1',True,True),'http://company.example:8080/v1')
        with self.dns('93.184.216.34'),self.assertRaises(FactoryError):validate_url('http://company.example',True,True)
    def test_actual_socket_uses_validated_ip_and_rebinding_is_rejected(self):
        cfg=dict(base_url='https://company.example:8443/v1',allow_private=False)
        with self.dns('93.184.216.34'),patch('httpcore.SyncBackend.connect_tcp',return_value=object()) as connect:
            PinnedBackend(cfg).connect_tcp('company.example',8443,10)
            self.assertEqual(connect.call_args.args[0],'93.184.216.34')
        with self.dns('127.0.0.1'),patch('httpcore.SyncBackend.connect_tcp') as connect,self.assertRaises(FactoryError):PinnedBackend(cfg).connect_tcp('company.example',8443,10)
        connect.assert_not_called()

class SecretNamespaceTests(unittest.TestCase):
    def test_windows_targets_and_encrypted_namespaces_are_separate(self):
        import tempfile,os
        from pathlib import Path
        from manual_factory.ai_credentials import CredentialStore
        from manual_factory.encrypted_secrets import create_key
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);key=root/'master.key';create_key(key)
            with patch.dict(os.environ,{'MF_SECRET_BACKEND':'encrypted','MF_SECRET_KEY_FILE':str(key)}):
                private=CredentialStore(root/'data');shared=CredentialStore(root/'data','shared-ai')
                self.assertNotEqual(private._target('same'),shared._target('same'))
                private.write('same',{'api_key':'private-fixture-secret'});shared.write('same',{'api_key':'shared-fixture-secret'})
                self.assertEqual(CredentialStore(root/'data','shared-ai').read('same')['api_key'],'shared-fixture-secret')
                shared.write('same',None);self.assertEqual(private.read('same')['api_key'],'private-fixture-secret')
