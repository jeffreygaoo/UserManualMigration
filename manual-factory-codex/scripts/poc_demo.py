"""Repeatable synthetic demo with immutable baseline and two output artifacts."""
import argparse
import json
from pathlib import Path
from manual_factory.importers import import_local
from manual_factory.overlay import merge
from manual_factory.exporters import export_batch
from manual_factory.storage import atomic_json, read_snapshot
from tests.support import fixture, png

p = argparse.ArgumentParser()
p.add_argument("--work", type=Path, required=True)
p.add_argument("--node", required=True)
p.add_argument("--node-packages", required=True)
a = p.parse_args()
if a.work.exists(): raise SystemExit("Choose a new demo work directory")
source = fixture(a.work / "synthetic-source")
storage = a.work / "storage"
baseline = import_local(source, storage, [a.work])
_, files = read_snapshot(storage, baseline["id"])
chapter = next(d for d in baseline["documents"] if d["slug"] == "/start")
project = {"name": "Example Project User Manual", "baseline_id": baseline["id"], "remove_modules": ["billing"],
    "variables": {"PLATFORM": "Example Project"}, "operations": [{"op": "OVERRIDE", "doc_id": chapter["id"],
    "content": chapter["body"].replace("standard platform", "{{PLATFORM}} platform")}]}
atomic_json(a.work / "project.json", project)
revision, files = merge(baseline, files, project, {"static/img/screen.png": png("#8ab7a8")})
result = export_batch(storage, baseline, revision, files, ["zip", "docx"], a.node, a.node_packages)
atomic_json(a.work / "demo-result.json", result)
print(json.dumps(result, indent=2))
raise SystemExit(0 if result["state"] == "succeeded" else 1)
