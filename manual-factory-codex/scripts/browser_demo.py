"""Run the built workbench with ephemeral authentication and real browser tests."""
import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time
import httpx
from tests.support import fixture,png

p=argparse.ArgumentParser()
p.add_argument('--work',type=Path,required=True)
p.add_argument('--node',required=True)
p.add_argument('--node-packages',required=True)
p.add_argument('--playwright-module',required=True)
p.add_argument('--base-url',choices=['/','/help/'],default='/')
p.add_argument('--deployment-mode',choices=['development','windows','server'],default='development')
p.add_argument('--scenario',choices=['help-center','empty-list-caret','access-change-integration','cross-feature-integration','replacement-case','thousand-navigation','navigation-recovery','navigation','crop-image','paste-images','material-workspace','material-library','chapter-status','live-ai','shared-ai','download-feedback','template-center','ai-screenshots','ai-models','ai-services','source-deletion','import-modes','zip-import','workbench','scope-replace','image-upload','asset-gallery','source-toggle','authoring','image-library','ai-writing','word-templates','directory-collapse','directory-order','table-editing','editor-list-escape','editor-lists','chapter-title','ai-enhancements','private-git','git-servers','delivery-deletion','reference-risks','article-search','source-search','platform-settings','performance','users','project-deletion','cookie-session','project-details','external-links','link-return','save-status'],default='workbench')
a=p.parse_args()
if a.work.exists(): raise SystemExit('Choose a new browser-test work directory')
a.work=a.work.resolve(); source=fixture(a.work/'source')
if a.scenario=='thousand-navigation':
    for i in range(10):
        for j in range(10):
            folder=source/'docs'/f'm{i:02d}'/f's{j:02d}'
            folder.mkdir(parents=True,exist_ok=True)
            for k in range(10):
                (folder/f'a{k:02d}.md').write_text(f'---\ntitle: Article-{i:02d}-{j:02d}-{k:02d}\nslug: /scale/{i}/{j}/{k}\nsidebar_position: {k+1}\n---\n\nSynthetic content for navigation performance.\n',encoding='utf-8')
config=source/'docusaurus.config.js'
config.write_text(config.read_text().replace("baseUrl:'/'","baseUrl:"+repr(a.base_url)),encoding='utf-8')
(source/'docs/guide/complex.mdx').write_text('---\ntitle: "Complex fixture"\nslug: /complex\nsidebar_position: 2\n---\n\n<DemoWidget />\n',encoding='utf-8')
if a.scenario=='scope-replace':
    (source/'docs/guide/complex.mdx').write_text('---\ntitle: "Complex fixture"\nslug: /complex\nsidebar_position: 2\n---\n\n<DemoWidget title="standard">\nstandard component text.\n{"standard"}\n</DemoWidget>\n',encoding='utf-8')
    folder=source/'docs/guide/nested'
    folder.mkdir()
    (folder/'child.md').write_text('---\ntitle: "Nested child"\nslug: /nested-child\n---\n\nstandard child text standard.\n',encoding='utf-8')
    (folder/'other.md').write_text('---\ntitle: "Nested other"\nslug: /nested-other\n---\n\nOther nested text.\n',encoding='utf-8')
if a.scenario=='zip-import':
    import zipfile
    with zipfile.ZipFile(a.work/'upload.zip','w',zipfile.ZIP_DEFLATED) as archive:
        for file in source.rglob('*'):
            if file.is_file():archive.write(file,'manual/'+file.relative_to(source).as_posix())
replacement=a.work/'replacement.png'; replacement.write_bytes(png('#46745a'))
if a.scenario in ('asset-gallery','image-library'):
    from PIL import Image
    Image.new('RGB',(3000,800),'#46745a').save(source/'static/img/screen.png')
    (source/'static/img/other.png').write_bytes(png('#6c7291'))
    (source/'static/img/unused.png').write_bytes(png('#b7924f'))
    if a.scenario=='image-library': (source/'static/img/screen_thumb.png').write_bytes(png('#46745a'))
    nested=source/'docs/guide/nested';nested.mkdir()
    (nested/'child.md').write_text('---\ntitle: Nested article\nslug: /nested\n---\n\n![shared](/img/screen.png)\n',encoding='utf-8')
    (source/'docs/billing/price.md').write_text('---\ntitle: Billing\nslug: /billing\n---\n\n![billing](/img/other.png)\n',encoding='utf-8')
if a.scenario=='platform-settings':
    config.write_text(config.read_text().replace("title:","favicon:'favicon.ico',title:")+"\nmodule.exports.themeConfig={navbar:{logo:{src:'img/logo.svg',srcDark:'img/logo-dark.svg'}}};",encoding='utf-8')

