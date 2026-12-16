import type { PrdTocNode } from './types';

export type TocDropZone = 'before' | 'inside' | 'after';

export type TocDropTarget = {
    targetNodeId: string;
    zone: TocDropZone;
    targetParentId: string | null;
    targetPosition: number;
};

export type TocMovePayload = {
    node_id: string;
    target_parent_id: string | null;
    target_position: number;
};

export type ComputeDropTargetInput = {
    draggedId: string;
    targetNode: PrdTocNode;
    pointerY: number;
    targetRect: Pick<DOMRect, 'top' | 'height'>;
    toc: PrdTocNode[];
};

export type ValidParentSectionOption = {
    node: PrdTocNode;
    depth: number;
};

/**
 * Returns true if `candidateId` is a strict descendant of `ancestorId` in `toc`.
 */
export function isTocDescendant(
    toc: PrdTocNode[],
    ancestorId: string,
    candidateId: string,
): boolean {
    if (!ancestorId || !candidateId || ancestorId === candidateId) return false;
    const parentById = new Map<string, string | null>();
    for (const node of toc) {
        parentById.set(node.id, node.parent_id);
    }
    const visited = new Set<string>();
    let current = parentById.get(candidateId) ?? null;
    while (current !== null) {
        if (current === ancestorId) return true;
        if (visited.has(current)) return false;
        visited.add(current);
        current = parentById.get(current) ?? null;
    }
    return false;
}

function getSortedSiblings(toc: PrdTocNode[], parentId: string | null): PrdTocNode[] {
    return toc
        .filter((node) => node.parent_id === parentId)
        .sort((a, b) => a.position - b.position);
}

function hasEnabledInSubtree(toc: PrdTocNode[], root: PrdTocNode): boolean {
    if (root.enabled) return true;
    const childrenByParent = new Map<string | null, PrdTocNode[]>();
    for (const node of toc) {
        const list = childrenByParent.get(node.parent_id) || [];
        list.push(node);
        childrenByParent.set(node.parent_id, list);
    }
    const visited = new Set<string>([root.id]);
    const stack = [...(childrenByParent.get(root.id) || [])];
    while (stack.length > 0) {
        const cur = stack.pop()!;
        if (visited.has(cur.id)) continue;
        visited.add(cur.id);
        if (cur.enabled) return true;
        const kids = childrenByParent.get(cur.id);
        if (kids?.length) stack.push(...kids);
    }
    return false;
}

/**
 * Computes the drop zone and target `(targetParentId, targetPosition)` for a pointer
 * hovering over `targetNode`.
 *
 * Returns `null` when the drop is invalid (self, descendant, non-positive rect height)
 * or results in a no-op identical to the node's current location.
 */
export function computeDropTarget({
    draggedId,
    targetNode,
    pointerY,
    targetRect,
    toc,
}: ComputeDropTargetInput): TocDropTarget | null {
    if (!draggedId || !targetNode) return null;
    if (targetRect.height <= 0) return null;

    const draggedNode = toc.find((node) => node.id === draggedId);
    if (!draggedNode) return null;

    // R3: disallow dropping onto self or any descendant of self
    if (targetNode.id === draggedId || isTocDescendant(toc, draggedId, targetNode.id)) {
        return null;
    }

    const ratio = (pointerY - targetRect.top) / targetRect.height;

    let zone: TocDropZone;
    if (targetNode.node_kind === 'section') {
        if (ratio < 0.25) {
            zone = 'before';
        } else if (ratio <= 0.75) {
            zone = 'inside';
        } else {
            zone = 'after';
        }
    } else {
        // R2: requirements are always leaf nodes; degrade middle zone to before/after
        zone = ratio < 0.5 ? 'before' : 'after';
    }

    const origSiblings = getSortedSiblings(toc, draggedNode.parent_id);
    const origIndex = origSiblings.findIndex((node) => node.id === draggedId);

    if (zone === 'inside') {
        const targetParentId = targetNode.id;
        const remainingSiblings = getSortedSiblings(toc, targetParentId).filter(
            (node) => node.id !== draggedId,
        );
        const targetPosition = remainingSiblings.length;

        // No-op if already the last child of targetNode
        if (
            draggedNode.parent_id === targetParentId &&
            origIndex === origSiblings.length - 1
        ) {
            return null;
        }

        return {
            targetNodeId: targetNode.id,
            zone,
            targetParentId,
            targetPosition,
        };
    }

    const targetParentId = targetNode.parent_id;
    const remainingSiblings = getSortedSiblings(toc, targetParentId).filter(
        (node) => node.id !== draggedId,
    );
    const targetIdxInRemaining = remainingSiblings.findIndex(
        (node) => node.id === targetNode.id,
    );
    if (targetIdxInRemaining < 0) return null;

    const targetPosition =
        zone === 'before' ? targetIdxInRemaining : targetIdxInRemaining + 1;

    // No-op if parent and effective index remain unchanged
    if (draggedNode.parent_id === targetParentId && origIndex === targetPosition) {
        return null;
    }

    return {
        targetNodeId: targetNode.id,
        zone,
        targetParentId,
        targetPosition,
    };
}

