export type WritingProject={id:string;name:string;creator_name:string;owner:string;status:string;edit_version:number;can_write:boolean;updated_at:string;config:{manual_title?:string;audience:string;purpose:string;word_template:{id:string;sha256:string;renderer_version:number}}};
export type ChapterNode={id:string;parent_id:string|null;title:string;node_kind:'group'|'article';position:number;content:string};
export type ContentTree={edit_version:number;chapters:ChapterNode[];outputs:string[]};
export type Binding={version_id:string;parse_job_id:string;material_id:string;name:string;deleted_at:string|null;version:number;filename:string;state:string;parser_version:string};
export type WorkspaceAsset={id:string;resource:string;url:string;checksum:string;mime:string};
export function descendants(nodes:ChapterNode[],id:string){const result=new Set<string>([id]);let changed=true;while(changed){changed=false;for(const node of nodes)if(node.parent_id&&result.has(node.parent_id)&&!result.has(node.id)){result.add(node.id);changed=true;}}return result;}
export function flatten(nodes:ChapterNode[]){const result:{node:ChapterNode;depth:number;number:string}[]=[],seen=new Set<string>();const walk=(parent:string|null,prefix:string,depth:number)=>{nodes.filter(n=>n.parent_id===parent).sort((a,b)=>a.position-b.position||a.id.localeCompare(b.id)).forEach((node,i)=>{if(seen.has(node.id))return;seen.add(node.id);const number=prefix?prefix+'.'+(i+1):String(i+1);result.push({node,depth,number});walk(node.id,number,depth+1);});};walk(null,'',1);return result;}
export function moveNode(nodes:ChapterNode[],id:string,parent:string|null,position:number){
 const node=nodes.find(n=>n.id===id);if(!node)throw new Error('请选择有效章节。');if(parent&&descendants(nodes,id).has(parent))throw new Error('不能移动到自身或下级章节。');
 if(parent&&!nodes.some(n=>n.id===parent))throw new Error('目标目录不存在。');
 const siblings=nodes.filter(n=>n.id!==id&&n.parent_id===parent).sort((a,b)=>a.position-b.position||a.id.localeCompare(b.id));siblings.splice(Math.max(0,Math.min(position,siblings.length)),0,{...node,parent_id:parent});
 const ranks=new Map(siblings.map((n,i)=>[n.id,i]));const next=nodes.map(n=>n.id===id?{...n,parent_id:parent,position:ranks.get(n.id)!}:ranks.has(n.id)?{...n,position:ranks.get(n.id)!}:n);
 const tree=flatten(next);if(tree.length!==next.length||tree.some(n=>n.depth>9))throw new Error('目录最多9层，请调整位置。');return next;
}
export const contentSignature=(nodes:ChapterNode[])=>JSON.stringify(nodes.map(({id,parent_id,title,node_kind,position,content})=>({id,parent_id,title,node_kind,position,content})).sort((a,b)=>a.id.localeCompare(b.id)));
