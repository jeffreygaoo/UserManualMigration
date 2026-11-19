import type { NavigationNode } from './types';

/** Ordered sibling list of one parent, shared by articles and pure directories. */
export function siblingsOf(nodes: NavigationNode[], parentId: string | null): NavigationNode[] {
    const key = parentId || null;
    return nodes.filter(n => n.parent_id === key).sort((a, b) => a.position - b.position);
}

/** Up/down is the same move contract expressed as before/after the closest sibling. */
export function adjacentMove(nodes: NavigationNode[], node: NavigationNode, delta: -1 | 1): { placement: 'before' | 'after'; anchor_id: string } | null {
    const siblings = siblingsOf(nodes, node.parent_id);
    const index = siblings.findIndex(n => n.id === node.id);
    if (index < 0)
        return null;
    const target = siblings[index + delta];
    return target ? { placement: delta < 0 ? 'before' : 'after', anchor_id: target.id } : null;
}

/** Derived descendant counts for the directory dialogs; never stored as a second copy. */
export function subtreeCounts(nodes: NavigationNode[], nodeId: string): { directories: number; articles: number; included: number; excluded: number } {
    const ids = new Set([nodeId]);
    for (let pass = 0; pass < 16; pass++) {
        let grew = false;
        for (const n of nodes)
            if (n.parent_id && ids.has(n.parent_id) && !ids.has(n.id)) { ids.add(n.id); grew = true; }
        if (!grew)
            break;
    }
    const byId = new Map(nodes.map(n => [n.id, n]));
    let directories = 0, articles = 0, included = 0;
    for (const id of ids) {
        const n = byId.get(id);
        if (!n || id === nodeId)
            continue;
        if (n.kind === 'group')
            directories++;
        else { articles++; if (n.state !== 'removed') included++; }
    }
    return { directories, articles, included, excluded: articles - included };
}
