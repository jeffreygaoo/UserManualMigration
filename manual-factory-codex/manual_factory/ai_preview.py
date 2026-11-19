"""Incremental plain-text preview that withholds split credential/token prefixes."""
import re
from .errors import FactoryError


class LivePreview:
    def __init__(self,key):
        self.key=key;self.pending=''

    def push(self,text):
        self.pending+=text
        if self.key in self.pending or re.search(r'\bsk-[A-Za-z0-9_-]{16,}',self.pending):
            raise FactoryError('SECRET_DETECTED','Potential credential in generated content')
        self.pending=re.sub(r'MFKEEP[0-9a-f]+X\d+END','【保留片段】',self.pending)
        hold=0
        for size in range(1,min(len(self.key),len(self.pending)+1)):
            if self.pending.endswith(self.key[:size]):hold=size
        for pattern in (r'(?:s|sk|sk-[A-Za-z0-9_-]*)$',r'(?:M|MF|MFK|MFKE|MFKEE|MFKEEP[0-9a-f]*(?:X\d*(?:E|EN)?)?)$'):
            match=re.search(pattern,self.pending)
            if match:hold=max(hold,len(match[0]))
        cut=len(self.pending)-hold
        ready=self.pending[:cut];self.pending=self.pending[cut:]
        return ready

    def finish(self):
        # Never flush an unfinished key or protected-placeholder prefix as raw text.
        result='【隐藏片段】' if self.pending else ''
        self.pending=''
        return result
