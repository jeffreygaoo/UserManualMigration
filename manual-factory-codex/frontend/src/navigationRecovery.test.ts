import {describe,it,expect} from 'vitest';
import {moveIsApplied,type MoveValues} from './navigationRecovery';
import type {NavigationNode} from './types';
const nodes=[{id:'a',parent_id:null,position:1},{id:'b',parent_id:null,position:2},{id:'c',parent_id:'a',position:1}] as NavigationNode[];
const move=(extra:Partial<MoveValues>):MoveValues=>({expected_revision:1,node_id:'a',target_parent_id:null,placement:'first',anchor_id:null,...extra});
describe('uncertain navigation write reconciliation',()=>{
    it('checks sibling position rather than revision alone',()=>{
        expect(moveIsApplied(nodes,move({}))).toBe(true);
        expect(moveIsApplied(nodes,move({placement:'last'}))).toBe(false);
        expect(moveIsApplied(nodes,move({placement:'before',anchor_id:'b'}))).toBe(true);
        expect(moveIsApplied(nodes,move({placement:'after',anchor_id:'b'}))).toBe(false);
    });
    it('rejects missing nodes, wrong parents and absent anchors',()=>{
        expect(moveIsApplied(nodes,move({node_id:'missing'}))).toBe(false);
        expect(moveIsApplied(nodes,move({target_parent_id:'c'}))).toBe(false);
        expect(moveIsApplied(nodes,move({placement:'before',anchor_id:'missing'}))).toBe(false);
    });
});
