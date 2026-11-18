import copy
import unittest
from unittest.mock import patch
from tests import test_api as fixtures
from manual_factory import navigation


class NavigationAPITests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request

    def values(self,revision=1):
        tree=self.request('GET',self.base+'/navigation')
        target=next(n for n in tree['nodes'] if n.get('slug')=='/billing')
        return dict(expected_revision=revision,node_id=navigation.article_id(self.doc['id']),target_parent_id=target['id'],placement='last')

    def test_preview_move_and_noop_preserve_content_routes_and_source(self):
        before=self.request('GET',self.base+'/docs/'+self.doc['id']);values=self.values()
        with patch.object(self.service,'_assets',side_effect=AssertionError('images')),patch.object(self.service.templates,'resolve',side_effect=AssertionError('template')),patch('manual_factory.service.read_snapshot',side_effect=AssertionError('source')):
            preview=self.request('POST',self.base+'/navigation/move-preview',values)
            self.assertTrue(preview['changed']);self.assertEqual(self.request('GET',self.base)['edit_version'],1)
            moved=self.request('POST',self.base+'/navigation/move',values)
            self.assertEqual(moved['edit_version'],2)
            self.assertEqual(self.request('POST',self.base+'/navigation/move',dict(values,expected_revision=2))['edit_version'],2)
        after=self.request('GET',self.base+'/docs/'+self.doc['id'])
        for k in ('draft_content','final_content','baseline_content'):self.assertEqual(before[k],after[k])
        self.request('POST',self.base+'/navigation/move',values,status=409)
        self.assertEqual(next(n for n in moved['nodes'] if n.get('doc_id')==self.doc['id'])['path'],['Billing','Getting started'])

    def test_invalid_cycle_permission_and_race_are_atomic(self):
        values=self.values();config=copy.deepcopy(self.request('GET',self.base)['config'])
        self.request('POST',self.base+'/navigation/move',dict(values,target_parent_id=values['node_id']),status=400)
        self.request('POST',self.base+'/navigation/move',values,account='c',status=404)
        self.request('POST',self.base+'/members',{'actor_id':'reader','access':'read'},account='a')
        self.request('POST',self.base+'/navigation/move',values,account='d',status=403)
        self.assertEqual(self.request('GET',self.base)['config'],config)
        original=navigation.move
        def race(*args):
            result=original(*args)
            with self.service.db.transaction() as con:con.execute('UPDATE projects SET edit_version=edit_version+1 WHERE id=?',(self.pid,))
            return result
        with patch('manual_factory.navigation.move',side_effect=race):self.request('POST',self.base+'/navigation/move',values,status=409)
        self.assertEqual(self.request('GET',self.base)['config'],config)

    def test_audit_failure_rolls_back_structure_and_revision(self):
        values=self.values()
        with patch('manual_factory.database.audit',side_effect=RuntimeError('synthetic rollback')):
            with self.assertRaises(RuntimeError):self.service_navigation(values)
        p=self.request('GET',self.base);self.assertEqual(p['edit_version'],1);self.assertNotIn('navigation',p['config'])

    def service_navigation(self,values):return navigation.Navigation(self.service).move(self.alice,self.pid,values)


if __name__=='__main__':unittest.main()
