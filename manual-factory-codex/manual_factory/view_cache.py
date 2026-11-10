"""Bounded baseline cache for views only. Export and writes still verify bytes."""
import copy
import os
import stat
import threading
from collections import OrderedDict
from pathlib import Path
from .errors import FactoryError
from .retention import safe_directory
from .storage import read_snapshot,EXCLUDED

_lock=threading.RLock()
_entries=OrderedDict()
MAX_BYTES=128*1024*1024

def fingerprint(storage,identifier):
    directory=safe_directory(Path(storage),'baseline/'+identifier)
    result=[]
    def scan(folder,prefix=''):
        with os.scandir(folder) as entries:
            for entry in entries:
                info=entry.stat(follow_symlinks=False)
                if stat.S_ISLNK(info.st_mode) or getattr(info,'st_file_attributes',0)&getattr(stat,'FILE_ATTRIBUTE_REPARSE_POINT',1024):
                    raise FactoryError('SYMLINK','Linked baseline rejected')
                relative=prefix+entry.name
                if stat.S_ISDIR(info.st_mode):
                    if entry.name not in EXCLUDED:scan(entry.path,relative+'/')
                else:
                    if not stat.S_ISREG(info.st_mode):raise FactoryError('SOURCE_INVALID','Only ordinary baseline files are supported')
                    result.append((relative,info.st_size,info.st_mtime_ns,info.st_ctime_ns,info.st_ino))
                    if len(result)>20002:raise FactoryError('SOURCE_LIMIT','Baseline exceeds view cache limits')
    scan(directory)
    return tuple(sorted(result))

def read_view_snapshot(storage,identifier):
    import re
    if not re.fullmatch(r'base_[0-9a-f]{32}',identifier):raise FactoryError('INVALID_ID','Invalid baseline identifier')
    key=(str(Path(storage).resolve()),identifier)
    with _lock:
        stamp=fingerprint(storage,identifier)
        cached=_entries.get(key)
        if cached and cached[0]==stamp:
            _entries.move_to_end(key);return copy.deepcopy(cached[1]),dict(cached[2])
        _entries.pop(key,None)
        manifest,files=read_snapshot(storage,identifier)
        size=sum(map(len,files.values()))
        if size<=MAX_BYTES and fingerprint(storage,identifier)==stamp:
            while _entries and (len(_entries)>=2 or sum(v[3] for v in _entries.values())+size>MAX_BYTES):_entries.popitem(last=False)
            _entries[key]=(stamp,copy.deepcopy(manifest),dict(files),size)
        return manifest,files
