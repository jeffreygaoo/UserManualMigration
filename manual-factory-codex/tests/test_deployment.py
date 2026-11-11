import json
from contextlib import closing
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from manual_factory.encrypted_secrets import create_key,EncryptedSecrets
from manual_factory.runtime_config import read
from manual_factory.runtime_lock import lease
from manual_factory.deployment import configure,backup,rollback
from manual_factory.errors import FactoryError
from manual_factory.settings import Settings
from manual_factory.service import Service

class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.key=self.root/'keys/master.key';create_key(self.key)
        self.config=self.root/'runtime.json'
        self.value=dict(format=1,mode='server',storage=str(self.root/'data'),backups=str(self.root/'backups'),node=str(self.root/'node'),node_packages=str(self.root/'packages'),secret_backend='encrypted',key_file=str(self.key))
    def tearDown(self):self.tmp.cleanup()
    def test_config_and_secret_paths(self):
        configure(self.config,self.value);self.assertEqual(read(self.config)['host'],'0.0.0.0')
        for changes in ({'password':'forbidden'},{'key_file':str(self.root/'data/key')},{'backups':str(self.root/'data/backups')},{'port':True}):
            path=self.root/(str(len(list(self.root.iterdir())))+'.json')
            with self.assertRaises(FactoryError):configure(path,{**self.value,**changes})
            self.assertFalse(path.exists())
    def test_encrypted_cross_process_restart_isolation_and_wrong_key(self):
        store=EncryptedSecrets(self.root/'data','ai',self.key);store.write('actor',{'api_key':'synthetic-secret-value'})
        self.assertIsNone(EncryptedSecrets(self.root/'data','git',self.key).read('actor'))
        self.assertIsNone(store.read('other'))
        code="from manual_factory.encrypted_secrets import EncryptedSecrets;import sys;assert EncryptedSecrets(sys.argv[1],'ai',sys.argv[2]).read('actor')['api_key']=='synthetic-secret-value'"
        result=subprocess.run([sys.executable,'-c',code,str(self.root/'data'),str(self.key)],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertNotIn(b'synthetic-secret-value',(self.root/'data/credentials.sqlite3').read_bytes())
        other=self.root/'other.key';create_key(other)
        with self.assertRaises(FactoryError):EncryptedSecrets(self.root/'data','ai',other)
        store.write('actor',None);self.assertIsNone(store.read('actor'))
    def test_running_process_lease_blocks_backup_and_releases_after_exit(self):
        code="from manual_factory.runtime_lock import lease;import sys,time;with_dummy=0\nwith lease(sys.argv[1]):\n print('ready',flush=True);time.sleep(60)"
        process=subprocess.Popen([sys.executable,'-c',code,str(self.root/'data')],stdout=subprocess.PIPE,text=True,start_new_session=os.name!='nt',creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP|subprocess.CREATE_NO_WINDOW) if os.name=='nt' else 0)
        try:
            self.assertEqual(process.stdout.readline().strip(),'ready')
            with lease(self.root/'data'):pass
            with self.assertRaises(FactoryError):
                with lease(self.root/'data',exclusive=True):pass
        finally:
            from manual_factory.processes import stop_tree
            stop_tree(process);process.stdout.close()
        with lease(self.root/'data',exclusive=True):pass
    def test_backup_rollback_ciphertext_and_external_key(self):
        configure(self.config,self.value);config=read(self.config)
        Service(Settings(self.root/'data'))
        store=EncryptedSecrets(self.root/'data','ai',self.key);store.write('actor',{'api_key':'synthetic-secret-value'})
        result=backup(config);source=Path(result['backup'])
        self.assertFalse((source/'storage/.runtime.lock').exists())
        self.assertFalse((source/'storage/master.key').exists())
        destination=self.root/'restored';rollback(self.config,config,source,destination)
        self.assertEqual(read(self.config)['storage'],str(destination))
        self.assertEqual(EncryptedSecrets(destination,'ai',self.key).read('actor')['api_key'],'synthetic-secret-value')
        self.assertTrue((self.root/'data/factory.sqlite3').exists())
    def test_newer_schema_is_rejected_without_changes(self):
        root=self.root/'data';Service(Settings(root))
        with closing(sqlite3.connect(root/'factory.sqlite3')) as con, con:con.execute('INSERT INTO schema_version VALUES(999)')
        with self.assertRaises(FactoryError):Service(Settings(root))
