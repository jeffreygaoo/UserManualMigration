"""Per-account secrets in the selected OS or encrypted credential store."""
import ctypes
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import threading

from .errors import FactoryError


class CredentialStore:
    def __init__(self, storage, namespace='ai'):
        self.prefix = 'ManualFactory/AI/' + hashlib.sha256(str(storage).encode()).hexdigest()[:24] + '/'
        if namespace!='ai':self.prefix='ManualFactory/'+namespace+'/'+hashlib.sha256(str(storage).encode()).hexdigest()[:24]+'/'
        self.memory = {}
        self.lock = threading.Lock()
        backend=os.environ.get('MF_SECRET_BACKEND','windows' if os.name=='nt' else 'memory')
        if backend not in ('windows','encrypted','memory') or (backend=='windows' and os.name!='nt'):raise FactoryError('SECRET_BACKEND','Unsupported credential backend')
        self.encrypted=None
        if backend=='encrypted':
            from .encrypted_secrets import EncryptedSecrets
            root=Path(storage).parent if namespace=='git' else Path(storage)
            key=os.environ.get('MF_SECRET_KEY_FILE')
            if not key:raise FactoryError('SECRET_KEY_INVALID','External master key file is required')
            self.encrypted=EncryptedSecrets(root,namespace,key)
        self.persistent=backend!='memory'
        self.storage_kind={'windows':'windows_credential_manager','encrypted':'encrypted_store','memory':'process_memory'}[backend]

    def _target(self, actor):
        return self.prefix + hashlib.sha256(actor.encode()).hexdigest()

    def read(self, actor):
        if self.encrypted:return self.encrypted.read(hashlib.sha256(actor.encode()).hexdigest())
        with self.lock:
            if not self.persistent: return self.memory.get(actor)
            cred = ctypes.POINTER(CREDENTIAL)()
            if not advapi.CredReadW(self._target(actor), 1, 0, ctypes.byref(cred)):
                if ctypes.get_last_error() == 1168: return None
                raise FactoryError('AI_CREDENTIAL_STORE', 'Cannot read the system credential store')
            try:
                return json.loads(ctypes.string_at(cred.contents.CredentialBlob, cred.contents.CredentialBlobSize))
            finally: advapi.CredFree(cred)

    def write(self, actor, value):
        if self.encrypted:return self.encrypted.write(hashlib.sha256(actor.encode()).hexdigest(),value)
        with self.lock:
            if not self.persistent:
                if value is None: self.memory.pop(actor, None)
                else: self.memory[actor] = value
                return
            target = self._target(actor)
            if value is None:
                if not advapi.CredDeleteW(target, 1, 0) and ctypes.get_last_error() != 1168:
                    raise FactoryError('AI_CREDENTIAL_STORE', 'Cannot remove the system credential')
                return
            blob = json.dumps(value).encode()
            buffer = (ctypes.c_ubyte * len(blob)).from_buffer_copy(blob)
            cred = CREDENTIAL(Type=1, TargetName=target, CredentialBlobSize=len(blob),
                              CredentialBlob=buffer, Persist=2, UserName='ManualFactory AI')
            if not advapi.CredWriteW(ctypes.byref(cred), 0):
                raise FactoryError('AI_CREDENTIAL_STORE', 'Cannot save the system credential')


if os.name == 'nt':
    class CREDENTIAL(ctypes.Structure):
        _fields_ = [('Flags', w.DWORD), ('Type', w.DWORD), ('TargetName', w.LPWSTR),
                    ('Comment', w.LPWSTR), ('LastWritten', w.FILETIME), ('CredentialBlobSize', w.DWORD),
                    ('CredentialBlob', ctypes.POINTER(ctypes.c_ubyte)), ('Persist', w.DWORD),
                    ('AttributeCount', w.DWORD), ('Attributes', ctypes.c_void_p),
                    ('TargetAlias', w.LPWSTR), ('UserName', w.LPWSTR)]
    advapi = ctypes.WinDLL('Advapi32.dll', use_last_error=True)
    advapi.CredReadW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, ctypes.POINTER(ctypes.POINTER(CREDENTIAL))]
    advapi.CredReadW.restype = w.BOOL
    advapi.CredWriteW.argtypes = [ctypes.POINTER(CREDENTIAL), w.DWORD]
    advapi.CredWriteW.restype = w.BOOL
    advapi.CredDeleteW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD]
    advapi.CredDeleteW.restype = w.BOOL
    advapi.CredFree.argtypes = [ctypes.c_void_p]
