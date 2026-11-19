"""Isolated release checks. Uses generated credentials and synthetic documentation only."""
import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time
import zipfile
import io

import httpx

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from tests.support import fixture


def run(args,**kwargs):
    result=subprocess.run([str(x) for x in args],capture_output=True,text=True,encoding='utf-8',**kwargs)
    if result.returncode:raise RuntimeError('Release command failed: '+result.stdout+result.stderr)
    return result.stdout


def exercise(url,password,source):
    client=httpx.Client(base_url=url,trust_env=False,timeout=30,headers={'Origin':url})
    def request(method,path,body=None):
        response=client.request(method,'/api/v1'+path,json=body)
        response.raise_for_status();return response.json()
    request('POST','/auth/login',{'username':'systemuser','password':password})
    directory=Path(source) if Path(source).exists() else ROOT/'imports/fixture'
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as archive:
        for path in directory.rglob('*'):
            if path.is_file():archive.write(path,'manual/'+path.relative_to(directory).as_posix())
    capabilities=request('GET','/runtime/capabilities')
    if capabilities['deployment_mode']=='windows':
        assert capabilities['source_import_methods']==['local','git']
        denied=client.post('/api/v1/sources/import/zip',params={'display_name':'Blocked ZIP'},content=stream.getvalue(),headers={'Content-Type':'application/zip'})
        assert denied.status_code==403 and denied.json()['error']['code']=='IMPORT_METHOD_DISABLED'
        baseline=request('POST','/sources/import/local',{'display_name':'Release smoke fixture','directory':str(source)})
    else:
        assert capabilities['deployment_mode']=='server' and capabilities['source_import_methods']==['zip','git']
        denied=client.post('/api/v1/sources/import/local',json={'display_name':'Blocked local','directory':str(source)})
        assert denied.status_code==403 and denied.json()['error']['code']=='IMPORT_METHOD_DISABLED'
        response=client.post('/api/v1/sources/import/zip',params={'display_name':'Release smoke fixture'},content=stream.getvalue(),headers={'Content-Type':'application/zip'})
        response.raise_for_status();baseline=response.json();assert baseline['source_type']=='zip'
    project=request('POST','/projects',{'name':'Release smoke','baseline_id':baseline['baseline_id']})
    job=request('POST','/projects/'+project['id']+'/exports',{'expected_revision':1,'outputs':['zip','docx']})
    deadline=time.monotonic()+90
    while time.monotonic()<deadline:
        result=request('GET','/exports/'+job['id'])
        if result['state'] not in ('queued','running'):break
        time.sleep(.5)
    assert result['state']=='succeeded',result
    for kind in ('zip','docx'):
        response=client.get('/api/v1/exports/'+job['id']+'/artifacts/'+kind);response.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert archive.testzip() is None
            assert ('word/document.xml' in archive.namelist()) if kind=='docx' else any(n.endswith('.md') for n in archive.namelist())
    fake='sk-'+secrets.token_hex(20)
    request('POST','/ai/connections',dict(name='Release smoke shared fixture',provider='custom',base_url='https://93.184.216.34/v1',api_key=fake,models=['model-a'],default_model='model-a',enabled=True))
    status=request('GET','/ai/config')
    assert status['configured'] and status['credential_storage']=='encrypted_store',status
    return client,project['id'],fake


