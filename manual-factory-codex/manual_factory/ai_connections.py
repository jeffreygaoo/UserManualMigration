"""Shared administrator-owned services, private project preferences and call leases."""
import json,re,time,sqlite3
from .database import identifier,now,audit
from .storage import canonical
from .errors import FactoryError
from .ai_credentials import CredentialStore
from .ai_network import validate_url
from .ai_provider import PROVIDERS

class AIConnections:
    def __init__(self,service):self.service=service;self.db=service.db;self.keys=CredentialStore(service.settings.storage,'shared-ai')
    def _row(self,con,cid):
        row=con.execute('SELECT * FROM ai_connections WHERE id=? AND deleted=0',(cid,)).fetchone()
        if not row:raise FactoryError('AI_SERVICE_UNAVAILABLE','AI服务不存在或已删除，请重新选择')
        return dict(row)
    def _public(self,row,admin):
        result={k:row[k] for k in ('id','name','provider','base_url','default_model','version','created_at','updated_at','tested_at','test_result')}
        result.update(models=json.loads(row['models']),enabled=bool(row['enabled']),configured=bool(self.keys.read(row['key_ref'])),allow_private=bool(row['allow_private']),allow_http=bool(row['allow_http']))
        return result
    def list(self,actor):
        with self.db.read() as con:rows=list(con.execute('SELECT * FROM ai_connections WHERE deleted=0 ORDER BY created_at,id'))
        items=[self._public(dict(r),actor.role=='admin') for r in rows]
        if actor.role!='admin':items=[r for r in items if r['enabled'] and r['configured'] and r['models']]
        return dict(services=items,can_manage=actor.role=='admin',credential_storage=self.keys.storage_kind,legacy_configured=bool(self.service.ai.credentials.read(actor.id)))
    def status(self,actor):
        data=self.list(actor);ready=[s for s in data['services'] if s['enabled'] and s['configured'] and s['models']]
        return dict(configured=bool(ready),provider='shared',model='',credential_storage=self.keys.storage_kind,shared=True,can_manage=actor.role=='admin',legacy_configured=data['legacy_configured'])
    def config(self,values,previous=None):
        provider=values['provider'];url=PROVIDERS[provider][0] if provider in PROVIDERS else values['base_url']
        url=validate_url(url,values['allow_private'],values['allow_http'])
        key=values.get('api_key','')
        if not key:
            if not previous or previous['provider']!=provider or previous['base_url']!=url:raise FactoryError('AI_KEY_INVALID','新增服务或更换地址、服务商时必须重新填写API Key')
            stored=self.keys.read(previous['key_ref']);key=stored['api_key'] if stored else ''
        if not re.fullmatch(r'[\x21-\x7e]{16,512}',key):raise FactoryError('AI_KEY_INVALID','API Key须为16至512个可见ASCII字符')
        from .service import check_secret
        check_secret(url)
        if key in url:raise FactoryError('SECRET_DETECTED','地址不能包含密钥')
        return dict(api_key=key,provider=provider,base_url=url,allow_private=values['allow_private'],allow_http=values['allow_http'],_shared=True)
    def save(self,actor,values,cid=None):
        self.service.require_role(actor,'admin')
        if values.get('connection_id') not in (None,cid):raise FactoryError('INPUT_INVALID','服务ID不匹配')
        from .service import check_secret
        check_secret([values['name'],values['models'],values['default_model']])
        with self.db.read() as con:previous=self._row(con,cid) if cid else None
        config=self.config(values,previous);models=list(dict.fromkeys(values['models']))
        if values['default_model'] not in models:raise FactoryError('INPUT_INVALID','默认模型须在已保存模型列表中')
        if config['api_key'] in canonical([values['name'],models]).decode():raise FactoryError('SECRET_DETECTED','密钥不能出现在模型或服务名称中')
        key_ref=identifier('aikey');committed=False
        try:
            with self.db.transaction() as con:
                old=self._row(con,cid) if cid else None
                if old and (old['version']!=values['expected_version'] or previous['version']!=old['version']):raise FactoryError('REVISION_CONFLICT','服务配置已变化，请刷新')
                if not old and values['expected_version']!=0:raise FactoryError('REVISION_CONFLICT','新增服务版本不正确')
                if con.execute('SELECT COUNT(*) FROM ai_connections WHERE deleted=0').fetchone()[0]>=100 and not old:raise FactoryError('AI_SERVICE_LIMIT','最多维护100个共享AI服务')
                if old:
                    removed=set(json.loads(old['models']))-set(models)
                    linked=[r for r in con.execute("SELECT a.model FROM ai_preferences a JOIN projects p ON p.id=a.project_id JOIN users u ON u.id=a.actor WHERE a.connection_id=? AND p.status!='deleted' AND u.deleted_at IS NULL AND u.role!='viewer' AND (u.role='admin' OR p.owner=a.actor OR EXISTS(SELECT 1 FROM memberships m WHERE m.project_id=p.id AND m.actor=a.actor AND m.access='write'))",(cid,)) if r['model'] in removed]
                    if linked:raise FactoryError('AI_MODEL_IN_USE','待移除模型仍被项目偏好使用，请先调整关联项目选择')
                self.keys.write(key_ref,{'api_key':config['api_key']})
                stamp=now();cid=cid or identifier('aisvc')
                if old:
                    con.execute('UPDATE ai_connections SET name=?,provider=?,base_url=?,key_ref=?,models=?,default_model=?,enabled=?,allow_private=?,allow_http=?,version=version+1,updated_at=?,tested_at=NULL,test_result=NULL WHERE id=?',(values['name'],config['provider'],config['base_url'],key_ref,json.dumps(models),values['default_model'],int(values['enabled']),int(values['allow_private']),int(values['allow_http']),stamp,cid))
                else:
                    con.execute('INSERT INTO ai_connections VALUES(?,?,?,?,?,?,?,?,?,?,1,0,?,?,?,NULL,NULL)',(cid,values['name'],config['provider'],config['base_url'],key_ref,json.dumps(models),values['default_model'],int(values['enabled']),int(values['allow_private']),int(values['allow_http']),actor.id,stamp,stamp))
                audit(con,actor.id,None,'ai_connection.save',cid)
            committed=True
        except sqlite3.IntegrityError:raise FactoryError('AI_SERVICE_EXISTS','服务名称已存在，请使用其他名称') from None
        finally:
            if not committed:self.keys.write(key_ref,None)
        if previous:self.keys.write(previous['key_ref'],None)
        with self.db.read() as con:return self._public(self._row(con,cid),True)
    def impacts(self,actor,cid):
        self.service.require_role(actor,'admin')
        with self.db.read() as con:
            row=self._row(con,cid)
            refs=[dict(r) for r in con.execute("SELECT a.actor,a.model,p.id,p.name FROM ai_preferences a JOIN projects p ON p.id=a.project_id JOIN users u ON u.id=a.actor WHERE a.connection_id=? AND p.status!='deleted' AND u.deleted_at IS NULL AND u.role!='viewer' AND (u.role='admin' OR p.owner=a.actor OR EXISTS(SELECT 1 FROM memberships m WHERE m.project_id=p.id AND m.actor=a.actor AND m.access='write')) ORDER BY p.id,a.actor",(cid,))]
        return dict(id=cid,name=row['name'],version=row['version'],references=refs,confirmation=row['name'])
    def availability(self,actor,cid,values):
        self.service.require_role(actor,'admin')
        with self.db.transaction() as con:
            row=self._row(con,cid)
            if row['version']!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','服务配置已变化')
            if values['enabled'] and (not self.keys.read(row['key_ref']) or not json.loads(row['models'])):raise FactoryError('AI_NOT_CONFIGURED','请先完善密钥及模型')
            con.execute('UPDATE ai_connections SET enabled=?,version=version+1,updated_at=? WHERE id=?',(int(values['enabled']),now(),cid));audit(con,actor.id,None,'ai_connection.availability',cid)
        return {'updated':True}
    def delete(self,actor,cid,values):
        self.service.require_role(actor,'admin')
        with self.db.transaction() as con:
            row=self._row(con,cid)
            if row['version']!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','服务配置已变化')
            if row['enabled']:raise FactoryError('AI_SERVICE_ENABLED','请先停用服务，再确认删除')
            if values['confirmation'].strip()!=row['name'].strip():raise FactoryError('DELETE_CONFIRMATION','请输入服务名称确认')
            if con.execute('SELECT 1 FROM ai_leases WHERE connection_id=? AND expires>?',(cid,time.time())).fetchone():raise FactoryError('AI_BUSY','服务仍有进行中的请求，请等待结束后删除')
            con.execute('UPDATE ai_connections SET deleted=1,version=version+1,updated_at=? WHERE id=?',(now(),cid));audit(con,actor.id,None,'ai_connection.delete',cid)
        self.keys.write(row['key_ref'],None);return {'deleted':True}
    def preference(self,actor,pid,values=None,allow_prd=False):
        with (self.db.transaction() if values is not None else self.db.read()) as con:
            project=self.service._project(con,pid,actor,write=values is not None,allow_prd=allow_prd)
            old=con.execute('SELECT * FROM ai_preferences WHERE actor=? AND project_id=?',(actor.id,pid)).fetchone()
            if values is not None:
                if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Project archived')
                if values['expected_version']!=(old['version'] if old else 0):raise FactoryError('REVISION_CONFLICT','项目AI偏好已变化，请重新加载')
                row=self._row(con,values['connection_id']);self._valid(row,values['model'])
                con.execute('INSERT INTO ai_preferences VALUES(?,?,?,?,?,?) ON CONFLICT(actor,project_id) DO UPDATE SET connection_id=excluded.connection_id,model=excluded.model,version=excluded.version,updated_at=excluded.updated_at',(actor.id,pid,row['id'],values['model'],values['expected_version']+1,now()))
                return dict(connection_id=row['id'],model=values['model'],version=values['expected_version']+1,valid=True)
            if not old:return dict(connection_id=None,model='',version=0,valid=False)
            try:row=self._row(con,old['connection_id']);self._valid(row,old['model']);valid=True
            except FactoryError:valid=False
            return dict(connection_id=old['connection_id'],model=old['model'],version=old['version'],valid=valid)
    def _valid(self,row,model):
        if not row['enabled']:raise FactoryError('AI_SERVICE_UNAVAILABLE','AI服务已停用，请重新选择')
        if model not in json.loads(row['models']):raise FactoryError('AI_MODEL_UNAVAILABLE','所选模型未开放或已移除')
        if not self.keys.read(row['key_ref']):raise FactoryError('AI_NOT_CONFIGURED','服务密钥未配置或不可用，请联系管理员')
    def execute(self,actor,pid,values,work,admin=False,allow_material=False,allow_prd=False):
        if admin:self.service.require_role(actor,'admin')
        cid=values.get('connection_id');model=values.get('model')
        if bool(cid)!=bool(model):raise FactoryError('AI_SELECTION_REQUIRED','请同时选择服务和模型')
        if not cid and not model:
            if not pid:raise FactoryError('AI_SELECTION_REQUIRED','请选择服务和模型')
            pref=self.preference(actor,pid,allow_prd=allow_prd);cid=cid or pref['connection_id'];model=model or pref['model']
        if not cid or not model:raise FactoryError('AI_SELECTION_REQUIRED','请先选择AI服务和模型')
        start=time.monotonic();stamp=time.time();token=identifier('aicall')
        with self.db.transaction() as con:
            project=self.service._project(con,pid,actor,True,allow_material=allow_material,allow_prd=allow_prd) if pid else None
            if allow_prd and project and project['status']=='archived':
                raise FactoryError('PROJECT_ARCHIVED','Project archived')
            row=self._row(con,cid)
            if not admin:self._valid(row,model)
            elif model not in json.loads(row['models']):raise FactoryError('AI_MODEL_UNAVAILABLE','请选择已保存模型')
            secret=self.keys.read(row['key_ref'])
            if not secret:raise FactoryError('AI_NOT_CONFIGURED','服务密钥不可用')
            con.execute("UPDATE ai_call_records SET outcome='failed',error_code='AI_INTERRUPTED',duration_ms=CAST((?-started)*1000 AS INTEGER) WHERE outcome='running' AND id IN (SELECT id FROM ai_leases WHERE expires<=?)",(stamp,stamp))
            con.execute('DELETE FROM ai_leases WHERE expires<=?',(stamp,))
            if con.execute('SELECT COUNT(*) FROM ai_leases').fetchone()[0]>=2 or con.execute('SELECT 1 FROM ai_leases WHERE actor=?',(actor.id,)).fetchone():raise FactoryError('AI_BUSY','每人同时一个、全平台同时最多两个模型请求')
            vision=bool(values.get('screenshot_ids'))
            if vision and con.execute('SELECT 1 FROM ai_leases WHERE vision=1').fetchone():raise FactoryError('AI_BUSY','已有图片写作请求正在进行')
            if con.execute('SELECT COUNT(*) FROM ai_call_records WHERE actor=? AND started>?',(actor.id,stamp-60)).fetchone()[0]>=10 or con.execute('SELECT COUNT(*) FROM ai_call_records WHERE started>?',(stamp-60,)).fetchone()[0]>=30:raise FactoryError('AI_RATE_LIMIT','请求过于频繁：每人每分钟10次，全平台30次')
            con.execute('INSERT INTO ai_leases VALUES(?,?,?,?,?)',(token,actor.id,cid,int(vision),stamp+900))
            con.execute('INSERT INTO ai_call_records(id,actor,project_id,connection_id,service_name,model,mode,started,duration_ms,outcome,error_code,input_tokens,output_tokens,project_name_snapshot) VALUES(?,?,?,?,?,?,?,?,NULL,?,NULL,NULL,NULL,?)',(token,actor.id,pid,cid,row['name'],model,values.get('mode','test'),stamp,'running',project['name'] if project else None))
        usage=[None,None];outcome='failed';error='AI_PROVIDER_ERROR'
        def check():
            with self.db.read() as con:latest=self._row(con,cid)
            if latest['version']!=row['version'] or (not admin and not latest['enabled']):raise FactoryError('AI_SERVICE_CHANGED','服务配置已变更或停用，请重新选择后重试')
            validate_url(row['base_url'],bool(row['allow_private']),bool(row['allow_http']),resolve=False)
        def count(value):
            for i,key in enumerate(('prompt_tokens','completion_tokens')):
                n=value.get(key) if isinstance(value,dict) else None
                if type(n) is int and 0<=n<=10**9:usage[i]=(usage[i] or 0)+n
        config=dict(provider=row['provider'],base_url=row['base_url'],api_key=secret['api_key'],model=model,allow_private=bool(row['allow_private']),allow_http=bool(row['allow_http']),_shared=True,_check=check,_usage=count,_connection_id=cid,_service_name=row['name'])
        try:
            check();result=work(config);check();outcome='succeeded';error=None;return result
        except FactoryError as exc:error=exc.code;outcome='cancelled' if error=='AI_CANCELLED' else 'failed';raise
        finally:
            with self.db.transaction() as con:
                con.execute('DELETE FROM ai_leases WHERE id=?',(token,))
                con.execute('UPDATE ai_call_records SET duration_ms=?,outcome=?,error_code=?,input_tokens=?,output_tokens=? WHERE id=?',(int((time.monotonic()-start)*1000),outcome,error,usage[0],usage[1],token))
    def probe(self,actor,values):
        self.service.require_role(actor,'admin')
        with self.db.read() as con:previous=self._row(con,values['connection_id']) if values.get('connection_id') else None
        config=self.config(values,previous)
        if previous and previous['version']!=values['expected_version']:raise FactoryError('REVISION_CONFLICT','服务配置已变化')
        config['_check']=lambda:validate_url(config['base_url'],config['allow_private'],config['allow_http'],resolve=False)
        # Discovery is read-only and uses the same network boundary. The AI guard
        # prevents repeated admin discovery calls from exhausting local threads.
        from .ai_provider import list_models
        with self.service.ai.guard:
            if actor.id in self.service.ai.active or len(self.service.ai.active)>=2:raise FactoryError('AI_BUSY','已有AI请求正在进行')
            self.service.ai.active.add(actor.id)
        try:return list_models(config)
        finally:
            with self.service.ai.guard:self.service.ai.active.discard(actor.id)
    def test(self,actor,cid,version):
        self.service.require_role(actor,'admin')
        with self.db.read() as con:row=self._row(con,cid)
        if row['version']!=version:raise FactoryError('REVISION_CONFLICT','服务配置已变化')
        from .ai_provider import complete
        result='ok'
        try:self.execute(actor,None,dict(connection_id=cid,model=row['default_model'],mode='test'),lambda c:complete(c,[{'role':'user','content':'Reply only OK.'}],32),admin=True)
        except FactoryError as exc:result=exc.code;raise
        finally:
            with self.db.transaction() as con:con.execute('UPDATE ai_connections SET tested_at=?,test_result=? WHERE id=? AND version=?',(now(),result,cid,version))
        return {'connected':True}
    def records(self,actor):
        self.service.require_role(actor,'admin')
        with self.db.read() as con:return [dict(r) for r in con.execute('SELECT c.*,u.username,COALESCE(p.name,c.project_name_snapshot) AS project_name,CASE WHEN c.project_id IS NOT NULL AND (p.id IS NULL OR d.project_id IS NOT NULL) THEN 1 ELSE 0 END AS project_deleted FROM ai_call_records c LEFT JOIN users u ON u.id=c.actor LEFT JOIN projects p ON p.id=c.project_id LEFT JOIN project_deletions d ON d.project_id=c.project_id ORDER BY c.started DESC LIMIT 200')]
