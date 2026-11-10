"""Start a loopback trial; credentials use the Windows vault and optional clipboard."""
import json
import os
from pathlib import Path
import secrets
import re
import socket
import subprocess
import sys
import time
import httpx

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from manual_factory.ai_credentials import CredentialStore
work=root/'.local'
work.mkdir(exist_ok=True)
port=8765
with socket.socket() as probe:
    probe.bind(('127.0.0.1',port))
runtime=Path('C:/Users/leinao/.cache/codex-runtimes/codex-primary-runtime/dependencies')
source=Path('D:/Codex/UserManual/exports/heros-portal-docs-original-961cbea1-20261029')
vault=CredentialStore(work/'trial-login-credential')
saved=vault.read('trial-admin') if vault.persistent else None
token=os.environ.pop('MF_TRIAL_TOKEN',None) or (saved or {}).get('token') or secrets.token_urlsafe(32)
if not re.fullmatch(r'[A-Za-z0-9_-]{24,256}',token): raise RuntimeError('Invalid in-memory trial credential')
if vault.persistent:vault.write('trial-admin',{'token':token})
env={**os.environ,'MF_STORAGE':str(work/'trial-storage'),'MF_ALLOWED_ROOTS':json.dumps([str(source)]),
     'MF_GIT_HOSTS':os.environ.get('MF_GIT_HOSTS',json.dumps(['github.com'])),
     'MF_ACCOUNTS':json.dumps([{'id':'trial-admin','role':'admin','token':token}]),
     'MF_NODE':str(runtime/'node/bin/node.exe'),'MF_NODE_PACKAGES':str(runtime/'node/node_modules')}
flags=subprocess.CREATE_NO_WINDOW|subprocess.CREATE_NEW_PROCESS_GROUP
with (work/'trial-service.log').open('ab') as log:
    process=subprocess.Popen([sys.executable,'-m','manual_factory.launcher','--port',str(port)],cwd=root,
        env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=flags)
url=f'http://127.0.0.1:{port}'
status={'url':url,'pid':process.pid,'storage':env['MF_STORAGE']}
(work/'trial-status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
with httpx.Client(base_url=url,headers={'Authorization':'Bearer '+token},trust_env=False,timeout=240) as client:
    for attempt in range(100):
        try:
            if client.get('/health').is_success: break
        except httpx.ConnectError: pass
        if process.poll() is not None: raise RuntimeError('Service exited; inspect .local/trial-service.log')
        time.sleep(.2)
    else: raise RuntimeError('Service startup timed out')
    current_account=client.get('/api/v1/me')
    if current_account.status_code==401:
        # Managed accounts may intentionally disable the original bootstrap
        # identity. Keep the service running and do not copy an unusable token
        # or silently re-enable that identity.
        status.update(authenticated=False,frontend_ready=client.get('/').is_success,
                      credential_copied=False,login_required=True,
                      login_note='启动凭证对应账户不可用，请使用已启用账户的用户名和密码登录。')
        (work/'trial-status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
        print(json.dumps(status))
        raise SystemExit(0)
    current_account.raise_for_status()
    clipboard=subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',
                    '$credentialText=[Console]::In.ReadToEnd(); for($attempt=0;$attempt -lt 12;$attempt++){try{Set-Clipboard -Value $credentialText -ErrorAction Stop;exit 0}catch{Start-Sleep -Milliseconds 150}};exit 1'],
                   input=token,text=True,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
    status['credential_copied']=clipboard.returncode==0
    if not status['credential_copied']:status['credential_copy_command']='.venv/Scripts/python.exe scripts/copy-trial-credential.py'
    baselines=client.get('/api/v1/baselines');baselines.raise_for_status()
    entries=baselines.json()
    if not entries:
        response=client.post('/api/v1/sources/import/local',json={'display_name':'BitaHub 标准手册（试用基线）','directory':str(source)})
        response.raise_for_status();baseline={'id':response.json()['baseline_id']}
    else: baseline=entries[0]
    projects=client.get('/api/v1/projects');projects.raise_for_status()
    if not projects.json():
        response=client.post('/api/v1/projects',json={'name':'我的第一个试用项目','baseline_id':baseline['id'],'platform_name':'BitaHub'})
        response.raise_for_status();status['project_id']=response.json()['id']
    else: status['project_id']=projects.json()[0]['id']
    status['authenticated']=client.get('/api/v1/me').is_success
    status['frontend_ready']=client.get('/').is_success
(work/'trial-status.json').write_text(json.dumps(status,indent=2),encoding='utf-8')
print(json.dumps(status))
