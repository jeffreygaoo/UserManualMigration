import unittest
from tests import test_api as fixtures


class ArticleReceiptReadTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def test_document_reads_saved_time_with_an_open_connection(self):
        route=self.base+'/docs/'+self.doc['id']
        initial=self.request('GET',route)
        self.assertIsNone(initial['last_saved_at'])
        self.request('PUT',route,dict(expected_revision=1,content='| Header |\n| --- |\n| Saved |'))
        saved=self.request('GET',route)
        self.assertEqual(saved['edit_version'],2)
        self.assertTrue(saved['last_saved_at'])
        self.assertIn('Saved',saved['draft_content'])


if __name__=='__main__':unittest.main()