token=secrets.token_urlsafe(32)
viewer_token=secrets.token_urlsafe(32)
env={**os.environ,'MF_STORAGE':str(a.work/'storage'),'MF_ALLOWED_ROOTS':json.dumps([str(source)]),
     'MF_ACCOUNTS':json.dumps([{'id':'browser-admin','role':'admin','token':token},{'id':'browser-viewer','role':'viewer','token':viewer_token}]),'MF_NODE':a.node,'MF_NODE_PACKAGES':a.node_packages,
     'FACTORY_PLAYWRIGHT_MODULE':a.playwright_module,'MF_DEPLOYMENT_MODE':a.deployment_mode}
if a.scenario=='private-git':env['MF_GIT_HOSTS']=json.dumps(['git.example.test'])
with socket.socket() as sock: sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
flags=getattr(subprocess,'CREATE_NO_WINDOW',0)
server_log=(a.work/'api.log').open('w',encoding='utf-8')
worker_log=(a.work/'worker.log').open('w',encoding='utf-8')
server=subprocess.Popen([sys.executable,'-m','uvicorn','manual_factory.api:create_app','--factory','--host','127.0.0.1','--port',str(port),'--no-access-log'],env=env,stdout=subprocess.DEVNULL,stderr=server_log,creationflags=flags)
worker=subprocess.Popen([sys.executable,'-m','manual_factory.worker','--poll-seconds','.2'],env=env,stdout=subprocess.DEVNULL,stderr=worker_log,creationflags=flags)
try:
    url=f'http://127.0.0.1:{port}'
    with httpx.Client(trust_env=False,headers={'X-Requested-With':'ManualFactory'}) as client:
        deadline=time.monotonic()+15
        while True:
            try:
                if client.get(url+'/health').status_code==200: break
            except httpx.ConnectError: pass
            if time.monotonic()>deadline: raise RuntimeError('API did not start')
            time.sleep(.1)
    # Browser credentials are generated for this isolated fixture only.
    from manual_factory.service import Service
    from manual_factory.settings import Settings,Principal
    accounts=tuple((entry['token'],Principal(entry['id'],entry['role'])) for entry in json.loads(env['MF_ACCOUNTS']))
    service=Service(Settings(a.work/'storage',accounts=accounts))
    password=secrets.token_urlsafe(24);viewer_password=secrets.token_urlsafe(24);system_password=secrets.token_urlsafe(24)
    service.users.bootstrap_system(system_password)
    service.users.reset(Principal('browser-admin','admin'),'browser-admin',password)
    service.users.reset(Principal('browser-admin','admin'),'browser-viewer',viewer_password)
    with httpx.Client(trust_env=False,headers={'X-Requested-With':'ManualFactory'}) as client:
        response=client.post(url+'/api/v1/auth/login',json={'username':'browser-admin','password':password});response.raise_for_status();token=response.cookies.get('manual_factory_session')
        client.cookies.clear()
        response=client.post(url+'/api/v1/auth/login',json={'username':'browser-viewer','password':viewer_password});response.raise_for_status();viewer_token=response.cookies.get('manual_factory_session')
    payload=json.dumps({'url':url,'token':token,'viewerToken':viewer_token,'password':password,'viewerPassword':viewer_password,'systemPassword':system_password,'source':str(source),'work':str(a.work),'replacement':str(replacement),'deploymentMode':a.deployment_mode,'python':sys.executable,'nodePackages':a.node_packages})
    if a.scenario in ('material-library','material-workspace'):
        from docx import Document
        import io,zipfile
        document=Document();document.add_heading('运营说明',1);document.add_paragraph('创建用户的说明。');document.add_paragraph('选择菜单',style='List Bullet');document.add_picture(io.BytesIO(png('blue')));document.add_paragraph('图1 用户管理')
        document.save(a.work/'library.docx')
        with zipfile.ZipFile(a.work/'library.zip','w',zipfile.ZIP_DEFLATED) as z:
            z.writestr('运营/说明.md','# 操作说明\n![截图](screen.png)');z.writestr('运营/screen.png',png('green'));z.writestr('unsupported.pdf',b'fixture')
        folder=a.work/'upload-folder';folder.mkdir();(folder/'guide.txt').write_text('文件夹正文',encoding='utf-8')
    print('Preview URL: '+url,flush=True)
    result=subprocess.run([a.node,'frontend/e2e/'+a.scenario+'.cjs'],input=payload,text=True,encoding='utf-8',env=env,capture_output=True,timeout=900 if a.scenario=='thousand-navigation' else 180,creationflags=flags)
    print(result.stdout)
    if result.returncode: print(result.stderr); raise SystemExit(result.returncode)
finally:
    for process in (worker,server):
        process.terminate()
        try: process.communicate(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.communicate()

    server_log.close();worker_log.close()
