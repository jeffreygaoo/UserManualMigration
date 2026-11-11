"""Resolve static article image references without running MDX or JS."""
import re
from .overlay import resolve_resource
from .parser import without_code
from .parser import frontmatter
from .errors import FactoryError


def all_drafts(baseline,config):
    """Include removed articles without imposing delivery-only slug uniqueness."""
    originals={d['id']:dict(d) for d in baseline['documents']}
    documents={key:dict(value) for key,value in originals.items()}
    for op in config.get('operations',[]):
        identifier=op['doc_id']
        if op['op']=='ADD':
            meta,body=frontmatter(op['content'])
            documents[identifier]=dict(id=identifier,file=op['file'],title=meta.get('title','新增章节'),body=body,meta=meta)
        elif op['op']=='OVERRIDE':
            meta,body=frontmatter(op['content'])
            documents[identifier]={**documents[identifier],'body':body,'title':meta.get('title',documents[identifier]['title']),'meta':{**documents[identifier].get('meta',{}),**meta}}
        elif op['op']=='RESTORE' and identifier in originals: documents[identifier]=dict(originals[identifier])
    return list(documents.values())


def usage_report(baseline,config,version):
    included={d['id'] for d in baseline['documents'] if d.get('module') not in config.get('remove_modules',[])}
    for op in config.get('operations',[]):
        if op['op'] in ('ADD','RESTORE'):included.add(op['doc_id'])
        elif op['op']=='REMOVE':included.discard(op['doc_id'])
    included-=set(config.get('excluded_document_ids',[]))
    chapters=[];usage={}
    for document in all_drafts(baseline,config):
        chapters.append(dict(id=document['id'],title=document['title'],file=document['file'],included=document['id'] in included))
        for resource in sorted(image_resources(document,baseline.get('base_url','/'))):
            usage.setdefault(resource,[]).append(document['id'])
    return dict(edit_version=version,chapters=chapters,by_resource=usage)


def image_resources(document,base_url='/'):
    body=without_code(document['body'])
    body=re.sub(r'<!--.*?-->|\{/\*.*?\*/\}', '',body,flags=re.S)
    urls=[]
    for match in re.finditer(r'!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))',body): urls.append(match[1] or match[2])
    definitions={re.sub(r'\s+',' ',key).casefold():angle or plain for key,angle,plain in re.findall(r'(?m)^\s*\[([^\]]+)\]:\s*(?:<([^>\n]+)>|([^\s]+))',body)}
    for alt,label in re.findall(r'!\[([^\]]*)\]\[([^\]]*)\]',body):
        key=re.sub(r'\s+',' ',label or alt).casefold()
        if key in definitions: urls.append(definitions[key])
    for match in re.finditer(r'\bsrc\s*=\s*(?:["\']([^"\']+)["\']|\{\s*["\']([^"\']+)["\']\s*\})',body): urls.append(match[1] or match[2])
    imports=dict(re.findall(r'(?m)^\s*import\s+(\w+)\s+from\s+["\']([^"\']+)["\']',body))
    for name in re.findall(r'\bsrc\s*=\s*\{\s*(\w+)\s*\}',body):
        if name in imports: urls.append(imports[name])
    urls.extend(re.findall(r'\bsrc\s*=\s*\{\s*require\(\s*["\']([^"\']+)["\']\s*\)',body))
    resources=set()
    for url in urls:
        try: resource=resolve_resource(document['file'],url,base_url)
        except FactoryError: continue
        if resource: resources.add(resource)
    return resources
