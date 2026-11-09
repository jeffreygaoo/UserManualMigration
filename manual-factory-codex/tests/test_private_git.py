import base64
import subprocess
import unittest
from dataclasses import replace
from unittest.mock import patch
from manual_factory.importers import import_git
from manual_factory.service import Service
from manual_factory.api import create_app
from fastapi.testclient import TestClient
from tests import test_api as existing

TOKEN='synthetic-git-token-not-a-real-secret'
URL='https://git.example.test/team/manual.git'


class PrivateGitTests(unittest.TestCase):
    setUp=existing.ApiTests.setUp
    tearDown=existing.ApiTests.tearDown
    request=existing.ApiTests.request

    def configure(self):
        self.client.close();self.settings=replace(self.settings,git_hosts=('git.example.test',))
        self.app=create_app(self.settings);self.client=TestClient(self.app);self.service=self.app.state.service
        self.service.git_credentials.vault.persistent=False
        return self.request('POST','/sources/git/credential',dict(repository_url=URL,username='user',token=TOKEN),account='a')

    def test_credentials_are_private_and_never_echoed(self):
        saved=self.configure();self.assertTrue(saved['configured']);self.assertNotIn(TOKEN,str(saved))
        self.assertTrue(self.request('POST','/sources/git/status',{'repository_url':URL},account='a')['configured'])
        self.assertFalse(self.request('POST','/sources/git/status',{'repository_url':URL+'/other'},account='a')['configured'])
        self.request('POST','/sources/git/status',{'repository_url':URL},status=403)
        self.request('POST','/sources/git/credential',dict(repository_url=URL,username='bad:name',token=TOKEN),account='a',status=400)
        self.request('POST','/sources/git/credential',dict(repository_url='https://wrong.test/repo',token=TOKEN),account='a',status=400)
        self.request('POST','/sources/git/credential',dict(repository_url='https://user:secret@git.example.test/repo',token=TOKEN),account='a',status=400)
        self.assertNotIn(TOKEN.encode(),self.service.db.path.read_bytes())
        self.assertFalse(self.request('POST','/sources/git/credential/remove',{'repository_url':URL},account='a')['configured'])

    def test_validation_and_import_use_same_scoped_credential(self):
        self.configure()
        with patch('manual_factory.git_credentials.import_git',return_value={'accessible':True,'resolved_revision':'f'*40}) as git:
            result=self.request('POST','/sources/git/validate',dict(repository_url=URL,ref='main'),account='a')
            self.assertEqual(result['resolved_revision'],'f'*40);self.assertEqual(git.call_args.kwargs['credential']['token'],TOKEN)
            self.assertTrue(git.call_args.kwargs['validate_only'])
        self.assertEqual(len(self.request('GET','/baselines',account='a')),1)
        baseline=self.service.baselines(self.admin,self.baseline)
        with patch('manual_factory.service.import_git',return_value=baseline) as git:
            self.request('POST','/sources/import/git',dict(display_name='Private',repository_url=URL,ref='main'),account='a',status=201)
            self.assertEqual(git.call_args.kwargs['credential']['token'],TOKEN)
        with self.service.db.read() as con:
            self.assertFalse(any(TOKEN in str(tuple(r)) for r in con.execute('SELECT * FROM sources')))

    def test_git_header_is_only_in_child_environment_and_errors_sanitized(self):
        calls=[]
        def run(args,**kwargs):
            calls.append((args,kwargs));self.assertNotIn(TOKEN,str(args))
            self.assertEqual(kwargs['env']['GIT_CONFIG_KEY_0'],'http.'+URL+'.extraHeader')
            header='Authorization: Basic '+base64.b64encode(('user:'+TOKEN).encode()).decode()
            self.assertEqual(kwargs['env']['GIT_CONFIG_VALUE_0'],header)
            return subprocess.CompletedProcess(args,0,stdout=(b'f'*40 if 'rev-parse' in args else b''),stderr=b'')
        with patch('manual_factory.importers.subprocess.run',side_effect=run):
            result=import_git(URL,'main',self.settings.storage,('git.example.test',),credential=dict(username='user',token=TOKEN),validate_only=True)
        self.assertEqual(result['resolved_revision'],'f'*40);self.assertEqual(len(calls),3)
        self.assertFalse(any('checkout' in args for args,_ in calls))
        with patch('manual_factory.importers.subprocess.run',side_effect=subprocess.CalledProcessError(128,['git'],stderr=TOKEN.encode())):
            with self.assertRaises(Exception) as error:import_git(URL,'HEAD',self.settings.storage,('git.example.test',),credential=dict(username='user',token=TOKEN),validate_only=True)
        self.assertNotIn(TOKEN,str(error.exception))
