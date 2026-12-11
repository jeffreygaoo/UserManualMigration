"""Metadata-only views and short transactional REMOVE/RESTORE writes.

The DB's immutable baseline manifest is authoritative for structure. Touched
standard articles still verify their own bytes; export verifies the full source.
"""
import copy,json
from pathlib import Path
from .storage import canonical,digest,read_snapshot_file
from .overlay import merge
from .preview_cache import BoundedCache
from .database import identifier,audit,now
from .errors import FactoryError
from .timing import stage,current

cache=BoundedCache(16*1024**2,32)

def resolve(service,project,raw,render=True):
    key=(str(service.settings.storage.resolve()),project['id'],project['baseline_id'],project['edit_version'],digest(raw.encode()),digest(canonical(project['config'])),render)
    built=[False]
    def build():
        built[0]=True
        baseline=json.loads(raw)
        config={**project['config'],'customer':project['customer'],'platform_name':project['platform_name']}
        revision,_=merge(baseline,{k:b'' for k in baseline['files']},config,render=render,structure_only=True)
        return baseline,revision
    with stage('structure_index'):
        value=cache.get_or_create(key,build,lambda v:len(canonical(v)))
        record=current.get()
        if record is not None:record['structure_cache_hits']=record.get('structure_cache_hits',0)+int(not built[0])
        return copy.deepcopy(value)

def baseline_manifest(con,project):
    row=con.execute('SELECT manifest FROM baselines WHERE id=? AND NOT EXISTS(SELECT 1 FROM source_deletions WHERE baseline_id=?)',(project['baseline_id'],project['baseline_id'])).fetchone()
    if not row:raise FactoryError('SOURCE_CHANGED','Baseline no longer available')
    return row['manifest']

def verify_article(service,baseline,doc_id):
    original=next((d for d in baseline['documents'] if d['id']==doc_id),None)
    if original:
        with stage('target_article_read'):
            try:read_snapshot_file(service.settings.storage,baseline['id'],original['file'],baseline['files'][original['file']],max_bytes=512*1024**2)
            except FactoryError as error:
                if error.code=='ASSET_CHANGED':raise FactoryError('BASELINE_CHANGED','Stored baseline article checksum mismatch') from None
                raise

def save(service,actor,pid,expected,operations):
    from .settings import Principal
    with stage('ops_read'):
        with service.db.read(snapshot=True) as con:
            project=service._project(con,pid,actor,True)
            if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Restore project before editing')
            if project['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','Project changed; reload before saving')
            raw=baseline_manifest(con,project)
    before=copy.deepcopy(project['config']);config=project['config']
    from .navigation import status_operations
    handled=status_operations(service,project,raw,operations)
    if not handled:config['operations'].extend(operations)
    revived={op['doc_id'] for op in operations if op['op']=='RESTORE'}
    config['excluded_document_ids']=[x for x in config.get('excluded_document_ids',[]) if x not in revived]
    if len(config['operations'])>5000:raise FactoryError('OPERATION_LIMIT','Project has reached operation limit')
    project['edit_version']=expected+1
    with stage('ops_validate'):
        baseline,_=resolve(service,project,raw)
        for doc_id in revived:verify_article(service,baseline,doc_id)
    encoded_config=canonical(config).decode()
    encoded_operations=[canonical(op).decode() for op in operations]
    with service.db.transaction() as con:
        # Recheck role and membership after the out-of-transaction computation.
        user=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(actor.id,)).fetchone()
        if not user or not user['active'] or user['deleted_at']:raise FactoryError('UNAUTHORIZED','Account no longer available')
        fresh=service._project(con,pid,Principal(actor.id,user['role']),True)
        if fresh['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Restore project before editing')
        if fresh['edit_version']!=expected or fresh['baseline_id']!=project['baseline_id'] or fresh['config']!=before or baseline_manifest(con,fresh)!=raw:
            raise FactoryError('REVISION_CONFLICT','Project changed during operation; reload before saving')
        changed=con.execute('UPDATE projects SET config=?,edit_version=?,updated_at=? WHERE id=? AND edit_version=?',(encoded_config,expected+1,now(),pid,expected))
        if changed.rowcount!=1:raise FactoryError('REVISION_CONFLICT','Project changed; retry')
        for encoded in encoded_operations:con.execute('INSERT INTO overrides VALUES(?,?,?,?,?)',(identifier('ovr'),pid,expected+1,encoded,now()))
        audit(con,actor.id,pid,'project.operations',pid)
        service._sync_manual_workspace(con,pid)
        result=service._project(con,pid,Principal(actor.id,user['role']))
    return result
