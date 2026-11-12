import io
import json
from pathlib import Path
import time
import unittest
import zipfile
from unittest.mock import patch

from docx import Document
from manual_factory.material_worker import MaterialWorker
from manual_factory.material_library import MaterialLibrary
from manual_factory.errors import FactoryError
from tests import test_api as fixtures
from tests.support import png


class MaterialIngestionTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def upload(self,data=b'# Intro\nBody',filename='notes.md',account='b',status=202,**query):
        r=self.client.post('/api/v1/materials/upload',params=dict(filename=filename,**query),content=data,
            headers={'Authorization':'Bearer '+account*32,'Content-Type':'application/octet-stream'})
        self.assertEqual(r.status_code,status,r.text)
        return r.json()

    def drain(self):
        worker=MaterialWorker(self.service)
        for _ in range(210):
            if worker.run_once() is None:return
        self.fail('Material queue did not drain')

    def result(self,uploaded,**query):
        r=self.client.get('/api/v1/materials/versions/'+uploaded['version_id']+'/parse',params=query,headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(r.status_code,200,r.text);return r.json()

    def docx(self):
        document=Document();document.add_heading('运营说明',level=1);document.add_paragraph('创建用户。')
        document.add_paragraph('选择菜单',style='List Bullet')
        table=document.add_table(rows=2,cols=2);table.cell(0,0).text='字段';table.cell(1,0).text='用户名'
        document.add_picture(io.BytesIO(png('blue')))
        document.add_paragraph('图1 用户列表')
        stream=io.BytesIO();document.save(stream);return stream.getvalue()

    def test_docx_extracts_headings_tables_images_and_original(self):
        data=self.docx();u=self.upload(data,'运营说明.docx')
        self.assertEqual(self.result(u)['state'],'queued');self.drain();r=self.result(u)
        self.assertEqual(r['state'],'partial');self.assertIn('LIST_NUMBERING_NOT_RECONSTRUCTED',r['diagnostics'])
        self.assertTrue(any(b['kind']=='heading' and b['content']['level']==1 for b in r['blocks']))
        self.assertTrue(any(b['kind']=='table' and b['content']['rows'][1][0]=='用户名' for b in r['blocks']))
        self.assertEqual(len(r['images']),1)
        self.assertEqual(r['images'][0]['caption'],'图1 用户列表')
        image='/materials/versions/'+u['version_id']+'/images/'+r['images'][0]['id']
        response=self.client.get('/api/v1'+image,headers={'Authorization':'Bearer '+'b'*32});self.assertEqual(response.status_code,200);self.assertEqual(response.headers['content-type'],'image/webp')
        original=self.client.get('/api/v1/materials/versions/'+u['version_id']+'/original',headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(original.content,data);self.assertIn('attachment',original.headers['content-disposition'])
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_text_encoding_markdown_positions_and_pagination(self):
        u=self.upload('说明\n第二行'.encode('gb18030'),'说明.txt');self.drain();r=self.result(u,offset=1,limit=1)
        self.assertEqual(r['blocks'][0]['locator']['line'],2);self.assertIn('TEXT_DECODED_GB18030',r['diagnostics']);self.assertEqual(r['block_count'],2)
        u=self.upload();self.drain();r=self.result(u)
        self.assertEqual(r['blocks'][0]['kind'],'heading');self.assertEqual(r['blocks'][0]['content']['level'],1)

    def test_personal_isolation_and_project_membership(self):
        u=self.upload(png('red'),'screen.png');self.drain()
        for suffix in ('parse','original'):
            self.request('GET','/materials/versions/'+u['version_id']+'/'+suffix,account='c',status=404)
            self.request('GET','/materials/versions/'+u['version_id']+'/'+suffix,account='a',status=404)
        p=self.request('POST','/material-projects',dict(name='运营手册'),status=201)
        u=self.upload(project_id=p['id']);self.drain()
        self.request('GET','/materials?project_id='+p['id'],account='c',status=404)
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.bob.id],action='add',access='read'),account='a')
        self.request('GET','/materials/versions/'+u['version_id']+'/parse',account='c')
        self.upload(project_id=p['id'],account='c',status=403)
        self.upload(project_id=self.pid,status=400)

    def test_bad_types_oversized_empty_and_disguised_content(self):
        self.upload(filename='../bad.txt',status=400);self.upload(filename='bad.exe',status=400)
        self.upload(b'',filename='empty.txt',status=400)
        self.upload(b'x'*(20*1024**2+1),'big.txt',status=400)
        self.upload(account='d',status=403)
        u=self.upload(b'not a docx','broken.docx');self.drain();self.assertEqual(self.result(u)['state'],'failed')
        u=self.upload(png('blue'),'not-jpeg.jpg');self.drain();self.assertEqual(self.result(u)['error_code'],'MATERIAL_TYPE_MISMATCH')

    def test_original_version_retry_and_results_are_immutable(self):
        u=self.upload(b'First','manual.txt');self.drain();r=self.result(u)
        v=self.upload(b'Second','manual.txt',material_id=u['material_id']);self.assertEqual(v['version'],2);self.drain()
        self.assertEqual(self.result(u)['blocks'][0]['content']['text'],'First')
        retry=self.request('POST','/materials/versions/'+u['version_id']+'/parse',status=202)
        self.request('POST','/materials/versions/'+u['version_id']+'/parse',status=409)
        self.drain();self.assertNotEqual(self.result(u)['job_id'],r['job_id'])
        self.assertEqual(self.result(u,job_id=r['job_id'])['blocks'],r['blocks'])
        self.assertEqual(retry['job_id'],self.result(u)['job_id'])

    def test_directory_batch_paths_and_no_overwrite(self):
        batch=self.request('POST','/materials/batches',dict(name='目录素材'),status=201)
        a=self.upload(b'First','guide.txt',batch_id=batch['id'],relative_path='运营/guide.txt')
        self.upload(b'Second','guide.txt',batch_id=batch['id'],relative_path='运营/guide.txt',status=400)
        self.upload(b'Elsewhere','guide.txt',batch_id=batch['id'],relative_path='财务/guide.txt')
        self.drain();r=self.request('GET','/materials/batches/'+batch['id'])
        self.assertEqual(len(r['entries']),2);self.assertEqual({e['relative_path'] for e in r['entries']},{'运营/guide.txt','财务/guide.txt'})
        self.assertEqual(self.result(a)['blocks'][0]['content']['text'],'First')

    def archive(self,entries):
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z:
            for name,data in entries:z.writestr(name,data)
        return stream.getvalue()

    def test_zip_batch_imports_supported_files_reports_skips(self):
        data=self.archive([('运营/说明.md',b'# Guide\n![screen](screen.png)'),('运营/screen.png',png('blue')),('nested.zip',b'ignored')])
        batch=self.upload(data,'资料.zip');self.assertEqual(batch['state'],'queued')
        self.drain();r=self.request('GET','/materials/batches/'+batch['id'])
        self.assertEqual(r['state'],'partial');self.assertEqual(len(r['entries']),2)
        self.assertTrue(any(n.get('code')=='MATERIAL_TYPE_UNSUPPORTED' for n in r['report']))
        self.assertTrue(all(e['state'] in ('succeeded','partial') for e in r['entries']))
        markdown=next(e for e in r['entries'] if e['relative_path'].endswith('.md'))
        refs=self.result(markdown)['blocks'][1]['references']
        self.assertEqual(refs[0]['state'],'resolved');self.assertTrue(refs[0]['image_id'])

    def test_zip_paths_duplicates_encryption_special_files_rejected(self):
        for entries in ([('../escape.txt',b'bad')],[('same.txt',b'1'),('SAME.txt',b'2')]):
            batch=self.upload(self.archive(entries),'bad.zip');self.drain()
            r=self.request('GET','/materials/batches/'+batch['id']);self.assertEqual(r['state'],'failed');self.assertEqual(r['entries'],[])
        self.assertFalse((self.root/'escape.txt').exists())

    def test_zip_special_entries_and_docx_external_entities_are_rejected(self):
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w') as z:
            entry=zipfile.ZipInfo('link');entry.create_system=3;entry.external_attr=0o120777<<16;z.writestr(entry,'/outside')
        batch=self.upload(stream.getvalue(),'links.zip');self.drain()
        self.assertEqual(self.request('GET','/materials/batches/'+batch['id'])['state'],'failed')
        data=bytearray(self.archive([('manual.txt',b'text')]))
        central=data.index(b'PK\x01\x02');data[central+8]|=1
        batch=self.upload(bytes(data),'encrypted.zip');self.drain()
        self.assertEqual(self.request('GET','/materials/batches/'+batch['id'])['state'],'failed')
        document=b'<!DOCTYPE doc [<!ENTITY x SYSTEM "file:///outside">]><doc>&x;</doc>'
        u=self.upload(self.archive([('[Content_Types].xml',b'<Types/>'),('word/document.xml',document)]),'entity.docx');self.drain()
        self.assertEqual(self.result(u)['error_code'],'MATERIAL_XML_UNSAFE')

    def test_project_revocation_during_parse_does_not_publish(self):
        p=self.request('POST','/material-projects',dict(name='协作资料'),account='a',status=201)
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.alice.id],action='add',access='write'),account='a')
        u=self.upload(project_id=p['id']);worker=MaterialWorker(self.service);job=worker.claim()
        self.request('DELETE','/projects/'+p['id']+'/members/'+self.alice.id,account='a')
        with self.assertRaises(FactoryError):worker.parse_job(job)
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT COUNT(*) FROM material_blocks WHERE job_id=?',(job['id'],)).fetchone()[0],0)

    def test_worker_revocation_integrity_timeout_and_expired_lease(self):
        u=self.upload();library=MaterialLibrary(self.service)
        with self.service.db.read() as con:v=library.version(con,self.alice,u['version_id'])
        library.path(v['storage_key']).write_bytes(b'changed');self.drain()
        self.assertEqual(self.result(u)['error_code'],'MATERIAL_CHANGED')
        u=self.upload()
        with patch('manual_factory.material_worker.run_bounded',side_effect=FactoryError('EXPORT_TIMEOUT','timeout')):self.drain()
        self.assertEqual(self.result(u)['error_code'],'MATERIAL_PARSE_TIMEOUT')
        u=self.upload();worker=MaterialWorker(self.service);job=worker.claim()
        with self.service.db.transaction() as con:con.execute('UPDATE material_parse_jobs SET lease_until=? WHERE id=?',(time.time()-1,job['id']))
        worker.claim();self.assertEqual(self.result(u)['error_code'],'MATERIAL_INTERRUPTED')

    def test_claim_is_serial_and_lost_claim_cannot_commit(self):
        a=self.upload();b=self.upload();worker=MaterialWorker(self.service);job=worker.claim()
        self.assertIsNone(MaterialWorker(self.service).claim())
        with self.service.db.transaction() as con:con.execute("UPDATE material_parse_jobs SET claim='other' WHERE id=?",(job['id'],))
        with self.assertRaises(FactoryError):worker.parse_job(job)
        self.assertEqual(self.result(a)['blocks'],[])

    def test_directory_complete_zip_retry_and_latest_parse_count(self):
        folder=self.request('POST','/materials/batches',dict(name='目录'),status=201)
        u=self.upload(b'hello','guide.txt',batch_id=folder['id']);self.drain()
        self.request('POST','/materials/batches/'+folder['id']+'/complete')
        self.upload(b'new','new.txt',batch_id=folder['id'],status=409)
        self.request('POST','/materials/versions/'+u['version_id']+'/parse',status=202);self.drain()
        self.assertEqual(len(self.request('GET','/materials/batches/'+folder['id'])['entries']),1)
        z=self.upload(self.archive([('readme.txt',b'hello'),('skip.pdf',b'ignored')]),'batch.zip');self.drain()
        first=self.request('GET','/materials/batches/'+z['id'])['entries'][0]['version_id']
        self.request('POST','/materials/batches/'+z['id']+'/retry',status=202);self.drain()
        entries=self.request('GET','/materials/batches/'+z['id'])['entries']
        self.assertEqual(len(entries),1);self.assertEqual(entries[0]['version_id'],first)

    def test_upload_stream_limit_and_storage_reservation_cleanup(self):
        # A forged small Content-Length must not bypass the actual streamed limit.
        before=len(self.request('GET','/materials'))
        response=self.client.post('/api/v1/materials/upload?filename=big.txt',content=(b'x'*1024**2 for _ in range(21)),
            headers={'Authorization':'Bearer '+'b'*32,'Content-Length':'1'})
        self.assertEqual(response.status_code,400)
        self.assertEqual(len(self.request('GET','/materials')),before)
        self.assertEqual(list((self.settings.storage/'materials/incoming').iterdir()),[])
        self.assertEqual(self.service.capacity.report()['reserved_bytes'],0)

    def test_upload_commit_rechecks_role_and_removes_unregistered_file(self):
        library=MaterialLibrary(self.service);source=self.root/'manual.txt';source.write_text('safe',encoding='utf-8')
        with self.service.db.transaction() as con:con.execute("UPDATE users SET role='viewer' WHERE id=?",(self.alice.id,))
        with self.assertRaises(FactoryError):library.register(self.alice,source,'manual.txt')
        self.assertEqual(list((self.settings.storage/'materials/originals').iterdir()),[])


class ParserSafetyTests(unittest.TestCase):
    def test_utf16_doctype_is_rejected_without_entity_expansion(self):
        from manual_factory.material_parser import xml
        source='<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///outside">]><d>&x;</d>'
        with self.assertRaises(FactoryError) as error:xml(source.encode('utf-16'))
        self.assertEqual(error.exception.code,'MATERIAL_XML_UNSAFE')

    def test_plain_xml_comments_are_safe(self):
        from manual_factory.material_parser import xml
        self.assertEqual(xml(b'<d><!--comment--><p>safe</p></d>').tag,'d')

    def test_repeated_docx_images_use_one_stored_binary(self):
        import tempfile
        from manual_factory.material_parser import parse
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'repeat.docx';output=root/'parsed';output.mkdir()
            document=Document()
            for _ in range(3):document.add_picture(io.BytesIO(png('blue')))
            document.save(source)
            result=parse(source,'.docx',output)
            self.assertEqual(len(result['images']),1)
            self.assertEqual(len([b for b in result['blocks'] if b['kind']=='image']),3)
