import unittest,os,json
from pathlib import Path
from tests import test_material_workspace as fixture
from manual_factory.export_process import execute

class DeliveryTests(unittest.TestCase):
    setUp=fixture.WorkspaceTests.setUp
    tearDown=fixture.WorkspaceTests.tearDown
    request=fixture.WorkspaceTests.request
    create=fixture.WorkspaceTests.create
    prefix=fixture.WorkspaceTests.prefix
    def test_material_snapshot_is_independent_and_word_only(self):
        p=self.create();root=self.prefix(p)
        from tests.support import png
        from manual_factory.storage import digest
        from manual_factory.database import now
        image=png('blue')
        with self.service.db.transaction() as con:con.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?)',('asset_'+'a'*32,p['id'],'static/img/projects/screen.png',digest(image),'image/png',image,now()))
        rows=[dict(id='mch_'+'1'*32,parent_id=None,title='模块',node_kind='group',position=0,content=''),dict(id='mch_'+'2'*32,parent_id='mch_'+'1'*32,title='文章',node_kind='article',position=0,content='正文\n\n## 小节\n\n说明\n\n![插图](/img/projects/screen.png)\n\n|名称|值|\n|---|---|\n|A|1|')]
        rows[1]['content']+='\n'+''.join('|项目'+str(i)+'|跨页表格验证|\n' for i in range(65))
        self.request('PUT',root+'/content',dict(expected_revision=1,chapters=rows))
        job=self.request('POST',root+'/exports',dict(expected_revision=2),status=202)
        self.assertEqual(job['outputs'],['docx']);self.request('POST',root+'/exports',dict(expected_revision=2),status=409)
        rows[1]['content']='后续修改';self.request('PUT',root+'/content',dict(expected_revision=2,chapters=rows))
        with self.service.db.read() as con:
            manifest=json.loads(con.execute('SELECT manifest FROM revisions WHERE id=?',(job['revision_id'],)).fetchone()[0])
        self.assertIsNone(manifest['baseline_id']);self.assertIn('正文',manifest['documents'][1]['body']);self.assertEqual([d['_word_level'] for d in manifest['documents']],[1,2])
        history=self.request('GET',root+'/exports');self.assertEqual(history[0]['id'],job['id'])
        if not self.settings.node:return
        from manual_factory.worker import Worker
        Worker(self.settings).run_once()
        completed=self.request('GET','/exports/'+job['id'])
        result=completed['result']
        self.assertEqual(result['state'],'succeeded',result)
        from docx import Document
        path=self.settings.storage/'exports'/result['id']/result['artifacts']['docx']['file'];doc=Document(path)
        headings=[(p.text,p.style.name) for p in doc.paragraphs if p.style.name.startswith('Heading')]
        self.assertEqual(len(doc.inline_shapes),1);self.assertGreaterEqual(len(doc.tables),1);self.assertIn(('模块','Heading 1'),headings);self.assertIn(('文章','Heading 2'),headings)
        self.assertTrue(any('正文' in p.text for p in doc.paragraphs));self.assertFalse(any('后续修改' in p.text for p in doc.paragraphs))

        response=self.client.get('/api/v1/exports/'+job['id']+'/artifacts/docx',headers={'Authorization':'Bearer '+'b'*32});self.assertEqual(response.status_code,200)
        if os.environ.get('FACTORY_MATERIAL_DOCX_SAMPLE'):
            import shutil
            shutil.copyfile(path,os.environ['FACTORY_MATERIAL_DOCX_SAMPLE'])
        plan=self.request('POST','/projects/'+p['id']+'/exports/deletion-preview',dict(job_ids=[job['id']]))
        self.request('POST','/projects/'+p['id']+'/exports/delete',dict(job_ids=[job['id']],confirmation=plan['confirmation'],plan_token=plan['plan_token']))
        self.assertEqual(self.request('GET',root+'/workspace')['chapters'][1]['content'],'后续修改')

    def test_missing_image_fails_and_retry_keeps_frozen_input(self):
        if not self.settings.node:self.skipTest('Trusted Node runtime required')
        from manual_factory.worker import Worker
        p=self.create();root=self.prefix(p);row=dict(id='mch_'+'9'*32,parent_id=None,title='Article',node_kind='article',position=0,content='![missing](/img/missing.png)')
        self.request('PUT',root+'/content',dict(expected_revision=1,chapters=[row]))
        job=self.request('POST',root+'/exports',dict(expected_revision=2),status=202);Worker(self.settings).run_once()
        failed=self.request('GET','/exports/'+job['id']);self.assertEqual(failed['state'],'failed')
        row['content']='later fixed';self.request('PUT',root+'/content',dict(expected_revision=2,chapters=[row]))
        retry=self.request('POST','/exports/'+job['id']+'/retry',dict(outputs=['docx']),status=202)
        self.assertEqual(retry['revision_id'],job['revision_id']);Worker(self.settings).run_once();self.assertEqual(self.request('GET','/exports/'+retry['id'])['state'],'failed')
