import json
import unittest
import zipfile
from tests import test_api as fixtures
from manual_factory.service import Service
from manual_factory.worker import Worker


class FrontmatterSaveTests(unittest.TestCase):
    setUp=fixtures.ApiTests.setUp
    tearDown=fixtures.ApiTests.tearDown
    request=fixtures.ApiTests.request
    edit=fixtures.ApiTests.edit

    def content(self,header='',body='Updated body'):
        return '---\ntitle: "Getting started"\nslug: /start\nsidebar_position: 1\n'+header+'---\n\n'+body

    def view(self):return self.request('GET',self.base+'/docs/'+self.doc['id'])

    def test_description_and_opaque_yaml_survive_put_get_and_fresh_service(self):
        original=self.view()['baseline_content']
        header='description: "Project API guide"\nlast_update:\n  date: "2026-11-18"\n  author: "Synthetic author"\nkeywords:\n  - api\n  - guide\ncustom:\n  enabled: true\n'
        self.edit(self.content(header))
        for view in (self.view(),Service(self.settings).document(self.alice,self.pid,self.doc['id'])):
            self.assertEqual(view['edit_version'],2)
            for key in ('draft_content','final_content'):
                self.assertIn(header,view[key]);self.assertIn('Updated body',view[key])
            self.assertEqual(view['baseline_content'],original)
        with self.service.db.read() as con:
            p=self.service._project(con,self.pid,self.alice);_,revision,files=self.service._merge(con,p)
        self.assertIn(header,files[self.doc['file']].decode())

    def test_edit_remove_and_multiline_description_do_not_restore_old_header(self):
        self.edit(self.content('description: "Old brand guide"\ncustom: "remove me"\n'))
        updated='description: >-\n  Project guide\n  with multiple lines\n'
        self.edit(self.content(updated),version=2)
        self.assertIn(updated,self.view()['draft_content']);self.assertNotIn('Old brand',self.view()['draft_content'])
        self.assertNotIn('remove me',self.view()['draft_content'])
        self.edit(self.content(),version=3)
        self.assertNotIn('description:',self.view()['draft_content'])

    def test_body_only_override_preserves_previously_saved_header(self):
        header='description: "Keep this description"\nlast_update:\n  date: "2026-11-18"\n'
        self.edit(self.content(header))
        self.edit('Body-only replacement',version=2)
        self.assertIn(header,self.view()['draft_content']);self.assertIn('Body-only replacement',self.view()['draft_content'])

    def test_existing_saved_override_is_read_correctly_without_a_resave_or_migration(self):
        # Older releases stored the entire submitted operation, even though
        # their merged read view discarded its new opaque frontmatter.
        config=json.loads(json.dumps(self.project['config']))
        config['operations'].append(dict(op='OVERRIDE',doc_id=self.doc['id'],content=self.content('description: "Already saved by old release"\n')))
        with self.service.db.transaction() as con:
            con.execute('UPDATE projects SET config=?,edit_version=2 WHERE id=?',(json.dumps(config),self.pid))
        view=self.view()
        self.assertIn('Already saved by old release',view['draft_content']);self.assertEqual(view['edit_version'],2)
        with self.service.db.read() as con:
            row=con.execute('SELECT config,edit_version FROM projects WHERE id=?',(self.pid,)).fetchone()
        self.assertEqual(json.loads(row['config']),config);self.assertEqual(row['edit_version'],2)

    def test_identity_rejection_is_atomic_and_keeps_previous_metadata(self):
        self.edit(self.content('description: "Saved description"\n'))
        before=self.view()['draft_content']
        for invalid in (self.content('id: other-identity\n'),self.content().replace('slug: /start','slug: /unexpected')):
            result=self.edit(invalid,version=2,status=400)
            self.assertEqual(result['error']['code'],'IDENTITY_CHANGE')
            self.assertEqual(self.view()['draft_content'],before);self.assertEqual(self.view()['edit_version'],2)

    def test_project_addition_retains_new_description_without_changing_native_identity(self):
        ident='new_'+'c'*32;content='---\ntitle: Extra\nslug: /extra\ndescription: Old\n---\n\nOriginal addition'
        self.request('POST',self.base+'/ops',dict(expected_revision=1,operations=[dict(op='ADD',doc_id=ident,file='docs/guide/extra.md',content=content)]))
        self.request('PUT',self.base+'/docs/'+ident,dict(expected_revision=2,content=content.replace('description: Old','description: New').replace('Original addition','Updated addition')))
        view=self.request('GET',self.base+'/docs/'+ident)
        self.assertIn('description: New',view['draft_content']);self.assertIn('Updated addition',view['draft_content'])
        self.assertIn('id: "'+ident+'"',view['draft_content']);self.assertIsNone(view['baseline_content'])

    def test_frozen_zip_has_updated_header_and_later_edits_do_not_change_snapshot(self):
        self.edit(self.content('description: "Frozen description"\n'))
        job=self.request('POST',self.base+'/exports',dict(expected_revision=2,outputs=['zip']),status=202)
        self.edit(self.content('description: "Later description"\n'),version=2)
        Worker(self.settings).run_once();finished=self.request('GET','/exports/'+job['id'])
        self.assertEqual(finished['state'],'succeeded',finished)
        result=finished['result'];artifact=self.settings.storage/'exports'/result['id']/result['artifacts']['zip']['file']
        with zipfile.ZipFile(artifact) as archive:
            content=archive.read(self.doc['file']).decode()
            self.assertIn('Frozen description',content);self.assertNotIn('Later description',content)
        self.assertIn('Later description',self.view()['draft_content'])


if __name__=='__main__':unittest.main()
