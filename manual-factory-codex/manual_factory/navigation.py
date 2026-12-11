"""Project navigation independent of Markdown paths; no filesystem or image reads."""
import copy
import hashlib
import json
import re
from .errors import FactoryError
from .timing import timed
from .preview_cache import BoundedCache
from .storage import canonical,digest

_cache=BoundedCache(16*1024**2,32)


def fail(code,message):raise FactoryError('NAVIGATION_'+code,message)


def article_id(doc_id):return 'nav_'+doc_id


def _derive_from_explicit(documents, explicit_sidebar):
    by_native = {d.get('native_id'): d for d in documents if d.get('native_id')}
    nodes = []
    positions = {}
    placed = set()

    def add_node(node):
        parent = node['parent_id']
        node['position'] = positions.get(parent, 0)
        positions[parent] = node['position'] + 1
        nodes.append(node)

    def walk(items, parent=None, path_key=''):
        for idx, item in enumerate(items):
            if isinstance(item, str):
                doc = by_native.get(item)
                if doc and doc['id'] not in placed:
                    placed.add(doc['id'])
                    add_node(dict(id=article_id(doc['id']), kind='article', doc_id=doc['id'], parent_id=parent))
            elif isinstance(item, dict) and item.get('type') == 'doc':
                doc = by_native.get(item.get('id'))
                if doc and doc['id'] not in placed:
                    placed.add(doc['id'])
                    add_node(dict(id=article_id(doc['id']), kind='article', doc_id=doc['id'], parent_id=parent))
            elif isinstance(item, dict) and item.get('type') == 'category':
                link = item.get('link')
                linked_doc = by_native.get(link.get('id')) if isinstance(link, dict) and link.get('type') == 'doc' else None
                if linked_doc and linked_doc['id'] not in placed:
                    placed.add(linked_doc['id'])
                    ident = article_id(linked_doc['id'])
                    add_node(dict(id=ident, kind='article', doc_id=linked_doc['id'], parent_id=parent))
                    walk(item.get('items', []), ident, f'{path_key}/{idx}')
                else:
                    label = item.get('label', f'分组 {idx + 1}')
                    sig = f'explicit:{path_key}/{idx}:{label}'
                    ident = 'nav_group_' + hashlib.sha256(sig.encode()).hexdigest()[:24]
                    add_node(dict(id=ident, kind='group', parent_id=parent, title=label, source_path='docs'))
                    walk(item.get('items', []), ident, f'{path_key}/{idx}')

    walk(explicit_sidebar)
    for d in documents:
        if d['id'] not in placed:
            placed.add(d['id'])
            add_node(dict(id=article_id(d['id']), kind='article', doc_id=d['id'], parent_id=None))
    return dict(version=1, nodes=nodes)


def derive(documents,baseline):
    if baseline.get('sidebar_mode')=='explicit' and isinstance(baseline.get('explicit_sidebar'),list):
        return _derive_from_explicit(documents,baseline['explicit_sidebar'])
    from .word_outline import outline
    categories=baseline.get('categories',{})
    files={path+'/_category_.json':json.dumps(value).encode() for path,value in categories.items()}
    rows=outline(documents,files) if documents else []
    nodes=[];stack={0:None};positions={}
    for row_index,row in enumerate(rows):
        level=row['_word_level'];parent=stack[level-1]
        is_group=row.get('_directory',False)
        # Legacy scope allowed removing an intro while keeping its children.
        # Preserve that selection using a pure folder wrapper; never silently
        # revive the excluded intro or hide its included descendants.
        if not is_group and row.get('state')=='removed':
            following=[]
            for child in rows[row_index+1:]:
                if child['_word_level']<=level:break
                following.append(child)
            if any(not c.get('_directory') and c.get('state')!='removed' for c in following):
                path=row['file'].rsplit('/',1)[0]
                ident='nav_group_'+hashlib.sha256((path+'/_category_.json').encode()).hexdigest()[:24]
                nodes.append(dict(id=ident,kind='group',parent_id=parent,position=positions.get(parent,0),title=row['title'],source_path=path))
                positions[parent]=positions.get(parent,0)+1;stack[level]=ident
                nodes.append(dict(id=article_id(row['id']),kind='article',doc_id=row['id'],parent_id=ident,position=0))
                positions[ident]=1
                continue
        ident='nav_group_'+hashlib.sha256(row['file'].encode()).hexdigest()[:24] if is_group else article_id(row['id'])
        node=dict(id=ident,kind='group' if is_group else 'article',parent_id=parent,position=positions.get(parent,0))
        if is_group:node.update(title=row['title'],source_path=row['file'].rsplit('/',1)[0])
        else:node['doc_id']=row['id']
        nodes.append(node);positions[parent]=positions.get(parent,0)+1;stack[level]=ident
    return dict(version=1,nodes=nodes)


