"""Request-local, content-free timings for selected diagnostic endpoints."""
from contextvars import ContextVar
from contextlib import contextmanager
from functools import wraps
import json
import logging
import re
import time
import uuid

current = ContextVar('request_timing', default=None)

@contextmanager
def stage(name):
    record=current.get()
    if record is None:
        yield
        return
    start=time.perf_counter()
    try:
        yield
    finally:
        elapsed=(time.perf_counter()-start)*1000
        record['stages_ms'][name]=record['stages_ms'].get(name,0)+elapsed

def timed(name):
    def decorate(fn):
        @wraps(fn)
        def wrapper(*args,**kwargs):
            with stage(name):return fn(*args,**kwargs)
        return wrapper
    return decorate

class TimingMiddleware:
    def __init__(self,app):self.app=app

    async def __call__(self,scope,receive,send):
        path=scope.get('path','');method=scope.get('method','')
        match=re.fullmatch(r'/api/v1/projects/prj_[0-9a-f]{32}/(ops|tree|assets/upload|images/image_[0-9a-f]{32}|docs/(?:doc|new)_[0-9a-f]{32})',path)
        kind=match.group(1) if match else ''
        route='chapter_ops' if kind=='ops' and method=='POST' else 'chapter_tree' if kind=='tree' and method=='GET' else 'article_read' if kind.startswith('docs/') and method=='GET' else 'image_upload' if kind=='assets/upload' and method=='POST' else 'image_preview' if kind.startswith('images/') and method=='GET' else 'article_save' if kind.startswith('docs/') and method=='PUT' else None
        if scope['type']!='http' or route is None:
            return await self.app(scope,receive,send)
        record=dict(event='request_performance',request_id=uuid.uuid4().hex,route=route,method=method,status=500,received_bytes=0,sent_bytes=0,stages_ms={})
        token=current.set(record);start=time.perf_counter()
        async def measured_receive():
            with stage('body_receive'):message=await receive()
            if message['type']=='http.request':record['received_bytes']+=len(message.get('body',b''))
            return message
        async def measured_send(message):
            if message['type']=='http.response.start':
                record['status']=message['status'];record['headers_ms']=(time.perf_counter()-start)*1000
                headers=[(k,v) for k,v in message.get('headers',[]) if k.lower() not in (b'x-request-id',b'server-timing')]
                metrics={**record['stages_ms'],'server_headers':record['headers_ms']}
                headers.extend([(b'x-request-id',record['request_id'].encode()),(b'server-timing',', '.join(f'{k};dur={v:.2f}' for k,v in metrics.items()).encode())])
                message={**message,'headers':headers}
            elif message['type']=='http.response.body':record['sent_bytes']+=len(message.get('body',b''))
            await send(message)
        try:
            await self.app(scope,measured_receive,measured_send)
        finally:
            record['total_ms']=(time.perf_counter()-start)*1000
            record['stages_ms']={k:round(v,2) for k,v in record['stages_ms'].items()}
            record['total_ms']=round(record['total_ms'],2)
            if 'headers_ms' in record:record['headers_ms']=round(record['headers_ms'],2)
            logging.getLogger('uvicorn.error').info(json.dumps(record,separators=(',',':')))
            current.reset(token)
