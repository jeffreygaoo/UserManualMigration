import { describe, expect, it } from 'vitest';
import { adjacentMove, siblingsOf, subtreeCounts } from './navigationOrder';
import type { NavigationNode } from './types';

function node(id: string, parent: string | null, kind: 'article' | 'group', state: NavigationNode['state'] = 'inherited'): NavigationNode {
    return { id, kind, parent_id: parent, position: 0, title: id, state, path: [], depth: 1, can_parent: true };
}

const nodes = [node('g1', null, 'group'), node('g2', null, 'group'), node('a1', 'g1', 'article'), node('a2', 'g1', 'article', 'removed'), node('a3', 'a1', 'article'), node('g3', 'a1', 'group')];

describe('siblingsOf', () => {
    it('returns children of one parent only', () => {
        expect(siblingsOf(nodes, null).map(n => n.id)).toEqual(['g1', 'g2']);
        expect(siblingsOf(nodes, 'g1').map(n => n.id)).toEqual(['a1', 'a2']);
    });
});

describe('adjacentMove', () => {
    it('moves before the previous sibling and after the next sibling', () => {
        const a1 = nodes[2];
        expect(adjacentMove(nodes, a1, -1)).toBeNull();
        expect(adjacentMove(nodes, a1, 1)).toEqual({ placement: 'after', anchor_id: 'a2' });
        const g2 = nodes[1];
        expect(adjacentMove(nodes, g2, -1)).toEqual({ placement: 'before', anchor_id: 'g1' });
        expect(adjacentMove(nodes, g2, 1)).toBeNull();
    });
});

describe('subtreeCounts', () => {
    it('counts descendant directories and articles with delivery states, excluding the node itself', () => {
        expect(subtreeCounts(nodes, 'g1')).toEqual({ directories: 1, articles: 3, included: 2, excluded: 1 });
        expect(subtreeCounts(nodes, 'a1')).toEqual({ directories: 1, articles: 1, included: 1, excluded: 0 });
        expect(subtreeCounts(nodes, 'a2')).toEqual({ directories: 0, articles: 0, included: 0, excluded: 0 });
    });
});
