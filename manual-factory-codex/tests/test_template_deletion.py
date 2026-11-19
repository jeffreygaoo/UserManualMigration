import unittest
from tests import test_template_management as fixtures
from manual_factory.template_manager import load_template_id

class TemplateDeletionTests(unittest.TestCase):
    setUp=fixtures.ManagedTemplateTests.setUp
    tearDown=fixtures.ManagedTemplateTests.tearDown
    request=fixtures.ManagedTemplateTests.request
    create=fixtures.ManagedTemplateTests.create
    catalog=fixtures.ManagedTemplateTests.catalog
    select=fixtures.ManagedTemplateTests.select

    def preview(self,id,scope='version'):return self.request('GET','/word-templates/'+id+'/deletion-preview?scope='+scope,account='a')
    def delete(self,id,plan,status=200):return self.request('DELETE','/word-templates/'+id,{k:plan[k] for k in ('scope','plan_token','confirmation')},account='a',status=status)

    def test_in_use_block_then_remove_family_and_preserve_archived_bytes(self):
        first=self.create();second=self.create(first['id']);self.select(first['id'])
        plan=self.preview(second['id'],'family');self.assertFalse(plan['can_delete']);self.assertEqual(len(plan['projects']),1)
        self.delete(second['id'],plan,400)
        self.select('manual-zh-v5',version=2)
        plan=self.preview(second['id'],'family');self.assertEqual(plan['version_count'],2);self.delete(second['id'],plan)
        self.assertEqual(len(self.catalog()['templates']),1)
        self.assertEqual(self.service.templates.resolve(first['id'])[0],first['identity'])
        self.request('GET','/word-templates/'+first['id']+'/download',status=404)
        self.select(first['id'],version=3,status=400)
        self.request('PUT','/word-templates/'+first['id']+'/availability',{'active':True},account='a',status=400)

    def test_permissions_confirmation_and_reference_race(self):
        t=self.create();self.request('GET','/word-templates/'+t['id']+'/deletion-preview',status=403)
        plan=self.preview(t['id']);bad=dict(plan,confirmation='错误');self.delete(t['id'],bad,400)
        self.select(t['id']);self.delete(t['id'],plan,409)
        self.request('GET','/word-templates/manual-zh-v5/deletion-preview',account='a',status=400)
