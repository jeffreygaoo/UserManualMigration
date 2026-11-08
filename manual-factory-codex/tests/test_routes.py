import unittest
from manual_factory.routes import rewrite_links,validate_slug
from manual_factory.errors import FactoryError


class RouteTests(unittest.TestCase):
    def test_references_and_static_links_update_without_changing_code(self):
        source='''[plain](/old#part)
[ref]: /help/old?x=1
<Link to={'/old'}>Text</Link>
<Box handler="href='/old'"/>
{"href='/old'"}
`[example](/old)`
'''
        changed=rewrite_links(source,{'/old':'a'},{'a':'/new'},'/help/')
        self.assertIn('[plain](/new#part)',changed)
        self.assertIn('[ref]: /help/new?x=1',changed)
        self.assertIn("to={'/new'}",changed)
        self.assertIn('handler="href=\'/old\'"',changed)
        self.assertIn('{"href=\'/old\'"}',changed)
        self.assertIn('`[example](/old)`',changed)

    def test_slug_validation(self):
        self.assertEqual(validate_slug('/a/b/'),'/a/b')
        for value in ['//host','/a/../b','https://host','/a?token=x','/a#x']:
            with self.assertRaises(FactoryError):validate_slug(value)
