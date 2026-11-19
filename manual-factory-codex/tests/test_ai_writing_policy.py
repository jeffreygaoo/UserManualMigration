import unittest
from unittest.mock import patch
from tests import test_api as fixtures
from tests.test_ai_writing import FAKE_KEY
from manual_factory.ai_writing import OPEN_POLICY,REFERENCE_POLICY

class AIWritingPolicyTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def configure(self):__import__('tests.shared_ai_support',fromlist=['configure']).configure(self)

    def test_new_without_references_uses_general_knowledge_without_empty_source_or_segment_rules(self):
        self.configure()
        with patch.object(self.service.ai,'_complete',return_value='## 分布式推理\n\n通用概念说明。') as call:
            self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',title='概念',prompt='介绍技术概念',reference_ids=[]))
        messages=call.call_args.args[1]
        self.assertIn(OPEN_POLICY,messages[0]['content']);self.assertNotIn(REFERENCE_POLICY,messages[0]['content'])
        self.assertNotIn('当前分段',messages[1]['content']);self.assertNotIn('参考资料（',messages[1]['content'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_references_keep_source_boundary_but_allow_general_explanation(self):
        self.configure()
        with patch.object(self.service.ai,'_complete',return_value='## 技术概念\n\n通用解释。') as call:
            self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',title='概念',prompt='介绍技术概念',reference_ids=[self.doc['id']]))
        messages=call.call_args.args[1]
        self.assertIn(REFERENCE_POLICY,messages[0]['content']);self.assertNotIn(OPEN_POLICY,messages[0]['content'])
        self.assertIn('参考资料（',messages[1]['content'])
        self.assertNotIn('当前分段',messages[1]['content'])
        self.assertIn('最多3条',messages[0]['content'])

    def test_no_references_rewrite_retains_original_and_protected_tokens(self):
        self.configure()
        def rewrite(config,messages,max_tokens):
            self.assertIn(OPEN_POLICY,messages[0]['content'])
            text=messages[-1]['content'].split('文章：\n',1)[1]
            self.assertNotIn('当前分段',messages[-1]['content'])
            return text
        with patch.object(self.service.ai,'_complete',side_effect=rewrite):
            result=self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='rewrite',doc_id=self.doc['id'],prompt='整理文字',reference_ids=[]))
        self.assertIn('/img/screen.png',result['content'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
