import {useEffect,useRef,useState,type RefObject} from 'react';
import {Search,ArrowUp,ArrowDown,X} from 'lucide-react';
import {Button} from './ui';
import {articleText,literalMatches,scrollToRange,selectSourceMatch,type TextMatch} from './articleSearchIndex';
import './article-search.css';
import SourceSearchHighlights from './SourceSearchHighlights';
type Found={matches:TextMatch[];ranges:Range[];area:HTMLTextAreaElement|null;truncated:boolean;signature:string};
export default function ArticleSearch({root,mode,content}:{root:RefObject<HTMLDivElement|null>;mode:string;content:string}){
 const [query,setQuery]=useState(''),[sensitive,setSensitive]=useState(false),[active,setActive]=useState(0),[found,setFound]=useState<Found>({matches:[],ranges:[],area:null,truncated:false,signature:''});
 const signature=mode+'\0'+query+'\0'+sensitive;
 const input=useRef<HTMLInputElement>(null),scrollRequested=useRef(false);
 useEffect(()=>{scrollRequested.current=true;setActive(0);},[mode]);
 useEffect(()=>{
  const scope=root.current;if(!scope)return;
  let frame=0;
  const update=()=>{
   const area=scope.querySelector<HTMLTextAreaElement>('textarea'),target=scope.querySelector<HTMLElement>('.rich-document,.preview-document');
   const index=target?articleText(target):null,result=literalMatches(area?area.value:index?.text||'',query,sensitive);
   setFound({...result,area,signature,ranges:index?result.matches.flatMap(m=>{const range=index.range(m);return range?[range]:[];}):[]});
  };
  update();const observer=new MutationObserver(records=>{if(records.every(record=>(record.target.nodeType===Node.ELEMENT_NODE?record.target as Element:record.target.parentElement)?.closest('.source-search-highlights')))return;cancelAnimationFrame(frame);frame=requestAnimationFrame(update);});observer.observe(scope,{subtree:true,childList:true,characterData:true});
  return()=>{observer.disconnect();cancelAnimationFrame(frame);};
 },[root,query,sensitive,mode,content]);
 const total=found.signature===signature?found.matches.length:0,index=total?Math.min(active,total-1):0;
 useEffect(()=>{
  if(found.signature!==signature)return;
  const supported=typeof CSS!=='undefined'&&'highlights' in CSS&&typeof Highlight!=='undefined';
  let fallback:Range|null=null;
  if(supported){CSS.highlights.set('article-search',new Highlight(...found.ranges));CSS.highlights.set('article-search-current',new Highlight(...(found.ranges[index]?[found.ranges[index]]:[])));}
  if(scrollRequested.current&&total){
   if(found.area)selectSourceMatch(found.area,found.matches[index]);
   else if(found.ranges[index]){scrollToRange(found.ranges[index]);if(!supported){const selection=getSelection();selection?.removeAllRanges();fallback=found.ranges[index];selection?.addRange(fallback);}}
   scrollRequested.current=false;
  }
  return()=>{if(supported){CSS.highlights.delete('article-search');CSS.highlights.delete('article-search-current');}else if(fallback){const selection=getSelection();if(selection?.rangeCount&&selection.getRangeAt(0)===fallback)selection.removeAllRanges();}};
 },[found,index,total,signature]);
 useEffect(()=>{
  const center=root.current?.closest('.document-center');if(!center)return;
  const shortcut=(event:Event)=>{const e=event as KeyboardEvent;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'&&!(e.target as Element).closest('[role="dialog"]')){e.preventDefault();input.current?.focus();input.current?.select();}};
  center.addEventListener('keydown',shortcut);return()=>center.removeEventListener('keydown',shortcut);
 },[root]);
 function move(delta:number){if(!total)return;scrollRequested.current=true;setActive((index+delta+total)%total);if(total===1){if(found.area)selectSourceMatch(found.area,found.matches[0]);else if(found.ranges[0])scrollToRange(found.ranges[0]);scrollRequested.current=false;}}
 function clear(){const match=found.matches[index],area=found.area;if(area&&match&&area.selectionStart===match.from&&area.selectionEnd===match.to)area.setSelectionRange(match.to,match.to);setQuery('');}
 return <>{found.area&&<SourceSearchHighlights area={found.area} matches={found.signature===signature?found.matches:[]} current={index}/>}<div className="article-search" role="search" aria-label="当前文章内容搜索"><label><Search size={16}/><input ref={input} aria-label="搜索文章内容" placeholder="搜索当前文章内容" maxLength={200} value={query} onChange={e=>{scrollRequested.current=true;setActive(0);setQuery(e.target.value);}} onKeyDown={e=>{if(e.nativeEvent.isComposing)return;if(e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1);}if(e.key==='Escape'){e.preventDefault();clear();input.current?.blur();}}}/></label><span role="status" aria-label="文章搜索结果">{query?(total?`${index+1} / ${total}${found.truncated?'（仅前5000处）':''}`:'未找到匹配内容'):'仅搜索当前文章'}</span><Button aria-label="上一个匹配" disabled={!total} onClick={()=>move(-1)}><ArrowUp size={15}/></Button><Button aria-label="下一个匹配" disabled={!total} onClick={()=>move(1)}><ArrowDown size={15}/></Button><label className="article-search-case"><input type="checkbox" checked={sensitive} onChange={e=>{scrollRequested.current=true;setActive(0);setSensitive(e.target.checked);}}/>区分大小写</label><Button aria-label="清空文章搜索" disabled={!query} onClick={()=>{clear();input.current?.focus();}}><X size={15}/></Button></div></>;
}
