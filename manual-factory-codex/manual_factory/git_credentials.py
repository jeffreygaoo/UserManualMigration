"""Repository- and account-scoped HTTPS credentials in the system vault."""
import hashlib
from .ai_credentials import CredentialStore
from .errors import FactoryError
from .importers import import_git


class GitCredentials:
    def __init__(self,service):
        self.service=service
        self.vault=CredentialStore(service.settings.storage/'git-credentials',namespace='git')

    def key(self,actor,url,include_disabled=False):
        self.service.require_role(actor,'admin')
        self.service.git_servers.resolve(url,include_disabled)
        return actor.id+':'+hashlib.sha256(url.encode()).hexdigest()

    def get(self,actor,url):return self.vault.read(self.key(actor,url))

    def status(self,actor,url):
        value=self.vault.read(self.key(actor,url,True))
        return dict(configured=bool(value),username=value['username'] if value else '',persistent=self.vault.persistent)

    def save(self,actor,url,username,token):
        key=self.key(actor,url)
        if ':' in username or any(ord(c)<32 or ord(c)==127 for c in username+token):raise FactoryError('GIT_CREDENTIAL_INVALID','Invalid Git credentials')
        self.vault.write(key,dict(username=username,token=token))
        return self.status(actor,url)

    def clear(self,actor,url):
        self.vault.write(self.key(actor,url,True),None);return self.status(actor,url)

    def validate(self,actor,url,ref):
        credential=self.get(actor,url)
        server=self.service.git_servers.resolve(url)
        with self.service.capacity.reserve(256*1024**2):
            return import_git(url,ref,self.service.settings.storage,self.service.git_servers.allowed_hosts(),self.service.settings.git,
                              credential=credential,validate_only=True,ca_pem=server['ca_pem'])
