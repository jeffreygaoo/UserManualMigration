import base64
import io
import json
import os
import tempfile
import time
import threading
import unittest
import zipfile
from dataclasses import replace
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient
from manual_factory.api import create_app
from manual_factory.settings import Settings, Principal
from manual_factory.service import Service
from manual_factory.worker import Worker
from tests.support import fixture, png


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.source=fixture(self.root/'source')
        self.admin=Principal('admin','admin')
        self.alice=Principal('alice','editor')
        self.bob=Principal('bob','editor')
        self.viewer=Principal('reader','viewer')
        self.accounts=tuple((name*32,p) for name,p in [('a',self.admin),('b',self.alice),('c',self.bob),('d',self.viewer)])
        self.settings=Settings(self.root/'storage',allowed_roots=(self.source,),accounts=self.accounts,
            node=Path(os.environ['FACTORY_TEST_NODE']) if os.environ.get('FACTORY_TEST_NODE') else None,
            node_packages=Path(os.environ['FACTORY_TEST_PACKAGES']) if os.environ.get('FACTORY_TEST_PACKAGES') else None)
        self.app=create_app(self.settings)
        self.client=TestClient(self.app,headers={"X-Requested-With":"ManualFactory"})
        self.service=self.app.state.service
        # Synthetic fixture tokens are real database sessions, not startup credentials.
        import hashlib
        with self.service.db.transaction() as con:
            for token,principal in self.accounts:
                con.execute('INSERT INTO user_sessions VALUES(?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),principal.id,time.time()+3600))
        imported=self.request('POST','/sources/import/local',{'display_name':'Synthetic fixture','directory':str(self.source)},'a',201)
        self.baseline=imported['baseline_id']
        self.project=self.request('POST','/projects',{'name':'Project A','baseline_id':self.baseline},'b',201)
        self.pid=self.project['id']
        self.base='/projects/'+self.pid
        manifest=self.service.baselines(self.admin,self.baseline)
        self.doc=next(d for d in manifest['documents'] if d['slug']=='/start')

    def tearDown(self):
        self.client.close(); self.temp.cleanup()

    def request(self,method,path,body=None,account='b',status=200):
        response=self.client.request(method,'/api/v1'+path,json=body,headers={'Authorization':'Bearer '+account*32})
        self.assertEqual(response.status_code,status,response.text)
        return response.json()

    def enqueue(self,outputs=None,version=1):
        return self.request('POST',self.base+'/exports',{'expected_revision':version,'outputs':outputs or ['zip','docx']},status=202)

    def edit(self,content,version=1,status=200):
        return self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':version,'content':content},status=status)

    def test_save_mutation_idempotency_and_last_saved_at(self):
        content='---\ntitle: Getting started\nslug: /start\n---\n\nIdempotent body'
        saved=self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':1,'content':content,'mutation_id':'mut_'+'a'*32})
        self.assertEqual(saved['edit_version'],2)
        receipt=saved['save_receipt']
        self.assertEqual(receipt['doc_id'],self.doc['id'])
        self.assertEqual(receipt['mutation_id'],'mut_'+'a'*32)
        self.assertTrue(receipt['saved_at'])
        doc=self.request('GET',self.base+'/docs/'+self.doc['id'])
        self.assertEqual(doc['last_saved_at'],receipt['saved_at'])
        # Replay with the same identifier and identical content returns the original outcome without a new version.
        replay=self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':1,'content':content,'mutation_id':'mut_'+'a'*32})
        self.assertEqual(replay['edit_version'],2)
        self.assertEqual(replay['save_receipt']['saved_at'],receipt['saved_at'])
        # The same identifier with different content must be rejected.
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':2,'content':content+'\nChanged','mutation_id':'mut_'+'a'*32},status=400)
        # A new logical save advances the version and refreshes last_saved_at.
        second=self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':2,'content':content+'\nSecond','mutation_id':'mut_'+'b'*32})
        self.assertEqual(second['edit_version'],3)
        self.assertGreater(self.request('GET',self.base+'/docs/'+self.doc['id'])['last_saved_at'],receipt['saved_at'])
        # Idempotency is scoped per user: another actor without access cannot replay someone else's identifier.
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':1,'content':content,'mutation_id':'mut_'+'a'*32},account='c',status=404)
        # Malformed identifiers fail validation.
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':3,'content':content,'mutation_id':'not-an-id'},status=422)

    def test_delivery_scope_preserves_overrides_and_is_versioned(self):
        changed=self.edit('Project-specific content')
        hidden=self.request('PUT',self.base+'/scope',{'expected_revision':changed['edit_version'],'excluded_document_ids':[self.doc['id']]})
        self.assertIn(self.doc['id'],hidden['config']['excluded_document_ids'])
        self.assertTrue(self.request('GET',self.base+'/docs/'+self.doc['id'])['removed'])
        shown=self.request('PUT',self.base+'/scope',{'expected_revision':hidden['edit_version'],'excluded_document_ids':[]})
        self.assertIn('Project-specific content',self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])
        self.request('PUT',self.base+'/scope',{'expected_revision':1,'excluded_document_ids':[]},status=409)
        self.request('PUT',self.base+'/scope',{'expected_revision':shown['edit_version'],'excluded_document_ids':['doc_'+'f'*32]},status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],shown['edit_version'])

    def test_new_project_scope_and_restoring_single_chapter(self):
        project=self.request('POST','/projects',{'name':'Scoped','baseline_id':self.baseline,'excluded_document_ids':[self.doc['id']]},status=201)
        url='/projects/'+project['id']
        self.assertTrue(self.request('GET',url+'/docs/'+self.doc['id'])['removed'])
        self.request('POST',url+'/ops',{'expected_revision':1,'operations':[{'op':'RESTORE','doc_id':self.doc['id']}]})
        self.assertFalse(self.request('GET',url+'/docs/'+self.doc['id'])['removed'])

    def test_replacement_preview_apply_and_revision_guard(self):
        body={'expected_revision':1,'find':'standard','replacement':'project'}
        preview=self.request('POST',self.base+'/replacements/preview',body)
        self.assertEqual(len(preview['matches']),1)  # fenced command excluded
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.request('POST',self.base+'/replacements/apply',dict(body,match_ids=['forged']),status=400)
        updated=self.request('POST',self.base+'/replacements/apply',dict(body,match_ids=[m['id'] for m in preview['matches']]))
        self.assertEqual(updated['edit_version'],2)
        doc=self.request('GET',self.base+'/docs/'+self.doc['id'])
        self.assertIn('Use the project platform',doc['draft_content'])
        self.assertIn('echo standard',doc['draft_content'])
        self.assertIn('Use the standard platform',doc['baseline_content'])
        self.request('POST',self.base+'/replacements/apply',dict(body,match_ids=[m['id'] for m in preview['matches']]),status=409)

    def test_replacement_in_complex_chapter_preserves_syntax(self):
        source='<Tabs label="standard">\nstandard\n<p>standard</p>\n{"standard"}\n</Tabs>\n```sh\necho standard\n```\n'
        self.edit(source)
        body={'expected_revision':2,'find':'standard','replacement':'项目平台'}
        preview=self.request('POST',self.base+'/replacements/preview',body)
        self.assertEqual(len(preview['matches']),2)
        self.assertEqual(len(preview['skipped']),3)
        self.assertTrue(all(item['line']>0 and item['context'] for item in preview['skipped']))
        self.request('POST',self.base+'/replacements/apply',dict(body,match_ids=[m['id'] for m in preview['matches']]))
        content=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('<Tabs label="standard">\n项目平台\n<p>项目平台</p>',content)
        self.assertIn('{"standard"}',content)
        self.assertIn('echo standard',content)

    def test_replacement_respects_delivery_scope_and_project_access(self):
        self.request('PUT',self.base+'/scope',{'expected_revision':1,'excluded_document_ids':[self.doc['id']]})
        body={'expected_revision':2,'find':'standard','replacement':'project'}
        self.assertEqual(self.request('POST',self.base+'/replacements/preview',body)['matches'],[])
        self.request('POST',self.base+'/replacements/preview',dict(body,document_ids=[self.doc['id']]),status=400)
        self.request('POST',self.base+'/replacements/preview',body,'c',404)

    def test_project_image_upload_preview_and_version_conflict(self):
        data=png('#193c61')
        body={'expected_revision':1,'data_base64':base64.b64encode(data).decode()}
        uploaded=self.request('POST',self.base+'/assets/upload',body,status=201)
        self.assertRegex(uploaded['resource'],r'^static/img/projects/'+self.pid+r'/asset_[0-9a-f]{32}\.png$')
        self.assertEqual(uploaded['url'],'/'+uploaded['resource'][len('static/'):])
        self.assertEqual(uploaded['edit_version'],2)
        catalog=self.request('GET',self.base+'/assets/catalog')
        image=next(a for a in catalog if a['is_project_asset'])
        self.assertIsNone(image['standard_checksum'])
        response=self.client.get('/api/v1'+self.base+'/images/'+image['id'],headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,200)
        from PIL import Image
        self.assertEqual(Image.open(io.BytesIO(response.content)).size,(600,160))
        self.request('GET',self.base+'/images/'+image['id']+'?standard=true',status=404)
        self.request('GET',self.base+'/images/'+image['id'],account='c',status=404)
        self.request('POST',self.base+'/assets/upload',body,status=409)
        with self.service.db.read() as con: self.assertEqual(con.execute('SELECT COUNT(*) FROM assets').fetchone()[0],1)
        self.request('DELETE',self.base+'/assets/'+uploaded['asset_id'],{'expected_revision':2},status=400)

    def test_image_previews_read_only_requested_file_and_check_digest(self):
        with patch('manual_factory.service.read_snapshot',side_effect=AssertionError('Full baseline read during image preview')):
            catalog=self.request('GET',self.base+'/assets/catalog')
            response=self.client.get('/api/v1'+self.base+'/images/'+catalog[0]['id'],headers={'Authorization':'Bearer '+'b'*32})
            self.assertEqual(response.status_code,200,response.text if response.status_code!=200 else '')
        image=self.settings.storage/'baseline'/self.baseline/'source'/catalog[0]['resource']
        image.write_bytes(b'changed')
        error=self.request('GET',self.base+'/images/'+catalog[0]['id'],status=400)
        self.assertEqual(error['error']['code'],'ASSET_CHANGED')

    def test_project_read_is_consistent_during_image_upload(self):
        original=self.service._project
        uploaded=[]
        def interleave(con,project_id,actor,write=False):
            project=original(con,project_id,actor,write)
            if not write and not uploaded:
                uploaded.append(True)
                self.service.upload_project_image(self.alice,self.pid,1,base64.b64encode(png('red')).decode())
            return project
        with patch.object(self.service,'_project',side_effect=interleave):
            document=self.service.document(self.alice,self.pid,self.doc['id'])
        self.assertEqual(document['edit_version'],1)
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        self.assertFalse(self.request('GET',self.base+'/docs/'+self.doc['id'])['removed'])

    def test_project_image_upload_rejects_unsafe_content_and_paths(self):
        self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(b'<svg/>').decode()},status=400)
        self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':'%%%bad'},status=400)
        self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(png('red')).decode(),'resource':'../../image.png'},status=422)
        self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/projects/'+self.pid+'/asset_'+'f'*32+'.png','data_base64':base64.b64encode(png('red')).decode()},status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        with self.service.db.read() as con: self.assertEqual(con.execute('SELECT COUNT(*) FROM assets').fetchone()[0],0)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_added_chapter_image_is_in_zip_word_and_frozen_snapshot(self):
        data=png('#246b52')
        uploaded=self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(data).decode()},status=201)
        doc_id='new_'+'a'*32
        self.request('POST',self.base+'/ops',{'expected_revision':2,'operations':[{'op':'ADD','doc_id':doc_id,'file':'docs/guide/new-image.md','content':'---\ntitle: Project image\nslug: /project-image\n---\n\n![Uploaded screenshot]('+uploaded['url']+')'}]})
        job=self.enqueue(version=3)
        self.request('POST',self.base+'/assets',{'expected_revision':3,'resource':uploaded['resource'],'data_base64':base64.b64encode(png('#f0c869')).decode()},status=201)
        Worker(self.settings).run_once()
        finished=self.request('GET','/exports/'+job['id'])
        self.assertEqual(finished['state'],'succeeded',finished)
        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/zip',headers={'Authorization':'Bearer '+'b'*32})
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(archive.read(uploaded['resource']),data)
            self.assertIn(uploaded['url'].encode(),archive.read('docs/guide/new-image.md'))
        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/docx',headers={'Authorization':'Bearer '+'b'*32})
        from docx import Document
        self.assertEqual(len(Document(io.BytesIO(response.content)).inline_shapes),2)
        baseline,_=__import__('manual_factory.storage',fromlist=['read_snapshot']).read_snapshot(self.settings.storage,self.baseline)
        self.assertNotIn(uploaded['resource'],baseline['files'])

    def test_image_usage_tracks_shared_added_removed_and_modified_chapters(self):
        added='new_'+'c'*32
        self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'ADD','doc_id':added,'file':'docs/extra/shared.md','content':'---\ntitle: Shared\nslug: /shared\n---\n\n![shared](/img/screen.png)'}]})
        usage=self.request('GET',self.base+'/assets/usage?expected_revision=2')
        self.assertEqual(set(usage['by_resource']['static/img/screen.png']),{self.doc['id'],added})
        self.request('PUT',self.base+'/scope',{'expected_revision':2,'excluded_document_ids':[added]})
        usage=self.request('GET',self.base+'/assets/usage?expected_revision=3')
        self.assertFalse(next(c for c in usage['chapters'] if c['id']==added)['included'])
        self.assertIn(added,usage['by_resource']['static/img/screen.png'])
        self.edit('No image now',version=3)
        usage=self.request('GET',self.base+'/assets/usage?expected_revision=4')
        self.assertEqual(usage['by_resource']['static/img/screen.png'],[added])
        self.request('GET',self.base+'/assets/usage?expected_revision=3',status=409)
        self.request('GET',self.base+'/assets/usage',account='c',status=404)

    def test_full_image_preview_preserves_original_dimensions(self):
        from PIL import Image
        stream=io.BytesIO();Image.new('RGB',(3000,800),'#4a7161').save(stream,format='PNG')
        self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':base64.b64encode(stream.getvalue()).decode()},status=201)
        image=self.request('GET',self.base+'/assets/catalog')[0]
        route='/api/v1'+self.base+'/images/'+image['id']
        headers={'Authorization':'Bearer '+'b'*32}
        small=self.client.get(route,headers=headers);full=self.client.get(route+'?full=true',headers=headers)
        self.assertEqual(Image.open(io.BytesIO(small.content)).width,1600)
        self.assertEqual(Image.open(io.BytesIO(full.content)).size,(3000,800))
        original=self.client.get(route+'?standard=true&full=true',headers=headers)
        self.assertEqual(Image.open(io.BytesIO(original.content)).size,(600,160))

    def test_route_change_updates_links_and_keeps_identity(self):
        billing=next(d for d in self.service.baselines(self.admin,self.baseline)['documents'] if d['slug']=='/billing')
        self.edit('[Pricing](/billing?view=1#prices)\n`[code](/billing)`')
        updated=self.request('PUT',self.base+'/docs/'+billing['id']+'/route',{'expected_revision':2,'slug':'/pricing'})
        content=self.request('GET',self.base+'/docs/'+self.doc['id'])['final_content']
        self.assertIn('(/pricing?view=1#prices)',content);self.assertIn('`[code](/billing)`',content)
        route_doc=self.request('GET',self.base+'/docs/'+billing['id'])
        self.assertIn('"/pricing"',route_doc['draft_content'])
        self.request('PUT',self.base+'/docs/'+billing['id'],{'expected_revision':updated['edit_version'],'content':route_doc['draft_content']+'\nEdited'})
        self.request('PUT',self.base+'/docs/'+billing['id']+'/route',{'expected_revision':4,'slug':'/start'},status=400)
        self.request('PUT',self.base+'/docs/'+billing['id']+'/route',{'expected_revision':4,'slug':'//evil.example'},status=400)

    def test_article_title_update_sets_and_clears_sidebar_label(self):
        updated=self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':1,'title':'新上手指南','sidebar_label':'快速上手'})
        self.assertEqual(updated['edit_version'],2)
        draft=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('title: "新上手指南"',draft);self.assertIn('sidebar_label: "快速上手"',draft)
        tree=self.request('GET',self.base+'/tree')
        chapter=next(c for m in tree['modules'] for c in m['documents'] if c['id']==self.doc['id'])
        self.assertEqual(chapter['title'],'新上手指南');self.assertEqual(chapter['sidebar_label'],'快速上手')
        # 后续正文自动保存不得恢复旧标题或丢失标签
        self.request('PUT',self.base+'/docs/'+self.doc['id'],{'expected_revision':2,'content':draft+'\n补充段落'})
        persisted=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('title: "新上手指南"',persisted);self.assertIn('sidebar_label: "快速上手"',persisted)
        # sidebar_label: null 表示目录跟随标题，重复保存后不恢复旧标签
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':3,'title':'上手指南','sidebar_label':None})
        followed=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('title: "上手指南"',followed);self.assertNotIn('sidebar_label',followed)
        tree2=self.request('GET',self.base+'/tree')
        chapter2=next(c for m in tree2['modules'] for c in m['documents'] if c['id']==self.doc['id'])
        self.assertEqual(chapter2['title'],'上手指南');self.assertIsNone(chapter2['sidebar_label'])

    def test_article_title_validation_conflicts_and_permissions(self):
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':1,'title':'有效标题','sidebar_label':None})
        # 无实际变化不产生版本更新
        same=self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':2,'title':'有效标题','sidebar_label':None})
        self.assertEqual(same['edit_version'],2)
        # 旧 revision 冲突
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':1,'title':'另一标题','sidebar_label':None},status=409)
        # sidebar_label 必须显式提交、控制字符拒绝
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':2,'title':'有效标题'},status=422)
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':2,'title':'换行\n标题','sidebar_label':None},status=422)
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':2,'title':'  ','sidebar_label':None},status=422)
        # 只读成员拒绝
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},'a')
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':2,'title':'读者改写','sidebar_label':None},'d',403)
        # 移出交付范围后不可改名
        hidden=self.request('PUT',self.base+'/scope',{'expected_revision':2,'excluded_document_ids':[self.doc['id']]})
        self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{'expected_revision':hidden['edit_version'],'title':'范围外改名','sidebar_label':None},status=400)

    def test_article_title_rejects_unsafe_frontmatter(self):
        # 新增文档自身 front matter 的重复 title 进入有效元数据底板，改名必须明确报错
        dup='new_'+'9'*32
        self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'ADD','doc_id':dup,'file':'docs/guide/dup-title.md','content':'---\ntitle: "A"\ntitle: "B"\nslug: /dup-title\n---\n\n正文'}]})
        self.request('PUT',self.base+'/docs/'+dup+'/title',{'expected_revision':2,'title':'安全标题','sidebar_label':None},status=400)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_article_title_delivery_history_added_archive_and_unicode_boundaries(self):
        from docx import Document

        def artifact(job,kind):
            response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/'+kind,headers={'Authorization':'Bearer '+'b'*32})
            self.assertEqual(response.status_code,200,response.text)
            return response.content

        def completed_export(version):
            job=self.enqueue(version=version)
            self.assertEqual(Worker(self.settings).run_once(),job['id'])
            finished=self.request('GET','/exports/'+job['id'])
            self.assertEqual(finished['state'],'succeeded',finished)
            return finished,artifact(finished,'zip'),artifact(finished,'docx')

        first=self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{
            'expected_revision':1,'title':'交付标题「一」：指南','sidebar_label':'独立目录「一」'})
        old_job,old_zip,old_docx=completed_export(first['edit_version'])
        with zipfile.ZipFile(io.BytesIO(old_zip)) as archive:
            source=archive.read(self.doc['file']).decode('utf-8')
            self.assertIn('title: "交付标题「一」：指南"',source)
            self.assertIn('sidebar_label: "独立目录「一」"',source)
            website='\n'.join(archive.read(name).decode('utf-8','ignore') for name in archive.namelist()
                              if name.endswith(('.json','.js','.md','.mdx')))
            self.assertIn('独立目录「一」',website)
        self.assertTrue(any(p.text=='交付标题「一」：指南' for p in Document(io.BytesIO(old_docx)).paragraphs))

        followed=self.request('PUT',self.base+'/docs/'+self.doc['id']+'/title',{
            'expected_revision':first['edit_version'],'title':'跟随交付标题二','sidebar_label':None})
        new_job,new_zip,new_docx=completed_export(followed['edit_version'])
        with zipfile.ZipFile(io.BytesIO(new_zip)) as archive:
            source=archive.read(self.doc['file']).decode('utf-8')
            self.assertIn('title: "跟随交付标题二"',source)
            self.assertNotIn('sidebar_label',source)
            website='\n'.join(archive.read(name).decode('utf-8','ignore') for name in archive.namelist()
                              if name.endswith(('.json','.js','.md','.mdx')))
            self.assertNotIn('独立目录「一」',website)
        self.assertTrue(any(p.text=='跟随交付标题二' for p in Document(io.BytesIO(new_docx)).paragraphs))
        # Frozen artifacts are byte-for-byte stable after later title changes.
        self.assertEqual(artifact(old_job,'zip'),old_zip)
        self.assertEqual(artifact(old_job,'docx'),old_docx)
        self.assertNotEqual(old_zip,new_zip);self.assertNotEqual(old_docx,new_docx)

        added='new_'+'7'*32
        before_manifest=self.service.baselines(self.admin,self.baseline)
        created=self.request('POST',self.base+'/ops',{'expected_revision':followed['edit_version'],'operations':[{
            'op':'ADD','doc_id':added,'file':'docs/guide/new-title.md',
            'content':'---\ntitle: 新增原名\nslug: /new-title\n---\n\n新增正文'}]})
        renamed=self.request('PUT',self.base+'/docs/'+added+'/title',{
            'expected_revision':created['edit_version'],'title':'新增文章新标题','sidebar_label':'新增目录名'})
        added_doc=self.request('GET',self.base+'/docs/'+added)['draft_content']
        self.assertIn('title: "新增文章新标题"',added_doc);self.assertIn('sidebar_label: "新增目录名"',added_doc)
        self.assertEqual(self.service.baselines(self.admin,self.baseline),before_manifest)

        two_hundred='😀'*200
        bounded=self.request('PUT',self.base+'/docs/'+added+'/title',{
            'expected_revision':renamed['edit_version'],'title':two_hundred,'sidebar_label':'界限'})
        self.assertEqual(next(d for m in self.request('GET',self.base+'/tree')['modules'] for d in m['documents'] if d['id']==added)['title'],two_hundred)
        self.request('PUT',self.base+'/docs/'+added+'/title',{
            'expected_revision':bounded['edit_version'],'title':'😀'*201,'sidebar_label':None},status=422)
        for codepoint in list(range(0x20))+list(range(0x7f,0xa0)):
            with self.subTest(control=hex(codepoint)):
                self.request('PUT',self.base+'/docs/'+added+'/title',{
                    'expected_revision':bounded['edit_version'],'title':'前'+chr(codepoint)+'后','sidebar_label':None},status=422)

        archived=self.request('PUT',self.base+'/archive',{'expected_revision':bounded['edit_version'],'archived':True})
        self.request('PUT',self.base+'/docs/'+added+'/title',{
            'expected_revision':archived['edit_version'],'title':'归档后禁止','sidebar_label':None},status=400)
        self.assertEqual(self.request('GET',self.base)['status'],'archived')

    def test_attribute_replacement_and_batch_undo(self):
        self.edit('<Widget title="standard" href="standard" label={"standard"}>{"standard"}standard</Widget>')
        body={'expected_revision':2,'find':'standard','replacement':'Project','include_attributes':True}
        preview=self.request('POST',self.base+'/replacements/preview',body)
        self.assertEqual(len(preview['matches']),3)
        self.assertEqual(sum(m['kind']=='attribute' for m in preview['matches']),2)
        self.request('POST',self.base+'/replacements/apply',dict(body,match_ids=[m['id'] for m in preview['matches']]))
        content=self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content']
        self.assertIn('title="Project"',content);self.assertIn('href="standard"',content);self.assertIn('{"standard"}',content)
        self.request('POST',self.base+'/replacements/undo',{'expected_revision':3})
        self.assertIn('title="standard"',self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])
        self.request('POST',self.base+'/replacements/undo',{'expected_revision':4},status=400)

    def test_cleanup_unused_image_keeps_frozen_export(self):
        data=png('#8c7041')
        uploaded=self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(data).decode()},status=201)
        job=self.enqueue(['zip'],version=2)
        preview=self.request('POST',self.base+'/assets/cleanup/preview',{'expected_revision':2})
        self.assertEqual([r['resource'] for r in preview['candidates']],[uploaded['resource']])
        cleaned=self.request('POST',self.base+'/assets/cleanup/apply',{'expected_revision':2,'resources':[uploaded['resource']]})
        self.assertEqual(cleaned['physical_bytes_reclaimed'],0)
        self.assertEqual(len(self.request('GET',self.base+'/assets/catalog')),1)
        Worker(self.settings).run_once()
        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/zip',headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,200)
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:self.assertEqual(archive.read(uploaded['resource']),data)
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT COUNT(*) FROM assets').fetchone()[0],1)

    def test_reuse_and_cleanup_protect_removed_articles(self):
        uploaded=self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(png('red')).decode()},status=201)
        image=next(a for a in self.request('GET',self.base+'/assets/catalog') if a['is_project_asset'])
        reference=self.request('POST',self.base+'/assets/reference',{'expected_revision':2,'doc_id':self.doc['id'],'image_id':image['id']})
        self.assertEqual(reference['url'],uploaded['url']);self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        self.request('POST',self.base+'/assets/reference',{'expected_revision':2,'doc_id':self.doc['id'],'image_id':image['id']},account='c',status=404)
        self.edit('![reused]('+reference['url']+')',version=2)
        self.request('PUT',self.base+'/scope',{'expected_revision':3,'excluded_document_ids':[self.doc['id']]})
        preview=self.request('POST',self.base+'/assets/cleanup/preview',{'expected_revision':4})
        self.assertEqual(preview['candidates'],[]);self.assertEqual(len(preview['protected']),1)
        self.request('POST',self.base+'/assets/cleanup/apply',{'expected_revision':4,'resources':[uploaded['resource']]},status=400)
        self.request('POST',self.base+'/assets/cleanup/apply',{'expected_revision':3,'resources':[uploaded['resource']]},status=409)
        self.request('POST',self.base+'/assets/cleanup/apply',{'expected_revision':4,'resources':['static/img/screen.png']},status=400)

    def test_cleanup_blocks_ambiguous_dynamic_image_references(self):
        self.request('POST',self.base+'/assets/upload',{'expected_revision':1,'data_base64':base64.b64encode(png('red')).decode()},status=201)
        self.edit('<img src={pickImage()} />',version=2)
        preview=self.request('POST',self.base+'/assets/cleanup/preview',{'expected_revision':3})
        self.assertEqual(preview['candidates'],[])
        self.assertIn('动态',preview['protected'][0]['reason'])
        self.edit('import dynamic from "./get-image";\n\n<img src={dynamic} />',version=3)
        preview=self.request('POST',self.base+'/assets/cleanup/preview',{'expected_revision':4})
        self.assertEqual(preview['candidates'],[])

    def test_reuse_relative_image_and_original_candidate(self):
        directory=self.source/'docs/guide/images';directory.mkdir()
        (directory/'screen shot.png').write_bytes(png('red'))
        (self.source/'static/img/screen_thumb.png').write_bytes(png('blue'))
        imported=self.request('POST','/sources/import/local',{'display_name':'Relative images','directory':str(self.source)},account='a',status=201)
        project=self.request('POST','/projects',{'name':'Relative','baseline_id':imported['baseline_id']},status=201)
        root='/projects/'+project['id'];catalog=self.request('GET',root+'/assets/catalog')
        local=next(a for a in catalog if a['resource']=='docs/guide/images/screen shot.png')
        manifest=self.service.baselines(self.admin,imported['baseline_id']);start=next(d for d in manifest['documents'] if d['slug']=='/start')
        reference=self.request('POST',root+'/assets/reference',{'expected_revision':1,'doc_id':start['id'],'image_id':local['id']})
        self.assertEqual(reference['url'],'images/screen%20shot.png')
        thumb=next(a for a in catalog if a['resource']=='static/img/screen_thumb.png')
        self.assertEqual(thumb['original_candidate_id'],next(a['id'] for a in catalog if a['resource']=='static/img/screen.png'))

    def test_authentication_required(self):
        response=self.client.get('/api/v1/projects')
        self.assertEqual(response.status_code,401)
        self.assertEqual(response.json()['error']['code'],'UNAUTHORIZED')
        self.assertEqual(self.client.get('/health').status_code,200)

    def test_sources_are_admin_only_and_roots_server_owned(self):
        self.request('POST','/sources/import/local',{'display_name':'x','directory':str(self.source)},'b',403)
        self.request('POST','/sources/import/local',{'display_name':'x','directory':str(self.root)},'a',400)
        self.request('POST','/sources/import/local',{'display_name':'x','directory':str(self.source),'allow_root':str(self.root)},'a',422)

    def test_git_import_is_registered(self):
        self.settings=replace(self.settings,git_hosts=('example.invalid',))
        self.service.settings=self.settings
        from manual_factory.storage import read_snapshot
        manifest,_=read_snapshot(self.settings.storage,self.baseline)
        with patch('manual_factory.service.import_git',return_value=manifest) as mocked:
            result=self.request('POST','/sources/import/git',{'display_name':'Git fixture','repository_url':'https://example.invalid/manual.git','ref':'v1'},'a',201)
        self.assertEqual(result['baseline_id'],self.baseline)
        self.assertEqual(mocked.call_args.args[3],self.settings.git_hosts)
        self.request('POST','/sources/import/git',{'display_name':'x','repository_url':'https://unapproved.invalid/x','ref':'HEAD'},'a',400)

    def test_project_access_and_read_only_grants(self):
        self.request('GET',self.base,account='c',status=404)
        self.assertEqual(self.request('GET','/projects',account='c'),[])
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},'a')
        self.request('GET',self.base,account='d')
        self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['zip']},'d',403)
        self.request('POST',self.base+'/members',{'actor_id':'bob','access':'write'},'b',403)

    def test_optimistic_edit_and_persistence(self):
        self.edit('Updated project text')
        error=self.edit('Stale overwrite',status=409)
        self.assertEqual(error['error']['code'],'REVISION_CONFLICT')
        restarted=Service(self.settings)
        self.assertEqual(restarted.project(self.alice,self.pid)['edit_version'],2)
        doc=restarted.document(self.alice,self.pid,self.doc['id'])
        self.assertIn('Updated project text',doc['final_content'])
        self.assertNotIn('Updated project text',doc['baseline_content'])

    def test_concurrent_edit_has_one_winner(self):
        def write(content):
            try: self.service.mutate(self.alice,self.pid,1,'operations',[{'op':'OVERRIDE','doc_id':self.doc['id'],'content':content}]); return 'ok'
            except Exception as exc: return getattr(exc,'code','error')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(write,['first','second']))
        self.assertEqual(sorted(results),['REVISION_CONFLICT','ok'])

    def test_invalid_operation_rolls_back(self):
        self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'REMOVE','doc_id':'doc_'+'f'*32}]},status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'REORDER','doc_id':self.doc['id'],'position':True}]},status=422)

    def test_add_remove_restore_and_tree(self):
        new_id='new_'+'e'*32
        created=self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'ADD','doc_id':new_id,'file':'docs/guide/extra.md','content':'---\ntitle: Extra\nslug: /extra\n---\nExtra instructions'}]})
        self.assertEqual(created['edit_version'],2)
        self.request('POST',self.base+'/ops',{'expected_revision':2,'operations':[{'op':'REMOVE','doc_id':self.doc['id']}]})
        doc=self.request('GET',self.base+'/docs/'+self.doc['id'])
        self.assertTrue(doc['removed'])
        self.request('POST',self.base+'/ops',{'expected_revision':3,'operations':[{'op':'RESTORE','doc_id':self.doc['id']}]})
        self.assertFalse(self.request('GET',self.base+'/docs/'+self.doc['id'])['removed'])
        tree=self.request('GET',self.base+'/tree')
        self.assertIn(new_id,[d['id'] for m in tree['modules'] for d in m['documents']])

    def test_module_filter_and_variables(self):
        self.request('PUT',self.base+'/modules',{'expected_revision':1,'remove_modules':['billing']})
        self.service.mutate(self.alice,self.pid,2,'variables',{'PLATFORM':'Project Platform'})  # Legacy data compatibility
        self.edit('Use {{PLATFORM}}',version=3)
        self.assertIn('Project Platform',self.request('GET',self.base+'/docs/'+self.doc['id'])['final_content'])

    def test_images_and_restore(self):
        encoded=base64.b64encode(png('red')).decode()
        image=self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':encoded},status=201)
        self.assertEqual(len(self.request('GET',self.base+'/assets')),1)
        self.request('DELETE',self.base+'/assets/'+image['asset_id'],{'expected_revision':2})
        self.assertEqual(self.request('GET',self.base+'/assets'),[])
        self.request('POST',self.base+'/assets',{'expected_revision':3,'resource':'../escape.png','data_base64':encoded},status=400)

    def test_unknown_mdx_visible_in_validation(self):
        self.edit('<MissingComponent />')
        result=self.request('GET',self.base+'/validation')
        self.assertTrue(result['can_export_zip'])
        self.assertFalse(result['can_export_docx'])

    def test_missing_image_blocks_enqueue(self):
        self.edit('![Missing](/img/absent.png)')
        validation=self.request('GET',self.base+'/validation')
        self.assertFalse(validation['can_export_zip'])
        self.request('POST',self.base+'/exports',{'expected_revision':2,'outputs':['zip']},status=400)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_queue_freezes_content_and_downloads_both_artifacts(self):
        job=self.enqueue()
        self.assertEqual(job['state'],'queued')
        self.request('GET','/exports/'+job['id']+'/artifacts/zip',status=409)
        self.edit('Edited after queueing')
        self.assertEqual(Worker(self.settings).run_once(),job['id'])
        finished=self.request('GET','/exports/'+job['id'])
        self.assertEqual(finished['state'],'succeeded',finished)
        frozen=json.loads((self.settings.storage/'revisions'/job['revision_id']/'revision.json').read_text(encoding='utf-8'))
        self.assertEqual(finished['result']['word_report']['template'],frozen['word_template'])
        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/zip',headers={'Authorization':'Bearer '+'b'*32})
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertNotIn(b'Edited after queueing',archive.read(self.doc['file']))
            self.assertEqual(json.loads(archive.read('manual-build-manifest.json'))['word_template'],frozen['word_template'])
        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/docx',headers={'Authorization':'Bearer '+'b'*32})
        from docx import Document
        self.assertEqual(len(Document(io.BytesIO(response.content)).inline_shapes),1)
        self.assertEqual(len(self.request('GET',self.base+'/exports')),1)
        self.request('GET','/exports/'+job['id']+'/artifacts/zip',account='c',status=404)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_0622_schema_restart_exports_without_opening_article(self):
        # 0.6.22 already used schema 2 but did not have the save_mutations table.
        # Remove only that post-0.6.22 addition, then restart current code over the
        # persisted project. No document-read endpoint is called before export.
        self.client.close()
        with self.service.db.transaction() as con:
            self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0],8)
            con.execute('DROP TABLE save_mutations')
        self.app=create_app(self.settings);self.client=TestClient(self.app,headers={"X-Requested-With":"ManualFactory"});self.service=self.app.state.service
        with self.service.db.read() as con:
            self.assertIsNotNone(con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='save_mutations'").fetchone())
            self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0],8)
        job=self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['zip','docx']},status=202)
        self.assertEqual(Worker(self.settings).run_once(),job['id'])
        finished=self.request('GET','/exports/'+job['id'])
        self.assertEqual(finished['state'],'succeeded',finished)
        for kind in ('zip','docx'):
            response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/'+kind,headers={'Authorization':'Bearer '+'b'*32})
            self.assertEqual(response.status_code,200,response.text);self.assertGreater(len(response.content),100)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_retry_failure_uses_same_revision(self):
        no_node=replace(self.settings,node=None,node_packages=None)
        job=self.enqueue()
        Worker(no_node).run_once()
        partial=self.request('GET','/exports/'+job['id'])
        self.assertEqual(partial['state'],'partial_success')
        self.edit('Later changes')
        retry=self.request('POST','/exports/'+job['id']+'/retry',{},status=202)
        self.assertEqual(job['revision_id'],retry['revision_id'])
        self.assertEqual(retry['outputs'],['docx'])
        Worker(self.settings).run_once()
        self.assertEqual(self.request('GET','/exports/'+retry['id'])['state'],'succeeded')
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'partial_success')

    def test_worker_lease_recovery_and_claim_exclusion(self):
        job=self.enqueue(['zip'])
        first=Worker(self.settings).claim()
        self.assertIsNone(Worker(self.settings).claim())
        with self.service.db.transaction() as con:
            con.execute('UPDATE jobs SET lease_until=? WHERE id=?',(time.time()-1,job['id']))
        second=Worker(self.settings).claim()
        self.assertNotEqual(first['claim'],second['claim'])

    def test_stale_worker_cannot_overwrite_new_claim(self):
        job=self.enqueue(['zip'])
        entered=threading.Event(); resume=threading.Event()
        original=Worker._execute
        def controlled(worker,claimed):
            if threading.current_thread().name=='first-worker':
                entered.set()
                if not resume.wait(5): raise RuntimeError('Test coordination timed out')
            return original(worker,claimed)
        with patch.object(Worker,'_execute',controlled):
            thread=threading.Thread(target=Worker(self.settings).run_once,name='first-worker')
            thread.start()
            try:
                self.assertTrue(entered.wait(5))
                with self.service.db.transaction() as con:
                    con.execute('UPDATE jobs SET lease_until=? WHERE id=?',(time.time()-1,job['id']))
                Worker(self.settings).run_once()
            finally:
                resume.set(); thread.join(5)
        result=self.request('GET','/exports/'+job['id'])
        self.assertEqual(result['state'],'succeeded')
        self.assertFalse(thread.is_alive())

    def test_image_snapshot_survives_restore_after_enqueue(self):
        replacement=png('red')
        image=self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':base64.b64encode(replacement).decode()},status=201)
        job=self.enqueue(['zip'],version=2)
        self.request('DELETE',self.base+'/assets/'+image['asset_id'],{'expected_revision':2})
        Worker(self.settings).run_once()
        path=self.service.artifact(self.alice,job['id'],'zip')
        with zipfile.ZipFile(path) as archive:
            self.assertEqual(archive.read('static/img/screen.png'),replacement)

    def test_other_project_and_baseline_are_unchanged(self):
        other=self.request('POST','/projects',{'name':'Project B','baseline_id':self.baseline},'c',201)
        self.edit('Only project A')
        result=self.request('GET','/projects/'+other['id']+'/docs/'+self.doc['id'],account='c')
        self.assertNotIn('Only project A',result['final_content'])
        self.assertIn('standard platform',result['baseline_content'])

    def test_failed_artifact_only_retry_and_revision_history(self):
        job=self.enqueue(['zip'])
        self.request('POST','/exports/'+job['id']+'/retry',{},status=409)
        Worker(self.settings).run_once()
        self.request('POST','/exports/'+job['id']+'/retry',{'outputs':['zip']},status=400)
        revisions=self.request('GET',self.base+'/revisions')
        self.assertEqual(revisions[0]['id'],job['revision_id'])

    def test_corrupt_frozen_revision_fails_job(self):
        job=self.enqueue(['zip'])
        (self.settings.storage/'revisions'/job['revision_id']/'revision.json').write_text('{}')
        Worker(self.settings).run_once()
        result=self.request('GET','/exports/'+job['id'])
        self.assertEqual(result['state'],'failed')
        self.assertEqual(result['error']['code'],'REVISION_CHANGED')

    def test_download_detects_tamper(self):
        job=self.enqueue(['zip']); Worker(self.settings).run_once()
        path=self.service.artifact(self.alice,job['id'],'zip')
        path.write_bytes(b'corrupt')
        self.request('GET','/exports/'+job['id']+'/artifacts/zip',status=409)

    def test_body_size_and_structured_errors(self):
        limited=TestClient(create_app(replace(self.settings,max_body=128)))
        response=limited.post('/api/v1/projects',content=b'x'*129,headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,413)
        limited.close()
        self.request('GET','/projects/not-a-project-id',status=422)
        self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['exe']},status=422)

    def test_credential_input_not_recorded(self):
        error=self.edit('-----BEGIN PRIVATE KEY-----',status=400)
        self.assertEqual(error['error']['code'],'SECRET_DETECTED')
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_openapi_contains_typed_operations(self):
        schema=self.client.get('/openapi.json').json()
        self.assertIn('/api/v1/projects/{project_id}/exports',schema['paths'])
        self.assertIn('Operations',schema['components']['schemas'])

    def test_me_returns_no_credential(self):
        result=self.request('GET','/me')
        self.assertEqual(result,{'id':'alice','role':'editor','username':'alice','protected':False})

    def test_edit_draft_preserves_variables(self):
        self.service.mutate(self.alice,self.pid,1,'variables',{'PLATFORM':'Customer Platform'})  # Legacy data compatibility
        self.edit('Welcome to {{PLATFORM}}',version=2)
        document=self.request('GET',self.base+'/docs/'+self.doc['id'])
        self.assertIn('{{PLATFORM}}',document['draft_content'])
        self.assertIn('Customer Platform',document['final_content'])
        self.assertNotIn('{{PLATFORM}}',document['final_content'])

    def test_image_catalog_and_authorized_raster_preview(self):
        images=self.request('GET',self.base+'/assets/catalog')
        self.assertEqual(len(images),1)
        image=images[0]
        response=self.client.get('/api/v1'+self.base+'/images/'+image['id'],headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.headers['content-type'],'image/png')
        self.assertEqual(response.headers['cache-control'],'private, no-cache')
        self.request('GET',self.base+'/images/'+image['id'],account='c',status=404)
        self.request('GET',self.base+'/images/image_'+'f'*32,status=404)

    def test_standard_preview_survives_replacement(self):
        image=self.request('GET',self.base+'/assets/catalog')[0]
        before=self.client.get('/api/v1'+self.base+'/images/'+image['id'],headers={'Authorization':'Bearer '+'b'*32}).content
        self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':image['resource'],'data_base64':base64.b64encode(png('red')).decode()},status=201)
        after=self.client.get('/api/v1'+self.base+'/images/'+image['id'],headers={'Authorization':'Bearer '+'b'*32}).content
        standard=self.client.get('/api/v1'+self.base+'/images/'+image['id']+'?standard=true',headers={'Authorization':'Bearer '+'b'*32}).content
        self.assertNotEqual(before,after); self.assertEqual(before,standard)

    def test_archive_blocks_edits_and_exports(self):
        archived=self.request('PUT',self.base+'/archive',{'expected_revision':1,'archived':True})
        self.assertEqual(archived['status'],'archived')
        self.edit('not allowed',version=2,status=400)
        self.request('POST',self.base+'/exports',{'expected_revision':2,'outputs':['zip']},status=400)
        self.request('POST',self.base+'/assets',{'expected_revision':2,'resource':'static/img/screen.png','data_base64':base64.b64encode(png('red')).decode()},status=400)
        self.request('PUT',self.base+'/archive',{'expected_revision':2,'archived':False})
        self.edit('Allowed after restore',version=3)

    def test_removed_added_chapter_remains_in_tree(self):
        new_id='new_'+'a'*32
        self.request('POST',self.base+'/ops',{'expected_revision':1,'operations':[{'op':'ADD','doc_id':new_id,'file':'docs/guide/extra.md','content':'---\ntitle: Extra\nslug: /extra\n---\nText'},{'op':'REMOVE','doc_id':new_id}]})
        tree=self.request('GET',self.base+'/tree')
        chapter=next(d for m in tree['modules'] for d in m['documents'] if d['id']==new_id)
        self.assertEqual(chapter['state'],'removed')
        self.request('POST',self.base+'/ops',{'expected_revision':2,'operations':[{'op':'RESTORE','doc_id':new_id}]})
        restored=self.request('GET',self.base+'/docs/'+new_id)
        self.assertFalse(restored['removed'])
        self.assertIn('Text',restored['draft_content'])

    def test_ui_permissions_reflect_read_grants(self):
        self.assertTrue(self.request('GET',self.base)['can_write'])
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},'a')
        self.assertFalse(self.request('GET',self.base,account='d')['can_write'])

    def test_built_workbench_is_served_without_authentication(self):
        if not (Path(__file__).resolve().parents[1]/'frontend/dist/index.html').exists(): self.skipTest('Frontend not built')
        response=self.client.get('/')
        self.assertEqual(response.status_code,200)
        self.assertIn('一册・手册编辑交付平台',response.text)

    def test_unexpected_errors_are_structured_without_details(self):
        client=TestClient(self.app,raise_server_exceptions=False)
        try:
            with patch.object(self.service,'projects',side_effect=RuntimeError('synthetic sensitive detail')):
                response=client.get('/api/v1/projects',headers={'Authorization':'Bearer '+'b'*32})
            self.assertEqual(response.status_code,500)
            self.assertEqual(response.json()['error']['code'],'INTERNAL_ERROR')
            self.assertNotIn('sensitive detail',response.text)
        finally: client.close()


if __name__=='__main__': unittest.main()