def portable(package,work):
    from manual_factory.encrypted_secrets import create_key
    from manual_factory.launcher import stop_tree
    work.mkdir(parents=True)
    source=fixture(work/'imports/fixture');key=work/'keys/master.key';create_key(key)
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    config=work/'runtime.json';python=package/'runtime/python/python.exe'
    value=dict(format=1,mode='windows',storage=str(work/'data'),backups=str(work/'backups'),allowed_roots=[str(work/'imports')],host='127.0.0.1',port=port,node=str(package/'runtime/node/node.exe'),node_packages=str(package/'runtime/node/node_modules'),git=str(package/'runtime/git/cmd/git.exe'),secret_backend='encrypted',key_file=str(key))
    password=secrets.token_urlsafe(24)
    env={k:v for k,v in os.environ.items() if not k.startswith('MF_') and k not in ('PYTHONPATH','PYTHONHOME')}
    env.update(MF_CONFIG_FILE=str(config),PYTHONUTF8='1',PATH=os.environ['WINDIR']+'/System32')
    def command(operation,**kwargs):return run([python,'-m','manual_factory.deployment',*operation,'--config',config],env=env,cwd=package/'app',**kwargs)
    command(['setup-stdin'],input=json.dumps({'config':value,'password':password}))
    command(['doctor'])
    with (work/'service.log').open('w') as log:
        process=subprocess.Popen([python,'-m','manual_factory.launcher'],env=env,cwd=package/'app',stdout=log,stderr=log)
        try:
            url='http://127.0.0.1:'+str(port)
            for _ in range(120):
                try:
                    if httpx.get(url+'/health',trust_env=False,timeout=.5).status_code==200:break
                except httpx.HTTPError:pass
                if process.poll() is not None:raise RuntimeError('Bundled launcher exited: '+(work/'service.log').read_text(encoding='utf-8'))
                time.sleep(.25)
            else:raise RuntimeError('Packaged service did not become healthy')
            client,pid,fake=exercise(url,password,source)
            command(['maintenance-on'])
            response=client.post(url+'/api/v1/projects',json={'name':'Blocked','baseline_id':'b'},headers={'Origin':url})
            assert response.status_code==503,response.text
            busy=subprocess.run([python,'-m','manual_factory.deployment','backup','--config',config,'--offline'],env=env,cwd=package/'app',capture_output=True,text=True)
            assert busy.returncode!=0 and 'RUNTIME_BUSY' in busy.stdout,busy.stdout
        finally:stop_tree(process)
    backup=json.loads(command(['prepare-upgrade','--offline']))['backup']
    command(['migrate','--backup',backup,'--offline'])
    restored=work/'restored';command(['rollback','--backup',backup,'--destination',restored,'--offline'])
    assert (restored/'factory.sqlite3').exists() and (work/'data/factory.sqlite3').exists()
    command(['maintenance-off'])
    assert fake.encode() not in (restored/'credentials.sqlite3').read_bytes()
    # Native process ownership must start/stop the entire API/worker process tree.
    run([package/'ManualManager.exe','--smoke',config],env=env,timeout=60)
    # The encrypted credential survives a separate interpreter and the restored data pointer.
    # Actor identifiers are UUIDs; inspect the encrypted records through the database instead.
    check="import sqlite3,os;from manual_factory.settings import Settings;from manual_factory.encrypted_secrets import EncryptedSecrets;s=Settings.from_env();c=sqlite3.connect(s.storage/'credentials.sqlite3');rows=c.execute('SELECT namespace,actor FROM credentials').fetchall();assert rows;assert EncryptedSecrets(s.storage,rows[0][0],os.environ['MF_SECRET_KEY_FILE']).read(rows[0][1])"
    run([python,'-c',check],env=env,cwd=package/'app')
    client.close()
    print(json.dumps(dict(platform='windows',startup=True,exports=['zip','docx'],maintenance=True,online_backup_rejected=True,migration=True,rollback=True,encrypted_restart=True,native_process_tree=True)))


def container(work):
    deploy=ROOT/'deploy';work.mkdir(parents=True,exist_ok=True)
    fixture(ROOT/'imports/fixture')
    password=secrets.token_urlsafe(24)
    def compose(*args,**kwargs):return run(['docker','compose','-f','compose.yaml',*args],cwd=deploy,**kwargs)
    def manage(*args):return run(['sh','manage.sh',*args],cwd=deploy)
    compose('build')
    for directory in ('data','backups','imports','secrets','restores'):(ROOT/directory).mkdir(exist_ok=True)
    compose('run','--rm','--no-deps','initialize','--password-stdin',input=password+'\n')
    compose('up','-d','--wait','api','worker')
    client=None
    try:
        client,pid,fake=exercise('http://127.0.0.1:'+os.environ.get('MF_HTTP_PORT','8765'),password,'/imports/fixture')
        compose('restart','api');compose('up','-d','--wait','api','worker')
        response=client.get('/api/v1/ai/config');response.raise_for_status();assert response.json()['configured']
        assert fake.encode() not in (ROOT/'data/credentials.sqlite3').read_bytes()
        manage('backup')
        pointer=json.loads((ROOT/'backups/latest-upgrade.json').read_text())['backup']
        manage('upgrade','manual-manager:0.6.23')
        manage('rollback',pointer,'manual-manager:0.6.23')
        response=client.get('/api/v1/projects');response.raise_for_status();assert any(p['id']==pid for p in response.json())
        response=client.get('/api/v1/ai/config');response.raise_for_status();assert response.json()['configured']
        print(json.dumps(dict(platform='linux-compose',startup=True,exports=['zip','docx'],encrypted_restart=True,backup=True,upgrade=True,rollback=True,cookie_restart=True)))
    finally:
        if client:client.close()
        compose('down')


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--package',type=Path);parser.add_argument('--work',type=Path,required=True);parser.add_argument('--compose',action='store_true');args=parser.parse_args()
    if args.compose:container(args.work.resolve())
    else:portable(args.package.resolve(),args.work.resolve())
