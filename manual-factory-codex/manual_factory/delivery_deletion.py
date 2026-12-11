"""Explicit batch deletion: typed confirmation, stale-plan checks and durable tombstones."""
import json
import re
import shutil
from .capacity import tree_bytes
from .database import audit,now
from .errors import FactoryError
from .retention import safe_directory
from .storage import canonical,digest


class DeliveryDeletion:
    def __init__(self,service):self.service=service;self.db=service.db;self.root=service.settings.storage

    def path(self,relative):
        if not re.fullmatch(r'(exports/job_|revisions/snapshot_|prd/(?:snapshots|deliveries)/pdl_|prd/assets/project/prj_)[0-9a-f]{32}',relative):
            raise FactoryError('INVALID_ID','Invalid stored delivery directory')
        return safe_directory(self.root,relative)

    def inventory(self,relative,owner,kind):
        path=self.path(relative)
        if not path.exists():return None
        if not path.is_dir():raise FactoryError('DELETE_CHANGED','Delivery directory changed; inspect storage')
        size=tree_bytes(path)
        files=[]
        for p in sorted(path.rglob('*')):
            if p.is_file():
                stat=p.stat();files.append(dict(name=p.relative_to(path).as_posix(),bytes=stat.st_size,mtime=stat.st_mtime_ns))
        return dict(relative=relative,job_id=owner,kind=kind,bytes=size,files=files)

    def plan(self,actor,project_id,ids,con):
        self.service._project(con,project_id,actor,True,allow_material=True)
        if not ids or len(ids)>100 or len(ids)!=len(set(ids)) or any(not re.fullmatch(r'job_[0-9a-f]{32}',j) for j in ids):
            raise FactoryError('INPUT_INVALID','Select up to 100 distinct delivery batches')
        jobs=[]
        for job_id in sorted(ids):
            job=self.service._job(con,actor,job_id,True)
            if job['project_id']!=project_id:raise FactoryError('NOT_FOUND','Batch does not belong to this project')
            if job['state'] in ('queued','running'):raise FactoryError('JOB_BUSY','Queued and running deliveries cannot be deleted')
            jobs.append(job)
        selected=set(ids)
        others=[dict(r) for r in con.execute("SELECT id,revision_id,result FROM jobs WHERE state!='deleted'") if r['id'] not in selected]
        protected_snapshots={r['revision_id'] for r in others}
        protected_exports={json.loads(r['result']).get('id') for r in others if r['result']}
        paths={};preserved=set()
        for job in jobs:
            if job['state']=='deleted':
                for relative in (job.get('result') or {}).get('deletion',{}).get('paths',[]):
                    leaf=relative.split('/')[-1]
                    if leaf in protected_snapshots or leaf in protected_exports:preserved.add(relative);continue
                    paths.setdefault(relative,(job['id'],'pending'))
                continue
            result=job.get('result') or {};batch=result.get('id')
            if batch:
                relative='exports/'+batch;self.path(relative)
                if batch in protected_exports:preserved.add(relative)
                else:paths.setdefault(relative,(job['id'],'artifacts'))
            relative='revisions/'+job['revision_id'];self.path(relative)
            if job['revision_id'] in protected_snapshots:preserved.add(relative)
            else:paths.setdefault(relative,(job['id'],'snapshot'))
        directories=[]
        for relative,(owner,kind) in sorted(paths.items()):
            item=self.inventory(relative,owner,kind)
            if item:directories.append(item)
        confirmation='删除 '+str(len(ids))+' 个交付批次'
        identity=dict(jobs=[{k:j.get(k) for k in ('id','state','revision_id','result')} for j in jobs],directories=directories,preserved=sorted(preserved))
        return dict(job_ids=sorted(ids),jobs=[{k:j[k] for k in ('id','created_at','state','outputs')} for j in jobs],
                    directories=directories,preserved=sorted(preserved),bytes=sum(d['bytes'] for d in directories),
                    confirmation=confirmation,plan_token=digest(canonical(identity)),project_content_preserved=True)

    def preview(self,actor,project_id,ids):
        with self.db.read(snapshot=True) as con:return self.plan(actor,project_id,ids,con)

    def delete(self,actor,project_id,ids,confirmation,token):
        with self.db.transaction() as con:
            plan=self.plan(actor,project_id,ids,con)
            if confirmation!=plan['confirmation']:raise FactoryError('DELETE_CONFIRMATION','Type the exact confirmation text')
            if token!=plan['plan_token']:raise FactoryError('DELETE_CHANGED','Deletion scope changed; preview again')
            for job_id in plan['job_ids']:
                job=self.service._job(con,actor,job_id,True);result=job.get('result') or {}
                owned=[d['relative'] for d in plan['directories'] if d['job_id']==job_id]
                result['deletion']=dict(paths=owned,cleanup_pending=bool(owned),deleted_at=(result.get('deletion') or {}).get('deleted_at') or now(),deleted_by=actor.id)
                con.execute("UPDATE jobs SET state='deleted',result=?,error=NULL WHERE id=?",(canonical(result).decode(),job_id))
                con.execute("UPDATE artifacts SET state='deleted',file=NULL,error=NULL WHERE job_id=?",(job_id,))
                audit(con,actor.id,project_id,'export.delete',job_id)
        # Publish logical deletion before removing files: a crash can leave excess files,
        # but cannot leave an available download or retry pointing at a removed artifact.
        removed=0
        for item in plan['directories']:
            try:
                path=self.path(item['relative']);tree_bytes(path)
                if path.exists():shutil.rmtree(path)
                removed+=item['bytes']
            except (OSError,FactoryError):pass
        pending=[]
        with self.db.transaction() as con:
            for job_id in plan['job_ids']:
                row=con.execute('SELECT result FROM jobs WHERE id=?',(job_id,)).fetchone();result=json.loads(row['result'])
                remaining=[]
                for relative in result['deletion']['paths']:
                    try:
                        if self.path(relative).exists():remaining.append(relative)
                    except FactoryError:remaining.append(relative)
                result['deletion'].update(paths=remaining,cleanup_pending=bool(remaining))
                if remaining:pending.append(job_id)
                con.execute('UPDATE jobs SET result=? WHERE id=?',(canonical(result).decode(),job_id))
        return dict(deleted_job_ids=plan['job_ids'],reclaimed_bytes=removed,cleanup_pending_job_ids=pending,project_content_preserved=True)
