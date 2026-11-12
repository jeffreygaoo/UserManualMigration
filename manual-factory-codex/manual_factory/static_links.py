"""Normalize deployed Markdown asset URLs back to Docusaurus source paths."""
import re
from urllib.parse import unquote, urlsplit
from .replacement_protection import syntax_ranges


def normalize_static_links(body,base_url,resources):
    prefix=base_url.rstrip('/')
    if not prefix or prefix=='/' or prefix+'/' not in body:return body
    protected=[];offset=0;fence=None;opening=0
    for line in body.splitlines(keepends=True):
        marker=re.match(r'^\s*(?:>\s*)*(`{3,}|~{3,})',line)
        if marker:
            if fence is None:fence=marker[1];opening=offset
            elif marker[1][0]==fence[0] and len(marker[1])>=len(fence):protected.append((opening,offset+len(line)));fence=None
        offset+=len(line)
    if fence:protected.append((opening,len(body)))
    protected.extend((m.start(),m.end()) for m in re.finditer(r'`+[^`]*`+|(?m:^(?: {4}|\t)[^\n]*$)',body))
    # Preserve JS, JSX attributes, comments and literal examples. Only Markdown
    # destinations have Docusaurus's automatic baseUrl handling.
    pattern=r'(?:!?\[[^\]\n]*\]\(\s*<?|(?m:^[ \t]{0,3}\[[^\]]+\]:[ \t]*<?))(?P<url>/[^\s)<>"\']*)'
    destinations=[m.span('url') for m in re.finditer(pattern,body)]
    # Mask angle-wrapped Markdown destinations while lexing so </help/...>
    # is not mistaken for a closing JSX tag.
    masked=[(max(0,a-1) if body[a-1:a]=='<' else a,b+1 if body[b:b+1]=='>' else b) for a,b in destinations]
    protected.extend((a,b) for a,b,reason in syntax_ranges(body,protected+masked) if reason!='代码、图片、链接地址或变量占位符')
    def replace(match):
        start,end=match.span('url')
        if any(start<b and end>a for a,b in protected):return match[0]
        leading=body[:match.start()]
        if (len(leading)-len(leading.rstrip('\\')))%2:return match[0]
        url=match['url'];parsed=urlsplit(url)
        if parsed.scheme or parsed.netloc or not parsed.path.startswith(prefix+'/'):return match[0]
        path=unquote(parsed.path)
        # An actual static/help/... file takes precedence over a legacy /help URL.
        if 'static/'+path.lstrip('/') in resources:return match[0]
        normalized=parsed.path[len(prefix):]
        if 'static/'+unquote(normalized).lstrip('/') not in resources:return match[0]
        value=normalized+url[len(parsed.path):]
        return match[0][:start-match.start()]+value+match[0][end-match.start():]
    return re.sub(pattern,replace,body)
