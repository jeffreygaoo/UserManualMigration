"""Independent content provider; no baseline, Overlay or website materialization."""
from .database import audit, identifier, now
from .errors import FactoryError
from .service import check_secret, encode
from .settings import Principal


def template_identity(service,con,tid):
    service.templates.selectable(tid,con)
    if tid.startswith("wt_"):
        row=con.execute("SELECT active FROM word_template_versions WHERE id=?",(tid,)).fetchone()
        if not row or not row["active"]:raise FactoryError("WORD_TEMPLATE_ARCHIVED","Choose an active template")
    return service.templates.resolve(tid,con)[0]


class MaterialProjects:
    def __init__(self, service):
        self.service, self.db = service, service.db

    def project(self, con, actor, pid, write=False):
        if write:
            row=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(actor.id,)).fetchone()
            if not row or not row['active'] or row['deleted_at']:raise FactoryError('FORBIDDEN','Account is no longer active')
            actor=Principal(actor.id,row['role'])
        project = self.service._project(con, pid, actor, write, allow_material=True)
        if project['project_kind'] != 'material':
            raise FactoryError('PROJECT_KIND_UNSUPPORTED', 'Choose a material writing project')
        return project

    def create(self, actor, values):
        self.service.require_role(actor, 'admin', 'editor')
        check_secret(values)
        from .word_templates import current_template
        pid, stamp = identifier('prj'), now()
        config = dict(name=values['name'], baseline_id=None, remove_modules=[],
                      excluded_document_ids=[], variables={}, operations=[],
                      word_template=current_template(), manual_title=(values.get('manual_title') or '').strip() or values['name'], audience=values['audience'], purpose=values['purpose'])
        with self.db.transaction() as con:
            user=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(actor.id,)).fetchone()
            if not user or not user['active'] or user['deleted_at'] or user['role'] not in ('admin','editor'):raise FactoryError('FORBIDDEN','Account cannot create projects')
            if values.get('word_template_id'):config['word_template']=template_identity(self.service,con,values['word_template_id'])
            con.execute('INSERT INTO projects(id,owner,baseline_id,name,customer,platform_name,config,created_at,updated_at,project_kind) VALUES(?,?,NULL,?,?,?,?,?,?,?)',
                        (pid, actor.id, values['name'], values['customer'], values['platform_name'], encode(config), stamp, stamp, 'material'))
            audit(con, actor.id, pid, 'material_project.create', pid)
            return self.project(con, actor, pid)

    def content(self, actor, pid):
        with self.db.read(snapshot=True) as con:
            project = self.project(con, actor, pid)
            chapters = [dict(r) for r in con.execute('SELECT id,parent_id,title,node_kind,position,content,revision FROM material_chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id', (pid,))]
            return dict(project_id=pid, edit_version=project['edit_version'], chapters=chapters, outputs=['docx'])

    def save(self, actor, pid, expected, chapters):
        if len(chapters)>1000 or sum(len(c['content']) for c in chapters)>10*1024**2:raise FactoryError('MATERIAL_CONTENT_LIMIT','Project content exceeds limit')
        check_secret(chapters)
        index = {c['id']: c for c in chapters}
        if len(index) != len(chapters):
            raise FactoryError('INPUT_INVALID', 'Duplicate chapter IDs')
        for c in chapters:
            if c['node_kind']=='group' and c['content']:
                raise FactoryError('INPUT_INVALID', 'Group nodes cannot contain article text')
            seen, current = set(), c
            while current['parent_id'] is not None:
                if current['id'] in seen or len(seen)>=8:
                    raise FactoryError('INPUT_INVALID', 'Cyclic or excessively deep chapter hierarchy')
                seen.add(current['id'])
                current = index.get(current['parent_id'])
                if current is None:
                    raise FactoryError('INPUT_INVALID', 'Parent must belong to this content tree')
        with self.db.transaction() as con:
            project = self.project(con, actor, pid, True)
            if project['status']=='archived':
                raise FactoryError('PROJECT_ARCHIVED', 'Restore the project before editing')
            if project['edit_version'] != expected:
                raise FactoryError('REVISION_CONFLICT', 'Project changed; reload before saving')
            stamp = now()
            for c in chapters:
                existing = con.execute('SELECT project_id FROM material_chapters WHERE id=?', (c['id'],)).fetchone()
                if existing and existing['project_id']!=pid:
                    raise FactoryError('INPUT_INVALID', 'Chapter ID is unavailable')
            # Defer self-references so children can precede their parents in input.
            con.execute('PRAGMA defer_foreign_keys=ON')
            con.execute('UPDATE material_chapters SET deleted_at=? WHERE project_id=? AND deleted_at IS NULL', (stamp,pid))
            for c in chapters:
                con.execute('''INSERT INTO material_chapters(id,project_id,parent_id,title,node_kind,position,content,created_at,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,title=excluded.title,
                    node_kind=excluded.node_kind,position=excluded.position,content=excluded.content,
                    revision=material_chapters.revision+1,deleted_at=NULL,updated_at=excluded.updated_at''',
                    (c['id'],pid,c['parent_id'],c['title'],c['node_kind'],c['position'],c['content'],stamp,stamp))
            con.execute('UPDATE projects SET edit_version=edit_version+1,updated_at=? WHERE id=? AND edit_version=?', (stamp,pid,expected))
            audit(con, actor.id, pid, 'material_project.content.save', pid)
            return self.project(con, actor, pid)