def children(nav,parent=None):return sorted((n for n in nav['nodes'] if n['parent_id']==parent),key=lambda n:(n['position'],n['id']))


def descendants(nav,ident):
    found={ident};pending=[ident];by_parent={}
    for n in nav['nodes']:by_parent.setdefault(n['parent_id'],[]).append(n['id'])
    while pending:
        for child in by_parent.get(pending.pop(),[]):
            if child in found:fail('CYCLE','目录不能包含循环关系')
            found.add(child);pending.append(child)
    return found


def validate(nav,documents):
    if nav.get('version')!=1 or not isinstance(nav.get('nodes'),list):fail('INVALID','目录版本或格式无效')
    nodes=nav['nodes'];lookup={n['id']:n for n in nodes};docs={d['id']:d for d in documents}
    if len(nodes)>20000 or len(lookup)!=len(nodes):fail('INVALID','目录节点过多或重复')
    linked=[]
    for n in nodes:
        if n['kind'] not in ('group','article') or not isinstance(n['position'],int) or isinstance(n['position'],bool) or n['position']<0:fail('INVALID','目录节点无效')
        if n['parent_id'] is not None and n['parent_id'] not in lookup:fail('TARGET_INVALID','目标父级不存在')
        if n['kind']=='article':
            if n.get('doc_id') not in docs:fail('INVALID','目录关联文章不存在')
            linked.append(n['doc_id'])
        seen=set();current=n;level=0
        while current:
            if current['id'] in seen:fail('CYCLE','不能移动到自身或下级章节')
            seen.add(current['id']);level+=1
            if level>9:fail('DEPTH','目录超过九级，请减少嵌套')
            current=lookup.get(current['parent_id'])
        if n['kind']=='article' and docs[n['doc_id']]['state']!='removed':
            parent=lookup.get(n['parent_id'])
            while parent:
                if parent['kind']=='article' and docs[parent['doc_id']]['state']=='removed':fail('TARGET_INVALID','请一并纳入父章节，或先将下级文章移出')
                parent=lookup.get(parent['parent_id'])
        if n['kind']=='article':
            from .parser import without_code
            body=without_code(docs[n['doc_id']].get('body',''))
            first=re.match(r'^\s*#{1,6}\s+([^\n]+)\n?',body)
            if first and first[1].strip().rstrip('#').strip()==docs[n['doc_id']]['title'].strip():body=body[first.end():]
            # Renderer shifts the shallowest body heading directly below article.
            levels=[len(m[1]) for m in re.finditer(r'^ {0,3}(#{1,6})\s+\S',body,re.M)]
            levels += [1 if m[1][0]=='=' else 2 for m in re.finditer(r'^.+\n {0,3}([=-]{3,})\s*$',body,re.M)]
            if levels and level+max(levels)-min(levels)+1>9:fail('DEPTH','文章“'+docs[n['doc_id']]['title']+'”的正文标题超过Word九级限制')
    if len(set(linked))!=len(linked) or set(linked)!=set(docs):fail('INVALID','目录文章存在遗漏或重复')
    return nav


def resolve(documents,baseline,config):
    nav=copy.deepcopy(config.get('navigation')) if config.get('navigation') else derive(documents,baseline)
    known={n.get('doc_id') for n in nav['nodes']}
    # Newly added documents retain a stable storage path, and get one nav node.
    fresh=[d for d in documents if d['id'] not in known]
    if fresh:
        generated=derive(documents,baseline);groups={n.get('source_path'):n for n in nav['nodes'] if n['kind']=='group'}
        generated_lookup={n['id']:n for n in generated['nodes']}
        for d in fresh:
            seed=next(n for n in generated['nodes'] if n.get('doc_id')==d['id'])
            parent=seed['parent_id'];existing={n['id'] for n in nav['nodes']}
            missing=[];ancestor=parent
            while ancestor and ancestor not in existing:
                generated_parent=generated_lookup.get(ancestor)
                if not generated_parent or generated_parent['kind']!='group':break
                missing.append(generated_parent);ancestor=generated_parent['parent_id']
            for generated_parent in reversed(missing):
                restored=dict(generated_parent,parent_id=ancestor if ancestor in existing else None)
                restored['position']=len(children(nav,restored['parent_id']))
                nav['nodes'].append(restored);existing.add(restored['id']);ancestor=restored['id'];groups[restored['source_path']]=restored
            if parent not in existing:parent=None
            if seed['parent_id'] in generated_lookup:
                source=generated_lookup[seed['parent_id']].get('source_path')
                if source in groups:parent=groups[source]['id']
            node=dict(seed,parent_id=parent,position=len(children(nav,parent)))
            nav['nodes'].append(node)
    return validate(nav,documents)


