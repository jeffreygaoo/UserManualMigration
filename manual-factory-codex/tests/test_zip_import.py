import hashlib
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import time
import unittest
import zipfile
from unittest.mock import patch
from fastapi.testclient import TestClient
from manual_factory.api import create_app
from manual_factory.settings import Settings,Principal
from manual_factory.worker import Worker
from tests.support import fixture


class ZipImportTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.source=fixture(self.root/'fixture')
        self.settings=Settings(self.root/'data',accounts=(('a'*32,Principal('admin','admin')),('b'*32,Principal('editor','editor'))),node=Path(os.environ['FACTORY_TEST_NODE']) if os.environ.get('FACTORY_TEST_NODE') else None,node_packages=Path(os.environ['FACTORY_TEST_PACKAGES']) if os.environ.get('FACTORY_TEST_PACKAGES') else None)
        self.app=create_app(self.settings);self.service=self.app.state.service
        self.client=TestClient(self.app,headers={'Authorization':'Bearer '+'a'*32,'X-Requested-With':'ManualFactory'})
        with self.service.db.transaction() as con:
            for token,actor in (('a'*32,'admin'),('b'*32,'editor')):con.execute('INSERT INTO user_sessions VALUES(?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),actor,time.time()+3600))
    def tearDown(self):self.client.close();self.temp.cleanup()
    def archive(self,prefix='',extra=None):
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as archive:
            for path in self.source.rglob('*'):
                if path.is_file():archive.writestr(prefix+path.relative_to(self.source).as_posix(),path.read_bytes())
            for name,value in (extra or {}).items():archive.writestr(name,value)
        return stream.getvalue()
    def test_zip_between_old_and_new_upload_limits_is_accepted(self):
        # Self-extracting ZIP prefix makes the transport exceed the former limit
        # while keeping expanded project data tiny and safe.
        payload=b'0'*(65*1024**2)+self.archive()
        response=self.upload(payload)
        self.assertEqual(response.status_code,201,response.text)

    def upload(self,data,**kwargs):return self.client.post('/api/v1/sources/import/zip?display_name=Uploaded',content=data,headers={'Content-Type':'application/zip',**kwargs})
    def test_root_and_wrapped_import_keep_images_and_deduplicate(self):
        for prefix in ('','手册工程/'):
            data=self.archive(prefix);response=self.upload(data);self.assertEqual(response.status_code,201,response.text)
            result=response.json();self.assertEqual(result['source_type'],'zip');self.assertEqual(result['documents'],2)
            manifest=self.service.baselines(Principal('admin','admin'),result['baseline_id'])
            self.assertIn('static/img/screen.png',manifest['files']);self.assertEqual(manifest['provenance']['resolved_revision'],hashlib.sha256(data).hexdigest())
            self.assertEqual(self.upload(data).json()['baseline_id'],result['baseline_id'])
        self.assertFalse(any((self.root/'data-import-tmp').iterdir()))
    def test_permissions_and_csrf(self):
        self.assertEqual(self.upload(b'x',Authorization='Bearer '+'b'*32).status_code,403)
        self.assertEqual(self.upload(b'x',Authorization='Bearer invalid').status_code,401)
        self.assertEqual(self.upload(b'x',Origin='https://evil.invalid').status_code,403)
    def test_unsafe_and_conflicting_paths_and_special_entries(self):
        for name in ('../escape','/absolute','C:/x','CON.txt','x:y','a\\..\\outside','A','a/b'):
            extra={name:b'x'}
            if name=='a/b':extra={'a':b'x','a/b':b'y'}
            if name=='A':extra={'A':b'x','a':b'y'}
            response=self.upload(self.archive(extra=extra));self.assertEqual(response.status_code,400,(name,response.text))
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w') as archive:
            item=zipfile.ZipInfo('link');item.create_system=3;item.external_attr=(stat.S_IFLNK|0o777)<<16;archive.writestr(item,'../target')
        self.assertEqual(self.upload(stream.getvalue()).json()['error']['code'],'ARCHIVE_INVALID')
        self.assertFalse(self.service.sources(Principal('admin','admin')))
    def test_invalid_zip_and_project_layout(self):
        for data in (b'',b'not zip',self.archive()[:-20]):self.assertEqual(self.upload(data).status_code,400)
        for prefix in ('one/two/',):self.assertEqual(self.upload(self.archive(prefix)).json()['error']['code'],'ZIP_PROJECT_ROOT')
        response=self.upload(self.archive(extra={'other/package.json':b'{}','other/docusaurus.config.js':b'x'}))
        self.assertEqual(response.json()['error']['code'],'ZIP_PROJECT_ROOT')
    def test_upload_and_expansion_limits_cleanup(self):
        with patch('manual_factory.zip_import.MAX_UPLOAD',10):self.assertEqual(self.upload(self.archive()).json()['error']['code'],'ZIP_UPLOAD_LIMIT')
        with patch('manual_factory.zip_import.MAX_EXPANDED',10):self.assertEqual(self.upload(self.archive()).json()['error']['code'],'SOURCE_LIMIT')
        with self.service.capacity.connect() as con:self.assertEqual(con.execute('SELECT count(*) FROM reservations').fetchone()[0],0)
        self.assertFalse(self.service.sources(Principal('admin','admin')))
    def test_secret_detection_and_excluded_files(self):
        result=self.upload(self.archive(extra={'.env':b'private-value','node_modules/ignore.js':b'ignore'}));self.assertEqual(result.status_code,201,result.text)
        manifest=self.service.baselines(Principal('admin','admin'),result.json()['baseline_id']);self.assertNotIn('.env',manifest['files']);self.assertNotIn('node_modules/ignore.js',manifest['files'])
        response=self.upload(self.archive(extra={'private.txt':b'-----BEGIN RSA PRIVATE KEY-----'}));self.assertEqual(response.json()['error']['code'],'SECRET_DETECTED')
    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Node required for dual output')
    def test_uploaded_project_exports_zip_and_word(self):
        imported=self.upload(self.archive('project/')).json()
        admin=Principal('admin','admin');project=self.service.create_project(admin,{'name':'Uploaded project','baseline_id':imported['baseline_id']})
        job=self.service.enqueue(admin,project['id'],1,['zip','docx'])
        Worker(self.settings).run_once();result=self.service.job(admin,job['id']);self.assertEqual(result['state'],'succeeded',result)
        for kind in ('zip','docx'):
            with zipfile.ZipFile(self.service.artifact(admin,job['id'],kind)) as archive:self.assertIsNone(archive.testzip())
