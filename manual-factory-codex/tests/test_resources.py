import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
from PIL import Image

from manual_factory.capacity import Capacity
from manual_factory.errors import FactoryError
from manual_factory.images import inspect_image
from manual_factory.importers import import_local
from manual_factory.processes import run_bounded
from manual_factory.retention import run as retain,plan
from manual_factory.service import Service
from manual_factory.settings import Settings
from manual_factory.worker import Worker
import tests.test_api as api_tests


class ResourceTests(unittest.TestCase):
    def test_timeout_stops_converter_descendant(self):
        with tempfile.TemporaryDirectory() as temporary:
            marker=Path(temporary)/'should-not-exist'
            child="import time, pathlib, sys; time.sleep(2); pathlib.Path(sys.argv[1]).write_text('escaped')"
            parent="import subprocess, sys, time, os; subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]],start_new_session=os.name!='nt'); time.sleep(20)"
            with self.assertRaises(FactoryError):
                run_bounded([sys.executable,'-c',parent,child,str(marker)],.7)
            time.sleep(2.1)
            self.assertFalse(marker.exists(),'Converter descendant survived the task deadline')

    def test_capacity_reservations_are_visible_across_processes(self):
        with tempfile.TemporaryDirectory() as temporary:
            capacity=Capacity(Settings(Path(temporary),storage_quota_bytes=1024**2,min_free_bytes=0))
            script="""import sys
from pathlib import Path
from manual_factory.settings import Settings
from manual_factory.capacity import Capacity
from manual_factory.errors import FactoryError
try:
    with Capacity(Settings(Path(sys.argv[1]),storage_quota_bytes=1024**2,min_free_bytes=0)).reserve(600000): print('admitted')
except FactoryError as exc: print(exc.code)
"""
            with capacity.reserve(600000):
                result=subprocess.run([sys.executable,'-c',script,temporary],capture_output=True,text=True,check=True,timeout=10)
                self.assertEqual(result.stdout.strip(),'STORAGE_QUOTA')
            result=subprocess.run([sys.executable,'-c',script,temporary],capture_output=True,text=True,check=True,timeout=10)
            self.assertEqual(result.stdout.strip(),'admitted')

    def test_reservations_serialize_admission_and_release_on_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            settings=Settings(Path(temporary),storage_quota_bytes=1024**2,min_free_bytes=0)
            a,b=Capacity(settings),Capacity(settings)
            with a.reserve(600000):
                self.assertEqual(b.report()['reserved_bytes'],600000)
                with self.assertRaises(FactoryError) as caught:
                    with b.reserve(600000): pass
                self.assertEqual(caught.exception.code,'STORAGE_QUOTA')
            self.assertEqual(b.report()['reserved_bytes'],0)
            with self.assertRaises(RuntimeError):
                with a.reserve(1): raise RuntimeError('synthetic')
            self.assertEqual(a.report()['reserved_bytes'],0)

    def test_disk_free_reserve_and_expired_reservations(self):
        with tempfile.TemporaryDirectory() as temporary:
            capacity=Capacity(Settings(Path(temporary),storage_quota_bytes=1024**2,min_free_bytes=1000))
            with capacity.connect() as con:
                con.execute('INSERT INTO reservations VALUES(?,?,?)',('expired',100000000,time.time()-1))
            with patch('manual_factory.capacity.shutil.disk_usage',return_value=type('Disk',(),{'free':100})()):
                with self.assertRaises(FactoryError) as caught:
                    with capacity.reserve(1): pass
                self.assertEqual(caught.exception.code,'DISK_SPACE_LOW')
            with capacity.reserve(1): self.assertEqual(capacity.report()['reserved_bytes'],1)

    def test_actual_process_deadline_and_monitor_cancellation(self):
        start=time.monotonic()
        with self.assertRaises(FactoryError) as caught:
            run_bounded([sys.executable,'-c','import time; time.sleep(20)'],.2)
        self.assertEqual(caught.exception.code,'EXPORT_TIMEOUT')
        self.assertLess(time.monotonic()-start,8)
        def cancel(): raise FactoryError('TEST_CANCEL','synthetic cancellation')
        with self.assertRaises(FactoryError) as caught:
            run_bounded([sys.executable,'-c','import time; time.sleep(20)'],5,on_tick=cancel)
        self.assertEqual(caught.exception.code,'TEST_CANCEL')
        self.assertEqual(run_bounded([sys.executable,'-c','pass'],5),0)

    def test_image_pixel_limit_bytes_and_multiple_frames(self):
        buffer=io.BytesIO(); Image.new('1',(7000,6000)).save(buffer,format='PNG')
        with self.assertRaises(FactoryError) as caught: inspect_image(buffer.getvalue())
        self.assertEqual(caught.exception.code,'ASSET_LIMIT')
        with self.assertRaises(FactoryError): inspect_image(buffer.getvalue(),max_bytes=1)
        buffer=io.BytesIO()
        Image.new('RGB',(2,2),'white').save(buffer,format='GIF',save_all=True,append_images=[Image.new('RGB',(2,2),'black')])
        with self.assertRaises(FactoryError) as caught: inspect_image(buffer.getvalue())
        self.assertEqual(caught.exception.code,'ASSET_INVALID')


