import time
import unittest
from unittest.mock import patch
from tests import test_api as fixtures
from tests.support import png
from tests.test_ai_writing import FAKE_KEY
from manual_factory.ai_body import has_action_narration
from manual_factory.errors import FactoryError


class AIScreenshotTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def upload(self,data=None):
        return self.client.post('/api/v1'+self.base+'/ai/screenshots',content=data if data is not None else png('blue'),headers={'Authorization':'Bearer '+'b'*32,'Content-Type':'image/png'})

    def test_upload_preview_isolation_and_delete_do_not_edit_project(self):
        response=self.upload();self.assertEqual(response.status_code,201,response.text)
        shot=response.json();path=self.base+'/ai/screenshots/'+shot['id']
        self.assertEqual(len(self.request('GET',self.base+'/ai/screenshots')),1)
        self.assertEqual(self.request('GET',self.base+'/ai/screenshots',account='a'),[])
        with self.assertRaises(FactoryError):self.service.ai_screenshots.content(self.admin,self.pid,shot['id'])
        preview=self.client.get('/api/v1'+path,headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(preview.headers['content-type'],'image/webp');self.assertEqual(preview.headers['cache-control'],'no-store')
        self.assertEqual(self.service.ai_screenshots.load(self.alice,self.pid,[shot['id']])[0],(png('blue'),'image/png'))
        self.request('DELETE',path)
        self.assertEqual(self.request('GET',self.base+'/ai/screenshots'),[])
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_limits_invalid_images_expiry_and_duplicate_ids(self):
        for data in (b'',b'not an image',b'x'*(10*1024**2+1)):
            self.assertGreaterEqual(self.upload(data).status_code,400)
        ids=[self.upload().json()['id'] for _ in range(100)]
        with self.assertRaises(FactoryError):self.service.ai_screenshots.load(self.alice,self.pid,ids[:11])
        self.assertGreaterEqual(self.upload().status_code,400)
        with self.assertRaises(FactoryError):self.service.ai_screenshots.load(self.alice,self.pid,[ids[0]]*2)
        with self.service.db.transaction() as con:con.execute('UPDATE ai_screenshots SET expires=?',(time.time()-1,))
        self.assertEqual(self.request('GET',self.base+'/ai/screenshots'),[])
        with self.assertRaises(FactoryError):self.service.ai_screenshots.load(self.alice,self.pid,[ids[0]])
        self.assertEqual(self.upload().status_code,201)

    def test_multimodal_request_and_whole_candidate_repair(self):
        __import__('tests.shared_ai_support',fromlist=['configure']).configure(self)
        shot=self.upload().json()['id']
        bad='我先查看现有文档目录和文章格式，确定新文章应放置的位置及命名方式，然后直接新增正文并做基本检查。# 技术概念\n\n正文。'
        good='# 技术概念\n\n完整正文，保留技术解释。'
        with patch.object(self.service.ai,'_complete',side_effect=[bad,good]) as call:
            result=self.request('POST',self.base+'/ai/generate',dict(expected_revision=1,mode='new',title='技术概念',prompt='介绍技术概念',screenshot_ids=[shot]))
        self.assertEqual(result['content'],good);self.assertEqual(call.call_count,2)
        content=call.call_args_list[0].args[1][1]['content']
        self.assertEqual(content[0]['type'],'text');self.assertTrue(content[1]['image_url']['url'].startswith('data:image/png;base64,'))
        self.assertIn(bad,call.call_args.args[1][-2]['content'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_failed_repair_never_emits_invalid_candidate_and_releases_guard(self):
        __import__('tests.shared_ai_support',fromlist=['configure']).configure(self)
        bad='我先查看现有文档目录，然后新增正文。\n\n文章内容。'
        events=[]
        def chunks(*args):yield bad
        with patch('manual_factory.ai_provider.stream',side_effect=chunks) as call:
            with self.assertRaises(FactoryError) as error:
                self.service.ai.generate(self.alice,'介绍技术',on_event=events.append,screenshots=[(png('blue'),'image/png')])
        self.assertEqual(error.exception.code,'AI_BODY_BOUNDARY');self.assertEqual(call.call_count,2)
        self.assertTrue(any(e['type']=='delta' for e in events));self.assertFalse(any(e['type']=='complete' or e.get('stage')=='checked' for e in events));self.assertFalse(self.service.ai.image_active)
        self.assertEqual(self.service.ai.active,set())


class BodyBoundaryTests(unittest.TestCase):
    def test_narration_and_normal_instruction_examples(self):
        for text in ('我先查看现有文档目录和文章格式，确定新文章位置。# 分布式推理\n正文', 'I will first inspect the existing documents.\n# Article\nBody', '# 标题\n\n正文。\n\n我已经完成文章的创建。'):
            self.assertTrue(has_action_narration(text),text)
        for text in ('# 操作说明\n\n我先登录平台，再选择开发环境。', '# 概念\n\n分布式推理使用多个节点。', '```text\n我先查看现有文档目录\n```\n\n正常正文。', '> 我先查看现有文档目录\n\n这是引用示例。'):
            self.assertFalse(has_action_narration(text),text)
