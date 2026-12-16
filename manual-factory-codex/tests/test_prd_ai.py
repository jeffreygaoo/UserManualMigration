"""PRD AI API tests using the shared call pipeline with a mocked model transport."""
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from manual_factory.api import create_app
from manual_factory.database import Database, SCHEMA, identifier, now
from manual_factory.material_schema import migrate as migrate_v2
from manual_factory.prd_schema import migrate as migrate_v3
from manual_factory.errors import FactoryError
from manual_factory.prd_richtext import empty_doc, text_doc
from manual_factory.settings import Principal, Settings
from tests.shared_ai_support import DNS


KEY = 'fixture-credential-PrdOnly-01'
MODEL = 'prd-model'
ASSET_ID = 'pas_' + '1' * 32
IMAGE = {'type': 'image', 'attrs': {'assetId': ASSET_ID, 'src': f'prd-asset://{ASSET_ID}'}}
TABLE = {'type': 'table', 'content': [{'type': 'tableRow', 'content': [
    {'type': 'tableCell', 'attrs': {'rowspan': 2, 'colspan': 2}, 'content': [
        {'type': 'paragraph', 'content': [{'type': 'text', 'text': 'Merged'}]}, IMAGE,
    ]},
]}]}
DESCRIPTION = {'type': 'doc', 'content': [text_doc('First block')['content'][0], TABLE, IMAGE,
                                         text_doc('Last block')['content'][0]]}
SPLIT = [{'title': 'Part 1', 'start_block': 0, 'end_block': 1},
         {'title': 'Part 2', 'start_block': 2, 'end_block': 3}]


class PrdAiTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.storage = Path(tmp.name)
        self.admin = Principal('admin1', 'admin')
        self.editor = Principal('editor1', 'editor')
        self.outsider = Principal('editor2', 'editor')
        self.viewer = Principal('viewer1', 'viewer')
        actors = (self.admin, self.editor, self.outsider, self.viewer)
        self.settings = Settings(storage=self.storage, accounts=tuple(
            (str(index) * 32, actor) for index, actor in enumerate(actors, 1)))
        self.app = create_app(self.settings)
        self.client = TestClient(self.app)
        self.db = self.app.state.service.db
        self.shared = self.app.state.service.ai_shared
        self.shared.keys.persistent = False
        self.tokens = {}
        for actor in actors:
            self.app.state.service.users.reset(self.admin, actor.id, 'FixturePass1234!')
            self.tokens[actor.id] = self.app.state.service.users.login(actor.id, 'FixturePass1234!')['token']
        with patch('manual_factory.ai_network.socket.getaddrinfo', return_value=DNS):
            self.connection = self.shared.save(self.admin, dict(
                name='PRD models', provider='custom', base_url='https://models.example.test/v1',
                api_key=KEY, default_model=MODEL, models=[MODEL], enabled=True,
                allow_private=False, allow_http=False, expected_version=0,
            ))
        self.selection = dict(connection_id=self.connection['id'], model=MODEL)
        self.batch = identifier('pimp')
        self.candidate = identifier('pcnd')
        self.neighbor = identifier('pcnd')
        self.other_batch = identifier('pimp')
        stamp = now()
        with self.db.transaction() as con:
            con.executemany('''INSERT INTO prd_import_batches
                               (id,product_line_id,filename,sha256,bytes,storage_key,state,created_by,created_at,updated_at)
                               VALUES(?,'hpc','sample.docx','',1,?,'succeeded',?,?,?)''',
                            [(batch, batch, self.editor.id, stamp, stamp) for batch in (self.batch, self.other_batch)])
            con.executemany('''INSERT INTO prd_import_candidates
                               (id,batch_id,position,title,module_name,source_locator,preconditions_json,
                                description_json,constraints_json,pending_items_json,updated_at)
                               VALUES(?,?,?,'Candidate','Module','{"line":1}',?,?,?,'["Review"]',?)''',
                            [(cid, self.batch, position, json.dumps(empty_doc()), json.dumps(DESCRIPTION),
                              json.dumps(text_doc('Existing constraints')), stamp)
                             for position, cid in enumerate((self.candidate, self.neighbor))])
        self.split_path = f'/prd/imports/{self.batch}/candidates/{self.candidate}/ai-split'

    def request(self, method, path, body=None, *, actor=None, status=200):
        actor = actor or self.editor
        response = self.client.request(method, '/api/v1' + path, json=body, headers={
            'Authorization': f'Bearer {self.tokens[actor.id]}', 'X-Requested-With': 'ManualFactory',
        })
        self.assertEqual(response.status_code, status, response.text)
        self.assertNotIn(KEY, response.text)
        return response.json()

    def model(self, output):
        def complete(config, messages, max_tokens):
            self.assertNotIn(KEY, json.dumps(messages))
            with self.db.read() as con:
                self.assertEqual(con.execute('SELECT COUNT(*) FROM ai_leases').fetchone()[0], 1)
            config['_usage']({'prompt_tokens': 14, 'completion_tokens': 22})
            return json.dumps(output, ensure_ascii=False)
        return patch('manual_factory.ai_provider.complete', side_effect=complete)

    def preview(self, segments=SPLIT, status=200):
        with self.model({'segments': segments}):
            return self.request('POST', self.split_path + '/preview', self.selection, status=status)

    def test_services_and_atomic_split_preserve_exact_blocks_and_order(self):
        services = self.request('GET', '/prd/ai/services', actor=self.viewer)
        self.assertEqual(services, {'configured': True, 'services': [
            {field: self.connection[field] for field in ('id', 'name', 'provider', 'default_model', 'models')},
        ]})
        preview = self.preview()
        self.assertEqual(preview['total_blocks'], 4)
        self.assertEqual(preview['usage']['input_tokens'], 14)
        self.assertEqual(preview['segments'][0]['block_preview'][1]['type'], 'table')
        body = {field: preview[field] for field in ('generation_id', 'blocks_sha256')}
        path = ['Input / Output', 'API/SDK', 'L' * 120]
        edited = [
            dict(SPLIT[0], title='Edited title', end_block=0, submodule_path=path),
            dict(SPLIT[1], start_block=1),
        ]
        applied = self.request('POST', self.split_path + '/apply', dict(body, segments=edited), status=201)
        original, child = applied['candidates']
        self.assertEqual(original['id'], self.candidate)
        self.assertEqual(original['title'], 'Edited title')
        self.assertEqual(original['submodule_path'], path)
        self.assertEqual(original['submodule_name'], ' / '.join(path))
        self.assertEqual(original['description']['content'] + child['description']['content'], DESCRIPTION['content'])
        self.assertEqual(child['mapping_mode'], 'ai_split')
        self.assertEqual(child['source_locator'], original['source_locator'])
        self.assertEqual(child['pending_items'], ['Review'])
        with self.db.read() as con:
            self.assertEqual([row['id'] for row in con.execute(
                'SELECT id FROM prd_import_candidates WHERE batch_id=? ORDER BY position', (self.batch,))],
                [self.candidate, child['id'], self.neighbor])
            event = con.execute("SELECT 1 FROM audit_events WHERE action='prd.import.candidate.ai_split'").fetchone()
            self.assertIsNotNone(event)
        replay = self.request('POST', self.split_path + '/apply', dict(body, segments=edited), status=409)
        self.assertEqual(replay['error']['code'], 'PRD_AI_SPLIT_STALE')
        history = self.request('GET', f'/prd/ai/generations?scope_kind=candidate&scope_id={self.candidate}')
        self.assertEqual((history[0]['id'], history[0]['status']), (preview['generation_id'], 'applied'))

    def test_split_rejects_invalid_ranges_wrong_scope_and_changed_hash(self):
        invalid = [SPLIT[0], dict(SPLIT[1], start_block=1)]
        self.assertEqual(self.preview(invalid, 422)['error']['code'], 'AI_OUTPUT_INVALID')
        preview = self.preview()
        body = dict(generation_id=preview['generation_id'], blocks_sha256=preview['blocks_sha256'])
        result = self.request('POST', self.split_path + '/apply', dict(body, segments=invalid), status=422)
        self.assertEqual(result['error']['code'], 'AI_OUTPUT_INVALID')
        wrong = self.split_path.replace(self.candidate, self.neighbor)
        self.request('POST', wrong + '/apply', dict(body, segments=SPLIT), status=404)
        with self.db.transaction() as con:
            con.execute('UPDATE prd_import_candidates SET description_json=? WHERE id=?',
                        (json.dumps(text_doc('New\nContent')), self.candidate))
        result = self.request('POST', self.split_path + '/apply', dict(body, segments=SPLIT), status=409)
        self.assertEqual(result['error']['code'], 'PRD_AI_SPLIT_STALE')

    def complete(self, output, *, status=200, actor=None, **overrides):
        body = dict(self.selection, scope_kind='candidate', scope_id=self.candidate,
                    batch_id=self.batch, mode='expand', target_sections=['description'])
        body.update(overrides)
        with self.model(dict(preconditions_md='', description_md='', constraints_md='', pending_items=[]) | output) as call:
            response = self.request('POST', '/prd/ai/complete', body, status=status, actor=actor)
        return response, call

    def test_candidate_fill_missing_uses_unsaved_overrides_and_leaves_business_rows_intact(self):
        response, call = self.complete(
            {'preconditions_md': '# Access\n\n- **Account**\n- *Network*', 'pending_items': ['Verify the account']},
            mode='fill_missing', target_sections=['preconditions', 'constraints'],
            draft_overrides={'title': 'Unsaved title', 'preconditions': text_doc('待补充')},
        )
        self.assertIn('Unsaved title', call.call_args.args[1][1]['content'])
        self.assertEqual(response['original_plain'], {'preconditions': '待补充'})
        self.assertEqual([block['type'] for block in response['sections']['preconditions']['content']],
                         ['heading', 'bulletList'])
        self.assertEqual(response['pending_items'], ['Verify the account'])
        self.assertTrue(response['warnings'])
        with self.db.read() as con:
            row = con.execute('SELECT * FROM prd_import_candidates WHERE id=?', (self.candidate,)).fetchone()
            self.assertEqual(json.loads(row['preconditions_json']), empty_doc())
            self.assertEqual(row['title'], 'Candidate')
        feedback = f"/prd/ai/generations/{response['generation_id']}/feedback"
        self.request('POST', feedback, {'status': 'applied'}, actor=self.outsider, status=403)
        result = self.request('POST', feedback, {'status': 'applied'})
        self.assertEqual(result['status'], 'applied')
        self.assertIsNotNone(result['applied_at'])

    def test_standard_expand_markdown_conversion_and_published_version(self):
        requirement = self.request('POST', '/prd/requirements', {
            'product_line_id': 'hpc', 'module_name': 'Module', 'title': 'Draft version',
            'description': text_doc('Existing'), 'preconditions': text_doc('无'), 'constraints': text_doc('无'),
        }, status=201)
        req_id = requirement['id']
        version = requirement['versions'][0]['id']
        scope = dict(scope_kind='standard_draft', scope_id=version, requirement_id=req_id, batch_id=None)
        md = ('3. **First**\n4. Use \x60value\x60\n\n~~~sh\nrun\n~~~\n\n'
              '| A | B |\n| - | - |\n|| y |')
        response, _ = self.complete({'description_md': md}, **scope)
        nodes = response['sections']['description']['content']
        self.assertEqual([node['type'] for node in nodes], ['orderedList', 'codeBlock', 'table'])
        self.assertEqual(nodes[0]['attrs']['start'], 3)
        cells = nodes[2]['content'][1]['content']
        self.assertEqual(cells[0]['content'], [{'type': 'paragraph'}])
        self.assertEqual(cells[1]['content'][0]['content'][0]['text'], 'y')
        feedback = '/prd/ai/generations/' + response['generation_id'] + '/feedback'
        self.assertEqual(self.request('POST', feedback, {'status': 'discarded'}, actor=self.admin)['status'], 'discarded')
        self.request('POST', f'/prd/requirements/{req_id}/versions/{version}/publish')
        error, call = self.complete({}, status=409, **scope)
        self.assertEqual(error['error']['code'], 'PRD_VERSION_IMMUTABLE')
        call.assert_not_called()

    def test_project_rewrite_shared_audit_and_cross_project_isolation(self):
        def project(name):
            return self.request('POST', '/prd/projects', {'name': name, 'customer': 'Example customer'},
                                actor=self.admin, status=201)['project']['id']
        project_id = project('PRD A')
        other = project('PRD B')
        item = self.request('POST', f'/prd/projects/{project_id}/items', {
            'title': 'Item', 'description': text_doc('Existing'),
        }, actor=self.admin, status=201)['item']['id']
        with self.db.transaction() as con:
            con.executemany('INSERT INTO memberships VALUES(?,?,?)', [
                (project_id, self.editor.id, 'write'), (project_id, self.viewer.id, 'read'),
                (other, self.outsider.id, 'write'),
            ])
        scope = dict(scope_kind='project_item', scope_id=item, project_id=project_id, batch_id=None, mode='rewrite')
        preference = self.shared.preference(self.editor, project_id, dict(self.selection, expected_version=0),
                                            allow_prd=True)
        self.assertTrue(preference['valid'])
        self.assertEqual(self.shared.preference(self.editor, project_id, allow_prd=True)['model'], MODEL)
        result, call = self.complete({'description_md': 'Rewritten'}, **scope)
        self.assertIn('Example customer', call.call_args.args[1][1]['content'])
        with self.db.read() as con:
            record = con.execute('SELECT * FROM ai_call_records WHERE project_id=?', (project_id,)).fetchone()
            self.assertEqual((record['mode'], record['outcome'], record['output_tokens']), ('rewrite', 'succeeded', 22))
            self.assertEqual(con.execute('SELECT COUNT(*) FROM ai_leases').fetchone()[0], 0)
            persisted = con.execute('SELECT description_json FROM prd_project_items WHERE id=?', (item,)).fetchone()
            self.assertEqual(json.loads(persisted[0]), text_doc('Existing'))
        self.complete({}, status=403, actor=self.viewer, **scope)
        self.complete({}, status=404, actor=self.outsider, **(scope | {'project_id': other}))
        self.request('GET', f'/prd/ai/generations?scope_kind=project_item&scope_id={item}',
                     actor=self.outsider, status=404)
        self.request('POST', '/prd/ai/generations/' + result['generation_id'] + '/feedback',
                     {'status': 'applied'}, actor=self.outsider, status=404)
        with self.db.transaction() as con:
            con.execute("UPDATE projects SET status='archived' WHERE id=?", (project_id,))
        self.assertEqual(self.complete({}, status=409, **scope)[0]['error']['code'], 'PROJECT_ARCHIVED')

    def test_completion_rejects_changed_placeholders_and_secrets(self):
        token = f'[[PRD_ASSET:{ASSET_ID}]]'
        protected = f'Expanded\n\n[[PRD_TABLE:0]]\n\n{token}'
        result, _ = self.complete({'description_md': protected})
        self.assertEqual(result['sections']['description']['content'][1:], [TABLE, IMAGE])
        for markdown in (protected.replace(token, ''), protected + '\n' + token, '~~~\n' + protected + '\n~~~'):
            with self.subTest(markdown=markdown):
                rejected, _ = self.complete({'description_md': markdown}, status=422)
                self.assertEqual(rejected['error']['code'], 'AI_STRUCTURE_CHANGED')
        rejected, _ = self.complete({'description_md': protected + '\n' + KEY}, status=422)
        self.assertEqual(rejected['error']['code'], 'SECRET_DETECTED')
        rejected, call = self.complete({}, instruction=KEY, status=422)
        self.assertEqual(rejected['error']['code'], 'SECRET_DETECTED')
        call.assert_not_called()
        history = self.request('GET', f'/prd/ai/generations?scope_kind=candidate&scope_id={self.candidate}')
        self.assertEqual(len(history), 1)

    def test_rbac_strict_bodies_and_prd_flag(self):
        self.request('POST', self.split_path + '/preview', self.selection, actor=self.viewer, status=403)
        self.request('POST', self.split_path + '/preview', dict(self.selection, extra=True), status=422)
        self.complete({}, target_sections=['description', 'description'], status=422)
        self.complete({}, batch_id=self.other_batch, status=404)
        with patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
            client = TestClient(create_app(self.settings))
        response = client.get('/api/v1/prd/ai/services')
        self.assertEqual(response.json()['error']['code'], 'FEATURE_DISABLED')

    def test_shared_provider_errors_use_prd_http_statuses(self):
        for code, status in [('AI_TIMEOUT', 504), ('AI_NETWORK', 502), ('AI_RATE_LIMIT', 429)]:
            with self.subTest(code=code), patch('manual_factory.ai_provider.complete', side_effect=FactoryError(code, 'Fixture')):
                error = self.request('POST', self.split_path + '/preview', self.selection, status=status)
                self.assertEqual(error['error']['code'], code)
        with self.db.transaction() as con:
            con.execute('INSERT INTO ai_leases VALUES(?,?,?,?,?)',
                        ('fixture-lease', self.editor.id, self.connection['id'], 0, 10**12))
        with patch('manual_factory.ai_provider.complete') as call:
            error = self.request('POST', self.split_path + '/preview', self.selection, status=429)
            self.assertEqual(error['error']['code'], 'AI_BUSY')
            call.assert_not_called()


