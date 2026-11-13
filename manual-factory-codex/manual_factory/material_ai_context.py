"""Bounded, snapshot-pinned evidence preparation for material AI writing."""
import json
from .errors import FactoryError
from .material_workspace import MaterialWorkspace


def prepare_context(service, actor, project_id, expected_revision, block_ids, limit=24000):
    if not block_ids or len(block_ids)>40 or len(set(block_ids))!=len(block_ids):
        raise FactoryError('INPUT_INVALID','Select 1 to 40 distinct source blocks')
    workspace=MaterialWorkspace(service)
    with service.db.read(snapshot=True) as con:
        project=workspace.writable(con,actor,project_id,expected_revision)
        sources=[];used=0
        for bid in block_ids:
            row=con.execute('''SELECT b.id,b.kind,b.content,b.locator,b.job_id,v.id AS version_id,m.name
                FROM material_blocks b JOIN project_materials pm ON pm.parse_job_id=b.job_id
                JOIN material_versions v ON v.id=pm.version_id JOIN materials m ON m.id=v.material_id
                WHERE pm.project_id=? AND b.id=? AND m.deleted_at IS NULL''',(project_id,bid)).fetchone()
            if not row:raise FactoryError('INPUT_INVALID','Source is not in an active pinned project snapshot')
            source=dict(row)
            if source['kind']=='image':raise FactoryError('INPUT_INVALID','Select textual evidence; images require explicit adoption')
            used+=len(json.dumps(source,ensure_ascii=False))
            if used>limit:raise FactoryError('INPUT_INVALID','Selected evidence exceeds context budget; select fewer blocks')
            sources.append(source)
        return dict(expected_revision=expected_revision,manual_title=project['config'].get('manual_title',project['name']),
                    audience=project['config'].get('audience',''),purpose=project['config'].get('purpose',''),sources=sources)


def generate(service,actor,pid,values,on_event=None,cancel=None):
    context=prepare_context(service,actor,pid,values['expected_revision'],values['block_ids'])
    original=None
    if values.get('chapter_id'):
        with service.db.read(snapshot=True) as con:
            MaterialWorkspace(service).writable(con,actor,pid,values['expected_revision'])
            row=con.execute("SELECT content FROM material_chapters WHERE project_id=? AND id=? AND node_kind='article' AND deleted_at IS NULL",(pid,values['chapter_id'])).fetchone()
            if not row:raise FactoryError('INPUT_INVALID','Select an active article')
            original=row['content']
    # Store exact source metadata, but send readable block structures to the model.
    evidence=dict(context,sources=[dict(source,content=json.loads(source['content']),locator=json.loads(source['locator'])) for source in context['sources']])
    references=json.dumps(evidence,ensure_ascii=False)
    prompt=values['prompt']+'\n素材编写规则：表格按原有行列理解，不推测未提供的值；不得编造图片路径或截图。现有图片引用须保留。'
    def work(config):
        result=service.ai.generate(actor,prompt,values['title'],original,references=references,on_event=on_event,cancel=cancel,config=config)
        import time
        from .database import identifier
        candidate_id=identifier('mcand')
        with service.db.transaction() as con:
            MaterialWorkspace(service).writable(con,actor,pid,values['expected_revision'])
            con.execute('DELETE FROM material_ai_candidates WHERE created<?',(time.time()-86400,))
            if con.execute('SELECT COUNT(*) FROM material_ai_candidates WHERE actor=? AND adopted=0',(actor.id,)).fetchone()[0]>=20:
                raise FactoryError('AI_DRAFT_LIMIT','Too many candidates; retry after expiration')
            con.execute('INSERT INTO material_ai_candidates VALUES(?,?,?,?,?,?,?,?,0)',(candidate_id,pid,actor.id,values.get('chapter_id'),values['expected_revision'],result['content'],json.dumps(context['sources'],ensure_ascii=False),time.time()))
        return dict(result,candidate_id=candidate_id,expected_revision=values['expected_revision'],chapter_id=values.get('chapter_id'),sources=context['sources'])
    return service.ai_shared.execute(actor,pid,dict(values,mode='material_rewrite' if original is not None else 'material_new'),work,allow_material=True)


