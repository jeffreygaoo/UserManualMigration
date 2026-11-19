import {useEffect,useRef,useState,useMemo} from 'react';
import {ChevronRight,FileText,Folder,GripVertical} from 'lucide-react';
import type {Chapter,NavigationNode} from './types';

import {navigationIndex,visibleNavigation,flatNavigation} from './navigationIndex';
import VirtualNavigationRows from './VirtualNavigationRows';
type DropPlacement='before'|'after';

export function revealInsideTree(root:HTMLDivElement|null){
    const item=root?.querySelector<HTMLElement>('.tree-document.active');
    const container=root?.closest<HTMLElement>('.tree-scroll');
    if(!item||!container)return;
    const itemRect=item.getBoundingClientRect(),containerRect=container.getBoundingClientRect();
    if(itemRect.top<containerRect.top)container.scrollTop-=containerRect.top-itemRect.top;
    else if(itemRect.bottom>containerRect.bottom)container.scrollTop+=itemRect.bottom-containerRect.bottom;
}

export default function NavigationTree({nodes,selected,query,filter,onChoose,onDropNode,canDrag=false}:{nodes:NavigationNode[];selected?:string;query:string;filter:string;onChoose:(c:Chapter)=>void;onDropNode?:(payload:string,target:NavigationNode,placement:DropPlacement)=>void;canDrag?:boolean}){
    const [collapsed,setCollapsed]=useState<Set<string>>(new Set()),[dropHint,setDropHint]=useState<{id:string;placement:DropPlacement}|null>(null),root=useRef<HTMLDivElement>(null);
    const index=useMemo(()=>navigationIndex(nodes),[nodes]);
    useEffect(()=>{
        const target=nodes.find(n=>n.doc_id===selected);if(!target)return;
        const parents=new Set<string>();let current=target;
        while(current.parent_id){parents.add(current.parent_id);const next=index.byId.get(current.parent_id);if(!next)break;current=next;}
        setCollapsed(previous=>new Set([...previous].filter(id=>!parents.has(id))));
    },[nodes,selected]);
    useEffect(()=>{
        const frame=requestAnimationFrame(()=>revealInsideTree(root.current));
        return()=>cancelAnimationFrame(frame);
    },[selected]);
    const visible=useMemo(()=>visibleNavigation(index,new Set(nodes.filter(n=>n.kind==='article'&&n.title.toLowerCase().includes(query.toLowerCase())&&(filter==='all'||filter==='removed'&&n.state==='removed'||filter==='custom'&&['added','overridden'].includes(n.state))).map(n=>n.id))),[index,nodes,query,filter]);
    const rows=useMemo(()=>flatNavigation(index,collapsed,visible,!!query),[index,collapsed,visible,query]);
    // Reordering depends on contiguous sibling indexes; search and filter views must not mutate order.
    const sortable=canDrag&&!query.trim()&&filter==='all';
    function toggle(id:string){setCollapsed(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);return next;});}
    function rowProps(n:NavigationNode):React.HTMLAttributes<HTMLButtonElement>{
        if(!sortable||!onDropNode)return {};
        return {
            onDragOver:e=>{e.preventDefault();e.dataTransfer.dropEffect='move';const rect=(e.currentTarget as HTMLElement).getBoundingClientRect();const placement:DropPlacement=e.clientY<rect.top+rect.height/2?'before':'after';setDropHint(previous=>previous?.id===n.id&&previous.placement===placement?previous:{id:n.id,placement});},
            onDragLeave:()=>setDropHint(previous=>previous?.id===n.id?null:previous),
            onDrop:e=>{e.preventDefault();setDropHint(null);const payload=e.dataTransfer.getData('text/plain');if(payload){const rect=e.currentTarget.getBoundingClientRect();onDropNode(payload,n,e.clientY<rect.top+rect.height/2?'before':'after');}},
        };
    }
    function renderRow(n:NavigationNode):React.ReactNode{
        const hasChildren=(index.children.get(n.id)||[]).some(c=>visible.has(c.id)),isOpen=!collapsed.has(n.id)||!!query;
        const hint=dropHint?.id===n.id?dropHint.placement:'';
        return <div key={n.id} className={'navigation-node'+(hint?' drop-'+hint:'')}><div className={'navigation-row'+(hint?' drop-'+hint:'')}>
            {hasChildren?<button type="button" className="navigation-toggle" aria-label={(isOpen?'收起':'展开')+n.title} aria-expanded={isOpen} onClick={()=>toggle(n.id)}><ChevronRight size={14} style={{transform:isOpen?'rotate(90deg)':undefined}}/></button>:<span className="navigation-toggle"/>}
            {n.kind==='article'
                ?<button type="button" className={'tree-document '+(selected===n.doc_id?'active ':'')+(n.state==='removed'?'removed':'')} draggable={sortable&&n.state!=='removed'} onDragStart={e=>e.dataTransfer.setData('text/plain',n.doc_id!)} {...rowProps(n)} onClick={()=>onChoose({id:n.doc_id!,title:n.title,file:n.file!,slug:n.slug!,state:n.state})} title={n.path.join(' / ')}><FileText size={15}/><span>{n.title}</span>{n.state!=='inherited'&&<i className={'state-dot '+n.state}/>}<GripVertical size={12} className="drag-grip"/></button>
                :<button type="button" className="tree-document navigation-group" draggable={sortable} onDragStart={e=>e.dataTransfer.setData('text/plain','group:'+n.id)} {...rowProps(n)} onClick={()=>toggle(n.id)} aria-expanded={isOpen} title={n.path.join(' / ')+'（拖动调整同级位置）'}><Folder size={15}/><span>{n.title}</span><GripVertical size={12} className="drag-grip"/></button>}
        </div></div>;}
    return <div ref={root} className="project-navigation" aria-label="手册章节目录"><VirtualNavigationRows rows={rows} activeId={nodes.find(n=>n.doc_id===selected)?.id} revealKey={(()=>{const n=nodes.find(n=>n.doc_id===selected);return n?`${n.id}:${n.path.join('/')}`:undefined;})()} renderRow={renderRow}/></div>;
}
