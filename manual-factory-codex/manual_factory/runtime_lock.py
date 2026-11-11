"""OS-released process leases: online shared; maintenance exclusive."""
import os
from contextlib import contextmanager
from pathlib import Path
from .errors import FactoryError

def windows_lock(handle,exclusive,unlock=False):
    # CRT _locking treats read locks as exclusive on Windows. LockFileEx is
    # required so API and worker can both hold a shared online lease.
    import ctypes
    from ctypes import wintypes
    import msvcrt
    class Overlapped(ctypes.Structure):
        _fields_=[('Internal',ctypes.c_size_t),('InternalHigh',ctypes.c_size_t),('Offset',wintypes.DWORD),('OffsetHigh',wintypes.DWORD),('hEvent',wintypes.HANDLE)]
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    overlap=Overlapped();native=wintypes.HANDLE(msvcrt.get_osfhandle(handle.fileno()))
    if unlock:
        function=kernel.UnlockFileEx;function.argtypes=[wintypes.HANDLE,wintypes.DWORD,wintypes.DWORD,wintypes.DWORD,ctypes.POINTER(Overlapped)]
        result=function(native,0,1,0,ctypes.byref(overlap))
    else:
        function=kernel.LockFileEx;function.argtypes=[wintypes.HANDLE,wintypes.DWORD,wintypes.DWORD,wintypes.DWORD,wintypes.DWORD,ctypes.POINTER(Overlapped)]
        result=function(native,1|(2 if exclusive else 0),0,1,0,ctypes.byref(overlap))
    if not result:raise ctypes.WinError(ctypes.get_last_error())

@contextmanager
def lease(storage,exclusive=False):
    path=Path(storage)/'.runtime.lock';path.parent.mkdir(parents=True,exist_ok=True)
    if path.is_symlink():raise FactoryError('RUNTIME_BUSY','Linked runtime lock rejected')
    handle=path.open('a+b')
    try:
        if handle.tell()==0:handle.write(b'0');handle.flush()
        handle.seek(0)
        try:
            if os.name=='nt':
                windows_lock(handle,exclusive)
            else:
                import fcntl
                fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB if exclusive else fcntl.LOCK_SH|fcntl.LOCK_NB)
        except OSError:raise FactoryError('RUNTIME_BUSY','Stop API and all workers before maintenance') from None
        try:yield
        finally:
            handle.seek(0)
            if os.name=='nt':
                windows_lock(handle,exclusive,unlock=True)
            else:
                import fcntl
                fcntl.flock(handle,fcntl.LOCK_UN)
    finally:handle.close()
