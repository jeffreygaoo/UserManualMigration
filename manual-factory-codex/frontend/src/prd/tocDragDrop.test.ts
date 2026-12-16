import { describe, expect, it } from 'vitest';
import {
    applyOptimisticTocMove,
    computeDropTarget,
    isTocDescendant,
    listValidParentSections,
} from './tocDragDrop';
import type { PrdTocNode } from './types';
import { EMPTY_RICH_DOC } from './types';

function makeNode(
    id: string,
    overrides: Partial<PrdTocNode> = {},
): PrdTocNode {
    return {
        id,
        project_id: 'prj_1',
        parent_id: null,
        position: 0,
        node_kind: 'section',
        title: id,
        item_id: null,
        free_content: EMPTY_RICH_DOC,
        enabled: true,
        preset_key: '',
        updated_at: '2026-12-15T00:00:00Z',
        ...overrides,
    };
}

function sampleTree(): PrdTocNode[] {
    return [
        makeNode('sec_1', { parent_id: null, position: 0, node_kind: 'section', title: '第一章' }),
        makeNode('sec_1_1', { parent_id: 'sec_1', position: 0, node_kind: 'section', title: '1.1 子章' }),
        makeNode('req_1_1_a', { parent_id: 'sec_1_1', position: 0, node_kind: 'requirement', item_id: 'it_a', title: '需求A' }),
        makeNode('req_1_b', { parent_id: 'sec_1', position: 1, node_kind: 'requirement', item_id: 'it_b', title: '需求B' }),
        makeNode('sec_2', { parent_id: null, position: 1, node_kind: 'section', title: '第二章' }),
        makeNode('req_2_c', { parent_id: 'sec_2', position: 0, node_kind: 'requirement', item_id: 'it_c', title: '需求C' }),
        makeNode('sec_3', { parent_id: null, position: 2, node_kind: 'section', title: '第三章' }),
    ];
}

describe('isTocDescendant', () => {
    it('detects direct children and deep descendants', () => {
        const toc = sampleTree();
        expect(isTocDescendant(toc, 'sec_1', 'sec_1_1')).toBe(true);
        expect(isTocDescendant(toc, 'sec_1', 'req_1_1_a')).toBe(true);
        expect(isTocDescendant(toc, 'sec_1_1', 'req_1_1_a')).toBe(true);
    });

    it('returns false for self, ancestors, and unrelated nodes', () => {
        const toc = sampleTree();
        expect(isTocDescendant(toc, 'sec_1', 'sec_1')).toBe(false);
        expect(isTocDescendant(toc, 'req_1_1_a', 'sec_1')).toBe(false);
        expect(isTocDescendant(toc, 'sec_1', 'sec_2')).toBe(false);
        expect(isTocDescendant(toc, 'sec_2', 'req_1_b')).toBe(false);
    });

    it('terminates safely on corrupted cycle data', () => {
        const cyclic = [
            makeNode('a', { parent_id: 'b' }),
            makeNode('b', { parent_id: 'a' }),
        ];
        expect(isTocDescendant(cyclic, 'c', 'a')).toBe(false);
    });
});

