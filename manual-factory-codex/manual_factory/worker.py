"""Independent export process. Only the trusted converter is executed."""
import argparse
import json
import threading
import time
import os
import re
import sys
import tempfile
from pathlib import Path

from .database import audit, decode, identifier, now
from .errors import FactoryError
from .service import Service, encode
from .settings import Settings
from .processes import run_bounded


class Worker:
    def __init__(self, settings, lease_seconds=120):
        self.settings=settings
        self.service=Service(settings)
        self.db=self.service.db
        self.lease_seconds=lease_seconds
        self._last_cleanup=0

    def claim(self):
        if os.environ.get('MF_COMPAT_READONLY')=='1':return None
        if time.monotonic()-self._last_cleanup>30:
            from .project_deletion import ProjectDeletion
            ProjectDeletion(self.service).cleanup_pending()
            self.service.ai_screenshots.cleanup()
            from .source_deletion import SourceDeletion
            SourceDeletion(self.service).cleanup_pending()
            self._last_cleanup=time.monotonic()
        with self.db.transaction() as con:
            # Abandoned leases are retried from their immutable snapshot. A stale worker
            # cannot commit over a newer claimant because all completion writes compare claim.
            con.execute("UPDATE jobs SET state='queued',claim=NULL,lease_until=NULL WHERE state='running' AND lease_until<?",(time.time(),))
            row=con.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created_at,id LIMIT 1").fetchone()
            if not row: return None
            token=identifier('claim')
            con.execute("UPDATE jobs SET state='running',claim=?,lease_until=?,started_at=? WHERE id=?",
                        (token,time.time()+self.lease_seconds,now(),row['id']))
            con.execute("UPDATE artifacts SET state='running' WHERE job_id=?",(row['id'],))
            return {**decode(row,'outputs'),'claim':token}

    def _heartbeat(self, job, stop):
        while not stop.wait(max(.1,self.lease_seconds/3)):
            try:
                with self.db.transaction() as con:
                    changed=con.execute("UPDATE jobs SET lease_until=? WHERE id=? AND claim=? AND state='running'",
                        (time.time()+self.lease_seconds,job['id'],job['claim'])).rowcount
                if not changed: return
            except Exception:
                # Failure to renew lets the lease expire; completion still uses CAS.
                return

    def _execute(self,job):
        deadline=job.get('_deadline',time.monotonic()+self.settings.export_timeout_seconds)
        directory=self.settings.storage/'revisions'/job['revision_id']
        size=(directory/'files.zip').stat().st_size
        root=self.settings.storage/'work'; root.mkdir(exist_ok=True)
        last_check=0
        def monitor():
            nonlocal last_check
            with self.db.read() as con:
                row=con.execute('SELECT state,claim FROM jobs WHERE id=?',(job['id'],)).fetchone()
            if not row or row['state']!='running' or row['claim']!=job['claim']:
                raise FactoryError('JOB_LEASE_LOST','Export claim no longer belongs to this worker')
            if time.monotonic()-last_check>=.5:
                self.service.capacity.check(); last_check=time.monotonic()
        with self.service.capacity.reserve(max(64*1024**2,size*4),ttl=self.settings.export_timeout_seconds+120):
            with tempfile.TemporaryDirectory(dir=root,prefix='claim-') as temporary:
                result_path=Path(temporary)/'result.json'
                command=[sys.executable,'-m','manual_factory.export_process','--storage',str(self.settings.storage),
                         '--job',job['id'],'--result',str(result_path)]
                if self.settings.node: command+=['--node',str(self.settings.node)]
                if self.settings.node_packages: command+=['--packages',str(self.settings.node_packages)]
                env={k:v for k,v in os.environ.items() if not k.upper().startswith('MF_')}
                remaining=deadline-time.monotonic()
                if remaining<=0: raise FactoryError('EXPORT_TIMEOUT','Export exceeded the total task deadline')
                code=run_bounded(command,remaining,on_tick=monitor,env=env)
                if not result_path.exists() or result_path.stat().st_size>65536:
                    raise FactoryError('WORKER_FAILED','Export child did not return a bounded result')
                response=json.loads(result_path.read_text(encoding='utf-8'))
                if response.get('error'):
                    raise FactoryError(response['error']['code'],response['error']['message'])
                if code or not re.fullmatch(r'job_[0-9a-f]{32}',response.get('result_id','')):
                    raise FactoryError('WORKER_FAILED','Export child failed')
                result_file=self.settings.storage/'exports'/response['result_id']/'result.json'
                if result_file.stat().st_size>16*1024**2:
                    raise FactoryError('WORKER_FAILED','Export report exceeds 16 MiB')
                self.service.capacity.check()
                return json.loads(result_file.read_text(encoding='utf-8'))

    def run_once(self):
        if os.environ.get('MF_COMPAT_READONLY')=='1':return False
        job=self.claim()
        if job is None:
            push_job=self.service.git_push.run_once(lease_seconds=self.lease_seconds)
            if push_job: return push_job
            from .material_worker import MaterialWorker
            mat_job=MaterialWorker(self.service).run_once()
            if mat_job: return mat_job
            from .prd_worker import PrdWorker
            return PrdWorker(self.service, lease_seconds=self.lease_seconds).run_once()
        job['_deadline']=time.monotonic()+self.settings.export_timeout_seconds
        stop=threading.Event()
        thread=threading.Thread(target=self._heartbeat,args=(job,stop),daemon=True)
        thread.start()
        try:
            result=self._execute(job)
            with self.db.transaction() as con:
                changed=con.execute("UPDATE jobs SET state=?,result=?,finished_at=?,lease_until=NULL WHERE id=? AND claim=? AND state='running'",
                    (result['state'],encode(result),now(),job['id'],job['claim'])).rowcount
                if changed:
                    for kind,artifact in result['artifacts'].items():
                        relative='exports/'+result['id']+'/'+artifact['file'] if artifact['state']=='succeeded' else None
                        con.execute('UPDATE artifacts SET state=?,file=?,checksum=?,error=? WHERE job_id=? AND kind=?',
                            (artifact['state'],relative,artifact.get('sha256'),encode(artifact['error']) if artifact.get('error') else None,job['id'],kind))
                    audit(con,'worker',job['project_id'],'export.finish',job['id'])
        except Exception as exc:
            error=exc.as_dict() if isinstance(exc,FactoryError) else {'code':'WORKER_FAILED','message':'Worker could not process frozen input'}
            with self.db.transaction() as con:
                changed=con.execute("UPDATE jobs SET state='failed',error=?,finished_at=?,lease_until=NULL WHERE id=? AND claim=? AND state='running'",
                    (encode(error),now(),job['id'],job['claim'])).rowcount
                if changed:
                    con.execute("UPDATE artifacts SET state='failed',error=? WHERE job_id=?",(encode(error),job['id']))
        finally:
            stop.set(); thread.join(timeout=2)
        return job['id']


