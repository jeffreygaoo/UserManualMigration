"""Stage-two material APIs. Raw uploads authenticate before streaming to disk."""
import hashlib
import json
from pathlib import Path
import tempfile
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import Query, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from . import schemas as s
from .database import identifier
from .errors import FactoryError
from .material_library import MaterialLibrary
from .material_parser import FILE_LIMIT, ZIP_LIMIT, MIMES
from .storage import safe_relative


def install(router,service,Actor):
    library=MaterialLibrary(service)
    Project=Annotated[str,Query(pattern=r'^prj_[0-9a-f]{32}$')]

    @router.get('/materials')
    def materials(actor:Actor,project_id:Project|None=None):return library.list(actor,project_id)

    @router.post('/materials/batches',status_code=201)
    def create_batch(body:s.MaterialBatchCreate,actor:Actor):return library.create_batch(actor,body.name,body.project_id)

    @router.get('/materials/batches/{batch_id}')
    def batch(batch_id:str,actor:Actor):return library.batch(actor,batch_id)

    @router.post('/materials/batches/{batch_id}/complete')
    def complete_batch(batch_id:str,actor:Actor):
        library.batch(actor,batch_id)
        with service.db.transaction() as con:
            row=con.execute('SELECT * FROM material_batches WHERE id=?',(batch_id,)).fetchone()
            library.access(con,actor,row['project_id'],True)
            if row['owner']!=actor.id:raise FactoryError('FORBIDDEN','Only the uploader can complete the directory batch')
            if row['state']!='open':raise FactoryError('REVISION_CONFLICT','Directory batch is already closed')
            con.execute("UPDATE material_batches SET state='succeeded' WHERE id=?",(batch_id,))
        return library.batch(actor,batch_id)

    @router.get('/materials/batches/{batch_id}/original')
    def batch_original(batch_id:str,actor:Actor):
        library.batch(actor,batch_id)
        with service.db.read() as con:row=con.execute('SELECT * FROM material_batches WHERE id=?',(batch_id,)).fetchone()
        if not row['source_key']:raise FactoryError('NOT_FOUND','Directory upload has no ZIP original')
        data=library.checked_bytes(row['source_key'],row['sha256'])
        return Response(data,media_type='application/zip',headers={'Content-Disposition':"attachment; filename*=UTF-8''"+quote(row['name'],safe=''),'X-Content-Type-Options':'nosniff'})

    @router.post('/materials/batches/{batch_id}/retry',status_code=202)
    def retry_batch(batch_id:str,actor:Actor):
        library.batch(actor,batch_id)
        with service.db.transaction() as con:
            row=con.execute('SELECT * FROM material_batches WHERE id=?',(batch_id,)).fetchone()
            library.access(con,actor,row['project_id'],True)
            if row['owner']!=actor.id:raise FactoryError('FORBIDDEN','Only the uploader can retry this batch')
            if not row['source_key']:raise FactoryError('INPUT_INVALID','Retry directory files individually')
            if row['state'] not in ('failed','partial'):raise FactoryError('JOB_BUSY','Batch is active or already complete')
            con.execute("UPDATE material_batches SET state='queued',report='[]',claim=NULL,lease_until=NULL WHERE id=?",(batch_id,))
        return library.batch(actor,batch_id)

    @router.post('/materials/upload',status_code=202,openapi_extra={'requestBody':{'required':True,'content':{'application/octet-stream':{'schema':{'type':'string','format':'binary'}}}}})
    async def upload(request:Request,actor:Actor,filename:Annotated[str,Query(min_length=1,max_length=200)],
                     project_id:Project|None=None,material_id:str|None=None,batch_id:str|None=None,
                     relative_path:Annotated[str|None,Query(max_length=1000)]=None):
        safe_relative(filename)
        if '/' in filename or '\\' in filename:raise FactoryError('INPUT_INVALID','Supply a filename without a directory')
        extension=Path(filename).suffix.lower();archive=extension=='.zip'
        if not archive and extension not in MIMES:raise FactoryError('MATERIAL_TYPE_UNSUPPORTED','Unsupported material file type')
        if archive and (material_id or batch_id or relative_path):raise FactoryError('INPUT_INVALID','ZIP creates its own import batch')
        with service.db.read() as con:
            library.access(con,actor,project_id,True)
            if material_id:library.material(con,actor,material_id,True)
            if batch_id:
                batch=con.execute('SELECT * FROM material_batches WHERE id=?',(batch_id,)).fetchone()
                if not batch or batch['owner']!=actor.id or batch['project_id']!=project_id:raise FactoryError('NOT_FOUND','Import batch not found')
                if batch['state']!='open':raise FactoryError('REVISION_CONFLICT','Directory batch is closed')
        limit=ZIP_LIMIT if archive else FILE_LIMIT
        declared=request.headers.get('content-length')
        if declared and (not declared.isdecimal() or int(declared)>limit):raise FactoryError('MATERIAL_FILE_LIMIT','Upload exceeds file limit')
        reservation=service.capacity.reserve(limit*2)
        await run_in_threadpool(reservation.__enter__)
        staged_path=None
        try:
            incoming=library.path('materials/incoming');incoming.mkdir(exist_ok=True)
            checksum=hashlib.sha256()
            with tempfile.NamedTemporaryFile(dir=incoming,delete=False) as stream:
                staged_path=Path(stream.name);total=0
                async for chunk in request.stream():
                    total+=len(chunk)
                    if total>limit:raise FactoryError('MATERIAL_FILE_LIMIT','Upload exceeds file limit')
                    checksum.update(chunk)
                    await run_in_threadpool(stream.write,chunk)
            if not total:raise FactoryError('MATERIAL_FILE_LIMIT','Empty file is not supported')
            if not archive:
                return await run_in_threadpool(library.register,actor,staged_path,filename,project_id,material_id,batch_id,relative_path)
            key='materials/archives/'+identifier('marchive');target=library.path(key);target.parent.mkdir(exist_ok=True)
            staged_path.rename(target)
            try:return await run_in_threadpool(library.create_batch,actor,filename,project_id,key,checksum.hexdigest())
            except Exception:
                target.unlink(missing_ok=True);raise
        finally:
            if staged_path is not None:staged_path.unlink(missing_ok=True)
            await run_in_threadpool(reservation.__exit__,None,None,None)

    from .material_management import MaterialManagement
    management=MaterialManagement(service)

    @router.get('/materials/catalog')
    def catalog(actor:Actor,project_id:Project|None=None,query:Annotated[str,Query(max_length=200)]='',
                file_type:Literal['all','docx','md','txt','image']='all',state:Literal['all','queued','running','succeeded','partial','failed']='all',
                offset:Annotated[int,Query(ge=0)]=0,limit:Annotated[int,Query(ge=1,le=100)]=30):
        return management.catalog(actor,project_id,query,file_type,state,offset,limit)

    @router.get('/materials/{material_id}')
    def material_detail(material_id:str,actor:Actor):return management.detail(actor,material_id)

    @router.put('/materials/{material_id}/name')
    def material_name(material_id:str,body:s.MaterialRename,actor:Actor):return management.rename(actor,material_id,body.name,body.expected_name)

    @router.get('/materials/{material_id}/deletion-preview')
    def material_deletion_preview(material_id:str,actor:Actor):return management.preview(actor,material_id)

    @router.delete('/materials/{material_id}')
    def material_delete(material_id:str,body:s.MaterialDelete,actor:Actor):return management.delete(actor,material_id,body.confirmation,body.plan_token)

    @router.post('/materials/{material_id}/copy-to-project',status_code=202)
    def copy_material(material_id:str,body:s.MaterialCopy,actor:Actor):return management.copy(actor,material_id,body.version_id,body.project_id,body.confirmation)

    @router.get('/materials/versions/{version_id}/original')
    def original(version_id:str,actor:Actor):
        data,mime,name=library.original(actor,version_id)
        return Response(data,media_type=mime,headers={'Content-Disposition':"attachment; filename*=UTF-8''"+quote(name,safe=''),'X-Content-Type-Options':'nosniff'})

    @router.get('/materials/versions/{version_id}/parse')
    def parse_result(version_id:str,actor:Actor,job_id:str|None=None,offset:Annotated[int,Query(ge=0)]=0,limit:Annotated[int,Query(ge=1,le=200)]=100):
        return library.report(actor,version_id,job_id,offset,limit)

    @router.post('/materials/versions/{version_id}/parse',status_code=202)
    def retry(version_id:str,actor:Actor):return library.retry(actor,version_id)

    @router.get('/materials/versions/{version_id}/images/{image_id}')
    def image(version_id:str,image_id:str,actor:Actor,thumbnail:bool=True):
        data,mime=library.image(actor,version_id,image_id,thumbnail)
        return Response(data,media_type=mime,headers={'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'})

    from .material_workspace import MaterialWorkspace
    workspace=MaterialWorkspace(service)

    @router.post('/material-projects/{project_id}/exports',status_code=202)
    def material_export(project_id:str,body:s.Versioned,actor:Actor):
        from .material_delivery import enqueue
        return enqueue(service,actor,project_id,body.expected_revision)

    @router.get('/material-projects/{project_id}/exports')
    def material_exports(project_id:str,actor:Actor):
        with service.db.read(snapshot=True) as con:
            workspace.projects.project(con,actor,project_id)
            return [dict(service._job(con,actor,r['id']),snapshot_revision=r['edit_version'],template_id=json.loads(r['manifest']).get('word_template',{}).get('id')) for r in con.execute('SELECT j.id,r.edit_version,r.manifest FROM jobs j JOIN revisions r ON r.id=j.revision_id WHERE j.project_id=? ORDER BY j.created_at DESC',(project_id,))]


    @router.get('/material-projects/{project_id}/ai/candidates')
    def candidate_list(project_id:str,actor:Actor):
        from .material_ai_context import candidates
        return candidates(service,actor,project_id)

    @router.get('/material-projects/{project_id}/ai/candidates/{candidate_id}')
    def candidate_detail(project_id:str,candidate_id:str,actor:Actor):
        from .material_ai_context import candidates
        return candidates(service,actor,project_id,candidate_id)

    @router.delete('/material-projects/{project_id}/ai/candidates/{candidate_id}')
    def candidate_delete(project_id:str,candidate_id:str,actor:Actor):
        from .material_ai_context import candidates
        return candidates(service,actor,project_id,candidate_id,True)


    @router.post('/material-projects/{project_id}/ai/candidates/{candidate_id}/adopt')
    def adopt_material_ai(project_id:str,candidate_id:str,body:s.Versioned,actor:Actor):
        from .material_ai_context import adopt
        return adopt(service,actor,project_id,candidate_id,body.expected_revision)

    @router.get('/material-projects/{project_id}/chapters/{chapter_id}/sources')
    def material_ai_sources(project_id:str,chapter_id:str,actor:Actor):
        from .material_ai_context import sources
        return sources(service,actor,project_id,chapter_id)


    @router.post('/material-projects/{project_id}/ai/stream')
    async def material_ai_stream(project_id:str,body:s.MaterialAIGenerate,request:Request,actor:Actor):
        from fastapi.responses import StreamingResponse
        from .ai_stream import events
        from .material_ai_context import generate,prepare_context
        prepare_context(service,actor,project_id,body.expected_revision,body.block_ids)
        class Adapter:
            def ai_generate(self,actor,pid,values,on_event=None,cancel=None):
                return generate(service,actor,pid,values,on_event,cancel)
        return StreamingResponse(events(Adapter(),actor,project_id,body.model_dump(),request),media_type='text/event-stream',headers={'Cache-Control':'no-store','X-Accel-Buffering':'no'})


    @router.post('/material-projects/{project_id}/ai/context')
    def material_ai_context(project_id:str,body:s.MaterialAIContext,actor:Actor):
        from .material_ai_context import prepare_context
        context=prepare_context(service,actor,project_id,body.expected_revision,body.block_ids)
        return context


    @router.get('/material-projects/{project_id}/workspace')
    def workspace_read(project_id:str,actor:Actor,include_content:bool=True):return workspace.read(actor,project_id,include_content)

    @router.put('/material-projects/{project_id}/settings')
    def workspace_settings(project_id:str,body:s.MaterialSettings,actor:Actor)->s.ProjectResponse:
        return workspace.settings(actor,project_id,body.model_dump())

    @router.get('/material-projects/{project_id}/materials')
    def workspace_materials(project_id:str,actor:Actor):return workspace.bindings(actor,project_id)

    @router.put('/material-projects/{project_id}/materials')
    def workspace_bind(project_id:str,body:s.MaterialBinding,actor:Actor)->s.ProjectResponse:
        return workspace.bind(actor,project_id,body.expected_revision,body.version_id,body.parse_job_id)

    @router.delete('/material-projects/{project_id}/materials/{version_id}')
    def workspace_unbind(project_id:str,version_id:str,body:s.Versioned,actor:Actor)->s.ProjectResponse:
        return workspace.unbind(actor,project_id,body.expected_revision,version_id)

    @router.get('/material-projects/{project_id}/removed')
    def removed_chapters(project_id:str,actor:Actor):return workspace.removed(actor,project_id)

    @router.post('/material-projects/{project_id}/removed/{chapter_id}/restore')
    def restore_chapter(project_id:str,chapter_id:str,body:s.Versioned,actor:Actor)->s.ProjectResponse:
        return workspace.restore(actor,project_id,body.expected_revision,chapter_id)

    @router.get('/material-projects/{project_id}/assets')
    def workspace_assets(project_id:str,actor:Actor):return workspace.assets(actor,project_id)

    @router.post('/material-projects/{project_id}/assets',status_code=201)
    def workspace_image_upload(project_id:str,body:s.ProjectImageUpload,actor:Actor):
        return workspace.upload(actor,project_id,body.expected_revision,body.data_base64)

    @router.post('/material-projects/{project_id}/assets/adopt',status_code=201)
    def workspace_image_adopt(project_id:str,body:s.MaterialAdoptImage,actor:Actor):
        return workspace.adopt(actor,project_id,body.expected_revision,body.version_id,body.image_id)

    @router.get('/material-projects/{project_id}/assets/{asset_id}')
    def workspace_image(project_id:str,asset_id:str,actor:Actor):
        data,mime=workspace.asset(actor,project_id,asset_id)
        return Response(data,media_type=mime,headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
