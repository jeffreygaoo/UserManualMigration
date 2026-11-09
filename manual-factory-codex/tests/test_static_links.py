import base64
import unittest
import zipfile
from tests import test_api
from tests.support import png
from manual_factory.static_links import normalize_static_links
from manual_factory.worker import Worker


class StaticLinkTests(unittest.TestCase):
    def test_markdown_destinations_preserve_suffix_and_format(self):
        body='![截图](</help/img/a%20b.png?x=1#zoom> "标题")\n[原图](/help/img/a%20b.png)\n[shot]: /help/img/a%20b.png "标题"'
        actual=normalize_static_links(body,'/help/',{'static/img/a b.png'})
        self.assertEqual(actual,body.replace('/help/img/','/img/'))

    def test_literals_jsx_external_missing_and_real_prefixed_asset_unchanged(self):
        cases=['```md\n![x](/help/img/a.png)\n```','`![x](/help/img/a.png)`',
               '<!-- ![x](/help/img/a.png) -->','<Demo value="![x](/help/img/a.png)" />',
               '<img src="/help/img/a.png" />','{ "![x](/help/img/a.png)" }',
               '![x](https://host/help/img/a.png)','![x](//host/help/img/a.png)',
               '![x](/helpful/img/a.png)','![x](/help/img/missing.png)',
               '    ![x](/help/img/a.png)','~~~md\n![x](/help/img/a.png)\n~~~']
        for body in cases:
            with self.subTest(body=body):self.assertEqual(normalize_static_links(body,'/help/',{'static/img/a.png'}),body)
        body='![x](/help/img/a.png)'
        self.assertEqual(normalize_static_links(body,'/help/',{'static/img/a.png','static/help/img/a.png'}),body)
        self.assertEqual(normalize_static_links(body,'/',{'static/img/a.png'}),body)


class StaticLinkApiTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    enqueue=test_api.ApiTests.enqueue

    def test_subpath_upload_reuse_and_legacy_export(self):
        config=self.source/'docusaurus.config.js'
        config.write_text(config.read_text().replace("baseUrl:'/'","baseUrl:'/help/'"))
        inherited=self.source/'docs/billing/price.md'
        inherited.write_text(inherited.read_text()+'\n![Inherited](/help/img/screen.png)\n',encoding='utf-8')
        inherited_bytes=inherited.read_bytes()
        imported=self.request('POST','/sources/import/local',{'display_name':'Subpath fixture','directory':str(self.source)},'a',201)
        project=self.request('POST','/projects',{'name':'Subpath','baseline_id':imported['baseline_id']},status=201)
        self.pid=project['id'];self.base='/projects/'+self.pid
        manifest=self.service.baselines(self.admin,imported['baseline_id'])
        doc=next(d for d in manifest['documents'] if d['slug']=='/start')
        image=self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(png('red')).decode()},status=201)
        self.assertEqual(image['url'],'/'+image['resource'][7:])
        record=next(a for a in self.request('GET',self.base+'/assets/catalog') if a['resource']==image['resource'])
        reference=self.request('POST',self.base+'/assets/reference',{'expected_revision':2,'image_id':record['id'],'doc_id':doc['id']})
        self.assertEqual(reference['url'],image['url'])
        original='![legacy](/help'+image['url']+')\n\n`/help'+image['url']+'`'
        self.request('PUT',self.base+'/docs/'+doc['id'],{'expected_revision':2,'content':original})
        job=self.enqueue(['zip','docx'],version=3);Worker(self.settings).run_once()
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'succeeded')
        with zipfile.ZipFile(self.service.artifact(self.alice,job['id'],'zip')) as z:
            body=z.read(doc['file']).decode()
            self.assertIn('![legacy]('+image['url']+')',body)
            self.assertIn('`/help'+image['url']+'`',body)
            self.assertIn(image['resource'],z.namelist())
            self.assertIn(b'![Inherited](/img/screen.png)',z.read('docs/billing/price.md'))
            self.assertIn("baseUrl:'/help/'",z.read('docusaurus.config.js').decode())
        with zipfile.ZipFile(self.service.artifact(self.alice,job['id'],'docx')) as z:
            self.assertTrue(any(p.startswith('word/media/') for p in z.namelist()))
        self.assertIn(original,self.request('GET',self.base+'/docs/'+doc['id'])['draft_content'])
        self.assertEqual(inherited.read_bytes(),inherited_bytes)
