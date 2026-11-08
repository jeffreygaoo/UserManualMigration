import tempfile
import unittest
import socket
import os
from dataclasses import replace
from unittest.mock import patch
from pathlib import Path
from manual_factory.database import Database
from manual_factory.local_tools import backup,restore,doctor
from manual_factory.errors import FactoryError
import tests.test_api as api_tests
from manual_factory.worker import Worker
from manual_factory.service import Service
from manual_factory.api import create_app
from fastapi.testclient import TestClient


class RestoredApplicationTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter required')
    def test_restored_application_downloads_and_exports_again(self):
        job=self.enqueue()
        Worker(self.settings).run_once()
        original={kind:self.service.artifact(self.alice,job['id'],kind).read_bytes() for kind in ('zip','docx')}
        self.client.close()
        backup(self.settings.storage,self.root/'backup',offline=True)
        restore(self.root/'backup',self.root/'restored',offline=True)
        settings=replace(self.settings,storage=self.root/'restored')
        with TestClient(create_app(settings)) as client:
            headers={'Authorization':'Bearer '+'b'*32}
            history=client.get('/api/v1/projects/'+self.pid+'/exports',headers=headers)
            self.assertEqual(history.status_code,200)
            self.assertEqual(history.json()[0]['id'],job['id'])
            for kind in ('zip','docx'):
                response=client.get('/api/v1/exports/'+job['id']+'/artifacts/'+kind,headers=headers)
                self.assertEqual(response.status_code,200)
                self.assertEqual(response.content,original[kind])
            response=client.post('/api/v1/projects/'+self.pid+'/exports',headers=headers,json={'expected_revision':1,'outputs':['zip','docx']})
            self.assertEqual(response.status_code,202)
            new_id=response.json()['id']
            Worker(settings).run_once()
            self.assertEqual(client.get('/api/v1/exports/'+new_id,headers=headers).json()['state'],'succeeded')
        for kind in original:
            self.assertEqual(self.service.artifact(self.alice,job['id'],kind).read_bytes(),original[kind])


class LocalToolsTests(unittest.TestCase):
    def test_doctor_detects_busy_port_and_old_runtime(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0)); listener.listen()
            with patch('manual_factory.local_tools.subprocess.run') as execute:
                execute.return_value.stdout='v18.0.0'
                with patch.dict('os.environ',{'MF_NODE':'synthetic-node'}):
                    result=doctor(listener.getsockname()[1])
            self.assertFalse(result['checks']['port_available'])
            self.assertFalse(result['checks']['node_version'])
            self.assertFalse(result['ready'])
    def test_backup_restore_and_corruption(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary); source=root/'source'; Database(source)
            (source/'中文文件').write_text('历史内容',encoding='utf-8')
            with self.assertRaises(FactoryError): backup(source,root/'backup')
            backup(source,root/'backup',offline=True)
            restore(root/'backup',root/'restored',offline=True)
            self.assertEqual((root/'restored/中文文件').read_text(encoding='utf-8'),'历史内容')
            with self.assertRaises(FactoryError): restore(root/'backup',source,offline=True)
            (root/'backup/storage/中文文件').write_text('changed')
            with self.assertRaises(FactoryError): restore(root/'backup',root/'invalid',offline=True)
            self.assertFalse((root/'invalid').exists())
