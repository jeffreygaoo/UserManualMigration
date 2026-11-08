"""Static real-source POC report; never executes imported repository code."""
import argparse
import collections
from pathlib import Path
from manual_factory.importers import import_local
from manual_factory.overlay import merge
from manual_factory.exporters import export_batch, to_html
from manual_factory.storage import atomic_json, read_snapshot, checksums, collect

p = argparse.ArgumentParser()
p.add_argument("source", type=Path)
p.add_argument("--work", type=Path, required=True)
p.add_argument("--node", required=True)
p.add_argument("--node-packages", required=True)
a = p.parse_args()
baseline = import_local(a.source, a.work / "storage", [a.source])
_, files = read_snapshot(a.work / "storage", baseline["id"])
project = {"name": "Real baseline analysis", "baseline_id": baseline["id"]}
revision, frozen = merge(baseline, files, project)
conversion = []
for doc in revision["documents"]:
    result = to_html(doc["body"], a.node, a.node_packages, Path("manual_factory/markdown.cjs").resolve())
    conversion.append({"doc_id": doc["id"], "file": doc["file"], "diagnostics": result["diagnostics"]})
report = {"baseline_id": baseline["id"], "documents": len(baseline["documents"]), "files": len(files),
          "package": baseline["package"], "components": baseline["components"],
          "source_unchanged": checksums(collect(a.source.resolve())[0]) == baseline["files"],
          "unmodified_export_preserves_bytes": files == frozen,
          "validation": revision["diagnostics"], "conversion": conversion,
          "conversion_counts": dict(collections.Counter(d["code"] for item in conversion for d in item["diagnostics"]))}
# An independent ZIP does not depend on Word's component compatibility.
if not any(d["severity"] == "BLOCKER" for d in revision["diagnostics"]):
    report["zip_result"] = export_batch(a.work / "storage", baseline, revision, frozen, ["zip"])
atomic_json(a.work / "analysis.json", report)
print({k:v for k,v in report.items() if k not in ("conversion","validation","zip_result")})
print("Validation diagnostics:", dict(collections.Counter(d["code"] for d in report["validation"])))
