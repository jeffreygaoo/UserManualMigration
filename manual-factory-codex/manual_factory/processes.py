"""Bounded execution of our own export child and its trusted converter descendants."""
import os
import signal
import subprocess
import time
from pathlib import Path
from .errors import FactoryError


def stop_tree(process):
    if process.poll() is not None: return
    if os.name=='nt':
        killer=Path(os.environ.get('SystemRoot',r'C:\Windows'))/'System32/taskkill.exe'
        try:
            result=subprocess.run([str(killer),'/PID',str(process.pid),'/T','/F'],
                                  stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10,
                                  creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode and process.poll() is None:
                raise FactoryError('PROCESS_CLEANUP_FAILED','Could not stop export process tree')
        except (OSError,subprocess.TimeoutExpired):
            raise FactoryError('PROCESS_CLEANUP_FAILED','Could not stop export process tree') from None
    else:
        try: os.killpg(process.pid,signal.SIGKILL)
        except ProcessLookupError: pass
    try: process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        raise FactoryError('PROCESS_CLEANUP_FAILED','Export process did not terminate') from None


def run_bounded(command,timeout,on_tick=None,env=None):
    deadline=time.monotonic()+timeout
    process=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                             env=env,start_new_session=os.name!='nt',
                             creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP|subprocess.CREATE_NO_WINDOW) if os.name=='nt' else 0)
    try:
        while True:
            if time.monotonic()>=deadline:
                raise FactoryError('EXPORT_TIMEOUT','Export exceeded the total task deadline')
            if on_tick: on_tick()
            code=process.poll()
            if code is not None: return code
            time.sleep(min(.1,max(.001,deadline-time.monotonic())))
    finally:
        stop_tree(process)
