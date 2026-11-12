import base64
import unittest
from manual_factory.material_management import MaterialManagement
from manual_factory.word_templates import CURRENT
from tests import test_api as fixtures,test_material_ingestion as ingestion
from tests.support import png


class WorkspaceTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    upload=ingestion.MaterialIngestionTests.upload
    drain=ingestion.MaterialIngestionTests.drain
    docx=ingestion.MaterialIngestionTests.docx

    def create(self):return self.request('POST','/material-projects',dict(name='运营手册',manual_title='运营端用户手册',word_template_id=CURRENT),status=201)
    def prefix(self,p):return '/material-projects/'+p['id']
    def chapter(self,digit='1',**values):return dict(id='mch_'+digit*32,parent_id=None,title='用户管理',node_kind='article',position=0,content='正文',**values)
    def save(self,p,revision,chapters):return self.request('PUT',self.prefix(p)+'/content',dict(expected_revision=revision,chapters=chapters))
    def bind(self,p,u,revision=1):return self.request('PUT',self.prefix(p)+'/materials',dict(expected_revision=revision,version_id=u['version_id'],parse_job_id=u['job_id']))

    def test_creation_settings_snapshot_and_type_boundary(self):
        p=self.create();root=self.prefix(p);self.assertEqual(p['config']['manual_title'],'运营端用户手册')
        snapshot=self.request('GET',root+'/workspace');self.assertEqual(snapshot['chapters'],[]);self.assertEqual(snapshot['assets'],[])
        self.assertIsNone(self.request('GET',root+'/workspace?include_content=false')['chapters'])
        values=dict(expected_revision=1,manual_title='新手册',audience='运营人员',purpose='使用指导',word_template_id=CURRENT)
        p=self.request('PUT',root+'/settings',values);self.assertEqual(p['config']['manual_title'],'新手册');self.assertEqual(p['edit_version'],2)
        self.request('PUT',root+'/settings',values,status=409)
        self.request('GET','/material-projects/'+self.pid+'/workspace',status=400)
        self.request('POST','/material-projects',dict(name='bad',word_template_id='manual-zh-v1'),status=400)

    def test_binding_pins_version_and_parse_snapshot_and_updates_revision(self):
        p=self.create();u=self.upload(b'# Version one','guide.md',project_id=p['id']);self.drain();self.bind(p,u)
        self.request('POST','/materials/versions/'+u['version_id']+'/parse',status=202);self.drain()
        v=self.upload(b'# Version two','guide.md',project_id=p['id'],material_id=u['material_id']);self.drain()
        r=self.request('GET',self.prefix(p)+'/materials');self.assertEqual(r['items'][0]['version_id'],u['version_id']);self.assertEqual(r['items'][0]['parse_job_id'],u['job_id'])
        self.bind(p,v,2);r=self.request('GET',self.prefix(p)+'/materials');self.assertEqual(len(r['items']),1);self.assertEqual(r['items'][0]['version_id'],v['version_id'])
        self.request('DELETE',self.prefix(p)+'/materials/'+v['version_id'],dict(expected_revision=2),status=409)
        self.request('DELETE',self.prefix(p)+'/materials/'+v['version_id'],dict(expected_revision=3));self.assertEqual(self.request('GET',self.prefix(p)+'/materials')['items'],[])

    def test_private_sources_require_copy_and_read_members_cannot_link(self):
        p=self.create();u=self.upload();self.drain()
        self.request('PUT',self.prefix(p)+'/materials',dict(expected_revision=1,version_id=u['version_id'],parse_job_id=u['job_id']),status=400)
        self.request('POST','/projects/'+p['id']+'/members/batch',dict(user_ids=[self.bob.id],action='add',access='read'),account='a')
        self.request('GET',self.prefix(p)+'/workspace',account='c')
        self.request('PUT',self.prefix(p)+'/materials',dict(expected_revision=1,version_id=u['version_id'],parse_job_id=u['job_id']),account='c',status=403)

    def test_adopted_image_survives_unlink_source_delete_and_move(self):
        p=self.create();u=self.upload(png('blue'),'screen.png',project_id=p['id']);self.drain();self.bind(p,u)
        report=self.request('GET','/materials/versions/'+u['version_id']+'/parse');iid=report['images'][0]['id']
        image=self.request('POST',self.prefix(p)+'/assets/adopt',dict(expected_revision=2,version_id=u['version_id'],image_id=iid),status=201)
        self.assertEqual(image['edit_version'],3)
        duplicate=self.request('POST',self.prefix(p)+'/assets/adopt',dict(expected_revision=3,version_id=u['version_id'],image_id=iid),status=201);self.assertEqual(duplicate['asset_id'],image['asset_id']);self.assertEqual(duplicate['edit_version'],3)
        chapter=self.chapter();chapter['content']='![截图]('+image['url']+')';self.save(p,3,[chapter])
        self.request('DELETE',self.prefix(p)+'/materials/'+u['version_id'],dict(expected_revision=4))
        plan=self.request('GET','/materials/'+u['material_id']+'/deletion-preview')
        self.request('DELETE','/materials/'+u['material_id'],dict(confirmation=plan['confirmation'],plan_token=plan['plan_token']));MaterialManagement(self.service).cleanup()
        row=self.request('GET',self.prefix(p)+'/assets')[0];self.assertEqual(row['id'],image['asset_id'])
        response=self.client.get('/api/v1'+self.prefix(p)+'/assets/'+image['asset_id'],headers={'Authorization':'Bearer '+'b'*32});self.assertEqual(response.content,png('blue'))
        group={**self.chapter('2'),'node_kind':'group','content':'','title':'新模块'};chapter['parent_id']=group['id'];self.save(p,5,[group,chapter])
        body=self.request('GET',self.prefix(p)+'/content')['chapters'];self.assertEqual(next(n for n in body if n['id']==chapter['id'])['content'],chapter['content'])

    def test_only_the_pinned_image_snapshot_can_be_adopted(self):
        p=self.create();u=self.upload(png('blue'),'screen.png',project_id=p['id']);self.drain();self.bind(p,u)
        self.request('POST','/materials/versions/'+u['version_id']+'/parse',status=202);self.drain()
        latest=self.request('GET','/materials/versions/'+u['version_id']+'/parse')
        self.request('POST',self.prefix(p)+'/assets/adopt',dict(expected_revision=2,version_id=u['version_id'],image_id=latest['images'][0]['id']),status=404)

    def test_upload_images_cas_read_permissions_and_archive(self):
        p=self.create();encoded=base64.b64encode(png('red')).decode()
        image=self.request('POST',self.prefix(p)+'/assets',dict(expected_revision=1,data_base64=encoded),status=201)
        self.request('POST',self.prefix(p)+'/assets',dict(expected_revision=1,data_base64=encoded),status=409)
        self.request('GET',self.prefix(p)+'/assets/'+image['asset_id'],account='c',status=404)
        self.request('PUT','/projects/'+p['id']+'/archive',dict(expected_revision=2,archived=True))
        self.request('POST',self.prefix(p)+'/assets',dict(expected_revision=3,data_base64=encoded),status=400)

    def test_remove_and_restore_child_recovers_ancestors_without_changing_ids(self):
        p=self.create();group={**self.chapter('2'),'node_kind':'group','content':'','title':'模块'};child={**self.chapter(),'parent_id':group['id']}
        self.save(p,1,[group,child]);self.save(p,2,[])
        removed=self.request('GET',self.prefix(p)+'/removed');self.assertEqual(len(removed['items']),2);self.assertNotIn('content',removed['items'][0])
        self.request('POST',self.prefix(p)+'/removed/'+child['id']+'/restore',dict(expected_revision=3))
        nodes=self.request('GET',self.prefix(p)+'/content')['chapters'];self.assertEqual({n['id'] for n in nodes},{group['id'],child['id']});self.assertEqual(next(n for n in nodes if n['id']==child['id'])['content'],'正文')
        self.request('POST',self.prefix(p)+'/removed/'+child['id']+'/restore',dict(expected_revision=3),status=409)
