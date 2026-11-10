import unittest
from tests import test_api
from manual_factory.external_links import occurrences,destination
from manual_factory.errors import FactoryError

class LinkParserTests(unittest.TestCase):
    def test_static_links_and_protected_syntax(self):
        body="""[官网](https://www.bitahub.com/a(b) "title")
[内部](/4001/4105) [相对](../intro.md) [锚点](#test)
![截图](https://images.test/a.png)
~~~md
[示例](https://code.test)
~~~
<!-- [hidden](https://comment.test) -->
<a href="https://html.test/?a=1&amp;b=2">官网</a>
<Link to={'https://component.test?a=1&b=2'}>组件</Link>
<Link href={someVariable}>动态</Link>
<https://auto.test> https://bare.test/path.
{ '[隐藏](https://expression.test)' }
"""
        body+=chr(96)+'https://inline.test'+chr(96)
        hits,warnings=occurrences(body);urls=[h['url'] for h in hits]
        self.assertEqual(set(urls),{'https://www.bitahub.com/a(b)','https://html.test/?a=1&b=2','https://component.test?a=1&b=2','https://auto.test','https://bare.test/path'})
        self.assertEqual(len(urls),5);self.assertEqual(len(warnings),1)
        self.assertEqual(next(h for h in hits if h['url'].startswith('https://component'))['kind'],'js_attribute')
        self.assertEqual(occurrences('![图](https://image.test "title )")')[0],[])
    def test_reference_occurrences_do_not_include_images_or_unused_definitions(self):
        body='[官网][home] [另一处][home] ![图][home] [home]\n\n[home]: https://shared.test/a\n[unused]: https://unused.test\n'
        hits,_=occurrences(body);self.assertEqual(len(hits),3)
        self.assertTrue(all(h['kind']=='reference' for h in hits))
        self.assertEqual([body[h['edit_start']:h['edit_end']] for h in hits],['[官网][home]','[另一处][home]','[home]'])
    def test_nested_labels_escaped_urls_and_url_validation(self):
        hits,_=occurrences(r'[**复杂 [标签]**](https://example.test/a\(b\)) [协议相对](//host.test/x)')
        self.assertEqual([h['url'] for h in hits],['https://example.test/a(b)','//host.test/x'])
        for url in ('/inside','javascript:alert(1)','mailto:a@b.test','https://a.test/ white','https://u:p@a.test','https://a.test:bad'):
            with self.assertRaises(FactoryError):destination(url)
        self.assertEqual(destination('https://a.test/a(b)?x=1&y=2'),'https://a.test/a%28b%29?x=1&y=2')

class ExternalLinkApiTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    edit=test_api.ApiTests.edit
    def scan(self,account='b',removed=False,status=200):
        return self.request('GET',self.base+'/external-links?include_removed='+str(removed).lower(),account=account,status=status)
    def preview(self,hits,url='https://new.test/?a=1&b=2',version=2,account='b',status=200):
        return self.request('POST',self.base+'/external-links/preview',{'expected_revision':version,'occurrence_ids':[h['id'] for h in hits],'new_url':url},account,status)
    def apply(self,hits,plan,url='https://new.test/?a=1&b=2',version=2,status=200):
        return self.request('POST',self.base+'/external-links/apply',{'expected_revision':version,'occurrence_ids':[h['id'] for h in hits],'new_url':url,'plan_token':plan['plan_token']},status=status)
    def test_selected_shared_reference_does_not_change_images_or_other_occurrences(self):
        self.edit('[one][home] [two][home] ![image][home]\n\n[home]: https://shared.test/a\n[inside](/4001/4105)\n')
        hits=self.scan()['links'];self.assertEqual(len(hits),2)
        plan=self.preview(hits[:1]);self.apply(hits[:1],plan)
        result=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('[one](<https://new.test/?a=1&b=2>)',result);self.assertIn('[two][home]',result)
        self.assertIn('![image][home]',result);self.assertIn('[home]: https://shared.test/a',result);self.assertIn('[inside](/4001/4105)',result)
        self.assertEqual({h['url'] for h in self.scan()['links']},{'https://shared.test/a','https://new.test/?a=1&b=2'})
    def test_preview_tampering_stale_revision_and_html_encoding(self):
        self.edit('[one](https://old.test) <a href="https://html.test">HTML</a>')
        hits=self.scan()['links'];plan=self.preview(hits)
        self.apply(hits,{**plan,'plan_token':'0'*64},status=409)
        self.assertIn('old.test',self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])
        self.apply(hits,plan)
        result=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('href="https://new.test/?a=1&amp;b=2"',result);self.apply(hits,plan,status=409)
    def test_scope_permission_and_archive_guards(self):
        self.edit('[external](https://old.test)')
        self.scan('c',status=404)
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},'a')
        self.preview(self.scan('d')['links'],account='d',status=403)
        self.request('PUT',self.base+'/scope',{'expected_revision':2,'excluded_document_ids':[self.doc['id']]})
        self.assertEqual(self.scan()['links'],[])
        hidden=self.scan(removed=True)['links'];self.assertEqual(len(hidden),1);self.assertFalse(hidden[0]['editable'])
        self.preview(hidden,version=3,status=409)
        self.request('PUT',self.base+'/scope',{'expected_revision':3,'excluded_document_ids':[]})
        self.request('PUT',self.base+'/archive',{'expected_revision':4,'archived':True})
        self.preview(self.scan()['links'],version=5,status=403)
    def test_reference_title_retained(self):
        self.edit('[one][home] [two][home]\n\n[home]: https://shared.test "original title"\n')
        hits=self.scan()['links'];plan=self.preview(hits[:1]);self.apply(hits[:1],plan)
        text=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('[one](<https://new.test/?a=1&b=2> "original title")',text)
        self.assertIn('[two][home]',text)
    def test_multi_document_selection_commits_once_and_preserves_baseline(self):
        self.edit('[first](https://old.test)')
        other=next(d for d in self.service.baselines(self.admin,self.baseline)['documents'] if d['id']!=self.doc['id'])
        self.request('PUT',self.base+'/docs/'+other['id'],{'expected_revision':2,'content':'[second](https://old.test)'})
        hits=self.scan()['links'];self.assertEqual(len(hits),2)
        plan=self.preview(hits,version=3);self.assertEqual(plan['chapter_count'],2)
        result=self.apply(hits,plan,version=3);self.assertEqual(result['edit_version'],4)
        for hit in hits:
            self.assertIn('new.test',self.request('GET',self.base+'/docs/'+hit['doc_id'])['draft_content'])
        with self.service.db.read() as con:
            self.assertEqual(con.execute('SELECT count(*) FROM overrides WHERE project_id=? AND edit_version=4',(self.pid,)).fetchone()[0],2)
