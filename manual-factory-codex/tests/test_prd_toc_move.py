from io import BytesIO
from unittest.mock import patch

from docx import Document

from manual_factory.prd_richtext import text_doc
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdTocMoveTests(PrdWorkflowFixture):
    @property
    def route(self):
        return f'/prd/projects/{self.project_a}'

    def section(self, title, parent_id=None, route=None):
        return self.req('POST', f'{route or self.route}/toc', {
            'title': title, 'parent_id': parent_id,
        }, status=201)['node']['id']

    def requirement(self, title, parent_id):
        return self.req('POST', f'{self.route}/items', {
            'title': title, 'parent_toc_id': parent_id, 'description': 'Requirement details.',
        }, status=201)['toc_id']

    def move(self, node_id, parent_id, position, **request_options):
        return self.req('POST', f'{self.route}/toc/move', {
            'node_id': node_id, 'target_parent_id': parent_id, 'target_position': position,
        }, **request_options)

    def state(self):
        project = self.req('GET', self.route)
        return {'toc': project['toc'], 'draft_revision': project['workspace']['draft_revision']}

    def assert_siblings(self, result, parent_id, expected_ids):
        siblings = [node for node in result['toc'] if node['parent_id'] == parent_id]
        self.assertEqual([(node['position'], node['id']) for node in siblings],
                         list(enumerate(expected_ids)))

    def move_audit(self):
        with self.service.db.read() as con:
            return [tuple(row) for row in con.execute(
                "SELECT actor, object_ref FROM audit_events WHERE project_id=? AND action='prd.toc.move'",
                (self.project_a,),
            )]

    def test_same_parent_moves_up_and_down(self):
        parent = self.section('Parent')
        first, second, third = [self.section(title, parent) for title in ('First', 'Second', 'Third')]
        before = self.state()

        down = self.move(first, parent, 99)
        self.assert_siblings(down, parent, [second, third, first])
        self.assertEqual(down['draft_revision'], before['draft_revision'] + 1)
        self.assertEqual(self.state(), down)

        up = self.move(first, parent, -10)
        self.assert_siblings(up, parent, [first, second, third])
        self.assertEqual(up['draft_revision'], down['draft_revision'] + 1)
        self.assertEqual(self.state(), up)
        self.assertEqual(self.move_audit(), [('editor1', first)] * 2)

    def test_cross_parent_move_preserves_enabled_state_and_reindexes_both_lists(self):
        source = self.section('Source')
        target = self.section('Destination')
        moved = self.requirement('Moved requirement', source)
        remaining = self.section('Remaining', source)
        first, last = [self.section(title, target) for title in ('First child', 'Last child')]
        self.req('PUT', f'{self.route}/toc/{target}', {'enabled': False})
        before = self.state()
        roots = [node['id'] for node in before['toc'] if node['parent_id'] is None]

        nested = self.move(moved, target, 1)
        self.assert_siblings(nested, source, [remaining])
        self.assert_siblings(nested, target, [first, moved, last])
        self.assertEqual(nested['draft_revision'], before['draft_revision'] + 1)
        enabled = {node['id']: node['enabled'] for node in nested['toc']}
        self.assertTrue(enabled[moved])
        self.assertTrue(enabled[target])

        root = self.req('POST', f'{self.route}/toc/move', {'node_id': moved})
        self.assert_siblings(root, None, [moved, *roots])
        self.assert_siblings(root, target, [first, last])
        self.assertEqual(root['draft_revision'], nested['draft_revision'] + 1)
        self.assertEqual(self.state(), root)

    def test_retry_at_same_final_index_does_not_write(self):
        parent = self.section('Parent')
        moved = self.section('Moved', parent)
        self.section('Other', parent)
        result = self.move(moved, parent, 1)
        self.assertEqual(self.move(moved, parent, 999), result)
        self.assertEqual(self.state(), result)
        self.assertEqual(self.move_audit(), [('editor1', moved)])

    def test_same_position_repairs_ancestors_for_enabled_descendant(self):
        root = self.section('Root')
        parent = self.section('Parent', root)
        moved = self.section('Moved', parent)
        requirement = self.requirement('Enabled descendant', moved)
        for node in (root, parent, moved):
            self.req('PUT', f'{self.route}/toc/{node}', {'enabled': False})
        before = self.state()

        result = self.move(moved, parent, 0)
        enabled = {node['id']: node['enabled'] for node in result['toc']}
        self.assertTrue(enabled[root])
        self.assertTrue(enabled[parent])
        self.assertFalse(enabled[moved])
        self.assertTrue(enabled[requirement])
        self.assertEqual(result['draft_revision'], before['draft_revision'] + 1)
        self.assertEqual(self.move(moved, parent, 0), result)
        self.assertEqual(self.move_audit(), [('editor1', moved)])

    def test_invalid_parent_and_cycles_leave_state_unchanged(self):
        parent = self.section('Parent')
        child = self.section('Child', parent)
        descendant = self.section('Descendant', child)
        requirement = self.requirement('Requirement', child)
        before = self.state()
        for invalid_parent in (requirement, parent, descendant):
            with self.subTest(parent=invalid_parent):
                result = self.move(parent, invalid_parent, 0, status=400)
                self.assertEqual(result['error']['code'], 'INPUT_INVALID')
        self.assertEqual(self.state(), before)
        self.assertEqual(self.move_audit(), [])

    def test_missing_and_cross_project_nodes_return_not_found(self):
        local = self.section('Local')
        foreign = self.section('Foreign', route=f'/prd/projects/{self.project_b}')
        missing = 'ptn_' + '0' * 32
        for node, parent in ((foreign, None), (missing, None), (local, foreign), (local, missing)):
            with self.subTest(node=node, parent=parent):
                self.assertEqual(self.move(node, parent, 0, status=404)['error']['code'], 'NOT_FOUND')

    def test_move_requires_project_edit_permission(self):
        node = self.section('Movable')
        before = self.state()
        for actor in ('viewer1', 'editor2'):
            with self.subTest(actor=actor):
                self.move(node, None, 0, actor=actor, status=403)
        self.assertEqual(self.state(), before)
        self.assertEqual(self.move_audit(), [])

    def test_word_export_reflects_moved_subtree_order_and_depth(self):
        source = self.section('Source section')
        target = self.section('Target section')
        branch = self.section('Moved subsection', source)
        self.requirement('Nested requirement', branch)
        trailing = self.section('Trailing subsection', target)
        result = self.move(branch, target, 0)
        self.assert_siblings(result, source, [])
        self.assert_siblings(result, target, [branch, trailing])

        delivery = self.req('POST', f'{self.route}/deliveries', {
            'delivery_kind': 'draft', 'expected_revision': result['draft_revision'],
        }, status=202)
        self.drain_prd_worker()
        download = self.req('GET', f"{self.route}/deliveries/{delivery['id']}/download")
        document = Document(BytesIO(download.content))
        expected = [
            ('Source section', 'Heading 1'),
            ('Target section', 'Heading 1'),
            ('Moved subsection', 'Heading 2'),
            ('Nested requirement', 'Heading 3'),
            ('Trailing subsection', 'Heading 2'),
        ]
        titles = {title for title, _ in expected}
        self.assertEqual([(p.text, p.style.name) for p in document.paragraphs if p.text in titles], expected)

    def test_move_into_disabled_ancestors_updates_validation_and_word_scope(self):
        source = self.section('Source')
        ancestor = self.section('Disabled ancestor')
        target = self.section('Disabled destination', ancestor)
        moved = self.requirement('Included requirement', source)
        sibling = self.requirement('Excluded requirement', target)
        for node in (ancestor, target, sibling):
            self.req('PUT', f'{self.route}/toc/{node}', {'enabled': False})

        result = self.move(moved, target, 1)
        enabled = {node['id']: node['enabled'] for node in result['toc']}
        self.assertTrue(enabled[ancestor])
        self.assertTrue(enabled[target])
        self.assertTrue(enabled[moved])
        self.assertFalse(enabled[sibling])
        self.assertEqual(self.state(), result)

        validation = self.req('GET', f'{self.route}/validation')
        validated_nodes = {issue.get('toc_node_id') for issue in validation['issues']}
        self.assertIn(moved, validated_nodes)
        self.assertNotIn(sibling, validated_nodes)
        delivery = self.req('POST', f'{self.route}/deliveries', {
            'delivery_kind': 'draft', 'expected_revision': result['draft_revision'],
        }, status=202)
        self.drain_prd_worker()
        download = self.req('GET', f"{self.route}/deliveries/{delivery['id']}/download")
        document = Document(BytesIO(download.content))
        paragraphs = {p.text: p.style.name for p in document.paragraphs}
        self.assertEqual(paragraphs['Included requirement'], 'Heading 3')
        self.assertNotIn('Excluded requirement', paragraphs)

    def test_free_section_rejects_stale_save_and_accepts_legacy_save(self):
        section = self.section('Free section')
        path = f'{self.route}/toc/{section}'

        def read_node(actor):
            project = self.req('GET', self.route, actor=actor)
            return next(node for node in project['toc'] if node['id'] == section)

        first_snapshot = read_node('editor1')
        second_snapshot = read_node('admin1')
        self.assertEqual(first_snapshot, second_snapshot)
        saved_content = text_doc('First session content')
        with patch('manual_factory.prd_project.now', return_value=first_snapshot['updated_at']):
            saved = self.req('PUT', path, {
                'expected_updated_at': first_snapshot['updated_at'], 'free_content': saved_content,
            })
            self.assertNotEqual(saved['node']['updated_at'], first_snapshot['updated_at'])
            stale = self.req('PUT', path, {
                'expected_updated_at': second_snapshot['updated_at'],
                'free_content': text_doc('Stale session content'),
            }, actor='admin1', status=409)
            self.assertEqual(stale['error']['code'], 'REVISION_CONFLICT')
            self.assertEqual(read_node('admin1')['free_content'], saved_content)
            self.assertEqual(self.state()['draft_revision'], saved['draft_revision'])

            legacy_content = text_doc('Legacy client content')
            legacy = self.req('PUT', path, {'free_content': legacy_content})
            self.assertNotEqual(legacy['node']['updated_at'], saved['node']['updated_at'])
            self.assertEqual(read_node('editor1')['free_content'], legacy_content)
