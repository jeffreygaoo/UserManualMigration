import base64
import copy
import io
import json
import unittest
import zipfile
from dataclasses import replace

from docx import Document
from docx.shared import Pt
from docx.oxml.ns import qn

from manual_factory.worker import Worker
from manual_factory.storage import digest
from tests import test_api as api_tests


class ManagedTemplateTests(unittest.TestCase):
    def setUp(self):
        api_tests.ApiTests.setUp(self)
        from unittest.mock import patch
        mock=patch('manual_factory.word_fields.refresh',return_value='unavailable');mock.start();self.addCleanup(mock.stop)
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request

    def catalog(self):return self.request('GET','/word-templates')

    def create(self,parent=None,size=20):
        default=next(t for t in self.catalog()['templates'] if t['id']=='manual-zh-v5')
        settings=copy.deepcopy(default['settings'])
        settings['page'].update(width=21.,height=29.7,left=2.,right=2.)
        settings['styles']['Heading 1'].update(font='黑体',size=float(size),color='203A52')
        settings['styles']['Normal'].update(font='宋体',size=11.5)
        return self.request('POST','/word-templates',dict(name='公司手册样式',parent_id=parent or default['id'],settings=settings),account='a',status=201)

    def select(self,template_id,version=1,status=200):
        return self.request('PUT',self.base+'/word-template',dict(expected_revision=version,template_id=template_id),status=status)

    def raw(self,path,method='GET',account='b'):
        r=self.client.request(method,'/api/v1'+path,headers={'Authorization':'Bearer '+account*32})
        self.assertEqual(r.status_code,200,r.text if r.status_code!=200 else '')
        return r.content

    def test_catalog_selection_and_access(self):
        c=self.catalog();self.assertEqual(c['default_id'],'manual-zh-v5');self.assertFalse(c['can_manage'])
        self.assertEqual(len(c['templates']),1);self.assertEqual(c['templates'][0]['version'],1)
        template=self.create()
        selected=self.select(template['id']);self.assertEqual(selected['config']['word_template'],template['identity'])
        self.assertEqual(selected['edit_version'],2)
        self.select('manual-zh-v5',version=1,status=409)
        self.select('wt_'+'f'*32,version=2,status=404)
        self.request('PUT',self.base+'/word-template',dict(expected_revision=2,template_id=template['id']),account='c',status=404)
        self.request('POST','/word-templates',dict(name='Forbidden',settings=template['settings']),status=403)
        self.request('PUT','/word-templates/'+template['id']+'/availability',{'active':False},status=403)
        restored=self.select('manual-zh-v5',version=2)
        self.assertEqual(restored['config']['word_template']['id'],'manual-zh-v5')

    def test_immutable_versions_and_archived_current_selection(self):
        first=self.create();self.select(first['id'])
        before=self.raw('/word-templates/'+first['id']+'/download')
        second=self.create(first['id'],24)
        self.assertEqual(second['family'],first['family']);self.assertEqual(second['version'],2)
        self.assertEqual(self.request('GET',self.base)['config']['word_template']['id'],first['id'])
        self.assertEqual(before,self.raw('/word-templates/'+first['id']+'/download'))
        self.request('PUT','/word-templates/'+first['id']+'/availability',{'active':False},account='a')
        self.assertEqual(self.request('GET',self.base+'/tree')['edit_version'],2)
        self.assertEqual(self.request('POST',self.base+'/exports',dict(expected_revision=2,outputs=['zip']),status=202)['state'],'queued')
        self.select(first['id'],version=2,status=400)
        updated=self.select(second['id'],version=2)
        self.assertEqual(updated['config']['word_template'],second['identity'])
        self.request('PUT','/word-templates/'+first['id']+'/availability',{'active':True},account='a')
        self.select(first['id'],version=3)
        self.request('PUT','/word-templates/manual-zh-v5/availability',{'active':False},account='a',status=400)

    def test_style_and_sample_really_use_chinese_fonts(self):
        template=self.create();data=self.raw('/word-templates/'+template['id']+'/download')
        self.assertEqual(digest(data),template['identity']['sha256'])
        doc=Document(io.BytesIO(data));fonts=doc.styles['Heading 1'].element.rPr.rFonts
        self.assertEqual(fonts.get(qn('w:eastAsia')),'黑体');self.assertFalse(any(k.lower().endswith('theme') for k in fonts.attrib))
        self.assertEqual(doc.styles['Heading 1'].font.size.pt,20)
        self.assertAlmostEqual(doc.sections[0].page_width.cm,21,places=2)
        sample=Document(io.BytesIO(self.raw('/word-templates/'+template['id']+'/sample','POST')))
        self.assertTrue(any(p.style.name=='Heading 1' for p in sample.paragraphs))
        self.assertEqual(sample.styles['Normal'].element.rPr.rFonts.get(qn('w:eastAsia')),'宋体')
        self.assertGreaterEqual(len(sample.tables),1);self.assertTrue(sample.inline_shapes)

    def test_upload_normalizes_styles_and_discards_original_content(self):
        doc=Document();doc.styles['Normal'].font.name='Arial';doc.styles['Normal'].font.size=Pt(12)
        doc.add_paragraph('SOURCE_BODY_MUST_NOT_SURVIVE');doc.sections[0].header.paragraphs[0].text='SOURCE_HEADER_MUST_NOT_SURVIVE'
        stream=io.BytesIO();doc.save(stream)
        template=self.request('POST','/word-templates',dict(name='导入样式',data_base64=base64.b64encode(stream.getvalue()).decode()),account='a',status=201)
        output=Document(io.BytesIO(self.raw('/word-templates/'+template['id']+'/download')))
        text='\n'.join(p.text for p in [*output.paragraphs,*output.sections[0].header.paragraphs])
        self.assertNotIn('SOURCE_BODY_MUST_NOT_SURVIVE',text);self.assertNotIn('SOURCE_HEADER_MUST_NOT_SURVIVE',text)
        self.assertIn('{{PROJECT_NAME}}',text);self.assertEqual(output.styles['Normal'].font.size.pt,12)
        self.assertEqual(len(template['settings']['styles']),13)

    def test_invalid_uploads_and_settings_are_atomic(self):
        reference=self.raw('/word-templates/manual-zh-v5/download')
        def corrupt(key,value):
            stream=io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(reference)) as old,zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as new:
                for info in old.infolist():
                    if info.filename!=key:new.writestr(info.filename,old.read(info.filename))
                new.writestr(key,value)
            return stream.getvalue()
        bad=[b'not a zip',corrupt('../outside',b'bad'),corrupt('word/vbaProject.bin',b'fake macro'),
             corrupt('word/embeddings/oleObject1.bin',b'fake embed'),
             corrupt('word/_rels/document.xml.rels',b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="template" TargetMode="External" Target="https://example.invalid/template.dotm"/></Relationships>'),
             corrupt('word/styles.xml',b'<!DOCTYPE x [<!ENTITY e SYSTEM "file:///secret">]><x/>'),
             corrupt('word/document.xml',b'<invalid>')]
        before=len(self.catalog()['templates'])
        for data in bad:
            self.request('POST','/word-templates',dict(name='Bad',data_base64=base64.b64encode(data).decode()),account='a',status=400)
        settings=copy.deepcopy(self.catalog()['templates'][-1]['settings']);settings['page'].update(width=18.,left=5.,right=5.)
        self.request('POST','/word-templates',dict(name='Bad margins',settings=settings),account='a',status=400)
        settings['styles'].pop('Normal')
        self.request('POST','/word-templates',dict(name='Missing style',settings=settings),account='a',status=400)
        self.assertEqual(len(self.catalog()['templates']),before)

    def test_frozen_custom_template_survives_registry_change(self):
        if not self.settings.node or not self.settings.node_packages:self.skipTest('Trusted Node runtime required')
        first=self.create();self.select(first['id'])
        job=self.request('POST',self.base+'/exports',dict(expected_revision=2,outputs=['zip','docx']),status=202)
        frozen=self.settings.storage/'revisions'/job['revision_id']
        self.assertEqual(digest((frozen/'word-template.docx').read_bytes()),first['identity']['sha256'])
        second=self.create(first['id'],24);self.select(second['id'],version=2)
        with self.service.db.transaction() as con:
            con.execute('UPDATE word_template_versions SET blob=? WHERE id=?',(b'changed registry',first['id']))
        Worker(replace(self.settings,node=None)).run_once()
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'partial_success')
        retry=self.request('POST','/exports/'+job['id']+'/retry',{},status=202)
        self.assertEqual(retry['revision_id'],job['revision_id'])
        Worker(self.settings).run_once()
        completed=self.request('GET','/exports/'+retry['id']);self.assertEqual(completed['state'],'succeeded')
        doc=Document(io.BytesIO(self.raw('/exports/'+retry['id']+'/artifacts/docx')))
        self.assertEqual(doc.styles['Heading 1'].font.size.pt,20)
        self.assertEqual(json.loads((frozen/'revision.json').read_text())['word_template'],first['identity'])

    def test_frozen_template_tampering_fails_word_only(self):
        if not self.settings.node or not self.settings.node_packages:self.skipTest('Trusted Node runtime required')
        template=self.create();self.select(template['id'])
        job=self.request('POST',self.base+'/exports',dict(expected_revision=2,outputs=['zip','docx']),status=202)
        (self.settings.storage/'revisions'/job['revision_id']/'word-template.docx').write_bytes(b'tampered')
        Worker(self.settings).run_once()
        completed=self.request('GET','/exports/'+job['id']);self.assertEqual(completed['state'],'partial_success')
        word=next(a for a in completed['artifacts'] if a['kind']=='docx')
        self.assertEqual(word['error']['code'],'WORD_TEMPLATE_CHANGED')
