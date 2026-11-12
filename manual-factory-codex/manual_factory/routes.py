import re
from urllib.parse import urlsplit,urlunsplit
from .errors import FactoryError
from .replacement_protection import syntax_ranges,attribute_text_ranges


def validate_slug(value):
    if not re.fullmatch(r'/(?:[A-Za-z0-9_-]+/?)*',value):
        raise FactoryError('SLUG_INVALID','Use an absolute path containing letters, numbers, hyphens and underscores')
    return value.rstrip('/') or '/'


def rewrite_links(body,aliases,targets,base_url='/'):
    if not aliases:return body
    # Preserve code, while allowing the link destinations deliberately protected
    # by the prose replacement tool to be updated here.
    protected=[];offset=0;fence=None;opening=0
    for line in body.splitlines(keepends=True):
        marker=re.match(r'^\s*(?:>\s*)*(`{3,}|~{3,})',line)
        if marker:
            if fence is None: fence=marker[1];opening=offset
            elif marker[1][0]==fence[0] and len(marker[1])>=len(fence): protected.append((opening,offset+len(line)));fence=None
        offset+=len(line)
    if fence: protected.append((opening,len(body)))
    protected.extend((m.start(),m.end()) for m in re.finditer(r'`+[^`]*`+|<!--.*?-->|\{/\*.*?\*/\}|(?m:^(?: {4}|\t)[^\n]*$)',body,re.S))
    syntax=syntax_ranges(body,protected)
    link_attributes=[]
    for a,b,reason in syntax:
        if reason=='组件或 HTML 标签、属性':link_attributes.extend(attribute_text_ranges(body,a,b,{'href','to'}))
    prefix=base_url.rstrip('/')
    def replace(match):
        if any(match.start()<b and match.end()>a for a,b in protected): return match[0]
        start,end=match.span('url')
        for a,b,reason in syntax:
            if start<b and end>a:
                if reason!='组件或 HTML 标签、属性' or not any(x<=start and end<=y for x,y in link_attributes): return match[0]
        url=match['url'];parsed=urlsplit(url)
        if parsed.scheme or parsed.netloc:return match[0]
        path=parsed.path;lead=''
        if prefix and path.startswith(prefix+'/'): path=path[len(prefix):];lead=prefix
        target=aliases.get(path.rstrip('/') or '/')
        if target not in targets:return match[0]
        new=urlunsplit(('', '',lead+targets[target],parsed.query,parsed.fragment))
        return match[0][:match.start('url')-match.start()]+new+match[0][match.end('url')-match.start():]
    pattern=r'(?:\]\(\s*<?|\b(?:href|to)\s*=\s*\{?\s*["\']|(?m:^[ \t]{0,3}\[[^\]]+\]:[ \t]*<?))(?P<url>/[^\s)<>"\'}]*)'
    return re.sub(pattern,replace,body)
