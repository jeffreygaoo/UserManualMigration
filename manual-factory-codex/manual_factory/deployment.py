"""Deployment initialization, maintenance, verified backups and rollback."""
import argparse
import getpass
import json
from contextlib import closing
import os
import sqlite3
import time
import uuid
from pathlib import Path
from . import __version__
from .database import SCHEMA_VERSION
from .errors import FactoryError
from .runtime_config import read,load_environment
from .runtime_lock import lease
from .storage import atomic_json

VERSION=__version__
# Release readiness and backup compatibility include the PRD workflow migration.
SCHEMA=SCHEMA_VERSION

def configure(path,value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('x',encoding='utf-8') as stream:json.dump(value,stream,ensure_ascii=False,indent=2)
    try:return read(path)
    except Exception:path.unlink();raise

def activate(path):
    os.environ['MF_CONFIG_FILE']=str(Path(path).resolve())
    return load_environment()

def status(config):
    root=Path(config['storage']);database=root/'factory.sqlite3';result=dict(version=VERSION,schema=SCHEMA,initialized=False,pending_jobs=0,maintenance=(root/'.maintenance').exists())
    if database.exists():
        with closing(sqlite3.connect(database.resolve().as_uri()+'?mode=ro',uri=True)) as con:
            version=con.execute('SELECT max(version) FROM schema_version').fetchone()[0]
            if version>SCHEMA:raise FactoryError('SCHEMA_TOO_NEW','Use the release matching this data schema')
            result['schema']=version
            queues = {
                'pending_export_jobs': 'jobs',
                'pending_git_push_jobs': 'git_push_jobs',
                'pending_prd_delivery_jobs': 'prd_deliveries',
                'pending_prd_import_jobs': 'prd_import_batches',
                'pending_material_parse_jobs': 'material_parse_jobs',
            }
            tables = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for key, table in queues.items():
                result[key] = con.execute(
                    f"SELECT count(*) FROM {table} WHERE state IN ('queued','running')"
                ).fetchone()[0] if table in tables else 0
            result['pending_jobs'] = sum(result[key] for key in queues)
            if 'is_system' in {r[1] for r in con.execute('PRAGMA table_info(users)')}:
                result['initialized']=bool(con.execute("SELECT 1 FROM users WHERE username='systemuser' AND password_hash IS NOT NULL AND is_system=1").fetchone())
    return result

def require_ready(storage):
    marker=Path(storage)/'.release-state.json'
    try:value=json.loads(marker.read_text())
    except (OSError,ValueError):raise FactoryError('UPGRADE_REQUIRED','Initialize or prepare and migrate this data before starting the packaged service') from None
    if value.get('version')!=VERSION or value.get('schema')!=SCHEMA:
        raise FactoryError('UPGRADE_REQUIRED','Back up and migrate data with the selected release before starting')

def ready(config):
    root=Path(config['storage'])
    if not (root/'factory.sqlite3').exists():return {'ready':False,'initialize_required':True}
    status(config)
    try:require_ready(root);return {'ready':True}
    except FactoryError:pass
    result=backup(config)
    with lease(root,exclusive=True):
        from .service import Service
        from .settings import Settings
        Service(Settings.from_env())
        atomic_json(root/'.release-state.json',dict(version=VERSION,schema=SCHEMA))
    return dict(ready=True,backup=result['backup'])

def initialize(config,password=None):
    ready(config)
    if status(config)['initialized']:return {'initialized':False,'note':'Existing administrator preserved'}
    password=password if password is not None else getpass.getpass('Set systemuser password (10-256 characters): ')
    from .service import Service
    from .settings import Settings
    result=Service(Settings.from_env()).users.bootstrap_system(password)
    atomic_json(Path(config['storage'])/'.release-state.json',dict(version=VERSION,schema=SCHEMA))
    return result

def backup(config,destination=None):
    from .local_tools import _backup as copy_backup
    root=Path(config['storage']);target=Path(destination) if destination else Path(config['backups'])/(time.strftime('%Y%m%d-%H%M%S')+'-'+uuid.uuid4().hex[:8])
    with lease(root,exclusive=True):
        current=status(config)
        if current['pending_jobs']:raise FactoryError('BACKUP_BUSY','Wait for queued and running deliveries before stopping')
        result=copy_backup(root,target,offline=True)
        # Record the source release, including its existing compatibility marker.
        marker = root / '.release-state.json'
        source_version = VERSION
        if marker.exists():
            source = json.loads(marker.read_text(encoding='utf-8'))
            if source.get('schema') == current['schema'] and isinstance(source.get('version'), str):
                source_version = source['version']
        atomic_json(target/'release.json',dict(version=source_version,schema=current['schema'],created=time.time()))
    result['backup']=str(target.resolve());atomic_json(Path(config['backups'])/'latest-upgrade.json',dict(backup=target.name,version=source_version));return result

def rollback(path,config,source,destination):
    from .local_tools import restore
    with lease(Path(config['storage']),exclusive=True):
        release=json.loads((Path(source)/'release.json').read_text()) if (Path(source)/'release.json').exists() else {'schema':1}
        if release['schema']>SCHEMA:raise FactoryError('SCHEMA_TOO_NEW','Backup requires a newer application')
        result=restore(source,destination,offline=True)
        # Only rewrite the data pointer after a verified restore into a new directory.
        value=json.loads(Path(path).read_text(encoding='utf-8-sig'));value['storage']=str(Path(destination).resolve())
        temporary=Path(path).with_name(Path(path).name+'.restore-check')
        try:
            configure(temporary,value)
            atomic_json(Path(path),value)
        finally:temporary.unlink(missing_ok=True)
    return result

def container_init(config_path,password=None):
    from .encrypted_secrets import create_key
    key=Path('/keys/master.key');key.parent.mkdir(parents=True,exist_ok=True)
    if not key.exists():create_key(key)
    if os.name!='nt' and os.getuid()==0:
        for directory in (Path('/data'),Path('/backups'),Path('/restores'),key.parent):
            directory.mkdir(parents=True,exist_ok=True);os.chown(directory,10001,10001)
        os.chown(key,10001,10001);os.chmod(key,0o600);os.chmod(key.parent,0o700)
        os.setgid(10001);os.setuid(10001)
    os.environ['MF_SECRET_KEY_FILE']=str(key)
    config=activate(config_path)
    return initialize(config,password)

def main():
    parser=argparse.ArgumentParser(description=__doc__);sub=parser.add_subparsers(dest='command',required=True)
    for name in ('status','ready','doctor','initialize','setup-stdin','maintenance-on','maintenance-off','wait-idle','backup','prepare-upgrade','rollback','restore-data','migrate'):
        p=sub.add_parser(name);p.add_argument('--config',type=Path,required=True)
        if name in ('backup','prepare-upgrade','rollback','restore-data','migrate'):p.add_argument('--offline',action='store_true')
        if name in ('backup','prepare-upgrade'):p.add_argument('--destination',type=Path)
        if name in ('rollback','restore-data','migrate'):p.add_argument('--backup',type=Path,required=True)
        if name in ('rollback','restore-data'):p.add_argument('--destination',type=Path,required=True)
        if name=='wait-idle':p.add_argument('--timeout',type=int,default=300)
    initialize_parser=sub.add_parser('container-init');initialize_parser.add_argument('--config',type=Path,default=Path('/app/deploy/server.json'));initialize_parser.add_argument('--password-stdin',action='store_true')
    sub.add_parser('worker-health')
    args=parser.parse_args()
    try:
        if args.command=='worker-health':
            from .settings import Settings
            root=Settings.from_env().storage;stamp=json.loads((root/'.worker-heartbeat.json').read_text())
            if time.time()-stamp['time']>30:raise FactoryError('WORKER_NOT_READY','Worker heartbeat is stale')
            print('ready');return 0
        if args.command=='container-init':
            import sys
            result=container_init(args.config,sys.stdin.readline().rstrip('\r\n') if args.password_stdin else None)
        else:
            password=None
            if args.command=='setup-stdin':
                import sys
                payload=json.loads(sys.stdin.read(65536));password=payload.pop('password')
                from .users import password_hash
                password_hash(password)
                if not args.config.exists():configure(args.config,payload['config'])
            config=activate(args.config);command=args.command
            if command in ('initialize','setup-stdin'):result=initialize(config,password)
            elif command=='status':result=status(config)
            elif command=='ready':result=ready(config)
            elif command=='doctor':
                from .local_tools import doctor
                result=doctor(config['port'])
                if not result['ready']:print(json.dumps(result));return 1
            elif command.startswith('maintenance-'):
                marker=Path(config['storage'])/'.maintenance';marker.parent.mkdir(parents=True,exist_ok=True)
                if command=='maintenance-on':marker.touch()
                else:marker.unlink(missing_ok=True)
                result={'maintenance':marker.exists()}
            elif command=='wait-idle':
                until=time.monotonic()+args.timeout
                while status(config)['pending_jobs']:
                    if time.monotonic()>until:raise FactoryError('BACKUP_BUSY','Delivery queue did not drain; resume service and retry')
                    time.sleep(.5)
                result={'pending_jobs':0}
            else:
                if not args.offline:raise FactoryError('OFFLINE_REQUIRED','Stop API and workers and specify --offline')
                if command in ('backup','prepare-upgrade'):result=backup(config,args.destination)
                elif command=='rollback':result=rollback(args.config,config,args.backup,args.destination)
                elif command=='restore-data':
                    from .local_tools import restore
                    with lease(Path(config['storage']),exclusive=True):result=restore(args.backup,args.destination,offline=True)
                else:
                    if args.backup==Path('latest'):
                        pointer=json.loads((Path(config['backups'])/'latest-upgrade.json').read_text())['backup']
                        if Path(pointer).name!=pointer:raise FactoryError('BACKUP_INVALID','Invalid backup pointer')
                        args.backup=Path(config['backups'])/pointer
                    from .local_tools import inventory
                    manifest=json.loads((args.backup/'backup.json').read_text())
                    with lease(Path(config['storage']),exclusive=True):
                        if inventory(Path(config['storage']))!=manifest['files']:raise FactoryError('BACKUP_CHANGED','Create a fresh offline backup before migration')
                        from .service import Service
                        from .settings import Settings
                        Service(Settings.from_env())
                        atomic_json(Path(config['storage'])/'.release-state.json',dict(version=VERSION,schema=SCHEMA))
                    result={'version':VERSION,'schema':SCHEMA,'migrated':True}
        print(json.dumps(result,ensure_ascii=False));return 0
    except (FactoryError,OSError,ValueError,KeyError) as error:
        print(json.dumps(error.as_dict() if isinstance(error,FactoryError) else {'code':'DEPLOYMENT_FAILED','message':'Deployment operation failed; check configuration, paths and permissions'}));return 1

if __name__=='__main__':raise SystemExit(main())
