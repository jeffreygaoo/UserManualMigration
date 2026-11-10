"""Real loopback HTTP and independent worker-process integration demo."""
import argparse
import base64
import io
import json
import os
import secrets
import socket
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import httpx
from manual_factory.storage import atomic_json
from tests.support import fixture,png

p=argparse.ArgumentParser()
p.add_argument('--work',type=Path,required=True)
p.add_argument('--node',required=True)
p.add_argument('--node-packages',required=True)
a=p.parse_args()
if a.work.exists(): raise SystemExit('Choose a new demo directory')
a.work=a.work.resolve()
source=fixture(a.work/'source')
token=secrets.token_urlsafe(32)  # Ephemeral account only; never written to logs or disk.
env={**os.environ,'MF_STORAGE':str(a.work/'storage'),'MF_ALLOWED_ROOTS':json.dumps([str(source)]),
     'MF_ACCOUNTS':json.dumps([{'id':'demo-admin','role':'admin','token':token}]),
     'MF_NODE':a.node,'MF_NODE_PACKAGES':a.node_packages}
with socket.socket() as sock:
    sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
flags=getattr(subprocess,'CREATE_NO_WINDOW',0)
server=subprocess.Popen([sys.executable,'-m','uvicorn','manual_factory.api:create_app','--factory','--host','127.0.0.1','--port',str(port),'--no-access-log'],
    env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,creationflags=flags)
try:
    with httpx.Client(base_url=f'http://127.0.0.1:{port}',headers={'Authorization':'Bearer '+token},trust_env=False,timeout=30) as client:
        deadline=time.monotonic()+15
        while True:
            try:
                if client.get('/health').status_code==200: break
            except httpx.ConnectError: pass
            if time.monotonic()>deadline: raise RuntimeError('Local API did not start')
            time.sleep(.1)
        from manual_factory.service import Service
        from manual_factory.settings import Settings,Principal
        password=secrets.token_urlsafe(24)
        service=Service(Settings(a.work/'storage',accounts=((token,Principal('demo-admin','admin')),)))
        service.users.reset(Principal('demo-admin','admin'),'demo-admin',password)
        response=client.post('/api/v1/auth/login',json={'username':'demo-admin','password':password});response.raise_for_status()
        client.headers['Authorization']='Bearer '+response.cookies.get('manual_factory_session')
        def call(method,path,data=None,expected=200):
            response=client.request(method,'/api/v1'+path,json=data)
            if response.status_code!=expected: raise RuntimeError('API '+path+' failed: '+str(response.status_code))
            return response.json()
        imported=call('POST','/sources/import/local',{'display_name':'Synthetic HTTP demo','directory':str(source)},201)
        project=call('POST','/projects',{'name':'HTTP Demo Manual','baseline_id':imported['baseline_id'],'remove_modules':['billing']},201)
        tree=call('GET','/projects/'+project['id']+'/tree')
        doc=next(d for m in tree['modules'] for d in m['documents'] if d['slug']=='/start')
        call('PUT','/projects/'+project['id']+'/docs/'+doc['id'],{'expected_revision':1,'content':'## Project instructions\n\nHTTP demo text.\n\n![Screen](/img/screen.png)'})
        image=png('#326b54')
        call('POST','/projects/'+project['id']+'/assets',{'expected_revision':2,'resource':'static/img/screen.png','data_base64':base64.b64encode(image).decode()},201)
        job=call('POST','/projects/'+project['id']+'/exports',{'expected_revision':3,'outputs':['zip','docx']},202)
        # Exercise the actual independent worker command, not an in-process queue shortcut.
        subprocess.run([sys.executable,'-m','manual_factory.worker','--once'],env=env,check=True,capture_output=True,timeout=60,creationflags=flags)
        result=call('GET','/exports/'+job['id'])
        if result['state']!='succeeded': raise RuntimeError('Demo export did not succeed')
        zip_response=client.get('/api/v1/exports/'+job['id']+'/artifacts/zip'); zip_response.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(zip_response.content)) as archive:
            assert b'HTTP demo text' in archive.read(doc['file'])
            assert archive.read('static/img/screen.png')==image
            assert 'docs/billing/price.md' not in archive.namelist()
        word_response=client.get('/api/v1/exports/'+job['id']+'/artifacts/docx'); word_response.raise_for_status()
        from docx import Document
        word=Document(io.BytesIO(word_response.content))
        assert len(word.inline_shapes)==1
        assert any('HTTP demo text' in p.text for p in word.paragraphs)
        report={'transport':'real_loopback_http','worker':'separate_process','source_id':imported['source_id'],
                'project_id':project['id'],'job_id':job['id'],'snapshot_id':job['revision_id'],
                'state':result['state'],'zip_download_status':zip_response.status_code,'docx_download_status':word_response.status_code,
                'chapters':1,'images':len(word.inline_shapes),'build_validation':'not_run_no_sandbox','visual_qa':'not_run'}
        atomic_json(a.work/'report.json',report)
        print(json.dumps(report,indent=2))
finally:
    server.terminate()
    try: server.communicate(timeout=5)
    except subprocess.TimeoutExpired: server.kill(); server.communicate()
