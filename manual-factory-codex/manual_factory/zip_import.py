"""Bounded browser ZIP imports; never execute uploaded project code."""
import hashlib
from pathlib import Path, PurePosixPath
import tempfile
import zlib
import struct
from .errors import FactoryError
from .storage import EXCLUDED, read_archive
from .importers import import_local

MAX_UPLOAD=128*1024**2
MAX_EXPANDED=256*1024**2

def import_zip(stream,storage):
    stream.seek(0);archive_hash=hashlib.file_digest(stream,'sha256').hexdigest();stream.seek(0)
    try:files=read_archive(stream,max_files=20000,max_bytes=MAX_EXPANDED)
    except (zlib.error,struct.error,UnicodeError):raise FactoryError('ARCHIVE_INVALID','Archive is damaged') from None
    files={k:v for k,v in files.items() if '__MACOSX' not in PurePosixPath(k).parts}
    roots=[]
    for key in files:
        if PurePosixPath(key).name=='package.json' and len(PurePosixPath(key).parts)<=2 and not any(p in EXCLUDED for p in PurePosixPath(key).parts):
            parent=PurePosixPath(key).parent
            if any(str(parent/name) in files for name in ('docusaurus.config.js','docusaurus.config.ts','docusaurus.config.mjs','docusaurus.config.cjs')):roots.append(parent)
    if len(roots)!=1:raise FactoryError('ZIP_PROJECT_ROOT','ZIP must contain one Docusaurus project at root or inside one folder')
    root=roots[0];prefix='' if str(root)=='.' else str(root)+'/'
    files={k[len(prefix):]:v for k,v in files.items() if k.startswith(prefix)}
    aliases={k.casefold() for k in files}
    if any(str(parent).casefold() in aliases for k in files for parent in PurePosixPath(k).parents if str(parent)!='.'):
        raise FactoryError('ARCHIVE_INVALID','File and directory paths conflict')
    temporary_root=Path(storage).parent/(Path(storage).name+'-import-tmp');temporary_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temporary_root,prefix='zip-') as temporary:
        source=Path(temporary)/'source';source.mkdir()
        for key,data in files.items():
            path=source/key;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)
        return import_local(source,storage,[source],provenance={'type':'zip','resolved_revision':archive_hash})
