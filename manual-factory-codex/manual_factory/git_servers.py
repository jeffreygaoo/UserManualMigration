"""Live HTTPS Git server policy; database entries override environment defaults."""
import re
import ssl
from urllib.parse import urlsplit
from .database import audit,now
from .errors import FactoryError


def authority(host,port=443):
    host=host.strip().lower()
    if len(host)>253 or not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',label) for label in host.split('.')) or not 1<=port<=65535:
        raise FactoryError('GIT_SERVER_INVALID','Enter a hostname without protocol or path and a valid port')
    return host if port==443 else f'{host}:{port}'


class GitServers:
    def __init__(self,service):self.service=service;self.db=service.db

    def entries(self):
        result={}
        for item in self.service.settings.git_hosts:
            try:
                p=urlsplit('https://'+item)
                if p.path or p.query or p.fragment or p.username or p.password:continue
                key=authority(p.hostname or '',p.port if p.port is not None else 443)
                result[key]=dict(authority=key,name=item,enabled=True,ca_pem='',version=0,origin='environment')
            except (ValueError,FactoryError):continue
        with self.db.read() as con:
            for row in con.execute('SELECT * FROM git_servers ORDER BY authority'):
                result[row['authority']]=dict(row,enabled=bool(row['enabled']),origin='page')
        return list(result.values())

    def list(self,actor):
        self.service.require_role(actor,'admin')
        return self.entries()

    def allowed_hosts(self):return tuple(e['authority'] for e in self.entries() if e['enabled'])

    def resolve(self,url,include_disabled=False):
        try:
            p=urlsplit(url)
            if p.scheme!='https' or not p.hostname or p.username or p.password or p.query or p.fragment or any(ord(c)<33 for c in url):raise ValueError()
            key=authority(p.hostname,p.port if p.port is not None else 443)
        except (ValueError,FactoryError):raise FactoryError('GIT_URL_DENIED','Use a credential-free HTTPS repository URL') from None
        entry=next((e for e in self.entries() if e['authority']==key and (e['enabled'] or include_disabled)),None)
        if not entry:raise FactoryError('GIT_HOST_DENIED','Git server or port is not enabled')
        return entry

    def save(self,actor,values):
        self.service.require_role(actor,'admin')
        key=authority(values['host'],values['port']);pem=values['ca_pem'].strip()
        from .service import check_secret
        check_secret([values['name'],pem])
        if 'PRIVATE KEY' in pem:raise FactoryError('GIT_CA_INVALID','Only public CA certificates are accepted')
        if pem:
            try:
                pattern=r'-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----'
                if not re.findall(pattern,pem) or re.sub(pattern,'',pem).strip():raise ValueError()
                ssl.create_default_context().load_verify_locations(cadata=pem)
            except (ssl.SSLError,ValueError):raise FactoryError('GIT_CA_INVALID','Invalid PEM certificate bundle') from None
        with self.service.capacity.reserve(256*1024):
            with self.db.transaction() as con:
                row=con.execute('SELECT version FROM git_servers WHERE authority=?',(key,)).fetchone()
                version=row['version'] if row else 0
                if version!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','Git service configuration changed; reload')
                con.execute('INSERT INTO git_servers VALUES(?,?,?,?,?,?) ON CONFLICT(authority) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,ca_pem=excluded.ca_pem,version=excluded.version,updated_at=excluded.updated_at',
                            (key,values['name'],int(values['enabled']),pem,version+1,now()))
                audit(con,actor.id,None,'git_server.save',key)
        return next(e for e in self.entries() if e['authority']==key)
