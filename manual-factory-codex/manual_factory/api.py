"""Authenticated local API. Export work is consumed by manual_factory.worker."""
import secrets
import os
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, Path as ApiPath, Request, Response as CookieResponse
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials, APIKeyCookie

from .errors import FactoryError
from .service import Service
from .settings import Principal, Settings
from . import __version__, schemas as s

ProjectId=Annotated[str,ApiPath(pattern=r'^prj_[0-9a-f]{32}$')]
JobId=Annotated[str,ApiPath(pattern=r'^job_[0-9a-f]{32}$')]
DocId=Annotated[str,ApiPath(pattern=r'^(doc|new)_[0-9a-f]{32}$')]
BaseId=Annotated[str,ApiPath(pattern=r'^base_[0-9a-f]{32}$')]
DraftId=Annotated[str,ApiPath(pattern=r'^aid_[0-9a-f]{32}$')]
GitPushTargetId=Annotated[str,ApiPath(pattern=r'^gpt_[0-9a-f]{32}$')]
GitPushJobId=Annotated[str,ApiPath(pattern=r'^gpush_[0-9a-f]{32}$')]


class BodyLimitMiddleware:
    def __init__(self,app,limit): self.app,self.limit=app,limit

    async def __call__(self,scope,receive,send):
        if scope['type']!='http': return await self.app(scope,receive,send)
        # ZIP route authenticates first, then streams into a bounded disk file.
        if scope.get('path') in ('/api/v1/sources/import/zip','/api/v1/materials/upload','/api/v1/prd/imports/upload') and scope.get('method')=='POST':
            return await self.app(scope,receive,send)
        # Bound actual streamed bytes, not just an untrusted Content-Length header.
        messages=[]; size=0
        while True:
            message=await receive()
            if message['type']=='http.disconnect': return
            size+=len(message.get('body',b''))
            if size>self.limit:
                response=JSONResponse({'error':{'code':'BODY_TOO_LARGE','message':'Request exceeds body limit'}},status_code=413)
                return await response(scope,receive,send)
            messages.append(message)
            if not message.get('more_body',False): break
        async def replay():
            if messages: return messages.pop(0)
            return await receive()
        await self.app(scope,replay,send)