def move(nav,documents,values):
    nav=copy.deepcopy(nav);lookup={n['id']:n for n in nav['nodes']};ident=values['node_id'];parent=values.get('target_parent_id')
    if ident not in lookup or (parent is not None and parent not in lookup):fail('TARGET_INVALID','文章或目标父级不存在')
    moving=lookup[ident];affected=descendants(nav,ident);docs={d['id']:d for d in documents}
    if parent in affected:fail('CYCLE','不能移动到自身或下级章节')
    if moving['kind']=='article' and docs[moving['doc_id']]['state']=='removed':fail('TARGET_INVALID','请先恢复文章再移动')
    if parent and lookup[parent]['kind']=='article' and docs[lookup[parent]['doc_id']]['state']=='removed':fail('TARGET_INVALID','不能移入已移出交付范围的父章节')
    placement=values['placement'];anchor=values.get('anchor_id')
    if placement not in ('first','last','before','after'):fail('ANCHOR_INVALID','插入位置无效')
    siblings=[n for n in children(nav,parent) if n['id']!=ident]
    if placement in ('before','after'):
        if anchor not in {n['id'] for n in siblings}:fail('ANCHOR_INVALID','参照章节不属于目标父级')
        index=next(i for i,n in enumerate(siblings) if n['id']==anchor)+(placement=='after')
    else:
        if anchor is not None:fail('ANCHOR_INVALID','最前或最后不需要参照章节')
        index=0 if placement=='first' else len(siblings)
    old=moving['parent_id'];moving['parent_id']=parent;siblings.insert(index,moving)
    for i,n in enumerate(siblings):n['position']=i
    if old!=parent:
        for i,n in enumerate(children(nav,old)):n['position']=i
    validate(nav,documents)
    return nav,affected


def subtree_stats(nav,documents,ident):
    """Derived descendant counts for directory dialogs; never stored as a second copy."""
    docs={d['id']:d for d in documents};ids=descendants(nav,ident)-{ident}
    directories=articles=included=0
    for n in nav['nodes']:
        if n['id'] not in ids:continue
        if n['kind']=='group':directories+=1
        else:
            articles+=1
            if docs[n['doc_id']]['state']!='removed':included+=1
    return dict(directories=directories,articles=articles,included=included,excluded=articles-included)


def present(nav,documents):
    lookup={n['id']:n for n in nav['nodes']};docs={d['id']:d for d in documents};result=[]
    # Directory entries prefer an explicit sidebar label, falling back to the article title.
    def title(n):
        if n['kind']=='article':
            d=docs[n['doc_id']]
            return d.get('meta',{}).get('sidebar_label') or d['title']
        return n['title']
    by_parent={}
    for node in nav['nodes']:by_parent.setdefault(node['parent_id'],[]).append(node)
    for siblings in by_parent.values():siblings.sort(key=lambda n:(n['position'],n['id']))
    def walk(parent=None,path=()):
        for n in by_parent.get(parent,()):
            labels=(*path,title(n));d=docs.get(n.get('doc_id'),{})
            result.append(dict(n,title=title(n),state=d.get('state','inherited'),path=list(labels),depth=len(labels),can_parent=d.get('state')!='removed'))
            walk(n['id'],labels)
    walk();return result


def active_outline(nav,documents):
    docs={d['id']:d for d in documents};rows=[]
    for n in present(nav,documents):
        if n['kind']=='article' and docs[n['doc_id']]['state']!='removed':
            rows.append(dict(docs[n['doc_id']],_word_level=n['depth'],_article_title=docs[n['doc_id']]['title']))
        elif n['kind']=='group':
            active=descendants(nav,n['id'])
            if any(article_id(d['id']) in active for d in documents if d['state']!='removed'):
                rows.append(dict(id=n['id'],title=n['title'],body='',file=n.get('source_path','docs')+'/_category_.json',slug='',module=n['path'][0],sha256='',_directory=True,_word_level=n['depth']))
    return rows


def freeze(nav,documents):
    active={d['id'] for d in documents};lookup={n['id']:n for n in nav['nodes']};retained=set()
    for n in nav['nodes']:
        if n.get('doc_id') not in active:continue
        current=n
        while current:
            retained.add(current['id']);current=lookup.get(current['parent_id'])
    return dict(version=1,nodes=[copy.deepcopy(n) for n in nav['nodes'] if n['id'] in retained])


