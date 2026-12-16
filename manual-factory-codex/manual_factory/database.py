"""SQLite repository with transactional edits and a persistent worker queue."""
from .timing import stage
import json
import sqlite3
import uuid
from contextlib import contextmanager, closing
from datetime import datetime, timedelta, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
INSERT OR IGNORE INTO schema_version VALUES(1);
CREATE TABLE IF NOT EXISTS sources(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, reference TEXT NOT NULL,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS baselines(
 id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id), manifest TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS source_deletions(
 baseline_id TEXT PRIMARY KEY REFERENCES baselines(id), deleted_at TEXT NOT NULL, cleanup_pending INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, baseline_id TEXT NOT NULL REFERENCES baselines(id),
 name TEXT NOT NULL, customer TEXT NOT NULL, platform_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
 config TEXT NOT NULL, edit_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_deletions(
 project_id TEXT PRIMARY KEY REFERENCES projects(id), paths TEXT NOT NULL, deleted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memberships(
 project_id TEXT NOT NULL REFERENCES projects(id), actor TEXT NOT NULL, access TEXT NOT NULL,
 PRIMARY KEY(project_id,actor));
CREATE TABLE IF NOT EXISTS overrides(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), edit_version INTEGER NOT NULL,
 operation TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS variables(
 project_id TEXT NOT NULL REFERENCES projects(id), key TEXT NOT NULL, value TEXT NOT NULL,
 PRIMARY KEY(project_id,key));
CREATE TABLE IF NOT EXISTS assets(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), resource TEXT NOT NULL,
 checksum TEXT NOT NULL, mime_type TEXT NOT NULL, blob BLOB NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS asset_overrides(
 project_id TEXT NOT NULL REFERENCES projects(id), resource TEXT NOT NULL, asset_id TEXT NOT NULL REFERENCES assets(id),
 PRIMARY KEY(project_id,resource));
CREATE TABLE IF NOT EXISTS revisions(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), edit_version INTEGER NOT NULL,
 content_revision_id TEXT NOT NULL, manifest TEXT NOT NULL, config TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), revision_id TEXT NOT NULL REFERENCES revisions(id),
 outputs TEXT NOT NULL, state TEXT NOT NULL, claim TEXT, lease_until REAL, parent_id TEXT REFERENCES jobs(id),
 result TEXT, error TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS artifacts(
 job_id TEXT NOT NULL REFERENCES jobs(id), kind TEXT NOT NULL, state TEXT NOT NULL,
 file TEXT, checksum TEXT, error TEXT, PRIMARY KEY(job_id,kind));
CREATE TABLE IF NOT EXISTS audit_events(
 id TEXT PRIMARY KEY, actor TEXT NOT NULL, project_id TEXT, action TEXT NOT NULL, object_ref TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(state,created_at);
CREATE INDEX IF NOT EXISTS jobs_project ON jobs(project_id,created_at);
CREATE TABLE IF NOT EXISTS word_template_versions(
 id TEXT PRIMARY KEY, family TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
 parent_id TEXT, settings TEXT NOT NULL, blob BLOB NOT NULL, sha256 TEXT NOT NULL,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
 UNIQUE(family,version));
CREATE TABLE IF NOT EXISTS ai_drafts(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), actor TEXT NOT NULL,
 payload TEXT NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ai_drafts_owner ON ai_drafts(project_id,actor);
CREATE TABLE IF NOT EXISTS ai_connections(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,provider TEXT NOT NULL,base_url TEXT NOT NULL,
 key_ref TEXT NOT NULL,models TEXT NOT NULL,default_model TEXT NOT NULL,enabled INTEGER NOT NULL,
 allow_private INTEGER NOT NULL,allow_http INTEGER NOT NULL,version INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,
 created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,tested_at TEXT,test_result TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ai_connections_name ON ai_connections(name) WHERE deleted=0;
CREATE TABLE IF NOT EXISTS ai_preferences(
 actor TEXT NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),connection_id TEXT NOT NULL REFERENCES ai_connections(id),model TEXT NOT NULL,version INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(actor,project_id));
CREATE TABLE IF NOT EXISTS ai_call_records(
 id TEXT PRIMARY KEY,actor TEXT NOT NULL,project_id TEXT,connection_id TEXT NOT NULL,service_name TEXT NOT NULL,model TEXT NOT NULL,mode TEXT NOT NULL,
 started REAL NOT NULL,duration_ms INTEGER,outcome TEXT NOT NULL,error_code TEXT,input_tokens INTEGER,output_tokens INTEGER);
CREATE INDEX IF NOT EXISTS ai_call_recent ON ai_call_records(actor,started);
CREATE TABLE IF NOT EXISTS ai_leases(id TEXT PRIMARY KEY,actor TEXT NOT NULL,connection_id TEXT NOT NULL,vision INTEGER NOT NULL,expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS word_template_deletions(
 template_id TEXT PRIMARY KEY REFERENCES word_template_versions(id),actor TEXT NOT NULL,deleted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_screenshots(
 id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),actor TEXT NOT NULL,mime TEXT NOT NULL,blob BLOB NOT NULL,thumb BLOB NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,created REAL NOT NULL,expires REAL NOT NULL);
CREATE INDEX IF NOT EXISTS ai_screenshots_owner ON ai_screenshots(project_id,actor,expires);
CREATE TABLE IF NOT EXISTS ai_services(
 host TEXT PRIMARY KEY,name TEXT NOT NULL,enabled INTEGER NOT NULL,deleted INTEGER NOT NULL,version INTEGER NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS git_servers(
 authority TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL,
 ca_pem TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS save_mutations(
 mutation_id TEXT NOT NULL, actor TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
 doc_id TEXT NOT NULL, content_hash TEXT NOT NULL, edit_version INTEGER NOT NULL, saved_at TEXT NOT NULL,
 PRIMARY KEY(actor,project_id,doc_id,mutation_id));
CREATE TABLE IF NOT EXISTS git_push_targets(
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 repository_url TEXT NOT NULL,
 username TEXT NOT NULL DEFAULT 'oauth2',
 default_branch_prefix TEXT NOT NULL DEFAULT 'manual/',
 preserve_paths TEXT NOT NULL DEFAULT '[".gitlab-ci.yml","helm","k8s","deploy","charts"]',
 is_default INTEGER NOT NULL DEFAULT 0,
 enabled INTEGER NOT NULL DEFAULT 1,
 version INTEGER NOT NULL DEFAULT 1,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS git_push_targets_name ON git_push_targets(name);
CREATE TABLE IF NOT EXISTS git_push_jobs(
 id TEXT PRIMARY KEY,
 baseline_id TEXT NOT NULL REFERENCES baselines(id),
 target_id TEXT,
 target_version INTEGER,
 repository_url TEXT NOT NULL,
 credential_mode TEXT NOT NULL,
 branch TEXT NOT NULL,
 commit_message TEXT NOT NULL,
 preserve_paths TEXT NOT NULL,
 expected_remote_sha TEXT,
 allow_existing_branch INTEGER NOT NULL DEFAULT 0,
 confirmed_branch_name TEXT NOT NULL DEFAULT '',
 state TEXT NOT NULL,
 commit_sha TEXT,
 changed_files INTEGER,
 claim TEXT,
 lease_until REAL,
 error TEXT,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 started_at TEXT,
 finished_at TEXT);
CREATE INDEX IF NOT EXISTS git_push_jobs_queue ON git_push_jobs(state,created_at);
CREATE INDEX IF NOT EXISTS git_push_jobs_baseline ON git_push_jobs(baseline_id,created_at);
"""

# Idempotency receipts only need to cover in-flight save confirmation windows, not history.
SAVE_MUTATION_RETENTION_DAYS = 7


def now():
    return datetime.now(timezone.utc).isoformat()


def identifier(prefix):
    return prefix + "_" + uuid.uuid4().hex


SCHEMA_VERSION = 8


class Database:
    def __init__(self, storage):
        storage.mkdir(parents=True, exist_ok=True)
        self.path = storage / "factory.sqlite3"
        with self.read() as connection:
            version=None
            if connection.execute("SELECT 1 FROM sqlite_master WHERE name='schema_version'").fetchone():
                version=connection.execute('SELECT MAX(version) FROM schema_version').fetchone()[0]
                if version and version>SCHEMA_VERSION:
                    from .errors import FactoryError
                    raise FactoryError('SCHEMA_TOO_NEW','Data schema is newer than this application; restore matching code or backup')
            if connection.execute("SELECT 1 FROM sqlite_master WHERE name='projects'").fetchone() and version==1:
                backup_path=storage/('before-material-schema-'+uuid.uuid4().hex+'.sqlite3')
                with closing(sqlite3.connect(backup_path)) as backup:
                    connection.backup(backup)
            if (version or 0) < 6 and connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'"
            ).fetchone():
                backup_path = storage / f'before-project-decouple-schema-{uuid.uuid4().hex}.sqlite3'
                with closing(sqlite3.connect(backup_path)) as backup:
                    connection.backup(backup)
            if version is not None and version < 7:
                backup_path = storage / f'before-prd-workflow-schema-{uuid.uuid4().hex}.sqlite3'
                with closing(sqlite3.connect(backup_path)) as backup:
                    connection.backup(backup)
            if version is not None and version < 8:
                backup_path = storage / f'before-prd-chapter-hierarchy-schema-{uuid.uuid4().hex}.sqlite3'
                with closing(sqlite3.connect(backup_path)) as backup:
                    connection.backup(backup)
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript(SCHEMA)
            # Prune expired save idempotency receipts so the table stays bounded.
            cutoff=(datetime.now(timezone.utc)-timedelta(days=SAVE_MUTATION_RETENTION_DAYS)).isoformat()
            connection.execute('DELETE FROM save_mutations WHERE saved_at < ?',(cutoff,))
            connection.commit()
            from .material_schema import migrate
            migrate(connection)
            from .prd_schema import migrate as migrate_prd
            from .prd_schema import migrate_ai as migrate_prd_ai, migrate_v12, migrate_v6, migrate_v7, migrate_v8
            migrate_prd(connection, storage)
            migrate_prd_ai(connection, self.path, backup_existing=version is not None)
            migrate_v12(connection, self.path, backup_existing=version is not None)
            migrate_v6(connection)
            connection.execute('BEGIN IMMEDIATE')
            try:
                if 'project_name_snapshot' not in {r['name'] for r in connection.execute('PRAGMA table_info(ai_call_records)')}:
                    connection.execute('ALTER TABLE ai_call_records ADD COLUMN project_name_snapshot TEXT')
                connection.execute('UPDATE ai_call_records SET project_name_snapshot=(SELECT name FROM projects WHERE projects.id=ai_call_records.project_id) WHERE project_name_snapshot IS NULL AND project_id IS NOT NULL')
                push_cols = {r['name'] for r in connection.execute('PRAGMA table_info(git_push_jobs)')}
                for col, ddl in (
                    ('target_version', 'INTEGER'),
                    ('expected_remote_sha', 'TEXT'),
                    ('allow_existing_branch', 'INTEGER NOT NULL DEFAULT 0'),
                    ('confirmed_branch_name', "TEXT NOT NULL DEFAULT ''"),
                ):
                    if col not in push_cols:
                        connection.execute(f'ALTER TABLE git_push_jobs ADD COLUMN {col} {ddl}')
                migrate_v7(connection)
                migrate_v8(connection)
                connection.commit()
            except Exception:
                connection.rollback()
                raise

    def connect(self):
        connection = sqlite3.connect(self.path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        return connection

    @contextmanager
    def read(self, snapshot=False):
        connection = self.connect()
        try:
            if snapshot: connection.execute('BEGIN')
            yield connection
        finally:
            connection.close()

    @contextmanager
    def transaction(self):
        connection = self.connect()
        try:
            with stage('db_wait'):connection.execute("BEGIN IMMEDIATE")
            with stage('db_write'):yield connection
            with stage('db_commit'):connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()


def audit(connection, actor, project, action, reference):
    connection.execute("INSERT INTO audit_events VALUES(?,?,?,?,?,?)",
        (identifier("evt"), actor, project, action, reference, now()))


def decode(row, *fields):
    result = dict(row)
    for field in fields:
        if result.get(field) is not None: result[field] = json.loads(result[field])
    return result
