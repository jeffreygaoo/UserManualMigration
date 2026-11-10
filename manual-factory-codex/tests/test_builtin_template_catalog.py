import copy
import json
import unittest
from tests import test_template_management as templates
from manual_factory.template_manager import load_template_id
from manual_factory.word_templates import load_template,ROOT

class BuiltinTemplateCatalogTests(unittest.TestCase):
    setUp=templates.ManagedTemplateTests.setUp
    tearDown=templates.ManagedTemplateTests.tearDown
    request=templates.ManagedTemplateTests.request
    catalog=templates.ManagedTemplateTests.catalog
    create=templates.ManagedTemplateTests.create
    select=templates.ManagedTemplateTests.select
    raw=templates.ManagedTemplateTests.raw

    def test_only_former_v3_is_visible_as_version_one_and_bytes_are_unchanged(self):
        catalog=self.catalog();builtin=[t for t in catalog['templates'] if t['builtin']]
        self.assertEqual(len(builtin),1);self.assertEqual(builtin[0]['id'],'manual-zh-v3')
        self.assertEqual(builtin[0]['version'],1)
        identity,data=load_template();self.assertEqual(builtin[0]['identity'],identity)
        self.assertEqual(self.raw('/word-templates/manual-zh-v3/download'),(ROOT/'manual-zh-v3/reference.docx').read_bytes())
        custom=self.create()
        self.assertIn(custom['id'],[t['id'] for t in self.catalog()['templates']])
        self.assertEqual(len([t for t in self.catalog()['templates'] if t['builtin']]),1)

    def test_retired_builtin_cannot_be_newly_selected_or_used_as_parent(self):
        for template in ('manual-zh-v1','manual-zh-v2'):
            self.select(template,status=400)
            self.request('POST','/word-templates',{'name':'Retired parent','parent_id':template,'settings':copy.deepcopy(self.catalog()['templates'][0]['settings'])},account='a',status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        self.assertEqual(len(self.catalog()['templates']),1)

    def test_legacy_project_and_frozen_snapshot_keep_original_template(self):
        legacy=load_template_id('manual-zh-v1')
        config=copy.deepcopy(self.project['config']);config['word_template']=legacy
        with self.service.db.transaction() as con:
            con.execute('UPDATE projects SET config=? WHERE id=?',(json.dumps(config),self.pid))
        self.assertEqual(self.request('GET',self.base)['config']['word_template'],legacy)
        job=self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['zip']},status=202)
        changed=self.select('manual-zh-v3')
        self.assertEqual(changed['config']['word_template']['id'],'manual-zh-v3')
        with self.service.db.read() as con:
            frozen=json.loads(con.execute('SELECT manifest FROM revisions WHERE id=?',(job['revision_id'],)).fetchone()[0])
        self.assertEqual(frozen['word_template'],legacy)
        self.assertEqual(load_template(legacy)[0],legacy)
