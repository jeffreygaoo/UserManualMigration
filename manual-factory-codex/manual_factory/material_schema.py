"""Schema 2: independent material projects. Run only on a backed-up local database."""

PROJECTS = """CREATE TABLE projects_next(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, baseline_id TEXT REFERENCES baselines(id),
 name TEXT NOT NULL, customer TEXT NOT NULL, platform_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', config TEXT NOT NULL,
 edit_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 project_kind TEXT NOT NULL DEFAULT 'standard' CHECK(project_kind IN ('standard','material')),
 CHECK((project_kind='standard' AND baseline_id IS NOT NULL) OR
       (project_kind='material' AND baseline_id IS NULL)))"""

TABLES = [
 """CREATE TABLE IF NOT EXISTS material_adoption_batches(
 id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),chapter_id TEXT NOT NULL,
 candidate_id TEXT NOT NULL,created_at TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_source_batches(
 source_id TEXT PRIMARY KEY REFERENCES material_generation_sources(id),
 batch_id TEXT NOT NULL REFERENCES material_adoption_batches(id))""",

 """CREATE TABLE IF NOT EXISTS material_ai_candidates(
 id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),actor TEXT NOT NULL,
 chapter_id TEXT,expected_revision INTEGER NOT NULL,content TEXT NOT NULL,sources TEXT NOT NULL,
 created REAL NOT NULL,adopted INTEGER NOT NULL DEFAULT 0)""",

 """CREATE TABLE IF NOT EXISTS materials(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, project_id TEXT REFERENCES projects(id),
 name TEXT NOT NULL, deleted_at TEXT, created_at TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_versions(
 id TEXT PRIMARY KEY, material_id TEXT NOT NULL REFERENCES materials(id), version INTEGER NOT NULL CHECK(version>0),
 filename TEXT NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>=0),
 storage_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, UNIQUE(material_id,version))""",
 """CREATE TABLE IF NOT EXISTS material_parse_jobs(
 id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES material_versions(id), parser_version TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','partial','failed')),
 claim TEXT, lease_until REAL, attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_blocks(
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES material_parse_jobs(id),
 position INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('heading','paragraph','table','image')),
 content TEXT NOT NULL, locator TEXT NOT NULL, UNIQUE(job_id,position))""",
 """CREATE TABLE IF NOT EXISTS material_images(
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES material_parse_jobs(id), block_id TEXT REFERENCES material_blocks(id),
 storage_key TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, mime TEXT NOT NULL,
 width INTEGER NOT NULL CHECK(width>0), height INTEGER NOT NULL CHECK(height>0), caption TEXT NOT NULL DEFAULT '')""",
 """CREATE TABLE IF NOT EXISTS project_materials(
 project_id TEXT NOT NULL REFERENCES projects(id), version_id TEXT NOT NULL REFERENCES material_versions(id),
 parse_job_id TEXT REFERENCES material_parse_jobs(id), linked_by TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(project_id,version_id))""",
 """CREATE TABLE IF NOT EXISTS material_chapters(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), parent_id TEXT,
 title TEXT NOT NULL, node_kind TEXT NOT NULL CHECK(node_kind IN ('group','article')),
 position INTEGER NOT NULL CHECK(position>=0), content TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0), deleted_at TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project_id,id),
 FOREIGN KEY(project_id,parent_id) REFERENCES material_chapters(project_id,id))""",
 """CREATE TABLE IF NOT EXISTS material_generation_sources(
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), chapter_id TEXT,
 call_id TEXT REFERENCES ai_call_records(id), version_id TEXT NOT NULL REFERENCES material_versions(id),
 block_id TEXT REFERENCES material_blocks(id), source_name TEXT NOT NULL, locator TEXT NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY(project_id,chapter_id) REFERENCES material_chapters(project_id,id))""",
 "CREATE INDEX IF NOT EXISTS material_asset_metadata ON assets(project_id,checksum,id,resource,mime_type,created_at)",
 "CREATE INDEX IF NOT EXISTS material_chapter_restore ON material_chapters(project_id,id,parent_id,title,node_kind,position,deleted_at)",
 "CREATE INDEX IF NOT EXISTS material_chapter_tree ON material_chapters(project_id,parent_id,position)",
 "CREATE INDEX IF NOT EXISTS material_parse_queue ON material_parse_jobs(state,created_at)",
 "CREATE INDEX IF NOT EXISTS material_owner ON materials(owner,project_id)",
 """CREATE TABLE IF NOT EXISTS material_parse_reports(
 job_id TEXT PRIMARY KEY REFERENCES material_parse_jobs(id), diagnostics TEXT NOT NULL, block_count INTEGER NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_batches(
 id TEXT PRIMARY KEY,owner TEXT NOT NULL,project_id TEXT REFERENCES projects(id),name TEXT NOT NULL,
 source_key TEXT,sha256 TEXT,state TEXT NOT NULL,claim TEXT,lease_until REAL,attempts INTEGER NOT NULL DEFAULT 0,
 report TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,updated_at TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_entries(
 version_id TEXT PRIMARY KEY REFERENCES material_versions(id),batch_id TEXT NOT NULL REFERENCES material_batches(id),
 relative_path TEXT NOT NULL,UNIQUE(batch_id,relative_path))""",
 """CREATE TABLE IF NOT EXISTS material_image_previews(
 image_id TEXT PRIMARY KEY REFERENCES material_images(id),storage_key TEXT NOT NULL UNIQUE,sha256 TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_deletions(
 material_id TEXT PRIMARY KEY REFERENCES materials(id),paths TEXT NOT NULL,pending INTEGER NOT NULL,deleted_at TEXT NOT NULL)""",
 """CREATE TABLE IF NOT EXISTS material_copies(
 material_id TEXT PRIMARY KEY REFERENCES materials(id),source_version_id TEXT NOT NULL REFERENCES material_versions(id),created_by TEXT NOT NULL,created_at TEXT NOT NULL)""",

 """CREATE TABLE IF NOT EXISTS material_project_image_sources(
 project_id TEXT NOT NULL REFERENCES projects(id),source_image_id TEXT NOT NULL,
 asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,version_id TEXT NOT NULL REFERENCES material_versions(id),
 PRIMARY KEY(project_id,source_image_id))""",
]


def migrate(con):
    # Rebuild with foreign keys temporarily disabled, without renaming the old
    # table (renaming would rewrite child FK targets). All DDL is transactional.
    con.execute('PRAGMA foreign_keys=OFF')
    con.execute('BEGIN IMMEDIATE')
    try:
        if 'project_kind' not in {r['name'] for r in con.execute('PRAGMA table_info(projects)')}:
            con.execute(PROJECTS)
            con.execute("INSERT INTO projects_next SELECT *, 'standard' FROM projects")
            con.execute('DROP TABLE projects')
            con.execute('ALTER TABLE projects_next RENAME TO projects')
        for statement in TABLES:
            con.execute(statement)
        if con.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Foreign key validation failed during schema migration')
        con.execute('INSERT OR IGNORE INTO schema_version VALUES(2)')
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.execute('PRAGMA foreign_keys=ON')
