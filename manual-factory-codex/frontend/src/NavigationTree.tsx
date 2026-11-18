import {useEffect,useRef,useState} from 'react';
import {ChevronRight,FileText,Folder} from 'lucide-react';
import type {Chapter,NavigationNode} from './types';

export default function NavigationTree({nodes,selected,query,filter,onChoose,onDrop,canDrag=false}:{nodes:NavigationNode[];selected?:string;query:string;filter:string;onChoose:(c:Chapter)=>void;onDrop?:(source:string,target:Chapter)=>void;canDrag?:boolean}){
    const [collapsed,setCollapsed]=useState<Set<string>>(new Set()),root=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        const target=nodes.find(n=>n.doc_id===selected);if(!target)return;
        const parents=new Set<string>();let current=target;
        while(current.parent_id){parents.add(current.parent_id);const next=nodes.find(n=>n.id===current.parent_id);if(!next)break;current=next;}
        setCollapsed(previous=>new Set([...previous].filter(id=>!parents.has(id))));
        requestAnimationFrame(()=>root.current?.querySelector('.tree-document.active')?.scrollIntoView({block:'nearest'}));
    },[nodes,selected]);
    const matched=new Set(nodes.filter(n=>n.kind==='article'&&n.title.toLowerCase().includes(query.toLowerCase())&&(filter==='all'||filter==='removed'&&n.state==='removed'||filter==='custom'&&['added','overridden'].includes(n.state))).map(n=>n.id));
    const visible=new Set(matched);
    for(const id of matched){let n=nodes.find(n=>n.id===id);while(n?.parent_id){visible.add(n.parent_id);n=nodes.find(p=>p.id===n!.parent_id);}}
    function toggle(id:string){setCollapsed(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);return next;});}
    function render(parent:string|null=null):React.ReactNode{return nodes.filter(n=>n.parent_id===parent&&visible.has(n.id)).map(n=>{
        const hasChildren=nodes.some(c=>c.parent_id===n.id&&visible.has(c.id)),isOpen=!collapsed.has(n.id)||!!query;
        return <div key={n.id} className="navigation-node"><div className="navigation-row">
            {hasChildren?<button className="navigation-toggle" aria-label={(isOpen?'收起':'展开')+n.title} aria-expanded={isOpen} onClick={()=>toggle(n.id)}><ChevronRight size={14} style={{transform:isOpen?'rotate(90deg)':undefined}}/></button>:<span className="navigation-toggle"/>}
            {n.kind==='article'?<button className={'tree-document '+(selected===n.doc_id?'active ':'')+(n.state==='removed'?'removed':'')} draggable={canDrag&&n.state!=='removed'} onDragStart={e=>e.dataTransfer.setData('text/plain',n.doc_id!)} onDragOver={e=>{if(canDrag)e.preventDefault();}} onDrop={e=>{e.preventDefault();if(canDrag)onDrop?.(e.dataTransfer.getData('text/plain'),{id:n.doc_id!,title:n.title,file:n.file!,slug:n.slug!,state:n.state});}} onClick={()=>onChoose({id:n.doc_id!,title:n.title,file:n.file!,slug:n.slug!,state:n.state})} title={n.path.join(' / ')}><FileText size={15}/><span>{n.title}</span>{n.state!=='inherited'&&<i className={'state-dot '+n.state}/>}</button>:<button className="navigation-group" onClick={()=>toggle(n.id)}><Folder size={15}/>{n.title}</button>}
        </div>{hasChildren&&isOpen&&<div className="navigation-children">{render(n.id)}</div>}</div>;
    });}
    return <div ref={root} className="project-navigation" aria-label="手册章节目录">{render()}</div>;
}