describe('computeDropTarget', () => {
    const rect = { top: 100, height: 40 };

    it('splits section rows into before (<0.25), inside (0.25..0.75), and after (>0.75)', () => {
        const toc = sampleTree();
        const sec2 = toc.find((n) => n.id === 'sec_2')!;

        // ratio = 0.1 (< 0.25) -> before sec_2
        const before = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: sec2,
            pointerY: 104,
            targetRect: rect,
            toc,
        });
        expect(before).toEqual({
            targetNodeId: 'sec_2',
            zone: 'before',
            targetParentId: null,
            targetPosition: 1,
        });

        // ratio = 0.25 -> inside sec_2 (append after req_2_c => position 1)
        const insideLow = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: sec2,
            pointerY: 110,
            targetRect: rect,
            toc,
        });
        expect(insideLow).toEqual({
            targetNodeId: 'sec_2',
            zone: 'inside',
            targetParentId: 'sec_2',
            targetPosition: 1,
        });

        // ratio = 0.75 -> inside sec_2
        const insideHigh = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: sec2,
            pointerY: 130,
            targetRect: rect,
            toc,
        });
        expect(insideHigh?.zone).toBe('inside');

        // ratio = 0.8 (> 0.75) -> after sec_2
        const after = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: sec2,
            pointerY: 132,
            targetRect: rect,
            toc,
        });
        expect(after).toEqual({
            targetNodeId: 'sec_2',
            zone: 'after',
            targetParentId: null,
            targetPosition: 2,
        });
    });

    it('degrades requirement rows to before (<0.5) or after (>=0.5), never inside', () => {
        const toc = sampleTree();
        const reqC = toc.find((n) => n.id === 'req_2_c')!;

        const topHalf = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: reqC,
            pointerY: 119,
            targetRect: rect,
            toc,
        });
        expect(topHalf).toEqual({
            targetNodeId: 'req_2_c',
            zone: 'before',
            targetParentId: 'sec_2',
            targetPosition: 0,
        });

        const bottomHalf = computeDropTarget({
            draggedId: 'req_1_b',
            targetNode: reqC,
            pointerY: 120,
            targetRect: rect,
            toc,
        });
        expect(bottomHalf).toEqual({
            targetNodeId: 'req_2_c',
            zone: 'after',
            targetParentId: 'sec_2',
            targetPosition: 1,
        });
    });

    it('rejects self and descendant drop targets', () => {
        const toc = sampleTree();
        const sec1 = toc.find((n) => n.id === 'sec_1')!;
        const sec11 = toc.find((n) => n.id === 'sec_1_1')!;
        const req11a = toc.find((n) => n.id === 'req_1_1_a')!;

        expect(
            computeDropTarget({ draggedId: 'sec_1', targetNode: sec1, pointerY: 120, targetRect: rect, toc }),
        ).toBeNull();
        expect(
            computeDropTarget({ draggedId: 'sec_1', targetNode: sec11, pointerY: 120, targetRect: rect, toc }),
        ).toBeNull();
        expect(
            computeDropTarget({ draggedId: 'sec_1', targetNode: req11a, pointerY: 110, targetRect: rect, toc }),
        ).toBeNull();
    });

    it('returns null for no-op drops that leave (parent, position) unchanged', () => {
        const toc = sampleTree();
        const sec1 = toc.find((n) => n.id === 'sec_1')!;
        const sec2 = toc.find((n) => n.id === 'sec_2')!;
        const sec3 = toc.find((n) => n.id === 'sec_3')!;

        // sec_1 before sec_2 is a no-op
        expect(
            computeDropTarget({ draggedId: 'sec_1', targetNode: sec2, pointerY: 102, targetRect: rect, toc }),
        ).toBeNull();

        // sec_2 after sec_1 is a no-op
        expect(
            computeDropTarget({ draggedId: 'sec_2', targetNode: sec1, pointerY: 138, targetRect: rect, toc }),
        ).toBeNull();

        // sec_2 before sec_3 is a no-op
        expect(
            computeDropTarget({ draggedId: 'sec_2', targetNode: sec3, pointerY: 102, targetRect: rect, toc }),
        ).toBeNull();

        // req_1_b is already the last child of sec_1 -> inside sec_1 is a no-op
        expect(
            computeDropTarget({ draggedId: 'req_1_b', targetNode: sec1, pointerY: 120, targetRect: rect, toc }),
        ).toBeNull();

        // sec_1_1 is at index 0 of sec_1 (not last) -> inside sec_1 moves it to index 1 (not a no-op)
        expect(
            computeDropTarget({ draggedId: 'sec_1_1', targetNode: sec1, pointerY: 120, targetRect: rect, toc }),
        ).toEqual({
            targetNodeId: 'sec_1',
            zone: 'inside',
            targetParentId: 'sec_1',
            targetPosition: 1,
        });
    });

    it('computes exact post-removal targetPosition for same-parent reorder', () => {
        const toc = sampleTree();
        const sec2 = toc.find((n) => n.id === 'sec_2')!;
        const sec3 = toc.find((n) => n.id === 'sec_3')!;

        // Drag sec_1 (0) after sec_2 (1) -> remaining [sec_2, sec_3] -> insert at 1
        expect(
            computeDropTarget({ draggedId: 'sec_1', targetNode: sec2, pointerY: 136, targetRect: rect, toc }),
        ).toEqual({
            targetNodeId: 'sec_2',
            zone: 'after',
            targetParentId: null,
            targetPosition: 1,
        });

        // Drag sec_3 (2) before sec_2 (1) -> remaining [sec_1, sec_2] -> insert at 1
        expect(
            computeDropTarget({ draggedId: 'sec_3', targetNode: sec2, pointerY: 104, targetRect: rect, toc }),
        ).toEqual({
            targetNodeId: 'sec_2',
            zone: 'before',
            targetParentId: null,
            targetPosition: 1,
        });
    });
});

