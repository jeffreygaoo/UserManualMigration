import argparse
import json
import sys
from pathlib import Path
from .errors import FactoryError
from .importers import import_local, import_git
from .overlay import merge
from .exporters import export_batch, retry_batch
from .storage import read_snapshot, authorized


def main():
    p = argparse.ArgumentParser(description="Manual Factory Phase 0 CLI")
    p.add_argument("--storage", type=Path, default=Path("storage"))
    sub = p.add_subparsers(dest="command", required=True)
    local = sub.add_parser("import-local")
    local.add_argument("directory", type=Path)
    local.add_argument("--allow-root", action="append", required=True)
    git = sub.add_parser("import-git")
    git.add_argument("url"); git.add_argument("--ref", default="HEAD")
    git.add_argument("--allow-host", action="append", default=[])
    git.add_argument("--git", default="git")
    inspect = sub.add_parser("inspect"); inspect.add_argument("baseline_id")
    export = sub.add_parser("export")
    export.add_argument("project", type=Path)
    export.add_argument("--outputs", nargs="+", choices=["zip", "docx"], default=["zip", "docx"])
    export.add_argument("--node", type=Path); export.add_argument("--node-packages", type=Path)
    retry = sub.add_parser("retry")
    retry.add_argument("job_id")
    retry.add_argument("--outputs", nargs="+", choices=["zip", "docx"])
    retry.add_argument("--node", type=Path); retry.add_argument("--node-packages", type=Path)
    args = p.parse_args()
    try:
        if args.command == "import-local":
            result = import_local(args.directory, args.storage, args.allow_root)
        elif args.command == "import-git":
            result = import_git(args.url, args.ref, args.storage, args.allow_host, args.git)
        elif args.command == "inspect":
            result, _ = read_snapshot(args.storage, args.baseline_id)
        elif args.command == "retry":
            result = retry_batch(args.storage, args.job_id, args.outputs, args.node, args.node_packages)
        else:
            project = json.loads(args.project.read_text(encoding="utf-8"))
            baseline, files = read_snapshot(args.storage, project["baseline_id"])
            assets = {}
            for key, relative in project.get("asset_overrides", {}).items():
                root = args.project.resolve().parent
                from .storage import safe_relative
                path = root / safe_relative(relative)
                authorized(path.parent, [root])
                if path.is_symlink(): raise FactoryError("SYMLINK", "Linked asset rejected")
                if path.stat().st_size > 20 * 1024 * 1024: raise FactoryError("ASSET_LIMIT", "Image exceeds 20 MiB")
                assets[key] = path.read_bytes()
            revision, files = merge(baseline, files, project, assets)
            result = export_batch(args.storage, baseline, revision, files, args.outputs, args.node, args.node_packages)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if result.get("state") in ("failed", "partial_success"): return 2
        return 0
    except (FactoryError, OSError, ValueError, KeyError) as exc:
        result = exc.as_dict() if isinstance(exc, FactoryError) else {"code": "INPUT_INVALID", "message": str(exc)}
        print(json.dumps(result, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