def create_app(settings=None):
    settings=settings or Settings.from_env()
    if os.environ.get('MF_CONFIG_FILE'):
        from .deployment import require_ready
        require_ready(settings.storage)
    from .runtime_lock import lease
    with lease(settings.storage):service=Service(settings)
    @asynccontextmanager
    async def lifespan(app):
        from .runtime_lock import lease
        with lease(settings.storage):yield
    app=FastAPI(lifespan=lifespan,title='Manual Factory API',version=__version__,
        description='Local manual workbench. Does not build or deploy imported repositories.')
    material_enabled=os.environ.get("MF_ENABLE_MATERIALS", "").lower() in ("1", "true", "yes")
    prd_enabled=os.environ.get("MF_ENABLE_PRD", "1").lower() not in ("0", "false", "no")
    app.state.service=service
    app.add_middleware(BodyLimitMiddleware,limit=settings.max_body)

    @app.exception_handler(FactoryError)
    async def domain_error(request,exc):
        status={'UNAUTHORIZED':401,'FORBIDDEN':403,'IMPORT_METHOD_DISABLED':403,'NOT_FOUND':404,'REVISION_CONFLICT':409,
                'FEATURE_DISABLED':403,'WORKSPACE_ALREADY_ENABLED':409,'JOB_BUSY':409,'SOURCE_IN_USE':409,'SOURCE_CLEANUP_PENDING':409,'ARTIFACT_NOT_READY':409,'ARTIFACT_CHANGED':409,
                'ARTIFACT_EXPIRED':410,'ARTIFACT_DELETED':410,'DELETE_CHANGED':409,'REFERENCE_CONFIRMATION_REQUIRED':409,
                'GIT_TARGET_NOT_FOUND':404,'GIT_TARGET_CHANGED':409,'JOB_LEASE_LOST':409,'GIT_PUSH_CONFLICT':409,'GIT_PUSH_CONFIRMATION_REQUIRED':409,'GIT_PUSH_FORBIDDEN':403,
                'GIT_AUTH_FAILED':401,'GIT_PUSH_TIMEOUT':504,
                'LOGIN_RATE_LIMIT':429,'USER_EXISTS':409,'USER_PROTECTED':403,'LINK_STALE':409,'JOB_QUEUE_FULL':429,'STORAGE_QUOTA':507,'DISK_SPACE_LOW':507,
                'PRD_VERSION_IMMUTABLE':409,'PRD_VERSION_CONFLICT':409,
                'PRD_IMPORT_BATCH_BUSY':409,'PRD_IMPORT_IDEMPOTENCY_CONFLICT':409,'PRD_IMPORT_CONFLICT':409,'PRD_IMPORT_TARGET_CHANGED':409,'PRD_IMPORT_VALIDATION_FAILED':422,'PRD_CANDIDATE_PUBLISHED':409,'PRD_REQUIREMENT_IN_USE':409,
                'PRD_PRODUCT_LINE_EXISTS':409,'PRD_PRODUCT_LINE_IN_USE':409,
                'PRD_RULE_EXISTS':409,'PRD_RULE_BUILTIN':409,'PRD_RULE_IN_USE':409}.get(exc.code,400)
        if exc.code == 'PROJECT_ARCHIVED' and (
            request.url.path.endswith(('/metadata', '/workspaces/manual', '/workspaces/prd'))
            or request.url.path.startswith('/api/v1/prd/projects/')
        ):
            status = 409
        if '/prd/ai/' in request.url.path or '/ai-split/' in request.url.path:
            status={'PRD_AI_SPLIT_STALE':409,'PROJECT_ARCHIVED':409,
                    'AI_OUTPUT_INVALID':422,'AI_STRUCTURE_CHANGED':422,'SECRET_DETECTED':422,
                    'AI_BUSY':429,'AI_RATE_LIMIT':429,'AI_TIMEOUT':504,
                    'AI_NETWORK':502,'AI_PROVIDER_ERROR':502}.get(exc.code,status)
        return JSONResponse({'error':exc.as_dict()},status_code=exc.status or status)

    @app.exception_handler(RequestValidationError)
    async def input_error(request,exc):
        # Do not echo submitted values (which could include accidentally pasted credentials).
        return JSONResponse({'error':{'code':'INPUT_INVALID','message':'Request fields or types do not match the API schema'}},status_code=422)

    @app.exception_handler(OSError)
    async def filesystem_error(request,exc):
        return JSONResponse({'error':{'code':'STORAGE_ERROR','message':'Storage operation failed; check server access and configuration'}},status_code=400)

    @app.exception_handler(ValueError)
    async def value_error(request,exc):
        return JSONResponse({'error':{'code':'INPUT_INVALID','message':'Invalid document or source metadata'}},status_code=400)

    @app.exception_handler(Exception)
    async def unexpected_error(request,exc):
        return JSONResponse({'error':{'code':'INTERNAL_ERROR','message':'An unexpected server error occurred'}},status_code=500)

    cookie_name='manual_factory_session'
    public_origin=os.environ.get('MF_PUBLIC_URL','').rstrip('/')
    def secure_cookie(request):return request.url.scheme=='https' or public_origin.startswith('https://')

    @app.middleware('http')
    async def session_security(request,call_next):
        if not material_enabled and any(request.url.path==prefix or request.url.path.startswith(prefix+'/') for prefix in ('/api/v1/materials','/api/v1/material-projects')):
            return JSONResponse({'error':{'code':'FEATURE_DISABLED','message':'素材功能已暂时停用，已有数据保留。'}},status_code=403)
        if not prd_enabled and (request.url.path=='/api/v1/prd' or request.url.path.startswith('/api/v1/prd/')):
            return JSONResponse({'error':{'code':'FEATURE_DISABLED','message':'需求规格工作区功能未启用。'}},status_code=403)
        if os.environ.get('MF_COMPAT_READONLY')=='1' and request.url.path.startswith('/api/v1/') and request.method not in ('GET','HEAD','OPTIONS') and request.url.path not in ('/api/v1/auth/login','/api/v1/auth/logout'):
            return JSONResponse({'error':{'code':'COMPAT_READONLY','message':'当前为兼容回退只读模式，项目数据保留，暂不接受修改。'}},status_code=503)
        entry_page=request.method in ('GET','HEAD') and request.url.path in ('/','/index.html')
        if entry_page:
            # Archive timestamps and equal-sized HTML can collide in stat-based ETags.
            request.scope['headers']=[(k,v) for k,v in request.scope['headers'] if k.lower() not in (b'if-none-match',b'if-modified-since')]
        if request.url.path.startswith('/api/v1') and request.method not in ('GET','HEAD','OPTIONS'):
            if (settings.storage/'.maintenance').exists() and request.url.path!='/api/v1/auth/logout':
                return JSONResponse({'error':{'code':'MAINTENANCE','message':'Maintenance in progress; retry after the upgrade'}},status_code=503)
            origin=request.headers.get('origin')
            expected=public_origin or str(request.base_url).rstrip('/')
            bearer_request=request.headers.get('authorization','').lower().startswith('bearer ')
            if (origin and origin!=expected) or request.headers.get('sec-fetch-site')=='cross-site' or (not origin and not bearer_request and request.headers.get('x-requested-with')!='ManualFactory'):
                return JSONResponse({'error':{'code':'FORBIDDEN','message':'Same-origin requests are required'}},status_code=403)
        response=await call_next(request)
        if entry_page:
            response.headers['Cache-Control']='no-store'
        if request.url.path.startswith('/api/v1'):
            if 'cache-control' not in response.headers:response.headers['Cache-Control']='no-store'
            if response.status_code==401:
                response.delete_cookie(cookie_name,path='/api/v1',httponly=True,samesite='strict',secure=secure_cookie(request))
        return response

    bearer=HTTPBearer(auto_error=False)
    cookie_security=APIKeyCookie(name=cookie_name,auto_error=False)
    def session_token(request,credentials):
        return credentials.credentials if credentials and credentials.scheme.lower()=='bearer' else request.cookies.get(cookie_name,'')

    def current_actor(request:Request,credentials:Annotated[HTTPAuthorizationCredentials|None,Depends(bearer)],_cookie:Annotated[str|None,Depends(cookie_security)]):
        return service.users.authenticate(session_token(request,credentials))

    Actor=Annotated[Principal,Depends(current_actor)]
    router=APIRouter(prefix='/api/v1',responses={code:{'model':s.ErrorResponse} for code in (400,401,403,404,409,410,422,429,507)})

    @app.get('/health')
    def health()->dict[str,str]: return {'status':'ok','phase':'1'}

    @router.get('/me')
    def me(actor:Actor)->dict[str,Any]:
        with service.db.read() as con:
            row=con.execute('SELECT username,is_system FROM users WHERE id=?',(actor.id,)).fetchone()
        return {'id':actor.id,'role':actor.role,'username':row['username'],'protected':bool(row['is_system'])}

    @router.get('/runtime/capabilities')
    def runtime_capabilities(actor:Actor)->dict[str,Any]:
        return {'deployment_mode':settings.deployment_mode,'source_import_methods':list(settings.source_import_methods),'material_enabled':material_enabled,'prd_enabled':prd_enabled,'compat_readonly':os.environ.get('MF_COMPAT_READONLY')=='1'}

    @router.post('/auth/login')
    def login(body:s.UserLogin,request:Request,response:CookieResponse)->dict[str,Any]:
        result=service.users.login(body.username,body.password)
        if request.cookies.get(cookie_name):service.users.logout(request.cookies[cookie_name])
        response.set_cookie(cookie_name,result.pop('token'),max_age=result['expires_in'],path='/api/v1',httponly=True,samesite='strict',secure=secure_cookie(request))
        return result

    @router.post('/auth/logout')
    def logout(request:Request,response:CookieResponse,credentials:Annotated[HTTPAuthorizationCredentials|None,Depends(bearer)])->dict[str,Any]:
        result=service.users.logout(session_token(request,credentials))
        response.delete_cookie(cookie_name,path='/api/v1',httponly=True,samesite='strict',secure=secure_cookie(request))
        return result

    @router.put('/me/password')
    def own_password(body:s.OwnPassword,actor:Actor)->dict[str,Any]:
        return service.users.reset(actor,actor.id,body.password,body.current_password)

    @router.get('/users')
    def users(actor:Actor)->list[dict[str,Any]]:return service.users.list(actor)

    @router.post('/users',status_code=201)
    def create_user(body:s.UserCreate,actor:Actor)->dict[str,Any]:return service.users.create(actor,body.username,body.password,body.role)

    @router.put('/users/{user_id}')
    def update_user(user_id:str,body:s.UserUpdate,actor:Actor)->dict[str,Any]:return service.users.update(actor,user_id,body.expected_version,body.role,body.active)

    @router.put('/users/{user_id}/password')
    def reset_password(user_id:str,body:s.UserPassword,actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin')
        return service.users.reset(actor,user_id,body.password)

    @router.get('/users/{user_id}/deletion-preview')
    def user_deletion_preview(user_id:str,actor:Actor)->dict[str,Any]:
        from .user_actions import preview_delete
        return preview_delete(service,actor,user_id)

    @router.post('/users/{user_id}/delete')
    def user_delete(user_id:str,body:s.UserDeletion,actor:Actor)->dict[str,Any]:
        from .user_actions import delete_user
        return delete_user(service,actor,user_id,body.confirmation,body.plan_token)

    @router.post('/projects/{project_id}/members/batch')
    def members_batch(project_id:ProjectId,body:s.MemberBatch,actor:Actor)->dict[str,Any]:
        from .user_actions import batch_members
        return batch_members(service,actor,project_id,body.user_ids,body.action,body.access)

    @router.get('/projects/{project_id}/members')
    def project_members(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]:
        service.require_role(actor,'admin')
        with service.db.read() as con:
            service._project(con,project_id,actor,allow_material=True,allow_container=True)
            return [dict(r) for r in con.execute('SELECT m.actor,m.access,u.username FROM memberships m LEFT JOIN users u ON u.id=m.actor WHERE m.project_id=?',(project_id,))]

    @router.delete('/projects/{project_id}/members/{user_id}')
    def remove_member(project_id:ProjectId,user_id:str,actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin')
        from .database import audit
        with service.db.transaction() as con:
            service._project(con,project_id,actor,allow_material=True,allow_container=True)
            con.execute('DELETE FROM memberships WHERE project_id=? AND actor=?',(project_id,user_id))
            audit(con,actor.id,project_id,'project.member.remove',user_id)
        return {'removed':True}

    @router.get('/ai/config')
    def ai_config(actor:Actor)->dict[str,Any]: return service.ai_shared.status(actor)

    @router.put('/ai/config')
    def configure_ai(body:s.AIConfig,actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin','editor')
        raise FactoryError('AI_CONFIGURATION_MOVED','个人配置已停止用于写作，请由管理员在AI服务管理中创建共享服务')

    @router.delete('/ai/config')
    def clear_ai(actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin','editor')
        service.ai.clear(actor)
        return service.ai_shared.status(actor)

    @router.post('/ai/models')
    def ai_models(body:s.AIModelList,actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin','editor')
        raise FactoryError('AI_CONFIGURATION_MOVED','请在AI服务管理中获取共享服务模型')

    @router.post('/ai/test')
    def test_ai(actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin','editor')
        raise FactoryError('AI_CONFIGURATION_MOVED','请在AI服务管理中测试共享服务')

    @router.get('/ai/connections')
    def ai_connections(actor:Actor)->dict[str,Any]:return service.ai_shared.list(actor)

    @router.post('/ai/connections',status_code=201)
    def create_ai_connection(body:s.AIConnectionSave,actor:Actor)->dict[str,Any]:return service.ai_shared.save(actor,body.model_dump())

    @router.put('/ai/connections/{connection_id}')
    def edit_ai_connection(connection_id:s.AIConnectionId,body:s.AIConnectionSave,actor:Actor)->dict[str,Any]:return service.ai_shared.save(actor,body.model_dump(),connection_id)

    @router.post('/ai/connections/discover')
    def discover_ai_models(body:s.AIConnectionProbe,actor:Actor)->dict[str,Any]:return service.ai_shared.probe(actor,body.model_dump())

    @router.get('/ai/connections/{connection_id}/impacts')
    def ai_impacts(connection_id:s.AIConnectionId,actor:Actor)->dict[str,Any]:return service.ai_shared.impacts(actor,connection_id)

    @router.put('/ai/connections/{connection_id}/availability')
    def ai_availability(connection_id:s.AIConnectionId,body:s.AIConnectionAvailability,actor:Actor)->dict[str,Any]:return service.ai_shared.availability(actor,connection_id,body.model_dump())

    @router.delete('/ai/connections/{connection_id}')
    def remove_ai_connection(connection_id:s.AIConnectionId,body:s.AIConnectionDelete,actor:Actor)->dict[str,Any]:return service.ai_shared.delete(actor,connection_id,body.model_dump())

    @router.post('/ai/connections/{connection_id}/test')
    def test_ai_connection(connection_id:s.AIConnectionId,body:s.AIConnectionVersion,actor:Actor)->dict[str,Any]:return service.ai_shared.test(actor,connection_id,body.expected_version)

    @router.get('/ai/calls')
    def ai_calls(actor:Actor)->list[dict[str,Any]]:return service.ai_shared.records(actor)

    @router.get('/projects/{project_id}/ai/preference')
    def ai_preference(project_id:ProjectId,actor:Actor)->dict[str,Any]:return service.ai_shared.preference(actor,project_id)

    @router.put('/projects/{project_id}/ai/preference')
    def save_ai_preference(project_id:ProjectId,body:s.AIPreference,actor:Actor)->dict[str,Any]:return service.ai_shared.preference(actor,project_id,body.model_dump())

    @router.post('/projects/{project_id}/ai/generate')
    def generate_ai(project_id:ProjectId,body:s.AIGenerate,actor:Actor)->dict[str,Any]:
        return service.ai_generate(actor,project_id,body.model_dump())

    @router.post('/projects/{project_id}/ai/stream')
    def stream_ai(project_id:ProjectId,body:s.AIGenerate,request:Request,actor:Actor):
        from .ai_stream import events
        with service.db.read() as con:service._project(con,project_id,actor,True)
        return StreamingResponse(events(service,actor,project_id,body.model_dump(),request),media_type='text/event-stream',
            headers={'Cache-Control':'no-store','X-Accel-Buffering':'no'})

    @router.post('/projects/{project_id}/ai/batch/apply')
    def apply_ai_batch(project_id:ProjectId,body:s.AIBatchApply,actor:Actor)->s.ProjectResponse:
        ids=[c.doc_id for c in body.candidates]
        if None in ids or len(set(ids))!=len(ids) or any(c.expected_revision!=body.expected_revision for c in body.candidates):
            raise FactoryError('INPUT_INVALID','Choose distinct existing articles from the same project revision')
        return service.mutate(actor,project_id,body.expected_revision,'operations',
            [{'op':'OVERRIDE','doc_id':c.doc_id,'content':c.content} for c in body.candidates])

    @router.get('/projects/{project_id}/ai/screenshots')
    def ai_screenshots(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]:return service.ai_screenshots.list(actor,project_id)

    @router.post('/projects/{project_id}/ai/screenshots',status_code=201)
    async def upload_ai_screenshot(project_id:ProjectId,request:Request,actor:Actor)->dict[str,Any]:
        data=await request.body()
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(service.ai_screenshots.upload,actor,project_id,data)

    @router.get('/projects/{project_id}/ai/screenshots/{shot_id}')
    def ai_screenshot(project_id:ProjectId,shot_id:Annotated[str,ApiPath(pattern=r'^shot_[0-9a-f]{32}$')],actor:Actor,thumbnail:bool=True):
        data,mime=service.ai_screenshots.content(actor,project_id,shot_id,thumbnail)
        return Response(data,media_type=mime,headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})

    @router.delete('/projects/{project_id}/ai/screenshots/{shot_id}')
    def delete_ai_screenshot(project_id:ProjectId,shot_id:Annotated[str,ApiPath(pattern=r'^shot_[0-9a-f]{32}$')],actor:Actor)->dict[str,bool]:return service.ai_screenshots.delete(actor,project_id,shot_id)

    @router.get('/projects/{project_id}/ai/drafts')
    def ai_drafts(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]:
        from .ai_drafts import AIDrafts
        return AIDrafts(service).list(actor,project_id)

    @router.get('/projects/{project_id}/ai/drafts/{draft_id}')
    def ai_draft(project_id:ProjectId,draft_id:DraftId,actor:Actor)->dict[str,Any]:
        from .ai_drafts import AIDrafts
        return AIDrafts(service).list(actor,project_id,draft_id)

    @router.put('/projects/{project_id}/ai/drafts')
    def save_ai_draft(project_id:ProjectId,body:s.AIDraftSave,actor:Actor)->dict[str,Any]:
        from .ai_drafts import AIDrafts
        return AIDrafts(service).save(actor,project_id,body.model_dump())

    @router.delete('/projects/{project_id}/ai/drafts/{draft_id}')
    def delete_ai_draft(project_id:ProjectId,draft_id:DraftId,body:s.AIDraftDelete,actor:Actor)->dict[str,bool]:
        from .ai_drafts import AIDrafts
        return AIDrafts(service).delete(actor,project_id,draft_id,body.draft_version)

    @router.get('/system/storage')
    def storage_status(actor:Actor)->dict[str,int]:
        service.require_role(actor,'admin')
        return service.capacity.report()

    @router.get('/system/overview')
    def system_overview(actor:Actor)->dict[str,Any]: return service.system_overview(actor)

    @router.get('/word-templates')
    def word_templates(actor:Actor)->dict[str,Any]: return service.templates.list(actor)

    @router.post('/word-templates',status_code=201)
    def create_word_template(body:s.CreateWordTemplate,actor:Actor)->dict[str,Any]:
        return service.templates.create(actor,body.model_dump())

    @router.get('/word-templates/{template_id}/download')
    def download_word_template(template_id:s.TemplateId,actor:Actor):
        service.templates.visible(template_id)
        _,data=service.templates.resolve(template_id)
        return Response(data,media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            headers={'Content-Disposition':'attachment; filename="word-style-reference.docx"'})

    @router.post('/word-templates/{template_id}/sample')
    def word_template_sample(template_id:s.TemplateId,actor:Actor):
        return Response(service.templates.sample(actor,template_id),media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            headers={'Content-Disposition':'attachment; filename="word-template-sample.docx"'})

    @router.put('/word-templates/{template_id}/availability')
    def word_template_availability(template_id:s.TemplateId,body:s.TemplateAvailability,actor:Actor)->dict[str,Any]:
        return service.templates.availability(actor,template_id,body.active)

    @router.get('/word-templates/{template_id}/deletion-preview')
    def preview_template_deletion(template_id:s.TemplateId,actor:Actor,scope:Literal['version','family']='version')->dict[str,Any]:
        return service.templates.deletion_preview(actor,template_id,scope)

    @router.delete('/word-templates/{template_id}')
    def delete_template(template_id:s.TemplateId,body:s.TemplateDeletion,actor:Actor)->dict[str,Any]:
        return service.templates.delete(actor,template_id,body.model_dump())

    @router.put('/projects/{project_id}/word-template')
    def select_word_template(project_id:ProjectId,body:s.WordTemplateSelection,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'word_template',body.template_id)

    @router.post('/sources/import/local',status_code=201)
    def import_local(body:s.LocalImport,actor:Actor)->dict[str,Any]:
        return service.import_source(actor,body.display_name,'local',{'directory':body.directory})

    @router.post('/sources/import/zip',status_code=201,openapi_extra={'requestBody':{'required':True,'content':{'application/zip':{'schema':{'type':'string','format':'binary'}}}}})
    async def import_zip(request:Request,actor:Actor,display_name:s.Name)->dict[str,Any]:
        import tempfile
        from starlette.concurrency import run_in_threadpool
        from .zip_import import MAX_UPLOAD
        service.require_role(actor,'admin')
        settings.require_import_method('zip')
        if request.headers.get('content-type','').split(';')[0] not in ('application/zip','application/octet-stream'):
            raise FactoryError('ARCHIVE_INVALID','Upload a ZIP file')
        # Reserve before receiving; release and remove partial uploads on errors/disconnect.
        with service.capacity.reserve(MAX_UPLOAD),tempfile.TemporaryFile(dir=settings.storage) as stream:
            size=0
            async for chunk in request.stream():
                size+=len(chunk)
                if size>MAX_UPLOAD:raise FactoryError('ZIP_UPLOAD_LIMIT','ZIP upload exceeds 128 MiB')
                await run_in_threadpool(stream.write,chunk)
            return await run_in_threadpool(service.import_zip,actor,display_name,stream)

    @router.post('/sources/import/git',status_code=201)
    def import_git(body:s.GitImport,actor:Actor)->dict[str,Any]:
        return service.import_source(actor,body.display_name,'git',{'repository_url':body.repository_url,'ref':body.ref})

    @router.post('/sources/git/credential')
    def git_credential(body:s.GitCredential,actor:Actor)->dict[str,Any]:
        return service.git_credentials.save(actor,body.repository_url,body.username,body.token)

    @router.get('/system/ai-services')
    def ai_services(actor:Actor)->list[dict[str,Any]]:return service.ai_services.list(actor)

    @router.put('/system/ai-services')
    def save_ai_service(body:s.AIServiceSave,actor:Actor)->dict[str,Any]:
        service.require_role(actor,'admin');raise FactoryError('AI_CONFIGURATION_MOVED','地址授权已整合进AI服务管理')

    @router.delete('/system/ai-services')
    def delete_ai_service(body:s.AIServiceDelete,actor:Actor)->dict[str,bool]:
        service.require_role(actor,'admin');raise FactoryError('AI_CONFIGURATION_MOVED','历史域名策略已保留，地址授权在AI服务管理中维护')

    @router.get('/system/git-servers')
    def git_servers(actor:Actor)->list[dict[str,Any]]:return service.git_servers.list(actor)

    @router.put('/system/git-servers')
    def save_git_server(body:s.GitServerSave,actor:Actor)->dict[str,Any]:return service.git_servers.save(actor,body.model_dump())

    @router.get('/system/git-push-targets')
    def admin_git_push_targets(actor:Actor)->dict[str,Any]:return service.git_push.list_admin_targets(actor)

    @router.post('/system/git-push-targets',status_code=201)
    def create_git_push_target(body:s.GitPushTargetSave,actor:Actor)->dict[str,Any]:return service.git_push.save_target(actor,body.model_dump())

    @router.put('/system/git-push-targets/{target_id}')
    def update_git_push_target(target_id:GitPushTargetId,body:s.GitPushTargetSave,actor:Actor)->dict[str,Any]:return service.git_push.save_target(actor,body.model_dump(),target_id)

    @router.delete('/system/git-push-targets/{target_id}')
    def delete_git_push_target(target_id:GitPushTargetId,body:s.GitPushTargetDelete,actor:Actor)->dict[str,Any]:return service.git_push.delete_target(actor,target_id,body.expected_version,body.confirmation)

    @router.post('/system/git-push-targets/{target_id}/test')
    def test_git_push_target(target_id:GitPushTargetId,actor:Actor)->dict[str,Any]:return service.git_push.test_target(actor,target_id)

    @router.get('/git-push/targets')
    def git_push_targets(actor:Actor)->dict[str,Any]:return service.git_push.list_targets(actor)

    @router.post('/git-push/personal-credential/status')
    def git_push_personal_status(body:s.GitAccess,actor:Actor)->dict[str,Any]:return service.git_push.personal_credential_status(actor,body.repository_url)

    @router.post('/git-push/personal-credential')
    def git_push_personal_save(body:s.GitPushPersonalCredential,actor:Actor)->dict[str,Any]:return service.git_push.save_personal_credential(actor,body.repository_url,body.username,body.token)

    @router.post('/git-push/personal-credential/remove')
    def git_push_personal_remove(body:s.GitAccess,actor:Actor)->dict[str,Any]:return service.git_push.clear_personal_credential(actor,body.repository_url)

    @router.post('/baselines/{baseline_id}/git-push/preflight')
    def git_push_preflight(baseline_id:BaseId,body:s.GitPushPreflight,actor:Actor)->dict[str,Any]:return service.git_push.preflight(actor,baseline_id,body.model_dump())

    @router.post('/baselines/{baseline_id}/git-push',status_code=202)
    def git_push_create(baseline_id:BaseId,body:s.GitPushCreate,actor:Actor)->dict[str,Any]:return service.git_push.create_job(actor,baseline_id,body.model_dump())

    @router.get('/baselines/{baseline_id}/git-push/jobs')
    def git_push_jobs(baseline_id:BaseId,actor:Actor)->list[dict[str,Any]]:return service.git_push.list_jobs(actor,baseline_id)

    @router.get('/git-push/jobs/{job_id}')
    def git_push_job(job_id:GitPushJobId,actor:Actor)->dict[str,Any]:return service.git_push.get_job(actor,job_id)

    @router.post('/projects/{project_id}/publish-source',status_code=201)
    def publish_project_source(project_id:ProjectId,body:s.PublishProjectSource,actor:Actor)->dict[str,Any]:
        return service.publish_project_as_source(actor,project_id,body.display_name,body.expected_revision,body.accept_reference_risks)

    @router.post('/sources/git/status')
    def git_credential_status(body:s.GitAccess,actor:Actor)->dict[str,Any]:return service.git_credentials.status(actor,body.repository_url)

    @router.post('/sources/git/credential/remove')
    def remove_git_credential(body:s.GitAccess,actor:Actor)->dict[str,Any]:return service.git_credentials.clear(actor,body.repository_url)

    @router.post('/sources/git/validate')
    def validate_git_access(body:s.GitAccess,actor:Actor)->dict[str,Any]:return service.git_credentials.validate(actor,body.repository_url,body.ref)

    @router.get('/sources')
    def sources(actor:Actor)->list[dict[str,Any]]: return service.sources(actor)

    @router.get('/baselines')
    def baselines(actor:Actor)->list[dict[str,Any]]: return service.baselines(actor)

    @router.get('/baselines/{baseline_id}/deletion-preview')
    def source_deletion_preview(baseline_id:BaseId,actor:Actor)->dict[str,Any]:
        from .source_deletion import SourceDeletion
        return SourceDeletion(service).preview(actor,baseline_id)

    @router.delete('/baselines/{baseline_id}')
    def delete_source(baseline_id:BaseId,body:s.ProjectDeletion,actor:Actor)->dict[str,bool]:
        from .source_deletion import SourceDeletion
        return SourceDeletion(service).delete(actor,baseline_id,body.confirmation,body.plan_token)

    @router.get('/baselines/{baseline_id}/summary')
    def baseline_summary(baseline_id:BaseId,actor:Actor)->dict[str,Any]:
        manifest=service.baselines(actor,baseline_id)
        return {key:manifest.get(key) for key in ('id','base_url','package')}

    @router.get('/baselines/{baseline_id}')
    def baseline(baseline_id:BaseId,actor:Actor)->dict[str,Any]: return service.baselines(actor,baseline_id)

    from .material_api import install as install_material_api
    install_material_api(router,service,Actor)

    @router.post('/material-projects',status_code=201)
    def create_material_project(body:s.CreateMaterialProject,actor:Actor)->s.ProjectResponse:
        from .material_projects import MaterialProjects
        return MaterialProjects(service).create(actor,body.model_dump())

    @router.get('/material-projects')
    def material_projects(actor:Actor)->list[s.ProjectResponse]:
        return service.projects(actor,'material')

    @router.get('/material-projects/{project_id}/content')
    def material_content(project_id:ProjectId,actor:Actor)->dict[str,Any]:
        from .material_projects import MaterialProjects
        return MaterialProjects(service).content(actor,project_id)

    @router.put('/material-projects/{project_id}/content')
    def save_material_content(project_id:ProjectId,body:s.MaterialContentSave,actor:Actor)->s.ProjectResponse:
        from .material_projects import MaterialProjects
        return MaterialProjects(service).save(actor,project_id,body.expected_revision,[c.model_dump() for c in body.chapters])

    @router.post('/projects',status_code=201)
    def create_project(body:s.CreateProject,actor:Actor)->s.ProjectResponse: return service.create_project(actor,body.model_dump())

    @router.get('/projects', operation_id='listProjectsUnified')
    def projects(actor: Actor, view: Literal['legacy','unified']='legacy',
                 workspace_filter: Literal['all','manual','prd']='all') -> list[s.UnifiedProjectSummary] | list[s.ProjectResponse]:
        items = service.projects(actor, view=view, workspace_filter=workspace_filter)
        if view == 'unified':
            return [s.UnifiedProjectSummary.model_validate(item) for item in items]
        return [s.ProjectResponse.model_validate(item) for item in items]

    def require_prd_enabled():
        if not prd_enabled:
            raise FactoryError('FEATURE_DISABLED', 'The PRD feature is disabled')

    @router.post('/projects/container', status_code=201, operation_id='createProjectContainer')
    def create_container(body: s.ProjectContainerCreateRequest, actor: Actor) -> s.UnifiedProjectOverview:
        values = body.model_dump(exclude={'prd'})
        if body.prd is not None:
            values.update(body.prd.model_dump(exclude_unset=True))
            values['enable_prd'] = True
        if values['enable_prd']:
            require_prd_enabled()
        return service.create_container(actor, values)

    @router.get('/projects/{project_id}/overview', operation_id='getProjectOverview')
    def project_overview(project_id: ProjectId, actor: Actor) -> s.UnifiedProjectOverview:
        return service.project_overview(actor, project_id)

    @router.put('/projects/{project_id}/metadata', operation_id='updateProjectMetadata')
    def update_project_metadata(project_id: ProjectId, body: s.ProjectMetadataUpdateRequest, actor: Actor) -> s.UnifiedProjectOverview:
        return service.update_project_metadata(actor, project_id, body.model_dump())

    @router.post('/projects/{project_id}/workspaces/manual', status_code=201, operation_id='enableManualWorkspace')
    def enable_manual_workspace(project_id: ProjectId, body: s.EnableManualWorkspaceRequest, actor: Actor) -> s.UnifiedProjectOverview:
        return service.enable_manual_workspace(actor, project_id, body.baseline_id)

    @router.post('/projects/{project_id}/workspaces/prd', status_code=201, operation_id='enablePrdWorkspace')
    def enable_prd_workspace(project_id: ProjectId, body: s.EnablePrdWorkspaceRequest, actor: Actor) -> s.UnifiedProjectOverview:
        require_prd_enabled()
        return service.enable_prd_workspace(actor, project_id, body.model_dump())

    @router.get('/projects/{project_id}')
    def project(project_id:ProjectId,actor:Actor)->s.ProjectResponse: return service.project(actor,project_id)

    @router.get('/projects/{project_id}/deletion-preview')
    def project_deletion_preview(project_id:ProjectId,actor:Actor)->dict[str,Any]:
        from .project_deletion import ProjectDeletion
        return ProjectDeletion(service).preview(actor,project_id)

    @router.post('/projects/{project_id}/delete')
    def project_delete(project_id:ProjectId,body:s.ProjectDeletion,actor:Actor)->dict[str,Any]:
        from .project_deletion import ProjectDeletion
        return ProjectDeletion(service).delete(actor,project_id,body.confirmation,body.plan_token)

    @router.get('/projects/{project_id}/external-links')
    def external_links(project_id:ProjectId,actor:Actor,include_removed:bool=False)->dict[str,Any]:
        from .external_links import ExternalLinks
        return ExternalLinks(service).scan(actor,project_id,include_removed)[0]

    @router.post('/projects/{project_id}/external-links/preview')
    def external_link_preview(project_id:ProjectId,body:s.ExternalLinkPreview,actor:Actor)->dict[str,Any]:
        from .external_links import ExternalLinks
        return ExternalLinks(service).preview(actor,project_id,body.expected_revision,body.occurrence_ids,body.new_url,body.mode,body.old_prefix)[0]

    @router.post('/projects/{project_id}/external-links/apply')
    def external_link_apply(project_id:ProjectId,body:s.ExternalLinkApply,actor:Actor)->s.ProjectResponse:
        from .external_links import ExternalLinks
        return ExternalLinks(service).apply(actor,project_id,body.expected_revision,body.occurrence_ids,body.new_url,body.plan_token,body.mode,body.old_prefix)

    @router.put('/projects/{project_id}/name')
    def rename_project(project_id:ProjectId,body:s.ProjectRename,actor:Actor)->s.ProjectResponse:
        return service.rename_project(actor,project_id,body.expected_revision,body.name)

    @router.put('/projects/{project_id}/archive')
    def archive(project_id:ProjectId,body:s.Archive,actor:Actor)->s.ProjectResponse:
        return service.archive(actor,project_id,body.expected_revision,body.archived)

    @router.get('/projects/{project_id}/tree')
    def tree(project_id:ProjectId,actor:Actor)->dict[str,Any]: return service.tree(actor,project_id)

    @router.get('/projects/{project_id}/navigation')
    def navigation(project_id:ProjectId,actor:Actor)->dict[str,Any]:
        from .navigation import Navigation
        return Navigation(service).read(actor,project_id)

    @router.post('/projects/{project_id}/navigation/move-preview')
    def navigation_preview(project_id:ProjectId,body:s.NavigationMove,actor:Actor)->dict[str,Any]:
        from .navigation import Navigation
        return Navigation(service).move(actor,project_id,body.model_dump(),preview=True)

    @router.post('/projects/{project_id}/navigation/move')
    def navigation_move(project_id:ProjectId,body:s.NavigationMove,actor:Actor)->dict[str,Any]:
        from .navigation import Navigation
        return Navigation(service).move(actor,project_id,body.model_dump())

    @router.get('/projects/{project_id}/change-summary')
    def change_summary(project_id:ProjectId,actor:Actor)->dict[str,Any]: return service.change_summary(actor,project_id)

    @router.put('/projects/{project_id}/delivery')
    def delivery(project_id:ProjectId,body:s.Delivery,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'delivery',body.model_dump(exclude={'expected_revision'}))

    @router.get('/projects/{project_id}/quality-report')
    def quality_report(project_id:ProjectId,actor:Actor,download:bool=False):
        report=service.quality_report(actor,project_id)
        return JSONResponse(report,headers={'Content-Disposition':'attachment; filename="quality-report.json"'} if download else {})

    @router.put('/projects/{project_id}/platform-settings')
    def platform_settings(project_id:ProjectId,body:s.PlatformSettings,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'platform_settings',body.model_dump(exclude={'expected_revision'}))

    @router.get('/projects/{project_id}/docs/{doc_id}')
    def document(project_id:ProjectId,doc_id:DocId,actor:Actor)->s.DocumentResponse: return service.document(actor,project_id,doc_id)

    @router.get('/projects/{project_id}/docs/{doc_id}/comparison')
    def comparison(project_id:ProjectId,doc_id:DocId,actor:Actor,mode:Literal['draft','final']='draft')->dict[str,Any]:
        return service.comparison(actor,project_id,doc_id,mode)

    @router.put('/projects/{project_id}/docs/{doc_id}')
    def edit_document(project_id:ProjectId,doc_id:DocId,body:s.EditDocument,actor:Actor)->s.ProjectResponse:
        return service.edit_document(actor,project_id,body.expected_revision,doc_id,body.content,body.mutation_id)

    @router.post('/projects/{project_id}/ops')
    def operations(project_id:ProjectId,body:s.Operations,actor:Actor)->s.ProjectResponse:
        from .timing import current
        record=current.get()
        if record is not None:record.update(operation_count=len(body.operations),operation_types=sorted({o.op for o in body.operations}),operation_path='status' if all(o.op in ('REMOVE','RESTORE') for o in body.operations) else 'full')
        return service.mutate(actor,project_id,body.expected_revision,'operations',[o.model_dump() for o in body.operations])

    @router.put('/projects/{project_id}/scope')
    def scope(project_id:ProjectId,body:s.Scope,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'scope',body.excluded_document_ids)

    @router.post('/projects/{project_id}/replacements/preview')
    def replacement_preview(project_id:ProjectId,body:s.ReplacementPreview,actor:Actor)->dict[str,Any]:
        return service.replace_text(actor,project_id,body.expected_revision,body.find,body.replacement,body.document_ids,include_attributes=body.include_attributes,ignore_case=body.ignore_case)

    @router.post('/projects/{project_id}/replacements/apply')
    def replacement_apply(project_id:ProjectId,body:s.ReplacementApply,actor:Actor)->s.ProjectResponse:
        return service.replace_text(actor,project_id,body.expected_revision,body.find,body.replacement,body.document_ids,body.match_ids,body.include_attributes,body.ignore_case)

    @router.post('/projects/{project_id}/replacements/undo')
    def undo_replacement(project_id:ProjectId,body:s.Versioned,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'undo_replacement',None)

    @router.put('/projects/{project_id}/docs/{doc_id}/route')
    def article_route(project_id:ProjectId,doc_id:DocId,body:s.ArticleRoute,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'route',{'doc_id':doc_id,'slug':body.slug})

    @router.put('/projects/{project_id}/docs/{doc_id}/title')
    def article_title(project_id:ProjectId,doc_id:DocId,body:s.ArticleTitle,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'title',{'doc_id':doc_id,'title':body.title,'sidebar_label':body.sidebar_label})

    @router.put('/projects/{project_id}/modules')
    def modules(project_id:ProjectId,body:s.Modules,actor:Actor)->s.ProjectResponse:
        return service.mutate(actor,project_id,body.expected_revision,'modules',body.remove_modules)

    @router.post('/projects/{project_id}/members')
    def grant(project_id:ProjectId,body:s.Grant,actor:Actor)->dict[str,Any]:
        return service.grant(actor,project_id,body.actor_id,body.access)

    @router.get('/projects/{project_id}/validation')
    def validation(project_id:ProjectId,actor:Actor)->dict[str,Any]: return service.validation(actor,project_id)

    @router.post('/projects/{project_id}/assets',status_code=201)
    def upload_asset(project_id:ProjectId,body:s.AssetUpload,actor:Actor)->dict[str,Any]:
        return service.upload_asset(actor,project_id,body.expected_revision,body.resource,body.data_base64)

    @router.post('/projects/{project_id}/assets/upload',status_code=201)
    def upload_project_image(project_id:ProjectId,body:s.ProjectImageUpload,actor:Actor)->dict[str,Any]:
        return service.upload_project_image(actor,project_id,body.expected_revision,body.data_base64)

    @router.get('/projects/{project_id}/assets')
    def assets(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]: return service.assets(actor,project_id)

    @router.get('/projects/{project_id}/assets/catalog')
    def catalog(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]: return service.asset_catalog(actor,project_id)

    @router.get('/projects/{project_id}/assets/usage')
    def image_usage(project_id:ProjectId,actor:Actor,expected_revision:int|None=None)->dict[str,Any]:
        return service.image_usage(actor,project_id,expected_revision)

    @router.post('/projects/{project_id}/assets/reference')
    def image_reference(project_id:ProjectId,body:s.ImageReference,actor:Actor)->dict[str,Any]:
        return service.image_reference(actor,project_id,body.image_id,body.doc_id,body.expected_revision)

    @router.post('/projects/{project_id}/assets/cleanup/preview')
    def cleanup_preview(project_id:ProjectId,body:s.Versioned,actor:Actor)->dict[str,Any]:
        return service.cleanup_images(actor,project_id,body.expected_revision)

    @router.post('/projects/{project_id}/assets/cleanup/apply')
    def cleanup_images(project_id:ProjectId,body:s.ImageCleanup,actor:Actor)->dict[str,Any]:
        return service.cleanup_images(actor,project_id,body.expected_revision,body.resources)

    @router.get('/projects/{project_id}/images/{image_id}')
    def image(request:Request,project_id:ProjectId,image_id:Annotated[str,ApiPath(pattern=r'^image_[0-9a-f]{32}$')],actor:Actor,standard:bool=False,full:bool=False,thumbnail:bool=False,compact:bool=False):
        payload,mime,etag=service.asset_preview(actor,project_id,image_id,standard,full,thumbnail,request.headers.get('if-none-match'),compact)
        headers={'Cache-Control':'private, no-cache','ETag':etag,'Vary':'Cookie, Authorization','X-Content-Type-Options':'nosniff'}
        return Response(payload,status_code=304 if payload is None else 200,media_type=mime,headers=headers)

    @router.delete('/projects/{project_id}/assets/{asset_id}')
    def restore_asset(project_id:ProjectId,asset_id:Annotated[str,ApiPath(pattern=r'^asset_[0-9a-f]{32}$')],body:s.Versioned,actor:Actor)->dict[str,Any]:
        return service.restore_asset(actor,project_id,body.expected_revision,asset_id)

    @router.post('/projects/{project_id}/exports',status_code=202)
    def enqueue(project_id:ProjectId,body:s.ExportRequest,actor:Actor)->s.JobResponse:
        return service.enqueue(actor,project_id,body.expected_revision,body.outputs,body.reference_confirmation)

    @router.get('/projects/{project_id}/exports')
    def history(project_id:ProjectId,actor:Actor)->list[s.JobResponse]: return service.history(actor,project_id)

    @router.post('/projects/{project_id}/exports/deletion-preview')
    def preview_delivery_deletion(project_id:ProjectId,body:s.DeliveryDeletionPreview,actor:Actor)->dict[str,Any]:
        from .delivery_deletion import DeliveryDeletion
        return DeliveryDeletion(service).preview(actor,project_id,body.job_ids)

    @router.post('/projects/{project_id}/exports/delete')
    def delete_deliveries(project_id:ProjectId,body:s.DeliveryDeletionApply,actor:Actor)->dict[str,Any]:
        from .delivery_deletion import DeliveryDeletion
        return DeliveryDeletion(service).delete(actor,project_id,body.job_ids,body.confirmation,body.plan_token)

    @router.get('/projects/{project_id}/revisions')
    def revisions(project_id:ProjectId,actor:Actor)->list[dict[str,Any]]: return service.revisions(actor,project_id)

    @router.get('/projects/{project_id}/revision-comparison')
    def compare_revisions(project_id:ProjectId,before:str,after:str,actor:Actor)->dict[str,Any]:
        return service.compare_revisions(actor,project_id,before,after)

    @router.get('/exports/{job_id}')
    def job(job_id:JobId,actor:Actor)->s.JobResponse: return service.job(actor,job_id)

    @router.get('/exports/{job_id}/quality-report',response_class=FileResponse)
    def frozen_quality_report(job_id:JobId,actor:Actor):
        return FileResponse(service.frozen_quality_report(actor,job_id),media_type='application/json',filename='frozen-quality-report.json')

    @router.post('/exports/{job_id}/retry',status_code=202)
    def retry(job_id:JobId,body:s.RetryRequest,actor:Actor)->s.JobResponse: return service.retry(actor,job_id,body.outputs)

    @router.get('/exports/{job_id}/artifacts/{kind}',response_class=FileResponse)
    def artifact(job_id:JobId,kind:Literal['zip','docx'],actor:Actor):
        path=service.artifact(actor,job_id,kind)
        return FileResponse(path,filename='manual.'+kind,media_type='application/zip' if kind=='zip' else 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')

    from .prd_api import mount as mount_prd
    mount_prd(router,service,Actor)
    app.include_router(router)
    frontend=Path(__file__).resolve().parents[1]/'frontend'/'dist'
    if frontend.is_dir(): app.mount('/',StaticFiles(directory=frontend,html=True),name='workbench')
    from .timing import TimingMiddleware
    app.add_middleware(TimingMiddleware)
    return app
