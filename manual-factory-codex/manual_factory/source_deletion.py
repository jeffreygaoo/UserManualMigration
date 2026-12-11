"""Delete unused imported snapshots, preserving historical foreign keys and audits."""
import re
import shutil

from .capacity import tree_bytes
from .database import audit, now
from .errors import FactoryError
from .retention import safe_directory
from .storage import canonical, digest


class SourceDeletion:
    def __init__(self, service):
        self.service = service

    def plan(self, actor, baseline_id, con):
        self.service.require_role(actor, 'admin')
        if not re.fullmatch(r'base_[0-9a-f]{32}', baseline_id):
            raise FactoryError('INVALID_ID', 'Invalid baseline identifier')
        row = con.execute('SELECT b.id,b.manifest,b.created_at,s.name FROM baselines b JOIN sources s ON s.id=b.source_id WHERE b.id=? AND NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id)', (baseline_id,)).fetchone()
        if not row:
            raise FactoryError('NOT_FOUND', '标准手册源不存在或已删除')
        projects = [dict(r) for r in con.execute("SELECT id,name,status FROM projects WHERE (baseline_id=? OR id IN (SELECT project_id FROM manual_workspaces WHERE baseline_id=?)) AND status!='deleted' ORDER BY name,id", (baseline_id, baseline_id))]
        identity = dict(id=baseline_id, name=row['name'], created_at=row['created_at'], manifest=digest(row['manifest'].encode()))
        return dict(baseline_id=baseline_id, name=row['name'], projects=projects,
                    can_delete=not projects, confirmation='删除标准源'+''.join(row['name'].split()),
                    plan_token=digest(canonical(identity)))

    def preview(self, actor, baseline_id):
        with self.service.db.read(snapshot=True) as con:
            return self.plan(actor, baseline_id, con)

    def delete(self, actor, baseline_id, confirmation, token):
        with self.service.db.transaction() as con:
            plan = self.plan(actor, baseline_id, con)
            if plan['projects']:
                raise FactoryError('SOURCE_IN_USE', '该标准手册源仍被项目使用（含归档项目），不能删除')
            if confirmation != plan['confirmation']:
                raise FactoryError('DELETE_CONFIRMATION', '请输入完整的确认文字')
            if token != plan['plan_token']:
                raise FactoryError('DELETE_CHANGED', '标准手册源已变更，请重新打开删除确认')
            # Commit visibility first. Reimports and project creation check this marker.
            con.execute('INSERT INTO source_deletions VALUES(?,?,1)', (baseline_id, now()))
            audit(con, actor.id, None, 'source.delete', baseline_id)
        return dict(deleted=True, cleanup_pending=not self.cleanup(baseline_id))

    def cleanup(self, baseline_id):
        # Serialize cleanup with reimport registration and project creation. Failed
        # removal stays durable and is retried by the worker, including after a crash.
        try:
            with self.service.db.transaction() as con:
                row = con.execute('SELECT cleanup_pending FROM source_deletions WHERE baseline_id=?', (baseline_id,)).fetchone()
                if not row or not row['cleanup_pending']:
                    return True
                if not re.fullmatch(r'base_[0-9a-f]{32}', baseline_id):
                    raise FactoryError('INVALID_ID', 'Invalid baseline identifier')
                if con.execute("SELECT 1 FROM projects WHERE (baseline_id=? OR id IN (SELECT project_id FROM manual_workspaces WHERE baseline_id=?)) AND status!='deleted'", (baseline_id, baseline_id)).fetchone():
                    raise FactoryError('SOURCE_IN_USE', 'Snapshot still in use')
                path = safe_directory(self.service.settings.storage, 'baseline/'+baseline_id)
                if path.exists():
                    tree_bytes(path)  # Reject linked descendants before recursive removal.
                    shutil.rmtree(path)
                con.execute('UPDATE source_deletions SET cleanup_pending=0 WHERE baseline_id=?', (baseline_id,))
            return True
        except (OSError, FactoryError):
            return False

    def cleanup_pending(self):
        with self.service.db.read() as con:
            ids = [r['baseline_id'] for r in con.execute('SELECT baseline_id FROM source_deletions WHERE cleanup_pending=1')]
        for baseline_id in ids:
            self.cleanup(baseline_id)
