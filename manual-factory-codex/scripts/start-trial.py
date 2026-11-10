"""Start a loopback trial; uses account/password login."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import httpx

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
work=root/'.local'
work.mkdir(exist_ok=True)
port=8765
with socket.socket() as probe:
    probe.bind(('127.0.0.1',port))
runtime=Path('C:/Users/leinao/.cache/codex-runtimes/codex-primary-runtime/dependencies')
source=Path('D:/Codex/UserManual/exports/heros-portal-docs-original-961cbea1-20261029')
env={**os.environ,'MF_STORAGE':str(work/'trial-storage'),'MF_ALLOWED_ROOTS':json.dumps([str(source)]),
     'MF_GIT_HOSTS':os.environ.get('MF_GIT_HOSTS',json.dumps(['github.com'])),
     'MF_ACCOUNTS':'[]',
     'MF_NODE':str(runtime/'node/bin/node.exe'),'MF_NODE_PACKAGES':str(runtime/'node/node_modules')}
flags=subprocess.CREATE_NO_WINDOW|subprocess.CREATE_NEW_PROCESS_GROUP
with (work/'trial-service.log').open('ab') as log:
    process=subprocess.Popen([sys.executable,'-m','manual_factory.launcher','--port',str(port)],cwd=root,
        env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=flags)
url=f'http://127.0.0.1:{port}'
status={'url':url,'pid':process.pid,'storage':env['MF_STORAGE']}
(work/'trial-status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
with httpx.Client(base_url=url,trust_env=False,timeout=30) as client:
    for attempt in range(100):
        try:
            if client.get('/health').is_success: break
        except httpx.ConnectError: pass
        if process.poll() is not None: raise RuntimeError('Service exited; inspect .local/trial-service.log')
        time.sleep(.2)
    else: raise RuntimeError('Service startup timed out')
    status.update(frontend_ready=client.get('/').is_success,login_required=True,login_method='password')
(work/'trial-status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
print(json.dumps(status))
