import io
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from tests import test_api as fixtures
from tests.support import png
import base64
from manual_factory.timing import current

class RequestTimingTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def test_upload_and_save_have_stages_and_content_free_correlated_logs(self):
        data=base64.b64encode(png("#46745a")).decode()
        with self.assertLogs('uvicorn.error',level='INFO') as captured:
            r=self.client.post('/api/v1'+self.base+'/assets/upload',json={'expected_revision':1,'data_base64':data},headers={'Authorization':'Bearer '+'b'*32,'X-Request-ID':'untrusted-secret-id'})
        self.assertEqual(r.status_code,201,r.text)
        record=json.loads(captured.records[-1].getMessage())
        self.assertEqual(r.headers['x-request-id'],record['request_id']);self.assertNotEqual(record['request_id'],'untrusted-secret-id')
        self.assertNotIn('baseline_read',record['stages_ms']);self.assertNotIn('content_merge',record['stages_ms']);self.assertIn('db_wait',record['stages_ms']);self.assertIn('db_commit',record['stages_ms']);self.assertIn('image_decode',record['stages_ms'])
        self.assertNotIn(data,json.dumps(record));self.assertNotIn('b'*32,json.dumps(record));self.assertGreater(record['received_bytes'],0)
        with self.assertLogs('uvicorn.error',level='INFO') as logs:
            save=self.client.put('/api/v1'+self.base+'/docs/'+self.doc['id'],json={'expected_revision':2,'content':'Private article sentinel'},headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(save.status_code,200,save.text);self.assertIn('content_merge;dur=',save.headers['server-timing']);self.assertNotIn('Private article sentinel',logs.output[-1])

    def test_preview_cache_and_errors_still_report_timings(self):
        image=self.request('GET',self.base+'/assets/catalog')[0]['id'];url='/api/v1'+self.base+'/images/'+image+'?compact=true';headers={'Authorization':'Bearer '+'b'*32}
        with self.assertLogs('uvicorn.error',level='INFO'):
            first=self.client.get(url,headers=headers);cached=self.client.get(url,headers=headers);conditional=self.client.get(url,headers={**headers,'If-None-Match':first.headers['etag']});denied=self.client.get(url)
        self.assertEqual(first.status_code,200);self.assertIn('preview_encode;dur=',first.headers['server-timing']);self.assertNotIn('preview_encode;dur=',cached.headers['server-timing'])
        self.assertEqual(conditional.status_code,304);self.assertEqual(denied.status_code,401)
        for response in (first,cached,conditional,denied):self.assertIn('server_headers;dur=',response.headers['server-timing']);self.assertEqual(len(response.headers['x-request-id']),32)
        self.assertIsNone(current.get())

    def test_request_ids_are_isolated_and_other_routes_unchanged(self):
        url='/api/v1'+self.base+'/docs/'+self.doc['id']
        def denied(_):return self.client.put(url,json={}).headers['x-request-id']
        with self.assertLogs('uvicorn.error',level='INFO'):
            with ThreadPoolExecutor(max_workers=3) as pool:ids=list(pool.map(denied,range(6)))
        self.assertEqual(len(set(ids)),6)
        self.assertNotIn('server-timing',self.client.get('/health').headers)
