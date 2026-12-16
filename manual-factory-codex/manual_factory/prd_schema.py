"""Schema 3: PRD authoring, standard requirement library, project workspace, review & frozen delivery.

Strictly additive tables (prd_*) so V1.0.0 manual tables remain untouched.
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import closing
from pathlib import Path

from .database import now

DEFAULT_IMPORT_RULE_ID = 'pir_builtin_default'

PRODUCT_LINES = (
    ('ai_compute', '智算', 'AI', 1),
    ('hpc', '超算', 'HPC', 2),
    ('api_platform', 'API 平台', 'API', 3),
    ('agent', '智能体', 'AGT', 4),
)

TABLES = [
    """CREATE TABLE IF NOT EXISTS prd_product_lines(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        code_prefix TEXT NOT NULL UNIQUE,
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS prd_catalog_nodes(
        id TEXT PRIMARY KEY,
        product_line_id TEXT NOT NULL REFERENCES prd_product_lines(id),
        parent_id TEXT REFERENCES prd_catalog_nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        node_kind TEXT NOT NULL CHECK(node_kind IN ('module','submodule')),
        position INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_catalog_tree ON prd_catalog_nodes(product_line_id,parent_id,position)",
    """CREATE TABLE IF NOT EXISTS prd_assets(
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL CHECK(scope_kind IN ('import','standard','project')),
        scope_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        mime TEXT NOT NULL,
        width INTEGER NOT NULL CHECK(width>0),
        height INTEGER NOT NULL CHECK(height>0),
        storage_key TEXT NOT NULL UNIQUE,
        thumb_key TEXT,
        caption TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_assets_scope ON prd_assets(scope_kind,scope_id)",
    """CREATE TABLE IF NOT EXISTS prd_import_batches(
        id TEXT PRIMARY KEY,
        product_line_id TEXT NOT NULL REFERENCES prd_product_lines(id),
        filename TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes>=0),
        storage_key TEXT NOT NULL UNIQUE,
        parser_version TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','partial','failed')),
        claim TEXT,
        lease_until REAL,
        attempts INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        outline_json TEXT NOT NULL DEFAULT '[]',
        diagnostics_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_import_queue ON prd_import_batches(state,created_at)",
    """CREATE TABLE IF NOT EXISTS prd_requirements(
        id TEXT PRIMARY KEY,
        req_code TEXT NOT NULL UNIQUE,
        product_line_id TEXT NOT NULL REFERENCES prd_product_lines(id),
        module_name TEXT NOT NULL,
        submodule_name TEXT NOT NULL DEFAULT '',
        catalog_node_id TEXT REFERENCES prd_catalog_nodes(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        edit_status TEXT NOT NULL CHECK(edit_status IN ('draft','published','archived')) DEFAULT 'draft',
        implementation_status TEXT NOT NULL CHECK(implementation_status IN ('implemented','pending_confirmation','not_developed')) DEFAULT 'implemented',
        latest_version_id TEXT,
        latest_version_no INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_req_line ON prd_requirements(product_line_id,module_name,edit_status)",
    """CREATE TABLE IF NOT EXISTS prd_requirement_versions(
        id TEXT PRIMARY KEY,
        requirement_id TEXT NOT NULL REFERENCES prd_requirements(id) ON DELETE CASCADE,
        version_no INTEGER NOT NULL CHECK(version_no>0),
        status TEXT NOT NULL CHECK(status IN ('draft','published')) DEFAULT 'draft',
        title TEXT NOT NULL,
        module_name TEXT NOT NULL,
        submodule_name TEXT NOT NULL DEFAULT '',
        preconditions_json TEXT NOT NULL,
        description_json TEXT NOT NULL,
        constraints_json TEXT NOT NULL,
        applicable_versions_json TEXT NOT NULL DEFAULT '[]',
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        pending_items_json TEXT NOT NULL DEFAULT '[]',
        implementation_status TEXT NOT NULL CHECK(implementation_status IN ('implemented','pending_confirmation','not_developed')) DEFAULT 'implemented',
        source_batch_id TEXT REFERENCES prd_import_batches(id) ON DELETE SET NULL,
        source_filename TEXT NOT NULL DEFAULT '',
        source_path TEXT NOT NULL DEFAULT '',
        source_locator TEXT NOT NULL DEFAULT '{}',
        published_by TEXT,
        published_at TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(requirement_id,version_no)
    )""",
    "CREATE INDEX IF NOT EXISTS prd_req_ver_lookup ON prd_requirement_versions(requirement_id,status,version_no)",
    """CREATE TABLE IF NOT EXISTS prd_import_candidates(
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES prd_import_batches(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        title TEXT NOT NULL,
        module_name TEXT NOT NULL,
        submodule_name TEXT NOT NULL DEFAULT '',
        source_path TEXT NOT NULL DEFAULT '',
        source_locator TEXT NOT NULL DEFAULT '{}',
        mapping_mode TEXT NOT NULL DEFAULT 'three_section',
        implementation_status TEXT NOT NULL CHECK(implementation_status IN ('implemented','pending_confirmation','not_developed')) DEFAULT 'implemented',
        target_req_id TEXT REFERENCES prd_requirements(id) ON DELETE SET NULL,
        preconditions_json TEXT NOT NULL,
        description_json TEXT NOT NULL,
        constraints_json TEXT NOT NULL,
        pending_items_json TEXT NOT NULL DEFAULT '[]',
        diagnostics_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK(status IN ('pending','published','ignored')) DEFAULT 'pending',
        published_req_id TEXT REFERENCES prd_requirements(id) ON DELETE SET NULL,
        published_version_id TEXT REFERENCES prd_requirement_versions(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_cand_batch ON prd_import_candidates(batch_id,position)",
    """CREATE TABLE IF NOT EXISTS prd_projects(
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        document_title TEXT NOT NULL DEFAULT '',
        word_template_id TEXT NOT NULL DEFAULT 'prd-zh-v1',
        draft_revision INTEGER NOT NULL DEFAULT 1 CHECK(draft_revision>0),
        toc_preset_initialized INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS prd_project_items(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_requirement_id TEXT REFERENCES prd_requirements(id) ON DELETE SET NULL,
        source_version_id TEXT REFERENCES prd_requirement_versions(id) ON DELETE SET NULL,
        source_version_no INTEGER,
        source_product_line_id TEXT NOT NULL DEFAULT '',
        source_req_code TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        module_name TEXT NOT NULL DEFAULT '',
        submodule_name TEXT NOT NULL DEFAULT '',
        preconditions_json TEXT NOT NULL,
        description_json TEXT NOT NULL,
        constraints_json TEXT NOT NULL,
        pending_items_json TEXT NOT NULL DEFAULT '[]',
        implementation_status TEXT NOT NULL CHECK(implementation_status IN ('implemented','pending_confirmation','not_developed')) DEFAULT 'implemented',
        customized_fields_json TEXT NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_prj_items_lookup ON prd_project_items(project_id,source_requirement_id)",
    """CREATE TABLE IF NOT EXISTS prd_project_toc(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES prd_project_toc(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        node_kind TEXT NOT NULL CHECK(node_kind IN ('section','requirement')),
        title TEXT NOT NULL,
        item_id TEXT REFERENCES prd_project_items(id) ON DELETE CASCADE,
        free_content_json TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        preset_key TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_prj_toc_tree ON prd_project_toc(project_id,parent_id,position)",
    """CREATE TABLE IF NOT EXISTS prd_reviews(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        reviewed_revision INTEGER NOT NULL CHECK(reviewed_revision>0),
        status TEXT NOT NULL CHECK(status IN ('approved','rejected')),
        comment TEXT NOT NULL DEFAULT '',
        reviewer_id TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS prd_reviews_lookup ON prd_reviews(project_id,reviewed_revision,created_at)",
    """CREATE TABLE IF NOT EXISTS prd_deliveries(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        delivery_kind TEXT NOT NULL CHECK(delivery_kind IN ('draft','formal')),
        draft_revision INTEGER NOT NULL,
        review_id TEXT REFERENCES prd_reviews(id) ON DELETE SET NULL,
        word_template_json TEXT NOT NULL,
        version_label TEXT NOT NULL DEFAULT '',
        release_date TEXT NOT NULL DEFAULT '',
        snapshot_dir TEXT NOT NULL,
        snapshot_sha256 TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed')),
        claim TEXT,
        lease_until REAL,
        attempts INTEGER NOT NULL DEFAULT 0,
        artifact_path TEXT,
        artifact_sha256 TEXT,
        artifact_bytes INTEGER,
        render_report_json TEXT NOT NULL DEFAULT '{}',
        validation_report_json TEXT NOT NULL DEFAULT '{}',
        error_code TEXT,
        error_message TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS prd_deliveries_queue ON prd_deliveries(state,created_at)",
    "CREATE INDEX IF NOT EXISTS prd_deliveries_project ON prd_deliveries(project_id,created_at)",
]


PROJECTS_V3 = """CREATE TABLE projects_v3(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, baseline_id TEXT REFERENCES baselines(id),
 name TEXT NOT NULL, customer TEXT NOT NULL, platform_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', config TEXT NOT NULL,
 edit_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 project_kind TEXT NOT NULL DEFAULT 'standard' CHECK(project_kind IN ('standard','material','prd')),
 CHECK((project_kind='standard' AND baseline_id IS NOT NULL) OR
       (project_kind IN ('material','prd') AND baseline_id IS NULL)))"""


def migrate(con: sqlite3.Connection, storage: Path | None = None) -> None:
    """Idempotently migrate database from schema 2 to schema 3 with automatic backup."""
    current = con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] or 1
    if current >= 3:
        return
    if storage is not None and current < 3 and con.execute("SELECT 1 FROM sqlite_master WHERE name='projects'").fetchone():
        backup_path = storage / f'before-prd-schema-{uuid.uuid4().hex}.sqlite3'
        with closing(sqlite3.connect(backup_path)) as backup:
            con.backup(backup)

    con.execute('PRAGMA foreign_keys=OFF')
    con.execute('BEGIN IMMEDIATE')
    try:
        proj_sql_row = con.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'").fetchone()
        if proj_sql_row and "'prd'" not in (proj_sql_row['sql'] or ''):
            con.execute(PROJECTS_V3)
            con.execute('INSERT INTO projects_v3 SELECT * FROM projects')
            con.execute('DROP TABLE projects')
            con.execute('ALTER TABLE projects_v3 RENAME TO projects')
        for stmt in TABLES:
            con.execute(stmt)
        ts = now()
        for pid, name, prefix, pos in PRODUCT_LINES:
            con.execute(
                'INSERT OR IGNORE INTO prd_product_lines(id,name,code_prefix,position,created_at) VALUES(?,?,?,?,?)',
                (pid, name, prefix, pos, ts),
            )
        if con.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Foreign key validation failed during PRD schema migration')
        con.execute('INSERT OR IGNORE INTO schema_version VALUES(3)')
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.execute('PRAGMA foreign_keys=ON')


def migrate_ai(con: sqlite3.Connection, path: Path, *, backup_existing: bool) -> None:
    """Apply the additive PRD AI schema and back up the committed v3 database."""
    con.execute('BEGIN IMMEDIATE')
    try:
        if con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] < 4:
            if backup_existing:
                destination = path.parent / f'before-prd-ai-schema-{uuid.uuid4().hex}.sqlite3'
                # Read the committed snapshot while holding the writer lock.
                with closing(sqlite3.connect(path)) as source, closing(sqlite3.connect(destination)) as backup:
                    source.backup(backup)
            con.execute("""CREATE TABLE IF NOT EXISTS prd_ai_generations(
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL CHECK(kind IN ('split','complete')),
                scope_kind TEXT NOT NULL CHECK(scope_kind IN ('candidate','standard_draft','project_item')),
                scope_id TEXT NOT NULL,
                project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
                batch_id TEXT REFERENCES prd_import_batches(id) ON DELETE CASCADE,
                actor_id TEXT NOT NULL,
                connection_id TEXT NOT NULL,
                service_name TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT '',
                instruction TEXT NOT NULL DEFAULT '',
                input_summary_json TEXT NOT NULL DEFAULT '{}',
                result_json TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL CHECK(status IN ('previewed','applied','discarded','failed')) DEFAULT 'previewed',
                error_code TEXT,
                error_message TEXT,
                applied_by TEXT,
                applied_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )""")
            con.execute('CREATE INDEX IF NOT EXISTS prd_ai_gen_scope ON prd_ai_generations(scope_kind, scope_id, created_at)')
            con.execute('CREATE INDEX IF NOT EXISTS prd_ai_gen_actor ON prd_ai_generations(actor_id, created_at)')
            con.execute('INSERT INTO schema_version VALUES(4)')
        con.commit()
    except Exception:
        con.rollback()
        raise


def migrate_v12(con: sqlite3.Connection, path: Path, *, backup_existing: bool) -> None:
    """Install PRD dictionaries and preserve the committed Schema 4 snapshot."""
    con.execute('BEGIN IMMEDIATE')
    try:
        if con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] < 5:
            if backup_existing:
                destination = path.parent / f'before-prd-v12-schema-{uuid.uuid4().hex}.sqlite3'
                with closing(sqlite3.connect(path)) as source, closing(sqlite3.connect(destination)) as backup:
                    source.backup(backup)
            con.execute("""CREATE TABLE IF NOT EXISTS prd_import_rule_templates(
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                rules_json TEXT NOT NULL,
                is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0,1)),
                enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
                created_by TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )""")
            for table, additions in (
                ('prd_product_lines', (('enabled', 'INTEGER NOT NULL DEFAULT 1'),)),
                ('prd_import_batches', (
                    ('rule_template_id', 'TEXT REFERENCES prd_import_rule_templates(id) ON DELETE SET NULL'),
                    ('rule_template_name', "TEXT NOT NULL DEFAULT ''"),
                    ('rule_template_snapshot_json', "TEXT NOT NULL DEFAULT '{}'"),
                )),
            ):
                columns = {row[1] for row in con.execute(f'PRAGMA table_info({table})')}
                for name, ddl in additions:
                    if name not in columns:
                        con.execute(f'ALTER TABLE {table} ADD COLUMN {name} {ddl}')
            con.execute('CREATE INDEX IF NOT EXISTS prd_import_rule_batches ON prd_import_batches(rule_template_id)')
            con.execute('CREATE INDEX IF NOT EXISTS prd_import_line_batches ON prd_import_batches(product_line_id)')
            from .prd_parser import DEFAULT_IMPORT_RULES
            ts = now()
            con.execute(
                """INSERT INTO prd_import_rule_templates(id,name,rules_json,is_builtin,enabled,created_by,created_at,updated_at)
                   VALUES(?,?,?,1,1,'system',?,?) ON CONFLICT(id) DO NOTHING""",
                (DEFAULT_IMPORT_RULE_ID, '默认三节与超算历史规则', json.dumps(DEFAULT_IMPORT_RULES, ensure_ascii=False), ts, ts),
            )
            con.execute('INSERT INTO schema_version VALUES(5)')
        con.commit()
    except Exception:
        con.rollback()
        raise


PROJECTS_V6 = """CREATE TABLE projects_v6(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, baseline_id TEXT REFERENCES baselines(id),
 name TEXT NOT NULL, customer TEXT NOT NULL, platform_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', config TEXT NOT NULL,
 edit_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 project_kind TEXT NOT NULL DEFAULT 'standard' CHECK(project_kind IN ('standard','material','prd','container')),
 CHECK(project_kind!='material' OR baseline_id IS NULL))"""


def migrate_v6(con: sqlite3.Connection) -> None:
    """Keep the legacy project columns and backfill independent manual workspaces."""
    con.execute('PRAGMA foreign_keys=OFF')
    try:
        con.execute('BEGIN IMMEDIATE')
        if con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] < 6:
            ddl = con.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'").fetchone()[0]
            if "'container'" not in ddl:
                dependent_ddl = con.execute(
                    "SELECT sql FROM sqlite_master WHERE tbl_name='projects' AND type IN ('index','trigger') AND sql IS NOT NULL"
                ).fetchall()
                columns = 'id,owner,baseline_id,name,customer,platform_name,status,config,edit_version,created_at,updated_at,project_kind'
                con.execute(PROJECTS_V6)
                con.execute(f'INSERT INTO projects_v6({columns}) SELECT {columns} FROM projects')
                con.execute('DROP TABLE projects')
                con.execute('ALTER TABLE projects_v6 RENAME TO projects')
                for statement in dependent_ddl:
                    con.execute(statement[0])
            con.execute("""CREATE TABLE IF NOT EXISTS manual_workspaces(
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                baseline_id TEXT NOT NULL REFERENCES baselines(id),
                config TEXT NOT NULL,
                edit_version INTEGER NOT NULL DEFAULT 1 CHECK(edit_version > 0),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )""")
            con.execute('CREATE INDEX IF NOT EXISTS manual_workspaces_baseline ON manual_workspaces(baseline_id)')
            con.execute("""INSERT OR IGNORE INTO manual_workspaces
                SELECT id,baseline_id,config,edit_version,created_at,updated_at
                FROM projects WHERE baseline_id IS NOT NULL AND status!='deleted'""")
            if con.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Foreign key validation failed during project workspace migration')
            con.execute('INSERT INTO schema_version VALUES(6)')
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.execute('PRAGMA foreign_keys=ON')


def migrate_v7(con: sqlite3.Connection) -> None:
    con.execute("""CREATE TABLE IF NOT EXISTS prd_import_publish_receipts(
        idempotency_key TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES prd_import_batches(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""")
    con.execute("""CREATE INDEX IF NOT EXISTS prd_publish_receipts_batch
        ON prd_import_publish_receipts(batch_id, created_at)""")
    con.execute('INSERT OR IGNORE INTO schema_version VALUES(7)')


def migrate_v8(con) -> None:
    for table in (
        'prd_import_candidates', 'prd_requirements', 'prd_requirement_versions', 'prd_project_items',
    ):
        if 'submodule_path_json' not in {row['name'] for row in con.execute(f'PRAGMA table_info({table})')}:
            con.execute(f'ALTER TABLE {table} ADD COLUMN submodule_path_json TEXT')
    con.execute("""CREATE TABLE IF NOT EXISTS prd_toc_node_meta(
        node_id TEXT PRIMARY KEY REFERENCES prd_project_toc(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        source_path_json TEXT,
        updated_at TEXT NOT NULL
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS prd_toc_normalize_history(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        applied_revision INTEGER NOT NULL,
        before_toc_json TEXT NOT NULL,
        before_meta_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS prd_adopt_receipts(
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request_digest TEXT NOT NULL,
        response_json TEXT NOT NULL,
        PRIMARY KEY(project_id, actor_id, request_id)
    )""")
    con.execute('INSERT OR IGNORE INTO schema_version VALUES(8)')
