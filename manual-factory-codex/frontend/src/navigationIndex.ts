import type {NavigationNode} from './types';
export function navigationIndex(nodes:NavigationNode[]){
    const byId=new Map(nodes.map(n=>[n.id,n]));
    const children=new Map<string|null,NavigationNode[]>();
    for(const node of nodes){const siblings=children.get(node.parent_id)||[];siblings.push(node);children.set(node.parent_id,siblings);}
    for(const siblings of children.values())siblings.sort((a,b)=>a.position-b.position);
    return {byId,children};
}
export function visibleNavigation(index:ReturnType<typeof navigationIndex>,matched:Set<string>){
    const visible=new Set<string>();
    for(const id of matched){let node=index.byId.get(id);while(node&&!visible.has(node.id)){visible.add(node.id);node=node.parent_id?index.byId.get(node.parent_id):undefined;}}
    return visible;
}
export function flatNavigation(index:ReturnType<typeof navigationIndex>,collapsed:Set<string>,visible?:Set<string>,forceOpen=false){
    const rows:NavigationNode[]=[];
    function walk(parent:string|null){for(const node of index.children.get(parent)||[]){if(visible&&!visible.has(node.id))continue;rows.push(node);if(forceOpen||!collapsed.has(node.id))walk(node.id);}}
    walk(null);return rows;
}
