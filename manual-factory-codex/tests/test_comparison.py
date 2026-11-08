import unittest
from manual_factory.comparison import compare
from manual_factory.errors import FactoryError
import tests.test_api as api_tests


class ComparisonTests(unittest.TestCase):
    def test_add_remove_edit_and_limit(self):
        self.assertFalse(compare('same','same')['changed'])
        self.assertIn('-old',compare('old\n','new\n')['unified'])
        self.assertFalse(compare(None,'new')['baseline_exists'])
        self.assertFalse(compare('old',None)['project_exists'])
        with self.assertRaises(FactoryError):compare('a'*100001,'')


class ComparisonApiTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    edit=api_tests.ApiTests.edit

    def test_saved_comparison_authorization_and_no_mutation(self):
        path=self.base+'/docs/'+self.doc['id']+'/comparison'
        self.assertFalse(self.request('GET',path)['changed'])
        self.edit('Project content')
        result=self.request('GET',path)
        self.assertTrue(result['changed']);self.assertIn('+Project content',result['unified'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        self.request('GET',path,account='c',status=404)
        self.request('GET',path+'?mode=invalid',status=422)
