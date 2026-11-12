import unittest
from unittest.mock import patch
from tests import test_api
from manual_factory import view_cache
from manual_factory.storage import read_snapshot,read_snapshot_file
from manual_factory.errors import FactoryError

class ViewCacheTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def test_metadata_views_verify_target_but_exports_read_strictly(self):
        with patch('manual_factory.view_cache.read_snapshot',wraps=read_snapshot) as reader,patch('manual_factory.chapter_status.read_snapshot_file',wraps=read_snapshot_file) as target:
            self.request('GET',self.base+'/tree')
            one=self.request('GET',self.base+'/docs/'+self.doc['id'])
            two=self.request('GET',self.base+'/docs/'+self.doc['id'])
            self.assertEqual(one,two);self.assertEqual(reader.call_count,0);self.assertEqual(target.call_count,2)
        with patch('manual_factory.service.read_snapshot',wraps=read_snapshot) as reader:
            self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['zip']},status=202)
            self.assertGreaterEqual(reader.call_count,1)
        self.request('GET',self.base+'/tree',account='c',status=404)
    def test_copy_isolation_and_changed_file_revalidation(self):
        manifest,files=view_cache.read_view_snapshot(self.settings.storage,self.baseline)
        manifest['documents'].clear();files.clear()
        manifest,files=view_cache.read_view_snapshot(self.settings.storage,self.baseline)
        self.assertTrue(manifest['documents']);self.assertTrue(files)
        file=self.settings.storage/'baseline'/self.baseline/'source'/self.doc['file']
        file.write_bytes(file.read_bytes()+b'\nchanged')
        with self.assertRaises(FactoryError) as error:view_cache.read_view_snapshot(self.settings.storage,self.baseline)
        self.assertEqual(error.exception.code,'BASELINE_CHANGED')
    def test_budget_and_lightweight_summary(self):
        with view_cache._lock:view_cache._entries.clear()
        with patch.object(view_cache,'MAX_BYTES',1):
            view_cache.read_view_snapshot(self.settings.storage,self.baseline)
            self.assertFalse(view_cache._entries)
        summary=self.request('GET','/baselines/'+self.baseline+'/summary')
        self.assertEqual(set(summary),{'id','package','base_url'})
        self.assertEqual(summary['id'],self.baseline)
