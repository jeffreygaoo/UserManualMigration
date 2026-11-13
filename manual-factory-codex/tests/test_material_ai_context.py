import unittest
from tests import test_material_workspace as fixture
from manual_factory.material_ai_context import prepare_context
from manual_factory.errors import FactoryError
class ContextTests(unittest.TestCase):
    setUp=fixture.WorkspaceTests.setUp
    tearDown=fixture.WorkspaceTests.tearDown
    request=fixture.WorkspaceTests.request
    create=fixture.WorkspaceTests.create
    prefix=fixture.WorkspaceTests.prefix
    upload=fixture.WorkspaceTests.upload
    drain=fixture.WorkspaceTests.drain
    bind=fixture.WorkspaceTests.bind
    def test_context_boundaries(self):
        p=self.create();u=self.upload(b'# Guide\n\nEvidence text','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        with self.service.db.read() as con:
            bid=con.execute('SELECT id FROM material_blocks WHERE job_id=?',(u['job_id'],)).fetchone()[0]
        response=self.request('POST',self.prefix(p)+'/ai/context',dict(expected_revision=2,block_ids=[bid]));self.assertEqual(response['sources'][0]['id'],bid)
        result=prepare_context(self.service,self.alice,p['id'],2,[bid]);self.assertEqual(result['sources'][0]['job_id'],u['job_id'])
        for revision,ids,limit in [(1,[bid],24000),(2,[bid,bid],24000),(2,[bid],1),(2,['missing'],24000)]:
            with self.assertRaises(FactoryError):prepare_context(self.service,self.alice,p['id'],revision,ids,limit)

    def test_generation_reuses_writer_and_rechecks_revision(self):
        from unittest.mock import patch
        from manual_factory.material_ai_context import generate
        p=self.create();u=self.upload(b'# Evidence','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        with self.service.db.read() as con:
            bid=con.execute('SELECT id FROM material_blocks WHERE job_id=?',(u['job_id'],)).fetchone()[0]
        values=dict(expected_revision=2,block_ids=[bid],title='Guide',prompt='Write guide',connection_id='test',model='test',chapter_id=None)
        def execute(actor,pid,values,work,**kwargs):
            self.assertTrue(kwargs['allow_material']);return work({'model':'test'})
        with patch.object(self.service.ai_shared,'execute',side_effect=execute),patch.object(self.service.ai,'generate',return_value={'content':'# Guide'}) as writer:
            result=generate(self.service,self.alice,p['id'],values)
            self.assertEqual(result['content'],'# Guide');self.assertEqual(result['sources'][0]['id'],bid)
            self.assertIn('Evidence',writer.call_args.kwargs['references'])
            def changed(*args,**kwargs):
                with self.service.db.transaction() as con:con.execute('UPDATE projects SET edit_version=edit_version+1 WHERE id=?',(p['id'],))
                return {'content':'stale'}
            writer.side_effect=changed
            with self.assertRaises(FactoryError):generate(self.service,self.alice,p['id'],values)

    def test_evidence_can_be_selected_across_parse_pages(self):
        p=self.create();u=self.upload(('\n\n'.join('Paragraph '+str(i) for i in range(45))).encode(),'pages.md',project_id=p['id']);self.drain();self.bind(p,u)
        first=self.request('GET','/materials/versions/'+u['version_id']+'/parse?job_id='+u['job_id']+'&offset=0&limit=20')
        last=self.request('GET','/materials/versions/'+u['version_id']+'/parse?job_id='+u['job_id']+'&offset=40&limit=20')
        self.assertEqual(len(first['blocks']),20);self.assertEqual(len(last['blocks']),5)
        ids=[first['blocks'][0]['id'],last['blocks'][-1]['id']]
        context=self.request('POST',self.prefix(p)+'/ai/context',dict(expected_revision=2,block_ids=ids))
        self.assertEqual([b['id'] for b in context['sources']],ids)

    def test_adoption_is_atomic_and_records_sources(self):
        import time,json
        p=self.create();u=self.upload(b'# Source','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        chapter=dict(id='mch_'+'a'*32,parent_id=None,title='Guide',node_kind='article',position=0,content='old')
        self.request('PUT',self.prefix(p)+'/content',dict(expected_revision=2,chapters=[chapter]))
        with self.service.db.read() as con:bid=con.execute('SELECT id FROM material_blocks WHERE job_id=?',(u['job_id'],)).fetchone()[0]
        context=prepare_context(self.service,self.alice,p['id'],3,[bid]);cid='mcand_'+'b'*32
        with self.service.db.transaction() as con:con.execute('INSERT INTO material_ai_candidates VALUES(?,?,?,?,?,?,?,?,0)',(cid,p['id'],self.alice.id,chapter['id'],3,'new',json.dumps(context['sources']),time.time()))
        route=self.prefix(p)+'/ai/candidates/'+cid+'/adopt'
        self.request('POST',route,dict(expected_revision=2),status=409)
        result=self.request('POST',route,dict(expected_revision=3));self.assertEqual(result['chapters'][0]['content'],'new')
        trace=self.request('GET',self.prefix(p)+'/chapters/'+chapter['id']+'/sources');self.assertEqual(trace['items'][0]['block_id'],bid);self.assertTrue(trace['items'][0]['batch_id']);self.assertEqual(trace['items'][0]['job_id'],u['job_id']);self.assertIsNotNone(trace['items'][0]['position'])
        self.request('POST',route,dict(expected_revision=4),status=400)
        plan=self.request('GET','/projects/'+p['id']+'/deletion-preview')
        self.request('POST','/projects/'+p['id']+'/delete',dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']))

    def test_real_writer_material_messages_and_boundary_repair(self):
        from unittest.mock import patch
        import json
        from manual_factory.material_ai_context import generate
        p=self.create();u=self.upload(b'# Source\n\nPlatform fact','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        with self.service.db.read() as con:bid=con.execute('SELECT id FROM material_blocks WHERE job_id=?',(u['job_id'],)).fetchone()[0]
        values=dict(expected_revision=2,block_ids=[bid],title='Guide',prompt='Write',connection_id='test',model='test',chapter_id=None)
        calls=[]
        def upstream(config,messages,*args):
            calls.append(messages)
            yield 'I will first review the documents.' if len(calls)==1 else '# Guide\n\nPlatform fact.'
        def execute(actor,pid,values,work,**kwargs):return work(dict(api_key='synthetic-material-key',model='test',provider='custom',_shared=True))
        with patch.object(self.service.ai_shared,'execute',side_effect=execute),patch('manual_factory.ai_provider.stream',side_effect=upstream):
            result=generate(self.service,self.alice,p['id'],values,on_event=lambda e:None)
        self.assertEqual(len(calls),2);self.assertEqual(result['content'],'# Guide\n\nPlatform fact.')
        self.assertIn('平台是否支持',calls[0][0]['content']);self.assertIn('不得编造图片路径',calls[0][1]['content'])
        with self.service.db.read() as con:self.assertIsNotNone(con.execute('SELECT id FROM material_ai_candidates WHERE id=?',(result['candidate_id'],)).fetchone())

    def test_table_evidence_and_existing_image_survive_real_writer(self):
        import json,re
        from unittest.mock import patch
        from manual_factory.material_ai_context import generate
        p=self.create();u=self.upload(b'# Source','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        image='![原有插图](/img/projects/example/screen.png)'
        chapter=dict(id='mch_'+'c'*32,parent_id=None,title='Guide',node_kind='article',position=0,content='原文\n\n'+image)
        self.request('PUT',self.prefix(p)+'/content',dict(expected_revision=2,chapters=[chapter]))
        rows=[['名称','说明'],['A','第一行\n第二行'],['B','含 | 分隔符']]
        with self.service.db.transaction() as con:
            bid=con.execute('SELECT id FROM material_blocks WHERE job_id=?',(u['job_id'],)).fetchone()[0]
            con.execute("UPDATE material_blocks SET kind='table',content=? WHERE id=?",(json.dumps(dict(rows=rows)),bid))
        def upstream(config,messages,*args):
            text=messages[1]['content'];self.assertIn('第二行',text);self.assertIn('不推测未提供的值',text)
            token=re.search(r'MFKEEP[0-9a-f]+X[0-9]+END',text)[0]
            yield '# Guide\n\n调整后的正文。\n\n'+token
        def execute(actor,pid,values,work,**kwargs):return work(dict(api_key='synthetic-material-key',model='test',provider='custom',_shared=True))
        values=dict(expected_revision=3,block_ids=[bid],title='Guide',prompt='改写',connection_id='test',model='test',chapter_id=chapter['id'])
        with patch.object(self.service.ai_shared,'execute',side_effect=execute),patch('manual_factory.ai_provider.stream',side_effect=upstream):result=generate(self.service,self.alice,p['id'],values,on_event=lambda e:None)
        self.assertIn(image,result['content']);self.assertNotIn('MFKEEP',result['content'])

    def test_candidate_management_is_private_and_expiration_independent(self):
        import time
        from manual_factory.material_ai_context import cleanup_candidates
        p=self.create();chapter=dict(id='mch_'+'e'*32,parent_id=None,title='Guide',node_kind='article',position=0,content='original')
        self.request('PUT',self.prefix(p)+'/content',dict(expected_revision=1,chapters=[chapter]))
        root=self.prefix(p)+'/ai/candidates';cid='mcand_'+'f'*32
        with self.service.db.transaction() as con:
            con.execute('INSERT INTO material_ai_candidates VALUES(?,?,?,?,?,?,?,?,0)',(cid,p['id'],self.alice.id,chapter['id'],2,'candidate','[]',time.time()))
        result=self.request('GET',root);self.assertEqual(len(result['items']),1);self.assertNotIn('content',result['items'][0])
        self.assertTrue(self.request('GET',root+'/'+cid)['can_adopt'])
        self.request('GET',root+'/'+cid,account='a',status=404)
        with self.service.db.transaction() as con:con.execute('UPDATE material_ai_candidates SET created=? WHERE id=?',(time.time()-86401,cid))
        self.assertTrue(self.request('GET',root+'/'+cid)['expired']);self.assertFalse(self.request('GET',root+'/'+cid)['can_adopt'])
        self.assertEqual(cleanup_candidates(self.service),1);self.request('GET',root+'/'+cid,status=404)
        with self.service.db.transaction() as con:con.execute('INSERT INTO material_ai_candidates VALUES(?,?,?,?,?,?,?,?,0)',(cid,p['id'],self.alice.id,chapter['id'],2,'candidate','[]',time.time()))
        self.request('DELETE',root+'/'+cid,{});self.assertEqual(self.request('GET',root)['items'],[])
        self.assertEqual(self.request('GET',self.prefix(p)+'/workspace')['chapters'][0]['content'],'original')

    def test_adoption_rolls_back_when_source_record_fails(self):
        import json,time,sqlite3
        from manual_factory.material_ai_context import adopt
        p=self.create();chapter=dict(id='mch_'+'7'*32,parent_id=None,title='Guide',node_kind='article',position=0,content='original')
        self.request('PUT',self.prefix(p)+'/content',dict(expected_revision=1,chapters=[chapter]))
        cid='mcand_'+'8'*32
        source=dict(version_id='missing-version',id='missing-block',name='missing',locator='{}')
        with self.service.db.transaction() as con:con.execute('INSERT INTO material_ai_candidates VALUES(?,?,?,?,?,?,?,?,0)',(cid,p['id'],self.alice.id,chapter['id'],2,'changed',json.dumps([source]),time.time()))
        with self.assertRaises(sqlite3.IntegrityError):adopt(self.service,self.alice,p['id'],cid,2)
        result=self.request('GET',self.prefix(p)+'/workspace');self.assertEqual(result['project']['edit_version'],2);self.assertEqual(result['chapters'][0]['content'],'original')
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT adopted FROM material_ai_candidates WHERE id=?',(cid,)).fetchone()[0],0)
