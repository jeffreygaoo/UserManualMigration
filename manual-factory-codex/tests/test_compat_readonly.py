import os
import unittest
from unittest.mock import patch
from tests import test_api as fixtures
from manual_factory.navigation import article_id


class CompatReadonlyTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def test_compat_keeps_latest_tree_readable_and_blocks_business_writes(self):
        nav=self.request('GET',self.base+'/navigation')
        target=next(n for n in nav['nodes'] if n.get('slug')=='/billing')
        self.request('POST',self.base+'/navigation/move',dict(expected_revision=1,node_id=article_id(self.doc['id']),target_parent_id=target['id'],placement='last'))
        before=self.request('GET',self.base)
        with patch.dict(os.environ,{'MF_COMPAT_READONLY':'1'}):
            from manual_factory.worker import Worker
            with patch('manual_factory.project_deletion.ProjectDeletion.cleanup_pending',side_effect=AssertionError('readonly cleanup')):
                self.assertIsNone(Worker(self.settings).claim())
                with patch('manual_factory.material_worker.MaterialWorker.run_once',side_effect=AssertionError('readonly material parsing')):
                    self.assertFalse(Worker(self.settings).run_once())
            self.assertTrue(self.request('GET','/runtime/capabilities')['compat_readonly'])
            self.assertFalse(self.request('GET',self.base)['can_write'])
            self.assertEqual(self.request('GET',self.base+'/navigation')['nodes'],self.request('GET',self.base+'/tree')['navigation'])
            self.assertFalse(self.request('GET',self.base+'/docs/'+self.doc['id'])['removed'])
            for route in (self.base+'/navigation/move',self.base+'/ops',self.base+'/exports','/users'):
                result=self.request('POST',route,{},status=503)
                self.assertEqual(result['error']['code'],'COMPAT_READONLY')
        self.assertEqual(self.request('GET',self.base)['config'],before['config'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],before['edit_version'])
