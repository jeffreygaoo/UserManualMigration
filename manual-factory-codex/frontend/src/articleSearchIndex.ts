export type TextMatch={from:number;to:number};
export function literalMatches(text:string,query:string,caseSensitive=false,limit=5000){
 const matches:TextMatch[]=[];if(!query)return {matches,truncated:false};
 const expression=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),caseSensitive?'gu':'giu');
 for(const match of text.matchAll(expression)){
  if(matches.length===limit)return {matches,truncated:true};
  matches.push({from:match.index!,to:match.index!+match[0].length});
 }
 return {matches,truncated:false};
}
export function articleText(root:HTMLElement){
 let text='';const slots:{node:Text;from:number;to:number}[]=[];let block:Element|null=null;
 const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
 let node:Node|null;
 while((node=walker.nextNode())){
  const parent=node.nodeType===Node.TEXT_NODE?node.parentElement:node as Element;
  if(!parent||parent.closest('script,style,[hidden],[aria-hidden="true"]'))continue;
  if(node.nodeType===Node.ELEMENT_NODE){if((node as Element).tagName==='BR')text+='\n';continue;}
  if(!node.textContent)continue;
  const next=parent.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,pre,blockquote');
  if(text&&block!==next&&!text.endsWith('\n'))text+='\n';block=next;
  const from=text.length;text+=node.textContent;slots.push({node:node as Text,from,to:text.length});
 }
 return {text,range(match:TextMatch){
  const start=slots.find(s=>s.from<=match.from&&match.from<s.to),end=slots.find(s=>s.from<match.to&&match.to<=s.to);
  if(!start||!end)return null;
  const range=document.createRange();range.setStart(start.node,match.from-start.from);range.setEnd(end.node,match.to-end.from);return range;
 }};
}
export function scrollToRange(range:Range){
 for(let parent=range.startContainer.parentElement;parent;parent=parent.parentElement){
  if(parent.scrollHeight>parent.clientHeight&&/(auto|scroll)/.test(getComputedStyle(parent).overflowY)){
   const rect=range.getBoundingClientRect(),box=parent.getBoundingClientRect();parent.scrollTop+=rect.top-box.top-parent.clientHeight/2;
  }
 }
 const rect=range.getBoundingClientRect();if(rect.top<0||rect.bottom>innerHeight)window.scrollBy({top:rect.top-innerHeight/2});
}
export function selectSourceMatch(area:HTMLTextAreaElement,match:TextMatch){
 area.setSelectionRange(match.from,match.to);
 const style=getComputedStyle(area),mirror=document.createElement('div');
 for(const property of ['font','font-size','font-family','font-weight','line-height','letter-spacing','padding','tab-size','text-indent','word-spacing'])mirror.style.setProperty(property,style.getPropertyValue(property));
 Object.assign(mirror.style,{position:'fixed',left:'-100000px',top:'0',width:area.clientWidth+'px',boxSizing:'border-box',whiteSpace:area.wrap==='off'?'pre':'pre-wrap',overflowWrap:'break-word'});
 mirror.textContent=area.value.slice(0,match.from);const marker=document.createElement('span');marker.textContent=area.value.slice(match.from,match.to)||' ';mirror.append(marker);document.body.append(mirror);
 area.scrollTop=Math.max(0,marker.offsetTop-area.clientHeight/2);if(area.wrap==='off')area.scrollLeft=Math.max(0,marker.offsetLeft-area.clientWidth/2);mirror.remove();
}
