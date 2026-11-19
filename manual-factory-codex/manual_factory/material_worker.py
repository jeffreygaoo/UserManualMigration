"""Serial material ingestion queue, isolated parser and atomic result publication."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

from .database import audit, identifier, now
from .errors import FactoryError
from .material_library import MaterialLibrary
from .material_parser import EXPANDED_LIMIT
from .processes import run_bounded
from .settings import Principal
from .storage import safe_relative


class MaterialWorker:
    def __init__(self,service):
        self.service,self.db=service,service.db
        self.library=MaterialLibrary(service)

    def actor(self,con,owner):
        row=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(owner,)).fetchone()
        if not row or not row['active'] or row['deleted_at']:raise FactoryError('FORBIDDEN','Uploader is no longer active')
        return Principal(owner,row['role'])

    def claim(self):
        with self.db.transaction() as con:
            stamp=time.time()
            con.execute("UPDATE material_parse_jobs SET state='failed',claim=NULL,error_code='MATERIAL_INTERRUPTED',lease_until=NULL,updated_at=? WHERE state='running' AND lease_until<?",(now(),stamp))
            con.execute("UPDATE material_batches SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,claim=NULL,lease_until=NULL,updated_at=? WHERE state='running' AND lease_until<?",(now(),stamp))
            # Keep one material task active across all API/worker processes.
            if con.execute("SELECT 1 FROM material_parse_jobs WHERE state='running' UNION ALL SELECT 1 FROM material_batches WHERE state='running' LIMIT 1").fetchone():return None
            for table,kind in (('material_batches','batch'),('material_parse_jobs','parse')):
                row=con.execute('SELECT * FROM '+table+" WHERE state='queued' ORDER BY created_at,id LIMIT 1").fetchone()
                if row:
                    claim=identifier('mclaim')
                    con.execute('UPDATE '+table+" SET state='running',claim=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE id=?",(claim,stamp+180,now(),row['id']))
                    return dict(row,claim=claim,table=table,kind=kind)

    def check(self,job):
        with self.db.read() as con:
            row=con.execute('SELECT claim,state FROM '+job['table']+' WHERE id=?',(job['id'],)).fetchone()
            if not row or row['claim']!=job['claim'] or row['state']!='running':raise FactoryError('REVISION_CONFLICT','Parse task lease changed')

    def parse_job(self,job):
        with self.db.read() as con:
            version=dict(con.execute('SELECT * FROM material_versions WHERE id=?',(job['version_id'],)).fetchone())
            material=con.execute('SELECT * FROM materials WHERE id=?',(version['material_id'],)).fetchone()
            actor=self.actor(con,material['owner']);self.library.version(con,actor,version['id'],True)
        data=self.library.checked_bytes(version['storage_key'],version['sha256'])
        work_root=self.library.path('materials/work');work_root.mkdir(exist_ok=True)
        with self.service.capacity.reserve(300*1024**2), tempfile.TemporaryDirectory(dir=work_root,prefix='parse-') as temporary:
            work=Path(temporary);source=work/'input';source.write_bytes(data);output=work/'output';output.mkdir()
            try:
                code=run_bounded([sys.executable,'-m','manual_factory.material_parser',str(source),Path(version['filename']).suffix.lower(),str(output)],60,on_tick=lambda:self.check(job))
            except FactoryError as exc:
                if exc.code=='EXPORT_TIMEOUT':raise FactoryError('MATERIAL_PARSE_TIMEOUT','Material parser exceeded 60 seconds') from None
                raise
            if code or not (output/'result.json').is_file():raise FactoryError('MATERIAL_PARSE_FAILED','Material parser failed')
            result=json.loads((output/'result.json').read_text(encoding='utf-8'))
            if not result['ok']:raise FactoryError(result['error_code'],'Material parser rejected the file')
            parsed=result['result'];self.check(job)
            destination=self.library.path('materials/parsed/'+job['id']);destination.parent.mkdir(exist_ok=True)
            output.rename(destination)
            try:
                with self.db.transaction() as con:
                    current=con.execute('SELECT claim,state FROM material_parse_jobs WHERE id=?',(job['id'],)).fetchone()
                    if current['claim']!=job['claim'] or current['state']!='running':raise FactoryError('REVISION_CONFLICT','Parse task lease changed')
                    actor=self.actor(con,material['owner']);self.library.version(con,actor,version['id'],True)
                    block_ids=[identifier('mblock') for _ in parsed['blocks']]
                    image_ids=[identifier('mimg') for _ in parsed['images']]
                    for i,block in enumerate(parsed['blocks']):
                        content=block['content']
                        if block['kind']=='image':content={**content,'image_id':image_ids[content['image']]}
                        con.execute('INSERT INTO material_blocks VALUES(?,?,?,?,?,?)',(block_ids[i],job['id'],i,block['kind'],json.dumps(content,ensure_ascii=False),json.dumps(block['locator'])))
                    for i,image in enumerate(parsed['images']):
                        key='materials/parsed/'+job['id']+'/'+safe_relative(image['file']);thumb='materials/parsed/'+job['id']+'/'+safe_relative(image['thumb'])
                        con.execute('INSERT INTO material_images VALUES(?,?,?,?,?,?,?,?,?)',(image_ids[i],job['id'],block_ids[image['block']],key,hashlib.sha256(self.library.path(key).read_bytes()).hexdigest(),image['mime'],image['width'],image['height'],image['caption']))
                        con.execute('INSERT INTO material_image_previews VALUES(?,?,?)',(image_ids[i],thumb,hashlib.sha256(self.library.path(thumb).read_bytes()).hexdigest()))
                    location_index={}
                    for index,block in enumerate(parsed['blocks']):location_index.setdefault(json.dumps(block['locator'],sort_keys=True),index)
                    locations=[dict(code=code,position=location_index.get(json.dumps(locator,sort_keys=True)),locator=locator) for code,values in parsed.get('diagnostic_locations',{}).items() for locator in values]
                    con.execute('INSERT INTO material_parse_reports VALUES(?,?,?)',(job['id'],json.dumps(dict(codes=parsed['diagnostics'],locations=locations)),len(parsed['blocks'])))
                    con.execute("UPDATE material_parse_jobs SET state=?,claim=NULL,lease_until=NULL,error_code=NULL,updated_at=? WHERE id=? AND claim=?",('partial' if any(n!='TEXT_DECODED_GB18030' for n in parsed['diagnostics']) else 'succeeded',now(),job['id'],job['claim']))
                    audit(con,'material-worker',material['project_id'],'material.parse.finish',job['id'])
            except Exception:
                # destination is an internally generated child, never a client path.
                if destination.resolve().parent==self.library.path('materials/parsed').resolve():shutil.rmtree(destination)
                raise

    def batch_job(self,job):
        data=self.library.checked_bytes(job['source_key'],job['sha256'])
        work_root=self.library.path('materials/work');work_root.mkdir(exist_ok=True)
        with self.service.capacity.reserve(2*EXPANDED_LIMIT), tempfile.TemporaryDirectory(dir=work_root,prefix='batch-') as temporary:
            archive=Path(temporary)/'input.zip';archive.write_bytes(data)
            extracted=Path(temporary)/'extracted';extracted.mkdir()
            try:
                code=run_bounded([sys.executable,'-m','manual_factory.material_parser',str(archive),'.zip',str(extracted)],60,on_tick=lambda:self.check(job))
            except FactoryError as exc:
                if exc.code=='EXPORT_TIMEOUT':raise FactoryError('MATERIAL_PARSE_TIMEOUT','ZIP extraction exceeded 60 seconds') from None
                raise
            if code or not (extracted/'result.json').exists():raise FactoryError('ARCHIVE_INVALID','ZIP extraction failed')
            result=json.loads((extracted/'result.json').read_text(encoding='utf-8'))
            if not result['ok']:raise FactoryError(result['error_code'],'ZIP extraction rejected the archive')
            report=[]
            for entry in result['result']:
                relative=entry['path'];self.check(job)
                with self.db.read() as con:
                    actor=self.actor(con,job['owner']);self.library.access(con,actor,job['project_id'],True)
                    exists=con.execute('SELECT version_id FROM material_entries WHERE batch_id=? AND relative_path=?',(job['id'],relative)).fetchone()
                if exists:
                    report.append(dict(path=relative,state='imported',version_id=exists['version_id']));continue
                if entry['code']:
                    report.append(dict(path=relative,state='skipped',code=entry['code']));continue
                source=extracted/safe_relative(entry['file'])
                try:
                    result=self.library.register(actor,source,Path(relative).name,job['project_id'],batch_id=job['id'],relative_path=relative,claim=job['claim'])
                    report.append(dict(path=relative,state='imported',version_id=result['version_id']))
                except FactoryError as exc:
                    if exc.code in ('FORBIDDEN','NOT_FOUND','PROJECT_ARCHIVED','REVISION_CONFLICT'):raise
                    report.append(dict(path=relative,state='skipped',code=exc.code))
                with self.db.transaction() as con:
                    con.execute('UPDATE material_batches SET report=?,lease_until=?,updated_at=? WHERE id=? AND claim=?',(json.dumps(report,ensure_ascii=False),time.time()+180,now(),job['id'],job['claim']))
            with self.db.transaction() as con:
                actor=self.actor(con,job['owner']);self.library.access(con,actor,job['project_id'],True)
                con.execute("UPDATE material_batches SET state=?,claim=NULL,lease_until=NULL,report=?,updated_at=? WHERE id=? AND claim=?",('partial' if any(r['state']=='skipped' for r in report) else 'succeeded',json.dumps(report,ensure_ascii=False),now(),job['id'],job['claim']))

    def run_once(self):
        if time.monotonic()-getattr(self.service,'_material_cleanup_at',0)>30:
            from .material_management import MaterialManagement
            MaterialManagement(self.service).cleanup()
            self.service._material_cleanup_at=time.monotonic()
        job=self.claim()
        if not job:return None
        try:
            self.batch_job(job) if job['kind']=='batch' else self.parse_job(job)
        except Exception as exc:
            code=exc.code if isinstance(exc,FactoryError) else 'MATERIAL_WORKER_FAILED'
            with self.db.transaction() as con:
                if job['kind']=='batch':
                    row=con.execute('SELECT report FROM material_batches WHERE id=?',(job['id'],)).fetchone()
                    report=json.loads(row['report'])+[dict(state='failed',code=code)]
                    con.execute("UPDATE material_batches SET state='failed',claim=NULL,lease_until=NULL,report=?,updated_at=? WHERE id=? AND claim=?",(json.dumps(report),now(),job['id'],job['claim']))
                else:con.execute("UPDATE material_parse_jobs SET state='failed',error_code=?,claim=NULL,lease_until=NULL,updated_at=? WHERE id=? AND claim=?",(code,now(),job['id'],job['claim']))
        return job['id']


def main():
    from .service import Service
    from .settings import Settings
    from .runtime_lock import lease
    import signal
    import threading
    settings=Settings.from_env();stop=threading.Event()
    if os.environ.get('MF_CONFIG_FILE'):
        from .deployment import require_ready
        require_ready(settings.storage)
    signal.signal(signal.SIGTERM,lambda *_:stop.set())
    with lease(settings.storage):
        worker=MaterialWorker(Service(settings))
        try:
            last_candidate_cleanup=0
            while not stop.is_set():
                if time.monotonic()-last_candidate_cleanup>=60:
                    from .material_ai_context import cleanup_candidates
                    cleanup_candidates(worker.service)
                    last_candidate_cleanup=time.monotonic()

                if worker.run_once() is None:stop.wait(1)
        except KeyboardInterrupt:pass


if __name__=='__main__':main()
