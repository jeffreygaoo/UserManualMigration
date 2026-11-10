import unittest
from tests import test_api
from manual_factory.external_links import prefix_target
from manual_factory.errors import FactoryError

class PrefixTests(unittest.TestCase):
    def test_domain_prefix_retains_path_query_fragment(self):
        self.assertEqual(prefix_target('https://www.bitahub.com/help/4001/4115/4152?x=1&y=2#说明','https://www.bitahub.com','https://company.test'),
                         'https://company.test/help/4001/4115/4152?x=1&y=2#%E8%AF%B4%E6%98%8E')
        self.assertEqual(prefix_target('https://HOST.test:443/a?','https://host.test','https://new.test/'),'https://new.test/a?')
        self.assertIsNone(prefix_target('https://host.test:0/a','https://host.test','https://new.test'))
        self.assertEqual(prefix_target('https://host.test','https://host.test','https://new.test/manual/'),'https://new.test/manual/')
    def test_origin_and_path_boundaries(self):
        for value in ('https://www.bitahub.com.evil.test/help/1','https://evil.test/?next=https://www.bitahub.com/help','http://www.bitahub.com/help/1','https://www.bitahub.com/helpful/1'):
            self.assertIsNone(prefix_target(value,'https://www.bitahub.com/help','https://company.test/manual'))
        self.assertEqual(prefix_target('https://www.bitahub.com/help/4001','https://www.bitahub.com/help/','https://company.test/manual/'),'https://company.test/manual/4001')
        self.assertEqual(prefix_target('//host.test/help/1','//host.test/help','//new.test/manual'),'//new.test/manual/1')
    def test_prefix_validation(self):
        for old,new in (('https://host.test?x=1','https://new.test'),('https://host.test','https://new.test#top'),('/inside','https://new.test'),('https://host.test','javascript:alert(1)')):
            with self.assertRaises(FactoryError):prefix_target('https://host.test/a',old,new)

class PrefixApiTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    edit=test_api.ApiTests.edit
    def body(self):
        hits=self.request('GET',self.base+'/external-links')['links']
        return dict(expected_revision=2,occurrence_ids=[h['id'] for h in hits],mode='prefix',old_prefix='https://www.bitahub.com',new_url='https://company.test')
    def test_prefix_preview_apply_skips_unmatched_and_preserves_other_content(self):
        self.edit('[官网](https://www.bitahub.com/help/4001?x=1#top)\n[其他](https://www.bitahub.com.evil.test/help/1)\n[内部](/4001/4105)\n![图](https://www.bitahub.com/img/a.png)')
        body=self.body();plan=self.request('POST',self.base+'/external-links/preview',body)
        self.assertEqual(len(plan['matches']),1);self.assertEqual(len(plan['skipped']),1)
        self.assertEqual(plan['matches'][0]['new_url'],'https://company.test/help/4001?x=1#top')
        self.request('POST',self.base+'/external-links/apply',{**body,'plan_token':plan['plan_token']})
        text=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        for expected in ('[官网](https://company.test/help/4001?x=1#top)','https://www.bitahub.com.evil.test/help/1','[内部](/4001/4105)','![图](https://www.bitahub.com/img/a.png)'):self.assertIn(expected,text)
    def test_mode_and_prefix_are_bound_to_preview(self):
        self.edit('[官网](https://www.bitahub.com/help/4001)')
        body=self.body();plan=self.request('POST',self.base+'/external-links/preview',body)
        for changes in ({'mode':'full'},{'old_prefix':'https://www.bitahub.com/help'},{'new_url':'https://other.test'}):
            self.request('POST',self.base+'/external-links/apply',{**body,**changes,'plan_token':plan['plan_token']},status=409)
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
    def test_no_match_unchanged_and_invalid_prefix_do_not_write(self):
        self.edit('[官网](https://www.bitahub.com/help/4001)')
        body=self.body()
        for changes in ({'old_prefix':'https://else.test'},{'new_url':'https://www.bitahub.com'},{'old_prefix':'https://www.bitahub.com?x=1'},{'mode':'prefix','old_prefix':''}):
            self.request('POST',self.base+'/external-links/preview',{**body,**changes},status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
