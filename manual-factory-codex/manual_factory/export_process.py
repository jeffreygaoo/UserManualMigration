"""Private child entry point. Reads a frozen job; never executes repository scripts."""
import argparse
import json
import re
import sqlite3
from pathlib import Path
from .errors import FactoryError
from .exporters import export_batch
from .storage import atomic_json, canonical, read_archive, read_snapshot


def execute(storage,job_id,node=None,packages=None):
    if not re.fullmatch(r'job_[0-9a-f]{32}',job_id): raise FactoryError('INVALID_ID','Invalid job id')
    con=sqlite3.connect((storage/'factory.sqlite3').as_uri()+'?mode=ro',uri=True)
    con.row_factory=sqlite3.Row
    try:
        job=con.execute('SELECT * FROM jobs WHERE id=?',(job_id,)).fetchone()
        if not job: raise FactoryError('NOT_FOUND','Export job not found')
        row=con.execute('SELECT * FROM revisions WHERE id=?',(job['revision_id'],)).fetchone()
        if not row: raise FactoryError('NOT_FOUND','Frozen revision not found')
        revision=json.loads(row['manifest'])
        directory=storage/'revisions'/job['revision_id']
        disk=json.loads((directory/'revision.json').read_text(encoding='utf-8'))
        if canonical(disk)!=canonical(revision): raise FactoryError('REVISION_CHANGED','Frozen manifest changed')
        files=read_archive(directory/'files.zip')
        baseline={'id':None} if revision.get('project_kind')=='material' else read_snapshot(storage,revision['baseline_id'])[0]
        if revision.get('project_kind')=='material' and json.loads(job['outputs'])!=['docx']:raise FactoryError('OUTPUT_INVALID','Material projects only export Word')
        template_path=directory/'word-template.docx'
        template_data=template_path.read_bytes() if template_path.exists() and template_path.stat().st_size<=2*1024**2 else None
        return export_batch(storage,baseline,revision,files,json.loads(job['outputs']),node,packages,template_data)
    finally: con.close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--storage',required=True,type=Path)
    parser.add_argument('--job',required=True)
    parser.add_argument('--result',required=True,type=Path)
    parser.add_argument('--node',type=Path)
    parser.add_argument('--packages',type=Path)
    args=parser.parse_args()
    try:
        result=execute(args.storage.resolve(),args.job,args.node,args.packages)
        atomic_json(args.result,{'result_id':result['id']})
        return 0
    except Exception as exc:
        error=exc.as_dict() if isinstance(exc,FactoryError) else {'code':'WORKER_FAILED','message':'Export child failed to process frozen input'}
        atomic_json(args.result,{'error':error})
        return 1


if __name__=='__main__': raise SystemExit(main())
