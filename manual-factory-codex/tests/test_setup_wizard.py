import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which('pwsh') and os.environ.get('FACTORY_TEST_NODE'),'PowerShell and trusted Node required')
class SetupWizardTests(unittest.TestCase):
    def test_real_powershell_wizard_and_check_only(self):
        workspace=Path(__file__).resolve().parents[1]
        shell=shutil.which('pwsh')
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'中文手册';source.mkdir()
            storage=root/'项目存储';config=root/'配置/settings.json'
            command=[shell,'-NoProfile','-File',str(workspace/'scripts/configure-local.ps1'),'-Python',sys.executable,'-ConfigFile',str(config)]
            answers='\n'.join([str(source),str(storage),os.environ['FACTORY_TEST_NODE'],os.environ['FACTORY_TEST_PACKAGES']])+'\n'
            result=subprocess.run(command,input=answers,capture_output=True,text=True,encoding='utf-8',timeout=30,cwd=workspace)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            saved=config.read_bytes()
            value=json.loads(saved.decode('utf-8-sig'))
            self.assertEqual(value['allowed_roots'],[str(source)])
            repeat=subprocess.run(command,input=answers,capture_output=True,text=True,encoding='utf-8',timeout=30,cwd=workspace)
            self.assertNotEqual(repeat.returncode,0)
            self.assertEqual(config.read_bytes(),saved)
            with socket.socket() as probe:
                probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
            check=[shell,'-NoProfile','-File',str(workspace/'scripts/start-local.ps1'),'-Python',sys.executable,'-ConfigFile',str(config),'-Port',str(port),'-CheckOnly']
            result=subprocess.run(check,capture_output=True,text=True,encoding='utf-8',timeout=30,cwd=workspace)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('"ready": true',result.stdout)
            self.assertFalse(storage.exists(),'Check-only must not create storage or start application')
            with socket.socket() as listener:
                listener.bind(('127.0.0.1',port));listener.listen()
                blocked=subprocess.run(check,capture_output=True,text=True,encoding='utf-8',timeout=30,cwd=workspace)
                self.assertNotEqual(blocked.returncode,0)
