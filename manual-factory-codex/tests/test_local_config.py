import tempfile
import unittest
import subprocess
import sys
import json
from pathlib import Path
from manual_factory.local_config import validate,save
from manual_factory.errors import FactoryError


class LocalConfigTests(unittest.TestCase):
    def test_valid_setup_and_rejected_secrets_overlap_and_overwrite(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'中文手册';source.mkdir()
            node=root/'node.exe';node.write_bytes(b'synthetic')
            packages=root/'packages';(packages/'marked').mkdir(parents=True);(packages/'marked/package.json').write_text('{}')
            value={'storage':str(root/'storage'),'allowed_roots':[str(source)],'node':str(node),'node_packages':str(packages)}
            self.assertEqual(validate(value)['allowed_roots'],[str(source.resolve())])
            config=root/'settings.json';save(config,value)
            result=subprocess.run([sys.executable,'-m','manual_factory.local_config',str(config)],capture_output=True,text=True,encoding='utf-8',check=True,timeout=10)
            self.assertEqual(json.loads(result.stdout)['allowed_roots'],[str(source.resolve())])
            with self.assertRaises(FileExistsError):save(config,value)
            with self.assertRaises(FactoryError):validate({**value,'accounts':[]})
            with self.assertRaises(FactoryError):validate({**value,'storage':str(source/'data')})
            with self.assertRaises(FactoryError):validate({**value,'allowed_roots':[source.anchor]})
