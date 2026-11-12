"""Project retirement with transactional access revocation and durable file cleanup."""
import json
import shutil
from .database import audit,now
from .delivery_deletion import DeliveryDeletion
from .errors import FactoryError
from .capacity import tree_bytes
from .storage import canonical,digest

class ProjectDeletion:
    def __init__(self,service):self.service=service;self.db=service.db

    def plan(self,actor,pid,con):
        project=self.service._project(con,pid,actor,True,allow_material=True)
        if actor.role!='admin' and project['owner']!=actor.id:
            raise FactoryError('FORBIDDEN','Only the project owner or administrator can delete this project')
        jobs=[dict(r) for r in con.execute('SELECT * FROM jobs WHERE project_id=? ORDER BY id',(pid,))]
        if any(j['state'] in ('queued','running') for j in jobs):
            raise FactoryError('JOB_BUSY','Wait until all queued and running deliveries finish')
        paths=set()
        for j in jobs:
            paths.add('revisions/'+j['revision_id'])
            result=json.loads(j['result']) if j['result'] else {}
            if result.get('id'):paths.add('exports/'+result['id'])
            paths.update(result.get('deletion',{}).get('paths',[]))
        for r in con.execute('SELECT id FROM revisions WHERE project_id=?',(pid,)):
            paths.add('revisions/'+r['id'])
        protected=set()
        for r in con.execute("SELECT revision_id,result FROM jobs WHERE project_id!=? AND state!='deleted'",(pid,)):
            protected.add('revisions/'+r['revision_id'])
            result=json.loads(r['result']) if r['result'] else {}
            if result.get('id'):protected.add('exports/'+result['id'])
        delivery=DeliveryDeletion(self.service)
        directories=[item for path in sorted(paths-protected) if (item:=delivery.inventory(path,pid,'project'))]
        counts={table:con.execute('SELECT count(*) FROM '+table+' WHERE project_id=?',(pid,)).fetchone()[0] for table in ('overrides','assets','ai_drafts','memberships','revisions')}
        identity=dict(project=project,jobs=jobs,counts=counts,directories=directories)
        return dict(project_id=pid,name=project['name'],counts=counts,delivery_count=len(jobs),bytes=sum(d['bytes'] for d in directories),
                    confirmation='删除项目'+''.join(project['name'].split()),plan_token=digest(canonical(identity)),directories=directories)

    def preview(self,actor,pid):
        with self.db.read(snapshot=True) as con:return self.plan(actor,pid,con)

    def delete(self,actor,pid,confirmation,token):
        with self.db.transaction() as con:
            plan=self.plan(actor,pid,con)
            if confirmation!=plan['confirmation']:raise FactoryError('DELETE_CONFIRMATION','Type the exact confirmation text')
            if token!=plan['plan_token']:raise FactoryError('DELETE_CHANGED','Project changed; preview deletion again')
            paths=[d['relative'] for d in plan['directories']]
            con.execute('INSERT INTO project_deletions VALUES(?,?,?)',(pid,canonical(paths).decode(),now()))
            con.execute("UPDATE artifacts SET state='deleted',file=NULL,error=NULL WHERE job_id IN (SELECT id FROM jobs WHERE project_id=?)",(pid,))
            con.execute("UPDATE jobs SET state='deleted',result=NULL,error=NULL WHERE project_id=?",(pid,))
            for table in ('material_generation_sources','project_materials','material_chapters','asset_overrides','assets','overrides','variables','ai_drafts','ai_screenshots','memberships'):
                con.execute('DELETE FROM '+table+' WHERE project_id=?',(pid,))
            con.execute("UPDATE revisions SET manifest='{}',config='{}' WHERE project_id=?",(pid,))
            con.execute("UPDATE projects SET status='deleted',config='{}',edit_version=edit_version+1,updated_at=? WHERE id=?",(now(),pid))
            audit(con,actor.id,pid,'project.delete',pid)
        pending=self.cleanup(pid)
        return dict(deleted=True,cleanup_pending=bool(pending))

    def cleanup(self,pid):
        # The project is inaccessible before any file is removed. Failed cleanup is
        # persisted for a later worker pass, including after process interruption.
        with self.db.read() as con:
            row=con.execute('SELECT paths FROM project_deletions WHERE project_id=?',(pid,)).fetchone()
        if not row:return []
        remaining=[]
        delivery=DeliveryDeletion(self.service)
        for relative in json.loads(row['paths']):
            try:
                path=delivery.path(relative)
                if path.exists():tree_bytes(path);shutil.rmtree(path)
            except (OSError,FactoryError):remaining.append(relative)
        with self.db.transaction() as con:
            con.execute('UPDATE project_deletions SET paths=? WHERE project_id=?',(canonical(remaining).decode(),pid))
        return remaining

    def cleanup_pending(self):
        with self.db.read() as con:
            ids=[r['project_id'] for r in con.execute("SELECT project_id FROM project_deletions WHERE paths!='[]'")]
        for pid in ids:self.cleanup(pid)
