import unittest
from tests import test_api as fixtures
from manual_factory.replacements import plan,operations
from manual_factory.errors import FactoryError


class CaseMatchingTests(unittest.TestCase):
    def doc(self,body):return dict(id='doc_'+'a'*32,title='Example',file='docs/example.md',body=body,meta={'title':'Example','slug':'/example'})

    def test_default_matches_case_variants_and_keeps_real_preview_text(self):
        body='Bitahub BitaHub bitahub BITAHUB'
        report,changes=plan([self.doc(body)],'bitahub','Project')
        self.assertTrue(report['ignore_case'])
        self.assertEqual([m['matched_text'] for m in report['matches']],body.split())
        for match in report['matches']:self.assertIn(match['matched_text'],match['before'])
        content=operations(changes,[m['id'] for m in report['matches']],'Project')[0]['content']
        self.assertIn('Project Project Project Project',content)

    def test_case_sensitive_and_mode_specific_ids(self):
        docs=[self.doc('Bitahub bitahub')]
        folded,_=plan(docs,'bitahub','Project');exact,changes=plan(docs,'bitahub','Project',ignore_case=False)
        self.assertEqual([m['matched_text'] for m in exact['matches']],['bitahub'])
        self.assertTrue(set(m['id'] for m in folded['matches']).isdisjoint(m['id'] for m in exact['matches']))
        with self.assertRaises(FactoryError):operations(changes,[folded['matches'][-1]['id']],'Project')

    def test_protected_regions_and_uppercase_url_schemes_stay_unchanged(self):
        body='BitaHub\n`BITAHUB`\n```txt\nbitahub\n```\n[BITAHUB](HTTPS://host/BitaHub)\n![BitaHub](/img/BITAHUB.png)\nHTTPS://host/BITAHUB\nHtTpS://host/Bitahub\n{{BITAHUB}}\n'
        report,changes=plan([self.doc(body)],'bitahub','Project')
        self.assertEqual(len(report['matches']),2)
        content=operations(changes,[m['id'] for m in report['matches']],'Project')[0]['content']
        for protected in ('`BITAHUB`','bitahub\n```','(HTTPS://host/BitaHub)','![BitaHub](/img/BITAHUB.png)','HTTPS://host/BITAHUB','HtTpS://host/Bitahub','{{BITAHUB}}'):
            self.assertIn(protected,content)
        self.assertTrue(any('BITAHUB' in m['context'] for m in report['skipped']))

    def test_literal_punctuation_unicode_and_selective_replacement(self):
        body='说明😀 BitaHub.com BITAHUB.COM BitahubXcom'
        report,changes=plan([self.doc(body)],'bitahub.com','项目平台')
        self.assertEqual(len(report['matches']),2)
        content=operations(changes,[report['matches'][1]['id']],'项目平台')[0]['content']
        self.assertIn('说明😀 BitaHub.com 项目平台 BitahubXcom',content)

    def test_optional_static_attribute_text_uses_same_mode(self):
        body='<Widget title="BITAHUB" href="/BitaHub" data-code="bitahub">BitaHub</Widget>'
        report,changes=plan([self.doc(body)],'bitahub','Project',include_attributes=True)
        self.assertEqual(len(report['matches']),2)
        content=operations(changes,[m['id'] for m in report['matches']],'Project')[0]['content']
        self.assertIn('title="Project"',content);self.assertIn('href="/BitaHub"',content);self.assertIn('data-code="bitahub"',content)


class CaseAPITests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    edit=fixtures.ApiTests.edit

    def test_default_preview_apply_and_case_sensitive_setting(self):
        self.edit('Bitahub BitaHub bitahub BITAHUB')
        payload=dict(expected_revision=2,find='bitahub',replacement='Project')
        folded=self.request('POST',self.base+'/replacements/preview',payload)
        self.assertEqual(len(folded['matches']),4);self.assertTrue(folded['ignore_case'])
        exact=self.request('POST',self.base+'/replacements/preview',dict(payload,ignore_case=False))
        self.assertEqual(len(exact['matches']),1);self.assertFalse(exact['ignore_case'])
        rejected=self.request('POST',self.base+'/replacements/apply',dict(payload,ignore_case=False,match_ids=[folded['matches'][2]['id']]),status=400)
        self.assertEqual(rejected['error']['code'],'REPLACEMENT_STALE');self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        self.request('POST',self.base+'/replacements/apply',dict(payload,ignore_case=False,match_ids=[exact['matches'][0]['id']]))
        result=self.request('GET',self.base+'/docs/'+self.doc['id']);self.assertIn('Bitahub BitaHub Project BITAHUB',result['draft_content'])

    def test_query_setting_changes_require_a_new_preview_and_undo_preserves_header(self):
        self.edit('---\ntitle: Getting started\nslug: /start\ndescription: Keep this header\n---\n\nBitahub bitahub')
        payload=dict(expected_revision=2,find='bitahub',replacement='Project',ignore_case=True)
        preview=self.request('POST',self.base+'/replacements/preview',payload)
        rejected=self.request('POST',self.base+'/replacements/apply',dict(payload,replacement='Different',match_ids=[preview['matches'][0]['id']]),status=400)
        self.assertEqual(rejected['error']['code'],'REPLACEMENT_STALE')
        self.request('POST',self.base+'/replacements/apply',dict(payload,match_ids=[preview['matches'][0]['id']]))
        current=self.request('GET',self.base+'/docs/'+self.doc['id']);self.assertIn('description: Keep this header',current['draft_content'])
        self.request('POST',self.base+'/replacements/undo',dict(expected_revision=3))
        restored=self.request('GET',self.base+'/docs/'+self.doc['id']);self.assertIn('Bitahub bitahub',restored['draft_content']);self.assertIn('description: Keep this header',restored['draft_content'])


if __name__=='__main__':unittest.main()
