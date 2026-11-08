import json
import unittest
import os
from manual_factory.worker import Worker
import tests.test_api as api_tests


class DeliveryTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue
    def save(self,version='V1',revision=1):
        return self.request('PUT',self.base+'/delivery',{'expected_revision':revision,'manual_version':version,'release_date':'2026-11-06','platform_version':'3.0'})
    def test_version_validation_conflict_and_snapshot(self):
        saved=self.save()
        self.assertEqual(saved['config']['delivery']['manual_version'],'V1')
        self.assertEqual(self.request('GET',self.base)['config']['delivery']['manual_version'],'V1')
        self.request('PUT',self.base+'/delivery',{'expected_revision':1,'manual_version':'stale'},status=409)
        self.request('PUT',self.base+'/delivery',{'expected_revision':2,'release_date':'2026-02-30'},status=400)
        job=self.enqueue(['zip'],version=2)
        self.save('V2',2)
        frozen=json.loads((self.settings.storage/'revisions'/job['revision_id']/'revision.json').read_text(encoding='utf-8'))
        self.assertEqual(frozen['delivery']['manual_version'],'V1')
        versions=self.request('GET',self.base+'/revisions')
        self.assertEqual(versions[0]['delivery']['manual_version'],'V1')
        self.assertEqual(versions[0]['jobs'][0]['id'],job['id'])
        self.request('GET',self.base+'/revisions',account='c',status=404)
        Worker(self.settings).run_once()
        import zipfile
        with zipfile.ZipFile(self.service.artifact(self.alice,job['id'],'zip')) as archive:
            self.assertEqual(json.loads(archive.read('manual-build-manifest.json'))['delivery']['manual_version'],'V1')
    def test_report_permissions_download_and_identity(self):
        report=self.request('GET',self.base+'/quality-report')
        self.assertEqual(report['edit_version'],1)
        self.assertEqual(report['visual_qa'],'not_run')
        self.request('GET',self.base+'/quality-report',account='c',status=404)
        response=self.client.get('/api/v1'+self.base+'/quality-report?download=true',headers={'Authorization':'Bearer '+'b'*32})
        self.assertIn('attachment',response.headers['content-disposition'])
        self.assertEqual(response.json()['content_revision_id'],report['content_revision_id'])

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter required')
    def test_word_cover_contains_declared_delivery_fields(self):
        self.save()
        job=self.enqueue(['docx'],version=2)
        Worker(self.settings).run_once()
        from docx import Document
        text='\n'.join(p.text for p in Document(self.service.artifact(self.alice,job['id'],'docx')).paragraphs)
        for value in ('手册版本：V1','发布日期：2026-11-06','适用平台版本：3.0'):
            self.assertIn(value,text)
