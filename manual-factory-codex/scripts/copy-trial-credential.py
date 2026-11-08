"""Copy the local trial login credential from Windows vault without displaying it."""
from pathlib import Path
import subprocess
import sys

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from manual_factory.ai_credentials import CredentialStore

vault=CredentialStore(root/'.local/trial-login-credential')
entry=vault.read('trial-admin') if vault.persistent else None
if not entry or not entry.get('token'):raise SystemExit('No saved trial credential. Start the trial service first.')
result=subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',
    '$credentialText=[Console]::In.ReadToEnd(); for($attempt=0;$attempt -lt 12;$attempt++){try{Set-Clipboard -Value $credentialText -ErrorAction Stop;exit 0}catch{Start-Sleep -Milliseconds 150}};exit 1'],
    input=entry['token'],text=True,capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
entry=None
if result.returncode:raise SystemExit('Clipboard unavailable. Run this command in your local Windows terminal.')
print('Trial login credential copied. Paste it into the login page.')
