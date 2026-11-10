import {useLayoutEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import type {TextMatch} from './articleSearchIndex';

/** A noninteractive backdrop: textarea remains the only editable source. */
export default function SourceSearchHighlights({area,matches,current}:{area:HTMLTextAreaElement;matches:TextMatch[];current:number}){
 const mirror=useRef<HTMLDivElement>(null);
 const host=area.parentElement?.querySelector<HTMLElement>('.source-search-highlights');
 useLayoutEffect(()=>{
  if(!host||!mirror.current)return;
  let alive=true;
  const scroll=()=>{if(mirror.current)mirror.current.style.transform=`translate(${-area.scrollLeft}px,${-area.scrollTop}px)`;};
  const sync=()=>{
   const target=mirror.current;if(!target)return;const style=getComputedStyle(area);
   for(const key of ['font-family','font-size','font-weight','font-style','font-variant','line-height','letter-spacing','word-spacing','padding','text-indent','text-align','text-transform','direction','tab-size','word-break'])target.style.setProperty(key,style.getPropertyValue(key));
   target.style.width=area.clientWidth+'px';target.style.whiteSpace=area.wrap==='off'?'pre':'pre-wrap';
   Object.assign(host.style,{top:area.offsetTop+area.clientTop+'px',left:area.offsetLeft+area.clientLeft+'px',width:area.clientWidth+'px',height:area.clientHeight+'px'});scroll();
  };
  sync();const observer=new ResizeObserver(sync);observer.observe(area);area.addEventListener('scroll',scroll,{passive:true});window.addEventListener('resize',sync);
  void document.fonts?.ready.then(()=>{if(alive)sync();});
  return()=>{alive=false;observer.disconnect();area.removeEventListener('scroll',scroll);window.removeEventListener('resize',sync);};
 },[area,host,matches]);
 if(!host||!matches.length)return null;
 const text=area.value,parts:React.ReactNode[]=[];let offset=0;
 matches.forEach((match,i)=>{parts.push(text.slice(offset,match.from));parts.push(<mark key={i} className={i===current?'source-search-current':''} data-current={i===current?'true':undefined}>{text.slice(match.from,match.to)}</mark>);offset=match.to;});
 parts.push(text.slice(offset));if(text.endsWith('\n'))parts.push(' ');
 return createPortal(<div ref={mirror} className="source-search-text">{parts}</div>,host);
}
