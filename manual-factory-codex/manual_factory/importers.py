import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from .errors import FactoryError
from .parser import parse
from .storage import authorized, canonical, checksums, collect, digest, atomic_json, publish_directory


def import_local(directory, storage, allowed_roots, provenance=None):
    source = authorized(directory, allowed_roots)
    storage = Path(storage).resolve()
    if source == storage or source in storage.parents or storage in source.parents:
        raise FactoryError("STORAGE_OVERLAP", "Storage and source directories must be separate")
    files, excluded = collect(source)
    from .images import inspect_image
    for key,data in files.items():
        if Path(key).suffix.lower() in ('.png','.jpg','.jpeg','.gif','.webp','.bmp','.tif','.tiff'):
            inspect_image(data)
    parsed = parse(files)
    hashes = checksums(files)
    content_hash = digest(canonical(hashes))
    origin = provenance or {"type": "local", "resolved_revision": content_hash}
    identifier = "base_" + digest(canonical({"content": content_hash, "origin": origin, "parser_version": 2}))[:32]
    base = storage / "baseline"
    base.mkdir(parents=True, exist_ok=True)
    target = base / identifier
    manifest = dict(id=identifier, content_hash=content_hash, files=hashes, excluded=excluded,
                    provenance=origin, parser_version=2, **parsed)
    if target.exists():
        from .storage import read_snapshot
        return read_snapshot(storage, identifier)[0]
    with tempfile.TemporaryDirectory(dir=base, prefix="import-") as temporary:
        stage = Path(temporary) / "snapshot"
        stage.mkdir()
        for key, data in files.items():
            path = stage / "source" / key
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        # Re-read source to detect changes during import, including added/deleted files.
        if checksums(collect(source)[0]) != hashes:
            raise FactoryError("SOURCE_CHANGED", "Source changed during import; retry")
        atomic_json(stage / "manifest.json", manifest)
        publish_directory(stage, target)
    return manifest


def import_git(url, ref, storage, allowed_hosts=(), git="git", local_git_roots=(), credential=None, validate_only=False, ca_pem=''):
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        raise FactoryError("GIT_URL_DENIED", "Invalid Git URL") from None
    local = parsed.scheme == "file"
    if local:
        if credential:raise FactoryError('GIT_URL_DENIED','Credentials are only supported for HTTPS repositories')
        if parsed.netloc or parsed.query or parsed.fragment:
            raise FactoryError("GIT_URL_DENIED", "Only local file repositories are supported")
        # Explicit offline test adapter only; disabled by default and not exposed as a remote URL.
        from urllib.request import url2pathname
        repository = authorized(url2pathname(parsed.path), local_git_roots)
        clone_url = str(repository)
    else:
        if parsed.scheme != "https" or parsed.username or parsed.password or parsed.query or parsed.fragment or any(ord(c) < 33 for c in url):
            raise FactoryError("GIT_URL_DENIED", "Use credential-free HTTPS")
        key=(parsed.hostname or '').lower()+(':'+str(port) if port not in (None,443) else '')
        if not parsed.hostname or key not in {h.lower() for h in allowed_hosts}:
            raise FactoryError("GIT_HOST_DENIED", "Git host is not in the administrator allowlist")
        clone_url = url
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/\-]{0,199}", ref) or ".." in ref or "@{" in ref:
        raise FactoryError("GIT_REF_DENIED", "Invalid Git ref")
    env = {**{k:v for k,v in os.environ.items() if not k.upper().startswith('GIT_')}, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1",
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
    # Prevent inherited Git config injection from the environment.
    env = {k: v for k, v in env.items() if not k.startswith(("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_SSH"))}
    common = [git, "-c", "core.hooksPath=" + os.devnull, "-c", "http.followRedirects=false",
              "-c", "credential.helper=", "-c", "core.askPass=", "-c", "http.proxy=",
              "-c", "protocol.allow=never", "-c", "protocol.https.allow=always"]
    if local:
        common += ["-c", "protocol.file.allow=always"]
    if credential:
        import base64
        username,token=credential['username'],credential['token']
        if ':' in username or any(ord(c)<32 or ord(c)==127 for c in username+token):
            raise FactoryError('GIT_CREDENTIAL_INVALID','Invalid Git credentials')
        # Repository-scoped header lives only in this child environment, never argv/config.
        value=base64.b64encode((username+':'+token).encode()).decode()
        env.update(GIT_CONFIG_COUNT='1',GIT_CONFIG_KEY_0='http.'+clone_url+'.extraHeader',GIT_CONFIG_VALUE_0='Authorization: Basic '+value)
    def run(args):
        try:
            return subprocess.run(common + args, env=env, check=True, capture_output=True, timeout=90).stdout.decode().strip()
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            raise FactoryError("GIT_FETCH_FAILED", "Git fetch failed or timed out; credentials and remote stderr are not logged") from None
    storage_path = Path(storage).resolve()
    temp_root = storage_path.parent / (storage_path.name + "-import-tmp")
    temp_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temp_root, prefix="manual-git-") as tmp:
        if ca_pem:
            ca_file=Path(tmp)/'trusted-ca.pem';ca_file.write_text(ca_pem,encoding='ascii')
            env['GIT_SSL_CAINFO']=str(ca_file)
            common += ['-c','http.schannelUseSSLCAInfo=true']
        repo = Path(tmp) / "repo"
        run(["init", str(repo)])
        run(["-C", str(repo), "fetch", "--depth=1", "--no-tags", clone_url, ref])
        commit = run(["-C", str(repo), "rev-parse", "FETCH_HEAD^{commit}"])
        if validate_only:return {'accessible':True,'resolved_revision':commit}
        run(["-C", str(repo), "checkout", "--detach", commit])
        return import_local(repo, storage, [repo], {"type": "git", "resolved_revision": commit})
