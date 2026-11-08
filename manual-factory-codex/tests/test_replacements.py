import unittest
from manual_factory.replacements import plan,operations
from manual_factory.errors import FactoryError


class ReplacementTests(unittest.TestCase):
    def doc(self,body):
        return dict(id='doc_'+'a'*32,title='Original',file='docs/a.md',body=body,meta={'title':'Original','slug':'/a'})

    def test_selected_matches_only_and_preserve_syntax(self):
        body='standard one standard two\n`standard`\n```py\nx={"standard": 1}\n```\n[standard](https://host/standard(a)standard)\n![standard](/standard.png)\n{{standard}}\n'
        report,changes=plan([self.doc(body)],'standard','项目')
        self.assertEqual(len(report['matches']),3)
        self.assertTrue(report['skipped'])
        result=operations(changes,[report['matches'][1]['id']],'项目')[0]['content']
        self.assertIn('standard one 项目 two',result)
        self.assertIn('x={"standard": 1}',result)
        self.assertIn('![standard](/standard.png)',result)
        self.assertIn('{{standard}}',result)
        self.assertIn('(https://host/standard(a)standard)',result)

    def test_component_attributes_protected_but_children_replaced(self):
        report,_=plan([self.doc('<Widget value="standard">standard</Widget>')],'standard','project')
        self.assertEqual(len(report['skipped']),1)
        self.assertEqual(len(report['matches']),1)

    def test_nested_html_and_tabs_keep_tags_and_expressions_identical(self):
        body='import {Tabs} from "standard";\n\n<Tabs id="standard"><TabItem value="standard">\nstandard **standard**\n<p title="standard">standard <strong>standard</strong></p>\n{flag ? "standard" : data.standard}\n</TabItem></Tabs>\nstandard'
        report,changes=plan([self.doc(body)],'standard','项目')
        self.assertEqual(len(report['matches']),5)
        self.assertEqual(len(report['skipped']),6)
        result=operations(changes,[m['id'] for m in report['matches']],'项目')[0]['content']
        self.assertIn('<Tabs id="standard"><TabItem value="standard">',result)
        self.assertIn('<p title="standard">项目 <strong>项目</strong></p>',result)
        self.assertIn('{flag ? "standard" : data.standard}',result)
        self.assertIn('import {Tabs} from "standard";',result)

    def test_multiline_properties_expressions_and_comments_are_opaque(self):
        body='''export const data = {
 text: "standard",
 nested: {value: "standard"}
};
standard
<Box
 title="standard > name"
 config={{text: "standard", fn: () => ({x: "standard"})}}
>
standard
{/* standard */}
{(() => { const x = /[}]/; const t = `standard ${`${"standard"}`}`; return "standard" })()}
<!-- standard -->
</Box>
standard'''
        report,changes=plan([self.doc(body)],'standard','project')
        self.assertEqual(len(report['matches']),3)
        result=operations(changes,[m['id'] for m in report['matches']],'project')[0]['content']
        self.assertIn('title="standard > name"',result)
        self.assertIn('return "standard"',result)
        self.assertIn('<!-- standard -->',result)

    def test_raw_html_code_and_unfinished_syntax_stay_protected(self):
        for body in ['standard <script>standard</script> standard',
                     'standard <style>standard</style> standard',
                     'standard <pre>standard</pre> standard',
                     'standard <textarea>standard</textarea> standard']:
            report,_=plan([self.doc(body)],'standard','project')
            self.assertEqual(len(report['matches']),2)
        for body in ['standard\n<Box title="standard', 'standard\n{value + "standard"']:
            report,_=plan([self.doc(body)],'standard','project')
            self.assertEqual(len(report['matches']),1)

    def test_admonition_text_and_variable_placeholders(self):
        report,changes=plan([self.doc(':::standard standard\nstandard {{standard}}\n:::')],'standard','project')
        self.assertEqual(len(report['matches']),2)
        result=operations(changes,[m['id'] for m in report['matches']],'project')[0]['content']
        self.assertIn(':::standard project',result)
        self.assertIn('project {{standard}}',result)

    def test_reference_destinations_and_indented_code(self):
        report,changes=plan([self.doc('[standard][standard]\n[standard]: /standard\n    standard\nstandard')],'standard','')
        self.assertEqual(len(report['matches']),2)
        content=operations(changes,[m['id'] for m in report['matches']],'')[0]['content']
        self.assertIn('[][standard]',content)
        self.assertIn('[standard]: /standard',content)
        self.assertIn('    standard',content)

    def test_invalid_requests_and_stale_matches(self):
        for find,replacement in [('', 'a'),('a','a'),('a','<script>'),('a','line\nbreak')]:
            with self.assertRaises(FactoryError): plan([self.doc('a')],find,replacement)
        _,changes=plan([self.doc('abc')],'a','x')
        with self.assertRaises(FactoryError): operations(changes,['forged'],'x')
        with self.assertRaises(FactoryError): plan([self.doc('abc')],'a','x',['doc_'+'b'*32])

    def test_match_limit_requires_narrowing(self):
        with self.assertRaises(FactoryError) as caught: plan([self.doc('x '*2001)],'x','y')
        self.assertEqual(caught.exception.code,'REPLACEMENT_LIMIT')

    def test_attribute_mode_does_not_scan_inside_functional_attributes(self):
        body='''<Widget handler="title='standard'" data-title="standard" config={{label:"standard"}} title="standard">standard</Widget>'''
        report,_=plan([self.doc(body)],'standard','project',include_attributes=True)
        self.assertEqual(len(report['matches']),2)

    def test_quoted_unclosed_and_multiline_code_are_protected(self):
        for body in ['standard\n> ```sh\n> standard\n> ```',
                     'standard\n```sh\nstandard',
                     'standard\n`code\nstandard`']:
            report,_=plan([self.doc(body)],'standard','project')
            self.assertEqual(len(report['matches']),1,body)
