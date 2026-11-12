import io,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from docx import Document
from manual_factory.word_outline import outline
from manual_factory.word_renderer import render_word
from manual_factory.word_templates import current_template

def article(id,file,title,body=''):
    return dict(id=id,file=file,title=title,slug='/'+id,body=body,sha256=id,module=file.split('/')[1])

class NativeTOCTests(unittest.TestCase):
    def test_hierarchy_intro_link_and_scope(self):
        docs=[article('intro','docs/guide/index.md','介绍'),article('upload','docs/guide/storage/upload.md','上传'),article('root','docs/start.md','开始')]
        files={'docs/guide/_category_.json':json.dumps({'label':'操作指南'}).encode(),'docs/guide/storage/_category_.json':json.dumps({'label':'文件存储'}).encode()}
        rows=outline(docs,files)
        self.assertEqual([(d['title'],d['_word_level']) for d in rows],[('操作指南',1),('文件存储',2),('上传',3),('开始',1)])
        self.assertEqual(rows[0]['id'],'intro')
        self.assertEqual([(d['title'],d['_word_level']) for d in outline(docs[2:],files)],[('开始',1)])

    def test_directory_without_category_and_existing_number_prefix(self):
        rows=outline([article('intro','docs/01-操作指南/intro.md','1、操作指南'),article('child','docs/01-操作指南/child.md','1.1 上传')],{})
        self.assertEqual([(d['title'],d['_word_level']) for d in rows],[('操作指南',1),('上传',2)])

    def test_relative_intro_link_merges_category(self):
        d=article('intro','docs/guide/intro.md','简介');d['native_id']='guide/intro'
        rows=outline([d],{'docs/guide/_category_.json':json.dumps({'label':'指南','link':{'type':'doc','id':'intro'}}).encode()})
        self.assertEqual([(r['id'],r['title'],r['_word_level']) for r in rows],[('intro','指南',1)])

    def test_native_fields_body_headings_and_duplicate_title(self):
        docs=[article('intro','docs/guide/index.md','操作指南','intro'),article('upload','docs/guide/storage/upload.md','上传','upload')]
        revision=dict(word_template=current_template(),project_name='测试项目',revision_id='rev_'+'0'*32,documents=docs)
        converted={'intro':'<h1>操作指南</h1><p>说明文字。</p>','upload':'<h1>上传</h1><h2>准备</h2><p>正文。</p><h3>检查</h3>'}
        with tempfile.TemporaryDirectory() as temp,patch('manual_factory.word_fields.refresh',return_value='unavailable'):
            target=Path(temp)/'manual.docx';report=render_word(revision,{},target,lambda body:{'html':converted[body],'diagnostics':[]});doc=Document(target)
        headings=[(p.style.name,p.text) for p in doc.paragraphs if p.style.name.startswith('Heading ')]
        self.assertEqual(headings,[('Heading 1','操作指南'),('Heading 2','storage'),('Heading 3','上传'),('Heading 4','准备'),('Heading 5','检查')])
        instructions=doc.element.xpath('.//w:instrText/text()')
        self.assertTrue(any('TOC ' in t for t in instructions));self.assertTrue(any('PAGEREF' in t for t in instructions))
        self.assertTrue(any(d['code']=='WORD_TOC_UPDATE_REQUIRED' for d in report['diagnostics']))
        self.assertEqual(len(report['documents']),2)
        self.assertEqual(doc.styles['TOC 2'].paragraph_format.left_indent.pt,24)
