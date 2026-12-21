import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
import zipfile
from unittest.mock import patch
from fastapi.testclient import TestClient
from manual_factory.api import create_app
from manual_factory.settings import Settings,Principal
from manual_factory.errors import FactoryError
from tests.support import fixture


class ImportCapabilitiesTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.source=fixture(self.root/'source')
    def tearDown(self):self.temp.cleanup()
    def client(self,mode):
        settings=Settings(self.root/mode,allowed_roots=(self.source,),accounts=(('a'*32,Principal('admin','admin')),),deployment_mode=mode)
        app=create_app(settings)
        with app.state.service.db.transaction() as con:con.execute('INSERT OR REPLACE INTO user_sessions VALUES(?,?,?)',(hashlib.sha256(('a'*32).encode()).hexdigest(),'admin',time.time()+3600))
        return TestClient(app,headers={'Authorization':'Bearer '+'a'*32,'X-Requested-With':'ManualFactory'})
    def test_authenticated_capabilities_are_explicit_and_not_client_selectable(self):
        for prd_enabled in (True, False):
            with patch.dict(os.environ, {'MF_ENABLE_MATERIALS': '0', 'MF_ENABLE_PRD': '1' if prd_enabled else '0', 'MF_COMPAT_READONLY': '0'}):
                for mode, methods in (('windows', ['local', 'git']), ('server', ['zip', 'git']), ('development', ['local', 'zip', 'git'])):
                    with self.subTest(mode=mode, prd_enabled=prd_enabled), self.client(mode) as client:
                        response = client.get('/api/v1/runtime/capabilities?deployment_mode=other')
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.json(), {
                            'deployment_mode': mode,
                            'source_import_methods': methods,
                            'material_enabled': False,
                            'prd_enabled': prd_enabled,
                            'compat_readonly': False,
                        })
                        self.assertEqual(client.get('/api/v1/runtime/capabilities', headers={'Authorization': 'Bearer bad'}).status_code, 401)
    def test_material_feature_paused_by_default_and_can_be_restored(self):
        with patch.dict(os.environ,{'MF_ENABLE_MATERIALS':'0'}):
            with self.client('development') as client:
                for method,path in (('get','/materials'),('post','/material-projects'),('put','/material-projects/prj_'+'0'*32+'/content')):
                    response=getattr(client,method)('/api/v1'+path)
                    self.assertEqual(response.status_code,403,response.text)
                    self.assertEqual(response.json()['error']['code'],'FEATURE_DISABLED')
                self.assertEqual(client.get('/api/v1/projects').status_code,200)
        with patch.dict(os.environ,{'MF_ENABLE_MATERIALS':'true'}):
            with self.client('development') as client:
                self.assertTrue(client.get('/api/v1/runtime/capabilities').json()['material_enabled'])
                self.assertEqual(client.get('/api/v1/material-projects').status_code,200)

    def test_windows_allows_directory_and_blocks_zip_before_reading_or_import(self):
        with self.client('windows') as client:
            response=client.post('/api/v1/sources/import/local',json={'display_name':'Local','directory':str(self.source)})
            self.assertEqual(response.status_code,201,response.text)
            with patch('manual_factory.zip_import.import_zip') as importer:
                response=client.post('/api/v1/sources/import/zip?display_name=ZIP',content=b'invalid',headers={'Content-Type':'application/zip'})
                self.assertEqual(response.status_code,403);self.assertEqual(response.json()['error']['code'],'IMPORT_METHOD_DISABLED');importer.assert_not_called()
    def test_server_blocks_directory_even_if_authorized_and_allows_zip(self):
        with self.client('server') as client:
            response=client.post('/api/v1/sources/import/local',json={'display_name':'Local','directory':str(self.source)})
            self.assertEqual(response.status_code,403);self.assertEqual(response.json()['error']['code'],'IMPORT_METHOD_DISABLED')
            stream=io.BytesIO()
            with zipfile.ZipFile(stream,'w') as archive:
                for path in self.source.rglob('*'):
                    if path.is_file():archive.write(path,path.relative_to(self.source).as_posix())
            response=client.post('/api/v1/sources/import/zip?display_name=ZIP',content=stream.getvalue(),headers={'Content-Type':'application/zip'})
            self.assertEqual(response.status_code,201,response.text)
    def test_service_cannot_bypass_policy(self):
        with self.client('windows') as client:
            with self.assertRaises(FactoryError):client.app.state.service.import_zip(Principal('admin','admin'),'ZIP',io.BytesIO())
        with self.client('server') as client:
            with self.assertRaises(FactoryError):client.app.state.service.import_source(Principal('admin','admin'),'Local','local',{'directory':str(self.source)})
    def test_runtime_config_mode_takes_precedence_over_environment(self):
        for mode in ('windows','server'):
            path=self.root/(mode+'.json');path.write_text(json.dumps(dict(format=1,mode=mode,storage=str(self.root/'data'),backups=str(self.root/'backups'),node=str(self.root/'node'),node_packages=str(self.root/'packages'),secret_backend='encrypted',key_file=str(self.root/'keys/key'))))
            with patch.dict(os.environ,{'MF_CONFIG_FILE':str(path),'MF_DEPLOYMENT_MODE':'development'},clear=True):
                self.assertEqual(Settings.from_env().deployment_mode,mode)
        with self.assertRaises(FactoryError):Settings(self.root/'invalid',deployment_mode='unknown')

