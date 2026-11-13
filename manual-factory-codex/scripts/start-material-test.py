"""Start the material API and parser worker on loopback with a dedicated, non-production database."""
import argparse
import json
import os
from pathlib import Path
import socket
import shutil
import subprocess
import sys
import time

import httpx

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=8766)
parser.add_argument('--node',default=shutil.which('node'))
parser.add_argument('--node-packages',default=str(root/'frontend'/'node_modules'))
args = parser.parse_args()
work = root / '.local' / 'material-phase1'
work.mkdir(parents=True, exist_ok=True)
with socket.socket() as probe:
    probe.bind(('127.0.0.1', args.port))
# Do not inherit a production config, account token, key file or source root.
env = {k:v for k,v in os.environ.items() if not k.startswith('MF_')}
env.update(MF_STORAGE=str(work/'storage'), MF_ACCOUNTS='[]', MF_ALLOWED_ROOTS='[]',
           MF_SECRET_BACKEND='memory', PYTHONUTF8='1')
if args.node:env.update(MF_NODE=args.node,MF_NODE_PACKAGES=args.node_packages)
flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if os.name=='nt' else 0
with (work/'api.log').open('ab') as log:
    process = subprocess.Popen([sys.executable,'-m','uvicorn','manual_factory.api:create_app',
        '--factory','--host','127.0.0.1','--port',str(args.port),'--no-access-log'],
        cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
        creationflags=flags)
url = f'http://127.0.0.1:{args.port}'
try:
    with httpx.Client(base_url=url,trust_env=False,timeout=5) as client:
        for _ in range(100):
            try:
                if client.get('/health').is_success:
                    break
            except httpx.ConnectError:
                pass
            if process.poll() is not None:
                raise RuntimeError('API exited; inspect .local/material-phase1/api.log')
            time.sleep(.2)
        else:
            raise RuntimeError('Local API startup timed out')
    with (work/'material-worker.log').open('ab') as log:
        worker=subprocess.Popen([sys.executable,'-m','manual_factory.material_worker'],cwd=root,env=env,
            stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=flags)
    time.sleep(.3)
    if worker.poll() is not None:raise RuntimeError('Material worker exited; inspect material-worker.log')
    with (work/'export-worker.log').open('ab') as log:
        export_worker=subprocess.Popen([sys.executable,'-m','manual_factory.worker'],cwd=root,env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=flags)
    time.sleep(.3)
    if export_worker.poll() is not None:raise RuntimeError('Export worker exited')
    status = dict(export_worker_pid=export_worker.pid,url=url, docs=url+'/docs', pid=process.pid, worker_pid=worker.pid, storage=env['MF_STORAGE'],
                  scope='material-local-only', worker_started=True)
    (work/'status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
    print(json.dumps(status))
except Exception:
    if 'export_worker' in locals():export_worker.terminate();export_worker.wait(timeout=10)
    if 'worker' in locals():worker.terminate();worker.wait(timeout=10)
    process.terminate()
    process.wait(timeout=10)
    raise
