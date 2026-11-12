import json,threading,unittest
from unittest.mock import patch
from tests import test_ai_writing as old
FAKE_KEY=old.FAKE_KEY
from manual_factory.ai_preview import LivePreview
from manual_factory.errors import FactoryError


class LiveWritingTests(unittest.TestCase):
    setUp=old.ProviderTests.setUp
    tearDown=old.ProviderTests.tearDown

    def test_text_is_emitted_before_upstream_finishes_and_checks_run_afterwards(self):
        events=[]
        def upstream(*args):
            yield '# 标题\n\n第一段。'
            self.assertTrue(any(e['type']=='delta' and '第一段' in e['text'] for e in events))
            self.assertFalse(any(e.get('stage')=='checking' for e in events))
            yield '\n第二段。'
        with patch('manual_factory.ai_provider.stream',side_effect=upstream):
            result=self.ai.generate(self.actor,'介绍技术',on_event=events.append)
        self.assertEqual(result['content'],'# 标题\n\n第一段。\n第二段。')
        stages=[e['stage'] for e in events if e['type']=='progress']
        self.assertEqual(stages,['waiting','generating','checking','checked'])

    def test_repair_resets_only_current_segment_and_replaces_preview(self):
        bad='我先查看现有文档目录，然后新增正文。\n\n原始内容。'
        good='# 技术概念\n\n修正后的完整正文。';events=[]
        def upstream(config,messages,*args):
            text=good if messages[-1]['role']=='user' and len(messages)>2 else bad
            for char in text:yield char
        with patch('manual_factory.ai_provider.stream',side_effect=upstream) as calls:
            result=self.ai.generate(self.actor,'介绍技术',on_event=events.append)
        self.assertEqual(calls.call_count,2);self.assertEqual(result['content'],good)
        preview='';resets=0
        for event in events:
            if event['type']=='preview_reset':preview='';resets+=1
            if event['type']=='delta':preview+=event['text']
        self.assertEqual(resets,2);self.assertEqual(preview,good)
        self.assertTrue(any(e.get('stage')=='repair' for e in events))

    def test_structure_failure_has_preview_but_no_checked_candidate(self):
        events=[]
        with patch('manual_factory.ai_provider.stream',return_value=iter(['# 标题\n\n未保留代码。'])):
            with self.assertRaises(FactoryError) as error:
                self.ai.generate(self.actor,'改写',source='原文\n\n```sh\necho ok\n```',on_event=events.append)
        self.assertEqual(error.exception.code,'AI_STRUCTURE_CHANGED')
        self.assertTrue(any(e['type']=='delta' for e in events));self.assertFalse(any(e.get('stage')=='checked' for e in events))
        self.assertEqual(self.ai.active,set())

    def test_cancel_after_first_visible_chunk_does_not_complete_checks(self):
        events=[];cancel=threading.Event()
        def receive(event):
            events.append(event)
            if event['type']=='delta':cancel.set()
        with patch('manual_factory.ai_provider.stream',return_value=iter(['第一段。','第二段。'])):
            with self.assertRaises(FactoryError) as error:self.ai.generate(self.actor,'介绍',on_event=receive,cancel=cancel)
        self.assertEqual(error.exception.code,'AI_CANCELLED');self.assertFalse(any(e.get('stage')=='checked' for e in events))

    def test_split_credentials_never_reach_preview(self):
        for secret in (FAKE_KEY,'sk-'+'z'*32):
            events=[]
            with patch('manual_factory.ai_provider.stream',return_value=iter(['前文。\n',*secret])):
                with self.assertRaises(FactoryError) as error:self.ai.generate(self.actor,'介绍',on_event=events.append)
            text=''.join(e.get('text','') for e in events)
            self.assertEqual(error.exception.code,'SECRET_DETECTED');self.assertNotIn(secret,text);self.assertNotIn(secret[:10],text)

    def test_segmented_rewrite_restores_protected_fragments_only_in_final_candidate(self):
        source=('普通说明。\n\n'*1000)+'```sh\necho ok\n```';events=[]
        def upstream(config,messages,*args):
            text=messages[-1]['content'].split('文章：\n',1)[1]
            for start in range(0,len(text),31):yield text[start:start+31]
        with patch('manual_factory.ai_provider.stream',side_effect=upstream):result=self.ai.generate(self.actor,'改写',source=source,on_event=events.append)
        self.assertGreater(result['segments'],1);self.assertIn('echo ok',result['content'])
        self.assertNotIn('MFKEEP',json.dumps(events));self.assertIn('【保留片段】',''.join(e.get('text','') for e in events))
        resets=[e['segment'] for e in events if e['type']=='preview_reset'];self.assertEqual(resets,list(range(1,result['segments']+1)))


class PreviewFilterTests(unittest.TestCase):
    def test_every_token_boundary_and_trailing_secret_prefix(self):
        token='MFKEEP0123456789abcdefX12END';key='unique-credential-test-value'
        for split in range(1,len(token)):
            preview=LivePreview(key);text=preview.push(token[:split])+preview.push(token[split:])+preview.finish()
            self.assertEqual(text,'【保留片段】')
        preview=LivePreview(key);self.assertEqual(preview.push('正文。'+key[:12]),'正文。');self.assertNotIn(key[:12],preview.finish())
