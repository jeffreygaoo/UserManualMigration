"""Fixed material editions and independent project images for the writing workspace."""
import base64
import hashlib

from .database import audit, identifier, now
from .errors import FactoryError
from .images import inspect_image
from .material_library import MaterialLibrary
from .material_projects import MaterialProjects
from .service import check_secret, encode


class MaterialWorkspace:
    def __init__(self,service):
        self.service,self.db=service,service.db
        self.projects=MaterialProjects(service)
        self.library=MaterialLibrary(service)

    def writable(self,con,actor,pid,expected):
        project=self.projects.project(con,actor,pid,True)
        if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Restore project before editing')
        if project['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','Project changed; local content has not been overwritten')
        return project

    def bump(self,con,actor,pid,expected,action,reference):
        con.execute('UPDATE projects SET edit_version=edit_version+1,updated_at=? WHERE id=? AND edit_version=?',(now(),pid,expected))
        audit(con,actor.id,pid,action,reference)

    def read(self,actor,pid,include_content=True):
        with self.db.read(snapshot=True) as con:
            project=self.projects.project(con,actor,pid)
            rows=[dict(r) for r in con.execute('SELECT id,parent_id,title,node_kind,position,content FROM material_chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id',(pid,))] if include_content else None
            bindings=[dict(r) for r in con.execute("""SELECT pm.version_id,pm.parse_job_id,m.id AS material_id,m.name,m.deleted_at,v.version,v.filename,j.state,j.parser_version FROM project_materials pm JOIN material_versions v ON v.id=pm.version_id JOIN materials m ON m.id=v.material_id LEFT JOIN material_parse_jobs j ON j.id=pm.parse_job_id WHERE pm.project_id=? ORDER BY pm.created_at,pm.version_id""",(pid,))]
            assets=[dict(id=r['id'],resource=r['resource'],url='/'+r['resource'].removeprefix('static/'),checksum=r['checksum'],mime=r['mime_type']) for r in con.execute('SELECT id,resource,checksum,mime_type FROM assets WHERE project_id=? ORDER BY created_at,id',(pid,))]
            return dict(project=project,chapters=rows,bindings=bindings,assets=assets,removed_count=con.execute('SELECT COUNT(*) FROM material_chapters WHERE project_id=? AND deleted_at IS NOT NULL',(pid,)).fetchone()[0])

    def settings(self,actor,pid,values):
        check_secret(values)
        with self.db.transaction() as con:
            project=self.writable(con,actor,pid,values['expected_revision'])
            from .material_projects import template_identity
            template=project['config']['word_template']
            if values['word_template_id']!=template['id']:template=template_identity(self.service,con,values['word_template_id'])
            config={**project['config'],**{k:values[k] for k in ('manual_title','audience','purpose')},'word_template':template}
            con.execute('UPDATE projects SET config=? WHERE id=?',(encode(config),pid))
            self.bump(con,actor,pid,values['expected_revision'],'material_project.settings',pid)
            return self.projects.project(con,actor,pid)

    def bindings(self,actor,pid):
        with self.db.read(snapshot=True) as con:
            project=self.projects.project(con,actor,pid)
            rows=con.execute('''SELECT pm.version_id,pm.parse_job_id,m.id AS material_id,m.name,m.deleted_at,v.version,v.filename,
                j.state,j.parser_version FROM project_materials pm JOIN material_versions v ON v.id=pm.version_id
                JOIN materials m ON m.id=v.material_id LEFT JOIN material_parse_jobs j ON j.id=pm.parse_job_id
                WHERE pm.project_id=? ORDER BY pm.created_at,pm.version_id''',(pid,)).fetchall()
            return dict(edit_version=project['edit_version'],items=[dict(r) for r in rows])

    def bind(self,actor,pid,expected,vid,jid):
        with self.db.transaction() as con:
            self.writable(con,actor,pid,expected)
            version=self.library.version(con,actor,vid)
            material=self.library.material(con,actor,version['material_id'])
            if material['project_id']!=pid:raise FactoryError('MATERIAL_COPY_REQUIRED','Copy personal material into this project before linking')
            job=con.execute("SELECT id FROM material_parse_jobs WHERE id=? AND version_id=? AND state IN ('succeeded','partial')",(jid,vid)).fetchone()
            if not job:raise FactoryError('MATERIAL_NOT_READY','Choose a completed parse snapshot')
            con.execute('DELETE FROM project_materials WHERE project_id=? AND version_id IN (SELECT id FROM material_versions WHERE material_id=?)',(pid,material['id']))
            con.execute('INSERT INTO project_materials VALUES(?,?,?,?,?)',(pid,vid,jid,actor.id,now()))
            self.bump(con,actor,pid,expected,'material_project.bind',vid)
            return self.projects.project(con,actor,pid)

    def unbind(self,actor,pid,expected,vid):
        with self.db.transaction() as con:
            self.writable(con,actor,pid,expected)
            if not con.execute('SELECT 1 FROM project_materials WHERE project_id=? AND version_id=?',(pid,vid)).fetchone():raise FactoryError('NOT_FOUND','Project material binding not found')
            con.execute('DELETE FROM project_materials WHERE project_id=? AND version_id=?',(pid,vid))
            self.bump(con,actor,pid,expected,'material_project.unbind',vid)
            return self.projects.project(con,actor,pid)

    def assets(self,actor,pid):
        with self.db.read() as con:
            self.projects.project(con,actor,pid)
            return [dict(id=r['id'],resource=r['resource'],url='/'+r['resource'].removeprefix('static/'),checksum=r['checksum'],mime=r['mime_type']) for r in con.execute('SELECT id,resource,checksum,mime_type FROM assets WHERE project_id=? ORDER BY created_at,id',(pid,))]

    def asset(self,actor,pid,aid):
        with self.db.read() as con:
            self.projects.project(con,actor,pid)
            row=con.execute('SELECT * FROM assets WHERE project_id=? AND id=?',(pid,aid)).fetchone()
            if not row:raise FactoryError('NOT_FOUND','Project image not found')
        if hashlib.sha256(row['blob']).hexdigest()!=row['checksum']:raise FactoryError('ASSET_CHANGED','Project image failed integrity check')
        return row['blob'],row['mime_type']

    def upload(self,actor,pid,expected,encoded):
        with self.db.read() as con:self.writable(con,actor,pid,expected)
        try:data=base64.b64decode(encoded,validate=True)
        except (ValueError,TypeError):raise FactoryError('ASSET_INVALID','Invalid image encoding') from None
        return self.store(actor,pid,expected,data)

    def adopt(self,actor,pid,expected,vid,image_id):
        with self.db.read() as con:
            self.writable(con,actor,pid,expected)
            binding=con.execute('SELECT parse_job_id FROM project_materials WHERE project_id=? AND version_id=?',(pid,vid)).fetchone()
            if not binding:raise FactoryError('MATERIAL_NOT_LINKED','Link this material edition before using its images')
            row=con.execute('SELECT job_id FROM material_images WHERE id=?',(image_id,)).fetchone()
            if not row or row['job_id']!=binding['parse_job_id']:raise FactoryError('NOT_FOUND','Image is not in the selected material snapshot')
        data,_=self.library.image(actor,vid,image_id,False)
        return self.store(actor,pid,expected,data,(vid,image_id,binding['parse_job_id']))

    def store(self,actor,pid,expected,data,source=None):
        info=inspect_image(data,max_bytes=10*1024**2)
        extensions={'PNG':'.png','JPEG':'.jpg','WEBP':'.webp'}
        if info['format'] not in extensions:raise FactoryError('ASSET_INVALID','Use PNG, JPEG or WebP')
        checksum=hashlib.sha256(data).hexdigest()
        with self.service.capacity.reserve(len(data)*2),self.db.transaction() as con:
            self.writable(con,actor,pid,expected)
            if source:
                self.library.version(con,actor,source[0])
                binding=con.execute('SELECT parse_job_id FROM project_materials WHERE project_id=? AND version_id=?',(pid,source[0])).fetchone()
                image=con.execute('SELECT sha256 FROM material_images WHERE id=? AND job_id=?',(source[1],source[2])).fetchone()
                if not binding or binding['parse_job_id']!=source[2] or not image or image['sha256']!=checksum:raise FactoryError('REVISION_CONFLICT','Source image or binding changed')
            existing=con.execute('SELECT id,resource FROM assets WHERE project_id=? AND checksum=?',(pid,checksum)).fetchone()
            if existing:aid,resource=existing['id'],existing['resource'];revision=expected
            else:
                aid=identifier('asset');resource=f'static/img/projects/{pid}/{aid}{extensions[info["format"]]}'
                con.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?)',(aid,pid,resource,checksum,info['mime'],data,now()))
                self.bump(con,actor,pid,expected,'material_project.image',aid);revision=expected+1
            if source:con.execute('INSERT OR IGNORE INTO material_project_image_sources VALUES(?,?,?,?)',(pid,source[1],aid,source[0]))
            return dict(asset_id=aid,resource=resource,url='/'+resource.removeprefix('static/'),checksum=checksum,edit_version=revision)

    def removed(self,actor,pid):
        with self.db.read() as con:
            project=self.projects.project(con,actor,pid)
            return dict(edit_version=project['edit_version'],items=[dict(r) for r in con.execute('SELECT id,title,parent_id,node_kind,position,deleted_at FROM material_chapters WHERE project_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC,id LIMIT 1000',(pid,))])

    def restore(self,actor,pid,expected,cid):
        with self.db.read(snapshot=True) as con:
            project=self.projects.project(con,actor,pid,True)
            if project['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','Project changed')
            rows=[dict(r) for r in con.execute('SELECT id,parent_id,title,node_kind,position,deleted_at FROM material_chapters WHERE project_id=?',(pid,))]
        index={r['id']:r for r in rows}
        if cid not in index or not index[cid]['deleted_at']:raise FactoryError('NOT_FOUND','Removed chapter not found')
        chosen={cid};pending=[cid]
        while pending:
            parent=pending.pop()
            for r in rows:
                if r['parent_id']==parent and r['deleted_at'] and r['id'] not in chosen:chosen.add(r['id']);pending.append(r['id'])
        current=index[cid];seen={cid}
        while current['parent_id']:
            if current['parent_id'] in seen:raise FactoryError('INPUT_INVALID','Invalid removed chapter hierarchy')
            current=index[current['parent_id']];seen.add(current['id']);chosen.add(current['id'])
        wanted=[r['id'] for r in rows if not r['deleted_at'] or r['id'] in chosen]
        if len(wanted)>1000:raise FactoryError('MATERIAL_CONTENT_LIMIT','Too many chapters to restore')
        with self.db.read(snapshot=True) as con:
            self.writable(con,actor,pid,expected)
            where='project_id=? AND id IN ('+','.join('?' for _ in wanted)+')'
            params=(pid,*wanted);characters=0
            for row in con.execute('SELECT length(content) AS characters FROM material_chapters WHERE '+where,params):
                characters+=row['characters']
                if characters>10*1024**2:raise FactoryError('MATERIAL_CONTENT_LIMIT','Restored content exceeds limit')
            chapters=[dict(r) for r in con.execute('SELECT id,parent_id,title,node_kind,position,content FROM material_chapters WHERE '+where,params)]
        return self.projects.save(actor,pid,expected,chapters)
