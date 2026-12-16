"""Schema, import, adoption and Word coverage for structured PRD paths."""
import sqlite3
from contextlib import closing
from io import BytesIO
from unittest.mock import patch

from docx import Document
from docx.oxml.ns import qn

from manual_factory.database import Database
from manual_factory.prd_library import normalize_submodule_path
from manual_factory.prd_richtext import text_doc
from tests.test_prd_workflow import PrdWorkflowFixture


def test_schema_8_upgrade_and_initialization(tmp_path):
    old = tmp_path / 'old'
    with patch('manual_factory.prd_schema.migrate_v8'):
        legacy = Database(old)
    with legacy.transaction() as con:
        assert con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] == 7
        con.execute("""INSERT INTO prd_requirements
            (id, req_code, product_line_id, module_name, submodule_name, title, created_by, created_at, updated_at)
            VALUES('legacy', 'LEG-1', 'agent', 'Module', 'API/SDK', 'Title', 'user', 'before', 'before')""")
    for storage in (old, tmp_path / 'new'):
        Database(storage)
        db = Database(storage)
        with db.read() as con:
            assert con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] == 8
            for table in ('prd_import_candidates', 'prd_requirements', 'prd_requirement_versions', 'prd_project_items'):
                assert [row['name'] for row in con.execute(f'PRAGMA table_info({table})')].count('submodule_path_json') == 1
            for table in ('prd_toc_node_meta', 'prd_toc_normalize_history'):
                assert con.execute('SELECT 1 FROM sqlite_master WHERE name=?', (table,)).fetchone()
            assert not con.execute('PRAGMA foreign_key_check').fetchall()
    backup, = old.glob('before-prd-chapter-hierarchy-schema-*.sqlite3')
    with closing(sqlite3.connect(backup)) as con:
        assert con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] == 7
    with Database(old).read() as con:
        assert tuple(con.execute("SELECT submodule_name, submodule_path_json FROM prd_requirements WHERE id='legacy'").fetchone()) == ('API/SDK', None)
    assert not list((tmp_path / 'new').glob('before-prd-chapter-hierarchy-schema-*.sqlite3'))


