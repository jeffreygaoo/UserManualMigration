"""Bounded filesystem access and content-addressed immutable source snapshots."""
from .timing import timed, stage
import hashlib
import json
import os
import re
import tempfile
import stat
import zipfile
from pathlib import Path, PurePosixPath

from .errors import FactoryError

EXCLUDED = {".git", "node_modules", "build", ".docusaurus", ".cache", ".github", ".gitlab", "__pycache__"}
SENSITIVE = {".npmrc", ".netrc", ".git-credentials", "id_rsa", "id_ed25519", "credentials.json"}


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_relative(value):
    value = str(value).replace("\\", "/")
    p = PurePosixPath(value)
    parts = value.split("/")
    if (not value or p.is_absolute() or ":" in value
        or any(s in ("", "..", ".") or s.endswith((".", " "))
               or re.search(r'[\x00-\x1f<>"|?*]', s)
               or re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", s)
               for s in parts)):
        raise FactoryError("PATH_ESCAPE", "An ordinary relative path is required")
    return p.as_posix()


def read_archive(path, max_files=20000, max_bytes=512 * 1024 * 1024):
    """Read frozen ZIPs without extraction, with portable names and bounded output.

    Reject aliases even on case-sensitive hosts so archives behave identically on Windows.
    Directory entries are validated but do not become content files.
    """
    try:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > max_files or sum(i.file_size for i in entries) > max_bytes:
                raise FactoryError("SOURCE_LIMIT", "Archive exceeds file count or byte limit")
            result, seen, total = {}, set(), 0
            for entry in entries:
                key = safe_relative(entry.filename[:-1] if entry.is_dir() else entry.filename)
                alias = key.casefold()
                if alias in seen:
                    raise FactoryError("ARCHIVE_INVALID", "Duplicate or ambiguous archive path")
                seen.add(alias)
                mode = entry.external_attr >> 16
                if entry.flag_bits & 1 or stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
                    raise FactoryError("ARCHIVE_INVALID", "Encrypted or special archive entry rejected")
                if entry.is_dir():
                    continue
                with archive.open(entry) as stream:
                    data = stream.read(min(entry.file_size, max_bytes - total) + 1)
                total += len(data)
                if len(data) != entry.file_size or total > max_bytes:
                    raise FactoryError("SOURCE_LIMIT", "Archive data exceeds declared limits")
                result[key] = data
            return result
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, OSError):
        raise FactoryError("ARCHIVE_INVALID", "Archive is damaged or unsupported") from None


def authorized(path, roots):
    original = Path(path).absolute()
    for p in [original, *original.parents]:
        if p.is_symlink() or (hasattr(p, "is_junction") and p.is_junction()):
            raise FactoryError("SYMLINK", "Linked source paths are not supported")
    resolved = original.resolve()
    if not any(resolved.is_relative_to(Path(root).resolve()) for root in roots):
        raise FactoryError("PATH_DENIED", "Source is outside authorized roots")
    if not resolved.is_dir():
        raise FactoryError("SOURCE_MISSING", "Source directory does not exist")
    return resolved


def collect(root, max_files=20000, max_bytes=512 * 1024 * 1024):
    root = Path(root)
    if root.is_symlink() or (hasattr(root, "is_junction") and root.is_junction()):
        raise FactoryError("SYMLINK", "Linked source root rejected")
    result, excluded = {}, []
    total = 0
    for directory, dirs, files in os.walk(root, followlinks=False):
        base = Path(directory)
        for name in list(dirs):
            p = base / name
            if p.is_symlink() or (hasattr(p, "is_junction") and p.is_junction()):
                raise FactoryError("SYMLINK", "Linked directory rejected")
            if name in EXCLUDED:
                excluded.append(p.relative_to(root).as_posix() + "/")
                dirs.remove(name)
        for name in files:
            p = base / name
            if p.is_symlink():
                raise FactoryError("SYMLINK", "Linked file rejected")
            key = safe_relative(p.relative_to(root).as_posix())
            if name in SENSITIVE or name.startswith(".env") or p.suffix.lower() in (".pem", ".key", ".pfx"):
                excluded.append(key)
                continue
            if not stat.S_ISREG(p.stat().st_mode):
                raise FactoryError("SOURCE_INVALID", "Only ordinary source files are supported")
            expected_size = p.stat().st_size
            if expected_size > max_bytes - total or len(result) >= max_files:
                raise FactoryError("SOURCE_LIMIT", "Source exceeds file count or byte limit")
            with p.open("rb") as stream:
                data = stream.read(expected_size + 1)
            if len(data) != expected_size:
                raise FactoryError("SOURCE_CHANGED", "Source file changed during read; retry")
            total += len(data)
            if total > max_bytes:
                raise FactoryError("SOURCE_LIMIT", "Source changed beyond byte limit")
            if re.search(rb"-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}", data):
                raise FactoryError("SECRET_DETECTED", "Potential credential detected; import rejected")
            result[key] = data
    return result, sorted(excluded)


def checksums(files):
    return {key: digest(data) for key, data in sorted(files.items())}


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(canonical(value))
        temp = Path(f.name)
    os.replace(temp, path)


def publish_directory(staging, target):
    if target.exists():
        raise FactoryError("IMMUTABLE_EXISTS", "Destination already exists")
    staging.rename(target)


@timed('image_file_read')
def read_snapshot_file(storage,identifier,resource,expected,max_bytes=20*1024**2):
    """Read one registered resource, retaining path and content integrity checks."""
    if not re.fullmatch(r'base_[0-9a-f]{32}',identifier): raise FactoryError('INVALID_ID','Invalid baseline identifier')
    resource=safe_relative(resource)
    root=(Path(storage)/'baseline'/identifier/'source').absolute()
    target=root/resource
    for path in [target,*target.parents]:
        if path.is_symlink() or (hasattr(path,'is_junction') and path.is_junction()):
            raise FactoryError('SYMLINK','Linked baseline resource rejected')
    if not target.resolve().is_relative_to(root.resolve()) or not target.is_file():
        raise FactoryError('ASSET_CHANGED','Baseline image is missing')
    if not stat.S_ISREG(target.stat().st_mode): raise FactoryError('SOURCE_INVALID','Resource must be an ordinary file')
    with target.open('rb') as stream: data=stream.read(max_bytes+1)
    if len(data)>max_bytes: raise FactoryError('ASSET_LIMIT','Image exceeds byte limit')
    if digest(data)!=expected: raise FactoryError('ASSET_CHANGED','Image checksum mismatch')
    return data


@timed('baseline_read')
def read_snapshot(storage, identifier):
    if not re.fullmatch(r"base_[0-9a-f]{32}", identifier):
        raise FactoryError("INVALID_ID", "Invalid baseline identifier")
    directory = Path(storage) / "baseline" / identifier
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    files, _ = collect(directory / "source")
    if checksums(files) != manifest["files"]:
        raise FactoryError("BASELINE_CHANGED", "Stored baseline checksum mismatch")
    return manifest, files