class ResourceApiTests(unittest.TestCase):
    setUp=api_tests.ApiTests.setUp
    tearDown=api_tests.ApiTests.tearDown
    request=api_tests.ApiTests.request
    enqueue=api_tests.ApiTests.enqueue
    edit=api_tests.ApiTests.edit

    def test_storage_report_admin_only_and_upload_quota_no_mutation(self):
        self.request('GET','/system/storage',account='b',status=403)
        report=self.request('GET','/system/storage',account='a')
        self.assertGreater(report['used_bytes'],0)
        self.service.capacity.settings=replace(self.settings,storage_quota_bytes=report['used_bytes']+100)
        response=self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':base64.b64encode(b'invalid').decode()},status=507)
        self.assertEqual(response['error']['code'],'STORAGE_QUOTA')
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)

    def test_queue_capacity_rejects_without_orphan_snapshot(self):
        self.service.settings=replace(self.settings,max_pending_jobs=1)
        self.enqueue(['zip'])
        before=set((self.settings.storage/'revisions').iterdir())
        response=self.request('POST',self.base+'/exports',{'expected_revision':1,'outputs':['zip']},status=429)
        self.assertEqual(response['error']['code'],'JOB_QUEUE_FULL')
        self.assertEqual(set((self.settings.storage/'revisions').iterdir()),before)

    def test_import_and_upload_share_pixel_limit_and_no_revision_change(self):
        buffer=io.BytesIO(); Image.new('1',(7000,6000)).save(buffer,format='PNG')
        payload=buffer.getvalue()
        response=self.request('POST',self.base+'/assets',{'expected_revision':1,'resource':'static/img/screen.png','data_base64':base64.b64encode(payload).decode()},status=400)
        self.assertEqual(response['error']['code'],'ASSET_LIMIT')
        self.assertEqual(self.request('GET',self.base)['edit_version'],1)
        (self.source/'static/img/screen.png').write_bytes(payload)
        with self.assertRaises(FactoryError) as caught:
            import_local(self.source,self.root/'other-storage',[self.root])
        self.assertEqual(caught.exception.code,'ASSET_LIMIT')

    def test_real_worker_timeout_is_failed_and_retry_keeps_frozen_revision(self):
        job=self.enqueue(['zip'])
        Worker(replace(self.settings,export_timeout_seconds=.1)).run_once()
        failed=self.request('GET','/exports/'+job['id'])
        self.assertEqual(failed['state'],'failed')
        self.assertEqual(failed['error']['code'],'EXPORT_TIMEOUT')
        retry=self.request('POST','/exports/'+job['id']+'/retry',{},status=202)
        self.assertEqual(job['revision_id'],retry['revision_id'])
        Worker(self.settings).run_once()
        self.assertEqual(self.request('GET','/exports/'+retry['id'])['state'],'succeeded')
        self.assertEqual(self.service.capacity.report()['reserved_bytes'],0)

    @unittest.skipUnless(os.environ.get('FACTORY_TEST_NODE'),'Trusted converter not configured')
    def test_table_validation_matches_renderer(self):
        self.edit('<table><tr><th colspan="2">表头</th></tr><tr><td>甲</td><td>乙</td></tr></table>')
        self.assertTrue(self.request('GET',self.base+'/validation')['can_export_docx'])
        self.edit('<table><tr><td colspan="999">过大</td></tr></table>',version=2)
        validation=self.request('GET',self.base+'/validation')
        self.assertFalse(validation['can_export_docx'])
        self.assertTrue(any(d['code']=='TABLE_LIMIT' for d in validation['word_diagnostics']))

    def completed_jobs(self,count=3):
        jobs=[]
        for _ in range(count):
            job=self.enqueue(['zip']); Worker(self.settings).run_once(); jobs.append(job)
        with self.service.db.transaction() as con:
            con.execute("UPDATE jobs SET finished_at='2020-01-01T00:00:00+00:00'")
            con.execute("UPDATE projects SET status='archived' WHERE id=?",(self.pid,))
        return jobs

    def test_retention_dry_run_expiration_and_protected_latest(self):
        jobs=self.completed_jobs()
        preview=retain(self.settings.storage,keep_last=1)
        self.assertEqual(preview['mode'],'dry_run')
        self.assertEqual(len(preview['candidates']),2)
        self.assertTrue(all((self.settings.storage/item['relative']).exists() for item in preview['candidates']))
        with self.assertRaises(FactoryError): retain(self.settings.storage,keep_last=1,apply=True)
        retain(self.settings.storage,keep_last=1,apply=True,offline=True)
        expired=preview['candidates'][0]['job_id']
        response=self.request('GET','/exports/'+expired+'/artifacts/zip',status=410)
        self.assertEqual(response['error']['code'],'ARTIFACT_EXPIRED')
        state=self.request('GET','/exports/'+expired)
        self.assertEqual(state['artifacts'][0]['state'],'expired')
        self.assertTrue((self.settings.storage/'revisions'/state['revision_id']).exists())
        retained=[j for j in jobs if j['id'] not in {item['job_id'] for item in preview['candidates']}]
        self.assertTrue(self.service.artifact(self.alice,retained[0]['id'],'zip').is_file())
        self.assertEqual(len(self.request('GET',self.base+'/exports')),3)

    def test_orphan_cleanup_never_removes_referenced_revision_or_active_history(self):
        job=self.enqueue(['zip']); Worker(self.settings).run_once()
        orphan=self.settings.storage/'revisions'/('snapshot_'+'f'*32)
        orphan.mkdir(); (orphan/'data').write_text('synthetic')
        past=time.time()-10*86400
        os.utime(orphan/'data',(past,past)); os.utime(orphan,(past,past))
        candidates=plan(self.settings.storage)['candidates']
        self.assertEqual([c['relative'] for c in candidates],['revisions/'+orphan.name])
        retain(self.settings.storage,apply=True,offline=True)
        self.assertFalse(orphan.exists())
        self.assertTrue((self.settings.storage/'revisions'/job['revision_id']).exists())
        self.assertTrue(self.service.artifact(self.alice,job['id'],'zip').is_file())

    def test_active_project_history_is_never_expired(self):
        self.completed_jobs()
        with self.service.db.transaction() as con:
            con.execute("UPDATE projects SET status='draft' WHERE id=?",(self.pid,))
        self.assertEqual(plan(self.settings.storage,keep_last=1)['candidates'],[])

    def test_retention_requires_drained_queue(self):
        self.enqueue(['zip'])
        with self.assertRaises(FactoryError) as caught:
            retain(self.settings.storage,apply=True,offline=True)
        self.assertEqual(caught.exception.code,'RETENTION_BUSY')

    def test_retention_delete_failure_leaves_explicit_expiration_and_can_resume(self):
        self.completed_jobs()
        candidate=plan(self.settings.storage,keep_last=1)['candidates'][0]
        with patch('manual_factory.retention.shutil.rmtree',side_effect=OSError('synthetic cleanup failure')):
            with self.assertRaises(OSError): retain(self.settings.storage,keep_last=1,apply=True,offline=True)
        self.assertTrue((self.settings.storage/candidate['relative']).exists())
        self.request('GET','/exports/'+candidate['job_id']+'/artifacts/zip',status=410)
        retain(self.settings.storage,keep_last=1,apply=True,offline=True)
        self.assertFalse((self.settings.storage/candidate['relative']).exists())

    def test_shared_batch_reference_is_preserved(self):
        jobs=self.completed_jobs()
        with self.service.db.transaction() as con:
            first=con.execute('SELECT result FROM jobs WHERE id=?',(jobs[0]['id'],)).fetchone()[0]
            con.execute('UPDATE jobs SET result=? WHERE id=?',(first,jobs[1]['id']))
        shared=json.loads(first)['id']
        self.assertFalse(any(item['relative']=='exports/'+shared for item in plan(self.settings.storage,keep_last=1)['candidates']))


if __name__=='__main__': unittest.main()
