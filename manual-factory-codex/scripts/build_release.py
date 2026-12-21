"""Build allowlisted delivery artifacts; no user data or credentials are copied."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from manual_factory import __version__
from manual_factory.database import SCHEMA_VERSION

VERSION=(ROOT/'VERSION').read_text(encoding='utf-8').strip()
if VERSION != __version__: raise RuntimeError('Release VERSION does not match backend version')
def run(args,**kwargs):subprocess.run([str(a) for a in args],check=True,**kwargs)
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def tracked_source(folder,target,exclude=()):
    names=subprocess.check_output(['git','ls-files','-z','--',folder],cwd=ROOT).decode('utf-8').split('\0')
    for name in filter(None,names):
        relative=Path(name).relative_to(folder)
        if any(part in exclude for part in relative.parts) or name.endswith('.tsbuildinfo'):continue
        destination=target/relative;destination.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(ROOT/name,destination)

def source(target):
    tracked_source('manual_factory',target/'manual_factory')
    shutil.copytree(ROOT/'frontend/dist',target/'frontend/dist')
def archive(directory,target):
    with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as out:
        for path in sorted(directory.rglob('*')):
            if path.is_file():out.write(path,path.relative_to(directory).as_posix())
def download(url,target,expected=None):
    import httpx
    if not target.exists():
        with httpx.Client(follow_redirects=True,trust_env=False,timeout=120) as client,client.stream('GET',url) as response:
            response.raise_for_status()
            with target.open('wb') as output:
                for chunk in response.iter_bytes():output.write(chunk)
    if expected and sha(target)!=expected:raise RuntimeError('Runtime checksum mismatch: '+target.name)
    return sha(target)
def extract(path,target):
    target.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if not (target/name).resolve().is_relative_to(target.resolve()):raise RuntimeError('Invalid runtime archive path')
        archive.extractall(target)
def windows(output,cache):
    if os.name!='nt':raise RuntimeError('Build the Windows installer on Windows')
    lock=json.loads((ROOT/'deploy/runtime-lock.json').read_text())
    stage=output/'windows-payload'
    if stage.exists():raise RuntimeError('Choose a new output directory')
    stage.mkdir();source(stage/'app')
    for item in lock['runtimes']:
        path=cache/item['filename'];download(item['url'],path,item['sha256'])
        target=stage/'runtime'/item['name'];extract(path,target)
        if item.get('strip_root'):
            nested=target/item['strip_root']
            for child in list(nested.iterdir()):shutil.move(str(child),target/child.name)
            nested.rmdir()
    python=stage/'runtime/python'
    for path in python.glob('*._pth'):
        path.write_text('python314.zip\n.\nsite-packages\n../../app\nimport site\n',encoding='utf-8')
    environment={**os.environ,'PIP_INDEX_URL':'https://pypi.org/simple','PIP_EXTRA_INDEX_URL':'','PIP_CONFIG_FILE':os.devnull}
    run([sys.executable,'-m','pip','install','--disable-pip-version-check','--only-binary=:all:','--python-version','3.14','--implementation','cp','--abi','cp314','--platform','win_amd64','--no-compile','--target',python/'site-packages','-r',ROOT/'requirements-release.txt'],env=environment)
    marked=ROOT/'frontend/node_modules/marked'
    if not marked.exists():raise RuntimeError('Install frontend dependencies first')
    shutil.copytree(marked,stage/'runtime/node/node_modules/marked')
    shutil.copy2(ROOT/'deploy/windows/uninstall.ps1',stage/'uninstall.ps1')
    shutil.copy2(ROOT/'docs/DEPLOYMENT.md',stage/'DEPLOYMENT.md')
    for name in ('RELEASE_V1_2_0.md','SERVER_UPGRADE_V1_2_0.md'):
        shutil.copy2(ROOT/'docs'/name,stage/name)
    shutil.copy2(ROOT/'deploy/runtime-lock.json',stage/'runtime-lock.json')
    compiler=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    references=['System.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Web.Extensions.dll','Microsoft.CSharp.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll']
    command=[compiler,'/nologo','/target:winexe','/codepage:65001',*['/r:'+r for r in references]]
    run(command+['/out:'+str(stage/'ManualManager.exe'),ROOT/'deploy/windows/Launcher.cs'])
    (stage/'release.json').write_text(json.dumps(dict(version=VERSION,schema=SCHEMA_VERSION,platform='windows-x64',files={p.relative_to(stage).as_posix():sha(p) for p in stage.rglob('*') if p.is_file()}),indent=2))
    portable=output/('ManualManager-'+VERSION+'-windows-x64.zip');archive(stage,portable)
    setup=output/'setup-stage';setup.mkdir();shutil.copy2(portable,setup/'payload.zip')
    code=(ROOT/'deploy/windows/Setup.cs').read_text(encoding='utf-8').replace('__PAYLOAD_SHA__',sha(portable)).replace('__RELEASE_VERSION__',VERSION)
    (setup/'Setup.cs').write_text(code,encoding='utf-8')
    run(command+['/out:'+str(setup/'Setup.exe'),setup/'Setup.cs'])
    installer=output/('ManualManager-'+VERSION+'-setup.exe')
    sed='''[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=0
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName={installer}
FriendlyName=Manual Manager {version}
AppLaunched=Setup.exe
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles
[Strings]
FILE0="Setup.exe"
FILE1="payload.zip"
[SourceFiles]
SourceFiles0={directory}\\
[SourceFiles0]
%FILE0%=
%FILE1%=
'''.format(installer=installer,version=VERSION,directory=setup)
    specification=setup/'installer.sed';specification.write_text(sed,encoding='ascii')
    flags=getattr(subprocess,'CREATE_NO_WINDOW',0)
    run([Path(os.environ['WINDIR'])/'System32/iexpress.exe','/N','/Q',specification],creationflags=flags)
    if not installer.exists():raise RuntimeError('Installer output was not created')
    return [installer,portable]
def compose(output):
    stage=output/'compose';stage.mkdir()
    tracked_source('manual_factory',stage/'manual_factory')
    tracked_source('frontend',stage/'frontend',exclude=('node_modules','dist','e2e'))
    tracked_source('deploy',stage/'deploy',exclude=('windows',))
    for name in ('Dockerfile','.dockerignore','requirements-release.txt','VERSION'):shutil.copy2(ROOT/name,stage/name)
    shutil.copy2(ROOT/'docs/DEPLOYMENT.md',stage/'DEPLOYMENT.md')
    for name in ('RELEASE_V1_2_0.md','SERVER_UPGRADE_V1_2_0.md'):
        shutil.copy2(ROOT/'docs'/name,stage/name)
    result=output/('ManualManager-'+VERSION+'-compose.zip');archive(stage,result);return [result]
def main():
    p=argparse.ArgumentParser();p.add_argument('--output',type=Path,required=True);p.add_argument('--windows',action='store_true');p.add_argument('--compose',action='store_true');p.add_argument('--cache',type=Path,default=ROOT/'.poc/release-downloads');args=p.parse_args()
    status=subprocess.run(['git','status','--porcelain','--untracked-files=normal','--','.'],cwd=ROOT,capture_output=True,text=True,check=True)
    if status.stdout.strip():raise RuntimeError('Build releases from a clean checkout of the release tag; preserve or commit local work first')
    output=args.output.resolve();output.mkdir(parents=True,exist_ok=True);args.cache.mkdir(parents=True,exist_ok=True)
    artifacts=[]
    if args.windows:artifacts+=windows(output,args.cache.resolve())
    if args.compose:artifacts+=compose(output)
    (output/'SHA256SUMS').write_text(''.join(sha(path)+'  '+path.name+'\n' for path in artifacts))
    print(json.dumps({'artifacts':[str(p) for p in artifacts]}))
if __name__=='__main__':main()
