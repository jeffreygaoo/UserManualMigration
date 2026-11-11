import base64
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from tests import test_api as fixtures
from tests.support import png

class UploadFastPathTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def body(self):return dict(expected_revision=1,data_base64=base64.b64encode(png('#123456')).decode())

    def test_upload_does_not_read_baseline_merge_or_other_images(self):
        with patch('manual_factory.service.read_snapshot',side_effect=AssertionError('full baseline')),patch('manual_factory.service.merge',side_effect=AssertionError('full merge')),patch.object(self.service,'_assets',side_effect=AssertionError('other images')):
            result=self.request('POST',self.base+'/assets/upload',self.body(),status=201)
        self.assertEqual(result['edit_version'],2)
        self.assertTrue(result['url'].startswith('/img/projects/'+self.pid+'/'))
        with self.service.db.read() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM assets WHERE project_id=?',(self.pid,)).fetchone()[0],1)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM asset_overrides WHERE project_id=?',(self.pid,)).fetchone()[0],1)

    def test_concurrent_upload_has_one_winner(self):
        def upload(_):return self.client.post('/api/v1'+self.base+'/assets/upload',json=self.body(),headers={'Authorization':'Bearer '+'b'*32}).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:statuses=list(pool.map(upload,range(2)))
        self.assertEqual(sorted(statuses),[201,409])
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT COUNT(*) FROM assets WHERE project_id=?',(self.pid,)).fetchone()[0],1)

    def test_database_failure_rolls_back_asset_registration_and_revision(self):
        with patch('manual_factory.service.audit',side_effect=RuntimeError('synthetic failure')):
            with self.assertRaises(RuntimeError):self.request('POST',self.base+'/assets/upload',self.body(),status=201)
        with self.service.db.read() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM assets WHERE project_id=?',(self.pid,)).fetchone()[0],0)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM asset_overrides WHERE project_id=?',(self.pid,)).fetchone()[0],0)
            self.assertEqual(con.execute('SELECT edit_version FROM projects WHERE id=?',(self.pid,)).fetchone()[0],1)
