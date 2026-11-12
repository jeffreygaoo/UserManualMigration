"""Material catalog, explicit copies and confirmed retirement with durable cleanup."""
import json
import shutil
from pathlib import Path

from .database import audit, now
from .errors import FactoryError
from .material_library import MaterialLibrary
from .material_projects import MaterialProjects
from .storage import canonical, digest


class MaterialManagement:
    def __init__(self,service):
        self.service,self.db=service,service.db
        self.library=MaterialLibrary(service)

    def detail(self,actor,mid):
        with self.db.read(snapshot=True) as con:
            material=self.library.material(con,actor,mid)
            editable=True
            try:self.library.material(con,actor,mid,True)
            except FactoryError as exc:
                if exc.code not in ('FORBIDDEN','PROJECT_ARCHIVED'):raise
                editable=False
            versions=[]
            for r in con.execute('SELECT * FROM material_versions WHERE material_id=? ORDER BY version DESC',(mid,)):
                job=con.execute('SELECT id,state,error_code FROM material_parse_jobs WHERE version_id=? ORDER BY created_at DESC,id DESC LIMIT 1',(r['id'],)).fetchone()
                versions.append({k:r[k] for k in ('id','version','filename','bytes','created_at')}|dict(job=dict(job) if job else None))
            return {**material,'can_write':editable,'versions':versions}

    def catalog(self,actor,project_id=None,query='',file_type='all',state='all',offset=0,limit=30):
        with self.db.read(snapshot=True) as con:
            self.library.access(con,actor,project_id)
            editable=True
            try:self.library.access(con,actor,project_id,True)
            except FactoryError as exc:
                if exc.code not in ('FORBIDDEN','PROJECT_ARCHIVED'):raise
                editable=False
            scope='m.project_id=?' if project_id else 'm.project_id IS NULL AND m.owner=?'
            params=[project_id or actor.id]
            sql=''' FROM materials m JOIN material_versions v ON v.id=(SELECT id FROM material_versions WHERE material_id=m.id ORDER BY version DESC LIMIT 1)
                LEFT JOIN material_parse_jobs j ON j.id=(SELECT id FROM material_parse_jobs WHERE version_id=v.id ORDER BY created_at DESC,id DESC LIMIT 1)
                LEFT JOIN users u ON u.id=m.owner
                WHERE m.deleted_at IS NULL AND '''+scope
            if query:
                text=query.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')
                sql+=" AND (m.name LIKE ? ESCAPE '\\' OR v.filename LIKE ? ESCAPE '\\')";params.extend(['%'+text+'%']*2)
            if file_type!='all':
                sql+=' AND '+("v.mime LIKE 'image/%'" if file_type=='image' else 'lower(v.filename) LIKE ?')
                if file_type!='image':params.append('%.'+file_type)
            if state!='all':sql+=' AND j.state=?';params.append(state)
            count=con.execute('SELECT COUNT(*)'+sql,params).fetchone()[0]
            rows=con.execute('SELECT m.id,m.name,m.owner,m.project_id,m.created_at,u.username AS owner_name,v.id AS version_id,v.version,v.filename,v.bytes,j.state,j.error_code'+sql+' ORDER BY m.created_at DESC,m.id LIMIT ? OFFSET ?',[*params,limit,offset]).fetchall()
            return dict(items=[dict(r) for r in rows],total=count,offset=offset,limit=limit,can_write=editable)

    def rename(self,actor,mid,name,expected_name):
        from .service import check_secret
        check_secret(name)
        with self.db.transaction() as con:
            material=self.library.material(con,actor,mid,True)
            if material['name']!=expected_name:raise FactoryError('REVISION_CONFLICT','Material name changed; refresh first')
            con.execute('UPDATE materials SET name=? WHERE id=?',(name,mid))
            audit(con,actor.id,material['project_id'],'material.rename',mid)
        return self.detail(actor,mid)

    def references(self,con,mid):
        return {table:con.execute('SELECT COUNT(*) FROM '+table+' WHERE '+column+' IN (SELECT id FROM material_versions WHERE material_id=?)',(mid,)).fetchone()[0]
                for table,column in (('project_materials','version_id'),('material_generation_sources','version_id'))}

    def plan(self,con,actor,mid):
        material=self.library.material(con,actor,mid,True)
        versions=[dict(r) for r in con.execute('SELECT * FROM material_versions WHERE material_id=? ORDER BY version',(mid,))]
        jobs=[dict(r) for r in con.execute('SELECT id,state,claim FROM material_parse_jobs WHERE version_id IN (SELECT id FROM material_versions WHERE material_id=?) ORDER BY id',(mid,))]
        refs=self.references(con,mid)
        copies=con.execute("SELECT COUNT(*) FROM material_copies c JOIN materials target ON target.id=c.material_id JOIN projects p ON p.id=target.project_id WHERE target.deleted_at IS NULL AND p.status!='deleted' AND source_version_id IN (SELECT id FROM material_versions WHERE material_id=?)",(mid,)).fetchone()[0]
        archive=bool(con.execute('SELECT 1 FROM material_entries e JOIN material_batches b ON b.id=e.batch_id WHERE e.version_id IN (SELECT id FROM material_versions WHERE material_id=?) AND b.source_key IS NOT NULL',(mid,)).fetchone())
        identity=dict(material=material,versions=versions,jobs=jobs,references=refs,copies=copies)
        return dict(material_id=mid,name=material['name'],version_count=len(versions),bytes=sum(v['bytes'] for v in versions),
            references=refs,copy_count=copies,archive_retained=archive,
            confirmation='删除素材'+''.join(material['name'].split()),plan_token=digest(canonical(identity)))

    def preview(self,actor,mid):
        with self.db.read(snapshot=True) as con:return self.plan(con,actor,mid)

    def delete(self,actor,mid,confirmation,token):
        with self.db.transaction() as con:
            plan=self.plan(con,actor,mid)
            if plan['plan_token']!=token:raise FactoryError('DELETE_CHANGED','Material changed; inspect the deletion preview again')
            if confirmation!=plan['confirmation']:raise FactoryError('INPUT_INVALID','Enter the exact deletion confirmation')
            self.retire(con,mid)
            audit(con,actor.id,None,'material.delete',mid)
        return dict(deleted=True,cleanup_pending=True,retained_for_references=bool(sum(plan['references'].values())))

    def retire(self,con,mid):
        paths=[r[0] for r in con.execute('SELECT storage_key FROM material_versions WHERE material_id=?',(mid,))]
        paths+=['materials/parsed/'+r[0] for r in con.execute('SELECT id FROM material_parse_jobs WHERE version_id IN (SELECT id FROM material_versions WHERE material_id=?)',(mid,))]
        con.execute('UPDATE materials SET deleted_at=? WHERE id=?',(now(),mid))
        con.execute("UPDATE material_parse_jobs SET state='failed',error_code='MATERIAL_DELETED',claim=NULL,lease_until=NULL WHERE version_id IN (SELECT id FROM material_versions WHERE material_id=?) AND state IN ('queued','running')",(mid,))
        con.execute('INSERT INTO material_deletions VALUES(?,?,1,?)',(mid,json.dumps(paths),now()))

    def cleanup(self):
        with self.db.read() as con:ids=[r[0] for r in con.execute('SELECT material_id FROM material_deletions WHERE pending=1')]
        for mid in ids:
            with self.db.transaction() as con:
                if sum(self.references(con,mid).values()):continue
                row=con.execute('SELECT paths FROM material_deletions WHERE material_id=?',(mid,)).fetchone()
                if not row:continue
                # Only an inaccessible material may be purged. Keep version and
                # source IDs for batch history and provenance of independent copies.
                material=con.execute('SELECT deleted_at FROM materials WHERE id=?',(mid,)).fetchone()
                if not material or not material['deleted_at']:continue
                jobs='SELECT id FROM material_parse_jobs WHERE version_id IN (SELECT id FROM material_versions WHERE material_id=?)'
                image_ids='SELECT id FROM material_images WHERE job_id IN ('+jobs+')'
                con.execute('DELETE FROM material_image_previews WHERE image_id IN ('+image_ids+')',(mid,))
                con.execute('DELETE FROM material_images WHERE job_id IN ('+jobs+')',(mid,))
                con.execute('DELETE FROM material_blocks WHERE job_id IN ('+jobs+')',(mid,))
                con.execute('DELETE FROM material_parse_reports WHERE job_id IN ('+jobs+')',(mid,))
            remaining=[]
            for key in json.loads(row['paths']):
                try:
                    path=self.library.path(key)
                    if path.is_dir():
                        if path.resolve().parent!=self.library.path('materials/parsed').resolve():raise FactoryError('PATH_ESCAPE','Cleanup directory rejected')
                        shutil.rmtree(path)
                    else:path.unlink(missing_ok=True)
                except (OSError,FactoryError):remaining.append(key)
            with self.db.transaction() as con:
                con.execute('UPDATE material_deletions SET paths=?,pending=? WHERE material_id=?',(json.dumps(remaining),int(bool(remaining)),mid))

        # The shared ZIP can be removed only after every imported material was
        # explicitly retired. Failed/unsupported-only archives are not erased here.
        with self.db.transaction() as con:
            archives=con.execute("""SELECT b.id,b.source_key FROM material_batches b WHERE b.source_key IS NOT NULL
                AND b.state NOT IN ('queued','running','open')
                AND (b.project_id IN (SELECT id FROM projects WHERE status='deleted') OR (EXISTS(SELECT 1 FROM material_entries WHERE batch_id=b.id)
                AND NOT EXISTS(SELECT 1 FROM material_entries e JOIN material_versions v ON v.id=e.version_id
                    JOIN materials m ON m.id=v.material_id WHERE e.batch_id=b.id AND m.deleted_at IS NULL)))""").fetchall()
            for row in archives:
                try:
                    path=self.library.path(row['source_key'])
                    if path.resolve().parent!=self.library.path('materials/archives').resolve():continue
                    path.unlink(missing_ok=True)
                    con.execute('UPDATE material_batches SET source_key=NULL,sha256=NULL WHERE id=?',(row['id'],))
                except (OSError,FactoryError):continue

    def copy(self,actor,mid,vid,pid,confirmation):
        with self.db.read() as con:
            material=self.library.material(con,actor,mid)
            if material['project_id']:raise FactoryError('INPUT_INVALID','Only personal material can be copied into a project here')
            version=self.library.version(con,actor,vid)
            if version['material_id']!=mid:raise FactoryError('NOT_FOUND','Source version not found')
            project=MaterialProjects(self.service).project(con,actor,pid,True)
            if confirmation!='复制到项目'+''.join(project['name'].split()):raise FactoryError('INPUT_INVALID','Confirm sharing with the project members')
        with self.service.capacity.reserve(version['bytes']*2):
            # register rechecks destination permissions and creates its own file;
            # the project never depends on the private original remaining present.
            self.library.checked_bytes(version['storage_key'],version['sha256'])
            result=self.library.register(actor,self.library.path(version['storage_key']),version['filename'],pid,source_version=vid)
        return result