/**
 * Optimistically moves `move.node_id` to `(target_parent_id, target_position)` and
 * normalizes sibling `position` values to `0..n-1` for both old and new parents.
 */
export function applyOptimisticTocMove(
    toc: PrdTocNode[],
    move: TocMovePayload,
): PrdTocNode[] {
    const moving = toc.find((node) => node.id === move.node_id);
    if (!moving) return toc;

    if (move.target_parent_id !== null) {
        if (
            move.target_parent_id === move.node_id ||
            isTocDescendant(toc, move.node_id, move.target_parent_id)
        ) {
            return toc;
        }
        const parentNode = toc.find((node) => node.id === move.target_parent_id);
        if (!parentNode || parentNode.node_kind !== 'section') {
            return toc;
        }
    }

    const oldParentId = moving.parent_id;
    const newParentId = move.target_parent_id;
    const updatedById = new Map<string, PrdTocNode>();

    if (oldParentId === newParentId) {
        const siblings = getSortedSiblings(toc, oldParentId).filter(
            (node) => node.id !== moving.id,
        );
        const clampedPos = Math.max(0, Math.min(move.target_position, siblings.length));
        const nextSiblings = [...siblings];
        nextSiblings.splice(clampedPos, 0, { ...moving, parent_id: newParentId });
        nextSiblings.forEach((node, idx) => {
            updatedById.set(node.id, { ...node, position: idx });
        });
    } else {
        const oldSiblings = getSortedSiblings(toc, oldParentId).filter(
            (node) => node.id !== moving.id,
        );
        oldSiblings.forEach((node, idx) => {
            updatedById.set(node.id, { ...node, position: idx });
        });

        const newSiblings = getSortedSiblings(toc, newParentId).filter(
            (node) => node.id !== moving.id,
        );
        const clampedPos = Math.max(0, Math.min(move.target_position, newSiblings.length));
        const nextNewSiblings = [...newSiblings];
        nextNewSiblings.splice(clampedPos, 0, { ...moving, parent_id: newParentId });
        nextNewSiblings.forEach((node, idx) => {
            updatedById.set(node.id, { ...node, position: idx });
        });
    }

    // #48: If the moved node or any descendant is enabled, synchronously enable
    // target_parent_id and its ancestor chain without altering other siblings.
    if (newParentId !== null && hasEnabledInSubtree(toc, moving)) {
        const nodeById = new Map<string, PrdTocNode>();
        for (const node of toc) {
            nodeById.set(node.id, node);
        }
        const visitedAncestors = new Set<string>();
        let ancestorId: string | null = newParentId;
        while (ancestorId !== null && !visitedAncestors.has(ancestorId)) {
            visitedAncestors.add(ancestorId);
            const ancestor = nodeById.get(ancestorId);
            if (!ancestor) break;
            if (!ancestor.enabled) {
                const current = updatedById.get(ancestor.id) ?? ancestor;
                updatedById.set(ancestor.id, { ...current, enabled: true });
            }
            ancestorId = ancestor.parent_id;
        }
    }

    return toc.map((node) => updatedById.get(node.id) ?? node);
}

/**
 * Lists all valid parent `section` nodes in tree pre-order for the "移动到…" modal,
 * excluding `nodeId` itself and all of its descendants.
 */
export function listValidParentSections(
    toc: PrdTocNode[],
    nodeId: string,
): ValidParentSectionOption[] {
    const byParent = new Map<string | null, PrdTocNode[]>();
    for (const node of toc) {
        const list = byParent.get(node.parent_id) || [];
        list.push(node);
        byParent.set(node.parent_id, list);
    }
    for (const list of byParent.values()) {
        list.sort((a, b) => a.position - b.position);
    }

    const out: ValidParentSectionOption[] = [];
    const walk = (parentId: string | null, depth: number) => {
        const siblings = byParent.get(parentId) || [];
        for (const node of siblings) {
            if (node.id === nodeId) continue;
            if (node.node_kind === 'section' && !isTocDescendant(toc, nodeId, node.id)) {
                out.push({ node, depth });
                walk(node.id, depth + 1);
            }
        }
    };
    walk(null, 0);
    return out;
}
