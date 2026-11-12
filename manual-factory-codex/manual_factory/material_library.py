"""Authorized immutable originals and parse snapshots; no project article mutation."""
import hashlib
import json
from pathlib import Path
import re
import posixpath
from urllib.parse import unquote, urlsplit

from .database import audit, identifier, now
from .errors import FactoryError
from .settings import Principal
from .material_parser import EXPANDED_LIMIT, FILE_LIMIT, MIMES, PARSER_VERSION
from .material_projects import MaterialProjects
from .storage import authorized, safe_relative


class MaterialLibrary:
    def __init__(self,service):
        self.service,self.db=service,service.db
        self.root=service.settings.storage/'materials'
        self.root.mkdir(exist_ok=True)

    def path(self,key):
        root=authorized(self.root,[self.service.settings.storage])
        candidate=self.service.settings.storage/safe_relative(key)
        for part in (candidate,*candidate.parents):
            if part.is_symlink() or (hasattr(part,'is_junction') and part.is_junction()):
                raise FactoryError('SYMLINK','Linked material storage rejected')
        if not candidate.resolve().is_relative_to(root):raise FactoryError('PATH_ESCAPE','Material storage path escaped its root')
        return candidate

    def access(self,con,actor,project_id=None,write=False):
        if write:
            user=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(actor.id,)).fetchone()
            if not user or not user['active'] or user['deleted_at']:raise FactoryError('FORBIDDEN','Uploader is no longer active')
            actor=Principal(actor.id,user['role'])
        if project_id:
            project=MaterialProjects(self.service).project(con,actor,project_id,write)
            if write and project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Restore the project before editing')
        elif write:self.service.require_role(actor,'admin','editor')

    def material(self,con,actor,mid,write=False):
        row=con.execute('SELECT * FROM materials WHERE id=? AND deleted_at IS NULL',(mid,)).fetchone()
        if not row:raise FactoryError('NOT_FOUND','Material not found')
        if row['project_id']:self.access(con,actor,row['project_id'],write)
        elif row['owner']!=actor.id:raise FactoryError('NOT_FOUND','Material not found')
        else:self.access(con,actor,None,write)
        return dict(row)

    def version(self,con,actor,vid,write=False):
        row=con.execute('SELECT * FROM material_versions WHERE id=?',(vid,)).fetchone()
        if not row:raise FactoryError('NOT_FOUND','Material version not found')
        self.material(con,actor,row['material_id'],write)
        return dict(row)

    def checked_bytes(self,key,checksum):
        data=self.path(key).read_bytes()
        if hashlib.sha256(data).hexdigest()!=checksum:raise FactoryError('MATERIAL_CHANGED','Stored material failed integrity check')
        return data

    def create_batch(self,actor,name,project_id=None,source_key=None,checksum=None):
        stamp=now();bid=identifier('mbatch')
        with self.db.transaction() as con:
            self.access(con,actor,project_id,True)
            con.execute('INSERT INTO material_batches(id,owner,project_id,name,source_key,sha256,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
                (bid,actor.id,project_id,name,source_key,checksum,'queued' if source_key else 'open',stamp,stamp))
            audit(con,actor.id,project_id,'material.batch.create',bid)
        return self.batch(actor,bid)

    def batch(self,actor,bid):
        with self.db.read() as con:
            row=con.execute('SELECT * FROM material_batches WHERE id=?',(bid,)).fetchone()
            if not row:raise FactoryError('NOT_FOUND','Import batch not found')
            if row['project_id']:self.access(con,actor,row['project_id'])
            elif row['owner']!=actor.id:raise FactoryError('NOT_FOUND','Import batch not found')
            return dict(id=bid,name=row['name'],project_id=row['project_id'],state=row['state'],report=json.loads(row['report']),
                entries=[dict(r) for r in con.execute('SELECT e.version_id,e.relative_path,CASE WHEN m.deleted_at IS NOT NULL THEN \'deleted\' ELSE j.state END AS state,j.id AS job_id FROM material_entries e JOIN material_parse_jobs j ON j.version_id=e.version_id JOIN material_versions v ON v.id=e.version_id JOIN materials m ON m.id=v.material_id WHERE e.batch_id=? AND j.id=(SELECT id FROM material_parse_jobs WHERE version_id=e.version_id ORDER BY created_at DESC,id DESC LIMIT 1) ORDER BY e.relative_path',(bid,))])

    def register(self,actor,path,filename,project_id=None,mid=None,batch_id=None,relative_path=None,claim=None,source_version=None):
        filename=safe_relative(filename)
        if '/' in filename or len(filename)>200:raise FactoryError('INPUT_INVALID','Supply an ordinary filename')
        extension=Path(filename).suffix.lower()
        if extension not in MIMES:raise FactoryError('MATERIAL_TYPE_UNSUPPORTED','Unsupported material file type')
        size=Path(path).stat().st_size
        if not 0<size<=FILE_LIMIT:raise FactoryError('MATERIAL_FILE_LIMIT','File must contain 1 byte to 20 MiB')
        relative_path=safe_relative(relative_path or filename)
        if len(relative_path)>1000 or len(relative_path.split('/'))>12:raise FactoryError('MATERIAL_PATH_LIMIT','Directory is too deep or long')
        data=Path(path).read_bytes();vid=identifier('mver');jid=identifier('mparse');key='materials/originals/'+vid
        target=self.path(key);target.parent.mkdir(exist_ok=True)
        # Unique destination; cleanup if metadata transaction rejects the upload.
        target.write_bytes(data)
        try:
            with self.db.transaction() as con:
                self.access(con,actor,project_id,True)
                if mid:
                    material=self.material(con,actor,mid,True)
                    if material['project_id']!=project_id:raise FactoryError('INPUT_INVALID','Material scope cannot change')
                if batch_id:
                    batch=con.execute('SELECT * FROM material_batches WHERE id=?',(batch_id,)).fetchone()
                    if not batch or batch['owner']!=actor.id or batch['project_id']!=project_id:raise FactoryError('NOT_FOUND','Import batch not found')
                    if (claim and (batch['claim']!=claim or batch['state']!='running')) or (not claim and batch['state']!='open'):
                        raise FactoryError('REVISION_CONFLICT','Import batch is not accepting files')
                    if con.execute('SELECT COALESCE(SUM(v.bytes),0) FROM material_entries e JOIN material_versions v ON v.id=e.version_id WHERE e.batch_id=?',(batch_id,)).fetchone()[0]+size>EXPANDED_LIMIT:
                        raise FactoryError('MATERIAL_BATCH_LIMIT','A batch may contain at most 200 MiB')
                    if con.execute('SELECT count(*) FROM material_entries WHERE batch_id=?',(batch_id,)).fetchone()[0]>=200:
                        raise FactoryError('MATERIAL_BATCH_LIMIT','A batch may contain at most 200 files')
                    if any(r['relative_path'].casefold()==relative_path.casefold() for r in con.execute('SELECT relative_path FROM material_entries WHERE batch_id=?',(batch_id,))):
                        raise FactoryError('MATERIAL_DUPLICATE_PATH','Batch already contains this path; originals were not overwritten')
                source=None
                if source_version:
                    source=self.version(con,actor,source_version)
                    source_material=self.material(con,actor,source['material_id'])
                    if source_material['project_id'] or hashlib.sha256(data).hexdigest()!=source['sha256']:raise FactoryError('MATERIAL_CHANGED','Source copy changed')
                stamp=now()
                if not mid:
                    mid=identifier('mat')
                    con.execute('INSERT INTO materials(id,owner,project_id,name,created_at) VALUES(?,?,?,?,?)',(mid,actor.id,project_id,source_material['name'] if source else Path(filename).stem,stamp))
                number=con.execute('SELECT COALESCE(MAX(version),0)+1 FROM material_versions WHERE material_id=?',(mid,)).fetchone()[0]
                con.execute('INSERT INTO material_versions VALUES(?,?,?,?,?,?,?,?,?)',(vid,mid,number,filename,MIMES[extension],hashlib.sha256(data).hexdigest(),size,key,stamp))
                con.execute('INSERT INTO material_parse_jobs(id,version_id,parser_version,state,created_at,updated_at) VALUES(?,?,?,?,?,?)',(jid,vid,PARSER_VERSION,'queued',stamp,stamp))
                if batch_id:con.execute('INSERT INTO material_entries VALUES(?,?,?)',(vid,batch_id,relative_path))
                if source:
                    con.execute('INSERT INTO material_copies VALUES(?,?,?,?)',(mid,source_version,actor.id,stamp))
                audit(con,actor.id,project_id,'material.upload',vid)
            return dict(material_id=mid,version_id=vid,version=number,job_id=jid,state='queued',filename=filename)
        except Exception:
            target.unlink(missing_ok=True)
            raise

    def list(self,actor,project_id=None):
        with self.db.read() as con:
            self.access(con,actor,project_id)
            rows=con.execute('SELECT id,name,created_at FROM materials WHERE deleted_at IS NULL AND '+('project_id=?' if project_id else 'project_id IS NULL AND owner=?')+' ORDER BY created_at DESC LIMIT 200',(project_id or actor.id,))
            result=[]
            for row in rows:
                versions=[{k:r[k] for k in ('id','version','filename','bytes','created_at')} for r in con.execute('SELECT * FROM material_versions WHERE material_id=? ORDER BY version DESC',(row['id'],))]
                result.append(dict(row,versions=versions))
            return result

    def report(self,actor,vid,jid=None,offset=0,limit=100):
        with self.db.read(snapshot=True) as con:
            version=self.version(con,actor,vid)
            job=con.execute('SELECT * FROM material_parse_jobs WHERE version_id=?'+(' AND id=?' if jid else '')+' ORDER BY created_at DESC,id DESC LIMIT 1',(vid,jid) if jid else (vid,)).fetchone()
            if not job:raise FactoryError('NOT_FOUND','Parse job not found')
            details=con.execute('SELECT * FROM material_parse_reports WHERE job_id=?',(job['id'],)).fetchone()
            blocks=[dict(id=r['id'],kind=r['kind'],content=json.loads(r['content']),locator=json.loads(r['locator']),position=r['position']) for r in con.execute('SELECT * FROM material_blocks WHERE job_id=? ORDER BY position LIMIT ? OFFSET ?',(job['id'],limit,offset))]
            entry=con.execute('SELECT * FROM material_entries WHERE version_id=?',(vid,)).fetchone()
            if entry and version['filename'].lower().endswith('.md'):
                # Resolve references as metadata only. Never fetch a URL or alter
                # immutable source text; candidates remain scoped to this batch.
                members={r['relative_path']:r['version_id'] for r in con.execute('SELECT * FROM material_entries WHERE batch_id=?',(entry['batch_id'],))}
                for block in blocks:
                    text='' if block['content'].get('code') else re.sub(r'`[^`]*`','',block['content'].get('text',''));references=[]
                    for match in re.finditer(r'!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))',text):
                        url=match[1] or match[2];parts=urlsplit(url)
                        if parts.scheme or parts.netloc or url.startswith('/'):
                            references.append(dict(reference=url,state='external_not_fetched'));continue
                        try:key=safe_relative(posixpath.normpath(posixpath.join(posixpath.dirname(entry['relative_path']),unquote(parts.path))))
                        except FactoryError:
                            references.append(dict(reference=url,state='unsafe'));continue
                        target=members.get(key)
                        image=con.execute('SELECT i.id FROM material_images i JOIN material_parse_jobs j ON j.id=i.job_id WHERE j.version_id=? AND j.state IN (\'succeeded\',\'partial\') ORDER BY j.created_at DESC LIMIT 1',(target,)).fetchone() if target else None
                        references.append(dict(reference=url,relative_path=key,version_id=target,image_id=image['id'] if image else None,state='resolved' if image else 'pending' if target else 'missing'))
                    if references:block['references']=references
            diagnostics=json.loads(details['diagnostics']) if details else []
            codes=diagnostics if isinstance(diagnostics,list) else diagnostics['codes']
            outline=[dict(position=r['position'],id=r['id'],title=json.loads(r['content']).get('text','')[:300],level=json.loads(r['content']).get('level',1)) for r in con.execute("SELECT position,id,content FROM material_blocks WHERE job_id=? AND kind='heading' ORDER BY position LIMIT 1000",(job['id'],))]
            return dict(version_id=vid,filename=version['filename'],job_id=job['id'],state=job['state'],attempts=job['attempts'],
                error_code=job['error_code'],block_count=details['block_count'] if details else 0,offset=offset,
                diagnostics=codes,diagnostic_locations=[] if isinstance(diagnostics,list) else diagnostics.get('locations',[]),outline=outline,blocks=blocks,
                images=[dict(r) for r in con.execute('SELECT id,block_id,width,height,mime,caption FROM material_images WHERE job_id=?',(job['id'],))])

    def original(self,actor,vid):
        with self.db.read() as con:version=self.version(con,actor,vid)
        return self.checked_bytes(version['storage_key'],version['sha256']),version['mime'],version['filename']

    def image(self,actor,vid,image_id,thumbnail=True):
        with self.db.read() as con:
            self.version(con,actor,vid)
            row=con.execute('SELECT i.* FROM material_images i JOIN material_parse_jobs j ON j.id=i.job_id WHERE i.id=? AND j.version_id=?',(image_id,vid)).fetchone()
            if not row:raise FactoryError('NOT_FOUND','Material image not found')
            if thumbnail:
                preview=con.execute('SELECT * FROM material_image_previews WHERE image_id=?',(image_id,)).fetchone()
                return self.checked_bytes(preview['storage_key'],preview['sha256']),'image/webp'
            return self.checked_bytes(row['storage_key'],row['sha256']),row['mime']

    def retry(self,actor,vid):
        with self.db.transaction() as con:
            version=self.version(con,actor,vid,True)
            if con.execute("SELECT 1 FROM material_parse_jobs WHERE version_id=? AND state IN ('queued','running')",(vid,)).fetchone():raise FactoryError('JOB_BUSY','A parse job is already active')
            jid=identifier('mparse');stamp=now()
            con.execute('INSERT INTO material_parse_jobs(id,version_id,parser_version,state,created_at,updated_at) VALUES(?,?,?,?,?,?)',(jid,vid,PARSER_VERSION,'queued',stamp,stamp))
            audit(con,actor.id,None,'material.parse.retry',jid)
            return dict(version_id=vid,job_id=jid,state='queued')
