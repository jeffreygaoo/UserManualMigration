import io
import copy
import unittest
import zipfile
from docx import Document
from docx.oxml.ns import qn
from tests.test_template_management import ManagedTemplateTests
from manual_factory.word_templates import load_template
from manual_factory.template_manager import load_template_id


class OperationManualTemplateTests(unittest.TestCase):
    setUp=ManagedTemplateTests.setUp
    tearDown=ManagedTemplateTests.tearDown
    request=ManagedTemplateTests.request
    catalog=ManagedTemplateTests.catalog
    select=ManagedTemplateTests.select
    raw=ManagedTemplateTests.raw

    def test_format_only_resource_and_selectable_identity(self):
        item=next(t for t in self.catalog()['templates'] if t['id']=='manual-zh-v4')
        self.assertEqual(item['name'],'内置用户操作手册');self.assertEqual(item['version'],1)
        self.assertEqual(item['settings']['styles']['Normal']['font'],'宋体')
        self.assertEqual(item['settings']['styles']['Normal']['size'],12)
        identity,data=load_template(load_template_id('manual-zh-v4'));doc=Document(io.BytesIO(data))
        self.assertAlmostEqual(doc.sections[0].left_margin.cm,3.175,places=2)
        self.assertAlmostEqual(doc.sections[0].top_margin.cm,2.54,places=2)
        self.assertEqual([doc.styles[f'Heading {i}'].font.size.pt for i in range(1,4)],[18,15,14])
        self.assertEqual(len(doc.inline_shapes),0)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertFalse(any(n.startswith('word/media/') for n in archive.namelist()))
        self.assertEqual(self.select('manual-zh-v4')['config']['word_template'],identity)
        self.assertEqual(self.catalog()['default_id'],'manual-zh-v3')

    def test_sample_and_derived_version_preserve_outline_and_black_tables(self):
        item=next(t for t in self.catalog()['templates'] if t['id']=='manual-zh-v4')
        custom=self.request('POST','/word-templates',dict(name='操作手册派生',parent_id=item['id'],settings=copy.deepcopy(item['settings'])),account='a',status=201)
        for template_id in (item['id'],custom['id']):
            data=self.raw('/word-templates/'+template_id+'/sample','POST');doc=Document(io.BytesIO(data))
            self.assertIn('Factory Table Header',doc.styles)
            self.assertIsNotNone(doc.styles['Heading 1'].element.find('w:pPr/w:numPr',doc.styles.element.nsmap))
            self.assertGreaterEqual(len(doc.tables),2)
            self.assertFalse(any('{{' in p.text for p in doc.paragraphs))
            self.assertFalse(any('{{' in p.text for t in doc.tables for r in t.rows for c in r.cells for p in c.paragraphs))
            heading=next(p for p in doc.paragraphs if p.style.name=='Heading 1')
            self.assertTrue(heading.text)
            self.assertEqual(doc.styles['TOC Heading'].element.xpath('./w:pPr/w:numPr/w:numId')[0].get(qn('w:val')),'0')
            table=doc.tables[1]
            self.assertTrue(all(n.get(qn('w:fill'))=='FFFFFF' for n in table._tbl.xpath('.//w:shd')))
            header=table.rows[0].cells[0].paragraphs[0]
            self.assertTrue(all(str(run.font.color.rgb)=='000000' for run in header.runs))
