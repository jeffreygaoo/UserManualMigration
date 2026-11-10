import unittest
from tests import test_api

class VariableRetirementTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def test_variable_edit_endpoint_removed_without_changing_project(self):
        response=self.client.put('/api/v1'+self.base+'/variables',json={'expected_revision':1,'values':{'PLATFORM':'Unexpected'}},headers={'Authorization':'Bearer '+'b'*32})
        self.assertIn(response.status_code,(404,405))  # Static frontend mount may handle unknown paths.
        self.assertNotIn('/api/v1/projects/{project_id}/variables',self.app.openapi()['paths'])
        project=self.request('GET',self.base)
        self.assertEqual(project['edit_version'],1)
        self.assertEqual(project['config']['variables'],{})