def main():
    parser=argparse.ArgumentParser(description='Run the Manual Factory export worker')
    parser.add_argument('--once',action='store_true',help='Process at most one queued job')
    parser.add_argument('--poll-seconds',type=float,default=1)
    args=parser.parse_args()
    if args.poll_seconds<.1: parser.error('poll interval must be >= 0.1')
    import signal
    from .runtime_lock import lease
    from .storage import atomic_json
    settings=Settings.from_env();stopping=threading.Event()
    if os.environ.get('MF_CONFIG_FILE'):
        from .deployment import require_ready
        require_ready(settings.storage)
    signal.signal(signal.SIGTERM,lambda *_:stopping.set())
    heartbeat_stop=threading.Event();heartbeat=settings.storage/'.worker-heartbeat.json'
    def pulse():
        while not heartbeat_stop.is_set():
            atomic_json(heartbeat,dict(pid=os.getpid(),time=time.time()))
            heartbeat_stop.wait(5)
    with lease(settings.storage):
        worker=Worker(settings);thread=threading.Thread(target=pulse,daemon=True);thread.start()
        try:
            while not stopping.is_set():
                job=worker.run_once()
                if job: print(json.dumps({'processed_job':job}),flush=True)
                if args.once: break
                if job is None: stopping.wait(args.poll_seconds)
        except KeyboardInterrupt:pass
        finally:heartbeat_stop.set();thread.join(timeout=6)


if __name__=='__main__': main()
