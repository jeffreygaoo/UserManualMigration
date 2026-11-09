import unittest
from unittest.mock import patch
from tests import test_api
from manual_factory.worker import Worker
from manual_factory.delivery_deletion import DeliveryDeletion
from manual_factory.errors import FactoryError


class DeliveryDeletionTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    enqueue=test_api.ApiTests.enqueue

    def ready(self):
        job=self.enqueue(['zip'])
        Worker(self.settings).run_once()
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'succeeded')
        return job

    def preview(self,*jobs,status=200,account='b'):
        return self.request('POST',self.base+'/exports/deletion-preview',{'job_ids':[j['id'] for j in jobs]},account,status)

    def delete(self,plan,**overrides):
        body={k:plan[k] for k in ('job_ids','confirmation','plan_token')}
        status=overrides.pop('status',200);body.update(overrides)
        return self.request('POST',self.base+'/exports/delete',body,status=status)

    def test_confirmation_and_download_guards(self):
        job=self.ready();path=self.service.artifact(self.alice,job['id'],'zip');plan=self.preview(job)
        self.delete(plan,confirmation='确认',status=400)
        self.delete(plan,plan_token='0'*64,status=409)
        self.assertTrue(path.exists())
        self.delete(plan)
        self.assertFalse(path.exists())
        self.assertTrue(self.request('GET',self.base+'/docs/'+self.doc['id']))
        self.request('GET','/exports/'+job['id']+'/artifacts/zip',status=410)
        self.request('GET','/exports/'+job['id']+'/quality-report',status=410)
        self.request('POST','/exports/'+job['id']+'/retry',{},status=410)
        self.assertEqual(self.request('GET','/exports/'+job['id'])['state'],'deleted')
        self.delete(plan,status=409)

    def test_active_and_access_guards(self):
        job=self.enqueue(['zip'])
        self.preview(job,status=409)
        self.preview(job,status=404,account='d')
        self.preview(job,status=404,account='c')

    def test_shared_snapshot_and_locked_cleanup(self):
        job=self.ready()
        with self.service.db.transaction() as con:
            other=self.service._insert_job(con,self.pid,job['revision_id'],['zip'],job['id'])
        Worker(self.settings).run_once()
        snapshot=self.settings.storage/'revisions'/job['revision_id']
        plan=self.preview(job)
        self.assertIn('revisions/'+job['revision_id'],plan['preserved'])
        with patch('manual_factory.delivery_deletion.shutil.rmtree',side_effect=PermissionError('locked')):
            result=self.delete(plan)
        self.assertEqual(result['cleanup_pending_job_ids'],[job['id']])
        self.delete(self.preview(job))
        self.assertTrue(snapshot.exists())
        self.assertTrue(self.service.artifact(self.alice,other,'zip').exists())
        self.delete(self.preview({'id':other}))
        self.assertFalse(snapshot.exists())

    def test_bulk_atomic_and_stale_inventory(self):
        first=self.ready();second=self.ready();plan=self.preview(first,second)
        self.assertEqual(plan['confirmation'],'删除 2 个交付批次')
        path=self.service.artifact(self.alice,first['id'],'zip')
        path.write_bytes(path.read_bytes()+b'changed')
        self.delete(plan,status=409)
        self.assertEqual(self.request('GET','/exports/'+second['id'])['state'],'succeeded')
        self.delete(self.preview(first,second))
        self.assertFalse(path.exists())

    def test_cross_project_batch_rejected_without_changes(self):
        job=self.ready()
        other=self.request('POST','/projects',{'name':'Other','baseline_id':self.baseline},status=201)
        self.request('POST','/projects/'+other['id']+'/exports/deletion-preview',{'job_ids':[job['id']]},status=404)
        self.assertTrue(self.service.artifact(self.alice,job['id'],'zip').exists())

    def test_stored_path_cannot_escape_delivery_roots(self):
        deletion=DeliveryDeletion(self.service)
        for value in ['../source','exports/../../source','revisions/anything','exports/job_'+'f'*32+'/child']:
            with self.assertRaises(FactoryError):deletion.path(value)
