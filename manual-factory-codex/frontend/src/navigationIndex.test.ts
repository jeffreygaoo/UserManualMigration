import {it,expect} from 'vitest';
import {navigationIndex,flatNavigation,visibleNavigation} from './navigationIndex';
import {treeFromMove} from './navigationResult';
import type {NavigationNode,Tree} from './types';
const nodes=[{id:'g',kind:'group',title:'Group',source_path:'docs/guide',parent_id:null,position:0,depth:1,path:['Group']},{id:'a',kind:'article',doc_id:'d',parent_id:'g',position:0,depth:2,file:'docs/guide/a.md',slug:'/a',title:'A',path:['Group','A'],state:'inherited'}] as NavigationNode[];
it('indexes and filters ancestors while respecting collapse',()=>{
    const index=navigationIndex(nodes),visible=visibleNavigation(index,new Set(['a']));
    expect([...visible]).toEqual(['a','g']);
    expect(flatNavigation(index,new Set(['g']),visible).map(n=>n.id)).toEqual(['g']);
    expect(flatNavigation(index,new Set(['g']),visible,true).map(n=>n.id)).toEqual(['g','a']);
});
it('reuses article metadata with the response revision and order',()=>{
    const old={edit_version:1,modules:[{name:'guide',documents:[{id:'d',title:'A',file:'docs/guide/a.md',slug:'/a',state:'inherited'}]}]} as Tree;
    const updated=treeFromMove(old,{edit_version:2,nodes});
    expect(updated.edit_version).toBe(2);expect(updated.modules[0].documents[0]).toBe(old.modules[0].documents[0]);
    expect(updated.navigation).toBe(nodes);
    expect(()=>treeFromMove({...old,modules:[]},{edit_version:2,nodes})).toThrow();
});
