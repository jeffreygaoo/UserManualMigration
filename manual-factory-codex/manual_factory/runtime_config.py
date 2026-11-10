"""One non-secret configuration for packaged Windows and Compose deployments."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
from .errors import FactoryError

FIELDS={'format','mode','storage','allowed_roots','node','node_packages','git','git_hosts','ai_hosts','host','port','secret_backend','key_file','backups','public_url'}
def read(path):
    path=Path(path).resolve()
    if path.stat().st_size>65536:raise FactoryError('RUNTIME_CONFIG','Configuration exceeds 64 KiB')
    value=json.loads(path.read_text(encoding='utf-8-sig'))
    return validate(value,path)

def validate(value,path):
    path=Path(path).resolve()
    if not isinstance(value,dict) or set(value)-FIELDS or value.get('format')!=1 or value.get('mode') not in ('windows','server'):
        raise FactoryError('RUNTIME_CONFIG','Unknown configuration fields, format or mode')
    mode=value['mode'];host=value.get('host','127.0.0.1' if mode=='windows' else '0.0.0.0')
    try:address=ipaddress.ip_address(host)
    except ValueError:raise FactoryError('RUNTIME_CONFIG','Use a numeric listening IP address')
    if mode=='windows' and not address.is_loopback:raise FactoryError('RUNTIME_CONFIG','Windows tool listens only on loopback')
    port=value.get('port',8765)
    if type(port)!=int or not 1024<=port<=65535:raise FactoryError('RUNTIME_CONFIG','Invalid listening port')
    def absolute(key,default=None):
        raw=value.get(key,default)
        if not isinstance(raw,str) or not raw:raise FactoryError('RUNTIME_CONFIG','Missing path: '+key)
        p=Path(os.path.expandvars(raw)).expanduser()
        if not p.is_absolute():p=path.parent/p
        for parent in [p,*p.parents]:
            if parent.is_symlink() or (hasattr(parent,'is_junction') and parent.is_junction()):raise FactoryError('RUNTIME_CONFIG','Linked paths are not supported')
        return p.resolve()
    storage=absolute('storage');backups=absolute('backups',str(storage.parent/'backups'))
    if backups.is_relative_to(storage) or storage.is_relative_to(backups):raise FactoryError('RUNTIME_CONFIG','Backups and storage must be separate')
    roots=value.get('allowed_roots',[])
    if not isinstance(roots,list) or len(roots)>50:raise FactoryError('RUNTIME_CONFIG','Invalid allowed roots')
    resolved=[]
    for raw in roots:
        if not isinstance(raw,str) or not raw:raise FactoryError('RUNTIME_CONFIG','Invalid source root')
        p=Path(raw);p=p if p.is_absolute() else path.parent/p
        from .storage import authorized
        p=authorized(p,[p])
        if p==Path(p.anchor) or p.is_relative_to(storage) or storage.is_relative_to(p):
            raise FactoryError('RUNTIME_CONFIG','Source roots must be specific and separate from data')
        resolved.append(str(p))
    backend=value.get('secret_backend','windows' if mode=='windows' else 'encrypted')
    if backend not in ('windows','encrypted') or (backend=='windows' and os.name!='nt'):
        raise FactoryError('RUNTIME_CONFIG','Choose a persistent secret backend supported by this OS')
    result=dict(value,host=host,port=port,storage=str(storage),backups=str(backups),allowed_roots=resolved,secret_backend=backend)
    for key in ('node','node_packages'):
        result[key]=str(absolute(key))
    result['git']=value.get('git','git')
    if value.get('public_url'):
        from urllib.parse import urlsplit
        u=urlsplit(value['public_url'])
        if u.scheme not in ('http','https') or not u.hostname or u.username or u.password or u.path not in ('','/') or u.query or u.fragment:raise FactoryError('RUNTIME_CONFIG','Public URL must be an HTTP(S) origin without credentials or path')
        result['public_url']=value['public_url'].rstrip('/')
    for key in ('git_hosts','ai_hosts'):
        entries=value.get(key,[])
        if not isinstance(entries,list) or any(not isinstance(x,str) for x in entries):raise FactoryError('RUNTIME_CONFIG','Invalid host list')
        result[key]=entries
    if backend=='encrypted':
        key=absolute('key_file')
        if key.is_relative_to(storage) or key.is_relative_to(backups):raise FactoryError('RUNTIME_CONFIG','Master key must stay outside data and backups')
        result['key_file']=str(key)
    return result

def load_environment():
    name=os.environ.get('MF_CONFIG_FILE')
    if not name:return None
    value=read(name)
    mapping={'storage':'MF_STORAGE','node':'MF_NODE','node_packages':'MF_NODE_PACKAGES','git':'MF_GIT','host':'MF_HOST','port':'MF_PORT','secret_backend':'MF_SECRET_BACKEND','key_file':'MF_SECRET_KEY_FILE','backups':'MF_BACKUPS','public_url':'MF_PUBLIC_URL'}
    for key,target in mapping.items():
        if key in value:os.environ.setdefault(target,str(value[key]))
    for key,target in (('allowed_roots','MF_ALLOWED_ROOTS'),('git_hosts','MF_GIT_HOSTS'),('ai_hosts','MF_AI_HOSTS')):
        os.environ.setdefault(target,json.dumps(value[key]))
    effective=dict(value)
    for key,target in mapping.items():
        if target in os.environ:effective[key]=int(os.environ[target]) if key=='port' else os.environ[target]
    for key,target in (('allowed_roots','MF_ALLOWED_ROOTS'),('git_hosts','MF_GIT_HOSTS'),('ai_hosts','MF_AI_HOSTS')):
        effective[key]=json.loads(os.environ[target])
    value=validate(effective,Path(name))
    if value['mode']=='server' and value['secret_backend']!='encrypted':raise FactoryError('RUNTIME_CONFIG','Server mode requires encrypted persistent credentials')
    for key,target in mapping.items():
        if key in value:os.environ[target]=str(value[key])

    return value

def main():
    p=argparse.ArgumentParser();p.add_argument('config',type=Path);args=p.parse_args()
    try:print(json.dumps(read(args.config),ensure_ascii=False));return 0
    except (FactoryError,OSError,ValueError):print('Invalid runtime configuration; check fields and paths.');return 1
if __name__=='__main__':raise SystemExit(main())
