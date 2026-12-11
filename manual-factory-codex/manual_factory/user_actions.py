"""Explicit account retirement and atomic project membership changes."""
from .database import audit,now
from .errors import FactoryError
from .storage import canonical,digest

def deletion_plan(service,actor,uid,con):
    service.require_role(actor,'admin')
    row=con.execute('SELECT * FROM users WHERE id=? AND deleted_at IS NULL',(uid,)).fetchone()
    if not row:raise FactoryError('NOT_FOUND','User not found')
    if row['is_system']:raise FactoryError('USER_PROTECTED','System administrator cannot be deleted')
    if uid==actor.id:raise FactoryError('INPUT_INVALID','Cannot delete your own account')
    if row['active'] and row['role']=='admin' and con.execute("SELECT count(*) FROM users WHERE active=1 AND role='admin' AND deleted_at IS NULL").fetchone()[0]<=1:
        raise FactoryError('INPUT_INVALID','An active administrator must remain')
    projects=[dict(r) for r in con.execute("SELECT id,name FROM projects WHERE owner=? AND status!='deleted' ORDER BY id",(uid,))]
    memberships=[dict(r) for r in con.execute('SELECT project_id,access FROM memberships WHERE actor=? ORDER BY project_id',(uid,))]
    user=service.users.public(row)
    return dict(user=user,owned_projects=projects,membership_count=len(memberships),confirmation='删除用户 '+row['username'],
                plan_token=digest(canonical(dict(user=user,projects=projects,memberships=memberships))))

def preview_delete(service,actor,uid):
    with service.db.read(snapshot=True) as con:return deletion_plan(service,actor,uid,con)

def delete_user(service,actor,uid,confirmation,token):
    with service.db.transaction() as con:
        plan=deletion_plan(service,actor,uid,con)
        if confirmation!=plan['confirmation']:raise FactoryError('DELETE_CONFIRMATION','Type the exact confirmation text')
        if token!=plan['plan_token']:raise FactoryError('DELETE_CHANGED','Account impact changed; preview again')
        con.execute('UPDATE users SET active=0,password_hash=NULL,deleted_at=?,version=version+1 WHERE id=?',(now(),uid))
        con.execute('DELETE FROM user_sessions WHERE user_id=?',(uid,))
        con.execute('DELETE FROM memberships WHERE actor=?',(uid,))
        audit(con,actor.id,None,'user.delete',uid)
    return {'deleted':True,'projects_preserved':True}

def batch_members(service,actor,project_id,ids,action,access):
    service.require_role(actor,'admin')
    if not ids or len(ids)>100 or len(set(ids))!=len(ids) or action not in ('add','remove') or access not in ('read','write'):raise FactoryError('INPUT_INVALID','Select 1-100 distinct users and valid membership options')
    with service.db.transaction() as con:
        project=service._project(con,project_id,actor,True,allow_material=True,allow_container=True)
        if project['owner'] in ids:raise FactoryError('INPUT_INVALID','Project owner access cannot be added or removed as membership')
        for uid in ids:
            user=con.execute('SELECT active,deleted_at FROM users WHERE id=?',(uid,)).fetchone()
            if not user or user['deleted_at'] or (action=='add' and not user['active']):raise FactoryError('ACTOR_UNKNOWN','Account is unavailable')
            if action=='remove' and not con.execute('SELECT 1 FROM memberships WHERE project_id=? AND actor=?',(project_id,uid)).fetchone():raise FactoryError('REVISION_CONFLICT','Membership changed; reload')
        for uid in ids:
            if action=='add':con.execute('INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(project_id,actor) DO UPDATE SET access=excluded.access',(project_id,uid,access))
            else:con.execute('DELETE FROM memberships WHERE project_id=? AND actor=?',(project_id,uid))
            audit(con,actor.id,project_id,'project.member.'+action,uid)
    return {'updated_ids':ids,'action':action}