class PrdChapterHierarchyTests(PrdWorkflowFixture):
    def create_requirement(self, title, path, **extra):
        return self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'title': title, 'module_name': '用户功能与业务管理',
            'submodule_path': path, 'preconditions': text_doc('无'),
            'description': text_doc('规则说明'), 'constraints': text_doc('无'), 'publish': True, **extra,
        }, status=201)

    def test_word_import_and_shared_public_services_across_adoptions(self):
        doc = Document()
        doc.add_heading('示例需求规格说明书', 1)
        doc.add_heading('用户功能与业务管理', 2)
        doc.add_heading('业务管理子系统', 3)
        doc.add_heading('公共服务', 4)
        expected = {
            '客服会话': ['业务管理子系统', '公共服务'],
            '操作日志规则': ['业务管理子系统', '公共服务', '操作日志'],
            '权限设置规则': ['业务管理子系统', '公共服务', '权限设置'],
            '接口规则': ['业务管理子系统', '公共服务', '输入 / 输出', 'API/SDK'],
        }
        for branch, title in (('', '客服会话'), ('操作日志', '操作日志规则'), ('权限设置', '权限设置规则'), ('输入 / 输出', '接口规则')):
            level = 5
            if branch:
                doc.add_heading(branch, level)
                level += 1
            if title == '接口规则':
                doc.add_heading('API/SDK', level)
                level += 1
            doc.add_heading(title, level)
            for heading in ('前提条件', '需求说明', '约束及异常管理'):
                doc.add_heading(heading, level + 1)
                doc.add_paragraph('规则说明')
        blob = BytesIO()
        doc.save(blob)
        uploaded = self.client.post(
            '/api/v1/prd/imports/upload?product_line_id=ai_compute&filename=hierarchy.docx',
            content=blob.getvalue(), headers=self.headers(),
        )
        self.assertEqual(uploaded.status_code, 202, uploaded.text)
        self.drain_prd_worker()
        route = f"/prd/imports/{uploaded.json()['id']}"
        similar = self.create_requirement('接口规则', ['业务管理子系统', '公共服务', '输入', '输出', 'API/SDK'])
        candidates = {candidate['title']: candidate for candidate in self.req('GET', route)['candidates']}
        self.assertEqual({title: c['submodule_path'] for title, c in candidates.items()}, expected)
        interface = candidates['接口规则']
        self.assertEqual(interface['submodule_name'], similar['submodule_name'])
        self.assertIsNone(interface['matched_requirement'])
        self.assertEqual([match['id'] for match in interface['similar_matches']], [similar['id']])
        published = self.req('POST', f'{route}/publish', {'candidate_ids': [c['id'] for c in candidates.values()]})
        ids = {title: item['requirement_id'] for title, item in zip(candidates, published['published'])}
        project = f'/prd/projects/{self.project_a}'
        first = {'requirement_ids': [ids['客服会话'], ids['操作日志规则']]}
        plan = self.req('POST', f'{project}/adopt/preview', first)
        self.assertEqual(plan['max_depth'], 7)
        self.assertEqual(sum(n['title'] == '公共服务' for n in plan['planned_nodes']), 1)
        commit = {**first, 'expected_revision': plan['project_revision'], 'plan_digest': plan['plan_digest'], 'request_id': 'public-services'}
        result = self.req('POST', f'{project}/adopt/commit', commit, status=201)
        self.assertEqual(self.req('POST', f'{project}/adopt/commit', commit, status=201), result)
        nodes = self.req('GET', project)['toc']
        public, = [n for n in nodes if n['title'] == '公共服务']
        self.assertEqual(next(n for n in nodes if n['title'] == '客服会话')['parent_id'], public['id'])
        self.req('PUT', f"{project}/toc/{public['id']}", {'enabled': False, 'cascade': True})
        selection = {'requirement_ids': [ids['权限设置规则']]}
        second = self.req('POST', f'{project}/adopt/preview', selection)
        self.assertEqual([n['node_id'] for n in second['scope_expansions']], [public['id']])
        stale = self.req('POST', f'{project}/adopt/commit', {
            **selection, 'expected_revision': plan['project_revision'],
        }, status=409)
        self.assertEqual(stale['error']['code'], 'REVISION_CONFLICT')
        self.req('POST', f'{project}/adopt/commit', {
            **selection, 'expected_revision': second['project_revision'], 'plan_digest': second['plan_digest'],
        }, status=201)
        nodes = self.req('GET', project)['toc']
        public, = [n for n in nodes if n['title'] == '公共服务']
        self.assertTrue(public['enabled'])
        self.assertEqual(next(n for n in nodes if n['title'] == '权限设置')['parent_id'], public['id'])

    def test_path_roundtrip_historical_version_and_explicit_parent(self):
        paths = [
            ['输入 / 输出', 'API/SDK'], [], ['重复', '重复'],
            ['另一父级', '重复'], ['长' * 90, '段' * 90],
        ]
        created = [self.create_requirement(f'规则 {i}', path) for i, path in enumerate(paths)]
        entries = {r['id']: r for r in self.req('GET', '/prd/requirements?product_line_id=ai_compute')}
        for req, path in zip(created, paths):
            self.assertEqual(req['submodule_path'], path)
            self.assertEqual(entries[req['id']]['submodule_path'], path)
            self.assertEqual(req['submodule_name'], ' / '.join(path))
        self.assertEqual(normalize_submodule_path(['  API/SDK  ']), ['API/SDK'])
        for bad in ([' '], ['API\tSDK'], ['x' * 121]):
            self.req('POST', '/prd/requirements', {
                'product_line_id': 'ai_compute', 'title': 'Invalid', 'module_name': 'Module', 'submodule_path': bad,
            }, status=400)
        req = created[0]
        rid = req['id']
        v1 = req['versions'][0]['id']
        base = f'/prd/requirements/{rid}'
        draft = self.req('POST', f'{base}/drafts', status=201)
        self.assertEqual(draft['submodule_path'], paths[0])
        v2 = draft['id']
        draft = self.req('PUT', f'{base}/versions/{v2}', {'title': '更新'})
        self.assertEqual(draft['submodule_path'], paths[0])
        draft = self.req('PUT', f'{base}/versions/{v2}', {'submodule_name': '旧客户端改名'})
        self.assertTrue(draft['submodule_path_needs_review'])
        self.assertEqual(draft['submodule_path'], paths[0])
        draft = self.req('PUT', f'{base}/versions/{v2}', {'submodule_path': [], 'submodule_name': 'ignored'})
        self.assertEqual((draft['submodule_path'], draft['submodule_name']), ([], ''))
        self.req('POST', f'{base}/versions/{v2}/publish')
        body = {'requirement_ids': [rid], 'version_overrides': {rid: v1}}
        project = f'/prd/projects/{self.project_a}'
        plan = self.req('POST', f'{project}/adopt/preview', body)
        self.assertEqual([n['title'] for n in plan['planned_nodes']][-3:], ['输入 / 输出', 'API/SDK', req['title']])
        result = self.req('POST', f'{project}/adopt/commit', {**body, 'plan_digest': plan['plan_digest']}, status=201)
        item_id = result['adopted'][0]['item_id']
        self.assertEqual(next(item for item in self.req('GET', project)['items'] if item['id'] == item_id)['submodule_path'], paths[0])
        project = f'/prd/projects/{self.project_b}'
        target = self.req('POST', f'{project}/toc', {'title': '指定落点'}, status=201)['node']['id']
        result = self.req('POST', f'{project}/adopt/commit', {**body, 'parent_toc_id': target}, status=201)
        toc_id = result['adopted'][0]['toc_id']
        self.assertEqual(next(n for n in self.req('GET', project)['toc'] if n['id'] == toc_id)['parent_id'], target)

        workspace = self.req('GET', project)
        functional = next(node for node in workspace['toc'] if node['preset_key'] == 'functional')
        manual = self.req('POST', f'{project}/toc', {
            'title': req['product_line_name'], 'parent_id': functional['id'],
        }, status=201)['node']
        selection = {'requirement_ids': [created[1]['id']]}
        preview = self.req('POST', f'{project}/adopt/preview', selection)
        conflict, = preview['section_conflicts']
        self.assertEqual(conflict['node_ids'], [manual['id']])
        self.req('POST', f'{project}/adopt/commit', selection, status=409)
        selection['section_choices'] = {conflict['choice_id']: manual['id']}
        preview = self.req('POST', f'{project}/adopt/preview', selection)
        self.assertFalse(preview['section_conflicts'])
        self.assertEqual(preview['planned_nodes'][0]['action'], 'reuse')
        self.req('POST', f'{project}/adopt/commit', {**selection, 'plan_digest': preview['plan_digest']}, status=201)

    def test_word_delivery_depth_seven_eight_and_nine(self):
        project = f'/prd/projects/{self.project_a}'
        labels = ['业务管理子系统', '公共服务', '操作日志', '筛选', '权限']
        for depth, kind in ((7, 'draft'), (8, 'formal'), (9, 'draft')):
            title = f'第{depth}级规则'
            req = self.create_requirement(title, labels[:depth - 4])
            body = {'requirement_ids': [req['id']]}
            plan = self.req('POST', f'{project}/adopt/preview', body)
            self.assertEqual(plan['max_depth'], depth)
            result = self.req('POST', f'{project}/adopt/commit', body, status=201)
            revision = result['draft_revision']
            warnings = [i for i in self.req('GET', f'{project}/validation')['issues'] if i['code'] == 'TOC_DEPTH_EXCEEDED']
            if depth == 9:
                issue, = warnings
                self.assertEqual((issue['depth'], issue['excess_levels'], issue['path'][-1]), (9, 1, title))
                self.assertEqual(plan['depth_warnings'][0]['path'], issue['path'])
            else:
                self.assertFalse(warnings)
            if kind == 'formal':
                self.req('POST', f'{project}/reviews', {'expected_revision': revision, 'status': 'approved'}, status=201)
            delivery = self.req('POST', f'{project}/deliveries', {
                'delivery_kind': kind, 'expected_revision': revision,
            }, status=202)
            self.drain_prd_worker()
            resp = self.req('GET', f"{project}/deliveries/{delivery['id']}/download")
            word = Document(BytesIO(resp.content))
            headings = {p.text: p.style.name for p in word.paragraphs if p.style.name.startswith('Heading ')}
            self.assertEqual(headings[title], f'Heading {depth}')
            self.assertTrue({f'Heading {level}' for level in range(1, depth + 1)} <= set(headings.values()))
            instructions = [node.text for node in word.element.iter(qn('w:instrText'))]
            self.assertTrue(any(f'TOC \\o "1-{min(8, depth)}"' in (code or '') for code in instructions))
