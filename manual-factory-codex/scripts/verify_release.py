"""Verify an immutable release's tracked backend and optional built frontend."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]

def digest(data,name):
    if Path(name).suffix in ('.py','.cjs','.json','.js','.css','.html','.ts','.tsx'):
        data=data.replace(b'\r\n',b'\n')
    return hashlib.sha256(data).hexdigest()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--manifest',type=Path,default=ROOT/'release-manifests/v1.0.0.json')
    parser.add_argument('--ref',default='HEAD',help='Git ref, or : for staged content')
    parser.add_argument('--dist',type=Path,help='Optional existing frontend/dist to verify')
    args=parser.parse_args();manifest=json.loads(args.manifest.read_text(encoding='utf-8'))
    repo=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],cwd=ROOT,text=True).strip())
    prefix=ROOT.relative_to(repo).as_posix();errors=[]
    sources={**manifest['source_files'],**manifest.get('frontend_source_files',{})}
    for name,expected in sources.items():
        spec=(':'+prefix+'/'+name) if args.ref==':' else args.ref+':'+prefix+'/'+name
        result=subprocess.run(['git','show',spec],cwd=repo,capture_output=True)
        if result.returncode or digest(result.stdout,name)!=expected:errors.append(name)
    if args.dist:
        for name,expected in manifest['frontend_files'].items():
            file=args.dist/name
            if not file.is_file() or digest(file.read_bytes(),name)!=expected:errors.append('frontend/dist/'+name)
    if errors:raise SystemExit('Release fingerprint mismatch: '+', '.join(errors))
    print(json.dumps({'version':manifest['version'],'ref':args.ref,'source_files_verified':len(sources),'frontend_files_verified':len(manifest['frontend_files']) if args.dist else 0}))

if __name__=='__main__':main()
