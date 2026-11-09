"""Repository- and account-scoped HTTPS credentials in the system vault."""
import hashlib
from urllib.parse import urlsplit
from .ai_credentials import CredentialStore
from .errors import FactoryError
from .importers import import_git


class GitCredentials:
    def __init__(self,service):
        self.service=service
        self.vault=CredentialStore(service.settings.storage/'git-credentials')

    def key(self,actor,url):
        self.service.require_role(actor,'admin')
        try:
            p=urlsplit(url)
            if p.scheme!='https' or not p.hostname or p.username or p.password or p.port not in (None,443) or p.query or p.fragment or any(ord(c)<33 for c in url):raise ValueError()
        except ValueError:raise FactoryError('GIT_URL_DENIED','Use a credential-free HTTPS repository URL') from None
        if p.hostname.lower() not in {h.lower() for h in self.service.settings.git_hosts}:
            raise FactoryError('GIT_HOST_DENIED','Git host is not approved')
        return actor.id+':'+hashlib.sha256(url.encode()).hexdigest()

    def get(self,actor,url):return self.vault.read(self.key(actor,url))

    def status(self,actor,url):
        value=self.get(actor,url)
        return dict(configured=bool(value),username=value['username'] if value else '',persistent=self.vault.persistent)

    def save(self,actor,url,username,token):
        key=self.key(actor,url)
        if ':' in username or any(ord(c)<32 or ord(c)==127 for c in username+token):raise FactoryError('GIT_CREDENTIAL_INVALID','Invalid Git credentials')
        self.vault.write(key,dict(username=username,token=token))
        return self.status(actor,url)

    def clear(self,actor,url):
        self.vault.write(self.key(actor,url),None);return self.status(actor,url)

    def validate(self,actor,url,ref):
        credential=self.get(actor,url)
        with self.service.capacity.reserve(256*1024**2):
            return import_git(url,ref,self.service.settings.storage,self.service.settings.git_hosts,self.service.settings.git,
                              credential=credential,validate_only=True)
