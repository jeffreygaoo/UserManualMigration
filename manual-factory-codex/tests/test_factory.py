import copy
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from manual_factory.errors import FactoryError
from manual_factory.importers import import_local, import_git
from manual_factory.overlay import merge, render_variables
from manual_factory.exporters import export_batch, retry_batch
from manual_factory.parser import parse, frontmatter, serialize_doc
from manual_factory.storage import collect, read_snapshot, safe_relative, checksums
from tests.support import fixture, png


class FactoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = fixture(self.root / "source")
        self.storage = self.root / "storage"
        self.baseline = import_local(self.source, self.storage, [self.root])
        _, self.files = read_snapshot(self.storage, self.baseline["id"])
        self.project = {"name": "Example customer manual", "baseline_id": self.baseline["id"]}
        self.doc = next(d for d in self.baseline["documents"] if d["slug"] == "/start")

    def tearDown(self): self.temp.cleanup()

    def test_source_unchanged_and_snapshot_idempotent(self):
        self.assertEqual(checksums(collect(self.source)[0]), self.baseline["files"])
        self.assertEqual(import_local(self.source, self.storage, [self.root])["id"], self.baseline["id"])

    def test_import_outside_authorized_root(self):
        with self.assertRaises(FactoryError): import_local(self.source, self.storage, [self.storage])

    def test_path_escape(self):
        for name in ("../a", "/a", "C:/a", "x/../a", "a/./b"):
            with self.subTest(name=name), self.assertRaises(FactoryError): safe_relative(name)

    def test_corrupt_snapshot_detected(self):
        p = self.storage / "baseline" / self.baseline["id"] / "source/package.json"
        p.write_text("{}")
        with self.assertRaises(FactoryError): read_snapshot(self.storage, self.baseline["id"])

    def test_exclusions_and_secret_scan(self):
        (self.source / ".env").write_text("synthetic secret")
        files, excluded = collect(self.source)
        self.assertIn(".env", excluded); self.assertNotIn(".env", files)
        (self.source / "leak.txt").write_text("-----BEGIN PRIVATE KEY-----")
        with self.assertRaises(FactoryError): collect(self.source)

    def test_source_size_limit(self):
        with self.assertRaises(FactoryError): collect(self.source, max_bytes=10)

    def test_untouched_content_preserved(self):
        revision, files = merge(self.baseline, self.files, self.project)
        self.assertEqual(files, self.files)
        self.assertEqual(len(revision["documents"]), 2)

    def test_project_isolation(self):
        a = {**self.project, "operations": [{"op": "OVERRIDE", "doc_id": self.doc["id"], "content": "Project A"}]}
        ra, fa = merge(self.baseline, self.files, a)
        rb, fb = merge(self.baseline, self.files, self.project)
        self.assertIn(b"Project A", fa[self.doc["file"]]); self.assertEqual(fb, self.files)
        self.assertNotEqual(ra["revision_id"], rb["revision_id"])

    def test_remove_module_restore(self):
        p = {**self.project, "remove_modules": ["guide"], "operations": [{"op": "RESTORE", "doc_id": self.doc["id"]}]}
        self.assertEqual(len(merge(self.baseline, self.files, p)[0]["documents"]), 2)

    def test_restore_override(self):
        p = {**self.project, "operations": [{"op": "OVERRIDE", "doc_id": self.doc["id"], "content": "Changed"}, {"op": "RESTORE", "doc_id": self.doc["id"]}]}
        self.assertEqual(merge(self.baseline, self.files, p)[1], self.files)

    def test_add_and_conflicting_slug(self):
        operation = {"op": "ADD", "doc_id": "new_" + "a"*32, "file": "docs/guide/new.md", "content": '---\ntitle: "New"\nslug: /new\n---\nNew content'}
        p = {**self.project, "operations": [operation]}
        self.assertEqual(len(merge(self.baseline, self.files, p)[0]["documents"]), 3)
        operation["content"] = operation["content"].replace("/new", "/start")
        with self.assertRaises(FactoryError): merge(self.baseline, self.files, p)

    def test_reorder_matches_frontmatter(self):
        p = {**self.project, "operations": [{"op": "REORDER", "doc_id": self.doc["id"], "position": 5}]}
        self.assertIn(b"sidebar_position: 5", merge(self.baseline, self.files, p)[1][self.doc["file"]])

    def test_variables_protect_technical_text(self):
        text = "Hello {{PLATFORM}} `{{PLATFORM}}` [link](/{{PLATFORM}})\n```sh\n{{PLATFORM}}\n```"
        result = render_variables(text, {"PLATFORM": "Project"})
        self.assertTrue(result.startswith("Hello Project")); self.assertEqual(result.count("{{PLATFORM}}"), 3)

    def test_asset_override(self):
        _, files = merge(self.baseline, self.files, self.project, {"static/img/screen.png": png("red")})
        self.assertNotEqual(files["static/img/screen.png"], self.files["static/img/screen.png"])
        with self.assertRaises(FactoryError): merge(self.baseline, self.files, self.project, {"static/img/screen.png": b"broken"})

    def test_missing_image_blocks(self):
        p = {**self.project, "operations": [{"op": "OVERRIDE", "doc_id": self.doc["id"], "content": "![missing](/img/missing.png)"}]}
        revision, files = merge(self.baseline, self.files, p)
        with self.assertRaises(FactoryError): export_batch(self.storage, self.baseline, revision, files, ["zip"])

    def test_removed_reference_reported(self):
        p = {**self.project, "remove_modules": ["billing"], "operations": [{"op": "OVERRIDE", "doc_id": self.doc["id"], "content": "[Billing](/billing)"}]}
        revision, _ = merge(self.baseline, self.files, p)
        self.assertIn("REMOVED_REFERENCE", [d["code"] for d in revision["diagnostics"]])

    def test_manual_sidebar_rejected(self):
        files = dict(self.files); files["sidebars.js"] = b"module.exports={manual:['start']};"
        with self.assertRaises(FactoryError): parse(files)

    def test_mixed_sidebar_rejected(self):
        files = dict(self.files); files['sidebars.js'] = b"module.exports={manual:[{type:'autogenerated',dirName:'.'},'other']};"
        with self.assertRaises(FactoryError): parse(files)

    def test_frozen_manifest_tamper_rejected(self):
        revision, files = merge(self.baseline,self.files,self.project)
        revision['project_name'] = 'Tampered'
        with self.assertRaises(FactoryError): export_batch(self.storage,self.baseline,revision,files,['zip'])

    def test_relative_reference_missing(self):
        p = {**self.project,'operations':[{'op':'OVERRIDE','doc_id':self.doc['id'],'content':'[Missing](missing.md)'}]}
        self.assertIn('RELATIVE_REFERENCE_MISSING',[d['code'] for d in merge(self.baseline,self.files,p)[0]['diagnostics']])

    def test_nested_frontmatter_preserved(self):
        text = '---\ntitle: "Example"\ndescription: "First\n  second"\nlast_update:\n  date: "2026-11-05"\n---\nBody'
        meta, body = frontmatter(text)
        meta['title'] = 'Updated'
        rendered = serialize_doc({'meta':meta,'body':body})
        self.assertIn('last_update:\n  date:', rendered)
        self.assertIn('description: "First\n  second"', rendered)
        self.assertIn('title: "Updated"', rendered)

    def test_site_base_url_resource_resolution(self):
        from manual_factory.overlay import resolve_resource
        self.assertEqual(resolve_resource('docs/start.md','/manual/img/screen.png','/manual/'), 'static/img/screen.png')

    def test_repeatable_revision(self):
        self.assertEqual(merge(self.baseline,self.files,self.project)[0], merge(self.baseline,self.files,self.project)[0])

    def test_retry_uses_original_frozen_revision(self):
        revision, files = merge(self.baseline, self.files, self.project)
        a = export_batch(self.storage,self.baseline,revision,files,['zip','docx'])
        self.project['name'] = 'Changed after export'
        b = retry_batch(self.storage,a['id'],['zip'])
        self.assertEqual(a['revision_id'],b['revision_id'])
        self.assertNotEqual(a['id'],b['id'])

    def test_git_url_and_ref_policy(self):
        for url in ("http://example.test/repo", "https://user:token@example.test/repo", "https://bad.test/repo", "ssh://example.test/repo"):
            with self.subTest(url=url), self.assertRaises(FactoryError): import_git(url, "HEAD", self.storage, ["example.test"])
        with self.assertRaises(FactoryError): import_git("https://example.test/repo", "--upload-pack=evil", self.storage, ["example.test"])

    def test_offline_git_commit_pinning(self):
        def git(*args):
            return subprocess.run(["git", "-C", str(self.source), *args], check=True, capture_output=True).stdout.decode().strip()
        git("init"); git("add", ".")
        git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Synthetic fixture")
        expected = git("rev-parse", "HEAD")
        b = import_git(self.source.as_uri(), "HEAD", self.root / "git-storage", local_git_roots=[self.root])
        self.assertEqual(b["provenance"]["resolved_revision"], expected)
        self.assertNotIn(".git", b["files"])

    def test_independent_artifacts_and_immutable_jobs(self):
        revision, files = merge(self.baseline, self.files, self.project)
        a = export_batch(self.storage, self.baseline, revision, files, ["zip", "docx"])
        self.assertEqual(a["state"], "partial_success")
        old = (self.storage / "exports" / a["id"] / "manual.zip").read_bytes()
        b = export_batch(self.storage, self.baseline, revision, files, ["zip"])
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(old, (self.storage / "exports" / a["id"] / "manual.zip").read_bytes())
        with zipfile.ZipFile(self.storage / "exports" / b["id"] / "manual.zip") as z:
            self.assertEqual(z.read(self.doc["file"]), self.files[self.doc["file"]])
            self.assertIn("MANUAL_BUILD_README.md", z.namelist())

    @unittest.skipUnless(os.environ.get("FACTORY_TEST_NODE"), "Trusted Node runtime not configured")
    def test_dual_export(self):
        revision, files = merge(self.baseline, self.files, self.project)
        result = export_batch(self.storage, self.baseline, revision, files, ["zip", "docx"], os.environ["FACTORY_TEST_NODE"], os.environ["FACTORY_TEST_PACKAGES"])
        self.assertEqual(result["state"], "succeeded", result)
        self.assertEqual(result["word_report"]["images"], 1)
        from docx import Document
        doc = Document(self.storage / "exports" / result["id"] / "manual.docx")
        # A template may also contain a cover metadata table. Verify the actual article table.
        article_tables=[t for t in doc.tables if [[c.text for c in row.cells] for row in t.rows]==[["Field","Meaning"],["Name","Project name"]]]
        self.assertEqual(len(article_tables),1)
        self.assertTrue(any("echo standard" in p.text for p in doc.paragraphs))

    @unittest.skipUnless(os.environ.get("FACTORY_TEST_NODE"), "Trusted Node runtime not configured")
    def test_unknown_mdx_fails_only_word(self):
        p = {**self.project, 'operations':[{'op':'OVERRIDE','doc_id':self.doc['id'],'content':'<UnknownWidget />'}]}
        revision, files = merge(self.baseline,self.files,p)
        result = export_batch(self.storage,self.baseline,revision,files,['zip','docx'],os.environ['FACTORY_TEST_NODE'],os.environ['FACTORY_TEST_PACKAGES'])
        self.assertEqual(result['state'],'partial_success')
        self.assertEqual(result['artifacts']['docx']['error']['code'],'MDX_UNSUPPORTED')


if __name__ == "__main__": unittest.main()
