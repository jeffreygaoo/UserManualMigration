"""Shared Git push targets, personal push credentials, preflight checks, and isolated Git push worker."""
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit
from urllib.request import url2pathname

from .ai_credentials import CredentialStore
from .database import audit, decode, identifier, now
from .errors import FactoryError
from .storage import authorized, canonical, read_snapshot, safe_relative

DEFAULT_PUSH_REPOSITORY_URL = "https://gitlab.bitahub.com/gaohaibo/project-heros-portal-docs.git"
DEFAULT_PRESERVE_PATHS = [".gitlab-ci.yml", "helm", "k8s", "deploy", "charts"]
PROTECTED_BRANCH_NAMES = {"main", "master", "develop", "release", "production"}


def _encode(value):
    return canonical(value).decode()


def validate_branch_name(branch):
    name = (branch or "").strip()
    if (
        not name
        or len(name) > 200
        or name in ("HEAD", "@")
        or name.startswith(("/", "-", "."))
        or name.endswith(("/", ".", ".lock"))
        or ".." in name
        or "//" in name
        or "@{" in name
        or re.search(r"[\x00-\x20\x7f~^:?*\[\\]", name)
    ):
        raise FactoryError("GIT_BRANCH_INVALID", "分支名不合法，请使用字母、数字、/、-、_、. 组合且不能包含空格或特殊字符")
    for part in name.split("/"):
        if not part or part.startswith(".") or part.endswith(".lock"):
            raise FactoryError("GIT_BRANCH_INVALID", "分支名不合法，请检查各层级命名")
    return name


def normalize_preserve_paths(paths):
    if paths is None:
        return list(DEFAULT_PRESERVE_PATHS)
    result = []
    seen = set()
    for raw in paths:
        item = (raw or "").strip().strip("/")
        if not item:
            continue
        cleaned = safe_relative(item)
        if cleaned == ".git" or cleaned.startswith(".git/"):
            continue
        if cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return result


def _is_preserved(rel_posix, preserve_paths):
    if rel_posix == ".git" or rel_posix.startswith(".git/"):
        return True
    for prefix in preserve_paths:
        if rel_posix == prefix or rel_posix.startswith(prefix + "/"):
            return True
    return False


def _validate_credential_chars(username, token):
    if not username or ":" in username or any(ord(c) < 32 or ord(c) == 127 for c in username + token):
        raise FactoryError("GIT_CREDENTIAL_INVALID", "Git 认证信息包含非法字符")


