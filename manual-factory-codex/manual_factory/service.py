"""Application services shared by HTTP routes and the independent worker."""
from .timing import timed, stage
import os
import base64
import io
import json
import re
import tempfile
import zipfile
import time
from pathlib import Path

from .database import Database, audit, decode, identifier, now
from .errors import FactoryError, diagnostic
from .exporters import to_html
from .importers import import_local, import_git
from .overlay import merge
from .parser import serialize_doc, frontmatter
from .storage import atomic_json, canonical, digest, publish_directory, read_snapshot, read_snapshot_file, safe_relative
from .images import inspect_image
from .capacity import Capacity


def encode(value):
    return canonical(value).decode()


def check_secret(value):
    if re.search(r"-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}|\bsk-[A-Za-z0-9_-]{16,}", encode(value)):
        raise FactoryError("SECRET_DETECTED", "Potential credential detected; operation rejected")


class Service:
    def __init__(self, settings):
        self.settings = settings
        self.db = Database(settings.storage)
        from .users import Users
        self.users=Users(self)
        self.capacity = Capacity(settings)
        from .ai_writing import AIWriting
        from .ai_services import AIServices
        self.ai_services=AIServices(self)
        from .ai_screenshots import AIScreenshots
        self.ai_screenshots=AIScreenshots(self)
        self.ai = AIWriting(settings.storage,self.ai_services.allowed_hosts)
        from .ai_connections import AIConnections
        self.ai_shared=AIConnections(self)
        from .template_manager import TemplateManager
        self.templates = TemplateManager(self)
        from .git_credentials import GitCredentials
        self.git_credentials=GitCredentials(self)
        from .git_servers import GitServers
        self.git_servers=GitServers(self)
        from .git_push import GitPushManager
        self.git_push=GitPushManager(self)

    def ai_generate(self, actor, project_id, values, on_event=None, cancel=None):
        with self.db.read() as con:
            project = self._project(con, project_id, actor, write=True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Project archived')
            if project['edit_version']!=values['expected_revision']:
                raise FactoryError('REVISION_CONFLICT','Project changed; reload before generating')
        source = None
        if values['mode']=='rewrite':
            if not values.get('doc_id'): raise FactoryError('INPUT_INVALID','Select an article to rewrite')
            document = self.document(actor, project_id, values['doc_id'])
            if document['removed']: raise FactoryError('DOCUMENT_UNKNOWN','Article is outside the delivery scope')
            if document['edit_version']!=values['expected_revision']:
                raise FactoryError('REVISION_CONFLICT','Article changed; reload before generating')
            source = document['draft_content']
        elif values.get('doc_id'):
            raise FactoryError('INPUT_INVALID','New article generation cannot target an existing document')
        references=[]
        for doc_id in dict.fromkeys(values.get('reference_ids',[])):
            reference=self.document(actor,project_id,doc_id)
            if reference['removed']:raise FactoryError('DOCUMENT_UNKNOWN','Reference article is outside the delivery scope')
            if reference['edit_version']!=values['expected_revision']:raise FactoryError('REVISION_CONFLICT','Reference article changed')
            from .ai_writing import mask_body
            text,tokens=mask_body(frontmatter(reference['draft_content'])[1])
            for token,_ in tokens:text=text.replace(token,'')
            references.append(text)
        reference_text='\n\n'.join(references)
        if len(reference_text)>20000:raise FactoryError('AI_REFERENCE_LIMIT','Select fewer or shorter reference articles')
        check_secret([values['prompt'],values['title'],source,reference_text])
        if re.search(r'\bsk-[A-Za-z0-9_-]{16,}',values['prompt']+(source or '')):
            raise FactoryError('SECRET_DETECTED','Remove credentials from the prompt or article')
        screenshots=self.ai_screenshots.load(actor,project_id,values.get('screenshot_ids',[]))
        def generate(config):
            result=self.ai.generate(actor,values['prompt'],values['title'],source,references=reference_text,on_event=on_event,cancel=cancel,screenshots=screenshots,config=config)
            with self.db.read() as con:
                current=self._project(con,project_id,actor,write=True)
                if current['edit_version']!=values['expected_revision'] or current['status']=='archived':raise FactoryError('REVISION_CONFLICT','Project changed during generation; regenerate from the latest article')
            return dict(result,expected_revision=values['expected_revision'],doc_id=values.get('doc_id'),original_content=source or '',connection_id=config['_connection_id'],service_name=config['_service_name'],generated_at=now())
        return self.ai_shared.execute(actor,project_id,values,generate)

    @staticmethod
    def require_role(actor, *roles):
        if actor.role not in roles:
            raise FactoryError("FORBIDDEN", "This role cannot perform this operation")

    @timed('project_access')
    def _project(self, con, project_id, actor, write=False, allow_material=False, allow_prd=False, allow_container=False):
        row = con.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
        if not row or row["status"]=="deleted": raise FactoryError("NOT_FOUND", "Project not found")
        access = con.execute("SELECT access FROM memberships WHERE project_id=? AND actor=?", (project_id, actor.id)).fetchone()
        owner = row['owner'] == actor.id
        if actor.role != 'admin' and not owner and access is None:
            raise FactoryError("NOT_FOUND", "Project not found")
        if write and (actor.role == 'viewer' or (actor.role != 'admin' and not owner and access['access'] != 'write')):
            raise FactoryError("FORBIDDEN", "Project is read-only for this account")
        kind = row['project_kind']
        has_manual = row['baseline_id'] is not None and kind != 'material'
        if not (has_manual or (kind == 'material' and allow_material)
                or (kind != 'material' and allow_container)
                or (allow_prd and kind in ('prd','container'))):
            raise FactoryError('PROJECT_KIND_UNSUPPORTED','This operation requires a manual workspace')
        result=decode(row,'config')
        if not has_manual and kind != 'material':
            result['config'] = {**dict(name=row['name'], baseline_id=None, remove_modules=[], variables={}, operations=[]),
                                **result['config']}
        # Older projects inherited the former default without storing its ID.
        # Keep that effective binding; new projects always pin their edition.
        if (has_manual or kind == 'material') and not result['config'].get('word_template'):
            from .template_manager import load_template_id
            result['config']['word_template']=load_template_id('manual-zh-v3')
        creator=con.execute('SELECT username FROM users WHERE id=?',(row['owner'],)).fetchone()
        result['creator_name']=creator['username'] if creator else row['owner']
        result['can_write']=os.environ.get('MF_COMPAT_READONLY')!='1' and actor.role!='viewer' and (actor.role=='admin' or owner or (access is not None and access['access']=='write'))
        return result

    @timed('project_assets')
    def _assets(self, con, project_id):
        return {r['resource']: r['blob'] for r in con.execute(
            "SELECT a.resource,a.blob FROM asset_overrides o JOIN assets a ON a.id=o.asset_id WHERE o.project_id=?", (project_id,))}

    def _merge(self, con, project, fast_view=False):
        from .view_cache import read_view_snapshot
        baseline, files = (read_view_snapshot if fast_view else read_snapshot)(self.settings.storage, project['baseline_id'])
        config = {**project['config'], 'customer':project['customer'], 'platform_name':project['platform_name']}
        if config.get('word_template'):
            from .word_templates import load_template
            _,template_data=self.templates.resolve(config['word_template']['id'],con)
            load_template(config['word_template'],template_data)
        revision, files = merge(baseline, files, config, self._assets(con, project['id']))
        return baseline, revision, files

    def import_source(self, actor, name, kind, reference):
        self.require_role(actor,'admin')
        self.settings.require_import_method(kind)
        with self.capacity.reserve(1024**3):
            return self._import_source(actor,name,kind,reference)

    def _import_source(self, actor, name, kind, reference):
        self.require_role(actor, 'admin')
        if kind == 'local':
            baseline = import_local(reference['directory'], self.settings.storage, self.settings.allowed_roots)
        else:
            credential=self.git_credentials.get(actor,reference['repository_url'])
            server=self.git_servers.resolve(reference['repository_url'])
            baseline = import_git(reference['repository_url'], reference['ref'], self.settings.storage,
                                  self.git_servers.allowed_hosts(), self.settings.git,credential=credential,ca_pem=server['ca_pem'])
        return self._register_source(actor,name,kind,reference,baseline)

    def import_zip(self,actor,name,stream):
        self.require_role(actor,'admin')
        self.settings.require_import_method('zip')
        from .zip_import import import_zip
        with self.capacity.reserve(1024**3):
            baseline=import_zip(stream,self.settings.storage)
            return self._register_source(actor,name,'zip',{'archive_sha256':baseline['provenance']['resolved_revision']},baseline)

    def _register_source(self,actor,name,kind,reference,baseline):
        self.capacity.check()
        with self.db.transaction() as con:
            existing = con.execute('SELECT source_id FROM baselines WHERE id=?', (baseline['id'],)).fetchone()
            deleted = con.execute('SELECT cleanup_pending FROM source_deletions WHERE baseline_id=?', (baseline['id'],)).fetchone()
            if deleted and deleted['cleanup_pending']:
                raise FactoryError('SOURCE_CLEANUP_PENDING', '标准源正在清理，请稍后重新导入')
            from .retention import safe_directory
            path=safe_directory(self.settings.storage,'baseline/'+baseline['id'])
            if not (path/'manifest.json').is_file() or not (path/'source').is_dir():
                raise FactoryError('SOURCE_CHANGED', '标准源在导入期间已删除，请重新导入')
            source_id = existing['source_id'] if existing else identifier('src')
            if not existing:
                con.execute('INSERT INTO sources VALUES(?,?,?,?,?,?)',
                    (source_id, name, kind, encode(reference), actor.id, now()))
                con.execute('INSERT INTO baselines VALUES(?,?,?,?)', (baseline['id'], source_id, encode(baseline), now()))
            if deleted:
                con.execute('DELETE FROM source_deletions WHERE baseline_id=?',(baseline['id'],))
                con.execute('UPDATE baselines SET created_at=? WHERE id=?',(now(),baseline['id']))
                con.execute('UPDATE sources SET name=?,kind=?,reference=? WHERE id=?',(name,kind,encode(reference),source_id))
            audit(con, actor.id, None, 'source.import', source_id)
        return dict(source_id=source_id, baseline_id=baseline['id'], source_type=kind,
                    resolved_revision=baseline['provenance']['resolved_revision'], documents=len(baseline['documents']),
                    validation=baseline['diagnostics'])

    def publish_project_as_source(self, actor, project_id, display_name, expected_revision, accept_reference_risks=False):
        self.require_role(actor, 'admin', 'editor')
        check_secret(display_name)
        with self.db.read(snapshot=True) as con:
            project = self._project(con, project_id, actor, write=True)
            if project['status'] == 'archived':
                raise FactoryError('PROJECT_ARCHIVED', 'Restore the project before publishing as a standard source')
            if project['edit_version'] != expected_revision:
                raise FactoryError('REVISION_CONFLICT', 'Project changed; reload before publishing')
        with self.capacity.reserve(1024**3):
            with self.db.read(snapshot=True) as con:
                project = self._project(con, project_id, actor, write=True)
                if project['status'] == 'archived':
                    raise FactoryError('PROJECT_ARCHIVED', 'Restore the project before publishing as a standard source')
                if project['edit_version'] != expected_revision:
                    raise FactoryError('REVISION_CONFLICT', 'Project changed; reload before publishing')
                _, revision, files = self._merge(con, project)
            if any(d['severity'] == 'BLOCKER' for d in revision['diagnostics']):
                raise FactoryError('VALIDATION_BLOCKED', 'Resolve blocking project diagnostics before publishing as standard source')
            from .reference_risks import risks
            if risks(revision) and not accept_reference_risks:
                raise FactoryError('REFERENCE_CONFIRMATION_REQUIRED', 'Project contains reference risks; confirm before publishing')
            from .parser import parse
            from .storage import checksums
            parsed = parse(files)
            hashes = checksums(files)
            content_hash = digest(canonical(hashes))
            origin = {
                'type': 'project_snapshot',
                'project_id': project['id'],
                'project_name': project['name'],
                'project_edit_version': project['edit_version'],
                'parent_baseline_id': project['baseline_id'],
                'published_by': actor.id,
                'resolved_revision': content_hash,
            }
            baseline_id = 'base_' + digest(canonical({'content': content_hash, 'origin': origin, 'parser_version': 2}))[:32]
            base = self.settings.storage / 'baseline'
            base.mkdir(parents=True, exist_ok=True)
            target = base / baseline_id
            manifest = dict(id=baseline_id, content_hash=content_hash, files=hashes, excluded=[],
                            provenance=origin, parser_version=2, **parsed)
            if target.exists():
                manifest = read_snapshot(self.settings.storage, baseline_id)[0]
            else:
                with tempfile.TemporaryDirectory(dir=base, prefix='publish-') as temporary:
                    stage_dir = Path(temporary) / 'snapshot'
                    stage_dir.mkdir()
                    for key, data in files.items():
                        path = stage_dir / 'source' / key
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(data)
                    atomic_json(stage_dir / 'manifest.json', manifest)
                    publish_directory(stage_dir, target)
            self.capacity.check()
            with self.db.transaction() as con:
                existing = con.execute('SELECT source_id FROM baselines WHERE id=?', (manifest['id'],)).fetchone()
                deleted = con.execute('SELECT cleanup_pending FROM source_deletions WHERE baseline_id=?', (manifest['id'],)).fetchone()
                if deleted and deleted['cleanup_pending']:
                    raise FactoryError('SOURCE_CLEANUP_PENDING', '标准源正在清理，请稍后重试')
                source_id = existing['source_id'] if existing else identifier('src')
                if not existing:
                    con.execute('INSERT INTO sources VALUES(?,?,?,?,?,?)',
                                (source_id, display_name, 'project_snapshot', encode(origin), actor.id, now()))
                    con.execute('INSERT INTO baselines VALUES(?,?,?,?)', (manifest['id'], source_id, encode(manifest), now()))
                elif deleted:
                    con.execute('DELETE FROM source_deletions WHERE baseline_id=?', (manifest['id'],))
                    con.execute('UPDATE baselines SET created_at=? WHERE id=?', (now(), manifest['id']))
                    con.execute('UPDATE sources SET name=?,kind=?,reference=? WHERE id=?', (display_name, 'project_snapshot', encode(origin), source_id))
                audit(con, actor.id, project['id'], 'source.publish_from_project', manifest['id'])
            return dict(source_id=source_id, baseline_id=manifest['id'], display_name=display_name,
                        source_type='project_snapshot', resolved_revision=content_hash,
                        documents=len(manifest['documents']), origin=origin, validation=manifest['diagnostics'])

    def sources(self, actor):
        self.require_role(actor, 'admin')
        with self.db.read(snapshot=True) as con:
            return [dict(r) for r in con.execute('SELECT id,name,kind,created_at FROM sources s WHERE EXISTS(SELECT 1 FROM baselines b WHERE b.source_id=s.id AND NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id)) ORDER BY created_at DESC')]

    def system_overview(self,actor):
        self.require_role(actor,'admin')
        with self.db.read(snapshot=True) as con:
            counts={row['state']:row['count'] for row in con.execute('SELECT state,COUNT(*) AS count FROM jobs GROUP BY state')}
            jobs=[dict(row) for row in con.execute('SELECT j.id,j.project_id,p.name AS project_name,j.state,j.created_at,j.finished_at,j.error FROM jobs j JOIN projects p ON p.id=j.project_id ORDER BY j.created_at DESC LIMIT 50')]
        for job in jobs: job['error']=json.loads(job['error']) if job['error'] else None
        return {'storage':self.capacity.report(),'job_counts':counts,'recent_jobs':jobs,
                'limits':{'pending_jobs':self.settings.max_pending_jobs,'export_timeout_seconds':self.settings.export_timeout_seconds},
                'retention':{'automatic':False,'archived_projects_only':True,'keep_last':3,'older_days':30,'orphan_days':7}}

    def baselines(self, actor, baseline_id=None):
        with self.db.read(snapshot=True) as con:
            if baseline_id:
                row = con.execute('SELECT manifest FROM baselines b WHERE id=? AND NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id)',(baseline_id,)).fetchone()
                if not row: raise FactoryError('NOT_FOUND','Baseline not found')
                return json.loads(row['manifest'])
            latest_pushes = {}
            for p in con.execute(
                """SELECT j.baseline_id, j.repository_url, j.branch, j.commit_sha, j.finished_at, j.created_at, t.name AS target_name
                   FROM git_push_jobs j LEFT JOIN git_push_targets t ON t.id=j.target_id
                   WHERE j.state='succeeded'
                   ORDER BY COALESCE(j.finished_at, j.created_at) DESC, j.id DESC"""
            ):
                if p['baseline_id'] not in latest_pushes:
                    latest_pushes[p['baseline_id']] = {
                        'repository_url': p['repository_url'],
                        'target_name': p['target_name'] or '',
                        'branch': p['branch'],
                        'commit_sha': p['commit_sha'],
                        'finished_at': p['finished_at'] or p['created_at'],
                    }
            return [dict(id=r['id'],source_id=r['source_id'],created_at=r['created_at'],display_name=r['name'],
                         source_kind=r['kind'],origin=json.loads(r['reference']) if r['reference'] else {},
                         last_push=latest_pushes.get(r['id']),
                         documents=len(json.loads(r['manifest'])['documents']),project_count=r['project_count'])
                for r in con.execute("SELECT b.*,s.name,s.kind,s.reference,(SELECT COUNT(*) FROM projects p WHERE p.baseline_id=b.id AND p.status!='deleted') AS project_count FROM baselines b JOIN sources s ON s.id=b.source_id WHERE NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id) ORDER BY b.created_at DESC")]

    @staticmethod
    def _sync_manual_workspace(con, project_id):
        con.execute("""INSERT INTO manual_workspaces(project_id,baseline_id,config,edit_version,created_at,updated_at)
            SELECT id,baseline_id,config,edit_version,updated_at,updated_at FROM projects
            WHERE id=? AND baseline_id IS NOT NULL AND status!='deleted'
            ON CONFLICT(project_id) DO UPDATE SET baseline_id=excluded.baseline_id,config=excluded.config,
                edit_version=excluded.edit_version,updated_at=excluded.updated_at""", (project_id,))

    def _manual_config(self, actor, values):
        baseline_id = values['baseline_id']
        self.baselines(actor, baseline_id)
        config = dict(name=values['name'], baseline_id=baseline_id,
                      remove_modules=values.get('remove_modules',[]), excluded_document_ids=values.get('excluded_document_ids',[]), variables={}, operations=[])
        from .word_templates import current_template
        config['word_template'] = current_template()
        try:
            baseline, files = read_snapshot(self.settings.storage,baseline_id)
        except FileNotFoundError:
            raise FactoryError('SOURCE_CHANGED','标准源已变更或删除，请刷新后重试') from None
        merge(baseline,files,config)
        return config

    @staticmethod
    def _check_baseline(con, baseline_id):
        if con.execute('SELECT 1 FROM source_deletions WHERE baseline_id=?',(baseline_id,)).fetchone():
            raise FactoryError('NOT_FOUND','标准手册源已删除，请重新选择')

    def _insert_project(self, con, actor, project_id, values, kind, config):
        baseline_id = config.get('baseline_id')
        if baseline_id:
            self._check_baseline(con, baseline_id)
        timestamp = now()
        con.execute("""INSERT INTO projects(id,owner,baseline_id,name,customer,platform_name,config,created_at,updated_at,project_kind)
            VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (project_id, actor.id, baseline_id, values['name'], values.get('customer',''),
             values.get('platform_name',''), encode(config), timestamp, timestamp, kind))
        if baseline_id:
            self._sync_manual_workspace(con, project_id)
        audit(con,actor.id,project_id,'project.create',project_id)

    def create_project(self, actor, values):
        self.require_role(actor, 'admin','editor')
        check_secret(values)
        config = self._manual_config(actor, values)
        project_id = identifier('prj')
        with self.db.transaction() as con:
            self._insert_project(con, actor, project_id, values, 'standard', config)
        return self.project(actor,project_id)

    def project(self, actor, project_id):
        with self.db.read(snapshot=True) as con:
            return self._project(con,project_id,actor,allow_material=True,allow_container=True)

    def projects(self, actor, project_kind="standard", *, view="legacy", workspace_filter="all"):
        with self.db.read(snapshot=True) as con:
            rows = con.execute("""SELECT p.id FROM projects p WHERE p.status!='deleted'
                AND (? OR p.owner=? OR EXISTS(SELECT 1 FROM memberships m WHERE m.project_id=p.id AND m.actor=?))
                AND ((?='material' AND p.project_kind='material') OR
                     (?!='material' AND p.project_kind!='material' AND (?='unified' OR p.baseline_id IS NOT NULL)))
                ORDER BY p.updated_at DESC""",
                (actor.role=='admin',actor.id,actor.id,project_kind,project_kind,view))
            projects = [self._project(con,r['id'],actor,allow_material=True,allow_container=True) for r in rows]
            if view == 'legacy':
                return projects
            summaries = [self._project_summary(con, project) for project in projects]
            return [summary for summary in summaries
                    if workspace_filter == 'all' or summary['workspaces'][workspace_filter]['enabled']]

    def _project_summary(self, con, project):
        project_id = project['id']
        manual = con.execute('SELECT baseline_id,edit_version FROM manual_workspaces WHERE project_id=?', (project_id,)).fetchone()
        prd = con.execute("""SELECT w.document_title,w.draft_revision,
                (SELECT count(*) FROM prd_project_items i WHERE i.project_id=w.project_id) AS item_count,
                (SELECT count(*) FROM prd_deliveries d WHERE d.project_id=w.project_id AND d.state='succeeded') AS delivery_count
            FROM prd_projects w WHERE w.project_id=?""", (project_id,)).fetchone()
        return {**project, 'workspaces': {
            'manual': {'enabled': bool(manual), **(dict(manual) if manual else dict(baseline_id=None, edit_version=None))},
            'prd': {'enabled': bool(prd), **(dict(prd) if prd else
                                           dict(document_title='', draft_revision=None, item_count=0, delivery_count=0))},
        }}

    def _project_overview(self, con, actor, project):
        count = con.execute('SELECT count(*) FROM memberships WHERE project_id=?', (project['id'],)).fetchone()[0]
        return {**self._project_summary(con, project), 'member_count': count,
                'can_manage_members': actor.role == 'admin' and project['can_write'],
                'can_delete': project['can_write'] and (actor.role == 'admin' or project['owner'] == actor.id)}

    def project_overview(self, actor, project_id):
        with self.db.read(snapshot=True) as con:
            project = self._project(con, project_id, actor, allow_container=True)
            return self._project_overview(con, actor, project)

    def _editable_container(self, con, actor, project_id):
        project = self._project(con, project_id, actor, write=True, allow_container=True)
        if project['status'] == 'archived':
            raise FactoryError('PROJECT_ARCHIVED', 'Restore the project before editing')
        return project

    def update_project_metadata(self, actor, project_id, values):
        updates = {key: value.strip() for key, value in values.items() if value is not None}
        if updates.get('name') == '':
            raise FactoryError('INPUT_INVALID', 'Project name must contain 1-200 characters')
        check_secret(updates)
        with self.db.transaction() as con:
            project = self._editable_container(con, actor, project_id)
            if any(project[key] != value for key, value in updates.items()):
                fields = {key: updates.get(key, project[key]) for key in ('name', 'customer', 'platform_name')}
                config = project['config']
                if project['baseline_id']:
                    config = {**config, **fields}
                    if config.get('platform_settings'):
                        config['platform_settings'] = {**config['platform_settings'], 'platform_name': fields['platform_name']}
                con.execute("""UPDATE projects SET name=?,customer=?,platform_name=?,config=?,
                    edit_version=edit_version+1,updated_at=? WHERE id=?""",
                    (*fields.values(), encode(config), now(), project_id))
                self._sync_manual_workspace(con, project_id)
                audit(con, actor.id, project_id, 'project.metadata', project_id)
                project = self._project(con, project_id, actor, allow_container=True)
            return self._project_overview(con, actor, project)

    def create_container(self, actor, values):
        self.require_role(actor, 'admin', 'editor')
        values = {**values, **{key: values[key].strip() for key in ('name', 'customer', 'platform_name')}}
        check_secret(values)
        if not values['name'] or (values['enable_manual'] and not values['baseline_id']):
            raise FactoryError('INPUT_INVALID', 'A project name and, when enabling the manual workspace, a baseline are required')
        config = self._manual_config(actor, values) if values['enable_manual'] else {}
        if values['enable_manual']:
            config.update({key: values[key] for key in ('customer', 'platform_name')})
        project_id = identifier('prj')
        with self.db.transaction() as con:
            self._insert_project(con, actor, project_id, values, 'container', config)
            project = self._project(con, project_id, actor, allow_container=True)
            if values['enable_prd']:
                self._enable_prd_workspace(con, actor, project, values)
            return self._project_overview(con, actor, project)

    def enable_manual_workspace(self, actor, project_id, baseline_id):
        with self.db.read() as con:
            project = self._editable_container(con, actor, project_id)
            if project['baseline_id']:
                raise FactoryError('WORKSPACE_ALREADY_ENABLED', 'The manual workspace is already enabled')
        config = self._manual_config(actor, {'name': project['name'], 'baseline_id': baseline_id})
        with self.db.transaction() as con:
            project = self._editable_container(con, actor, project_id)
            if project['baseline_id']:
                raise FactoryError('WORKSPACE_ALREADY_ENABLED', 'The manual workspace is already enabled')
            self._check_baseline(con, baseline_id)
            config.update({key: project[key] for key in ('name', 'customer', 'platform_name')})
            con.execute("""UPDATE projects SET baseline_id=?,config=?,edit_version=edit_version+1,updated_at=? WHERE id=?""",
                        (baseline_id, encode(config), now(), project_id))
            self._sync_manual_workspace(con, project_id)
            audit(con, actor.id, project_id, 'project.workspace.manual.enable', baseline_id)
            project = self._project(con, project_id, actor, allow_container=True)
            return self._project_overview(con, actor, project)

    def _enable_prd_workspace(self, con, actor, project, values):
        from .prd_project import PrdProjectService
        project_id = project['id']
        if con.execute('SELECT 1 FROM prd_projects WHERE project_id=?', (project_id,)).fetchone():
            raise FactoryError('WORKSPACE_ALREADY_ENABLED', 'The PRD workspace is already enabled')
        prd = PrdProjectService(self)
        prd._ensure_workspace(con, actor, project, values['document_title'])
        if values['requirement_ids']:
            prd._adopt(
                con, actor, project, values['requirement_ids'], version_overrides=values.get('version_overrides'),
            )
        audit(con, actor.id, project_id, 'project.workspace.prd.enable', project_id)

    def enable_prd_workspace(self, actor, project_id, values):
        check_secret(values)
        with self.db.transaction() as con:
            project = self._editable_container(con, actor, project_id)
            self._enable_prd_workspace(con, actor, project, values)
            con.execute('UPDATE projects SET updated_at=? WHERE id=?', (now(), project_id))
            self._sync_manual_workspace(con, project_id)
            project = self._project(con, project_id, actor, allow_container=True)
            return self._project_overview(con, actor, project)

    @timed('save_service')
    def mutate(self, actor, project_id, expected, kind, value, receipt=None):
        check_secret(value)
        if kind=='operations' and value and all(op.get('op') in ('REMOVE','RESTORE') for op in value):
            from .chapter_status import save
            return save(self,actor,project_id,expected,value)
        with self.db.transaction() as con:
            project = self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing')
            if project['edit_version'] != expected:
                raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            config = project['config']
            if kind in ('operations','replacement'):
                if kind=='replacement':
                    config['replacement_undo']={'after_revision':expected+1,'operation_count':len(config['operations'])}
                config['operations'].extend(value)
                revived={op['doc_id'] for op in value if op['op'] in ('RESTORE','OVERRIDE')}
                config['excluded_document_ids']=[x for x in config.get('excluded_document_ids',[]) if x not in revived]
            elif kind=='undo_replacement':
                undo=config.get('replacement_undo')
                if not undo or undo['after_revision']!=expected: raise FactoryError('REPLACEMENT_STALE','Only the latest unchanged replacement batch can be undone')
                config['operations']=config['operations'][:undo['operation_count']];config['replacement_undo']=None
            elif kind=='route':
                from .routes import validate_slug
                slug=validate_slug(value['slug']);doc_id=value['doc_id']
                _,revision,_=self._merge(con,project)
                document=next((d for d in revision['documents'] if d['id']==doc_id),None)
                if not document: raise FactoryError('DOCUMENT_UNKNOWN','Choose an included article')
                if any(d['id']!=doc_id and (d['slug'].rstrip('/') or '/')==slug for d in revision['documents']): raise FactoryError('SLUG_CONFLICT','Article address already exists')
                aliases=config.setdefault('route_aliases',{})
                if slug in aliases and aliases[slug]!=doc_id: raise FactoryError('SLUG_CONFLICT','Address is reserved by a previous article route')
                aliases[document['slug'].rstrip('/') or '/']=doc_id
                config.setdefault('routes',{})[doc_id]=slug
            elif kind == 'title':
                _,revision,_=self._merge(con,project)
                document=next((d for d in revision['documents'] if d['id']==value['doc_id']),None)
                if not document or document.get('state')=='removed': raise FactoryError('DOCUMENT_UNKNOWN','Choose an included article')
                from .parser import serialize_doc, update_document_title
                original=serialize_doc(document)
                content=update_document_title(original,value['title'],value['sidebar_label'])
                if content==original: return self.project(actor,project_id)  # No effective change: no version bump.
                title_op={'op':'OVERRIDE','doc_id':value['doc_id'],'content':content}
                if value['sidebar_label'] is None: title_op['clear_meta']=['sidebar_label']
                config['operations'].append(title_op)
            elif kind == 'variables':
                if len(value)>100 or any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,63}', k) for k in value):
                    raise FactoryError('VARIABLE_INVALID','Variable keys must be identifiers; at most 100 are allowed')
                config['variables'] = value
            elif kind == 'modules': config['remove_modules'] = value
            elif kind == 'scope':
                config['remove_modules']=[]
                # Removing a chapter from delivery must not discard its edits.
                config['operations']=[op for op in config['operations'] if op['op']!='REMOVE']
                config['excluded_document_ids']=list(dict.fromkeys(value))
            elif kind == 'platform_settings':
                from .platform_settings import validate
                config['platform_settings']=validate(value)
                if 'platform_name' in config:
                    config['platform_name']=value['platform_name']
                con.execute('UPDATE projects SET platform_name=? WHERE id=?',(value['platform_name'],project_id))
                project['platform_name']=value['platform_name']
            elif kind == 'delivery':
                from datetime import date
                if value.get('release_date'):
                    try: date.fromisoformat(value['release_date'])
                    except ValueError: raise FactoryError('DELIVERY_INVALID','Invalid release date') from None
                if any(any(ord(c)<32 for c in text) for text in value.values()):
                    raise FactoryError('DELIVERY_INVALID','Delivery fields must be single-line text')
                config['delivery']=value
            elif kind == 'word_template':
                self.templates.selectable(value,con)
                from .word_templates import SELECTABLE
                if value.startswith('manual-') and value not in SELECTABLE:
                    raise FactoryError('WORD_TEMPLATE_ARCHIVED','This historical built-in template is no longer selectable')
                identity,_=self.templates.resolve(value,con)
                row=con.execute('SELECT active FROM word_template_versions WHERE id=?',(value,)).fetchone()
                if row and not row['active']:raise FactoryError('WORD_TEMPLATE_ARCHIVED','This template is unavailable for new selections')
                config['word_template']=identity
            if len(config['operations'])>5000: raise FactoryError('OPERATION_LIMIT','Project has reached the operation limit')
            project['config'] = config
            from .navigation import synchronize
            from .chapter_status import baseline_manifest
            if kind=='scope':
                from .navigation import load as load_navigation
                _,_,scope_navigation=load_navigation(self,project,baseline_manifest(con,project))
                config['navigation']=scope_navigation
                config['navigation_removals']=[]
            synchronize(self,project,baseline_manifest(con,project),value if kind=='operations' else ())
            self._merge(con,project)  # Reject unknown identities, collisions and invalid variables before commit.
            version = expected+1
            saved_at = now()
            con.execute('UPDATE projects SET config=?,edit_version=?,updated_at=? WHERE id=?', (encode(config),version,saved_at,project_id))
            self._sync_manual_workspace(con,project_id)
            if receipt:
                # Idempotency record committed atomically with the save itself.
                con.execute('INSERT OR REPLACE INTO save_mutations VALUES(?,?,?,?,?,?,?)',
                    (receipt['mutation_id'],actor.id,project_id,receipt['doc_id'],receipt['content_hash'],version,saved_at))
            if kind in ('operations','replacement'):
                for op in value:
                    con.execute('INSERT INTO overrides VALUES(?,?,?,?,?)', (identifier('ovr'),project_id,version,encode(op),saved_at))
            elif kind == 'title':
                con.execute('INSERT INTO overrides VALUES(?,?,?,?,?)', (identifier('ovr'),project_id,version,encode(title_op),saved_at))
            if kind == 'variables':
                con.execute('DELETE FROM variables WHERE project_id=?',(project_id,))
                con.executemany('INSERT INTO variables VALUES(?,?,?)',[(project_id,k,v) for k,v in value.items()])
            audit(con,actor.id,project_id,'project.'+kind,project_id)
        result=self.project(actor,project_id)
        if receipt:
            result['save_receipt']={'doc_id':receipt['doc_id'],'mutation_id':receipt['mutation_id'],'saved_at':saved_at}
        return result

    def edit_document(self, actor, project_id, expected, doc_id, content, mutation_id=None):
        """Article body save with optional idempotency: replaying the same request
        identifier with identical content returns the original outcome instead of
        producing a misleading revision conflict (response lost in transit)."""
        if mutation_id:
            with self.db.read() as con:
                row=con.execute('SELECT content_hash,saved_at FROM save_mutations WHERE actor=? AND project_id=? AND doc_id=? AND mutation_id=?',
                    (actor.id,project_id,doc_id,mutation_id)).fetchone()
            if row:
                if row['content_hash']!=digest(content.encode()):
                    raise FactoryError('MUTATION_CONFLICT','This save request was already used with different content')
                result=self.project(actor,project_id)
                result['save_receipt']={'doc_id':doc_id,'mutation_id':mutation_id,'saved_at':row['saved_at']}
                return result
        receipt={'mutation_id':mutation_id,'doc_id':doc_id,'content_hash':digest(content.encode())} if mutation_id else None
        return self.mutate(actor,project_id,expected,'operations',[{'op':'OVERRIDE','doc_id':doc_id,'content':content}],receipt=receipt)

    def replace_text(self,actor,project_id,expected,find,replacement,document_ids=None,match_ids=None,include_attributes=False,ignore_case=True):
        from .replacements import plan,operations
        check_secret({'find':find,'replacement':replacement})
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing')
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; preview again')
            baseline,files=read_snapshot(self.settings.storage,project['baseline_id'])
            draft,_=merge(baseline,files,project['config'],self._assets(con,project_id),render=False)
        report,changes=plan(draft['documents'],find,replacement,document_ids,include_attributes,ignore_case)
        if match_ids is None: return dict(report,edit_version=expected)
        return self.mutate(actor,project_id,expected,'replacement',operations(changes,match_ids,replacement))

    def grant(self, actor, project_id, target, access):
        self.require_role(actor,'admin')
        with self.db.read() as con:
            if not con.execute('SELECT 1 FROM users WHERE id=? AND active=1',(target,)).fetchone():raise FactoryError('ACTOR_UNKNOWN','Account not configured or disabled')
        with self.db.transaction() as con:
            self._project(con,project_id,actor,True,allow_material=True,allow_container=True)
            con.execute('INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(project_id,actor) DO UPDATE SET access=excluded.access', (project_id,target,access))
            audit(con,actor.id,project_id,'project.grant',target)
        return {'actor_id':target,'access':access}

    def tree(self, actor, project_id):
        from .chapter_status import baseline_manifest
        from .navigation import load,response
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor);raw=baseline_manifest(con,project)
        baseline,documents,nav=load(self,project,raw)
        enriched=response(project,documents,nav);lookup={d['id']:d for d in documents};groups={}
        roots={n['id']:n for n in nav['nodes']};presented={n['id']:n for n in enriched['nodes']}
        for n in enriched['nodes']:
            if n['kind']!='article':continue
            d=lookup[n['doc_id']];top=n
            while top['parent_id']:top=presented[top['parent_id']]
            root=roots[top['id']]
            module=(root.get('source_path','').split('/')[1] if root.get('source_path','').count('/') else lookup[root['doc_id']]['module'] if root['kind']=='article' else top['title'])
            groups.setdefault(module,[]).append({**{k:d[k] for k in ('id','title','slug','file','state')},'sidebar_label':d['meta'].get('sidebar_label')})
        return {'edit_version':project['edit_version'],'modules':[{'name':k,'documents':v} for k,v in groups.items()],'navigation':enriched['nodes']}

    def document(self, actor, project_id, doc_id):
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            from .chapter_status import baseline_manifest,resolve,verify_article
            raw=baseline_manifest(con,project)
        baseline,revision=resolve(self,project,raw)
        verify_article(self,baseline,doc_id)
        _,draft=resolve(self,project,raw,render=False)
        original=next((d for d in baseline['documents'] if d['id']==doc_id),None)
        final=next((d for d in revision['documents'] if d['id']==doc_id),None)
        editable=next((d for d in draft['documents'] if d['id']==doc_id),None)
        added=next((o for o in project['config']['operations'] if o.get('doc_id')==doc_id and o['op']=='ADD'),None)
        if original is None and final is None and added is None: raise FactoryError('NOT_FOUND','Document not found in project')
        # Most recent persisted content change for this article (OVERRIDE/ADD); other operations do not edit the body.
        last_saved_at=None
        with self.db.read(snapshot=True) as con:
            for row in con.execute('SELECT operation,created_at FROM overrides WHERE project_id=? ORDER BY edit_version DESC',(project_id,)):
                operation=json.loads(row['operation'])
                if operation.get('doc_id')==doc_id and operation.get('op') in ('OVERRIDE','ADD'):
                    last_saved_at=row['created_at'];break
        return dict(edit_version=project['edit_version'], baseline_content=serialize_doc(original) if original else None,
                    final_content=serialize_doc(final) if final else None, removed=final is None,
                    doc_id=doc_id, editing='markdown_source', preview_is_sanitized=False,
                    draft_content=serialize_doc(editable) if editable else None, last_saved_at=last_saved_at)

    def change_summary(self,actor,project_id):
        tree=self.tree(actor,project_id)
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            if project['edit_version']!=tree['edit_version']:
                raise FactoryError('REVISION_CONFLICT','Project changed during summary generation; retry')
            images=[dict(row) for row in con.execute('SELECT resource,asset_id FROM asset_overrides WHERE project_id=? ORDER BY resource',(project_id,))]
        documents=[dict(document,module=module['name']) for module in tree['modules'] for document in module['documents']]
        config=project['config']
        reordered=sorted({op['doc_id'] for op in config['operations'] if op['op']=='REORDER'})
        navigation_changes=[]
        if config.get('navigation'):
            from .navigation import load,present,derive
            from .chapter_status import baseline_manifest
            with self.db.read() as con:raw=baseline_manifest(con,project)
            baseline,all_docs,nav=load(self,project,raw)
            old={n['id']:n for n in present(derive(all_docs,baseline),all_docs)}
            for n in present(nav,all_docs):
                previous=old.get(n['id'])
                if n.get('doc_id') and (not previous or (previous['parent_id'],previous['position'])!=(n['parent_id'],n['position'])):
                    navigation_changes.append(dict(doc_id=n['doc_id'],title=n['title'],before_path=previous['path'] if previous else [],after_path=n['path']))
            reordered=sorted(set(reordered)|{n['doc_id'] for n in navigation_changes})
        return {'project_id':project_id,'edit_version':tree['edit_version'],'baseline_id':project['baseline_id'],
                'counts':{state:sum(d['state']==state for d in documents) for state in ('inherited','overridden','added','removed')},
                'chapters':[d for d in documents if d['state']!='inherited' or d['id'] in reordered],
                'navigation_changes':navigation_changes,'reordered_doc_ids':reordered,'excluded_modules':config['remove_modules'],
                'variable_keys':sorted(config['variables']),'image_replacements':images,'delivery':config.get('delivery',{})}

    def comparison(self,actor,project_id,doc_id,mode='draft'):
        from .comparison import compare
        document=self.document(actor,project_id,doc_id)
        return {**compare(document['baseline_content'],document['draft_content'] if mode=='draft' else document['final_content']),
                'edit_version':document['edit_version'],'mode':mode,'doc_id':doc_id}

    def quality_report(self,actor,project_id):
        result=self.validation(actor,project_id)
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            if project['edit_version']!=result['edit_version']:
                raise FactoryError('REVISION_CONFLICT','Project changed during report generation; retry')
            baseline,revision,_=self._merge(con,project)
            if revision['revision_id']!=result['content_revision_id']:
                raise FactoryError('REVISION_CONFLICT','Content changed during report generation; retry')
        by_file={d['file']:d for d in revision['documents']}
        issues=[]
        for scope,key in (('source','diagnostics'),('word','word_diagnostics')):
            for issue in result[key]:
                chapter=by_file.get(issue.get('file'),{})
                issues.append({**issue,'scope':scope,'doc_id':chapter.get('id'), 'title':chapter.get('title')})
        return {'schema_version':1,'project_id':project_id,'project_name':project['name'],
                'edit_version':result['edit_version'],'content_revision_id':result['content_revision_id'],
                'baseline_id':baseline['id'],'delivery':project['config'].get('delivery',{}),
                'summary':{level:sum(i['severity']==level for i in issues) for level in ('BLOCKER','WARNING','INFO')},'issues':issues,
                'can_export_zip':result['can_export_zip'],'can_export_docx':result['can_export_docx'],
                'build_validation':result['build_validation'],'visual_qa':result['visual_qa']}

    def rename_project(self,actor,project_id,expected,name):
        name=name.strip()
        if not name or len(name)>200:raise FactoryError('INPUT_INVALID','Project name must contain 1-200 characters')
        check_secret(name)
        with self.db.transaction() as con:
            project=self._project(con,project_id,actor,True,allow_material=True,allow_container=True)
            if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing')
            if project['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            if name!=project['name']:
                config={**project['config'],'name':name}
                con.execute('UPDATE projects SET name=?,config=?,edit_version=edit_version+1,updated_at=? WHERE id=?',(name,encode(config),now(),project_id))
                self._sync_manual_workspace(con,project_id)
                audit(con,actor.id,project_id,'project.rename',project_id)
        return self.project(actor,project_id)

    def archive(self,actor,project_id,expected,archived):
        with self.db.transaction() as con:
            project=self._project(con,project_id,actor,True,allow_material=True,allow_container=True)
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            con.execute('UPDATE projects SET status=?,edit_version=edit_version+1,updated_at=? WHERE id=?',('archived' if archived else 'draft',now(),project_id))
            self._sync_manual_workspace(con,project_id)
            audit(con,actor.id,project_id,'project.archive' if archived else 'project.unarchive',project_id)
        return self.project(actor,project_id)

    def image_usage(self,actor,project_id,expected=None):
        import copy
        from .image_usage import usage_report
        from .preview_cache import usage_cache
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            if expected is not None and project['edit_version']!=expected:
                raise FactoryError('REVISION_CONFLICT','Project changed; refresh image references')
            raw=con.execute('SELECT manifest FROM baselines WHERE id=?',(project['baseline_id'],)).fetchone()['manifest']
        # Registered metadata is authoritative for this read-only index. File
        # integrity remains enforced when reading images, writing and exporting.
        key=(str(self.settings.storage),project_id,project['edit_version'],digest(raw.encode()))
        return copy.deepcopy(usage_cache.get_or_create(key,lambda:usage_report(json.loads(raw),project['config'],project['edit_version']),lambda value:len(canonical(value))))

    def image_reference(self,actor,project_id,image_id,doc_id,expected):
        from urllib.parse import quote
        import posixpath
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Project archived')
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload images')
            _,revision,_=self._merge(con,project)
            document=next((d for d in revision['documents'] if d['id']==doc_id),None)
            record=next((a for a in self._asset_catalog(con,project) if a['id']==image_id),None)
            if not document or not record: raise FactoryError('NOT_FOUND','Image or article unavailable')
            resource=record['resource']
            url='/'+resource[7:] if resource.startswith('static/') else posixpath.relpath(resource,posixpath.dirname(document['file']))
            return dict(asset_id=record['override_id'] or record['id'],resource=resource,url=quote(url,safe='/@-_.~'),checksum=record['checksum'],edit_version=expected)

    def cleanup_images(self,actor,project_id,expected,resources=None):
        from .image_cleanup import cleanup_plan
        # A write transaction makes preview validation and removal indivisible.
        with self.db.transaction() as con:
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Project archived')
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; preview cleanup again')
            baseline,files=read_snapshot(self.settings.storage,project['baseline_id'])
            records={r['resource']:dict(r) for r in con.execute('SELECT a.resource,length(a.blob) AS bytes FROM assets a JOIN asset_overrides o ON a.id=o.asset_id WHERE o.project_id=?',(project_id,))}
            report=cleanup_plan(baseline,files,project['config'],records)
            if resources is None: return dict(report,edit_version=expected)
            chosen=set(resources)
            if not chosen or chosen-{r['resource'] for r in report['candidates']}:
                raise FactoryError('IMAGE_CLEANUP_BLOCKED','Only unused registered project images can be removed')
            config=project['config'];config['project_assets']=[r for r in config.get('project_assets',[]) if r not in chosen]
            for resource in chosen: con.execute('DELETE FROM asset_overrides WHERE project_id=? AND resource=?',(project_id,resource))
            project['config']=config;self._merge(con,project)
            con.execute('UPDATE projects SET config=?,edit_version=edit_version+1,updated_at=? WHERE id=?',(encode(config),now(),project_id))
            self._sync_manual_workspace(con,project_id)
            audit(con,actor.id,project_id,'images.cleanup',project_id)
        return dict(removed_count=len(chosen),history_preserved=True,physical_bytes_reclaimed=0,edit_version=expected+1)

    def asset_catalog(self,actor,project_id):
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            return self._asset_catalog(con,project)

    def _asset_catalog(self,con,project):
        baseline=json.loads(con.execute('SELECT manifest FROM baselines WHERE id=?',(project['baseline_id'],)).fetchone()['manifest'])
        overrides={r['resource']:dict(r) for r in con.execute('SELECT a.id,a.resource,a.checksum FROM asset_overrides o JOIN assets a ON a.id=o.asset_id WHERE o.project_id=?',(project['id'],))}
        catalog=[dict(id='image_'+digest((project['baseline_id']+'|'+resource).encode())[:32],resource=resource,
                     checksum=overrides.get(resource,{}).get('checksum',checksum),standard_checksum=checksum,
                     override_id=overrides.get(resource,{}).get('id'),is_project_asset=False)
                for resource,checksum in baseline['files'].items() if resource.lower().endswith(('.png','.jpg','.jpeg','.gif','.webp'))]
        for resource in project['config'].get('project_assets',[]):
            record=overrides.get(resource)
            if not record: raise FactoryError('ASSET_CHANGED','Project image is missing')
            catalog.append(dict(id='image_'+digest((project['baseline_id']+'|'+resource).encode())[:32],resource=resource,
                                checksum=record['checksum'],standard_checksum=None,override_id=record['id'],is_project_asset=True))
        paths={a['resource']:a['id'] for a in catalog}
        for asset in catalog:
            candidate=re.sub(r'_thumb(?=\.[^.]+$)','',asset['resource'],flags=re.I)
            asset['original_candidate_id']=paths.get(candidate) if candidate!=asset['resource'] else None
        return catalog

    def asset_content(self,actor,project_id,image_id,standard=False,full=False):
        return self.asset_preview(actor,project_id,image_id,standard,full)[0]

    @timed('preview_service')
    def asset_preview(self,actor,project_id,image_id,standard=False,full=False,thumbnail=False,if_none_match=None,compact=False):
        from .preview_cache import image_cache
        from PIL import Image,__version__ as pillow_version
        if full and thumbnail:raise FactoryError('INPUT_INVALID','Choose thumbnail or full preview')
        with stage('image_read'), self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            record=next((r for r in self._asset_catalog(con,project) if r['id']==image_id),None)
            if not record: raise FactoryError('NOT_FOUND','Image not found')
            if standard and record['is_project_asset']: raise FactoryError('NOT_FOUND','Project image has no standard version')
            expected=record['standard_checksum'] if standard else record['checksum']
            if not standard and record['override_id']:
                row=con.execute('SELECT blob FROM assets WHERE id=? AND project_id=?',(record['override_id'],project_id)).fetchone()
                if not row: raise FactoryError('ASSET_CHANGED','Project image is missing')
                data=row['blob']
                if digest(data)!=expected:raise FactoryError('ASSET_CHANGED','Image checksum mismatch')
            else:
                data=read_snapshot_file(self.settings.storage,project['baseline_id'],record['resource'],expected)
        variant='full-compact' if full and compact else 'full' if full else 'thumbnail' if thumbnail else 'compact' if compact else 'preview'
        etag='"'+digest((expected+'|preview-v3|'+pillow_version+'|'+variant).encode())+'"'
        mime='image/webp' if thumbnail or compact else 'image/png'
        # Authorize and validate the current source before either cache or 304.
        if if_none_match and any(tag.strip().removeprefix('W/')==etag or tag.strip()=='*' for tag in if_none_match.split(',')):
            return None,mime,etag
        @timed('preview_encode')
        def render():
            inspect_image(data)
            try:
                with Image.open(io.BytesIO(data)) as image:
                    if thumbnail:image.thumbnail((480,480),Image.Resampling.LANCZOS)
                    elif not full:image.thumbnail((1600,1600))
                    output=io.BytesIO()
                    with image.convert('RGBA') as raster:
                        if thumbnail or compact:raster.save(output,format='WEBP',lossless=True,method=2,exact=True)
                        else:raster.save(output,format='PNG')
                    return output.getvalue()
            except Exception:raise FactoryError('ASSET_INVALID','Image preview could not be generated') from None
        with stage('preview_cache'):
            payload=image_cache.get_or_create((str(self.settings.storage),etag),render,len)
        return payload,mime,etag

    def validation(self, actor, project_id):
        from .reference_risks import risks,confirmation_token
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor)
            _,revision,_=self._merge(con,project)
        common=revision['diagnostics']
        word=[]
        if not self.settings.node or not self.settings.node_packages:
            word.append(diagnostic('CONVERTER_RUNTIME','Word runtime is not configured','BLOCKER'))
        else:
            deadline=time.monotonic()+self.settings.export_timeout_seconds
            for d in revision['documents']:
                try:
                    remaining=deadline-time.monotonic()
                    if remaining<=0:
                        word.append(diagnostic('VALIDATION_TIMEOUT','Word preflight exceeded its time budget','BLOCKER',d['file']))
                        break
                    converted=to_html(d['body'],self.settings.node,self.settings.node_packages,Path(__file__).with_name('markdown.cjs'),timeout=min(30,remaining))
                    word.extend(dict(x,file=d['file'],doc_id=d['id']) for x in converted['diagnostics'])
                    from lxml import html
                    from .word_tables import table_plan
                    tree=html.fragment_fromstring(converted['html'] or '<p></p>',create_parent='div')
                    for table in tree.xpath('.//table'): table_plan(table)
                except FactoryError as exc:
                    word.append(diagnostic(exc.code,str(exc),'BLOCKER',d['file']))
        return dict(edit_version=project['edit_version'],content_revision_id=revision['revision_id'],
                    reference_risks=risks(revision),reference_confirmation=confirmation_token(revision),
                    diagnostics=common,word_diagnostics=word,
                    can_export_zip=not any(d['severity']=='BLOCKER' for d in common),
                    can_export_docx=not any(d['severity']=='BLOCKER' for d in common+word),
                    build_validation='not_run_no_sandbox',visual_qa='not_run')

    @timed('upload_service')
    def upload_project_image(self,actor,project_id,expected,encoded):
        with self.db.read(snapshot=True) as con: self._project(con,project_id,actor,True)
        with self.capacity.reserve(4*len(encoded)+1024**2):
            try:
                with stage('image_decode'):data=base64.b64decode(encoded,validate=True)
            except ValueError: raise FactoryError('ASSET_INVALID','Invalid base64 image') from None
            image=inspect_image(data,max_bytes=10*1024**2)
            extension={'PNG':'png','JPEG':'jpg','GIF':'gif','WEBP':'webp'}.get(image['format'])
            if extension is None: raise FactoryError('ASSET_INVALID','Use PNG, JPEG, GIF or WebP')
            checksum=digest(data)
            asset_id=identifier('asset')
            resource=f'static/img/projects/{project_id}/{asset_id}.{extension}'
            with self.db.transaction() as con:
                project=self._project(con,project_id,actor,True)
                if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing images')
                if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload before uploading')
                config=project['config']
                config.setdefault('project_assets',[]).append(resource)
                # A generated project-local resource is independent of document merging.
                # Full baseline integrity remains checked during validation/export.
                con.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?)',(asset_id,project_id,resource,checksum,image['mime'],data,now()))
                con.execute('INSERT INTO asset_overrides VALUES(?,?,?)',(project_id,resource,asset_id))
                con.execute('UPDATE projects SET config=?,edit_version=edit_version+1,updated_at=? WHERE id=?',(encode(config),now(),project_id))
                self._sync_manual_workspace(con,project_id)
                audit(con,actor.id,project_id,'asset.upload',asset_id)
            return dict(asset_id=asset_id,resource=resource,url='/'+resource[len('static/'):],
                        checksum=checksum,edit_version=expected+1)

    def upload_asset(self, actor, project_id, expected, resource, encoded):
        with self.db.read(snapshot=True) as con: self._project(con,project_id,actor,True)
        with self.capacity.reserve(4*len(encoded)+1024**2):
            return self._upload_asset(actor,project_id,expected,resource,encoded)

    def _upload_asset(self, actor, project_id, expected, resource, encoded):
        with self.db.read(snapshot=True) as con:
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing images')
        resource=safe_relative(resource)
        try:
                with stage('image_decode'):data=base64.b64decode(encoded,validate=True)
        except ValueError: raise FactoryError('ASSET_INVALID','Invalid base64 image') from None
        if len(data)>10*1024*1024: raise FactoryError('ASSET_LIMIT','Images must not exceed 10 MiB')
        mime=inspect_image(data,max_bytes=10*1024**2)['mime']
        with self.db.transaction() as con:
            project=self._project(con,project_id,actor,True)
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing images')
            baseline,files=read_snapshot(self.settings.storage,project['baseline_id'])
            replacements=self._assets(con,project_id); replacements[resource]=data
            merge(baseline,files,project['config'],replacements)
            asset_id=identifier('asset')
            con.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?)',(asset_id,project_id,resource,digest(data),mime,data,now()))
            con.execute('INSERT INTO asset_overrides VALUES(?,?,?) ON CONFLICT(project_id,resource) DO UPDATE SET asset_id=excluded.asset_id',(project_id,resource,asset_id))
            con.execute('UPDATE projects SET edit_version=edit_version+1,updated_at=? WHERE id=?',(now(),project_id))
            self._sync_manual_workspace(con,project_id)
            audit(con,actor.id,project_id,'asset.replace',asset_id)
        return dict(asset_id=asset_id,resource=resource,checksum=digest(data),edit_version=expected+1)

    def assets(self,actor,project_id):
        with self.db.read(snapshot=True) as con:
            self._project(con,project_id,actor)
            return [dict(r) for r in con.execute('SELECT a.id,a.resource,a.checksum,a.mime_type FROM asset_overrides o JOIN assets a ON a.id=o.asset_id WHERE o.project_id=?',(project_id,))]

    def restore_asset(self,actor,project_id,expected,asset_id):
        with self.db.transaction() as con:
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing images')
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            row=con.execute('SELECT resource FROM asset_overrides WHERE project_id=? AND asset_id=?',(project_id,asset_id)).fetchone()
            if row and row['resource'] in project['config'].get('project_assets',[]):
                raise FactoryError('ASSET_NO_STANDARD','Project image has no standard version to restore')
            changed=con.execute('DELETE FROM asset_overrides WHERE project_id=? AND asset_id=?',(project_id,asset_id)).rowcount
            if not changed: raise FactoryError('NOT_FOUND','Current asset override not found')
            con.execute('UPDATE projects SET edit_version=edit_version+1,updated_at=? WHERE id=?',(now(),project_id))
            self._sync_manual_workspace(con,project_id)
            audit(con,actor.id,project_id,'asset.restore',asset_id)
        return {'edit_version':expected+1,'restored':True}

    def enqueue(self, actor, project_id, expected, outputs,reference_confirmation=None):
        with self.db.read(snapshot=True) as con: self._project(con,project_id,actor,True)
        with self.capacity.reserve(1024**3+64*1024**2):
            return self._enqueue(actor,project_id,expected,outputs,reference_confirmation)

    def _enqueue(self, actor, project_id, expected, outputs,reference_confirmation=None):
        with self.db.transaction() as con:
            self._queue_available(con)
            project=self._project(con,project_id,actor,True)
            if project['status']=='archived': raise FactoryError('PROJECT_ARCHIVED','Restore the project before exporting')
            if project['edit_version']!=expected: raise FactoryError('REVISION_CONFLICT','Project changed; reload before exporting')
            _,revision,files=self._merge(con,project)
            if any(d['severity']=='BLOCKER' for d in revision['diagnostics']): raise FactoryError('VALIDATION_BLOCKED','Resolve blocking project diagnostics')
            from .reference_risks import risks,confirmation_token
            if risks(revision):
                if reference_confirmation!=confirmation_token(revision):
                    raise FactoryError('REFERENCE_CONFIRMATION_REQUIRED','Chapter reference risks require a fresh preview and explicit confirmation')
                revision['reference_risk_acceptance']=dict(actor=actor.id,accepted_at=now(),edit_version=expected,
                    confirmation=reference_confirmation,issues=risks(revision))
                revision['revision_id']='rev_'+digest(canonical({k:v for k,v in revision.items() if k!='revision_id'}))[:32]
            snapshot_id=identifier('snapshot')
            directory=self.settings.storage/'revisions'; directory.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=directory,prefix='freeze-') as tmp:
                stage=Path(tmp)/'snapshot'; stage.mkdir()
                atomic_json(stage/'revision.json',revision)
                if revision.get('word_template',{}).get('id','').startswith('wt_'):
                    identity,template_data=self.templates.resolve(revision['word_template']['id'],con)
                    if identity!=revision['word_template']:raise FactoryError('WORD_TEMPLATE_CHANGED','Selected template changed')
                    (stage/'word-template.docx').write_bytes(template_data)
                with zipfile.ZipFile(stage/'files.zip','w',zipfile.ZIP_DEFLATED) as z:
                    for key,data in sorted(files.items()): z.writestr(key,data)
                publish_directory(stage,directory/snapshot_id)
            self.capacity.check()
            con.execute('INSERT INTO revisions VALUES(?,?,?,?,?,?,?)', (snapshot_id,project_id,expected,revision['revision_id'],encode(revision),encode(project['config']),now()))
            job_id=self._insert_job(con,project_id,snapshot_id,outputs)
            audit(con,actor.id,project_id,'export.enqueue',job_id)
        return self.job(actor,job_id)

    def _queue_available(self,con):
        if con.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running')").fetchone()[0]>=self.settings.max_pending_jobs:
            raise FactoryError('JOB_QUEUE_FULL','Export queue has reached its configured capacity')

    def _insert_job(self,con,project_id,snapshot_id,outputs,parent=None):
        self._queue_available(con)
        job_id=identifier('job')
        outputs=list(dict.fromkeys(outputs))
        con.execute('INSERT INTO jobs(id,project_id,revision_id,outputs,state,parent_id,created_at) VALUES(?,?,?,?,?,?,?)',
                    (job_id,project_id,snapshot_id,encode(outputs),'queued',parent,now()))
        con.executemany('INSERT INTO artifacts(job_id,kind,state) VALUES(?,?,?)',[(job_id,k,'queued') for k in outputs])
        return job_id

    def _job(self,con,actor,job_id,write=False):
        row=con.execute('SELECT * FROM jobs WHERE id=?',(job_id,)).fetchone()
        if not row: raise FactoryError('NOT_FOUND','Export job not found')
        self._project(con,row['project_id'],actor,write,allow_material=True)
        result=decode(row,'outputs','result','error')
        result.pop('claim',None); result.pop('lease_until',None)
        result['artifacts']=[{k:v for k,v in decode(a,'error').items() if k!='file'} for a in con.execute('SELECT * FROM artifacts WHERE job_id=?',(job_id,))]
        return result

    def job(self,actor,job_id):
        with self.db.read(snapshot=True) as con: return self._job(con,actor,job_id)

    def history(self,actor,project_id):
        with self.db.read(snapshot=True) as con:
            self._project(con,project_id,actor)
            return [self._job(con,actor,r['id']) for r in con.execute('SELECT id FROM jobs WHERE project_id=? ORDER BY created_at DESC',(project_id,))]

    def revisions(self,actor,project_id):
        with self.db.read(snapshot=True) as con:
            self._project(con,project_id,actor)
            result=[]
            for row in con.execute('SELECT id,edit_version,content_revision_id,created_at,manifest FROM revisions WHERE project_id=? ORDER BY created_at DESC,id DESC',(project_id,)):
                item=dict(row); manifest=json.loads(item.pop('manifest'))
                item['delivery']=manifest.get('delivery',{})
                item['baseline_id']=manifest['baseline_id']
                item['word_template']=manifest.get('word_template')
                item['jobs']=[dict(job) for job in con.execute('SELECT id,state,created_at FROM jobs WHERE revision_id=? ORDER BY created_at DESC',(item['id'],))]
                result.append(item)
            return result

    def retry(self,actor,job_id,outputs=None):
        with self.db.transaction() as con:
            old=self._job(con,actor,job_id,True)
            if old['state']=='deleted':raise FactoryError('ARTIFACT_DELETED','Delivery batch was deleted')
            if old['state'] in ('queued','running'): raise FactoryError('JOB_BUSY','Job is still in progress')
            failed=[a['kind'] for a in old['artifacts'] if a['state']=='failed']
            requested=outputs or failed
            if not requested or set(requested)-set(failed): raise FactoryError('RETRY_INVALID','Only failed artifacts can be retried')
            new_id=self._insert_job(con,old['project_id'],old['revision_id'],requested,job_id)
            audit(con,actor.id,old['project_id'],'export.retry',new_id)
        return self.job(actor,new_id)

    def compare_revisions(self,actor,project_id,before,after):
        if any(not re.fullmatch(r'snapshot_[0-9a-f]{32}',value) for value in (before,after)):
            raise FactoryError('INVALID_ID','Invalid snapshot identifier')
        manifests=[]
        with self.db.read(snapshot=True) as con:
            self._project(con,project_id,actor)
            for identifier_value in (before,after):
                row=con.execute('SELECT manifest FROM revisions WHERE id=? AND project_id=?',(identifier_value,project_id)).fetchone()
                if not row: raise FactoryError('NOT_FOUND','Snapshot not found in this project')
                manifests.append(json.loads(row['manifest']))
        left,right=manifests
        old={d['id']:d for d in left['documents']};new={d['id']:d for d in right['documents']}
        chapters=[]
        for doc_id in sorted(old.keys()|new.keys()):
            a,b=old.get(doc_id),new.get(doc_id)
            state='added' if a is None else 'removed' if b is None else 'modified' if a['sha256']!=b['sha256'] else 'unchanged'
            moved=bool(a and b and a['order']!=b['order'])
            if state!='unchanged' or moved:
                item=b or a
                chapters.append({'id':doc_id,'title':item['title'],'file':item['file'],'state':state,'order_changed':moved})
        image_keys={key for key in left['files'].keys()|right['files'].keys() if key.lower().endswith(('.png','.jpg','.jpeg','.gif','.webp','.bmp','.tif','.tiff'))}
        return {'project_id':project_id,'before':before,'after':after,'chapters':chapters,
                'images':[{'resource':key,'before_sha256':left['files'].get(key),'after_sha256':right['files'].get(key)} for key in sorted(image_keys) if left['files'].get(key)!=right['files'].get(key)],
                'delivery':{'before':left.get('delivery',{}),'after':right.get('delivery',{})},
                'template_changed':left.get('word_template')!=right.get('word_template'),
                'baseline_changed':left['baseline_id']!=right['baseline_id']}

    def artifact(self,actor,job_id,kind):
        with self.db.read(snapshot=True) as con:
            job=self._job(con,actor,job_id)
            if job['state']=='deleted':raise FactoryError('ARTIFACT_DELETED','Delivery batch was deleted')
            row=con.execute('SELECT * FROM artifacts WHERE job_id=? AND kind=?',(job_id,kind)).fetchone()
        if row and row['state']=='expired': raise FactoryError('ARTIFACT_EXPIRED','Artifact expired under administrator retention policy')
        if not row or row['state']!='succeeded': raise FactoryError('ARTIFACT_NOT_READY','Artifact is not available')
        relative=safe_relative(row['file'])
        path=self.settings.storage/relative
        if not path.is_file() or path.is_symlink() or digest(path.read_bytes())!=row['checksum']:
            raise FactoryError('ARTIFACT_CHANGED','Artifact checksum mismatch')
        return path

    def frozen_quality_report(self,actor,job_id):
        with self.db.read(snapshot=True) as con: job=self._job(con,actor,job_id)
        if job['state']=='deleted':raise FactoryError('ARTIFACT_DELETED','Delivery batch was deleted')
        if job['state'] in ('queued','running'): raise FactoryError('ARTIFACT_NOT_READY','Export is still running')
        result=job.get('result') or {}
        if not result.get('quality_report_sha256'): raise FactoryError('NOT_FOUND','This batch has no frozen report')
        batch=result.get('id','')
        if not re.fullmatch(r'job_[0-9a-f]{32}',batch): raise FactoryError('INVALID_ID','Invalid batch id')
        path=self.settings.storage/'exports'/batch/'quality-report.json'
        if not path.exists(): raise FactoryError('ARTIFACT_EXPIRED','Frozen report is no longer retained')
        if path.is_symlink() or digest(path.read_bytes())!=result['quality_report_sha256']:
            raise FactoryError('ARTIFACT_CHANGED','Frozen report checksum mismatch')
        return path

