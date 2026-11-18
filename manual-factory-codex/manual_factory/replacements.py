"""Literal prose replacement; preview offsets are recomputed before atomic commit."""
import hashlib
import json
import re
from .errors import FactoryError
from .parser import serialize_doc
from .replacement_protection import syntax_ranges,attribute_text_ranges

PROTECTED=re.compile(
    r'(?ms)^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?^[ \t]*\1[^\n]*$'
    r'|`+[^`\n]*`+|!\[[^\]]*\](?:\([^\n]*?\)|\[[^\]]*\])'
    r'|\]\([^\n]*\)|(?<=\])\[[^\]]*\]|(?m:^[ \t]*\[[^\]]+\]:[^\n]*$)'
    r'|(?i:https?://)[^\s<>]+|\{\{[A-Za-z_]\w*\}\}'
    r'|(?m:^(?: {4}|\t)[^\n]*$)')


def protected_ranges(body):
    ranges=[(m.start(),m.end()) for m in PROTECTED.finditer(body)]
    fence=None;offset=0;opening=0
    for line in body.splitlines(keepends=True):
        candidate=re.match(r'^(?:[ \t]*>[ \t]*)*[ \t]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})',line)
        if candidate:
            delimiter=candidate[1]
            if fence is None: fence=delimiter;opening=offset
            elif delimiter[0]==fence[0] and len(delimiter)>=len(fence):
                ranges.append((opening,offset+len(line)));fence=None
        offset+=len(line)
    if fence is not None: ranges.append((opening,len(body)))
    # Markdown code spans may contain line breaks.
    cursor=0
    while cursor<len(body):
        match=re.search(r'`+',body[cursor:])
        if not match: break
        start=cursor+match.start();end=cursor+match.end();delimiter=match[0]
        closing=re.search(r'(?<!`)'+re.escape(delimiter)+r'(?!`)',body[end:])
        if closing:
            cursor=end+closing.end();ranges.append((start,cursor))
        else: cursor=end
    return ranges


def plan(documents,find,replacement,document_ids=None,include_attributes=False,ignore_case=True):
    if include_attributes and any(c in replacement for c in '\"\'&'):
        raise FactoryError('REPLACEMENT_INVALID','Attribute replacement cannot contain quotes or ampersands')
    if not find or find==replacement or '\n' in find or '\r' in find:
        raise FactoryError('REPLACEMENT_INVALID','Find text must be nonempty, single-line and different from replacement')
    if any(c in replacement for c in '\r\n`[]{}<>\\!*_#|~') or any(ord(c)<32 for c in replacement):
        raise FactoryError('REPLACEMENT_INVALID','Replacement must be plain single-line text without Markdown markup')
    selected=None if document_ids is None else set(document_ids)
    if selected is not None and selected-{d['id'] for d in documents}:
        raise FactoryError('DOCUMENT_UNKNOWN','Replacement scope contains an unavailable chapter')
    policy=json.dumps([find,replacement,bool(ignore_case),bool(include_attributes),sorted(selected) if selected is not None else None],ensure_ascii=True,separators=(',',':'))
    matches=[];skipped=[];changes={}
    for document in documents:
        if selected is not None and document['id'] not in selected: continue
        body=document['body']
        protected=syntax_ranges(body,protected_ranges(body))
        attribute_text=[]
        if include_attributes:
            for a,b,reason in protected:
                if reason!='组件或 HTML 标签、属性': continue
                attribute_text.extend(attribute_text_ranges(body,a,b))
        checksum=hashlib.sha256(body.encode()).hexdigest()
        positions=[]
        for match in re.finditer(re.escape(find),body,re.IGNORECASE if ignore_case else 0):
            start,end=match.span();matched_text=match.group(0)
            guard=next((reason for a,b,reason in protected if start<b and end>a),None)
            attribute=any(a<=start and end<=b for a,b in attribute_text)
            if attribute: guard=None
            mid=hashlib.sha256(f'{policy}:{document["id"]}:{start}:{end}:{checksum}'.encode()).hexdigest()
            line_start=body.rfind('\n',0,start)+1
            line_end=body.find('\n',end)
            if line_end<0: line_end=len(body)
            left=body[max(line_start,start-45):start];right=body[end:min(line_end,end+45)]
            if guard:
                skipped.append(dict(doc_id=document['id'],title=document['title'],file=document['file'],
                                    line=body[:start].count('\n')+1,context=left+matched_text+right,reason=guard))
                if len(skipped)>2000: raise FactoryError('REPLACEMENT_LIMIT','More than 2000 protected hits; narrow the chapter scope')
                continue
            matches.append(dict(id=mid,doc_id=document['id'],title=document['title'],file=document['file'],
                                line=body[:start].count('\n')+1,kind='attribute' if attribute else 'prose',prefix=left,suffix=right,matched_text=matched_text,before=left+matched_text+right,after=left+replacement+right))
            positions.append((mid,start,end))
            if len(matches)>2000: raise FactoryError('REPLACEMENT_LIMIT','More than 2000 matches; narrow the chapter scope or search text')
        if positions: changes[document['id']]=(document,positions)
    return {'matches':matches,'skipped':skipped,'chapter_count':len(changes),'ignore_case':ignore_case},changes


def operations(changes,match_ids,replacement):
    selected=set(match_ids)
    known={mid for _,positions in changes.values() for mid,_,_ in positions}
    if not selected or selected-known: raise FactoryError('REPLACEMENT_STALE','Selected matches are unavailable; preview again')
    result=[]
    for identifier,(document,positions) in changes.items():
        body=document['body']
        chosen=[(start,end) for mid,start,end in positions if mid in selected]
        if not chosen: continue
        for start,end in reversed(chosen): body=body[:start]+replacement+body[end:]
        content=serialize_doc(dict(document,body=body))
        if len(content)>1024*1024: raise FactoryError('REPLACEMENT_LIMIT','Resulting chapter exceeds the editing limit')
        result.append(dict(op='OVERRIDE',doc_id=identifier,content=content))
    return result
