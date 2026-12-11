"""P4 verification: V1.0.0 -> V1.1.0 schema migration, backup/rollback drill, idempotency & feature flag."""
import os
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from manual_factory.api import create_app
from manual_factory.database import Database, SCHEMA
from manual_factory.material_schema import migrate as migrate_v2
from manual_factory.settings import Principal, Settings


class PrdMigrationAndFlagTests(unittest.TestCase):
    def test_v1_0_0_schema2_upgrade_backup_idempotency_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / 'storage'
            storage.mkdir(parents=True)
            db_path = storage / 'factory.sqlite3'

            # 1. Construct a V1.0.0 (schema 2) database with an existing user & source/baseline/project
            con = sqlite3.connect(db_path)
            con.row_factory = sqlite3.Row
            con.executescript(SCHEMA)
            migrate_v2(con)
            con.execute("INSERT INTO sources VALUES('src_1','StdManual','local','/tmp','admin1','2026-01-01T00:00:00+00:00')")
            con.execute("INSERT INTO baselines VALUES('base_1','src_1','{}','2026-01-01T00:00:00+00:00')")
            con.execute(
                "INSERT INTO projects(id,owner,baseline_id,name,customer,platform_name,status,config,edit_version,created_at,updated_at,project_kind) "
                "VALUES('prj_00000000000000000000000000000001','admin1','base_1','Legacy Manual','Legacy Customer','Legacy Platform','draft','{}',1,'2026-01-01T00:00:00+00:00','2026-01-01T00:00:00+00:00','standard')"
            )
            con.commit()
            self.assertEqual(con.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 2)
            con.close()

            # 2. Upgrade through schemas 3, 4 and 5 to 6, preserving the backups.
            db = Database(storage)
            backups = list(storage.glob('before-prd-schema-*.sqlite3'))
            self.assertEqual(len(backups), 1)
            ai_backups = list(storage.glob('before-prd-ai-schema-*.sqlite3'))
            self.assertEqual(len(ai_backups), 1)
            with sqlite3.connect(ai_backups[0]) as ai_backup:
                self.assertEqual(ai_backup.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 3)
            ai_backup.close()
            self.assertEqual(len(list(storage.glob('before-prd-v12-schema-*.sqlite3'))), 1)
            with db.read() as rcon:
                self.assertEqual(rcon.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 6)
                self.assertEqual(rcon.execute('SELECT count(*) FROM prd_product_lines').fetchone()[0], 4)
                legacy = rcon.execute("SELECT name FROM projects WHERE id='prj_00000000000000000000000000000001'").fetchone()
                self.assertEqual(legacy['name'], 'Legacy Manual')

            # 3. Migration retry/restart is idempotent (no duplicate backup, no errors)
            Database(storage)
            self.assertEqual(len(list(storage.glob('before-prd-schema-*.sqlite3'))), 1)
            self.assertEqual(len(list(storage.glob('before-prd-ai-schema-*.sqlite3'))), 1)
            self.assertEqual(len(list(storage.glob('before-prd-v12-schema-*.sqlite3'))), 1)

            # 4. Rollback drill: restore pre-upgrade backup and verify schema 2 & legacy project intact
            rollback_db = Path(tmp) / 'rollback.sqlite3'
            shutil.copy2(backups[0], rollback_db)
            rcon2 = sqlite3.connect(rollback_db)
            self.assertEqual(rcon2.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 2)
            self.assertEqual(rcon2.execute("SELECT name FROM projects WHERE id='prj_00000000000000000000000000000001'").fetchone()[0], 'Legacy Manual')
            rcon2.close()

    def test_prd_feature_flag_disables_prd_routes_without_affecting_manuals(self):
        with tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp) / 'storage'
            settings = Settings(storage=storage, accounts=(('a' * 32, Principal('admin1', 'admin')),))
            with mock.patch.dict(os.environ, {'MF_ENABLE_PRD': '0'}):
                app = create_app(settings)
                app.state.service.users.reset(Principal('admin1', 'admin'), 'admin1', 'AdminPass1234!')
                tok = app.state.service.users.login('admin1', 'AdminPass1234!')['token']
                client = TestClient(app)
                hdr = {'Authorization': f'Bearer {tok}', 'X-Requested-With': 'ManualFactory'}

                caps = client.get('/api/v1/runtime/capabilities', headers=hdr)
                self.assertEqual(caps.status_code, 200)
                self.assertFalse(caps.json()['prd_enabled'])

                prd_resp = client.get('/api/v1/prd/product-lines', headers=hdr)
                self.assertEqual(prd_resp.status_code, 403)
                self.assertEqual(prd_resp.json()['error']['code'], 'FEATURE_DISABLED')

                # Manual routes remain unaffected
                manual_resp = client.get('/api/v1/projects', headers=hdr)
                self.assertEqual(manual_resp.status_code, 200)


if __name__ == '__main__':
    unittest.main()
