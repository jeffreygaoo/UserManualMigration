"""Bounded process-local caches; callers must authorize every lookup."""
import threading
import time
from collections import OrderedDict


class BoundedCache:
    def __init__(self,max_bytes,max_entries,ttl=300):
        self.max_bytes=max_bytes;self.max_entries=max_entries;self.ttl=ttl
        self.entries=OrderedDict();self.bytes=0;self.lock=threading.RLock()
        self.stripes=[threading.RLock() for _ in range(32)]

    def get_or_create(self,key,create,size):
        with self.stripes[hash(key)%len(self.stripes)]:
            with self.lock:
                item=self.entries.get(key)
                if item and time.monotonic()-item[0]<self.ttl:
                    self.entries.move_to_end(key);return item[1]
                if item:self.bytes-=self.entries.pop(key)[2]
            value=create();weight=size(value)
            if weight<=self.max_bytes:
                with self.lock:
                    while self.entries and (len(self.entries)>=self.max_entries or self.bytes+weight>self.max_bytes):
                        self.bytes-=self.entries.popitem(last=False)[1][2]
                    self.entries[key]=(time.monotonic(),value,weight);self.bytes+=weight
            return value


usage_cache=BoundedCache(8*1024**2,64)
image_cache=BoundedCache(64*1024**2,128)
