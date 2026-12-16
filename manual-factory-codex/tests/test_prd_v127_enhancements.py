from tests.test_prd_p0_conversion import _png_bytes
from tests.test_prd_workflow import PrdWorkflowFixture


class PrdV127Tests(PrdWorkflowFixture):
    def create_requirement(self, status=201, **fields):
        return self.req('POST', '/prd/requirements', {
            'product_line_id': 'ai_compute', 'module_name': '开发环境', 'title': '删除',
            'description': '删除所选记录。', **fields,
        }, status=status)

    def upload_batch(self):
        template = self.req('GET', '/prd/imports/template')
        upload = self.client.post(
            '/api/v1/prd/imports/upload',
            params={'product_line_id': 'ai_compute', 'filename': 'requirements.docx'},
            content=template.content,
            headers=self.headers(),
        )
        self.assertEqual(upload.status_code, 202, upload.text)
        self.drain_prd_worker()
        route = f"/prd/imports/{upload.json()['id']}"
        return route, self.req('GET', route)['candidates']

    def update(self, route, candidate, **fields):
        return self.req('PUT', f"{route}/candidates/{candidate['id']}", fields)

    def publish(self, route, *candidates, status=200, **fields):
        return self.req('POST', f'{route}/publish', {
            'candidate_ids': [candidate['id'] for candidate in candidates], **fields,
        }, status=status)

    def upload_standard_image(self, scope_id, color=(36, 93, 140)):
        response = self.client.post(
            '/api/v1/prd/assets/upload',
            params={'scope_kind': 'standard', 'scope_id': scope_id},
            content=_png_bytes(color=color),
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def asset_rows(self):
        with self.service.db.read() as con:
            return {row['id']: dict(row) for row in con.execute('SELECT * FROM prd_assets')}

    @staticmethod
    def image_doc(*assets):
        return {'type': 'doc', 'content': [
            {'type': 'image', 'attrs': {'src': asset['src']}} for asset in assets
        ]}

    def test_staged_images_in_all_three_sections_are_rebound_and_cleaned_up(self):
        pre, desc, cons, unused = [
            self.upload_standard_image('staging_aabb', color=(red, 93, 140))
            for red in (10, 20, 30, 40)
        ]
        existing = self.upload_standard_image('stagingxother')
        for asset in (pre, desc, cons, unused):
            response = self.client.get(asset['url'], headers=self.headers())
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['content-type'], 'image/png')
        req = self.create_requirement(
            preconditions=self.image_doc(pre, existing), description=self.image_doc(desc),
            constraints=self.image_doc(cons, pre),
        )
        assigned = self.asset_rows()
        self.assertEqual({assigned[a['id']]['scope_id'] for a in (pre, desc, cons)}, {req['id']})
        self.assertEqual(assigned[unused['id']]['scope_id'], 'staging_aabb')
        self.assertEqual(assigned[existing['id']]['scope_id'], 'stagingxother')
        # A second requirement can share an asset without transferring its ownership.
        shared = self.create_requirement(title='共享图片', description=self.image_doc(existing))
        self.assertEqual(self.asset_rows()[existing['id']]['scope_id'], 'stagingxother')
        deleted = self.req('DELETE', f"/prd/requirements/{req['id']}", actor='admin1')
        self.assertEqual(deleted['removed_assets'], 3)
        self.assertFalse(deleted['cleanup_pending'])
        for asset in (pre, desc, cons):
            self.assertEqual(self.client.get(asset['url'], headers=self.headers()).status_code, 404)
            for key in ('storage_key', 'thumb_key'):
                self.assertFalse((self.storage / assigned[asset['id']][key]).exists())
        self.assertEqual(set(self.asset_rows()), {existing['id'], unused['id']})
        self.assertEqual(self.req('GET', f"/prd/requirements/{shared['id']}")['edit_status'], 'draft')

    def test_direct_publish_validation_leaves_no_orphan_and_retry_is_adoptable(self):
        staged = self.upload_standard_image('staging_cafe')
        preconditions = self.image_doc(staged)
        invalid = self.create_requirement(status=422, publish=True, module_name='  ')
        self.assertEqual(invalid['error']['code'], 'INPUT_INVALID')
        for fields, missing in [
            ({'description': 'TBD'}, 'description'),
            ({'title': '   '}, 'title'),
        ]:
            error = self.create_requirement(status=422, publish=True, preconditions=preconditions, **fields)['error']
            self.assertEqual(error['code'], 'PRD_VALIDATION_FAILED')
            self.assertEqual([issue['section'] for issue in error['details']['issues']], [missing])
            self.assertEqual(self.asset_rows()[staged['id']]['scope_id'], 'staging_cafe')
            with self.service.db.read() as con:
                for table in ('prd_requirements', 'prd_requirement_versions'):
                    self.assertEqual(con.execute(f'SELECT count(*) FROM {table}').fetchone()[0], 0)

        published = self.create_requirement(publish=True, preconditions=preconditions)
        version, = published['versions']
        self.assertEqual(published['edit_status'], 'published')
        self.assertEqual((published['latest_version_id'], published['latest_version_no']), (version['id'], 1))
        self.assertEqual((version['version_no'], version['status'], version['published_by']), (1, 'published', 'editor1'))
        self.assertTrue(version['published_at'])
        self.assertEqual(self.asset_rows()[staged['id']]['scope_id'], published['id'])
        adopt = f'/prd/projects/{self.project_a}/adopt/commit'
        self.req('POST', adopt, {'requirement_ids': [published['id']]}, status=201)
        draft = self.create_requirement(title='草稿', description=None)
        self.assertEqual((draft['edit_status'], draft['latest_version_no'], draft['latest_version_id']), ('draft', 0, None))
        self.assertEqual((draft['versions'][0]['version_no'], draft['versions'][0]['status']), (1, 'draft'))
        self.assertEqual(self.req('POST', adopt, {'requirement_ids': [draft['id']]}, status=400)['error']['code'],
                         'PRD_NOT_PUBLISHED')

    def test_cross_module_same_title_and_ambiguous_missing_module(self):
        original = self.create_requirement(publish=True)
        self.create_requirement(product_line_id='agent', module_name='模型管理', publish=True)
        route, (first, second) = self.upload_batch()
        cross = self.update(route, first, title='删除', module_name='模型管理', submodule_name='')
        self.assertIn(cross['readiness_state'], ('ready', 'ready_with_pending'))
        self.assertIsNone(cross['matched_requirement'])
        self.assertEqual(cross['similar_matches'], [{
            'id': original['id'], 'req_code': original['req_code'], 'title': '删除',
            'module_name': '开发环境', 'submodule_name': '', 'latest_version_no': 1,
            'submodule_path': None, 'submodule_path_needs_review': False,
        }])
        created = self.publish(route, cross)['published'][0]
        self.assertNotEqual(created['requirement_id'], original['id'])
        requirements = self.req('GET', '/prd/requirements?product_line_id=ai_compute')
        self.assertEqual({(r['module_name'], r['title']) for r in requirements},
                         {('开发环境', '删除'), ('模型管理', '删除')})
        ambiguous = self.update(route, second, title='删除', module_name='  ')
        self.assertEqual(ambiguous['readiness_state'], 'conflict')
        self.assertIsNone(ambiguous['target_req_id'])
        self.assertIsNone(ambiguous['matched_requirement'])
        self.assertFalse(ambiguous['default_selected'])
        self.assertEqual(
            {(r['id'], r['module_name'], r['submodule_name'], r['req_code'], r['latest_version_no'])
             for r in ambiguous['similar_matches']},
            {(r['id'], r['module_name'], r['submodule_name'], r['req_code'], r['latest_version_no'])
             for r in requirements},
        )
        issue, = self.publish(route, ambiguous, status=409)['error']['details']['issues']
        self.assertEqual(issue['similar_matches'], ambiguous['similar_matches'])

    def test_exact_path_normalization_explicit_confirmation_and_archived_exclusion(self):
        original = self.create_requirement(module_name='Module', submodule_name='Tools', title='Delete', publish=True)
        route, (first, second) = self.upload_batch()
        exact = self.update(route, first, title=' DELETE ', module_name=' module ', submodule_name=' TOOLS ')
        self.assertEqual(exact['readiness_state'], 'conflict')
        self.assertIsNone(exact['target_req_id'])
        self.assertEqual(exact['matched_requirement']['id'], original['id'])
        different = self.update(route, second, title='delete', module_name='MODULE', submodule_name='Other')
        self.assertTrue(different['default_selected'])
        self.assertEqual([r['id'] for r in different['similar_matches']], [original['id']])
        self.assertEqual(self.publish(route, different, exact, status=409)['error']['code'], 'PRD_IMPORT_CONFLICT')
        self.assertEqual(len(self.req('GET', '/prd/requirements?product_line_id=ai_compute')), 1)
        self.update(route, exact, target_req_id=original['id'])
        result = self.publish(route, exact, expected_targets={
            exact['id']: {'target_req_id': original['id'], 'expected_version_no': 1},
        })['published'][0]
        self.assertEqual((result['action'], result['version_no'], result['requirement_id']),
                         ('updated', 2, original['id']))
        self.req('POST', f"/prd/requirements/{original['id']}/archive")
        candidate = self.update(route, second, submodule_name='Tools')
        self.assertTrue(candidate['default_selected'])
        self.assertEqual(candidate['similar_matches'], [])
        self.assertEqual(self.publish(route, candidate)['published'][0]['action'], 'created')

    def test_missing_sections_recompute_and_publish_rechecks_selected_states(self):
        route, (first, second) = self.upload_batch()
        pending = ['确认文件格式']
        blocked = self.update(route, first, title=' ', description='TBD',
                              preconditions=None, constraints=None, pending_items=pending)
        self.assertEqual(blocked['missing_sections'], ['title', 'preconditions', 'description', 'constraints'])
        self.assertEqual(blocked['readiness_state'], 'blocked')
        error = self.publish(route, second, first, status=422)['error']
        self.assertEqual(error['code'], 'PRD_IMPORT_VALIDATION_FAILED')
        self.assertEqual([(issue['candidate_id'], issue['section']) for issue in error['details']['issues']],
                         [(first['id'], 'title'), (first['id'], 'description')])
        self.assertEqual(self.req('GET', '/prd/requirements?product_line_id=ai_compute'), [])

        ready_pending = self.update(route, first, title='已修复', description='完整描述')
        self.assertEqual(ready_pending['missing_sections'], ['preconditions', 'constraints'])
        self.assertEqual(ready_pending['readiness_state'], 'ready_with_pending')
        self.assertTrue(ready_pending['default_selected'])
        self.assertEqual(ready_pending['pending_items'], pending)
        confirmed = self.update(route, second, preconditions='无', constraints='无。', pending_items=[],
                                description='完整描述', implementation_status='implemented')
        self.assertEqual(confirmed['missing_sections'], [])
        self.assertEqual(confirmed['readiness_state'], 'ready')
        self.assertEqual(self.req('GET', route)['candidates'], [ready_pending, confirmed])
        first_published = self.publish(route, ready_pending)['published'][0]
        req = self.req('GET', f"/prd/requirements/{first_published['requirement_id']}")
        self.assertEqual(req['versions'][0]['pending_items'], pending)
        error = self.publish(route, first, second, status=409)['error']
        self.assertEqual(error['code'], 'PRD_IMPORT_CONFLICT')
        issue, = error['details']['issues']
        self.assertEqual((issue['candidate_id'], issue['code']), (first['id'], 'PRD_CANDIDATE_PUBLISHED'))
        self.assertEqual(self.req('GET', route)['candidates'][1]['readiness_state'], 'ready')
        self.assertEqual(self.publish(route, confirmed)['published'][0]['action'], 'created')

    def test_publish_accepts_only_optional_gaps_and_rechecks_a_new_exact_match(self):
        route, (first, second) = self.upload_batch()
        optional = self.update(route, first, title='仅缺可选章节', preconditions=None, constraints=None,
                               pending_items=[], implementation_status='implemented', description='需求说明')
        self.assertEqual(optional['readiness_state'], 'ready_with_pending')
        candidate = self.update(route, second, title='删除', module_name='开发环境', submodule_name='')
        self.assertTrue(candidate['default_selected'])
        original = self.create_requirement(publish=True)
        issue, = self.publish(route, optional, candidate, status=409)['error']['details']['issues']
        self.assertEqual(issue['matched_requirement']['id'], original['id'])
        self.assertEqual(len(self.req('GET', '/prd/requirements?product_line_id=ai_compute')), 1)
        self.assertEqual(self.publish(route, optional)['published'][0]['action'], 'created')
