"""Validate non-secret laptop configuration. Never accepts accounts or tokens."""
import argparse
import json
from pathlib import Path
from .errors import FactoryError
from .storage import authorized

KEYS={'storage','allowed_roots','node','node_packages'}


def validate(value):
    if not isinstance(value,dict) or set(value)!=KEYS:
        raise FactoryError('LOCAL_CONFIG','Configuration accepts only storage, allowed_roots, node and node_packages')
    if not isinstance(value['allowed_roots'],list) or not value['allowed_roots'] or len(value['allowed_roots'])>50:
        raise FactoryError('LOCAL_CONFIG','Choose 1 to 50 explicit source roots')
    for field in ('storage','node','node_packages'):
        if not isinstance(value[field],str) or not value[field].strip(): raise FactoryError('LOCAL_CONFIG','Paths must be nonempty strings')
    storage=Path(value['storage']).expanduser().absolute()
    for ancestor in [storage,*storage.parents]:
        if ancestor.is_symlink() or (hasattr(ancestor,'is_junction') and ancestor.is_junction()):
            raise FactoryError('LOCAL_CONFIG','Linked storage paths are not supported')
    roots=[]
    for root in value['allowed_roots']:
        if not isinstance(root,str) or not root.strip(): raise FactoryError('LOCAL_CONFIG','Invalid source root')
        path=authorized(root,[root])
        if path==Path(path.anchor): raise FactoryError('LOCAL_CONFIG','Do not authorize an entire drive')
        if storage.resolve().is_relative_to(path) or path.is_relative_to(storage.resolve()):
            raise FactoryError('LOCAL_CONFIG','Storage must be separate from source roots')
        roots.append(str(path))
    node=Path(value['node']).expanduser().resolve()
    packages=Path(value['node_packages']).expanduser().resolve()
    if not node.is_file() or not (packages/'marked/package.json').is_file():
        raise FactoryError('LOCAL_CONFIG','Choose an existing Node executable and package directory containing marked')
    return {'storage':str(storage.resolve()),'allowed_roots':roots,'node':str(node),'node_packages':str(packages)}


def save(path,value):
    value=validate(value)
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    # Exclusive creation avoids overwriting an existing setup accidentally.
    with path.open('x',encoding='utf-8') as output: json.dump(value,output,ensure_ascii=False,indent=2)
    return value


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config',type=Path)
    args=parser.parse_args()
    try:
        if args.config.stat().st_size>65536: raise FactoryError('LOCAL_CONFIG','Config exceeds 64 KiB')
        value=validate(json.loads(args.config.read_text(encoding='utf-8-sig')))
        print(json.dumps(value,ensure_ascii=True)); return 0
    except (FactoryError,OSError,ValueError):
        print(json.dumps({'error':'Invalid local configuration; check paths, permitted fields and file access'})); return 1


if __name__=='__main__': raise SystemExit(main())
