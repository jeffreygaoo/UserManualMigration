import asyncio
import copy
import json
import threading
import unittest
from unittest.mock import patch
import httpx

from manual_factory.ai_provider import endpoint,stream
from manual_factory.ai_writing import split_masked,mask_body
from manual_factory.errors import FactoryError
from tests import test_ai_writing as old


class Chunks(httpx.SyncByteStream):
    def __init__(self,data):self.data=data
    def __iter__(self):
        for i in range(0,len(self.data),17):yield self.data[i:i+17]


def sse(content,finish='stop',done=True):
    events=[]
    for i in range(0,len(content),25):events.append({'choices':[{'delta':{'content':content[i:i+25]},'finish_reason':None}]})
    events.append({'choices':[{'delta':{},'finish_reason':finish}]})
    text=''.join('data: '+json.dumps(e,ensure_ascii=False)+'\r\n\r\n' for e in events)
    if done:text+='data: [DONE]\r\n\r\n'
    return text.encode()


class EnhancementTests(unittest.TestCase):
    setUp=old.AIAPITests.setUp
    tearDown=old.AIAPITests.tearDown
    request=old.AIAPITests.request
    edit=old.AIAPITests.edit
    configure=old.AIAPITests.configure

    def transport(self,handler):
        original=httpx.Client
        return patch('manual_factory.ai_provider.httpx.Client',side_effect=lambda **kwargs:original(transport=httpx.MockTransport(handler),**kwargs))

    def test_providers_endpoint_policy_and_key_reuse(self):
        self.configure()
        changed=self.request('PUT','/ai/config',{'model':'another-model'})
        self.assertTrue(changed['configured']);self.assertNotIn(old.FAKE_KEY,json.dumps(changed))
        self.request('PUT','/ai/config',dict(provider='qwen',model='qwen-plus'),status=400)
        changed=self.request('PUT','/ai/config',dict(provider='qwen',model='qwen-plus',api_key='different-provider-test-key'))
        self.assertEqual(changed['provider'],'qwen');self.assertIn('dashscope',changed['base_url'])
        def handler(request):
            body=json.loads(request.content);self.assertFalse(body['enable_thinking']);self.assertNotIn('thinking',body)
            self.assertEqual(str(request.url),'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
            return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':'OK'}}]})
        with self.transport(handler):self.request('POST','/ai/test',{})
        for url in ['http://allowed.test/v1','https://wrong.test/v1','https://u:p@allowed.test/v1','https://allowed.test:8443/v1','https://allowed.test/v1?key=secret','https://allowed.test/../private']:
            with self.subTest(url=url),self.assertRaises(FactoryError):endpoint('custom',url,('allowed.test',))
        self.assertEqual(endpoint('custom','https://allowed.test/v1/',('allowed.test',)),'https://allowed.test/v1')
        self.service.ai_services.save(self.admin,dict(host='allowed.test',name='Allowed fixture',enabled=True,expected_version=0))
        status=self.request('PUT','/ai/config',dict(provider='custom',base_url='https://allowed.test/v1',model='local-model',api_key=old.FAKE_KEY))
        self.assertEqual(status['base_url'],'https://allowed.test/v1')
        self.request('PUT','/ai/config',dict(provider='custom',base_url='https://wrong.test/v1',model='local-model'),status=400)

    def test_streaming_sse_preserves_content_and_never_writes_article(self):
        self.configure();before=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        def handler(request):
            data=json.loads(request.content);self.assertTrue(data['stream'])
            masked=data['messages'][-1]['content'].split('文章：\n',1)[1]
            return httpx.Response(200,stream=Chunks(sse(masked.replace('Use the standard platform.','清晰的项目操作说明。'))))
        with self.transport(handler):
            response=self.client.post('/api/v1'+self.base+'/ai/stream',json=dict(expected_revision=1,mode='rewrite',doc_id=self.doc['id'],prompt='Simplify'),headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,200)
        events=[json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        self.assertTrue(any(e['type']=='delta' for e in events))
        result=next(e['result'] for e in events if e['type']=='complete')
        self.assertIn('![Overview](/img/screen.png)',result['content']);self.assertIn('echo standard',result['content'])
        self.assertIn('清晰的项目操作说明。',result['content']);self.assertEqual(result['original_content'],before)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_incomplete_stream_and_secret_stream_have_no_completed_result(self):
        self.configure()
        for content,finish,done,code in [('partial','length',True,'AI_OUTPUT_INVALID'),('partial','stop',False,'AI_OUTPUT_INVALID'),(old.FAKE_KEY,'stop',True,'SECRET_DETECTED')]:
            with self.subTest(code=code),self.transport(lambda r:httpx.Response(200,stream=Chunks(sse(content,finish,done)))):
                response=self.client.post('/api/v1'+self.base+'/ai/stream',json=dict(expected_revision=1,mode='new',prompt='Write'),headers={'Authorization':'Bearer '+'b'*32})
            events=[json.loads(l[6:]) for l in response.text.splitlines() if l.startswith('data: ')]
            self.assertFalse(any(e['type']=='complete' for e in events));self.assertEqual(next(e['error']['code'] for e in events if e['type']=='error'),code)
            self.assertNotIn(old.FAKE_KEY,response.text)

    def test_long_rewrite_segments_preserve_tokens_and_metadata(self):
        self.configure();body=('Long text for rewriting.\n\n'*600)+'![image](/img/screen.png)\n\n<Note>More prose.</Note>\n'
        source='---\ntitle: Getting started\nslug: /start\n---\n\n'+body
        self.edit(source);calls=[]
        def reply(config,messages,max_tokens):
            part=messages[-1]['content'].split('文章：\n',1)[1];calls.append(part);return part.replace('Long text','Clear text')
        with patch.object(self.service.ai,'_complete',side_effect=reply):
            result=self.request('POST',self.base+'/ai/generate',dict(expected_revision=2,mode='rewrite',doc_id=self.doc['id'],prompt='Simplify'))
        self.assertGreater(len(calls),1);self.assertTrue(all(len(c)<=6000 for c in calls));self.assertEqual(result['segments'],len(calls))
        self.assertEqual(result['content'].count('Clear text'),600);self.assertIn('<Note>More prose.</Note>',result['content'])
        self.assertEqual(result['content'].count('![image](/img/screen.png)'),1)
        token='MFKEEP0123456789abcdefX1END'
        pieces=split_masked('x'*5990+token+'y'*500)
        self.assertEqual(''.join(pieces),'x'*5990+token+'y'*500);self.assertTrue(any(token in piece for piece in pieces))

    def test_reference_articles_are_scoped_and_protected_syntax_removed(self):
        self.configure();manifest=self.service.baselines(self.admin,self.baseline)
        other=next(d for d in manifest['documents'] if d['id']!=self.doc['id'])
        seen=[]
        def reply(config,messages,max_tokens):seen.append(messages[-1]['content']);return '## Guide\n\nFacts from reference.'
        with patch.object(self.service.ai,'_complete',side_effect=reply):
            self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',prompt='Use references',reference_ids=[self.doc['id'],other['id']]))
            self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',prompt='Write',reference_ids=['doc_'+'f'*32]),status=404)
        self.assertIn('Use the standard platform.',seen[0]);self.assertNotIn('echo standard',seen[0]);self.assertNotIn('/img/screen.png',seen[0])

    def test_drafts_survive_reload_isolate_owners_and_detect_conflicts(self):
        self.configure();payload=dict(mode='new',title='Draft guide',module='guide',prompt='Instructions',candidates=[dict(content='## Candidate',expected_revision=1)])
        saved=self.request('PUT',self.base+'/ai/drafts',payload)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.assertEqual(len(self.request('GET',self.base+'/ai/drafts')),1)
        loaded=self.request('GET',self.base+'/ai/drafts/'+saved['draft_id']);self.assertEqual(loaded['candidates'][0]['content'],'## Candidate')
        self.request('GET',self.base+'/ai/drafts/'+saved['draft_id'],account='a',status=404)
        self.request('PUT',self.base+'/ai/drafts',dict(payload,**saved))
        self.request('PUT',self.base+'/ai/drafts',dict(payload,**saved),status=400)
        self.request('DELETE',self.base+'/ai/drafts/'+saved['draft_id'],dict(draft_version=1),status=400)
        self.request('DELETE',self.base+'/ai/drafts/'+saved['draft_id'],dict(draft_version=2))
        self.assertFalse(self.request('GET',self.base+'/ai/drafts'))
        self.request('PUT',self.base+'/ai/drafts',dict(payload,prompt=old.FAKE_KEY),status=400)

    def test_batch_adoption_is_atomic_and_revision_checked(self):
        documents=self.service.baselines(self.admin,self.baseline)['documents'];other=next(d for d in documents if d['id']!=self.doc['id'])
        first=dict(doc_id=self.doc['id'],content='First replacement',expected_revision=1)
        second=dict(doc_id=other['id'],content='Second replacement',expected_revision=1)
        self.request('POST',self.base+'/ai/batch/apply',dict(expected_revision=1,candidates=[first,dict(second,doc_id='doc_'+'f'*32)]),status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.request('POST',self.base+'/ai/batch/apply',dict(expected_revision=1,candidates=[first,first]),status=400)
        changed=self.request('POST',self.base+'/ai/batch/apply',dict(expected_revision=1,candidates=[first,second]))
        self.assertEqual(changed['edit_version'],2)
        for item in (first,second):self.assertIn(item['content'],self.request('GET',self.base+'/docs/'+item['doc_id'])['draft_content'])
        self.request('POST',self.base+'/ai/batch/apply',dict(expected_revision=1,candidates=[first]),status=409)

    def test_cancelled_provider_releases_account_lock(self):
        self.configure();cancel=threading.Event();cancel.set()
        with self.assertRaises(FactoryError) as error:self.service.ai.generate(self.alice,'Write',on_event=lambda e:None,cancel=cancel)
        self.assertEqual(error.exception.code,'AI_CANCELLED');self.assertFalse(self.service.ai.active)
        from manual_factory.ai_stream import events
        finished=threading.Event();original=self.service.ai_generate
        def provider(config,messages,limit,cancel):
            while not cancel.wait(.01):yield 'Synthetic text. '
        def generate(*args,**kwargs):
            try:return original(*args,**kwargs)
            finally:finished.set()
        class Request:
            count=0
            async def is_disconnected(self):
                self.count+=1;return self.count>1
        async def disconnect():
            received=[]
            async for event in events(self.service,self.alice,self.pid,dict(expected_revision=1,mode='new',prompt='Write',title='Guide'),Request()):received.append(event)
            return received
        with patch('manual_factory.ai_provider.stream',side_effect=provider),patch.object(self.service,'ai_generate',side_effect=generate):
            received=asyncio.run(disconnect());self.assertTrue(finished.wait(2))
        self.assertFalse(self.service.ai.active);self.assertFalse(any('"complete"' in e for e in received))
