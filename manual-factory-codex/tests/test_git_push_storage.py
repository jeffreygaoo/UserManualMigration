"""Git checks must work when only the data mount is writable."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from manual_factory.git_push import GitPushManager


class GitPushStorageTests(unittest.TestCase):
    @unittest.skipUnless(os.name == 'posix' and os.geteuid() != 0, 'requires non-root POSIX permissions')
    def test_ls_remote_with_readonly_storage_parent(self):
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            data = parent / 'data'
            data.mkdir()
            remote = parent / 'remote.git'
            subprocess.run([shutil.which('git'), 'init', '--bare', str(remote)], check=True, capture_output=True)
            manager = GitPushManager.__new__(GitPushManager)
            manager.service = SimpleNamespace(settings=SimpleNamespace(storage=data, git=shutil.which('git')))
            parent.chmod(0o555)
            try:
                # The old sibling path fails under these actual filesystem permissions.
                with self.assertRaises(PermissionError):
                    (parent / 'data-push-tmp').mkdir()
                result = manager._ls_remote({'local': True, 'clone_url': str(remote), 'ca_pem': ''}, None, 'main')
                self.assertEqual(result, (None, None, False))
                self.assertEqual(manager._temporary_root(), data / 'git-push-work')
                self.assertEqual(list((data / 'git-push-work').iterdir()), [])
            finally:
                parent.chmod(0o755)
