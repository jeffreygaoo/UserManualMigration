"""Local readiness checks and offline backup/restore into a new directory."""
import argparse
import json
import shutil
import sqlite3
import tempfile
import os
import socket
import subprocess
import sys
from pathlib import Path
from .capacity import tree_bytes
from .errors import FactoryError
from .storage import atomic_json


def doctor(port=None):
    import importlib.util
    from .word_templates import current_template
    checks={name:importlib.util.find_spec(name) is not None for name in ('fastapi','uvicorn','docx','PIL','lxml')}
    checks['frontend']=(Path(__file__).parent.parent/'frontend/dist/index.html').is_file()
    checks['template']=bool(current_template())
    checks['node']=Path(os.environ.get('MF_NODE','')).is_file() or shutil.which('node') is not None
    packages=Path(os.environ.get('MF_NODE_PACKAGES',''))
    checks['marked']=(packages/'marked/package.json').is_file()
    checks['python_version']=sys.version_info>=(3,11)
    executable=os.environ.get('MF_NODE') or shutil.which('node')
    try:
        version=subprocess.run([executable,'--version'],capture_output=True,text=True,timeout=5,check=True).stdout.strip().lstrip('v') if executable else ''
        checks['node_version']=tuple(int(x) for x in version.split('.')[:3])>=(20,19,0)
    except (OSError,ValueError,subprocess.SubprocessError): checks['node_version']=False
    if port is not None:
        if not 1024<=port<=65535: raise FactoryError('PORT_INVALID','Port must be 1024 to 65535')
        try:
            with socket.socket() as probe: probe.bind(('127.0.0.1',port))
            checks['port_available']=True
        except OSError: checks['port_available']=False
    return {'checks':checks,'ready':all(checks.values()),'note':'Docker and LibreOffice are optional validation tools; accounts and source roots must be configured separately.'}


def backup(source,destination,offline=False):
    from .runtime_lock import lease
    source=Path(source)
    if (source/'.runtime.lock').exists():
        with lease(source,exclusive=True):return _backup(source,destination,offline)
    return _backup(source,destination,offline)


def _backup(source,destination,offline=False):
    source,destination=Path(source).absolute(),Path(destination).absolute()
    if not offline: raise FactoryError('OFFLINE_REQUIRED','Stop API, workers and export children before backup')
    if destination.exists() or destination.resolve().is_relative_to(source.resolve()):
        raise FactoryError('BACKUP_PATH','Choose a new backup directory outside storage')
    tree_bytes(source)
    if not (source/'factory.sqlite3').is_file(): raise FactoryError('BACKUP_INVALID','Application database is missing')
    con=sqlite3.connect((source/'factory.sqlite3').as_uri()+'?mode=ro',uri=True)
    try:
        if con.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running')").fetchone()[0]:
            raise FactoryError('BACKUP_BUSY','Drain the export queue before backup')
        if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='git_push_jobs'").fetchone():
            if con.execute("SELECT COUNT(*) FROM git_push_jobs WHERE state IN ('queued','running')").fetchone()[0]:
                raise FactoryError('BACKUP_BUSY','Drain the Git push queue before backup')
    finally: con.close()
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent,prefix='backup-') as temporary:
        stage=Path(temporary)/'backup'
        shutil.copytree(source,stage/'storage',ignore=lambda directory,names:[n for n in names if Path(directory).resolve()==source.resolve() and n in {'.runtime.lock','.maintenance','.worker-heartbeat.json'}])
        hashes=inventory(stage/'storage')
        atomic_json(stage/'backup.json',{'format':1,'files':hashes})
        stage.rename(destination)
    return {'files':len(hashes),'destination':str(destination)}


def inventory(root):
    tree_bytes(root)
    from .storage import digest
    return {p.relative_to(root).as_posix():digest(p.read_bytes()) for p in sorted(root.rglob('*')) if p.is_file() and not (p.parent==root and p.name in {'.runtime.lock','.maintenance','.worker-heartbeat.json'})}


def restore(source,destination,offline=False):
    source,destination=Path(source).absolute(),Path(destination).absolute()
    if not offline: raise FactoryError('OFFLINE_REQUIRED','Stop all application processes before restore')
    if destination.exists() or destination.resolve().is_relative_to(source.resolve()):
        raise FactoryError('RESTORE_PATH','Restore only into a new directory outside the backup')
    tree_bytes(source)
    manifest=json.loads((source/'backup.json').read_text(encoding='utf-8'))
    if manifest.get('format')!=1 or inventory(source/'storage')!=manifest.get('files'):
        raise FactoryError('BACKUP_CHANGED','Backup checksum mismatch')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent,prefix='restore-') as temporary:
        stage=Path(temporary)/'storage'
        shutil.copytree(source/'storage',stage)
        if inventory(stage)!=manifest['files']: raise FactoryError('BACKUP_CHANGED','Restore checksum mismatch')
        con=sqlite3.connect((stage/'factory.sqlite3').as_uri()+'?mode=ro',uri=True)
        try:
            if con.execute('PRAGMA integrity_check').fetchone()[0]!='ok': raise FactoryError('BACKUP_INVALID','Database integrity check failed')
        finally: con.close()
        stage.rename(destination)
    return {'destination':str(destination),'files':len(manifest['files'])}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    sub=p.add_subparsers(dest='command',required=True)
    sub.add_parser('doctor').add_argument('--port',type=int)
    for name in ('backup','restore'):
        action=sub.add_parser(name); action.add_argument('source',type=Path); action.add_argument('destination',type=Path); action.add_argument('--offline',action='store_true')
    args=p.parse_args()
    try:
        result=doctor(args.port) if args.command=='doctor' else globals()[args.command](args.source,args.destination,args.offline)
        print(json.dumps(result,ensure_ascii=False))
        return 0 if result.get('ready',True) else 1
    except (FactoryError,OSError,ValueError) as exc:
        print(json.dumps(exc.as_dict() if isinstance(exc,FactoryError) else {'code':'LOCAL_OPERATION_FAILED','message':'Local operation failed; check paths and permissions'})); return 1


if __name__=='__main__': raise SystemExit(main())