describe('applyOptimisticTocMove', () => {
    it('reorders siblings within the same parent and normalizes positions', () => {
        const toc = sampleTree();
        const next = applyOptimisticTocMove(toc, {
            node_id: 'sec_1',
            target_parent_id: null,
            target_position: 2,
        });
        const roots = next
            .filter((n) => n.parent_id === null)
            .sort((a, b) => a.position - b.position)
            .map((n) => [n.id, n.position]);
        expect(roots).toEqual([
            ['sec_2', 0],
            ['sec_3', 1],
            ['sec_1', 2],
        ]);
    });

    it('moves a node across parents and normalizes both old and new sibling positions', () => {
        const toc = sampleTree();
        const next = applyOptimisticTocMove(toc, {
            node_id: 'sec_1_1',
            target_parent_id: 'sec_2',
            target_position: 0,
        });

        const sec1Kids = next
            .filter((n) => n.parent_id === 'sec_1')
            .sort((a, b) => a.position - b.position)
            .map((n) => [n.id, n.position]);
        expect(sec1Kids).toEqual([['req_1_b', 0]]);

        const sec2Kids = next
            .filter((n) => n.parent_id === 'sec_2')
            .sort((a, b) => a.position - b.position)
            .map((n) => [n.id, n.position]);
        expect(sec2Kids).toEqual([
            ['sec_1_1', 0],
            ['req_2_c', 1],
        ]);
    });

    it('ignores invalid moves (cycle or requirement as parent)', () => {
        const toc = sampleTree();
        expect(
            applyOptimisticTocMove(toc, {
                node_id: 'sec_1',
                target_parent_id: 'sec_1_1',
                target_position: 0,
            }),
        ).toBe(toc);
        expect(
            applyOptimisticTocMove(toc, {
                node_id: 'sec_3',
                target_parent_id: 'req_2_c',
                target_position: 0,
            }),
        ).toBe(toc);
    });

    it('synchronously enables target parent and ancestor chain when moving an enabled node into a disabled branch (#48)', () => {
        const toc: PrdTocNode[] = [
            makeNode('sec_root_disabled', { parent_id: null, position: 0, enabled: false }),
            makeNode('sec_child_disabled', { parent_id: 'sec_root_disabled', position: 0, enabled: false }),
            makeNode('req_sibling_disabled', {
                parent_id: 'sec_child_disabled',
                position: 0,
                node_kind: 'requirement',
                item_id: 'it_sib',
                enabled: false,
            }),
            makeNode('req_enabled', {
                parent_id: null,
                position: 1,
                node_kind: 'requirement',
                item_id: 'it_en',
                enabled: true,
            }),
        ];

        const next = applyOptimisticTocMove(toc, {
            node_id: 'req_enabled',
            target_parent_id: 'sec_child_disabled',
            target_position: 1,
        });

        const byId = new Map(next.map((n) => [n.id, n]));
        expect(byId.get('sec_child_disabled')?.enabled).toBe(true);
        expect(byId.get('sec_root_disabled')?.enabled).toBe(true);
        // Existing unchecked sibling under target parent must stay unchecked
        expect(byId.get('req_sibling_disabled')?.enabled).toBe(false);
    });

    it('enables target ancestor chain when a disabled section has an enabled descendant, and does not when entire subtree is disabled (#48)', () => {
        const toc: PrdTocNode[] = [
            makeNode('target_root', { parent_id: null, position: 0, enabled: false }),
            makeNode('src_sec_partial', { parent_id: null, position: 1, enabled: false }),
            makeNode('src_leaf_enabled', {
                parent_id: 'src_sec_partial',
                position: 0,
                node_kind: 'requirement',
                item_id: 'it_1',
                enabled: true,
            }),
            makeNode('src_sec_all_off', { parent_id: null, position: 2, enabled: false }),
            makeNode('src_leaf_off', {
                parent_id: 'src_sec_all_off',
                position: 0,
                node_kind: 'requirement',
                item_id: 'it_2',
                enabled: false,
            }),
        ];

        // Moving all-disabled subtree into disabled target_root keeps target_root disabled
        const afterDisabledMove = applyOptimisticTocMove(toc, {
            node_id: 'src_sec_all_off',
            target_parent_id: 'target_root',
            target_position: 0,
        });
        expect(afterDisabledMove.find((n) => n.id === 'target_root')?.enabled).toBe(false);

        // Moving section with enabled descendant enables target_root
        const afterPartialMove = applyOptimisticTocMove(toc, {
            node_id: 'src_sec_partial',
            target_parent_id: 'target_root',
            target_position: 0,
        });
        expect(afterPartialMove.find((n) => n.id === 'target_root')?.enabled).toBe(true);
    });
});

describe('listValidParentSections', () => {
    it('returns only valid section nodes in pre-order excluding self and descendants', () => {
        const toc = sampleTree();
        const options = listValidParentSections(toc, 'sec_1');
        expect(options.map((o) => [o.node.id, o.depth])).toEqual([
            ['sec_2', 0],
            ['sec_3', 0],
        ]);

        const forReq = listValidParentSections(toc, 'req_2_c');
        expect(forReq.map((o) => [o.node.id, o.depth])).toEqual([
            ['sec_1', 0],
            ['sec_1_1', 1],
            ['sec_2', 0],
            ['sec_3', 0],
        ]);
    });
});
