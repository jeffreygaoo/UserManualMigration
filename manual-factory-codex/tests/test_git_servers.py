import ssl
import subprocess
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
from manual_factory.service import Service
from manual_factory.importers import import_git
from tests import test_api as existing


class GitServerTests(unittest.TestCase):
    setUp=existing.ApiTests.setUp
    tearDown=existing.ApiTests.tearDown
    request=existing.ApiTests.request

    def save(self,**extra):
        return self.request('PUT','/system/git-servers',dict(host='gitlab.company.test',name='公司 GitLab',port=8443,**extra),account='a')

    def test_configuration_persists_and_controls_new_requests_immediately(self):
        self.request('GET','/system/git-servers',status=403)
        first=self.save();self.assertEqual(first['version'],1)
        url='https://gitlab.company.test:8443/team/manual.git'
        self.service.git_credentials.vault.persistent=False
        self.assertFalse(self.request('POST','/sources/git/status',dict(repository_url=url),account='a')['configured'])
        with patch('manual_factory.git_credentials.import_git',return_value={'accessible':True,'resolved_revision':'f'*40}) as git:
            self.request('POST','/sources/git/validate',dict(repository_url=url),account='a')
            self.assertEqual(git.call_args.args[3],('gitlab.company.test:8443',))
        self.save(enabled=False,expected_version=1)
        self.request('POST','/sources/git/validate',dict(repository_url=url),account='a',status=400)
        self.request('POST','/sources/git/credential/remove',dict(repository_url=url),account='a')
        restored=Service(self.settings)
        self.assertFalse(restored.git_servers.entries()[0]['enabled'])
        self.request('PUT','/system/git-servers',dict(host='gitlab.company.test',port=8443,name='Old page',expected_version=1),account='a',status=409)

    def test_environment_override_is_not_resurrected_on_restart(self):
        self.service.settings=replace(self.settings,git_hosts=('github.com',))
        self.assertEqual(self.service.git_servers.allowed_hosts(),('github.com',))
        self.request('PUT','/system/git-servers',dict(host='github.com',name='GitHub',enabled=False),account='a')
        self.assertFalse(Service(self.service.settings).git_servers.allowed_hosts())
        self.request('PUT','/system/git-servers',dict(host='github.com',name='GitHub',enabled=True,expected_version=1),account='a')
        self.assertEqual(self.service.git_servers.allowed_hosts(),('github.com',))

    def test_invalid_hosts_certificates_and_non_admin_are_rejected(self):
        for host in ['https://gitlab.test','gitlab.test/team','*.test','a..test','a.-bad.test']:
            self.request('PUT','/system/git-servers',dict(host=host,name='Invalid'),account='a',status=400)
        self.request('PUT','/system/git-servers',dict(host='valid.test',name='Bad CA',ca_pem='not a certificate'),account='a',status=400)
        self.request('PUT','/system/git-servers',dict(host='valid.test',name='Private key',ca_pem='-----BEGIN PRIVATE KEY-----'),account='a',status=400)
        self.request('PUT','/system/git-servers',dict(host='valid.test',name='Forbidden'),status=403)
        self.assertFalse(self.request('GET','/system/git-servers',account='a'))
        self.save()
        for url in ['http://gitlab.company.test:8443/repo','https://gitlab.company.test/repo','https://u:p@gitlab.company.test:8443/repo','https://gitlab.company.test:8443/repo?token=x']:
            self.request('POST','/sources/git/validate',dict(repository_url=url),account='a',status=400)

    def test_public_ca_is_scoped_to_git_operation_and_temp_file_removed(self):
        roots=ssl.create_default_context().get_ca_certs(binary_form=True)
        if not roots:self.skipTest('No native public roots available')
        pem=ssl.DER_cert_to_PEM_cert(roots[0]);entry=self.save(ca_pem=pem)
        self.assertEqual(entry['ca_pem'],pem.strip())
        self.request('PUT','/system/git-servers',dict(host='another.test',name='Bad bundle',ca_pem=pem+'\nUnexpected payload'),account='a',status=400)
        paths=[]
        def run(args,**kwargs):
            ca=Path(kwargs['env']['GIT_SSL_CAINFO']);paths.append(ca)
            self.assertEqual(ca.read_text(),pem)
            self.assertIn('http.schannelUseSSLCAInfo=true',args)
            return subprocess.CompletedProcess(args,0,stdout=b'f'*40 if 'rev-parse' in args else b'')
        with patch('manual_factory.importers.subprocess.run',side_effect=run):
            result=import_git('https://gitlab.company.test:8443/repo','HEAD',self.settings.storage,('gitlab.company.test:8443',),validate_only=True,ca_pem=pem)
        self.assertTrue(result['accessible']);self.assertTrue(paths);self.assertFalse(any(p.exists() for p in paths))
