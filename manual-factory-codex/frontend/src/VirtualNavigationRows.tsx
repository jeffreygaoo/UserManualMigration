import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {NavigationNode} from './types';
const HEIGHT=40,OVERSCAN=8;
/** Window large trees in their existing scroll container; small trees keep all rows. */
export default function VirtualNavigationRows({rows,activeId,revealKey,renderRow}:{rows:NavigationNode[];activeId?:string;revealKey?:string;renderRow:(node:NavigationNode)=>ReactNode}){
    const root=useRef<HTMLDivElement>(null),[viewport,setViewport]=useState({top:0,height:600});
    const lastActive=useRef<{id?:string;key?:string}>({});
    const virtual=rows.length>200;
    useLayoutEffect(()=>{
        const element=root.current,scroll=element?.closest<HTMLElement>('.tree-scroll,.manage-tree');if(!element||!scroll)return;
        const update=()=>{const top=Math.max(0,scroll.scrollTop-(element.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop));setViewport(old=>old.top===top&&old.height===scroll.clientHeight?old:{top,height:scroll.clientHeight});};
        const index=rows.findIndex(n=>n.id===activeId),previous=lastActive.current;
        if(virtual&&activeId&&(previous.id!==activeId||previous.key!==(revealKey||activeId))){
            if(index>=0){const top=index*HEIGHT;if(top<scroll.scrollTop)scroll.scrollTop=top;else if(top+HEIGHT>scroll.scrollTop+scroll.clientHeight)scroll.scrollTop=top+HEIGHT-scroll.clientHeight;}
        }
        lastActive.current={id:activeId,key:revealKey||activeId};
        if(scroll.scrollTop>rows.length*HEIGHT)scroll.scrollTop=0;
        update();scroll.addEventListener('scroll',update,{passive:true});const observer=new ResizeObserver(update);observer.observe(scroll);
        return()=>{scroll.removeEventListener('scroll',update);observer.disconnect();};
    },[rows,activeId,revealKey,virtual]);
    const start=virtual?Math.max(0,Math.floor(viewport.top/HEIGHT)-OVERSCAN):0;
    const end=virtual?Math.min(rows.length,Math.ceil((viewport.top+viewport.height)/HEIGHT)+OVERSCAN):rows.length;
    return <div ref={root} data-total-rows={rows.length}>
        {start>0&&<div aria-hidden="true" style={{height:start*HEIGHT}}/>}
        {rows.slice(start,end).map(node=><div key={node.id} className="navigation-flat-row" style={{height:HEIGHT,paddingLeft:Math.min(node.depth-1,8)*14}}>{renderRow(node)}</div>)}
        {end<rows.length&&<div aria-hidden="true" style={{height:(rows.length-end)*HEIGHT}}/>}
    </div>;
}
