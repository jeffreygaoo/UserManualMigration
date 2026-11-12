import {describe,it,expect} from 'vitest';
import {contentSignature,descendants,flatten,moveNode,type ChapterNode} from './writingModel';
const node=(id:string,parent_id:string|null=null,position=0):ChapterNode=>({id,parent_id,position,title:id,node_kind:'article',content:`正文 ![图](/img/projects/p/${id}.png)`});
describe('material writing hierarchy',()=>{
 it('numbers modules, subdirectories and articles in tree order',()=>{const tree=flatten([node('article','sub'),node('module'),node('sub','module')]);expect(tree.map(r=>[r.node.id,r.number])).toEqual([['module','1'],['sub','1.1'],['article','1.1.1']]);});
 it('moves a subtree and preserves IDs, article text and image references',()=>{const nodes=[node('a'),node('b',null,1),node('child','a')];const next=moveNode(nodes,'a','b',0);expect(flatten(next).map(r=>r.node.id)).toEqual(['b','a','child']);expect(next.find(n=>n.id==='child')).toEqual(nodes[2]);expect(next.find(n=>n.id==='a')?.content).toBe(nodes[0].content);});
 it('rejects moving into a descendant and leaves the input unchanged',()=>{const nodes=[node('a'),node('child','a')];const before=contentSignature(nodes);expect(()=>moveNode(nodes,'a','child',0)).toThrow();expect(contentSignature(nodes)).toBe(before);expect([...descendants(nodes,'a')]).toEqual(['a','child']);});
 it('enforces the nine-level limit and sorts siblings without array-order dependency',()=>{const nodes=Array.from({length:9},(_,i)=>node(String(i),i?String(i-1):null));expect(()=>moveNode([...nodes,node('extra')],'extra','8',0)).toThrow('最多9层');expect(contentSignature([...nodes].reverse())).toBe(contentSignature(nodes));});
});
