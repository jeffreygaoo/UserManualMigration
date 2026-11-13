"""Freeze material chapters directly; no standard-source baseline is synthesized."""
import tempfile,zipfile
from pathlib import Path
from .database import identifier,now,audit
from .errors import FactoryError
from .material_workspace import MaterialWorkspace
from .service import encode
from .storage import canonical,checksums,digest,atomic_json,publish_directory


def enqueue(service,actor,pid,expected):
    workspace=MaterialWorkspace(service)
    with service.capacity.reserve(1024**3+64*1024**2):
        with service.db.transaction() as con:
            project=workspace.writable(con,actor,pid,expected);service._queue_available(con)
            if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND state IN ('queued','running')",(pid,)).fetchone():raise FactoryError('JOB_BUSY','A delivery is already running')
            rows=[dict(r) for r in con.execute('SELECT * FROM material_chapters WHERE project_id=? AND deleted_at IS NULL ORDER BY position,id',(pid,))]
            if not any(r['node_kind']=='article' for r in rows):raise FactoryError('INPUT_INVALID','Add a saved article before exporting')
            docs=[];files={}
            def walk(parent,depth):
                if depth>9:raise FactoryError('WORD_OUTLINE_DEPTH','Material outline exceeds nine levels')
                for row in (r for r in rows if r['parent_id']==parent):
                    body=row['content'] if row['node_kind']=='article' else ''
                    file='docs/'+row['id']+'.md';files[file]=body.encode()
                    docs.append(dict(id=row['id'],title=row['title'],body=body,file=file,slug='/'+row['id'],sha256=digest(body.encode()),module='material',_word_level=depth,_directory=row['node_kind']=='group'))
                    if any(r['parent_id']==row['id'] for r in rows):walk(row['id'],depth+1)
            walk(None,1)
            for asset in con.execute('SELECT resource,blob,checksum FROM assets WHERE project_id=?',(pid,)):
                if digest(asset['blob'])!=asset['checksum']:raise FactoryError('MATERIAL_CHANGED','Project image checksum mismatch')
                files[asset['resource']]=asset['blob']
            template=project['config']['word_template'];identity,data=service.templates.resolve(template['id'],con)
            if identity!=template:raise FactoryError('WORD_TEMPLATE_CHANGED','Bound template changed')
            revision=dict(project_kind='material',project_id=pid,project_name=project['config'].get('manual_title') or project['name'],baseline_id=None,edit_version=expected,documents=docs,files=checksums(files),diagnostics=[],word_template=identity,word_metadata=dict(customer=project['customer'],platform_name=project['platform_name']),base_url='/')
            revision['revision_id']='rev_'+digest(canonical(revision))[:32]
            sid=identifier('snapshot');directory=service.settings.storage/'revisions';directory.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=directory,prefix='freeze-material-') as tmp:
                stage=Path(tmp)/'snapshot';stage.mkdir();atomic_json(stage/'revision.json',revision)
                (stage/'word-template.docx').write_bytes(data)
                with zipfile.ZipFile(stage/'files.zip','w',zipfile.ZIP_DEFLATED) as z:
                    for key,value in sorted(files.items()):z.writestr(key,value)
                publish_directory(stage,directory/sid)
            con.execute('INSERT INTO revisions VALUES(?,?,?,?,?,?,?)',(sid,pid,expected,revision['revision_id'],encode(revision),encode(project['config']),now()))
            job=service._insert_job(con,pid,sid,['docx']);audit(con,actor.id,pid,'material.export.enqueue',job)
    return service.job(actor,job)
