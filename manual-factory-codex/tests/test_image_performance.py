import io
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from PIL import Image
from tests import test_api as fixtures
from manual_factory.preview_cache import BoundedCache
from manual_factory.image_usage import usage_report
from manual_factory.overlay import merge
from manual_factory.storage import read_snapshot


class ImagePerformanceTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    edit=fixtures.ApiTests.edit

    def route(self):return '/api/v1'+self.base+'/images/'+self.request('GET',self.base+'/assets/catalog')[0]['id']

    def test_usage_reads_no_source_or_image_blobs_and_caches_by_revision(self):
        from manual_factory.image_usage import usage_report as real
        with patch('manual_factory.service.read_snapshot',side_effect=AssertionError('whole baseline read')),patch.object(self.service,'_assets',side_effect=AssertionError('image blobs read')),patch('manual_factory.image_usage.usage_report',wraps=real) as build:
            one=self.request('GET',self.base+'/assets/usage?expected_revision=1')
            self.assertEqual(self.request('GET',self.base+'/assets/usage?expected_revision=1'),one)
            self.assertEqual(build.call_count,1)
            self.request('GET',self.base+'/assets/usage?expected_revision=1',account='c',status=404)
        self.edit('No image now')
        self.assertNotIn('static/img/screen.png',self.request('GET',self.base+'/assets/usage?expected_revision=2')['by_resource'])
        self.request('GET',self.base+'/assets/usage?expected_revision=1',status=409)

    def test_scope_remove_restore_and_added_soft_delete_match_full_merge(self):
        baseline,files=read_snapshot(self.settings.storage,self.baseline)
        add='new_'+'d'*32
        operations=[{'op':'ADD','doc_id':add,'file':'docs/extra/x.md','content':'---\ntitle: Added\nslug: /added\n---\n![x](/img/screen.png)'},{'op':'REMOVE','doc_id':self.doc['id']},{'op':'RESTORE','doc_id':self.doc['id']},{'op':'REMOVE','doc_id':add},{'op':'RESTORE','doc_id':add}]
        for count in range(len(operations)+1):
            config={**self.project['config'],'remove_modules':['guide'],'operations':operations[:count]}
            full,_=merge(baseline,files,config,render=False)
            report=usage_report(baseline,config,1)
            self.assertEqual({d['id'] for d in full['documents']},{d['id'] for d in report['chapters'] if d['included']})

    def test_thumbnail_compact_and_full_are_distinct_and_lossless(self):
        route=self.route();headers={'Authorization':'Bearer '+'b'*32}
        original=self.client.get(route,headers=headers)
        compact=self.client.get(route+'?compact=true',headers=headers)
        small=self.client.get(route+'?thumbnail=true',headers=headers)
        full=self.client.get(route+'?full=true',headers=headers)
        self.assertEqual(compact.headers['content-type'],'image/webp');self.assertEqual(small.headers['content-type'],'image/webp')
        self.assertLessEqual(max(Image.open(io.BytesIO(small.content)).size),480)
        a=Image.open(io.BytesIO(original.content)).convert('RGBA');b=Image.open(io.BytesIO(compact.content)).convert('RGBA')
        self.assertEqual(a.tobytes(),b.tobytes());self.assertEqual(Image.open(io.BytesIO(full.content)).size,(600,160))
        self.assertEqual(len({r.headers['etag'] for r in (original,compact,small,full)}),4)

    def test_cached_preview_and_304_still_enforce_authorization_and_integrity(self):
        route=self.route();headers={'Authorization':'Bearer '+'b'*32}
        with patch('manual_factory.service.inspect_image',wraps=__import__('manual_factory.images',fromlist=['inspect_image']).inspect_image) as inspect:
            first=self.client.get(route+'?thumbnail=true',headers=headers);self.assertEqual(first.status_code,200)
            again=self.client.get(route+'?thumbnail=true',headers=headers);self.assertEqual(again.content,first.content);self.assertEqual(inspect.call_count,1)
        conditional={**headers,'If-None-Match':first.headers['etag']}
        response=self.client.get(route+'?thumbnail=true',headers=conditional);self.assertEqual(response.status_code,304);self.assertEqual(response.content,b'')
        self.assertEqual(response.headers['cache-control'],'private, no-cache')
        response=self.client.get(route+'?thumbnail=true',headers={'Authorization':'Bearer '+'c'*32,'If-None-Match':first.headers['etag']});self.assertEqual(response.status_code,404)
        response=self.client.get(route+'?thumbnail=true',headers={'If-None-Match':first.headers['etag']});self.assertEqual(response.status_code,401)
        path=self.settings.storage/'baseline'/self.baseline/'source/static/img/screen.png';path.write_bytes(b'changed')
        response=self.client.get(route+'?thumbnail=true',headers=conditional);self.assertEqual(response.status_code,400);self.assertEqual(response.json()['error']['code'],'ASSET_CHANGED')

    def test_full_compact_keeps_original_pixels_and_distinct_etag(self):
        import base64
        pixels=Image.new('RGBA',(7,9),(23,70,120,0));pixels.putpixel((0,0),(1,2,3,123));stream=io.BytesIO();pixels.save(stream,format='PNG')
        self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':base64.b64encode(stream.getvalue()).decode()},status=201)
        route=self.route();headers={'Authorization':'Bearer '+'b'*32}
        png=self.client.get(route+'?full=true',headers=headers)
        webp=self.client.get(route+'?full=true&compact=true',headers=headers)
        self.assertEqual(webp.status_code,200);self.assertEqual(webp.headers['content-type'],'image/webp')
        a=Image.open(io.BytesIO(png.content)).convert('RGBA');b=Image.open(io.BytesIO(webp.content)).convert('RGBA')
        self.assertEqual(a.size,b.size);self.assertEqual(a.tobytes(),b.tobytes());self.assertNotEqual(png.headers['etag'],webp.headers['etag'])
        response=self.client.get(route+'?full=true&compact=true',headers={**headers,'If-None-Match':webp.headers['etag']})
        self.assertEqual(response.status_code,304)

    def test_cache_is_bounded_and_single_flight(self):
        cache=BoundedCache(10,2);calls=[]
        def make():calls.append(1);return b'12345'
        with ThreadPoolExecutor(max_workers=8) as pool:self.assertEqual(list(pool.map(lambda _:cache.get_or_create('same',make,len),range(16))),[b'12345']*16)
        self.assertEqual(len(calls),1)
        cache.get_or_create('second',make,len);cache.get_or_create('third',make,len)
        self.assertLessEqual(cache.bytes,10);self.assertLessEqual(len(cache.entries),2)
