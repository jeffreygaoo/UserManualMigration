"""Offline, explicit retention. Dry-run by default; historical database rows remain."""
import argparse
import json
import re
import shutil
import sqlite3
import time
from collections import Counter
from datetime import datetime,timezone
from pathlib import Path
from .capacity import tree_bytes
from .database import audit
from .errors import FactoryError


def safe_directory(root,relative):
    path=root/relative
    absolute=path.absolute()
    if any(p.is_symlink() or (hasattr(p,'is_junction') and p.is_junction()) for p in [absolute,*absolute.parents]):
        raise FactoryError('SYMLINK','Linked retention path rejected')
    if not absolute.resolve().is_relative_to(root.resolve()):
        raise FactoryError('PATH_ESCAPE','Retention path escaped storage')
    return absolute.resolve()


def connect(storage,readonly=True):
    database=safe_directory(storage,'factory.sqlite3')
    if not database.is_file(): raise FactoryError('MAINTENANCE_DB_MISSING','Existing application database is required')
    con=sqlite3.connect(database.as_uri()+('?mode=ro' if readonly else '?mode=rw'),uri=True)
    con.row_factory=sqlite3.Row
    return con


def plan(storage,older_days=30,keep_last=3,orphan_days=7):
    if older_days<1 or orphan_days<0 or keep_last<1:
        raise FactoryError('RETENTION_POLICY','Retention ages and keep-last must be positive')
    storage=Path(storage).absolute()
    safe_directory(storage,'.')
    con=connect(storage)
    try:
        jobs=list(con.execute('SELECT j.*,p.status AS project_status FROM jobs j JOIN projects p ON p.id=j.project_id ORDER BY j.finished_at DESC,j.created_at DESC,j.id DESC'))
        revisions={r['id'] for r in con.execute('SELECT id FROM revisions')}
    finally: con.close()
    cutoff=time.time()-older_days*86400
    results={job['id']:json.loads(job['result']) if job['result'] else {} for job in jobs}
    seen,selected={},[]
    all_exports=set()
    for job in jobs:
        result=results[job['id']]
        batch=result.get('id')
        if batch:
            if not re.fullmatch(r'job_[0-9a-f]{32}',batch): raise FactoryError('RETENTION_INVALID','Invalid stored batch identifier')
            all_exports.add(batch)
        if job['state'] in ('queued','running','deleted') or not batch: continue
        if job['state'] in ('succeeded','partial_success'):
            count=seen.get(job['project_id'],0); seen[job['project_id']]=count+1
            if count<keep_last: continue
        if job['project_status']!='archived' or not job['finished_at']: continue
        finished=datetime.fromisoformat(job['finished_at'])
        if finished.tzinfo is None: finished=finished.replace(tzinfo=timezone.utc)
        if finished.timestamp()<cutoff:
            selected.append({'job_id':job['id'],'project_id':job['project_id'],'relative':'exports/'+batch})
    selected_ids={item['job_id'] for item in selected}
    protected={results[job['id']]['id'] for job in jobs if job['id'] not in selected_ids and results[job['id']].get('id')}
    counts=Counter(result['id'] for result in results.values() if result.get('id'))
    protected.update(batch for batch,count in counts.items() if count>1)
    selected=[item for item in selected if item['relative'].split('/')[-1] not in protected]
    result=[]
    for item in selected:
        path=safe_directory(storage,item['relative'])
        if path.is_dir(): result.append({**item,'kind':'history','bytes':tree_bytes(path)})
    for parent,pattern,referenced in (('revisions',r'snapshot_[0-9a-f]{32}',revisions),('exports',r'job_[0-9a-f]{32}',all_exports)):
        directory=safe_directory(storage,parent)
        if not directory.exists(): continue
        for entry in directory.iterdir():
            if not re.fullmatch(pattern,entry.name) or entry.name in referenced: continue
            path=safe_directory(storage,parent+'/'+entry.name)
            if not path.is_dir(): continue
            size=tree_bytes(path)
            newest=max(p.stat().st_mtime for p in [path,*path.rglob('*')])
            if newest<time.time()-orphan_days*86400:
                result.append({'kind':'orphan','relative':parent+'/'+entry.name,'bytes':size})
    return {'candidates':result,'bytes':sum(item['bytes'] for item in result)}


def run(storage,older_days=30,keep_last=3,orphan_days=7,apply=False,offline=False):
    if apply and not offline: raise FactoryError('CLEANUP_OFFLINE_REQUIRED','Stop API and all workers before applying retention')
    storage=Path(storage).absolute()
    result=plan(storage,older_days,keep_last,orphan_days)
    if apply:
        con=connect(storage,readonly=False)
        try:
            if con.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running')").fetchone()[0]:
                raise FactoryError('RETENTION_BUSY','Drain the export queue before applying retention')
            for item in result['candidates']:
                # All destructive paths are resolved inside storage and revalidated before removal.
                current=plan(storage,older_days,keep_last,orphan_days)['candidates']
                if item not in current: raise FactoryError('CLEANUP_CHANGED','Retention candidates changed; rerun dry-run')
                path=safe_directory(storage,item['relative'])
                tree_bytes(path)  # Reject any linked descendant immediately before recursive removal.
                if item['kind']=='history':
                    with con:
                        con.execute("UPDATE artifacts SET state='expired',file=NULL,error=? WHERE job_id=? AND state='succeeded'",
                                    (json.dumps({'code':'ARTIFACT_EXPIRED','message':'Expired under administrator retention policy'}),item['job_id']))
                        audit(con,'maintenance',item['project_id'],'retention.expire',item['job_id'])
                # Expire database download state first. A crash can leave files, never a live broken download.
                shutil.rmtree(path)
        finally: con.close()
    return {'mode':'applied' if apply else 'dry_run',**result}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--storage',required=True,type=Path)
    parser.add_argument('--older-days',default=30,type=int)
    parser.add_argument('--keep-last',default=3,type=int)
    parser.add_argument('--orphan-days',default=7,type=int)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--offline',action='store_true')
    args=parser.parse_args()
    try: print(json.dumps(run(args.storage,args.older_days,args.keep_last,args.orphan_days,args.apply,args.offline)))
    except FactoryError as exc:
        print(json.dumps(exc.as_dict())); return 1
    except OSError:
        print(json.dumps({'code':'STORAGE_ERROR','message':'Retention filesystem operation failed; rerun dry-run after checking access'})); return 1
    return 0


if __name__=='__main__': raise SystemExit(main())