def adopt(service,actor,pid,candidate_id,expected):
    import time
    from .database import identifier,now
    workspace=MaterialWorkspace(service)
    with service.db.transaction() as con:
        workspace.writable(con,actor,pid,expected)
        row=con.execute('SELECT * FROM material_ai_candidates WHERE id=? AND project_id=? AND actor=?',(candidate_id,pid,actor.id)).fetchone()
        if not row or row['created']<time.time()-86400 or row['adopted']:
            raise FactoryError('INPUT_INVALID','Candidate expired or already adopted')
        if row['expected_revision']!=expected:raise FactoryError('REVISION_CONFLICT','Regenerate against the current revision')
        chapter=con.execute("SELECT id FROM material_chapters WHERE project_id=? AND id=? AND node_kind='article' AND deleted_at IS NULL",(pid,row['chapter_id'])).fetchone()
        if not chapter:raise FactoryError('INPUT_INVALID','Candidate must target an active saved chapter')
        total=con.execute('SELECT COALESCE(SUM(length(content)),0) FROM material_chapters WHERE project_id=? AND deleted_at IS NULL AND id!=?',(pid,row['chapter_id'])).fetchone()[0]
        if total+len(row['content'])>10*1024**2:raise FactoryError('MATERIAL_CONTENT_LIMIT','Project content exceeds limit')
        con.execute('UPDATE material_chapters SET content=?,revision=revision+1,updated_at=? WHERE project_id=? AND id=?',(row['content'],now(),pid,row['chapter_id']))
        batch_id=identifier('mab')
        con.execute('INSERT INTO material_adoption_batches VALUES(?,?,?,?,?)',(batch_id,pid,row['chapter_id'],candidate_id,now()))
        for source in json.loads(row['sources']):
            source_id=identifier('msrc')
            con.execute('INSERT INTO material_generation_sources VALUES(?,?,?,?,?,?,?,?,?)',(source_id,pid,row['chapter_id'],None,source['version_id'],source['id'],source['name'],source['locator'],now()))
            con.execute('INSERT INTO material_source_batches VALUES(?,?)',(source_id,batch_id))
        con.execute('UPDATE material_ai_candidates SET adopted=1 WHERE id=?',(candidate_id,))
        workspace.bump(con,actor,pid,expected,'material_ai.adopt',candidate_id)
    return workspace.read(actor,pid)


def sources(service,actor,pid,chapter_id):
    with service.db.read(snapshot=True) as con:
        MaterialWorkspace(service).projects.project(con,actor,pid)
        return dict(items=[dict(r) for r in con.execute('SELECT s.id,s.version_id,s.block_id,s.source_name,s.locator,s.created_at,v.version,v.material_id,b.job_id,b.position,b.content AS excerpt,m.deleted_at,sb.batch_id FROM material_generation_sources s JOIN material_versions v ON v.id=s.version_id JOIN materials m ON m.id=v.material_id LEFT JOIN material_blocks b ON b.id=s.block_id LEFT JOIN material_source_batches sb ON sb.source_id=s.id WHERE s.project_id=? AND s.chapter_id=? ORDER BY s.created_at DESC LIMIT 200',(pid,chapter_id))])


def candidates(service,actor,pid,cid=None,delete=False):
    import time
    workspace=MaterialWorkspace(service)
    with service.db.transaction() if delete else service.db.read(snapshot=True) as con:
        project=workspace.projects.project(con,actor,pid,delete)
        if delete:
            row=con.execute('SELECT id FROM material_ai_candidates WHERE id=? AND project_id=? AND actor=? AND adopted=0',(cid,pid,actor.id)).fetchone()
            if not row:raise FactoryError('NOT_FOUND','Candidate unavailable')
            con.execute('DELETE FROM material_ai_candidates WHERE id=?',(cid,));return dict(deleted=True)
        columns='id,chapter_id,expected_revision,created,adopted'+(',content' if cid else '')
        rows=con.execute('SELECT '+columns+' FROM material_ai_candidates WHERE project_id=? AND actor=? AND adopted=0'+(' AND id=?' if cid else '')+' ORDER BY created DESC LIMIT 20',(pid,actor.id,cid) if cid else (pid,actor.id)).fetchall()
        result=[]
        for row in rows:
            item=dict(row);chapter=con.execute("SELECT title FROM material_chapters WHERE project_id=? AND id=? AND node_kind='article' AND deleted_at IS NULL",(pid,item['chapter_id'])).fetchone()
            item.update(expires_at=item['created']+86400,expired=item['created']+86400<=time.time(),chapter_title=chapter['title'] if chapter else '章节已移除',can_adopt=bool(chapter and project['can_write'] and project['status']!='archived' and item['expected_revision']==project['edit_version'] and item['created']+86400>time.time()))
            result.append(item)
        if cid:
            if not result:raise FactoryError('NOT_FOUND','Candidate unavailable')
            return result[0]
        return dict(items=result,limit=20)


def cleanup_candidates(service):
    import time
    with service.db.transaction() as con:
        return con.execute('DELETE FROM material_ai_candidates WHERE created<?',(time.time()-86400,)).rowcount