def sidebar(nav,documents,baseline,files):
    """Generate data-only JS. Never evaluate imported source code."""
    from pathlib import PurePosixPath
    from .storage import safe_relative
    name=baseline['sidebar_file'];source=files[name].decode('utf-8-sig')
    source=re.sub(r'/\*[\s\S]*?\*/|//[^\n]*','',source)
    match=re.search(r'["\']?([A-Za-z_]\w*)["\']?\s*:\s*\[',source)
    if not match:fail('SIDEBAR_UNSUPPORTED','无法识别原侧边栏名称')
    docs={d['id']:d for d in documents};ids={}
    for d in documents:
        native=d.get('native_id')
        if not isinstance(native,str) or not native or native in ids.values():fail('SIDEBAR_UNSUPPORTED','原生文档 ID 缺失或重复')
        ids[d['id']]=native
    def items(parent=None):
        result=[]
        for n in children(nav,parent):
            nested=items(n['id'])
            if n['kind']=='article':
                d=docs[n['doc_id']];ident=ids[d['id']]
                if nested:result.append(dict(type='category',label=d['meta'].get('sidebar_label') or d['title'],link=dict(type='doc',id=ident),items=nested))
                else:result.append(dict(type='doc',id=ident))
            elif nested:
                category=baseline.get('categories',{}).get(n.get('source_path'),{})
                entry=dict(type='category',label=n['title'],items=nested)
                for k in ('collapsed','collapsible'):
                    if isinstance(category.get(k),bool):entry[k]=category[k]
                link=category.get('link')
                if isinstance(link,dict) and link.get('type') not in ('generated-index',None):fail('SIDEBAR_UNSUPPORTED','目录链接需要专用适配：'+n['title'])
                if isinstance(link,dict) and link.get('type')=='generated-index':
                    # Keep only supported data fields, not arbitrary expressions.
                    entry['link']={k:v for k,v in link.items() if k in ('type','title','description','slug','keywords','image')}
                result.append(entry)
        return result
    payload=json.dumps({match[1]:items()},ensure_ascii=False,indent=2)
    return ('// Generated from the immutable project navigation snapshot.\n'+('module.exports = ' if re.search(r'\bmodule\.exports\s*=',source) else 'export default ')+payload+';\n').encode()


@timed('structure_index')
def load(service,project,raw):
    key=(str(service.settings.storage),project['id'],project['edit_version'],digest(raw.encode()),digest(canonical(project['config'])))
    return copy.deepcopy(_cache.get_or_create(key,lambda:_load(project,raw),lambda value:len(canonical(value))))


def _load(project,raw):
    """Retain removed/new articles without loading source files or image blobs."""
    from .overlay import merge
    baseline=json.loads(raw);config=copy.deepcopy(project['config']);config.pop('navigation',None)
    files={k:b'' for k in baseline['files']}
    active,_=merge(baseline,files,config,render=False,structure_only=True)
    included={d['id'] for d in active['documents']}
    config['operations']=[op for op in config.get('operations',[]) if op['op']!='REMOVE']
    config['excluded_document_ids']=[];config['remove_modules']=[]
    full,_=merge(baseline,files,config,render=False,structure_only=True)
    documents=full['documents']
    for d in documents:
        if d['id'] not in included:d['state']='removed'
    nav=resolve(documents,baseline,project['config'])
    return baseline,documents,nav


def response(project,documents,nav):
    docs={d['id']:d for d in documents};nodes=[]
    for n in present(nav,documents):
        d=docs.get(n.get('doc_id'))
        nodes.append(dict(n,**({k:d[k] for k in ('file','slug')} if d else {})))
    return dict(edit_version=project['edit_version'],navigation_version=1,nodes=nodes)


