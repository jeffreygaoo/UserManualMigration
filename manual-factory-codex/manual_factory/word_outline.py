"""Derive Word hierarchy from frozen paths and category metadata, never routes."""
import json,re,hashlib
from pathlib import PurePosixPath
from .errors import FactoryError

def clean_title(value):
    return re.sub(r'^\s*(?:\d+(?:\.\d+)+[.]?|\d+[.、)])\s*','',value).strip() or value

def outline(documents,files):
    root={'children':{},'docs':[],'path':'docs'}
    categories={}
    for key,data in files.items():
        if key.startswith('docs/') and key.endswith('/_category_.json'):
            try:categories[str(PurePosixPath(key).parent)]=json.loads(data)
            except (ValueError,UnicodeError):continue
    for d in documents:
        node=root;path='docs'
        for part in PurePosixPath(d['file']).relative_to('docs').parts[:-1]:
            path+='/'+part
            node=node['children'].setdefault(part,{'children':{},'docs':[],'path':path})
        node['docs'].append(d)
    input_order={d['id']:i for i,d in enumerate(documents)}
    def key(d):return d.get('order',[[input_order[d['id']],d['file']]])
    def first(node):return min([key(d) for d in node['docs']]+[first(c) for c in node['children'].values()])
    result=[]
    def walk(node,level):
        intro=None
        if node is not root:
            if level>8:raise FactoryError('WORD_OUTLINE_DEPTH','目录超过Word可用标题层级，请减少目录嵌套')
            category=categories.get(node['path'],{});link=category.get('link',{})
            target=link.get('id') if isinstance(link,dict) and link.get('type')=='doc' else None
            label=category.get('label')
            for d in node['docs']:
                targets={target,str(PurePosixPath(node['path']).relative_to('docs')/target)} if isinstance(target,str) else set()
                if targets.intersection((d.get('native_id'),d.get('meta',{}).get('id'))):intro=d;break
            if intro is None:
                folder_label=re.sub(r'^\d+[-_ ]*','',PurePosixPath(node['path']).name)
                candidates=[d for d in node['docs'] if PurePosixPath(d['file']).stem.lower() in ('index','readme') or clean_title(d['title'])==clean_title(label or folder_label)]
                if len(candidates)==1:intro=candidates[0]
            title=label or (intro['title'] if intro else re.sub(r'^\d+[-_ ]*','',PurePosixPath(node['path']).name)) or PurePosixPath(node['path']).name
            if intro:result.append(dict(intro,title=title,_article_title=intro['title'],_word_level=level))
            else:result.append(dict(id='dir_'+hashlib.sha256(node['path'].encode()).hexdigest()[:20],title=title,body='',file=node['path']+'/_category_.json',slug='',sha256='',module=node['path'].split('/')[1],_word_level=level,_directory=True))
        items=[(key(d),'doc',d) for d in node['docs'] if d is not intro]+[(first(c),'dir',c) for c in node['children'].values()]
        for _,kind,item in sorted(items,key=lambda i:i[0]):
            if kind=='dir':walk(item,level+1)
            else:result.append(dict(item,_word_level=level+1))
    walk(root,0)
    for d in result:
        d.setdefault('_article_title',d['title']);d['title']=clean_title(d['title'])
    if any(d['_word_level']>9 for d in result):raise FactoryError('WORD_OUTLINE_DEPTH','目录超过Word九级标题限制')
    return result
