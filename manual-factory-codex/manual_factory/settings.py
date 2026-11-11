"""Server-owned configuration. Clients cannot supply root paths, runtimes or roles."""
import json
import os
from dataclasses import dataclass
from pathlib import Path

from .errors import FactoryError


@dataclass(frozen=True)
class Principal:
    id: str
    role: str


@dataclass(frozen=True)
class Settings:
    storage: Path
    allowed_roots: tuple[Path, ...] = ()
    git_hosts: tuple[str, ...] = ()
    accounts: tuple[tuple[str, Principal], ...] = ()
    node: Path | None = None
    node_packages: Path | None = None
    git: str = "git"
    max_body: int = 16 * 1024 * 1024
    export_timeout_seconds: float = 300
    storage_quota_bytes: int = 10 * 1024**3
    min_free_bytes: int = 256 * 1024**2
    max_pending_jobs: int = 20
    ai_hosts: tuple[str, ...] = ()
    deployment_mode: str = 'development'

    @property
    def source_import_methods(self):
        return {'windows':('local','git'),'server':('zip','git'),'development':('local','zip','git')}[self.deployment_mode]

    def require_import_method(self,method):
        if method not in self.source_import_methods:
            raise FactoryError('IMPORT_METHOD_DISABLED','This import method is not available in this deployment')

    def __post_init__(self):
        object.__setattr__(self, "storage", Path(self.storage).resolve())
        if self.deployment_mode not in ('windows','server','development'):
            raise FactoryError('SERVER_CONFIG','Invalid deployment mode')
        if not .1 <= self.export_timeout_seconds <= 3600 or self.storage_quota_bytes < 1 or self.min_free_bytes < 0 or self.max_pending_jobs < 1:
            raise FactoryError('SERVER_CONFIG', 'Invalid resource limits')
        ids, tokens = set(), set()
        for token, principal in self.accounts:
            if len(token) < 24 or token in tokens or principal.id in ids or principal.role not in ("admin", "editor", "viewer"):
                raise FactoryError("SERVER_CONFIG", "Accounts require unique ids, strong unique tokens and a supported role")
            ids.add(principal.id); tokens.add(token)

    @classmethod
    def from_env(cls):
        from .runtime_config import load_environment
        runtime=load_environment()
        accounts = json.loads(os.environ.get("MF_ACCOUNTS", "[]"))
        return cls(storage=Path(os.environ.get("MF_STORAGE", "storage")),
            deployment_mode=runtime['mode'] if runtime else os.environ.get('MF_DEPLOYMENT_MODE','development'),
            allowed_roots=tuple(Path(p) for p in json.loads(os.environ.get("MF_ALLOWED_ROOTS", "[]"))),
            git_hosts=tuple(json.loads(os.environ.get("MF_GIT_HOSTS", "[]"))),
            ai_hosts=tuple(json.loads(os.environ.get('MF_AI_HOSTS','[]'))),
            accounts=tuple((a["token"], Principal(a["id"], a["role"])) for a in accounts),
            node=Path(os.environ["MF_NODE"]) if os.environ.get("MF_NODE") else None,
            node_packages=Path(os.environ["MF_NODE_PACKAGES"]) if os.environ.get("MF_NODE_PACKAGES") else None,
            git=os.environ.get("MF_GIT", "git"),
            export_timeout_seconds=float(os.environ.get('MF_EXPORT_TIMEOUT_SECONDS','300')),
            storage_quota_bytes=int(os.environ.get('MF_STORAGE_QUOTA_BYTES',str(10*1024**3))),
            min_free_bytes=int(os.environ.get('MF_MIN_FREE_BYTES',str(256*1024**2))),
            max_pending_jobs=int(os.environ.get('MF_MAX_PENDING_JOBS','20')))
