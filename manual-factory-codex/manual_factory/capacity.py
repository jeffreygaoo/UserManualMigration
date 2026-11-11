"""Application disk admission with cross-process SQLite reservations, not an OS quota."""
from .timing import timed, stage
import os
import shutil
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from .errors import FactoryError


def tree_bytes(root):
    root=Path(root)
    total=0
    if root.is_symlink() or (hasattr(root,'is_junction') and root.is_junction()):
        raise FactoryError('SYMLINK','Linked storage root rejected')
    for base,dirs,files in os.walk(root,followlinks=False):
        for name in [*dirs,*files]:
            path=Path(base)/name
            if path.is_symlink() or (hasattr(path,'is_junction') and path.is_junction()):
                raise FactoryError('SYMLINK','Linked storage entry rejected')
        for name in files:
            try: total+=(Path(base)/name).stat().st_size
            except FileNotFoundError: pass  # Atomic publication/cleanup can race an inventory.
    return total


class Capacity:
    def __init__(self,settings):
        self.settings=settings
        settings.storage.mkdir(parents=True,exist_ok=True)
        self.path=settings.storage/'capacity.sqlite3'
        if self.path.is_symlink(): raise FactoryError('SYMLINK','Linked capacity database rejected')
        with self.connect() as con:
            con.execute('CREATE TABLE IF NOT EXISTS reservations(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL,expires REAL NOT NULL)')

    @contextmanager
    def connect(self):
        con=sqlite3.connect(self.path,timeout=30)
        try:
            with con: yield con
        finally:
            con.close()

    def usage(self):
        # Git staging is a sibling by design; include it in application accounting.
        storage=self.settings.storage
        return tree_bytes(storage)+tree_bytes(storage.parent/(storage.name+'-import-tmp'))

    @timed('capacity_check')
    def check(self):
        used=self.usage()
        if used>self.settings.storage_quota_bytes:
            raise FactoryError('STORAGE_QUOTA','Application storage quota exceeded')
        if shutil.disk_usage(self.settings.storage).free<self.settings.min_free_bytes:
            raise FactoryError('DISK_SPACE_LOW','Disk free-space reserve reached')
        return used

    def report(self):
        used=self.usage()
        with self.connect() as con:
            reserved=con.execute('SELECT COALESCE(SUM(bytes),0) FROM reservations WHERE expires>?',(time.time(),)).fetchone()[0]
        return {'used_bytes':used,'reserved_bytes':reserved,'quota_bytes':self.settings.storage_quota_bytes,
                'free_bytes':shutil.disk_usage(self.settings.storage).free,'min_free_bytes':self.settings.min_free_bytes}

    @contextmanager
    def reserve(self,size,ttl=900):
        if size<0 or ttl<=0: raise ValueError('Invalid reservation')
        token=uuid.uuid4().hex
        with self.connect() as con:
            con.execute('BEGIN IMMEDIATE')
            con.execute('DELETE FROM reservations WHERE expires<=?',(time.time(),))
            reserved=con.execute('SELECT COALESCE(SUM(bytes),0) FROM reservations').fetchone()[0]
            used=self.check()
            if used+reserved+size>self.settings.storage_quota_bytes:
                raise FactoryError('STORAGE_QUOTA','Insufficient application storage budget')
            if shutil.disk_usage(self.settings.storage).free-reserved-size<self.settings.min_free_bytes:
                raise FactoryError('DISK_SPACE_LOW','Insufficient free disk budget')
            con.execute('INSERT INTO reservations VALUES(?,?,?)',(token,size,time.time()+ttl))
        try:
            yield self
        finally:
            with self.connect() as con: con.execute('DELETE FROM reservations WHERE id=?',(token,))
