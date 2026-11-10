"""Supervise local API and worker together; exit of either stops the other."""
import argparse
import os
import subprocess
import sys
import time
import signal
from .processes import stop_tree


def supervise(commands):
    children=[]
    previous=None
    if __import__('threading').current_thread() is __import__('threading').main_thread():
        previous=signal.signal(signal.SIGTERM,lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    try:
        for command in commands:
            children.append(subprocess.Popen(command,start_new_session=os.name!='nt',
                creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP|subprocess.CREATE_NO_WINDOW) if os.name=='nt' else 0))
        while True:
            for process in children:
                status=process.poll()
                if status is not None:
                    return status if status else 1
            time.sleep(.1)
    except KeyboardInterrupt:
        return 0
    finally:
        failure=None
        for process in reversed(children):
            try: stop_tree(process)
            except Exception as exc: failure=exc
        if previous is not None:signal.signal(signal.SIGTERM,previous)
        if failure: raise failure


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    from .runtime_config import load_environment
    load_environment()
    parser.add_argument('--port',type=int,default=int(os.environ.get('MF_PORT','8000')))
    parser.add_argument('--host',default=os.environ.get('MF_HOST','127.0.0.1'))
    parser.add_argument('--startup-handshake',action='store_true')
    args=parser.parse_args()
    if args.startup_handshake and sys.stdin.readline().strip()!='START':return 1
    if not 1024<=args.port<=65535: parser.error('Port must be 1024 to 65535')
    from .settings import Settings
    Settings.from_env()
    if os.environ.get('MF_CONFIG_FILE'):
        from .deployment import ready
        from .runtime_config import read
        ready(read(os.environ['MF_CONFIG_FILE']))
    print('本地工作台：http://127.0.0.1:'+str(args.port)+'；Ctrl+C 停止。',flush=True)
    return supervise([[sys.executable,'-m','uvicorn','manual_factory.api:create_app','--factory','--host',args.host,
                       '--port',str(args.port),'--no-access-log'],[sys.executable,'-m','manual_factory.worker']])


if __name__=='__main__': raise SystemExit(main())
