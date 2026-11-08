import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from manual_factory.launcher import supervise


class LauncherTests(unittest.TestCase):
    def test_failed_service_stops_other_process_tree(self):
        with tempfile.TemporaryDirectory() as temporary:
            marker=Path(temporary)/'escaped'
            descendant="import time,pathlib,sys; time.sleep(2); pathlib.Path(sys.argv[1]).write_text('escaped')"
            worker="import subprocess,sys,time; subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]); time.sleep(20)"
            result=supervise([[sys.executable,'-c','import time; time.sleep(.7); raise SystemExit(7)'],
                              [sys.executable,'-c',worker,descendant,str(marker)]])
            self.assertEqual(result,7)
            time.sleep(2)
            self.assertFalse(marker.exists())

    def test_interrupt_and_partial_start_cleanup(self):
        with patch('manual_factory.launcher.time.sleep',side_effect=KeyboardInterrupt):
            self.assertEqual(supervise([[sys.executable,'-c','import time; time.sleep(20)']]),0)
        with self.assertRaises(OSError):
            supervise([[sys.executable,'-c','import time; time.sleep(20)'],['nonexistent-manual-factory-executable']])
