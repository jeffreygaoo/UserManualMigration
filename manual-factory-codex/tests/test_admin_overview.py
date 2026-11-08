import unittest
import tests.test_api as api_tests


class AdminOverviewTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue
    def test_admin_only_and_queue_summary(self):
        self.request('GET','/system/overview',account='b',status=403)
        job=self.enqueue(['zip'])
        report=self.request('GET','/system/overview',account='a')
        self.assertEqual(report['job_counts']['queued'],1)
        self.assertEqual(report['recent_jobs'][0]['id'],job['id'])
        self.assertGreater(report['storage']['used_bytes'],0)
        self.assertFalse(report['retention']['automatic'])
        self.assertNotIn('token',str(report))
