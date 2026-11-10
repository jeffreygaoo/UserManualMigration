import unittest
from tests import test_api
from manual_factory.overlay import merge
from manual_factory.storage import read_snapshot

class ArticleViewTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def test_targeted_view_matches_full_merge_for_edits_routes_and_variables(self):
        baseline,files=read_snapshot(self.settings.storage,self.baseline)
        config=self.project['config']
        config['variables']={'PLATFORM':'项目平台'}
        config['operations']=[{'op':'OVERRIDE','doc_id':self.doc['id'],'content':'{{PLATFORM}} [计费](/billing)\n![图](/img/screen.png)'}]
        for render in (True,False):
            full,_=merge(baseline,files,config,render=render)
            view,_=merge(baseline,files,config,render=render,view_doc_id=self.doc['id'])
            expected=next(d for d in full['documents'] if d['id']==self.doc['id'])
            self.assertEqual(view['documents'],[expected])
        self.assertEqual(len(baseline['documents']),2)
    def test_added_and_removed_views_match_full(self):
        baseline,files=read_snapshot(self.settings.storage,self.baseline)
        config=self.project['config'];doc_id='new_'+'e'*32
        config['operations']=[{'op':'ADD','doc_id':doc_id,'file':'docs/guide/new.md','content':'---\ntitle: New\nslug: /new\n---\nNew article'}]
        full,_=merge(baseline,files,config);view,_=merge(baseline,files,config,view_doc_id=doc_id)
        self.assertEqual(view['documents'],[next(d for d in full['documents'] if d['id']==doc_id)])
        config['excluded_document_ids']=[doc_id]
        self.assertEqual(merge(baseline,files,config,view_doc_id=doc_id)[0]['documents'],[])
