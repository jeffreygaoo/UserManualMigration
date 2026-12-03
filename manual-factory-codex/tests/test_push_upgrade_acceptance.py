"""Isolated compatibility check against the tracked pre-push database code."""
import subprocess
import tempfile
import types
import unittest
from pathlib import Path

from manual_factory.database import Database


class PushUpgradeAcceptance(unittest.TestCase):
    def test_old_new_old_database_preserves_original_rows(self):
        source = subprocess.check_output(
            ['git', 'show', 'HEAD:manual-factory-codex/manual_factory/database.py'], text=True
        )
        old = types.ModuleType('manual_factory._acceptance_old_database')
        old.__package__ = 'manual_factory'
        exec(compile(source, '<tracked old database>', 'exec'), old.__dict__)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            legacy = old.Database(root)
            with legacy.transaction() as con:
                con.execute("INSERT INTO sources VALUES(?,?,?,?,?,?)", ('src_accept', '保留验证', 'zip', '{}', 'test', '2026-11-26'))
            upgraded = Database(root)
            with upgraded.read() as con:
                self.assertEqual(con.execute('PRAGMA quick_check').fetchone()[0], 'ok')
                self.assertIsNotNone(con.execute("SELECT name FROM sqlite_master WHERE name='git_push_jobs'").fetchone())
                self.assertEqual(con.execute("SELECT name FROM sources WHERE id='src_accept'").fetchone()[0], '保留验证')
            # Simulate switching old code back onto the upgraded data copy.
            reverted = old.Database(root)
            with reverted.read() as con:
                self.assertEqual(con.execute('PRAGMA quick_check').fetchone()[0], 'ok')
                self.assertEqual(con.execute("SELECT name FROM sources WHERE id='src_accept'").fetchone()[0], '保留验证')

