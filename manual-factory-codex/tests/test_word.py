import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from docx import Document
from docx.oxml.ns import qn
from PIL import Image

from manual_factory.errors import FactoryError
from manual_factory.exporters import word_export, export_batch
from manual_factory.importers import import_local
from manual_factory.overlay import merge
from manual_factory.storage import read_snapshot, canonical, digest
from manual_factory.word_templates import current_template, load_template, ROOT
from manual_factory.template_manager import load_template_id
from tests.support import fixture


class TemplateTests(unittest.TestCase):
    def test_template_integrity_and_styles(self):
        identity,data=load_template()
        self.assertEqual(identity,current_template())
        document=Document(io.BytesIO(data))
        self.assertAlmostEqual(document.sections[0].page_width.cm,20.99,places=2)
        self.assertEqual(document.styles['Normal'].font.size.pt,12)
        self.assertEqual(document.styles['Normal'].element.rPr.rFonts.get(qn('w:eastAsia')),'宋体')
        for level in range(1,10):
            fonts=document.styles['Heading '+str(level)].element.rPr.rFonts
            self.assertEqual(fonts.get(qn('w:eastAsia')),'宋体')
            self.assertFalse(any(key.lower().endswith('theme') for key in fonts.attrib))
        self.assertTrue(document.styles['Heading 1'].paragraph_format.page_break_before)
        self.assertTrue(any('{{WORD_TOC}}'==p.text for p in document.paragraphs))
        self.assertIn('{{PROJECT_NAME}}','\n'.join(p.text for p in document.paragraphs))
        self.assertFalse(document.styles['Title'].element.xpath('.//w:pBdr'))
        self.assertFalse(document.styles['Subtitle'].font.italic)

    def test_missing_changed_and_untrusted_template_rejected(self):
        for identity in ({**current_template(),'sha256':'0'*64}, {'id':'../../outside'},
                         {**current_template(),'renderer_version':999}):
            with self.subTest(identity=identity), self.assertRaises(FactoryError):
                load_template(identity)
        with tempfile.TemporaryDirectory() as temporary, patch('manual_factory.word_templates.ROOT',Path(temporary)):
            with self.assertRaises(FactoryError) as caught: load_template()
            self.assertEqual(caught.exception.code,'WORD_TEMPLATE_MISSING')

    def test_pinned_version_survives_default_template_change(self):
        pinned=current_template()
        with patch('manual_factory.word_templates.CURRENT','manual-zh-v99'):
            self.assertEqual(load_template(pinned)[0],pinned)
            with self.assertRaises(FactoryError): current_template()


@unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
class WordTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory()
        self.root=Path(self.temporary.name)
        source=fixture(self.root/'source')
        self.baseline=import_local(source,self.root/'storage',[self.root])
        _,self.files=read_snapshot(self.root/'storage',self.baseline['id'])
        self.chapter=next(d for d in self.baseline['documents'] if d['slug']=='/start')

    def tearDown(self): self.temporary.cleanup()

    def render(self,body,assets=None):
        project={'name':'中文项目','baseline_id':self.baseline['id'],'customer':'示例客户','platform_name':'示例平台',
                 'operations':[{'op':'OVERRIDE','doc_id':self.chapter['id'],'content':body}]}
        project['word_template']=load_template_id('manual-zh-v3')
        revision,files=merge(self.baseline,self.files,project)
        if assets: files.update(assets)
        target=self.root/'test.docx'
        report=word_export(revision,files,target,os.environ['FACTORY_TEST_NODE'],os.environ['FACTORY_TEST_PACKAGES'])
        return Document(target),report,revision

    def test_cover_metadata_template_and_no_duplicate_title(self):
        doc,report,revision=self.render('# Getting started\n\n正文内容。')
        text='\n'.join(p.text for p in doc.paragraphs)
        self.assertNotIn('{{',text)
        self.assertIn('客户：示例客户',text)
        self.assertIn('平台：示例平台',text)
        self.assertEqual(sum(p.text=='Getting started' for p in doc.paragraphs),1)
        self.assertEqual(report['template'],revision['word_template'])
        self.assertIn('中文项目',doc.sections[0].header.paragraphs[0].text)

    def test_long_code_balanced_groups_and_readable_navigation(self):
        source='\n'.join('line_'+str(i) for i in range(46))
        doc,report,_=self.render('```python\n'+source+'\n```\n\n![image.png](/img/screen.png)')
        groups=[p for p in doc.paragraphs if p.style.name=='Factory Code']
        self.assertEqual('\n'.join(p.text for p in groups),source)
        self.assertTrue(all(p.paragraph_format.keep_together for p in groups))
        self.assertTrue(all(len(p.text.splitlines())>1 for p in groups))
        self.assertTrue(any(p.text=='图 1' for p in doc.paragraphs))
        self.assertFalse(any('{{CHAPTER_NAVIGATION}}' in p.text for p in doc.paragraphs))
        self.assertEqual(report['toc'],'static_chapter_links_no_page_numbers')

    def test_old_frozen_revision_uses_legacy_renderer(self):
        revision,files=merge(self.baseline,self.files,{'name':'Legacy','baseline_id':self.baseline['id']})
        del revision['word_template']; del revision['word_metadata']
        revision.pop('revision_id')
        revision['revision_id']='rev_'+digest(canonical(revision))[:32]
        target=self.root/'legacy.docx'
        report=word_export(revision,files,target,os.environ['FACTORY_TEST_NODE'],os.environ['FACTORY_TEST_PACKAGES'])
        self.assertNotIn('template',report)
        self.assertTrue(any(p.text=='Contents' for p in Document(target).paragraphs))

    def test_missing_pinned_template_fails_word_without_losing_zip(self):
        revision,files=merge(self.baseline,self.files,{'name':'Pinned','baseline_id':self.baseline['id']})
        with patch('manual_factory.word_templates.ROOT',self.root/'missing'):
            result=export_batch(self.root/'storage',self.baseline,revision,files,['zip','docx'],os.environ['FACTORY_TEST_NODE'],os.environ['FACTORY_TEST_PACKAGES'])
        self.assertEqual(result['state'],'partial_success')
        self.assertEqual(result['artifacts']['zip']['state'],'succeeded')
        self.assertEqual(result['artifacts']['docx']['error']['code'],'WORD_TEMPLATE_MISSING')

    def test_nested_lists_reset_numbering_and_preserve_code(self):
        doc,_,_=self.render('1. 第一项\n   1. 子步骤\n   2. 另一子步骤\n2. 第二项\n\n文字分隔\n\n1. 新流程\n\n```sh\necho "hello"\n```')
        first=next(p for p in doc.paragraphs if p.text=='第一项')
        nested=next(p for p in doc.paragraphs if p.text=='子步骤')
        restart=next(p for p in doc.paragraphs if p.text=='新流程')
        self.assertGreater(nested.paragraph_format.left_indent,first.paragraph_format.left_indent)
        self.assertNotEqual(first._p.pPr.numPr.numId.val,restart._p.pPr.numPr.numId.val)
        code=next(p for p in doc.paragraphs if 'echo "hello"' in p.text)
        self.assertEqual(code.style.name,'Factory Code')

    def test_non_one_list_start_reaches_word_numbering(self):
        doc,_,_=self.render('5. 第五步\n6. 第六步\n\n分隔段落\n\n1. 重新开始')
        starts={node.get(qn('w:val')) for node in doc.part.numbering_part.element.xpath('.//w:abstractNum/w:lvl/w:start')}
        fifth=next(p for p in doc.paragraphs if p.text=='第五步')
        fresh=next(p for p in doc.paragraphs if p.text=='重新开始')
        self.assertIn('5',starts)
        self.assertNotIn('6',starts)
        self.assertNotEqual(fifth._p.pPr.numPr.numId.val,fresh._p.pPr.numPr.numId.val)

    def test_external_internal_and_rejected_links(self):
        doc,report,_=self.render('[网站](https://example.invalid/help) [计费](/billing) [拒绝](javascript:alert)')
        links=doc.element.xpath('.//w:hyperlink')
        self.assertEqual(len(links),2+len(self.baseline['documents']))
        self.assertTrue(any(link.get(qn('w:anchor')) for link in links))
        self.assertTrue(any(d['code']=='WORD_LINK_REJECTED' for d in report['diagnostics']))
        self.assertFalse(any(rel.target_ref.startswith('javascript:') for rel in doc.part.rels.values()))

    def test_list_paragraphs_and_nested_blocks_preserve_order(self):
        doc,report,_=self.render('<ol><li><p>第一段</p><p>第二段</p><ul><li>子项目</li></ul><p>第三段</p></li></ol>')
        selected=[p.text for p in doc.paragraphs if p.text in ('第一段','第二段','子项目','第三段')]
        self.assertEqual(selected,['第一段','第二段','子项目','第三段'])
        self.assertFalse(any(d['code']=='WORD_LIST_PARAGRAPH_STATIC' for d in report['diagnostics']))

    def test_real_html_cells_and_merged_table(self):
        body='<table><tr><th>状态</th><th>说明</th><th>操作</th></tr><tr><td rowspan="2">运行</td><td colspan="2"><p>内容保留</p><ul><li>操作甲</li><li>操作乙</li></ul></td></tr><tr><td colspan="1" rowspan="1">正常</td><td>停止</td></tr></table>'
        doc,_,_=self.render(body)
        table=doc.tables[0]
        self.assertEqual(table.cell(1,0)._tc,table.cell(2,0)._tc)
        self.assertEqual(table.cell(1,1)._tc,table.cell(1,2)._tc)
        self.assertIn('操作甲',table.cell(1,1).text)
        self.assertTrue(table.rows[0]._tr.xpath('./w:trPr/w:tblHeader'))
        self.assertEqual(table.cell(0,0)._tc.xpath('./w:tcPr/w:shd')[0].get(qn('w:fill')),'243B53')

    def test_large_screenshot_caption_and_bounds(self):
        data=io.BytesIO(); Image.new('RGB',(3000,500),'white').save(data,format='PNG')
        doc,report,_=self.render('![截图说明](/img/screen.png)',{'static/img/screen.png':data.getvalue()})
        picture=doc.inline_shapes[0]
        self.assertLessEqual(picture.width.cm,17.4)
        self.assertLessEqual(picture.height.cm,12.01)
        self.assertTrue(any(p.text=='图 1  截图说明' for p in doc.paragraphs))
        self.assertTrue(any(d['code']=='WORD_IMAGE_DOWNSAMPLED' for d in report['diagnostics']))

    def test_short_command_stays_with_introduction(self):
        doc,_,_=self.render('<p>结束进程：</p><pre>kill -9 PID</pre>')
        introduction=next(p for p in doc.paragraphs if p.text=='结束进程：')
        self.assertTrue(introduction.paragraph_format.keep_with_next)

    def test_unsafe_dimensions_and_spans_fail_explicitly(self):
        with self.assertRaises(FactoryError) as caught:
            self.render('<table><tr><td colspan="99999">x</td></tr></table>')
        self.assertEqual(caught.exception.code,'TABLE_LIMIT')
        data=io.BytesIO(); Image.new('1',(7000,6000)).save(data,format='PNG')
        with self.assertRaises(FactoryError) as caught:
            self.render('![过大](/img/screen.png)',{'static/img/screen.png':data.getvalue()})
        self.assertEqual(caught.exception.code,'IMAGE_LIMIT')


if __name__=='__main__': unittest.main()
