import copy,json,unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from tests import test_api as fixtures
from manual_factory import chapter_status
from manual_factory.overlay import merge

class ChapterStatusTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    def op(self,kind,version=1,doc=None,status=200,account='b'):
        return self.request('POST',self.base+'/ops',dict(expected_revision=version,operations=[dict(op=kind,doc_id=doc or self.doc['id'])]),account=account,status=status)

    def test_status_tree_and_article_never_load_full_source_images_or_word(self):
        before=self.request('GET',self.base+'/docs/'+self.doc['id'])
        with patch('manual_factory.service.read_snapshot',side_effect=AssertionError('full source')),patch.object(self.service,'_assets',side_effect=AssertionError('image blobs')),patch.object(self.service.templates,'resolve',side_effect=AssertionError('word template')),patch('manual_factory.images.inspect_image',side_effect=AssertionError('image decode')):
            self.op('REMOVE');self.request('GET',self.base+'/tree');self.op('RESTORE',2)
            after=self.request('GET',self.base+'/docs/'+self.doc['id'])
        self.assertEqual(after['final_content'],before['final_content']);self.assertEqual(after['draft_content'],before['draft_content'])

    def test_light_validation_matches_full_merge_for_scope_routes_and_new_article_history(self):
        new_id='new_'+'9'*32
        configs=[{},dict(operations=[dict(op='OVERRIDE',doc_id=self.doc['id'],content='Changed body'),dict(op='REMOVE',doc_id=self.doc['id']),dict(op='RESTORE',doc_id=self.doc['id'])]),dict(operations=[dict(op='ADD',doc_id=new_id,file='docs/guide/extra.md',content='---\ntitle: Extra\nslug: /extra\n---\nOriginal'),dict(op='OVERRIDE',doc_id=new_id,content='Updated addition'),dict(op='REMOVE',doc_id=new_id),dict(op='RESTORE',doc_id=new_id)]),dict(excluded_document_ids=[self.doc['id']]),dict(routes={self.doc['id']:'/changed'},route_aliases={'/start':self.doc['id']})]
        from manual_factory.storage import read_snapshot
        baseline,files=read_snapshot(self.settings.storage,self.baseline)
        for extra in configs:
            config={**self.project['config'],**extra}
            full,_=merge(baseline,files,config)
            light,_=merge(baseline,{k:b'' for k in files},config,structure_only=True)
            for fields in (('id','title','slug','file','state','body','meta'),):
                self.assertEqual([{k:d[k] for k in fields} for d in full['documents']],[{k:d[k] for k in fields} for d in light['documents']])

    def test_reintroduced_slug_conflict_is_atomic(self):
        self.op('REMOVE');new_id='new_'+'a'*32
        self.request('POST',self.base+'/ops',dict(expected_revision=2,operations=[dict(op='ADD',doc_id=new_id,file='docs/guide/new.md',content='---\ntitle: Same route\nslug: /start\n---\nText')]))
        result=self.op('RESTORE',3,status=400)
        self.assertEqual(result['error']['code'],'SLUG_CONFLICT');self.assertEqual(self.request('GET',self.base)['edit_version'],3)

    def test_validation_outside_writer_and_revision_rechecked_at_commit(self):
        original=chapter_status.resolve
        def race(*args,**kwargs):
            result=original(*args,**kwargs)
            # This would block/fail if the outer validation held a write transaction.
            with self.service.db.transaction() as con:con.execute('UPDATE projects SET edit_version=edit_version+1 WHERE id=?',(self.pid,))
            return result
        with patch('manual_factory.chapter_status.resolve',side_effect=race):result=self.op('REMOVE',status=409)
        self.assertEqual(result['error']['code'],'REVISION_CONFLICT')
        self.assertEqual(self.request('GET',self.base)['config']['operations'],[])

    def test_role_revoked_during_validation_cannot_commit(self):
        original=chapter_status.resolve
        def revoke(*args,**kwargs):
            result=original(*args,**kwargs)
            with self.service.db.transaction() as con:con.execute("UPDATE users SET role='viewer' WHERE id=?",(self.alice.id,))
            return result
        with patch('manual_factory.chapter_status.resolve',side_effect=revoke):self.op('REMOVE',status=403)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_target_integrity_restore_and_full_export_validation_remain(self):
        self.op('REMOVE')
        file=self.settings.storage/'baseline'/self.baseline/'source'/self.doc['file'];file.write_text('tampered',encoding='utf-8')
        self.assertEqual(self.op('RESTORE',2,status=400)['error']['code'],'BASELINE_CHANGED')
        self.assertEqual(self.request('GET',self.base)['edit_version'],2)
        from manual_factory.storage import read_snapshot
        from manual_factory.errors import FactoryError
        with self.assertRaises(FactoryError) as error:read_snapshot(self.settings.storage,self.baseline)
        self.assertEqual(error.exception.code,'BASELINE_CHANGED')

    def test_failed_audit_rolls_back_operation_revision_and_override(self):
        with patch('manual_factory.chapter_status.audit',side_effect=RuntimeError('synthetic DB failure')):
            with self.assertRaises(RuntimeError):self.service.mutate(self.alice,self.pid,1,'operations',[dict(op='REMOVE',doc_id=self.doc['id'])])
        project=self.request('GET',self.base);self.assertEqual(project['edit_version'],1);self.assertEqual(project['config']['operations'],[])
        with self.service.db.read() as con:self.assertEqual(con.execute('SELECT COUNT(*) FROM overrides WHERE project_id=?',(self.pid,)).fetchone()[0],0)
        self.op('REMOVE')

    def test_ops_and_followup_reads_have_safe_timing(self):
        with self.assertLogs('uvicorn.error',level='INFO') as logs:
            response=self.client.post('/api/v1'+self.base+'/ops',json=dict(expected_revision=1,operations=[dict(op='REMOVE',doc_id=self.doc['id'])]),headers={'Authorization':'Bearer '+'b'*32})
        self.assertEqual(response.status_code,200,response.text)
        metrics=response.headers['server-timing'];self.assertIn('ops_validate;',metrics);self.assertNotIn('baseline_read;',metrics);self.assertNotIn('project_assets;',metrics)
        record=json.loads(logs.records[-1].getMessage());self.assertEqual(record['operation_types'],['REMOVE']);self.assertEqual(record['operation_count'],1)
        self.assertNotIn('b'*32,str(record));self.assertNotIn(self.doc['id'],str(record))
        for route in (self.base+'/tree',self.base+'/docs/'+self.doc['id']):
            r=self.client.get('/api/v1'+route,headers={'Authorization':'Bearer '+'b'*32});self.assertIn('structure_index;',r.headers['server-timing'])
