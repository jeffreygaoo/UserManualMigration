"""Cross-process authenticated credential storage; master key is external."""
import json
from contextlib import closing
import os
import sqlite3
from pathlib import Path
from cryptography.fernet import Fernet,InvalidToken
from .errors import FactoryError
from .retention import safe_directory

def create_key(path):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    with os.fdopen(os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'wb') as output:output.write(Fernet.generate_key())

class EncryptedSecrets:
    def __init__(self,storage,namespace,key_file):
        self.namespace=namespace;storage=Path(storage);key_file=Path(key_file)
        if key_file.is_symlink() or key_file.resolve().is_relative_to(storage.resolve()):
            raise FactoryError('SECRET_KEY_INVALID','Master key must be outside application data')
        try:
            if key_file.stat().st_size>512:raise ValueError()
            self.cipher=Fernet(key_file.read_bytes().strip())
        except (OSError,ValueError):raise FactoryError('SECRET_KEY_INVALID','A valid external master key is required') from None
        storage.mkdir(parents=True,exist_ok=True);self.path=safe_directory(storage,'credentials.sqlite3')
        try:
            fd=os.open(self.path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
        except FileExistsError:pass
        with closing(sqlite3.connect(self.path,timeout=30)) as con, con:
            con.execute('CREATE TABLE IF NOT EXISTS credentials(namespace TEXT, actor TEXT, payload BLOB NOT NULL, PRIMARY KEY(namespace,actor))')
            con.execute('CREATE TABLE IF NOT EXISTS key_check(id INTEGER PRIMARY KEY, payload BLOB NOT NULL)')
            con.execute('INSERT OR IGNORE INTO key_check VALUES(1,?)',(self.cipher.encrypt(b'manual-factory-secrets-v1'),))
            try:
                if self.cipher.decrypt(con.execute('SELECT payload FROM key_check WHERE id=1').fetchone()[0])!=b'manual-factory-secrets-v1':raise InvalidToken()
            except InvalidToken:raise FactoryError('SECRET_KEY_INVALID','Master key does not match stored credentials') from None
    def read(self,actor):
        with closing(sqlite3.connect(self.path,timeout=30)) as con, con:
            row=con.execute('SELECT payload FROM credentials WHERE namespace=? AND actor=?',(self.namespace,actor)).fetchone()
        if not row:return None
        try:
            payload=json.loads(self.cipher.decrypt(row[0]))
            if payload['namespace']!=self.namespace or payload['actor']!=actor:raise ValueError()
            return payload['value']
        except (InvalidToken,ValueError,KeyError):raise FactoryError('SECRET_KEY_INVALID','Credential authentication failed') from None
    def write(self,actor,value):
        with closing(sqlite3.connect(self.path,timeout=30)) as con, con:
            if value is None:con.execute('DELETE FROM credentials WHERE namespace=? AND actor=?',(self.namespace,actor))
            else:
                payload=self.cipher.encrypt(json.dumps(dict(namespace=self.namespace,actor=actor,value=value)).encode())
                con.execute('INSERT INTO credentials VALUES(?,?,?) ON CONFLICT(namespace,actor) DO UPDATE SET payload=excluded.payload',(self.namespace,actor,payload))
