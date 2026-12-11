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
        project=self.service._project(con,pid,actor,True,allow_material=True,allow_container=True)
        if actor.role!='admin' and project['owner']!=actor.id:
            raise FactoryError('FORBIDDEN','Only the project owner or administrator can delete this project')
        jobs=[dict(r) for r in con.execute('SELECT * FROM jobs WHERE project_id=? ORDER BY id',(pid,))]
        if any(j['state'] in ('queued','running') for j in jobs):
            raise FactoryError('JOB_BUSY','Wait until all queued and running deliveries finish')
        prd_jobs=[dict(r) for r in con.execute('SELECT * FROM prd_deliveries WHERE project_id=? ORDER BY id',(pid,))]
        if any(job['state'] in ('queued','running') for job in prd_jobs):
            raise FactoryError('JOB_BUSY','Wait until all queued and running PRD deliveries finish')
        paths={path for job in prd_jobs for path in (f"prd/snapshots/{job['id']}", f"prd/deliveries/{job['id']}")}
        if con.execute("SELECT 1 FROM prd_assets WHERE scope_kind='project' AND scope_id=?", (pid,)).fetchone():
            paths.add(f'prd/assets/project/{pid}')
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
        material_inventory=[dict(r) for r in con.execute('SELECT v.id,v.material_id,v.sha256,v.bytes FROM material_versions v JOIN materials m ON m.id=v.material_id WHERE m.project_id=? AND m.deleted_at IS NULL ORDER BY v.id',(pid,))]
        if project['project_kind']=='material':counts['materials']=len({r['material_id'] for r in material_inventory})
        identity=dict(project=project,jobs=jobs,counts=counts,directories=directories,material_inventory=material_inventory)
        prd_workspace=con.execute('SELECT * FROM prd_projects WHERE project_id=?', (pid,)).fetchone()
        if prd_workspace or prd_jobs:
            identity.update(prd_workspace=dict(prd_workspace) if prd_workspace else None, prd_jobs=prd_jobs)
        return dict(project_id=pid,name=project['name'],counts=counts,delivery_count=len(jobs)+len(prd_jobs),bytes=sum(d['bytes'] for d in directories),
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
            from .material_management import MaterialManagement
            management=MaterialManagement(self.service)
            for row in con.execute('SELECT id FROM materials WHERE project_id=? AND deleted_at IS NULL',(pid,)).fetchall():management.retire(con,row['id'])
            con.execute("UPDATE material_batches SET state='failed',claim=NULL,lease_until=NULL WHERE project_id=? AND state IN ('queued','running','open')",(pid,))
            con.execute('DELETE FROM material_source_batches WHERE source_id IN (SELECT id FROM material_generation_sources WHERE project_id=?)',(pid,))
            for table in ('material_ai_candidates','material_adoption_batches','material_generation_sources','project_materials','material_chapters','asset_overrides','assets','overrides','variables','ai_drafts','ai_screenshots','memberships'):
                con.execute('DELETE FROM '+table+' WHERE project_id=?',(pid,))
            con.execute("UPDATE revisions SET manifest='{}',config='{}' WHERE project_id=?",(pid,))
            for table in ('manual_workspaces','prd_project_toc','prd_project_items','prd_reviews',
                          'prd_deliveries','prd_ai_generations','prd_projects'):
                con.execute('DELETE FROM '+table+' WHERE project_id=?',(pid,))
            con.execute("DELETE FROM prd_assets WHERE scope_kind='project' AND scope_id=?", (pid,))
            con.execute("UPDATE projects SET status='deleted',config='{}',edit_version=edit_version+1,updated_at=? WHERE id=?",(now(),pid))
            audit(con,actor.id,pid,'project.delete',pid)
        pending=self.cleanup(pid)
        with self.db.read() as con:
            material_pending=con.execute('SELECT 1 FROM material_deletions d JOIN materials m ON m.id=d.material_id WHERE m.project_id=? AND d.pending=1',(pid,)).fetchone() or con.execute('SELECT 1 FROM material_batches WHERE project_id=? AND source_key IS NOT NULL',(pid,)).fetchone()
        return dict(deleted=True,cleanup_pending=bool(pending or material_pending))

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
