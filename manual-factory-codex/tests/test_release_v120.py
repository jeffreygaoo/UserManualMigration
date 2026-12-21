"""Release identity and backup queue protection."""
import json
import tempfile
import tomllib
import unittest
from pathlib import Path

from manual_factory import __version__
from manual_factory.database import SCHEMA_VERSION
from manual_factory.deployment import VERSION, backup, status
from manual_factory.errors import FactoryError
from manual_factory.service import Service
from manual_factory.settings import Settings

ROOT = Path(__file__).resolve().parents[1]


class ReleaseV120Tests(unittest.TestCase):
    def test_version_and_schema_are_consistent(self):
        version = (ROOT / "VERSION").read_text().strip()
        self.assertEqual(version, __version__)
        self.assertEqual(version, VERSION)
        self.assertEqual(version, tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"])
        self.assertEqual(json.loads((ROOT / "frontend/package.json").read_text())["version"], version)
        lock = json.loads((ROOT / "frontend/package-lock.json").read_text())
        self.assertEqual(lock["version"], version)
        self.assertEqual(lock["packages"][""]["version"], version)
        dockerfile = (ROOT / "Dockerfile").read_text()
        self.assertIn(f'manual-manager.version="{version}"', dockerfile)
        self.assertIn(f'manual-manager.schema="{SCHEMA_VERSION}"', dockerfile)
        self.assertIn(f"manual-manager:{version}", (ROOT / "deploy/compose.yaml").read_text())
        self.assertIn(f'"{SCHEMA_VERSION}:1"', (ROOT / "deploy/manage.sh").read_text())

    def test_backup_blocks_prd_import_and_material_parse(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            service = Service(Settings(root / "storage"))
            config = {"storage": str(root / "storage"), "backups": str(root / "backups")}
            with service.db.transaction() as con:
                con.execute("""INSERT INTO prd_import_batches
                    (id, product_line_id, filename, sha256, bytes, storage_key, state, created_by, created_at, updated_at)
                    VALUES ('batch', 'agent', 'test.docx', 'hash', 1, 'batch.docx', 'queued', 'user', 'now', 'now')""")
                con.execute("INSERT INTO materials (id,owner,name,created_at) VALUES ('material','user','Sample','now')")
                con.execute("""INSERT INTO material_versions
                    (id,material_id,version,filename,mime,sha256,bytes,storage_key,created_at)
                    VALUES ('version','material',1,'file.docx','application/docx','hash',1,'file.docx','now')""")
                con.execute("""INSERT INTO material_parse_jobs
                    (id,version_id,parser_version,state,created_at,updated_at)
                    VALUES ('parse','version','material-v1','running','now','now')""")
            current = status(config)
            self.assertEqual(current["pending_prd_import_jobs"], 1)
            self.assertEqual(current["pending_material_parse_jobs"], 1)
            self.assertEqual(current["pending_jobs"], 2)
            with self.assertRaises(FactoryError) as error:
                backup(config)
            self.assertEqual(error.exception.code, "BACKUP_BUSY")
            with service.db.transaction() as con:
                con.execute("UPDATE prd_import_batches SET state='failed'")
                con.execute("UPDATE material_parse_jobs SET state='failed'")
            self.assertEqual(status(config)["pending_jobs"], 0)
            self.assertTrue(Path(backup(config)["backup"], "backup.json").is_file())
