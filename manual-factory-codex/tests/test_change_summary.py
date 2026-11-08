import unittest
import tests.test_api as api_tests


class ChangeSummaryTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    edit=api_tests.ApiTests.edit
    def test_summary_tracks_saved_changes_and_permissions(self):
        path=self.base+'/change-summary'
        self.assertEqual(self.request('GET',path)['chapters'],[])
        self.edit('Project changed')
        report=self.request('GET',path)
        self.assertEqual(report['counts']['overridden'],1)
        self.assertEqual(report['chapters'][0]['id'],self.doc['id'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        self.request('GET',path,account='c',status=404)
        self.request('POST',self.base+'/ops',{'expected_revision':2,'operations':[{'op':'REMOVE','doc_id':self.doc['id']}]})
        self.assertEqual(self.request('GET',path)['counts']['removed'],1)
