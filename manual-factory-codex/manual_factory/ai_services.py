"""Live administrator-managed custom AI host policy."""
from .database import audit,now
from .errors import FactoryError
from .git_servers import authority


def host_name(value):
    try:return authority(value)
    except FactoryError:raise FactoryError('AI_SERVICE_INVALID','只填写AI服务域名或IPv4，不含协议、路径、端口或通配符') from None

class AIServices:
    def __init__(self,service):self.service=service;self.db=service.db

    def defaults(self):
        result={}
        for value in self.service.settings.ai_hosts:
            try:
                host=host_name(value)
                result[host]=dict(host=host,name=host,enabled=True,deleted=False,version=0,origin='environment')
            except FactoryError:continue
        return result

    def entries(self):
        result=self.defaults()
        with self.db.read() as con:
            for row in con.execute('SELECT * FROM ai_services ORDER BY host'):
                result[row['host']]=dict(row,enabled=bool(row['enabled']),deleted=bool(row['deleted']),origin='page')
        return sorted((e for e in result.values() if not e['deleted']),key=lambda e:e['host'])

    def list(self,actor):
        self.service.require_role(actor,'admin')
        return self.entries()

    def allowed_hosts(self):return tuple(e['host'] for e in self.entries() if e['enabled'])

    def save(self,actor,values):
        self.service.require_role(actor,'admin')
        host=host_name(values['host'])
        from .service import check_secret
        check_secret(values['name'])
        with self.service.capacity.reserve(65536):
            with self.db.transaction() as con:
                row=con.execute('SELECT * FROM ai_services WHERE host=?',(host,)).fetchone()
                version=row['version'] if row else 0
                restoring=row and row['deleted'] and values['expected_version']==0
                if not restoring and version!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','AI服务配置已变化，请刷新')
                entries=self.entries()
                if host not in {e['host'] for e in entries} and len(entries)>=100:raise FactoryError('AI_SERVICE_LIMIT','最多维护100个AI服务')
                con.execute('INSERT INTO ai_services VALUES(?,?,?,0,?,?) ON CONFLICT(host) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,deleted=0,version=excluded.version,updated_at=excluded.updated_at',(host,values['name'],int(values['enabled']),version+1,now()))
                audit(con,actor.id,None,'ai_service.save',host)
        return next(e for e in self.entries() if e['host']==host)

    def delete(self,actor,values):
        self.service.require_role(actor,'admin')
        host=host_name(values['host'])
        with self.db.transaction() as con:
            row=con.execute('SELECT * FROM ai_services WHERE host=?',(host,)).fetchone()
            entry=dict(row) if row else self.defaults().get(host)
            if not entry or entry['deleted']:raise FactoryError('NOT_FOUND','AI服务不存在或已删除')
            if entry['version']!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','AI服务配置已变化，请刷新')
            if values['confirmation']!='删除AI服务'+''.join(entry['name'].split()):raise FactoryError('DELETE_CONFIRMATION','请输入完整确认文字')
            con.execute('INSERT INTO ai_services VALUES(?,?,0,1,?,?) ON CONFLICT(host) DO UPDATE SET enabled=0,deleted=1,version=excluded.version,updated_at=excluded.updated_at',(host,entry['name'],entry['version']+1,now()))
            audit(con,actor.id,None,'ai_service.delete',host)
        return {'deleted':True}
