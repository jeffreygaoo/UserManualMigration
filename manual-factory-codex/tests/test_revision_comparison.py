import unittest
import tests.test_api as api_tests


class RevisionComparisonTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue
    edit=api_tests.ApiTests.edit
    def test_compare_frozen_content_and_project_scope(self):
        old=self.enqueue(['zip'])['revision_id']
        self.edit('New frozen content')
        new=self.enqueue(['zip'],version=2)['revision_id']
        path=self.base+f'/revision-comparison?before={old}&after={new}'
        result=self.request('GET',path)
        self.assertEqual(result['chapters'][0]['state'],'modified')
        self.assertEqual(result['chapters'][0]['id'],self.doc['id'])
        self.edit('Later mutable content',version=2)
        self.assertEqual(self.request('GET',path),result)
        self.assertEqual(self.request('GET',self.base+f'/revision-comparison?before={old}&after={old}')['chapters'],[])
        self.request('GET',path,account='c',status=404)
        other=self.request('POST','/projects',{'name':'Other','baseline_id':self.baseline},status=201)
        self.request('GET',f"/projects/{other['id']}/revision-comparison?before={old}&after={new}",status=404)
        self.request('GET',self.base+'/revision-comparison?before=invalid&after=invalid',status=400)