def _build_git_command_and_env(git_bin, clone_url, local, credential=None, ca_file=None):
    env = {
        **{k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")},
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_LFS_SKIP_SMUDGE": "1",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
    }
    env = {
        k: v
        for k, v in env.items()
        if not k.startswith(("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_SSH"))
    }
    common = [
        git_bin,
        "-c", "core.hooksPath=" + os.devnull,
        "-c", "http.followRedirects=false",
        "-c", "credential.helper=",
        "-c", "core.askPass=",
        "-c", "http.proxy=",
        "-c", "protocol.allow=never",
        "-c", "protocol.https.allow=always",
    ]
    if local:
        common += ["-c", "protocol.file.allow=always"]
    if credential:
        username, token = credential["username"], credential["token"]
        _validate_credential_chars(username, token)
        value = base64.b64encode((username + ":" + token).encode("utf-8")).decode("ascii")
        env.update(
            GIT_CONFIG_COUNT="1",
            GIT_CONFIG_KEY_0="http." + clone_url + ".extraHeader",
            GIT_CONFIG_VALUE_0="Authorization: Basic " + value,
        )
    if ca_file:
        env["GIT_SSL_CAINFO"] = str(ca_file)
        common += ["-c", "http.schannelUseSSLCAInfo=true"]
    return common, env


def _classify_git_error(stderr_text, timeout=False):
    if timeout:
        return FactoryError("GIT_PUSH_TIMEOUT", "连接或推送远程仓库超时，请检查网络或稍后重试")
    low = (stderr_text or "").lower()
    if any(k in low for k in ("authentication failed", "could not read username", "invalid username or password", "http basic: access denied", "401")):
        return FactoryError("GIT_AUTH_FAILED", "Git 认证失败，请检查访问令牌是否有效或已过期")
    if any(k in low for k in ("permission denied", "403", "protected branch", "not allowed to push", "pre-receive hook declined", "you are not allowed")):
        return FactoryError("GIT_PUSH_FORBIDDEN", "当前凭证没有该仓库或目标分支的推送权限（可能为受保护分支）")
    if any(k in low for k in ("non-fast-forward", "fetch first", "failed to push some refs", "[rejected]")):
        return FactoryError("GIT_PUSH_CONFLICT", "远端分支存在更新提交，发生冲突，请切换新分支名或重试")
    return FactoryError("GIT_PUSH_FAILED", "Git 操作失败，请检查仓库地址、网络连接或服务端证书配置")


def _parse_ls_remote(stdout_text, branch):
    default_branch = None
    remote_sha = None
    has_any_heads = False
    for line in stdout_text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("ref: refs/heads/"):
            parts = line.split("\t")
            if len(parts) >= 2 and parts[1].strip() == "HEAD":
                default_branch = parts[0][len("ref: refs/heads/"):].strip()
            continue
        parts = line.split("\t")
        if len(parts) == 2:
            sha, ref = parts[0].strip(), parts[1].strip()
            if ref.startswith("refs/heads/"):
                has_any_heads = True
                if ref == f"refs/heads/{branch}":
                    remote_sha = sha
    return default_branch, remote_sha, has_any_heads


class GitPushManager:
    def __init__(self, service, local_git_roots=()):
        self.service = service
        self.db = service.db
        self.local_git_roots = tuple(local_git_roots)
        self.target_vault = CredentialStore(service.settings.storage / "git-push-credentials", namespace="git-push-target")
        self.personal_vault = CredentialStore(service.settings.storage / "git-push-credentials", namespace="git-push-personal")

    def _resolve_repo(self, url, include_disabled=False):
        url = (url or "").strip()
        try:
            parsed = urlsplit(url)
        except ValueError:
            raise FactoryError("GIT_URL_DENIED", "仓库地址格式无效") from None
        if parsed.scheme == "file":
            if parsed.netloc or parsed.query or parsed.fragment:
                raise FactoryError("GIT_URL_DENIED", "仅支持本地裸仓库测试路径")
            if not self.local_git_roots:
                raise FactoryError("GIT_URL_DENIED", "请使用无凭证的 HTTPS 仓库地址")
            repository = authorized(url2pathname(parsed.path), self.local_git_roots)
            return dict(local=True, clone_url=str(repository), url=url, ca_pem="")
        server = self.service.git_servers.resolve(url, include_disabled=include_disabled)
        return dict(local=False, clone_url=url, url=url, ca_pem=server.get("ca_pem", ""))

    def _serialize_target(self, row):
        cred = self.target_vault.read(row["id"])
        return {
            "id": row["id"],
            "name": row["name"],
            "repository_url": row["repository_url"],
            "username": row["username"],
            "token_configured": bool(cred and cred.get("token")),
            "default_branch_prefix": row["default_branch_prefix"],
            "preserve_paths": json.loads(row["preserve_paths"]),
            "is_default": bool(row["is_default"]),
            "enabled": bool(row["enabled"]),
            "version": row["version"],
            "created_by": row["created_by"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    # --- Admin CRUD for shared push targets ---

    def list_admin_targets(self, actor):
        self.service.require_role(actor, "admin")
        with self.db.read(snapshot=True) as con:
            rows = con.execute("SELECT * FROM git_push_targets ORDER BY is_default DESC, updated_at DESC").fetchall()
        return {
            "default_repository_url": DEFAULT_PUSH_REPOSITORY_URL,
            "default_preserve_paths": list(DEFAULT_PRESERVE_PATHS),
            "persistent_vault": self.target_vault.persistent,
            "targets": [self._serialize_target(r) for r in rows],
        }

    def list_targets(self, actor):
        self.service.require_role(actor, "admin", "editor")
        with self.db.read(snapshot=True) as con:
            rows = con.execute(
                "SELECT * FROM git_push_targets WHERE enabled=1 ORDER BY is_default DESC, updated_at DESC"
            ).fetchall()
        return {
            "default_repository_url": DEFAULT_PUSH_REPOSITORY_URL,
            "default_preserve_paths": list(DEFAULT_PRESERVE_PATHS),
            "targets": [self._serialize_target(r) for r in rows],
        }

    def save_target(self, actor, values, target_id=None):
        self.service.require_role(actor, "admin")
        from .service import check_secret
        check_secret([values["name"], values["repository_url"], values.get("default_branch_prefix", "")])
        repo = self._resolve_repo(values["repository_url"])
        preserve_paths = normalize_preserve_paths(values.get("preserve_paths"))
        username = (values.get("username") or "oauth2").strip()
        token = values.get("token") or ""
        if token:
            _validate_credential_chars(username, token)
        else:
            _validate_credential_chars(username, "placeholder")
        branch_prefix = (values.get("default_branch_prefix") or "").strip()
        if branch_prefix and re.search(r"[\x00-\x20\x7f~^:?*\[\\]", branch_prefix):
            raise FactoryError("GIT_BRANCH_INVALID", "默认分支前缀包含非法字符")
        with self.db.transaction() as con:
            if target_id:
                existing = con.execute("SELECT * FROM git_push_targets WHERE id=?", (target_id,)).fetchone()
                if not existing:
                    raise FactoryError("GIT_TARGET_NOT_FOUND", "共享推送仓库不存在")
                if existing["version"] != values.get("expected_version", 0):
                    raise FactoryError("REVISION_CONFLICT", "共享推送仓库配置已更新，请刷新后重试")
                conflict = con.execute("SELECT 1 FROM git_push_targets WHERE name=? AND id!=?", (values["name"], target_id)).fetchone()
                if conflict:
                    raise FactoryError("INPUT_INVALID", "已存在同名的共享推送仓库")
                if values.get("is_default"):
                    con.execute("UPDATE git_push_targets SET is_default=0 WHERE id!=?", (target_id,))
                con.execute(
                    """UPDATE git_push_targets
                       SET name=?, repository_url=?, username=?, default_branch_prefix=?,
                           preserve_paths=?, is_default=?, enabled=?, version=version+1, updated_at=?
                       WHERE id=?""",
                    (
                        values["name"],
                        repo["url"],
                        username,
                        branch_prefix,
                        _encode(preserve_paths),
                        int(bool(values.get("is_default"))),
                        int(bool(values.get("enabled", True))),
                        now(),
                        target_id,
                    ),
                )
                tid = target_id
            else:
                conflict = con.execute("SELECT 1 FROM git_push_targets WHERE name=?", (values["name"],)).fetchone()
                if conflict:
                    raise FactoryError("INPUT_INVALID", "已存在同名的共享推送仓库")
                if not repo["local"] and not token:
                    raise FactoryError("GIT_CREDENTIAL_INVALID", "新建共享推送仓库必须提供访问令牌")
                tid = identifier("gpt")
                if values.get("is_default"):
                    con.execute("UPDATE git_push_targets SET is_default=0")
                ts = now()
                con.execute(
                    """INSERT INTO git_push_targets
                       (id,name,repository_url,username,default_branch_prefix,preserve_paths,is_default,enabled,version,created_by,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,1,?,?,?)""",
                    (
                        tid,
                        values["name"],
                        repo["url"],
                        username,
                        branch_prefix,
                        _encode(preserve_paths),
                        int(bool(values.get("is_default"))),
                        int(bool(values.get("enabled", True))),
                        actor.id,
                        ts,
                        ts,
                    ),
                )
            audit(con, actor.id, None, "git_push_target.save", tid)
            row = con.execute("SELECT * FROM git_push_targets WHERE id=?", (tid,)).fetchone()
        if token:
            self.target_vault.write(tid, {"username": username, "token": token})
        elif target_id:
            existing_cred = self.target_vault.read(tid)
            if existing_cred and existing_cred.get("username") != username:
                self.target_vault.write(tid, {"username": username, "token": existing_cred["token"]})
        return self._serialize_target(row)

    def delete_target(self, actor, target_id, expected_version, confirmation):
        self.service.require_role(actor, "admin")
        with self.db.transaction() as con:
            row = con.execute("SELECT id, name, version FROM git_push_targets WHERE id=?", (target_id,)).fetchone()
            if not row:
                raise FactoryError("GIT_TARGET_NOT_FOUND", "共享推送仓库不存在")
            if row["version"] != expected_version:
                raise FactoryError("REVISION_CONFLICT", "共享推送仓库配置已更新，请刷新后重试")
            active = con.execute(
                "SELECT COUNT(*) FROM git_push_jobs WHERE target_id=? AND state IN ('queued','running')",
                (target_id,),
            ).fetchone()[0]
            if active:
                raise FactoryError("JOB_BUSY", "该共享推送仓库仍有排队或运行中的推送任务，请等待完成后再删除")
            if (confirmation or "").strip() != row["name"]:
                raise FactoryError("DELETE_CONFIRMATION", f"请完整输入共享推送仓库名称「{row['name']}」以确认删除")
            con.execute("DELETE FROM git_push_targets WHERE id=?", (target_id,))
            audit(con, actor.id, None, "git_push_target.delete", target_id)
        self.target_vault.write(target_id, None)
        return {"deleted": True, "id": target_id}

    def test_target(self, actor, target_id):
        self.service.require_role(actor, "admin")
        with self.db.read(snapshot=True) as con:
            row = con.execute("SELECT * FROM git_push_targets WHERE id=?", (target_id,)).fetchone()
        if not row:
            raise FactoryError("GIT_TARGET_NOT_FOUND", "共享推送仓库不存在")
        repo = self._resolve_repo(row["repository_url"], include_disabled=True)
        cred = None if repo["local"] else self.target_vault.read(target_id)
        if not repo["local"] and (not cred or not cred.get("token")):
            raise FactoryError("GIT_AUTH_FAILED", "该共享推送仓库尚未配置访问令牌")
        default_branch, _, _ = self._ls_remote(repo, cred, "HEAD")
        return {"accessible": True, "default_branch": default_branch, "repository_url": row["repository_url"]}

    # --- Personal push credentials (admin + editor) ---

    def _personal_key(self, actor, url, include_disabled=False):
        self.service.require_role(actor, "admin", "editor")
        repo = self._resolve_repo(url, include_disabled=include_disabled)
        return actor.id + ":" + hashlib.sha256(repo["url"].encode("utf-8")).hexdigest()

    def personal_credential_status(self, actor, url):
        key = self._personal_key(actor, url, include_disabled=True)
        value = self.personal_vault.read(key)
        return {
            "configured": bool(value and value.get("token")),
            "username": value["username"] if value else "",
            "persistent": self.personal_vault.persistent,
        }

    def save_personal_credential(self, actor, url, username, token):
        key = self._personal_key(actor, url)
        _validate_credential_chars(username, token)
        self.personal_vault.write(key, {"username": username, "token": token})
        return self.personal_credential_status(actor, url)

    def clear_personal_credential(self, actor, url):
        key = self._personal_key(actor, url, include_disabled=True)
        self.personal_vault.write(key, None)
        return self.personal_credential_status(actor, url)

    # --- Preflight & Job submission ---

    def _resolve_push_context(self, actor, baseline_id, target_id, repository_url):
        with self.db.read(snapshot=True) as con:
            brow = con.execute(
                """SELECT b.id, s.kind, s.reference
                   FROM baselines b JOIN sources s ON s.id=b.source_id
                   WHERE b.id=? AND NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id)""",
                (baseline_id,),
            ).fetchone()
            if not brow:
                raise FactoryError("NOT_FOUND", "标准手册源不存在或已删除")
            target_row = None
            if target_id:
                target_row = con.execute(
                    "SELECT * FROM git_push_targets WHERE id=? AND enabled=1", (target_id,)
                ).fetchone()
                if not target_row:
                    raise FactoryError("GIT_TARGET_NOT_FOUND", "所选共享推送仓库不存在或已停用")
        source_ref = json.loads(brow["reference"]) if brow["reference"] else {}
        origin_repo_url = (source_ref.get("repository_url") or "").strip().rstrip("/").removesuffix(".git").lower()

        if target_row:
            repo_url = target_row["repository_url"]
            repo = self._resolve_repo(repo_url)
            cred = None if repo["local"] else self.target_vault.read(target_row["id"])
            credential_mode = "shared"
            target_name = target_row["name"]
            default_preserve = json.loads(target_row["preserve_paths"])
        else:
            repo_url = (repository_url or "").strip()
            if not repo_url:
                raise FactoryError("INPUT_INVALID", "请选择共享推送仓库或填写目标仓库地址")
            repo = self._resolve_repo(repo_url)
            key = actor.id + ":" + hashlib.sha256(repo["url"].encode("utf-8")).hexdigest()
            cred = None if repo["local"] else self.personal_vault.read(key)
            credential_mode = "personal"
            target_name = ""
            default_preserve = list(DEFAULT_PRESERVE_PATHS)

        norm_target = repo["url"].strip().rstrip("/").removesuffix(".git").lower()
        same_as_origin = bool(origin_repo_url and origin_repo_url == norm_target)
        credential_ready = bool(repo["local"] or (cred and cred.get("token")))
        return {
            "repo": repo,
            "credential": cred,
            "credential_mode": credential_mode,
            "credential_ready": credential_ready,
            "target_id": target_row["id"] if target_row else None,
            "target_version": target_row["version"] if target_row else None,
            "target_name": target_name,
            "same_as_origin_source": same_as_origin,
            "preserve_paths": default_preserve,
        }

    def _temporary_root(self):
        # Packaged services can write the mounted data directory, not its parent.
        temp_root = Path(self.service.settings.storage).resolve() / "git-push-work"
        temp_root.mkdir(parents=True, exist_ok=True)
        return temp_root

    def _ls_remote(self, repo, credential, branch):
        temp_root = self._temporary_root()
        with tempfile.TemporaryDirectory(dir=temp_root, prefix="lsremote-") as tmp:
            ca_file = None
            if repo.get("ca_pem"):
                ca_file = Path(tmp) / "trusted-ca.pem"
                ca_file.write_text(repo["ca_pem"], encoding="ascii")
            common, env = _build_git_command_and_env(
                self.service.settings.git, repo["clone_url"], repo["local"], credential, ca_file
            )
            try:
                proc = subprocess.run(
                    common + ["ls-remote", "--symref", repo["clone_url"], "HEAD", "refs/heads/*"],
                    env=env,
                    check=True,
                    capture_output=True,
                    timeout=15,
                )
            except subprocess.TimeoutExpired:
                raise _classify_git_error("", timeout=True) from None
            except subprocess.CalledProcessError as exc:
                stderr = exc.stderr.decode("utf-8", errors="replace") if exc.stderr else ""
                raise _classify_git_error(stderr) from None
        return _parse_ls_remote(proc.stdout.decode("utf-8", errors="replace"), branch)

    def preflight(self, actor, baseline_id, values):
        self.service.require_role(actor, "admin", "editor")
        branch = validate_branch_name(values["branch"])
        ctx = self._resolve_push_context(actor, baseline_id, values.get("target_id"), values.get("repository_url"))
        if not ctx["credential_ready"]:
            raise FactoryError("GIT_AUTH_FAILED", "尚未配置该仓库的推送凭证，请先配置访问令牌或选择共享推送仓库")
        default_branch, remote_sha, _ = self._ls_remote(ctx["repo"], ctx["credential"], branch)
        is_protected = branch.lower() in PROTECTED_BRANCH_NAMES or (default_branch is not None and branch == default_branch)
        requires_branch_confirmation = bool(is_protected or ctx["same_as_origin_source"])
        return {
            "repository_url": ctx["repo"]["url"],
            "target_id": ctx["target_id"],
            "target_version": ctx["target_version"],
            "target_name": ctx["target_name"],
            "credential_mode": ctx["credential_mode"],
            "credential_ready": ctx["credential_ready"],
            "branch": branch,
            "branch_exists": remote_sha is not None,
            "remote_sha": remote_sha,
            "default_branch": default_branch,
            "is_protected_name": is_protected,
            "same_as_origin_source": ctx["same_as_origin_source"],
            "requires_branch_confirmation": requires_branch_confirmation,
            "preserve_paths": ctx["preserve_paths"],
        }

    def create_job(self, actor, baseline_id, values):
        self.service.require_role(actor, "admin", "editor")
        from .service import check_secret
        commit_message = (values.get("commit_message") or "").strip()
        if commit_message:
            check_secret(commit_message)
        check = self.preflight(actor, baseline_id, values)
        branch = check["branch"]
        if check["branch_exists"] and not values.get("allow_existing_branch"):
            raise FactoryError("GIT_PUSH_CONFIRMATION_REQUIRED", f"远端已存在分支 {branch}，请确认在已有分支追加提交后再推送")
        if check["requires_branch_confirmation"] and (values.get("confirm_branch_name") or "").strip() != branch:
            raise FactoryError("GIT_PUSH_CONFIRMATION_REQUIRED", f"目标为受保护分支或源仓库，请手动输入分支名 {branch} 完成二次确认")
        preserve_paths = normalize_preserve_paths(values.get("preserve_paths") if values.get("preserve_paths") is not None else check["preserve_paths"])
        if not commit_message:
            commit_message = f"docs: publish manual baseline {baseline_id}"
        job_id = identifier("gpush")
        ts = now()
        with self.db.transaction() as con:
            con.execute(
                """INSERT INTO git_push_jobs
                   (id,baseline_id,target_id,target_version,repository_url,credential_mode,branch,commit_message,preserve_paths,
                    expected_remote_sha,allow_existing_branch,confirmed_branch_name,state,created_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'queued',?,?)""",
                (
                    job_id,
                    baseline_id,
                    check["target_id"],
                    check["target_version"],
                    check["repository_url"],
                    check["credential_mode"],
                    branch,
                    commit_message,
                    _encode(preserve_paths),
                    check["remote_sha"],
                    int(bool(values.get("allow_existing_branch"))),
                    (values.get("confirm_branch_name") or "").strip(),
                    actor.id,
                    ts,
                ),
            )
            audit(con, actor.id, None, "baseline.git_push.enqueue", job_id)
            row = con.execute("SELECT * FROM git_push_jobs WHERE id=?", (job_id,)).fetchone()
        return self._serialize_job(row)

    def _serialize_job(self, row, username=None):
        item = decode(row, "preserve_paths", "error")
        item.pop("claim", None)
        item.pop("lease_until", None)
        if username is not None:
            item["creator_name"] = username
        return item

    def list_jobs(self, actor, baseline_id):
        self.service.require_role(actor, "admin", "editor")
        with self.db.read(snapshot=True) as con:
            rows = con.execute(
                """SELECT j.*, u.username AS creator_name
                   FROM git_push_jobs j LEFT JOIN users u ON u.id=j.created_by
                   WHERE j.baseline_id=? ORDER BY j.created_at DESC LIMIT 50""",
                (baseline_id,),
            ).fetchall()
        return [self._serialize_job(r, r["creator_name"] or r["created_by"]) for r in rows]

    def get_job(self, actor, job_id):
        self.service.require_role(actor, "admin", "editor")
        with self.db.read(snapshot=True) as con:
            row = con.execute(
                """SELECT j.*, u.username AS creator_name
                   FROM git_push_jobs j LEFT JOIN users u ON u.id=j.created_by
                   WHERE j.id=?""",
                (job_id,),
            ).fetchone()
        if not row:
            raise FactoryError("NOT_FOUND", "推送任务不存在")
        return self._serialize_job(row, row["creator_name"] or row["created_by"])

    # --- Worker execution ---

    def claim(self, lease_seconds=120):
        if os.environ.get("MF_COMPAT_READONLY") == "1":
            return None
        if (Path(self.service.settings.storage) / ".maintenance").exists():
            return None
        with self.db.transaction() as con:
            con.execute(
                "UPDATE git_push_jobs SET state='queued',claim=NULL,lease_until=NULL WHERE state='running' AND lease_until<?",
                (time.time(),),
            )
            row = con.execute(
                "SELECT * FROM git_push_jobs WHERE state='queued' ORDER BY created_at,id LIMIT 1"
            ).fetchone()
            if not row:
                return None
            token = identifier("claim")
            con.execute(
                "UPDATE git_push_jobs SET state='running',claim=?,lease_until=?,started_at=? WHERE id=?",
                (token, time.time() + lease_seconds, now(), row["id"]),
            )
            return {**decode(row, "preserve_paths"), "claim": token}

    def _heartbeat(self, job, lease_seconds, stop):
        interval = max(0.1, lease_seconds / 3)
        while not stop.wait(interval):
            try:
                with self.db.transaction() as con:
                    changed = con.execute(
                        "UPDATE git_push_jobs SET lease_until=? WHERE id=? AND claim=? AND state='running'",
                        (time.time() + lease_seconds, job["id"], job["claim"]),
                    ).rowcount
                if not changed:
                    return
            except Exception:
                return

    def _assert_lease(self, job):
        with self.db.read() as con:
            row = con.execute("SELECT state, claim FROM git_push_jobs WHERE id=?", (job["id"],)).fetchone()
        if not row or row["state"] != "running" or row["claim"] != job["claim"]:
            raise FactoryError("JOB_LEASE_LOST", "推送任务租约已失效，已中止重复执行")

    def run_once(self, lease_seconds=120):
        job = self.claim(lease_seconds=lease_seconds)
        if job is None:
            return None
        stop = threading.Event()
        thread = threading.Thread(target=self._heartbeat, args=(job, lease_seconds, stop), daemon=True)
        thread.start()
        try:
            result = self._execute(job)
            with self.db.transaction() as con:
                changed = con.execute(
                    """UPDATE git_push_jobs
                       SET state='succeeded', commit_sha=?, changed_files=?, finished_at=?, lease_until=NULL, error=NULL
                       WHERE id=? AND claim=? AND state='running'""",
                    (result["commit_sha"], result["changed_files"], now(), job["id"], job["claim"]),
                ).rowcount
                if changed:
                    audit(con, job["created_by"], None, "baseline.git_push.finish", f"{job['id']}:{result['commit_sha'] or 'noop'}")
        except Exception as exc:
            error = exc.as_dict() if isinstance(exc, FactoryError) else {"code": "GIT_PUSH_FAILED", "message": "推送任务执行失败"}
            with self.db.transaction() as con:
                changed = con.execute(
                    """UPDATE git_push_jobs
                       SET state='failed', error=?, finished_at=?, lease_until=NULL
                       WHERE id=? AND claim=? AND state='running'""",
                    (_encode(error), now(), job["id"], job["claim"]),
                ).rowcount
                if changed:
                    audit(con, job["created_by"], None, "baseline.git_push.failed", f"{job['id']}:{error['code']}")
        finally:
            stop.set()
            thread.join(timeout=2)
        return job["id"]

    def _execute(self, job):
        self._assert_lease(job)
        branch = validate_branch_name(job["branch"])
        preserve_paths = normalize_preserve_paths(job["preserve_paths"])

        with self.db.read(snapshot=True) as con:
            brow = con.execute(
                "SELECT id FROM baselines b WHERE id=? AND NOT EXISTS(SELECT 1 FROM source_deletions d WHERE d.baseline_id=b.id)",
                (job["baseline_id"],),
            ).fetchone()
            if not brow:
                raise FactoryError("NOT_FOUND", "标准手册源已删除，推送已中止")
            target_row = None
            if job["credential_mode"] == "shared":
                if not job.get("target_id"):
                    raise FactoryError("GIT_TARGET_NOT_FOUND", "共享推送仓库配置缺失")
                target_row = con.execute("SELECT * FROM git_push_targets WHERE id=?", (job["target_id"],)).fetchone()
                if not target_row or not target_row["enabled"]:
                    raise FactoryError("GIT_TARGET_NOT_FOUND", "共享推送仓库已停用或删除，推送已中止")
                if job.get("target_version") is not None and target_row["version"] != job["target_version"]:
                    raise FactoryError("GIT_TARGET_CHANGED", "共享推送仓库配置在排队期间已变更，请重新检查并提交推送")
                if target_row["repository_url"] != job["repository_url"]:
                    raise FactoryError("GIT_TARGET_CHANGED", "共享推送仓库地址已变更，请重新检查并提交推送")
            urow = con.execute("SELECT username FROM users WHERE id=?", (job["created_by"],)).fetchone()

        repo = self._resolve_repo(job["repository_url"])
        if repo["local"]:
            credential = None
        elif job["credential_mode"] == "shared":
            credential = self.target_vault.read(job["target_id"])
            if not credential or not credential.get("token"):
                raise FactoryError("GIT_AUTH_FAILED", "共享推送仓库凭证缺失或已被清除")
        else:
            key = job["created_by"] + ":" + hashlib.sha256(repo["url"].encode("utf-8")).hexdigest()
            credential = self.personal_vault.read(key)
            if not credential or not credential.get("token"):
                raise FactoryError("GIT_AUTH_FAILED", "个人推送凭证缺失或已被清除")

        actor_name = urow["username"] if urow else job["created_by"]
        _, files = read_snapshot(self.service.settings.storage, job["baseline_id"])

        temp_root = self._temporary_root()

        with tempfile.TemporaryDirectory(dir=temp_root, prefix="push-") as tmp:
            ca_file = None
            if repo.get("ca_pem"):
                ca_file = Path(tmp) / "trusted-ca.pem"
                ca_file.write_text(repo["ca_pem"], encoding="ascii")
            common, env = _build_git_command_and_env(
                self.service.settings.git, repo["clone_url"], repo["local"], credential, ca_file
            )

            def run_git(args, cwd=None, timeout=120):
                try:
                    proc = subprocess.run(
                        common + args,
                        cwd=str(cwd) if cwd else None,
                        env=env,
                        check=True,
                        capture_output=True,
                        timeout=timeout,
                    )
                    return proc.stdout.decode("utf-8", errors="replace").strip()
                except subprocess.TimeoutExpired:
                    raise _classify_git_error("", timeout=True) from None
                except subprocess.CalledProcessError as exc:
                    stderr = exc.stderr.decode("utf-8", errors="replace") if exc.stderr else ""
                    raise _classify_git_error(stderr) from None

            ls_out = run_git(["ls-remote", "--symref", repo["clone_url"], "HEAD", "refs/heads/*"], timeout=30)
            default_branch, remote_sha, has_any_heads = _parse_ls_remote(ls_out, branch)

            # Re-validate remote branch state against what the user confirmed at enqueue time.
            expected_sha = job.get("expected_remote_sha")
            allow_existing = bool(job.get("allow_existing_branch"))
            confirmed_branch = (job.get("confirmed_branch_name") or "").strip()
            if expected_sha is None and remote_sha is not None and not allow_existing:
                raise FactoryError("GIT_PUSH_CONFLICT", f"排队期间远端已出现同名分支 {branch}（{remote_sha[:10]}），请重新检查并确认后再推送")
            if expected_sha is not None and remote_sha != expected_sha:
                raise FactoryError("GIT_PUSH_CONFLICT", f"排队期间远端分支 {branch} 已发生变更，请重新检查并确认后再推送")
            is_protected_now = branch.lower() in PROTECTED_BRANCH_NAMES or (default_branch is not None and branch == default_branch)
            if is_protected_now and confirmed_branch != branch:
                raise FactoryError("GIT_PUSH_CONFIRMATION_REQUIRED", f"排队期间目标分支 {branch} 变为受保护/默认分支，请重新确认后再推送")

            self._assert_lease(job)
            work_dir = Path(tmp) / "repo"

            if remote_sha is not None:
                run_git(["clone", "--depth=1", "--single-branch", "--branch", branch, repo["clone_url"], str(work_dir)])
            elif has_any_heads and default_branch:
                run_git(["clone", "--depth=1", "--single-branch", "--branch", default_branch, repo["clone_url"], str(work_dir)])
                run_git(["checkout", "-b", branch], cwd=work_dir)
            else:
                work_dir.mkdir(parents=True, exist_ok=True)
                run_git(["init"], cwd=work_dir)
                run_git(["remote", "add", "origin", repo["clone_url"]], cwd=work_dir)
                run_git(["checkout", "-b", branch], cwd=work_dir)

            # Collect existing preserved files so we never overwrite or delete them.
            existing_preserved = set()
            for root_dir, dirnames, filenames in os.walk(work_dir, topdown=True):
                rel_dir = Path(root_dir).relative_to(work_dir).as_posix()
                if rel_dir == ".":
                    rel_dir = ""
                dirnames[:] = [d for d in dirnames if d != ".git"]
                for fname in filenames:
                    rel_file = f"{rel_dir}/{fname}" if rel_dir else fname
                    if _is_preserved(rel_file, preserve_paths):
                        existing_preserved.add(rel_file)
                    else:
                        (Path(root_dir) / fname).unlink()

            # Remove empty non-preserved directories bottom-up.
            for root_dir, dirnames, filenames in os.walk(work_dir, topdown=False):
                current = Path(root_dir)
                if current == work_dir:
                    continue
                rel_dir = current.relative_to(work_dir).as_posix()
                if rel_dir == ".git" or rel_dir.startswith(".git/"):
                    continue
                if _is_preserved(rel_dir, preserve_paths):
                    continue
                try:
                    if not any(current.iterdir()):
                        current.rmdir()
                except OSError:
                    pass

            # Write baseline files (respecting existing preserved ops files).
            for rel_key, data in files.items():
                cleaned = safe_relative(rel_key)
                if cleaned == ".git" or cleaned.startswith(".git/"):
                    continue
                if cleaned in existing_preserved or _is_preserved(cleaned, preserve_paths) and (work_dir / cleaned).exists():
                    continue
                dest = work_dir / cleaned
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)

            run_git(["add", "-A"], cwd=work_dir)
            status = run_git(["status", "--porcelain"], cwd=work_dir)
            if not status:
                head_sha = remote_sha
                if not head_sha:
                    try:
                        head_sha = run_git(["rev-parse", "HEAD"], cwd=work_dir)
                    except FactoryError:
                        head_sha = None
                return {"commit_sha": head_sha, "changed_files": 0}

            changed_count = len([line for line in status.splitlines() if line.strip()])
            safe_actor = re.sub(r"[\r\n<>]", "", actor_name)[:64] or "user"
            run_git(
                [
                    "-c", f"user.name=Yice ({safe_actor})",
                    "-c", "user.email=yice-bot@local",
                    "commit", "-m", job["commit_message"],
                ],
                cwd=work_dir,
            )
            commit_sha = run_git(["rev-parse", "HEAD"], cwd=work_dir)
            self._assert_lease(job)
            run_git(["push", "origin", f"HEAD:refs/heads/{branch}"], cwd=work_dir, timeout=120)
            return {"commit_sha": commit_sha, "changed_files": changed_count}
