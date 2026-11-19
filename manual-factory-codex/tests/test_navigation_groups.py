"""Stage 1 contract for directory ordering: pure group nodes share the article move contract."""
import json
import unittest
import zipfile
from unittest.mock import patch
from tests import test_navigation_api as fixtures
from manual_factory import navigation
from manual_factory.navigation import active_outline,move,present,subtree_stats
from manual_factory.storage import canonical


class NavigationGroupTests(unittest.TestCase):
    setUp=fixtures.NavigationAPITests.setUp
    tearDown=fixtures.NavigationAPITests.tearDown
    request=fixtures.NavigationAPITests.request

    def nodes(self):
        return self.request('GET',self.base+'/navigation')['nodes']

    def group(self,title):
        return next(n for n in self.nodes() if n['kind']=='group' and n['title']==title)

    def add(self,revision,doc_id,file,title,slug,parent_node_id=None):
        operation=dict(op='ADD',doc_id=doc_id,file=file,content=f'---\ntitle: {title}\nslug: {slug}\n---\n\n{title} body.')
        if parent_node_id:operation['parent_node_id']=parent_node_id
        return self.request('POST',self.base+'/ops',dict(expected_revision=revision,operations=[operation]))

    def move(self,revision,node_id,target_parent_id=None,placement='last',anchor_id=None,status=200,preview=False,account='b'):
        values=dict(expected_revision=revision,node_id=node_id,target_parent_id=target_parent_id,placement=placement)
        if anchor_id:values['anchor_id']=anchor_id
        return self.request('POST',self.base+'/navigation/move'+('-preview' if preview else ''),values,status=status,account=account)

    def audit_count(self):
        with self.service.db.read() as con:
            return con.execute('SELECT COUNT(*) FROM audit_events').fetchone()[0]

    def test_group_reorder_at_root_with_derived_subtree_counts(self):
        before=self.audit_count();guide=self.group('Guide')
        preview=self.move(1,guide['id'],None,'first',preview=True)
        self.assertFalse(preview['changed'])
        self.assertEqual(preview['subtree'],dict(directories=0,articles=1,included=1,excluded=0))
        self.assertEqual(preview['before_path'],['Guide'])
        # Guide is already first: a same-position move must not bump the revision or audit.
        moved=self.move(1,guide['id'],None,'first')
        self.assertEqual(moved['edit_version'],1);self.assertNotIn('navigation',self.request('GET',self.base)['config'])
        self.assertEqual(self.audit_count(),before)
        moved=self.move(1,guide['id'],None,'last')
        self.assertEqual(moved['edit_version'],2);self.assertEqual(self.audit_count(),before+1)
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Billing','Guide'])
        start=next(n for n in moved['nodes'] if n.get('slug')=='/start')
        self.assertEqual(start['file'],'docs/guide/start.md');self.assertEqual(start['slug'],'/start')

    def test_group_cross_parent_move_and_mixed_sibling_ordering(self):
        guide=self.group('Guide')
        price=next(n for n in self.nodes() if n.get('slug')=='/billing')
        # Root siblings already mix kinds: the Guide group and the price article
        # (the billing folder intro) share one position list.
        moved=self.move(1,guide['id'],None,'last')
        self.assertEqual([(n['title'],n['kind']) for n in moved['nodes'] if n['depth']==1],[('Billing','article'),('Guide','group')])
        moved=self.move(2,guide['id'],price['id'],'last')
        self.assertEqual(next(n for n in moved['nodes'] if n['kind']=='group' and n['title']=='Guide')['path'],['Billing','Guide'])
        extra='new_'+'d'*32
        self.add(3,extra,'docs/root-extra.md','Root extra','/root-extra')
        extra_id=navigation.article_id(extra)
        moved=self.move(4,extra_id,None,'first')
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Root extra','Billing'])
        moved=self.move(5,guide['id'],None,'after',anchor_id=extra_id)
        self.assertEqual([n['kind'] for n in moved['nodes'] if n['depth']==1],['article','group','article'])
        # Guide moved back out of price; its article keeps content and route.
        self.assertIn('standard platform',self.request('GET',self.base+'/docs/'+self.doc['id'])['draft_content'])

    def test_group_move_rejects_unknown_nodes_cycles_and_bad_anchors(self):
        guide=self.group('Guide')
        start=next(n for n in self.nodes() if n.get('slug')=='/start')
        self.move(1,'nav_group_'+'0'*24,None,'last',status=400)
        self.move(1,guide['id'],'nav_group_'+'0'*24,'last',status=400)
        self.move(1,guide['id'],start['id'],'last',status=400)
        self.move(1,guide['id'],None,'before',anchor_id=start['id'],status=400)
        self.move(1,guide['id'],None,'first',anchor_id=start['id'],status=400)
        self.move(1,guide['id'],None,'middle',status=422)
        self.request('POST',self.base+'/navigation/move',dict(expected_revision=1,node_id='../../etc',placement='last'),status=422)
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},account='a')
        before=self.audit_count()
        self.move(1,guide['id'],None,'last',account='d',status=403)
        self.move(1,guide['id'],None,'last',account='c',status=404)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.assertEqual(self.audit_count(),before)

    def test_archived_project_rejects_then_accepts_group_moves(self):
        guide=self.group('Guide')
        self.request('PUT',self.base+'/archive',dict(expected_revision=1,archived=True))
        self.move(1,guide['id'],None,'last',status=400)
        self.request('PUT',self.base+'/archive',dict(expected_revision=2,archived=False))
        moved=self.move(3,guide['id'],None,'last')
        self.assertEqual(moved['edit_version'],4)
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Billing','Guide'])

    def test_group_subtree_move_preserves_exclusion_and_inner_order(self):
        guide=self.group('Guide')
        extra='new_'+'e'*32
        self.add(1,extra,'docs/guide/extra.md','Extra','/extra')
        self.request('PUT',self.base+'/scope',dict(expected_revision=2,excluded_document_ids=[self.doc['id']]))
        preview=self.move(3,guide['id'],None,'last',preview=True)
        self.assertEqual(preview['subtree'],dict(directories=0,articles=2,included=1,excluded=1))
        moved=self.move(3,guide['id'],None,'last')
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Billing','Guide'])
        states={n['doc_id']:n['state'] for n in moved['nodes'] if n.get('doc_id')}
        self.assertEqual(states[self.doc['id']],'removed');self.assertNotEqual(states[extra],'removed')
        inner=[n['title'] for n in moved['nodes'] if n['depth']==2 and n['path'][0]=='Guide']
        self.assertEqual(inner,['Getting started','Extra'])
        self.assertIn('Extra body',self.request('GET',self.base+'/docs/'+extra)['draft_content'])

    def test_legacy_removed_intro_wrapper_group_is_movable_without_reviving(self):
        intro='new_'+'b'*32;child='new_'+'c'*32
        # No parent_node_id on purpose: legacy projects never persisted navigation.
        self.add(1,intro,'docs/tips/index.md','Tips','/tips')
        self.add(2,child,'docs/tips/child.md','Child','/child')
        project=self.request('GET',self.base);revision=project['edit_version'];config=project['config']
        config.setdefault('excluded_document_ids',[]).append(intro)
        with self.service.db.transaction() as con:
            con.execute('UPDATE projects SET config=? WHERE id=?',(canonical(config).decode(),self.pid))
        nodes=self.nodes();wrapper=next(n for n in nodes if n['kind']=='group' and n.get('source_path')=='docs/tips')
        self.assertEqual(wrapper['title'],'Tips');self.assertIsNone(wrapper['parent_id'])
        intro_node=next(n for n in nodes if n.get('doc_id')==intro)
        self.assertEqual(intro_node['parent_id'],wrapper['id']);self.assertEqual(intro_node['state'],'removed')
        child_node=next(n for n in nodes if n.get('doc_id')==child)
        self.assertEqual(child_node['parent_id'],wrapper['id'])
        # The removed intro itself stays unmovable, including as a target for its own wrapper.
        self.move(revision,intro_node['id'],None,'last',status=400)
        self.move(revision,wrapper['id'],intro_node['id'],'last',status=400)
        moved=self.move(revision,wrapper['id'],None,'first')
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Tips','Guide','Billing'])
        fresh=moved['nodes'];article_ids=[n['doc_id'] for n in fresh if n['kind']=='article']
        self.assertEqual(len(article_ids),len(set(article_ids)))
        states={n['doc_id']:n['state'] for n in fresh if n.get('doc_id')}
        self.assertEqual(states[intro],'removed');self.assertNotEqual(states[child],'removed')
        self.assertEqual(next(n for n in fresh if n.get('doc_id')==child)['path'],['Tips','Child'])

    def test_move_rejects_nesting_beyond_nine_levels(self):
        revision=1;previous=navigation.article_id(self.doc['id'])
        for index in range(1,8):
            doc_id='new_'+('%04d'%index*8)[:32]
            revision=self.add(revision,doc_id,f'docs/guide/a{index}.md',f'A{index}',f'/a{index}',parent_node_id=previous)['edit_version']
            previous=navigation.article_id(doc_id)
        b1='new_'+'9'*32
        price=next(n for n in self.nodes() if n.get('slug')=='/billing')
        revision=self.add(revision,b1,'docs/billing/b1.md','B1','/b1',parent_node_id=navigation.article_id(price['doc_id']))['edit_version']
        a7=navigation.article_id(next(n for n in self.nodes() if n.get('slug')=='/a7')['doc_id'])
        a6=navigation.article_id(next(n for n in self.nodes() if n.get('slug')=='/a6')['doc_id'])
        b1_id=navigation.article_id(b1)
        # b1 at depth 3 under a7 (depth 9) would exceed the nine-level Word limit.
        self.move(revision,b1_id,a7,'last',status=400)
        moved=self.move(revision,b1_id,a6,'last')
        self.assertEqual(len(next(n for n in moved['nodes'] if n.get('slug')=='/b1')['path']),9)
        self.assertEqual(self.request('GET',self.base)['edit_version'],revision+1)

    def test_group_move_export_regression(self):
        guide=self.group('Guide')
        moved=self.move(1,guide['id'],None,'last')
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Billing','Guide'])
        job=self.request('POST',self.base+'/exports',dict(expected_revision=2,outputs=['zip','docx']),status=202)
        with self.service.db.read() as con:
            row=con.execute('SELECT manifest FROM revisions WHERE id=?',(job['revision_id'],)).fetchone();revision=json.loads(row[0])
        # The Word outline follows the moved order; directory rows only for groups with included articles.
        rows=active_outline(revision['navigation'],revision['documents'])
        self.assertEqual([(r['title'],r['_word_level']) for r in rows],[('Billing',1),('Guide',1),('Getting started',2)])
        # Site sidebar order follows, while disk paths keep their original folder names.
        archive=self.settings.storage/'revisions'/job['revision_id']/'files.zip'
        with zipfile.ZipFile(archive) as z:
            source=z.read('sidebars.js').decode();sidebar=json.loads(source.split('module.exports = ',1)[1].rstrip(';\n'))['manual']
            self.assertEqual(sidebar[0].get('id'),'billing/price')
            self.assertEqual(sidebar[1]['items'][0]['id'],'guide/start')
            self.assertIn('docs/guide/start.md',z.namelist())
        # Empty directories stay out of both outputs while remaining movable.
        self.request('PUT',self.base+'/scope',dict(expected_revision=2,excluded_document_ids=[self.doc['id']]))
        job=self.request('POST',self.base+'/exports',dict(expected_revision=3,outputs=['zip']),status=202)
        with self.service.db.read() as con:
            row=con.execute('SELECT manifest FROM revisions WHERE id=?',(job['revision_id'],)).fetchone();revision=json.loads(row[0])
        rows=active_outline(revision['navigation'],revision['documents'])
        self.assertEqual([r['title'] for r in rows],['Billing'])
        archive=self.settings.storage/'revisions'/job['revision_id']/'files.zip'
        with zipfile.ZipFile(archive) as z:self.assertNotIn('docs/guide/start.md',z.namelist())
        moved=self.move(3,guide['id'],None,'first')
        self.assertEqual([n['title'] for n in moved['nodes'] if n['depth']==1],['Guide','Billing'])

    def test_directory_operations_scale_to_thousand_nodes(self):
        """Directory ordering must stay on structure metadata: no images, templates or bodies."""
        import time
        nodes=[];documents=[]
        for i in range(10):
            group={'id':f'nav_group_root{i}','kind':'group','parent_id':None,'position':i,'title':f'模块{i}','source_path':f'docs/m{i}','can_parent':True}
            nodes.append(group)
            for j in range(10):
                sub={'id':f'nav_group_s{i}_{j}','kind':'group','parent_id':group['id'],'position':j,'title':f'目录{i}-{j}','source_path':f'docs/m{i}/s{j}','can_parent':True}
                nodes.append(sub)
                for k in range(10):
                    doc_id=f'doc_{i}_{j}_{k}'
                    nodes.append({'id':'nav_'+doc_id,'kind':'article','parent_id':sub['id'],'position':k,'doc_id':doc_id,'can_parent':True})
                    documents.append({'id':doc_id,'title':f'文章{i}-{j}-{k}','state':'inherited'})
        nav={'version':1,'nodes':nodes}
        start=time.perf_counter();tree=present(nav,documents);elapsed_present=time.perf_counter()-start
        start=time.perf_counter();stats=subtree_stats(nav,documents,nodes[0]['id']);elapsed_stats=time.perf_counter()-start
        start=time.perf_counter();moved,_=move(nav,documents,dict(node_id=nodes[0]['id'],target_parent_id=None,placement='last',anchor_id=None));elapsed_move=time.perf_counter()-start
        print(f'\n1000+110 节点纯内存计时：present {elapsed_present*1000:.2f} ms、subtree_stats {elapsed_stats*1000:.2f} ms、move {elapsed_move*1000:.2f} ms')
        self.assertEqual(stats['articles'],100);self.assertEqual(stats['directories'],10)
        self.assertEqual(len(tree),len(nodes));self.assertEqual(len(moved['nodes']),len(nodes))
        self.assertLess(elapsed_present,2);self.assertLess(elapsed_stats,0.5);self.assertLess(elapsed_move,0.5)

    def test_group_move_audit_failure_rolls_back(self):
        guide=self.group('Guide');values=dict(expected_revision=1,node_id=guide['id'],target_parent_id=None,placement='last')
        with patch('manual_factory.database.audit',side_effect=RuntimeError('synthetic rollback')):
            with self.assertRaises(RuntimeError):navigation.Navigation(self.service).move(self.alice,self.pid,values)
        project=self.request('GET',self.base)
        self.assertEqual(project['edit_version'],1);self.assertNotIn('navigation',project['config'])


if __name__=='__main__':unittest.main()
