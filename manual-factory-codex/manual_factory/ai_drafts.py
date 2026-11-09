"""Private candidate drafts; separate from project edits and delivery snapshots."""
import json
from .database import identifier,now,audit
from .errors import FactoryError
from .storage import canonical


class AIDrafts:
    def __init__(self,service):self.service=service;self.db=service.db

    def list(self,actor,project_id,draft_id=None):
        with self.db.read() as con:
            self.service._project(con,project_id,actor)
            if draft_id:
                row=con.execute('SELECT * FROM ai_drafts WHERE id=? AND project_id=? AND actor=?',(draft_id,project_id,actor.id)).fetchone()
                if not row:raise FactoryError('NOT_FOUND','AI draft not found')
                return dict(json.loads(row['payload']),draft_id=row['id'],draft_version=row['version'])
            return [dict(draft_id=r['id'],draft_version=r['version'],updated_at=r['updated_at'],**{k:json.loads(r['payload'])[k] for k in ('title','mode','doc_id')})
                    for r in con.execute('SELECT * FROM ai_drafts WHERE project_id=? AND actor=? ORDER BY updated_at DESC',(project_id,actor.id))]

    def save(self,actor,project_id,values):
        from .service import check_secret
        check_secret(values)
        payload={k:v for k,v in values.items() if k not in ('draft_id','draft_version')}
        data=canonical(payload).decode()
        config=self.service.ai.credentials.read(actor.id)
        if config and config['api_key'] in data:raise FactoryError('SECRET_DETECTED','Remove credentials before saving a draft')
        if len(data.encode())>4*1024**2:raise FactoryError('AI_DRAFT_LIMIT','Candidate draft exceeds 4 MiB')
        with self.service.capacity.reserve(8*1024**2):
            with self.db.transaction() as con:
                project=self.service._project(con,project_id,actor,True)
                if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Project archived')
                draft_id=values.get('draft_id');version=1
                if draft_id:
                    row=con.execute('SELECT * FROM ai_drafts WHERE id=? AND project_id=? AND actor=?',(draft_id,project_id,actor.id)).fetchone()
                    if not row:raise FactoryError('NOT_FOUND','AI draft not found')
                    if row['version']!=values.get('draft_version'):raise FactoryError('AI_DRAFT_CONFLICT','Draft changed in another session')
                    version=row['version']+1
                    con.execute('UPDATE ai_drafts SET payload=?,version=?,updated_at=? WHERE id=?',(data,version,now(),draft_id))
                else:
                    if con.execute('SELECT COUNT(*) FROM ai_drafts WHERE project_id=? AND actor=?',(project_id,actor.id)).fetchone()[0]>=20:
                        raise FactoryError('AI_DRAFT_LIMIT','At most 20 private drafts per project')
                    draft_id=identifier('aid')
                    con.execute('INSERT INTO ai_drafts VALUES(?,?,?,?,?,?,?)',(draft_id,project_id,actor.id,data,1,now(),now()))
                audit(con,actor.id,project_id,'ai_draft.save',draft_id)
        return dict(draft_id=draft_id,draft_version=version)

    def delete(self,actor,project_id,draft_id,version):
        with self.db.transaction() as con:
            self.service._project(con,project_id,actor,True)
            row=con.execute('SELECT version FROM ai_drafts WHERE id=? AND project_id=? AND actor=?',(draft_id,project_id,actor.id)).fetchone()
            if not row:raise FactoryError('NOT_FOUND','AI draft not found')
            if row['version']!=version:raise FactoryError('AI_DRAFT_CONFLICT','Draft changed; reload before deleting')
            con.execute('DELETE FROM ai_drafts WHERE id=?',(draft_id,));audit(con,actor.id,project_id,'ai_draft.delete',draft_id)
        return {'deleted':True}
