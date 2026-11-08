"""Conservative removal from the current project's image library only."""
import json
import re
from pathlib import PurePosixPath
from urllib.parse import quote,unquote
from .image_usage import all_drafts,image_resources
from .replacement_protection import expression_end


def cleanup_plan(baseline,files,config,records):
    documents=all_drafts(baseline,config)
    haystacks=[json.dumps(document,ensure_ascii=False) for document in documents]
    haystacks.append(json.dumps(config.get('variables',{}),ensure_ascii=False))
    references=set();uncertain=False
    for document in documents:
        references.update(image_resources(document,baseline.get('base_url','/')))
        body=document['body']
        imports={name for name,path in re.findall(r'(?m)^\s*import\s+(\w+)\s+from\s+["\']([^"\']+)["\']',body)
                 if re.search(r'\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)',path,re.I)}
        for match in re.finditer(r'\b(?:src|srcSet)\s*=\s*\{',body):
            start=match.end()-1;expression=body[start+1:expression_end(body,start)-1].strip()
            literal=re.fullmatch(r'(["\'])([^"\']*)\1',expression)
            require=re.fullmatch(r'require\(\s*(["\'])([^"\']*)\1\s*\)(?:\.default)?',expression)
            static_require=require and re.search(r'\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)',require[2],re.I)
            if not literal and not static_require and expression not in imports: uncertain=True
        if '/img/projects/' in body and re.search(r'\$\{|["\']\s*\+',body): uncertain=True
        if 'backgroundImage' in body and re.search(r'style\s*=\s*\{',body): uncertain=True
    for path,data in files.items():
        if path.endswith(('.js','.jsx','.ts','.tsx','.css','.json')):
            text=data.decode('utf-8',errors='replace');haystacks.append(text)
            if 'img/projects/' in text: uncertain=True
    candidates=[];protected=[]
    for resource in config.get('project_assets',[]):
        name=PurePosixPath(resource).name
        used=resource in references or any(name in unquote(text) or quote(name) in text for text in haystacks)
        record=records.get(resource,{})
        item=dict(resource=resource,bytes=record.get('bytes',0))
        if used: protected.append(dict(item,reason='文章、元数据或配置中仍有引用（包含未交付文章）'))
        elif uncertain: protected.append(dict(item,reason='存在动态图片引用，暂不能确认可清理'))
        else: candidates.append(item)
    return dict(candidates=candidates,protected=protected,history_preserved=True,physical_bytes_reclaimed=0)