class Navigation:
    def __init__(self,service):self.service=service

    def read(self,actor,pid):
        from .chapter_status import baseline_manifest
        with self.service.db.read(snapshot=True) as con:
            project=self.service._project(con,pid,actor);raw=baseline_manifest(con,project)
        _,docs,nav=load(self.service,project,raw)
        return response(project,docs,nav)

    def move(self,actor,pid,values,preview=False):
        from .chapter_status import baseline_manifest
        from .database import audit,now
        from .settings import Principal
        from .storage import canonical
        service=self.service;expected=values['expected_revision']
        with service.db.read(snapshot=True) as con:
            project=service._project(con,pid,actor,True);raw=baseline_manifest(con,project)
        if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','归档项目不可移动文章')
        if project['edit_version']!=expected:raise FactoryError('REVISION_CONFLICT','项目已变化，请刷新后重试')
        before=copy.deepcopy(project['config']);_,docs,nav=load(service,project,raw)
        moved,affected=move(nav,docs,values)
        old=next(n for n in present(nav,docs) if n['id']==values['node_id'])
        new=next(n for n in present(moved,docs) if n['id']==values['node_id'])
        details=dict(before_path=old['path'],after_path=new['path'],affected_count=len(affected),changed=moved!=nav,edit_version=expected,subtree=subtree_stats(nav,docs,values['node_id']))
        if preview:return details
        with service.db.transaction() as con:
            user=con.execute('SELECT role,active,deleted_at FROM users WHERE id=?',(actor.id,)).fetchone()
            if not user or not user['active'] or user['deleted_at']:raise FactoryError('UNAUTHORIZED','账户已失效')
            fresh_actor=Principal(actor.id,user['role']);fresh=service._project(con,pid,fresh_actor,True)
            if fresh['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','归档项目不可编辑')
            if fresh['edit_version']!=expected or fresh['config']!=before or baseline_manifest(con,fresh)!=raw:raise FactoryError('REVISION_CONFLICT','项目已变化，请刷新后重试')
            if moved!=nav:
                config=copy.deepcopy(before);config['navigation']=moved
                con.execute('UPDATE projects SET config=?,edit_version=?,updated_at=? WHERE id=? AND edit_version=?',(canonical(config).decode(),expected+1,now(),pid,expected))
                service._sync_manual_workspace(con,pid)
                audit(con,actor.id,pid,'project.navigation.move',values['node_id'])
            result=service._project(con,pid,fresh_actor)
        return dict(response(result,docs,moved),move=details)


def synchronize(service,project,raw,operations=()):
    """Persist initial tree only for an explicit structure write or existing tree."""
    config=project['config']
    if not config.get('navigation') and not any(op.get('parent_node_id') for op in operations):return
    _,docs,nav=load(service,project,raw)
    for op in operations:
        if op['op']=='ADD' and op.get('parent_node_id'):
            nav,_=move(nav,docs,dict(node_id=article_id(op['doc_id']),target_parent_id=op['parent_node_id'],placement='last'))
        elif op['op']=='REORDER':
            node=next(n for n in nav['nodes'] if n.get('doc_id')==op['doc_id'])
            siblings=[n for n in children(nav,node['parent_id']) if n['id']!=node['id']]
            index=min(op['position']-1,len(siblings))
            nav,_=move(nav,docs,dict(node_id=node['id'],target_parent_id=node['parent_id'],placement='before' if 0<=index<len(siblings) else 'last',anchor_id=siblings[index]['id'] if 0<=index<len(siblings) else None))
    config['navigation']=nav


def status_operations(service,project,raw,operations):
    """Batch remove/revive nav subtrees while preserving edited text and prior exclusions."""
    config=project['config'];_,docs,nav=load(service,project,raw)
    if not config.get('navigation') and all(len(descendants(nav,article_id(op['doc_id'])))==1 for op in operations):return False
    config['navigation']=nav;excluded=set(config.get('excluded_document_ids',[]));batches=config.setdefault('navigation_removals',[])
    lookup={n['id']:n for n in nav['nodes']};states={d['id']:d['state'] for d in docs}
    for op in operations:
        ident=article_id(op['doc_id'])
        if ident not in lookup:raise FactoryError('DOCUMENT_UNKNOWN','文章不存在')
        if op['op']=='REMOVE':
            ids={lookup[n]['doc_id'] for n in descendants(nav,ident) if lookup[n]['kind']=='article'}
            changed=sorted(d for d in ids if states[d]!='removed' and d not in excluded)
            if changed:batches.append(dict(node_id=ident,doc_ids=changed))
            excluded.update(changed)
            for doc_id in changed:states[doc_id]='removed'
        else:
            if states[op['doc_id']]!='removed':
                # Existing RESTORE on an active standard article resets its
                # content, but never its independently stored nav position.
                config['operations'].append(op)
                continue
            batch=next((b for b in reversed(batches) if b['node_id']==ident),None)
            restored=set(batch['doc_ids']) if batch else {op['doc_id']}
            if batch:batches.remove(batch)
            # Keep OVERRIDE operations; remove old REMOVE markers, not content.
            config['operations']=[x for x in config['operations'] if not(x['op']=='REMOVE' and x['doc_id'] in restored)]
            excluded-=restored
            for doc_id in restored:states[doc_id]='inherited'
    config['excluded_document_ids']=sorted(excluded)
    return True
