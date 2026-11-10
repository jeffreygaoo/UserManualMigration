"""Static URL spans, per-occurrence previews and atomic overlay edits."""
import copy
import html
import re
import ipaddress
from urllib.parse import urlsplit,urlunsplit,quote
from .errors import FactoryError
from .storage import canonical,digest,read_snapshot
from .parser import serialize_doc
from .overlay import merge
from .replacement_protection import syntax_ranges,attribute_text_ranges

def external(url):
    try:
        p=urlsplit('https:'+url if url.startswith('//') else url)
        return p.scheme.lower() in ('http','https') and bool(p.hostname) and not any(c.isspace() or ord(c)<32 for c in url)
    except ValueError:return False

def destination(url):
    if not external(url):raise FactoryError('LINK_URL_INVALID','Use an HTTP(S) URL without whitespace')
    p=urlsplit('https:'+url if url.startswith('//') else url)
    try:p.port
    except ValueError:raise FactoryError('LINK_URL_INVALID','Invalid URL port')
    if p.username is not None or p.password is not None or '\\' in url:
        raise FactoryError('LINK_URL_INVALID','Credentials and backslashes are not allowed in URLs')
    host=p.hostname
    try:
        if ':' in host:ipaddress.IPv6Address(host)
        elif not all(re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?',label) for label in host.rstrip('.').encode('idna').decode().split('.')):raise ValueError()
    except (ValueError,UnicodeError):raise FactoryError('LINK_URL_INVALID','Invalid URL hostname')
    return quote(url,safe=':/?#[]@!$&*+,;=%-._~')

def prefix_target(url,old_prefix,new_prefix):
    """Match a parsed authority and path segment boundary, never a substring."""
    destination(old_prefix);new_prefix=destination(new_prefix)
    if any(c in old_prefix+new_prefix for c in '?#'):
        raise FactoryError('LINK_PREFIX_INVALID','Prefixes cannot contain query parameters or fragments')
    old=urlsplit(old_prefix);new=urlsplit(new_prefix);current=urlsplit(url)
    def origin(p):
        try:
            return (p.scheme.lower(),p.hostname.lower(),p.port if p.port is not None else (443 if p.scheme.lower()=='https' else 80 if p.scheme.lower()=='http' else None))
        except (ValueError,AttributeError):return None
    if origin(current)!=origin(old) or current.username is not None or current.password is not None:return None
    path=old.path.rstrip('/')
    if current.path!=path and not current.path.startswith(path+'/'):return None
    suffix=current.path[len(path):]
    tail_start=min((i for i in (url.find('?'),url.find('#')) if i>=0),default=len(url))
    path=new.path.rstrip('/')+suffix if suffix else new.path
    result=urlunsplit((new.scheme,new.netloc,path,'',''))+url[tail_start:]
    return destination(result)

def escaped(text,i):return (i-len(text[:i].rstrip('\\')))%2==1

def paired(text,start,opening='[',closing=']'):
    depth=1;i=start+1
    while i<len(text):
        if text[i]=='\\':i+=2;continue
        if text[i]==opening:
            depth+=1
            if depth>32:return None
        if text[i]==closing:
            depth-=1
            if depth==0:return i
        i+=1
    return None

def url_span(text,start):
    i=start
    while i<len(text) and text[i].isspace():i+=1
    if i>=len(text):return None
    if text[i]=='<':
        end=text.find('>',i+1)
        return (i+1,end,end+1) if end>=0 and '\n' not in text[i:end] else None
    begin=i;depth=0
    while i<len(text):
        c=text[i]
        if c=='\\' and i+1<len(text):i+=2;continue
        if c.isspace() or (c==')' and depth==0):break
        if c=='(':depth+=1
        if c==')':depth-=1
        if depth>32:return None
        i+=1
    return (begin,i,i) if i>begin and depth==0 else None

def decoded(text):
    return html.unescape(re.sub(r'\\([!\"#$%&\'()*+,\-./:;<=>?@\[\]\\^_\x60{|}~])',r'\1',text))

def occurrences(body):
    code=[];offset=0;fence=None;opening=0
    for line in body.splitlines(keepends=True):
        marker=re.match(r'^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(\x60{3,}|~{3,})',line)
        if marker:
            if fence is None:fence=marker[1];opening=offset
            elif marker[1][0]==fence[0] and len(marker[1])>=len(fence):code.append((opening,offset+len(line)));fence=None
        elif fence is None and re.match(r'^(?: {4}|\t)',line):code.append((offset,offset+len(line)))
        offset+=len(line)
    if fence:code.append((opening,len(body)))
    i=0
    while i<len(body):
        if body[i]==chr(96) and not escaped(body,i):
            m=re.match(r'\x60+',body[i:]);end=i+len(m[0])
            closing=re.search(r'(?<!\x60)'+re.escape(m[0])+r'(?!\x60)',body[end:])
            if closing:code.append((i,end+closing.end()));i=end+closing.end();continue
        i+=1
    occupied=[];candidates=[];definitions={};base=list(code)
    key=lambda s:re.sub(r'\s+',' ',decoded(s)).casefold()
    def add(a,b,url,label,kind,edit_start=None,edit_end=None):
        candidates.append(dict(start=a,end=b,url=url if kind=='js_attribute' else decoded(url),label=label,kind=kind,
                               edit_start=a if edit_start is None else edit_start,edit_end=b if edit_end is None else edit_end))
    for m in re.finditer(r'(?m)^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*',body):
        span=url_span(body,m.end())
        if span and not any(a<=m.start()<b for a,b in code):
            a,b,end=span
            line_end=body.find('\n',end);tail=body[end:line_end if line_end>=0 else len(body)].strip()
            title=tail if len(tail)>=2 and tail[0] in chr(34)+chr(39)+'(' and tail[-1]==({chr(34):chr(34),chr(39):chr(39),'(':')'}[tail[0]]) else ''
            definitions.setdefault(key(m[1]),(a,b,decoded(body[a:b]),title))
            occupied.append((m.start(),end));base.append((a,b))
    i=0
    while i<len(body):
        if body[i]!='[' or escaped(body,i) or any(a<=i<b for a,b in code+occupied):i+=1;continue
        close=paired(body,i)
        if close is None:i+=1;continue
        label=body[i+1:close];image=i>0 and body[i-1]=='!' and not escaped(body,i-1);end=close+1
        if body[end:end+1]=='(':
            finish=paired(body,end,'(',')');span=url_span(body,end+1)
            if finish is not None and span and span[1]<=finish:
                a,b,_=span;tail=body[span[2]:finish].strip()
                if not tail or re.fullmatch(r"""(?s)(?:"[^"]*"|'[^']*'|\([^()]*\))""",tail):
                    occupied.append((i-1 if image else i,finish+1));base.append((a,b))
                    if not image:add(a,b,body[a:b],label,'markdown')
                    i=finish+1;continue
            if image:
                line_end=body.find('\n',end)
                occupied.append((i-1,finish+1 if finish is not None else (line_end if line_end>=0 else len(body))))
                i=finish+1 if finish is not None else (line_end if line_end>=0 else len(body));continue
        ref=label
        if body[end:end+1]=='[':
            ref_end=paired(body,end)
            if ref_end is not None:ref=body[end+1:ref_end] or label;end=ref_end+1
        if key(ref) in definitions:
            a,b,url,title=definitions[key(ref)];occupied.append((i-1 if image else i,end))
            if not image:
                add(a,b,url,label,'reference',i,end);candidates[-1]['reference_title']=title
            i=end;continue
        if image:occupied.append((i-1,end))
        i=close+1
    angles=list(re.finditer(r'<((?:https?://|//)[^<>\s]+)>',body,re.I))
    base.extend(m.span() for m in angles)
    syntax=syntax_ranges(body,base)
    blocked=code+[(a,b) for a,b,reason in syntax if reason!='代码、图片、链接地址或变量占位符']
    allowed=lambda a,b:not any(a<y and b>x for x,y in blocked)
    candidates=[c for c in candidates if allowed(c['edit_start'],c['edit_end']) and allowed(c['start'],c['end'])]
    warnings=[]
    for a,b,reason in syntax:
        if reason!='组件或 HTML 标签、属性':continue
        tag=body[a:b]
        if re.match(r'<(?:img|image|source|video|audio)\b',tag,re.I):continue
        spans=attribute_text_ranges(body,a,b,{'href','to'})
        for start,end in spans:add(start,end,body[start:end],'HTML / MDX 链接','js_attribute' if body[a:start-1].rstrip().endswith('{') else 'attribute')
        if re.search(r'\b(?:href|to)\s*=',tag) and not spans:warnings.append(dict(offset=a,reason='动态或不支持的链接属性，未提取和修改'))
    for m in angles:
        if allowed(m.start(),m.end()) and not any(m.start()<b and m.end()>a for a,b in occupied):
            add(m.start(1),m.end(1),m[1],m[1],'autolink');occupied.append(m.span())
    for m in re.finditer(r'https?://[^\s<>\[\]{}"\'\x60]+',body,re.I):
        a,b=m.span()
        if allowed(a,b) and not escaped(body,a) and not any(a<y and b>x for x,y in occupied):
            value=m[0].rstrip('.,;:!?。；，！')
            while value.endswith(')') and value.count(')')>value.count('('):value=value[:-1]
            if value:add(a,a+len(value),value,value,'bare')
    return sorted([c for c in candidates if external(c['url'])],key=lambda c:c['edit_start']),warnings

class ExternalLinks:
    def __init__(self,service):self.service=service
    def scan(self,actor,pid,include_removed=False):
        with self.service.db.read(snapshot=True) as con:
            project=self.service._project(con,pid,actor)
            baseline,files=read_snapshot(self.service.settings.storage,project['baseline_id']);assets=self.service._assets(con,pid)
            current,_=merge(baseline,files,project['config'],assets,render=False)
            included={d['id'] for d in current['documents']};documents=current['documents']
            if include_removed:
                config=copy.deepcopy(project['config']);config['remove_modules']=[];config['excluded_document_ids']=[]
                config['operations']=[op for op in config.get('operations',[]) if op['op']!='REMOVE']
                restored,_=merge(baseline,files,config,assets,render=False);documents=restored['documents']
        hits=[];warnings=[];sources={};total=0
        for doc in documents:
            text=serialize_doc(doc);total+=len(text.encode())
            if total>32*1024**2:raise FactoryError('LINK_LIMIT','Manual exceeds 32 MiB scanning budget')
            sources[doc['id']]=(doc,text);spans,notes=occurrences(doc['body']);header=len(text)-len(doc['body']);checksum=digest(text.encode())
            for span in spans:
                a=span['edit_start'];b=span['edit_end'];line=doc['body'][:a].count('\n')+1+text[:header].count('\n')
                identifier=digest(canonical([doc['id'],checksum,a,b,span['url']]))
                hits.append(dict(span,id=identifier,doc_id=doc['id'],title=doc['title'],file=doc['file'],module=doc['module'],
                                 line=line,offset=header+a,end_offset=header+b,included=doc['id'] in included,
                                 editable=doc['id'] in included and project['can_write'] and project['status']!='archived',
                                 context=doc['body'][max(0,a-65):min(len(doc['body']),b+65)]))
                if len(hits)>5000:raise FactoryError('LINK_LIMIT','More than 5000 references')
            warnings.extend(dict(doc_id=doc['id'],title=doc['title'],file=doc['file'],line=text[:header+n['offset']].count('\n')+1,reason=n['reason']) for n in notes)
        return dict(edit_version=project['edit_version'],links=hits,warnings=warnings),sources
    def preview(self,actor,pid,expected,ids,new_url,mode='full',old_prefix=''):
        report,sources=self.scan(actor,pid,False)
        if report['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','Project changed; scan again')
        url=destination(new_url)
        if mode not in ('full','prefix'):raise FactoryError('LINK_PREFIX_INVALID','Unsupported replacement mode')
        if mode=='prefix':prefix_target(old_prefix,old_prefix,new_url)
        from .service import check_secret
        check_secret([url,old_prefix])
        selected=set(ids);by_id={h['id']:h for h in report['links']}
        if not selected or len(selected)!=len(ids) or selected-by_id.keys():raise FactoryError('LINK_STALE','References changed; scan again')
        matches=[];changes={};skipped=[]
        for identifier in ids:
            hit=by_id[identifier]
            if not hit['editable']:raise FactoryError('FORBIDDEN','Selected chapter cannot be edited')
            target=prefix_target(hit['url'],old_prefix,new_url) if mode=='prefix' else url
            if target is None or (mode=='prefix' and hit['url']==target):
                skipped.append(dict(id=identifier,title=hit['title'],line=hit['line'],url=hit['url'],reason='前缀不匹配' if target is None else '网址未变化'));continue
            if hit['url']==target:raise FactoryError('LINK_URL_INVALID','New URL must differ from selected URLs')
            replacement=html.escape(target,quote=True) if hit['kind']=='attribute' else target
            if hit['kind']=='reference':replacement='['+hit['label']+'](<'+target+'>'+(' '+hit['reference_title'] if hit.get('reference_title') else '')+')'
            _,text=sources[hit['doc_id']];a=hit['offset'];b=hit['end_offset']
            matches.append(dict(id=identifier,doc_id=hit['doc_id'],title=hit['title'],line=hit['line'],old_url=hit['url'],new_url=target,before=text[max(0,a-50):min(len(text),b+50)],after=text[max(0,a-50):a]+replacement+text[b:min(len(text),b+50)]))
            changes.setdefault(hit['doc_id'],[]).append((a,b,replacement))
        if not matches:raise FactoryError('LINK_NO_MATCH','No selected URL matches this prefix or requires a change')
        operations=[]
        for doc_id,edits in changes.items():
            _,text=sources[doc_id]
            for a,b,replacement in sorted(edits,reverse=True):text=text[:a]+replacement+text[b:]
            if len(text.encode())>1024**2:raise FactoryError('LINK_LIMIT','Resulting chapter exceeds 1 MiB')
            operations.append(dict(op='OVERRIDE',doc_id=doc_id,content=text))
        token=digest(canonical([expected,ids,url,mode,old_prefix,matches,skipped]))
        return dict(edit_version=expected,matches=matches,skipped=skipped,mode=mode,chapter_count=len(changes),plan_token=token,new_url=url),operations
    def apply(self,actor,pid,expected,ids,new_url,token,mode='full',old_prefix=''):
        plan,operations=self.preview(actor,pid,expected,ids,new_url,mode,old_prefix)
        if plan['plan_token']!=token:raise FactoryError('LINK_STALE','Preview changed; preview again')
        return self.service.mutate(actor,pid,expected,'replacement',operations)
