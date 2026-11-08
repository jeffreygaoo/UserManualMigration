import json
import unittest
import tests.test_api as api_tests
from manual_factory.worker import Worker


class FrozenQualityTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue
    edit=api_tests.ApiTests.edit
    def test_frozen_report_is_immutable_authorized_and_checked(self):
        job=self.enqueue(['zip']);Worker(self.settings).run_once()
        path=self.service.frozen_quality_report(self.alice,job['id'])
        original=path.read_bytes();report=json.loads(original)
        self.assertEqual(report['word_check'],'not_requested')
        self.edit('Later draft')
        self.assertEqual(self.service.frozen_quality_report(self.alice,job['id']).read_bytes(),original)
        self.request('GET','/exports/'+job['id']+'/quality-report',account='c',status=404)
        path.write_bytes(b'corrupt')
        self.request('GET','/exports/'+job['id']+'/quality-report',status=409)
