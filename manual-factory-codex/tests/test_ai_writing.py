import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from manual_factory.ai_writing import AIWriting, mask_body
from manual_factory.ai_credentials import CredentialStore
from manual_factory.errors import FactoryError
from manual_factory.parser import frontmatter
from manual_factory.settings import Principal
from tests import test_api as api_tests

FAKE_KEY='test-key-not-a-real-provider-secret'


class AIAPITests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    edit=api_tests.ApiTests.edit

    def configure(self):
        self.service.ai.credentials.persistent=False
        return self.request('PUT','/ai/config',{'api_key':FAKE_KEY,'model':'deepseek-flash'})

    def generate(self, **extra):
        return self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',prompt='Write a brief guide',title='Guide',**extra))

    def test_no_key_and_account_isolation(self):
        self.service.ai.credentials.persistent=False
        self.assertFalse(self.request('GET','/ai/config')['configured'])
        body=dict(expected_revision=1,mode='new',prompt='Write a guide')
        with patch.object(self.service.ai,'_complete') as call:
            r=self.request('POST',self.base+'/ai/generate',body,status=400)
            self.assertEqual(r['error']['code'],'AI_NOT_CONFIGURED');call.assert_not_called()
        configured=self.configure()
        self.assertTrue(configured['configured']);self.assertNotIn(FAKE_KEY,json.dumps(configured))
        self.assertFalse(self.request('GET','/ai/config',account='a')['configured'])
        self.request('PUT','/ai/config',{'api_key':FAKE_KEY},account='d',status=403)
        self.request('DELETE','/ai/config',account='d',status=403)
        self.request('PUT','/ai/config',{'api_key':'bad\nvalue-value-value'},status=400)
        self.assertFalse(self.request('DELETE','/ai/config')['configured'])
        self.assertFalse(self.request('GET','/ai/config')['configured'])

    def test_new_is_preview_only_and_saves_via_normal_operations(self):
        self.configure()
        with patch.object(self.service.ai,'_complete',return_value='## Guide\n\nExisting facts only.'):
            result=self.generate()
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.assertEqual(result['expected_revision'],1)
        self.assertIsNone(result['doc_id'])
        doc='new_'+'e'*32
        updated=self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[dict(op='ADD',doc_id=doc,file='docs/guide/ai.md',content='---\ntitle: Guide\nslug: /ai\n---\n'+result['content'])]})
        self.assertEqual(updated['edit_version'],2)
        self.assertIn('Existing facts only.',self.request('GET',self.base+'/docs/'+doc)['draft_content'])
        self.assertNotIn(FAKE_KEY,(self.root/'storage'/'factory.sqlite3').read_bytes().decode(errors='ignore') if (self.root/'storage'/'factory.sqlite3').exists() else '')

    def test_rewrite_preserves_frontmatter_code_images_links_and_mdx(self):
        self.configure()
        original='---\ntitle: Fixed\nslug: /start\n---\n\nimport A from "x";\n<A title="fixed">\nOriginal prose [guide](/fixed) ![screen](/img/screen.png) {{platform}}\n</A>\n```sh\necho fixed\n```\n'
        self.service.mutate(self.alice,self.pid,1,'variables',{'platform':'Test'})  # Legacy data compatibility
        self.edit(original,version=2)
        before=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        seen=[]
        def reply(config,messages,max_tokens):
            source=messages[-1]['content'].split('文章：\n',1)[1];seen.append(source)
            return source.replace('Original prose','Rewritten prose')
        with patch.object(self.service.ai,'_complete',side_effect=reply):
            result=self.request('POST',self.base+'/ai/generate',dict(expected_revision=3,mode='rewrite',doc_id=self.doc['id'],prompt='Simplify'))
        self.assertEqual(frontmatter(before)[0],frontmatter(result['content'])[0])
        self.assertIn('Rewritten prose',result['content'])
        for text in ['import A from "x";','<A title="fixed">','(/fixed)','![screen](/img/screen.png)','{{platform}}','echo fixed']:
            self.assertIn(text,result['content']);self.assertNotIn(text,seen[0])
        self.assertEqual(before,self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])

    def test_access_version_archive_and_generation_race(self):
        self.configure()
        body=dict(expected_revision=1,mode='rewrite',doc_id=self.doc['id'],prompt='Simplify')
        with patch.object(self.service.ai,'_complete',return_value='## Candidate') as call:
            self.request('POST',self.base+'/ai/generate',body,account='c',status=404)
            self.request('POST',self.base+'/ai/generate',body,account='d',status=404)
            self.request('POST',self.base+'/ai/generate',dict(body,expected_revision=9),status=409)
            self.request('POST',self.base+'/ai/generate',dict(body,doc_id='doc_'+'f'*32),status=404)
            call.assert_not_called()
        def race(*args):
            self.edit('Concurrent change');return 'Candidate'
        with patch.object(self.service.ai,'_complete',side_effect=race):
            self.request('POST',self.base+'/ai/generate',dict(body,mode='new',doc_id=None),status=409)
        self.assertIn('Concurrent change',self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])
        self.request('PUT',self.base+'/archive',dict(expected_revision=2,archived=True))
        self.request('POST',self.base+'/ai/generate',dict(body,expected_revision=3),status=400)

    def test_rejects_broken_protection_secrets_and_new_mdx(self):
        self.configure()
        body=dict(expected_revision=1,mode='rewrite',doc_id=self.doc['id'],prompt='Simplify')
        with patch.object(self.service.ai,'_complete',return_value='Dropped every image'):
            self.assertEqual(self.request('POST',self.base+'/ai/generate',body,status=400)['error']['code'],'AI_STRUCTURE_CHANGED')
        for output in ['<script>alert(1)</script>',FAKE_KEY,'```markdown\nwrapped\n```','---\ntitle: Wrong\n---\nText']:
            with patch.object(self.service.ai,'_complete',return_value=output):
                self.request('POST',self.base+'/ai/generate',dict(body,mode='new',doc_id=None),status=400)
        with patch.object(self.service.ai,'_complete') as call:
            self.request('POST',self.base+'/ai/generate',dict(body,prompt='sk-'+'x'*32),status=400);call.assert_not_called()
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.ai=AIWriting(Path(self.tmp.name))
        self.ai.credentials.persistent=False;self.actor=Principal('test','editor')
        self.ai.configure(self.actor,FAKE_KEY,'deepseek-flash')

    def tearDown(self): self.tmp.cleanup()

    def transport(self, handler):
        original=httpx.Client
        return patch('manual_factory.ai_writing.httpx.Client',side_effect=lambda **kwargs:original(transport=httpx.MockTransport(handler),**kwargs))

    def test_protocol_and_connection(self):
        def handler(request):
            self.assertEqual(str(request.url),'https://api.deepseek.com/chat/completions')
            self.assertEqual(request.headers['Authorization'],'Bearer '+FAKE_KEY)
            data=json.loads(request.content);self.assertFalse(data['stream']);self.assertEqual(data['model'],'deepseek-flash')
            return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':'OK'}}]})
        with self.transport(handler): self.assertTrue(self.ai.generate(self.actor,'',test=True)['connected'])

    def test_sanitized_provider_errors_and_malformed_outputs(self):
        cases=[(401,{},'AI_AUTH'),(402,{},'AI_BALANCE'),(429,{},'AI_RATE_LIMIT'),(500,{},'AI_PROVIDER_ERROR'),
               (200,{},'AI_OUTPUT_INVALID'),(200,{'choices':[{'finish_reason':'length','message':{'content':'partial'}}]},'AI_OUTPUT_INVALID')]
        for status,data,expected in cases:
            with self.subTest(status=status,data=data),self.transport(lambda r:httpx.Response(status,json={**data,'error':FAKE_KEY})):
                with self.assertRaises(FactoryError) as error:self.ai.generate(self.actor,'',test=True)
                self.assertEqual(error.exception.code,expected);self.assertNotIn(FAKE_KEY,str(error.exception))
        def timeout(r):raise httpx.ReadTimeout(FAKE_KEY)
        with self.transport(timeout),self.assertRaises(FactoryError) as error:self.ai.generate(self.actor,'',test=True)
        self.assertEqual(error.exception.code,'AI_TIMEOUT');self.assertNotIn(FAKE_KEY,str(error.exception))

    def test_inflight_limit_and_cleanup(self):
        self.ai.active.add(self.actor.id)
        with self.assertRaises(FactoryError) as error:self.ai.generate(self.actor,'',test=True)
        self.assertEqual(error.exception.code,'AI_BUSY');self.ai.active.clear()
        with patch.object(self.ai,'_complete',side_effect=FactoryError('AI_NETWORK','offline')):
            with self.assertRaises(FactoryError):self.ai.generate(self.actor,'',test=True)
        self.assertFalse(self.ai.active)

    def test_windows_credential_roundtrip_and_removal(self):
        store=CredentialStore(Path(self.tmp.name)/'vault-test')
        try:
            self.assertIsNone(store.read('isolated'))
            store.write('isolated',{'api_key':FAKE_KEY,'model':'deepseek-flash'})
            self.assertEqual(store.read('isolated')['api_key'],FAKE_KEY)
            if store.persistent:self.assertEqual(CredentialStore(Path(self.tmp.name)/'vault-test').read('isolated')['api_key'],FAKE_KEY)
            self.assertIsNone(store.read('other'))
        finally:store.write('isolated',None)
        self.assertIsNone(store.read('isolated'))
