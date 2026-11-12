"""Validate and pin each AI connection address while retaining TLS hostname checks."""
import ipaddress,socket,re
from urllib.parse import urlsplit,urlunsplit
import httpcore,httpx
from .errors import FactoryError

def addresses(host,port,allow_private=False):
    try:literal=ipaddress.ip_address(host)
    except ValueError:literal=None
    try:values=[str(literal)] if literal else list(dict.fromkeys(r[4][0] for r in socket.getaddrinfo(host,port,type=socket.SOCK_STREAM)))
    except OSError:raise FactoryError('AI_NETWORK','无法解析AI服务地址，请检查域名和DNS') from None
    if not values:raise FactoryError('AI_NETWORK','AI服务地址没有可用解析结果')
    for value in values:
        ip=ipaddress.ip_address(value);ip=getattr(ip,'ipv4_mapped',None) or ip
        private=any(ip in ipaddress.ip_network(n) for n in (('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16') if ip.version==4 else ('fc00::/7',)))
        if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved or (not ip.is_global and not (allow_private and private)):raise FactoryError('AI_ENDPOINT_DENIED','地址解析到受限网络；公司私网需管理员明确授权，回环、链路本地和元数据地址始终禁止')
    return values

def validate_url(value,allow_private=False,allow_http=False,resolve=True):
    try:
        p=urlsplit(value);host=p.hostname.encode('idna').decode().lower() if p.hostname else ''
        if (p.scheme not in ('https','http') or not host or p.username or p.password or p.query or p.fragment or not 1<=(p.port or (443 if p.scheme=='https' else 80))<=65535
            or not re.fullmatch(r'[A-Za-z0-9./_-]*',p.path) or '..' in p.path or host=='localhost' or host.endswith('.localhost')):raise ValueError()
        if p.scheme=='http' and not (allow_http and allow_private):raise ValueError()
        ips=addresses(host,p.port or (443 if p.scheme=='https' else 80),allow_private) if resolve else []
        if p.scheme=='http' and resolve and any(ipaddress.ip_address(v).is_global for v in ips):raise ValueError()
        return urlunsplit((p.scheme,p.netloc.lower(),p.path.rstrip('/'),'',''))
    except (ValueError,UnicodeError):raise FactoryError('AI_ENDPOINT_DENIED','使用合法HTTPS基础地址；公司内网HTTP需同时确认私网与HTTP授权，不包含凭据、查询参数或片段') from None

class PinnedBackend(httpcore.SyncBackend):
    def __init__(self,config):self.config=config
    def connect_tcp(self,host,port,timeout=None,local_address=None,socket_options=None):
        p=urlsplit(self.config['base_url'])
        if host.lower()!=p.hostname.lower() or port!=(p.port or (443 if p.scheme=='https' else 80)):raise FactoryError('AI_ENDPOINT_DENIED','AI连接地址发生变化')
        values=addresses(host,port,self.config.get('allow_private',False))
        if p.scheme=='http' and any(ipaddress.ip_address(v).is_global for v in values):raise FactoryError('AI_ENDPOINT_DENIED','HTTP仅允许显式授权的公司私网')
        error=None
        for ip in values[:4]:
            try:return super().connect_tcp(ip,port,timeout=timeout/len(values[:4]) if timeout else timeout,local_address=local_address,socket_options=socket_options)
            except (httpcore.ConnectError,httpcore.ConnectTimeout) as exc:error=exc
        raise error

def client(config,timeout):
    if not config.get('_shared'):return httpx.Client(timeout=timeout,trust_env=False,follow_redirects=False)
    config['_check']()
    transport=httpx.HTTPTransport(retries=0)
    transport._pool._network_backend=PinnedBackend(config)
    return httpx.Client(timeout=timeout,transport=transport,trust_env=False,follow_redirects=False)