class PrdAiMigrationTests(unittest.TestCase):
    def test_schema3_upgrade_hot_backup_and_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp)
            with closing(sqlite3.connect(storage / 'factory.sqlite3')) as con, con:
                con.row_factory = sqlite3.Row
                con.executescript(SCHEMA)
                migrate_v2(con)
                migrate_v3(con)
                con.execute("UPDATE prd_product_lines SET name='Legacy HPC' WHERE id='hpc'")
                old_tables = dict(con.execute("SELECT name,sql FROM sqlite_master WHERE type='table'").fetchall())
            upgraded = Database(storage)
            Database(storage)
            backups = list(storage.glob('before-prd-ai-schema-*.sqlite3'))
            self.assertEqual(len(backups), 1)
            with closing(sqlite3.connect(backups[0])) as backup:
                self.assertEqual(backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 3)
                self.assertEqual(backup.execute("SELECT name FROM prd_product_lines WHERE id='hpc'").fetchone()[0],
                                 'Legacy HPC')
            v12_backups = list(storage.glob('before-prd-v12-schema-*.sqlite3'))
            self.assertEqual(len(v12_backups), 1)
            with closing(sqlite3.connect(v12_backups[0])) as backup:
                self.assertEqual(backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 4)
                schema4_tables = dict(backup.execute("SELECT name,sql FROM sqlite_master WHERE type='table'"))
                self.assertEqual(set(schema4_tables) - set(old_tables), {'prd_ai_generations'})
                self.assertEqual({name: schema4_tables[name] for name in old_tables}, old_tables)
            with upgraded.read() as con:
                self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 8)
                self.assertIsNone(con.execute('PRAGMA foreign_key_check').fetchone())


if __name__ == '__main__':
    unittest.main()
