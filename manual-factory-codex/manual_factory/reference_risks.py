"""Static chapter-link impact checks; never execute imported MDX or config."""
import posixpath
import re
from urllib.parse import unquote,urlsplit
from .errors import diagnostic
from .replacement_protection import syntax_ranges,attribute_text_ranges
from .storage import canonical,digest

RISK_CODES={'REMOVED_REFERENCE','RELATIVE_REFERENCE_MISSING'}


def risks(revision):
    return [d for d in revision['diagnostics'] if d['code'] in RISK_CODES]


def confirmation_token(revision):
    return digest(canonical(dict(content_revision_id=revision['revision_id'],risks=risks(revision))))


def link_occurrences(body):
    protected=[];offset=0;fence=None;opening=0
    for line in body.splitlines(keepends=True):
        marker=re.match(r'^\s*(?:>\s*)*(`{3,}|~{3,})',line)
        if marker:
            if fence is None:fence=marker[1];opening=offset
            elif marker[1][0]==fence[0] and len(marker[1])>=len(fence):protected.append((opening,offset+len(line)));fence=None
        offset+=len(line)
    if fence:protected.append((opening,len(body)))
    protected.extend((m.start(),m.end()) for m in re.finditer(r'`+[^`]*`+|(?m:^(?: {4}|\t)[^\n]*$)',body))
    inline=list(re.finditer(r'!?\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))',body))
    definitions=list(re.finditer(r'(?m)^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+))',body))
    angle=[(m.start(2)-1,m.end(2)+1) for m in inline+definitions if m[2]]
    syntax=syntax_ranges(body,protected+angle)
    protected.extend((a,b) for a,b,reason in syntax if reason!='代码、图片、链接地址或变量占位符')
    def allowed(start,end):
        lead=body[:start]
        return not (len(lead)-len(lead.rstrip('\\')))%2 and not any(start<b and end>a for a,b in protected)
    result=[]
    for m in inline:
        if not m[0].startswith('!') and allowed(m.start(),m.end()):result.append((m.start(),m[1],m[2] or m[3]))
    key=lambda s:re.sub(r'\s+',' ',s).casefold()
    defs={key(m[1]):m[2] or m[3] for m in definitions if allowed(m.start(),m.end())}
    for m in re.finditer(r'!?\[([^\]\n]+)\](?:\[([^\]\n]*)\])?',body):
        if m[0].startswith('!') or body[m.end():m.end()+1] in ('(',':'):continue
        label=key(m[2] if m[2] else m[1])
        if label in defs and allowed(m.start(),m.end()):result.append((m.start(),m[1],defs[label]))
    for a,b,reason in syntax:
        if reason=='组件或 HTML 标签、属性':
            for start,end in attribute_text_ranges(body,a,b,{'href','to'}):
                result.append((start,'链接',body[start:end]))
    return sorted(set(result))


def chapter_reference_risks(documents,all_documents,files,base_url):
    by_slug={d['slug'].rstrip('/') or '/':d for d in all_documents}
    by_file={d['file']:d for d in all_documents}
    active={d['id'] for d in documents};prefix=base_url.rstrip('/');issues=[]
    for doc in documents:
        body=doc['body'];text=files[doc['file']].decode('utf-8');body_start=text.find(body)
        line_offset=text[:max(0,body_start)].count('\n')
        for offset,label,url in link_occurrences(body):
            parsed=urlsplit(unquote(url))
            if parsed.scheme or parsed.netloc or not parsed.path:continue
            path=parsed.path
            if prefix and path.startswith(prefix+'/'):path=path[len(prefix):]
            target=None;code=None
            if path.endswith(('.md','.mdx')):
                if path.startswith('@site/'):resource=path[6:]
                elif path.startswith('/'):resource=path.lstrip('/')
                else:resource=posixpath.normpath(posixpath.join(posixpath.dirname(doc['file']),path))
                target=by_file.get(resource)
                if target and target['id'] not in active:code='REMOVED_REFERENCE'
                elif resource not in files:code='RELATIVE_REFERENCE_MISSING'
            elif path.startswith('/'):
                target=by_slug.get(path.rstrip('/') or '/')
                if target and target['id'] not in active:code='REMOVED_REFERENCE'
            if not code:continue
            title=target['title'] if target else path
            issue=diagnostic(code,'链接目标未包含在本次交付中：'+title+'（'+url+'）','WARNING',doc['file'])
            issue.update(doc_id=doc['id'],source_title=doc['title'],line=line_offset+body[:offset].count('\n')+1,
                         link_text=label,target=url,target_doc_id=target['id'] if target else None,target_title=title,
                         suggested_action='修改链接、恢复目标章节，或确认风险后继续生成。')
            issues.append(issue)
    return issues
