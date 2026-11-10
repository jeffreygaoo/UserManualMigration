"""Initialize the reserved administrator locally without storing a plaintext secret."""
import argparse,getpass,sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from manual_factory.service import Service
from manual_factory.settings import Settings
from manual_factory.errors import FactoryError

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--storage',type=Path,default=root/'.local'/'trial-storage')
    args=parser.parse_args()
    if not sys.stdin.isatty():raise SystemExit('A private interactive terminal is required; password arguments and files are not supported.')
    password=getpass.getpass('System administrator password: ')
    try:
        service=Service(Settings(args.storage))
        result=service.users.bootstrap_system(password)
        session=service.users.login('systemuser',password)
        assert service.users.protected(service.users.authenticate(session['token']).id)
        service.users.logout(session['token'])
        print('System administrator initialized.' if result['initialized'] else 'System administrator already initialized; no change.')
    except FactoryError as error:
        print(error.code+': '+str(error),file=sys.stderr);return 1
    finally:password=None
    return 0

if __name__=='__main__':raise SystemExit(main())
