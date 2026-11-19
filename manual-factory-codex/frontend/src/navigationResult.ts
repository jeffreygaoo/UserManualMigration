import type {NavigationNode,Tree} from './types';
export type NavigationResult={edit_version:number;nodes:NavigationNode[]};
/** Reuse immutable article metadata; a structure-only move never edits article text. */
export function treeFromMove(previous:Tree,result:NavigationResult):Tree{
    const documents=new Map(previous.modules.flatMap(m=>m.documents).map(d=>[d.id,d]));
    const byId=new Map(result.nodes.map(n=>[n.id,n]));
    const groups=new Map<string,Tree['modules'][number]['documents']>();
    for(const node of result.nodes){
        if(node.kind!=='article')continue;
        const document=documents.get(node.doc_id!);if(!document)throw Error('Article metadata changed; reload structure');
        let root=node;while(root.parent_id){const parent=byId.get(root.parent_id);if(!parent)throw Error('Invalid navigation parent');root=parent;}
        const source=(root as NavigationNode&{source_path?:string}).source_path||root.file;
        const module=source?.split('/')[1]||root.title;
        const siblings=groups.get(module)||[];siblings.push(document);groups.set(module,siblings);
    }
    return {edit_version:result.edit_version,navigation:result.nodes,modules:[...groups].map(([name,documents])=>({name,documents}))};
}
