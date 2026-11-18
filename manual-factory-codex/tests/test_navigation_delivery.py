import io
import json
import os
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from tests import test_navigation_api as fixtures
from manual_factory.navigation import article_id


class NavigationDeliveryTests(unittest.TestCase):
    setUp=fixtures.NavigationAPITests.setUp
    tearDown=fixtures.NavigationAPITests.tearDown
    request=fixtures.NavigationAPITests.request
    values=fixtures.NavigationAPITests.values

    def test_new_article_parent_and_subtree_remove_restore_preserve_prior_exclusion_and_text(self):
        values=self.values();self.request('POST',self.base+'/navigation/move',values)
        added='new_'+'f'*32
        self.request('POST',self.base+'/ops',dict(expected_revision=2,operations=[dict(op='ADD',doc_id=added,file='docs/guide/new.md',content='---\ntitle: Extra\nslug: /extra\n---\nSaved addition',parent_node_id=article_id(self.doc['id']))]))
        tree=self.request('GET',self.base+'/navigation');node=next(n for n in tree['nodes'] if n.get('doc_id')==added)
        self.assertEqual(node['path'],['Billing','Getting started','Extra'])
        self.request('POST',self.base+'/ops',dict(expected_revision=3,operations=[dict(op='REMOVE',doc_id=added)]))
        self.request('POST',self.base+'/ops',dict(expected_revision=4,operations=[dict(op='REMOVE',doc_id=self.doc['id'])]))
        self.request('POST',self.base+'/ops',dict(expected_revision=5,operations=[dict(op='RESTORE',doc_id=self.doc['id'])]))
        states={n['doc_id']:n['state'] for n in self.request('GET',self.base+'/navigation')['nodes'] if n.get('doc_id')}
        self.assertNotEqual(states[self.doc['id']],'removed');self.assertEqual(states[added],'removed')
        self.request('POST',self.base+'/ops',dict(expected_revision=6,operations=[dict(op='RESTORE',doc_id=added)]))
        self.assertIn('Saved addition',self.request('GET',self.base+'/docs/'+added)['draft_content'])
        self.assertEqual(next(n for n in self.request('GET',self.base+'/navigation')['nodes'] if n.get('doc_id')==added)['state'],'added')
        self.request('PUT',self.base+'/scope',dict(expected_revision=7,excluded_document_ids=[self.doc['id']]),status=400)
        self.assertEqual(self.request('GET',self.base)['edit_version'],7)
        summary=self.request('GET',self.base+'/change-summary');self.assertTrue(summary['navigation_changes'])

    def test_sidebars_and_word_use_frozen_structure_without_moving_files(self):
        moved=self.request('POST',self.base+'/navigation/move',self.values())
        added='new_'+'e'*32
        self.request('POST',self.base+'/ops',dict(expected_revision=2,operations=[dict(op='ADD',doc_id=added,file='docs/guide/new.md',content='---\ntitle: Extra\nslug: /extra\n---\nSaved addition',parent_node_id=article_id(self.doc['id']))]))
        job=self.request('POST',self.base+'/exports',dict(expected_revision=3,outputs=['zip','docx']),status=202)
        with self.service.db.read() as con:
            row=con.execute('SELECT manifest FROM revisions WHERE id=?',(job['revision_id'],)).fetchone();revision=json.loads(row[0])
        archive=self.settings.storage/'revisions'/job['revision_id']/'files.zip'
        with zipfile.ZipFile(archive) as z:
            source=z.read('sidebars.js').decode();self.assertIn('module.exports',source)
            sidebar=json.loads(source.split('module.exports = ',1)[1].rstrip(';\n'))['manual']
            parent=next(n for n in sidebar if n.get('link',{}).get('id')=='billing/price')
            self.assertEqual(parent['items'][0]['link']['id'],'guide/start')
            self.assertEqual(parent['items'][0]['items'][0]['id'],'guide/'+added)
            self.assertIn('docs/guide/start.md',z.namelist());self.assertEqual(z.read('static/img/screen.png'),(self.source/'static/img/screen.png').read_bytes())
        self.request('POST',self.base+'/navigation/move',dict(self.values(3),target_parent_id=None))
        from manual_factory.navigation import active_outline
        self.assertEqual([d['_word_level'] for d in active_outline(revision['navigation'],revision['documents'])],[1,2,3])
        if not self.settings.node:self.skipTest('Word renderer needs trusted Node runtime; snapshot checks completed')
        from manual_factory.worker import Worker
        Worker(self.settings).run_once()
        completed=self.request('GET','/exports/'+job['id']);self.assertEqual(completed['state'],'succeeded',completed)
        result=completed['result'];path=self.settings.storage/'exports'/result['id']/result['artifacts']['docx']['file']
        from docx import Document
        word=Document(path);headings=[(p.text,p.style.name) for p in word.paragraphs if p.style.name.startswith('Heading')]
        self.assertIn(('Billing','Heading 1'),headings);self.assertIn(('Getting started','Heading 2'),headings);self.assertIn(('Extra','Heading 3'),headings)
        self.assertEqual(len(word.inline_shapes),1)
        if os.environ.get('FACTORY_NAV_DOCX_SAMPLE'):
            import shutil
            shutil.copyfile(path,os.environ['FACTORY_NAV_DOCX_SAMPLE'])


if __name__=='__main__':unittest.main()
