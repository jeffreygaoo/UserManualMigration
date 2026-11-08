"""Offline cleanup of abandoned staging directories only; history is never expired."""
import argparse
import json
import re
import shutil
import time
from pathlib import Path

from .errors import FactoryError


def staging_candidates(storage, older_days=7, clock=None):
    if older_days < 1:
        raise FactoryError('CLEANUP_AGE', 'Minimum staging age is one day')
    root = Path(storage).absolute()
    if any(p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction()) for p in [root, *root.parents]):
        raise FactoryError('SYMLINK', 'Linked storage paths are not supported')
    root = root.resolve()
    cutoff = (time.time() if clock is None else clock) - older_days * 86400
    candidates = []
    # No revisions, completed exports, baselines or database rows are removed.
    for parent, pattern in ((root/'baseline', r'import-[a-z0-9_]+'),
                            (root/'exports', r'export-[a-z0-9_]+'),
                            (root/'revisions', r'freeze-[a-z0-9_]+'),
                            (root/'work', r'claim-[a-z0-9_]+'),
                            (root.parent/(root.name+'-import-tmp'), r'manual-git-[a-z0-9_]+')):
        if not parent.exists():
            continue
        if parent.is_symlink() or (hasattr(parent, 'is_junction') and parent.is_junction()):
            raise FactoryError('SYMLINK', 'Linked staging parent rejected')
        for item in parent.iterdir():
            if not re.fullmatch(pattern, item.name) or not item.is_dir():
                continue
            descendants = [item, *item.rglob('*')]
            if any(p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction()) for p in descendants):
                continue
            if max(p.stat().st_mtime for p in descendants) >= cutoff:
                continue
            resolved = item.resolve()
            if not resolved.is_relative_to(parent.resolve()):
                raise FactoryError('PATH_ESCAPE', 'Staging directory escaped its parent')
            candidates.append({'path':str(resolved), 'bytes':sum(p.stat().st_size for p in descendants if p.is_file())})
    return candidates


def cleanup(storage, older_days=7, apply=False, offline=False):
    if apply and not offline:
        raise FactoryError('CLEANUP_OFFLINE_REQUIRED', 'Stop API and workers, then explicitly select offline mode')
    candidates = staging_candidates(storage, older_days)
    if apply:
        for item in candidates:
            # Recheck paths/age just before recursive removal; offline mode prevents writers.
            current = {p['path'] for p in staging_candidates(storage, older_days)}
            if item['path'] not in current:
                raise FactoryError('CLEANUP_CHANGED', 'Staging candidates changed; retry the dry run')
            shutil.rmtree(Path(item['path']))
    return {'mode':'applied' if apply else 'dry_run', 'candidates':candidates,
            'bytes':sum(item['bytes'] for item in candidates)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--storage', type=Path, required=True)
    parser.add_argument('--older-days', type=int, default=7)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    try:
        print(json.dumps(cleanup(args.storage, args.older_days, args.apply, args.offline)))
    except FactoryError as exc:
        print(json.dumps(exc.as_dict()))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
