import unittest
from tests import test_api
from manual_factory.reference_risks import link_occurrences
from manual_factory.worker import Worker


class ReferenceLexerTests(unittest.TestCase):
    def test_links_definitions_attributes_and_literals(self):
        text='[直接](</help/billing#price>)\n[引用][bill]\n[bill]: /billing\n<Link to={"/billing#cost"}>价格</Link>\n<img src="/billing"/>\n![图片](/billing)\n`[示例](/billing)`\n<!-- [注释](/billing) -->\n```md\n[代码](/billing)\n```\n{ "[表达式](/billing)" }'
        found=link_occurrences(text)
        self.assertEqual([(label,url) for _,label,url in found],[('直接','/help/billing#price'),('引用','/billing'),('链接','/billing#cost')])


class ReferenceExportTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request

    def scope(self,content='[计费说明](/billing#price)',exclude_source=False):
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':1,'content':content})
        baseline=self.service.baselines(self.admin,self.baseline)
        self.billing=next(d for d in baseline['documents'] if d['slug']=='/billing')
        ids=[self.billing['id']]+([self.doc['id']] if exclude_source else [])
        self.request('PUT',self.base+'/scope',{'expected_revision':2,'excluded_document_ids':ids})
        return self.request('GET',self.base+'/validation')

    def submit(self,token=None,version=3,status=202):
        body={'expected_revision':version,'outputs':['zip']}
        if token is not None:body['reference_confirmation']=token
        return self.request('POST',self.base+'/exports',body,status=status)

    def test_explicit_acceptance_and_frozen_quality_report(self):
        validation=self.scope()
        self.assertTrue(validation['can_export_zip'])
        issue=validation['reference_risks'][0]
        self.assertEqual(issue['target'],'/billing#price')
        self.assertEqual(issue['link_text'],'计费说明')
        self.assertEqual(issue['doc_id'],self.doc['id'])
        self.assertGreater(issue['line'],0)
        self.submit(status=409);self.submit('0'*64,status=409)
        self.assertEqual(self.request('GET',self.base+'/exports'),[])
        job=self.submit(validation['reference_confirmation']);Worker(self.settings).run_once()
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'succeeded')
        report=self.request('GET','/exports/'+job['id']+'/quality-report')
        acceptance=report['reference_risk_acceptance']
        self.assertEqual(acceptance['actor'],'alice')
        self.assertEqual(acceptance['edit_version'],3)
        self.assertEqual(acceptance['issues'],validation['reference_risks'])
        self.assertTrue(acceptance['accepted_at'])
        self.request('PUT',self.base+'/scope',{'expected_revision':3,'excluded_document_ids':[]})
        self.assertEqual(self.request('GET',self.base+'/validation')['reference_risks'],[])
        self.assertEqual(self.request('GET','/exports/'+job['id']+'/quality-report')['reference_risk_acceptance'],acceptance)

    def test_relative_file_links_and_stale_confirmation(self):
        validation=self.scope('[相对路径](../billing/price.md#费用)\n[缺失](missing.md)')
        self.assertEqual(len(validation['reference_risks']),2)
        self.assertEqual({i['code'] for i in validation['reference_risks']},{'REMOVED_REFERENCE','RELATIVE_REFERENCE_MISSING'})
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':3,'content':'[新链接](/billing)'})
        self.submit(validation['reference_confirmation'],version=3,status=409)
        self.submit(validation['reference_confirmation'],version=4,status=409)

    def test_excluded_sources_and_navigation_only_hiding(self):
        validation=self.scope(exclude_source=True)
        self.assertEqual(validation['reference_risks'],[])
        self.submit()

    def test_confirmation_does_not_bypass_missing_image_blocker(self):
        validation=self.scope('[计费](/billing)\n![缺图](/img/missing.png)')
        self.assertFalse(validation['can_export_zip'])
        self.submit(validation['reference_confirmation'],status=400)

    def test_removed_operation_and_navigation_only_metadata(self):
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':1,'content':'[计费](/billing)'})
        baseline=self.service.baselines(self.admin,self.baseline)
        billing=next(d for d in baseline['documents'] if d['slug']=='/billing')
        self.request('PUT',self.base+'/docs/'+billing['id'],{'expected_revision':2,'content':'---\nsidebar_class_name: hidden\n---\nBilling content'})
        self.assertEqual(self.request('GET',self.base+'/validation')['reference_risks'],[])
        self.request('POST',self.base+'/ops',{'expected_revision':3,'operations':[{'op':'REMOVE','doc_id':billing['id']}]})
        self.assertEqual(len(self.request('GET',self.base+'/validation')['reference_risks']),1)
