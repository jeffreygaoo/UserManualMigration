"""SSE bridge with bounded buffering and disconnect-driven cancellation."""
import asyncio
import json
import queue
import threading
from .errors import FactoryError


async def events(service,actor,project_id,values,request):
    pending=queue.Queue(maxsize=32);cancel=threading.Event()
    def emit(event):
        while not cancel.is_set():
            try:pending.put(event,timeout=.1);return
            except queue.Full:pass
        raise FactoryError('AI_CANCELLED','Generation stopped')
    def work():
        try:
            result=service.ai_generate(actor,project_id,values,on_event=emit,cancel=cancel)
            emit({'type':'complete','result':result})
        except FactoryError as error:
            if not cancel.is_set():
                try:emit({'type':'error','error':error.as_dict()})
                except FactoryError:pass
        except Exception:
            if not cancel.is_set():
                try:emit({'type':'error','error':{'code':'AI_PROVIDER_ERROR','message':'Generation failed; no article was changed'}})
                except FactoryError:pass
        finally:
            try:emit({'type':'end'})
            except FactoryError:pass
    thread=threading.Thread(target=work,daemon=True);thread.start()
    try:
        while not cancel.is_set():
            if await request.is_disconnected():break
            try:event=await asyncio.to_thread(pending.get,True,.5)
            except queue.Empty:
                yield ': keepalive\n\n';continue
            if event['type']=='end':break
            yield 'data: '+json.dumps(event,ensure_ascii=False)+'\n\n'
    finally:cancel.set()
