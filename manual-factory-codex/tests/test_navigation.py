import copy
import unittest
from manual_factory import navigation as nav
from manual_factory.errors import FactoryError


class NavigationTests(unittest.TestCase):
    def setUp(self):
        self.docs=[dict(id='doc_'+str(i)*32,native_id=str(i),file=f'docs/{folder}/{i}.md',title=title,body='',state='inherited',order=[[i,f'{i}.md']],meta={}) for i,folder,title in ((1,'guide','Guide'),(2,'guide','Article'),(3,'billing','Price'))]
        self.base={'categories':{'docs/guide':{'label':'Guide'},'docs/billing':{'label':'Billing'}}}
    def test_stable_initialization_includes_articles_once_and_coalesces_intro(self):
        a=nav.derive(self.docs,self.base);self.assertEqual(a,nav.derive(self.docs,self.base));nav.validate(a,self.docs)
        self.assertEqual(len([n for n in a['nodes'] if n['kind']=='article']),3)
        self.assertEqual(next(n for n in a['nodes'] if n.get('doc_id')==self.docs[1]['id'])['parent_id'],nav.article_id(self.docs[0]['id']))
        self.assertEqual(nav.resolve(self.docs,self.base,{'navigation':a}),a)
    def test_move_keeps_documents_and_detects_cycles_anchor_and_noop(self):
        original=copy.deepcopy(self.docs);a=nav.derive(self.docs,self.base)
        values=dict(node_id=nav.article_id(self.docs[0]['id']),target_parent_id=None,placement='last',anchor_id=None)
        moved,affected=nav.move(a,self.docs,values);self.assertEqual(len(affected),2);self.assertEqual(original,self.docs)
        self.assertEqual(nav.move(moved,self.docs,values)[0],moved)
        for parent,placement,anchor in ((nav.article_id(self.docs[1]['id']),'last',None),(None,'after','missing')):
            with self.assertRaises(FactoryError):nav.move(a,self.docs,dict(values,target_parent_id=parent,placement=placement,anchor_id=anchor))
    def test_duplicate_unknown_missing_parent_and_deep_tree_rejected(self):
        a=nav.derive(self.docs,self.base)
        for change in ('duplicate','parent','missing','depth'):
            bad=copy.deepcopy(a)
            if change=='duplicate':bad['nodes'].append(copy.deepcopy(bad['nodes'][0]))
            if change=='parent':bad['nodes'][0]['parent_id']='missing'
            if change=='missing':bad['nodes']=[n for n in bad['nodes'] if n.get('doc_id')!=self.docs[1]['id']]
            if change=='depth':
                parent=None
                for i in range(10):
                    ident='group_'+str(i);bad['nodes'].append(dict(id=ident,kind='group',parent_id=parent,position=0,title='Deep'));parent=ident
            with self.assertRaises(FactoryError):nav.validate(bad,self.docs)
    def test_removed_target_and_body_heading_depth_rejected(self):
        a=nav.derive(self.docs,self.base);self.docs[0]['state']='removed'
        with self.assertRaises(FactoryError):nav.move(a,self.docs,dict(node_id=nav.article_id(self.docs[2]['id']),target_parent_id=nav.article_id(self.docs[0]['id']),placement='last'))
        self.docs[0]['state']='inherited';parent=None
        for i in range(8):
            ident='g'+str(i);a['nodes'].append(dict(id=ident,kind='group',parent_id=parent,position=0,title='Deep'));parent=ident
        self.docs[2]['body']='## Intro\n\n### Detail'
        with self.assertRaises(FactoryError):nav.move(a,self.docs,dict(node_id=nav.article_id(self.docs[2]['id']),target_parent_id=parent,placement='last'))

    def test_addition_in_new_storage_folder_creates_parent_without_losing_moved_nodes(self):
        a=nav.derive(self.docs,self.base)
        a,_=nav.move(a,self.docs,dict(node_id=nav.article_id(self.docs[1]['id']),target_parent_id=None,placement='last'))
        self.docs.append(dict(id='new_'+'f'*32,native_id='custom/new',file='docs/custom/new.md',title='New',body='',state='added',meta={},order=[[4,'new']]))
        updated=nav.resolve(self.docs,self.base,{'navigation':a})
        fresh=next(n for n in updated['nodes'] if n.get('doc_id')==self.docs[-1]['id'])
        self.assertEqual(next(n for n in updated['nodes'] if n['id']==fresh['parent_id'])['title'],'custom')
        self.assertIsNone(next(n for n in updated['nodes'] if n.get('doc_id')==self.docs[1]['id'])['parent_id'])

    def test_legacy_excluded_intro_keeps_active_children_without_reviving_content(self):
        self.docs[0]['state']='removed'
        a=nav.derive(self.docs,self.base);nav.validate(a,self.docs)
        intro=next(n for n in a['nodes'] if n.get('doc_id')==self.docs[0]['id'])
        child=next(n for n in a['nodes'] if n.get('doc_id')==self.docs[1]['id'])
        self.assertEqual(intro['parent_id'],child['parent_id'])
        self.assertEqual(next(n for n in a['nodes'] if n['id']==child['parent_id'])['kind'],'group')
        active=nav.active_outline(nav.freeze(a,[d for d in self.docs if d['state']!='removed']),[d for d in self.docs if d['state']!='removed'])
        self.assertNotIn(self.docs[0]['id'],[d['id'] for d in active]);self.assertIn(self.docs[1]['id'],[d['id'] for d in active])


if __name__=='__main__':unittest.main()
