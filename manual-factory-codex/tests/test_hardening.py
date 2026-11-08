"""Delivery security regressions. All payloads are synthetic."""
import io
import os
import stat
import unittest
import warnings
import zipfile
import subprocess
import tempfile
import time
from unittest.mock import patch
from pathlib import Path

from manual_factory.errors import FactoryError
from manual_factory.exporters import to_html
from manual_factory.importers import import_git
from manual_factory.storage import read_archive, safe_relative
from manual_factory.sandbox import build_command, verify
from manual_factory.maintenance import cleanup


class HardeningTests(unittest.TestCase):
    def test_cleanup_only_old_staging_and_defaults_to_dry_run(self):
        with tempfile.TemporaryDirectory() as temporary:
            storage = Path(temporary) / 'storage'
            old = storage/'exports/export-abcd1234'
            history = storage/'exports/job_0123456789abcdef'
            recent = storage/'baseline/import-recent123'
            for directory in (old, history, recent):
                directory.mkdir(parents=True)
                (directory/'data').write_bytes(b'synthetic')
            past = time.time()-9*86400
            for directory in (old, history):
                os.utime(directory/'data', (past, past))
                os.utime(directory, (past, past))
            result = cleanup(storage)
            self.assertEqual([p['path'] for p in result['candidates']], [str(old.resolve())])
            self.assertTrue(old.exists())
            with self.assertRaises(FactoryError):
                cleanup(storage, apply=True)
            cleanup(storage, apply=True, offline=True)
            self.assertFalse(old.exists())
            self.assertTrue(history.exists())
            self.assertTrue(recent.exists())

    def test_build_requires_pinned_image_and_restricts_resources(self):
        with self.assertRaises(FactoryError):
            build_command('docker', 'image:latest', Path('input'), 'test')
        command = build_command('docker', 'factory@sha256:'+'a'*64, Path('input'), 'test')
        for option in ('--network=none', '--read-only', '--cap-drop=ALL', '--pull=never',
                       '--pids-limit=128', '--user=65534:65534', '--memory=2g'):
            self.assertIn(option, command)
        self.assertIn('--entrypoint=/factory/build', command)

    def test_missing_engine_never_executes_host_scripts(self):
        with patch('manual_factory.sandbox.shutil.which', return_value=None), patch('manual_factory.sandbox.subprocess.run') as run:
            with self.assertRaises(FactoryError) as caught:
                verify('unused.zip', 'factory@sha256:'+'a'*64)
            self.assertEqual(caught.exception.code, 'BUILD_SANDBOX_UNAVAILABLE')
            run.assert_not_called()

    def test_build_deadline_removes_container(self):
        with patch('manual_factory.sandbox.shutil.which', return_value='docker'), \
             patch('manual_factory.sandbox.read_archive', return_value={}), \
             patch('manual_factory.sandbox.subprocess.run', side_effect=[subprocess.TimeoutExpired('docker', 1), subprocess.CompletedProcess([], 0)]) as run:
            with self.assertRaises(FactoryError) as caught:
                verify('unused.zip', 'factory@sha256:'+'a'*64, timeout=1)
            self.assertEqual(caught.exception.code, 'BUILD_TIMEOUT')
            self.assertEqual(run.call_args_list[1].args[0][:3], ['docker', 'rm', '--force'])

    def archive(self, entries):
        stream = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as archive:
                for name, data in entries:
                    archive.writestr(name, data)
        stream.seek(0)
        return stream

    def test_portable_paths(self):
        for name in ('a//b', 'NUL', 'con.txt', 'a/COM1.log', 'a.', 'a /b', 'a\x00b', 'a?b', '//server/share'):
            with self.subTest(name=name), self.assertRaises(FactoryError):
                safe_relative(name)
        self.assertEqual(safe_relative('中文目录/截图.png'), '中文目录/截图.png')

    def test_archive_ordinary_files_and_empty_directory(self):
        result = read_archive(self.archive([('空目录/', b''), ('章节/说明.md', b'# manual')]))
        self.assertEqual(result, {'章节/说明.md': b'# manual'})

    def test_archive_traversal_and_aliases(self):
        for entries in ([('../escape', b'x')], [('A.md', b'a'), ('a.md', b'b')],
                        [('same', b'a'), ('same', b'b')], [('C:/escape', b'x')]):
            with self.subTest(entries=entries), self.assertRaises(FactoryError):
                read_archive(self.archive(entries))

    def test_archive_limits_before_decompression(self):
        with self.assertRaises(FactoryError):
            read_archive(self.archive([('large', b'x' * 100000)]), max_bytes=100)
        with self.assertRaises(FactoryError):
            read_archive(self.archive([('a', b''), ('b', b'')]), max_files=1)

    def test_archive_special_file(self):
        entry = zipfile.ZipInfo('link')
        entry.create_system = 3
        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
        with self.assertRaises(FactoryError):
            read_archive(self.archive([(entry, b'../../escape')]))

    def test_damaged_archive_structured_error(self):
        with self.assertRaises(FactoryError) as caught:
            read_archive(io.BytesIO(b'not a zip'))
        self.assertEqual(caught.exception.code, 'ARCHIVE_INVALID')

    def test_invalid_git_urls_are_structured_and_redacted(self):
        for url in ('https://example.invalid:wrong/repo', 'https://synthetic:password@example.invalid/repo',
                    'file://remote-server/share/repo', 'https://example.invalid/repo\n'):
            with self.subTest(url=url), self.assertRaises(FactoryError) as caught:
                import_git(url, 'HEAD', Path('unused'), allowed_hosts=['example.invalid'])
            self.assertNotIn('password', str(caught.exception))

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'), 'Trusted Node not configured')
    def test_inline_code_is_literal_but_expressions_still_block(self):
        adapter = Path(__file__).resolve().parents[1] / 'manual_factory/markdown.cjs'
        def convert(body):
            return to_html(body, os.environ['FACTORY_TEST_NODE'], os.environ['FACTORY_TEST_PACKAGES'], adapter)
        result = convert('Use `<YOUR_API_KEY>` and `` {"key": `value`} ``.\n\nFACTORYCODE0\n')
        self.assertFalse(any(d['severity'] == 'BLOCKER' for d in result['diagnostics']), result)
        self.assertIn('&lt;YOUR_API_KEY&gt;', result['html'])
        self.assertIn('FACTORYCODE0', result['html'])
        anchor = convert('#### 镜像来源 {#custom-anchor}')
        self.assertFalse(any(d['severity'] == 'BLOCKER' for d in anchor['diagnostics']))
        self.assertIn('镜像来源', anchor['html'])
        self.assertNotIn('{#custom-anchor}', anchor['html'])
        self.assertTrue(any(d['severity'] == 'BLOCKER' for d in convert('{dangerousExpression()}')['diagnostics']))
        self.assertTrue(any(d['severity'] == 'BLOCKER' for d in convert('<UnknownWidget />')['diagnostics']))


if __name__ == '__main__':
    unittest.main()
