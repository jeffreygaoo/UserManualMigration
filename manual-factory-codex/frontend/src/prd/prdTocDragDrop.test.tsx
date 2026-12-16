// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api';
import { DialogProvider } from '../ui';
import PrdWorkspace from './PrdWorkspace';
import { applyOptimisticTocMove } from './tocDragDrop';
import type { PrdProjectItem, PrdTocNode, PrdWorkspaceData, RichDoc } from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({
        value,
        label,
        onChange,
    }: {
        value?: RichDoc;
        label?: string;
        onChange?: (value: RichDoc) => void;
    }) => (
        <div data-testid={`mock-rich-${label || 'editor'}`}>
            {JSON.stringify(value || {})}
            {label === '需求说明' && onChange && (
                <button type="button" onClick={() => onChange(docWithText('未保存的需求正文'))}>修改正文</button>
            )}
        </div>
    ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function docWithText(text: string): RichDoc {
    if (!text) return { type: 'doc', content: [{ type: 'paragraph' }] };
    return {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    };
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
    const proto =
        el instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    if (el instanceof HTMLSelectElement) {
        el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

function firePointer(
    target: EventTarget,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    coords: { clientX: number; clientY: number; button?: number; pointerId?: number },
) {
    const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
    const ev = new EventCtor(type, {
        bubbles: true,
        cancelable: true,
        clientX: coords.clientX,
        clientY: coords.clientY,
        button: coords.button ?? 0,
    });
    if (!('pointerId' in ev)) {
        Object.defineProperty(ev, 'pointerId', { value: coords.pointerId ?? 1 });
    }
    if (!('pointerType' in ev)) {
        Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
    }
    target.dispatchEvent(ev);
}

async function flush() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

function makeWorkspaceData(canEdit = true): PrdWorkspaceData {
    const itemA: PrdProjectItem = {
        id: 'item_a',
        project_id: 'prj_1',
        source_requirement_id: 'req_a',
        source_version_id: 'ver_a',
        source_version_no: 1,
        source_req_code: 'REQ-001',
        source_product_line_id: 'pl_1',
        module_name: '核心模块',
        submodule_name: '子模块',
        title: '需求条目A',
        preconditions: docWithText('前提A'),
        description: docWithText('说明A'),
        constraints: docWithText('约束A'),
        implementation_status: 'implemented',
        pending_items: [],
        customized_fields: [],
        revision: 1,
        upgrade_available: false,
        latest_standard_version_no: 1,
        updated_at: '2026-12-15T00:00:00Z',
    };
    const itemB: PrdProjectItem = {
        ...itemA,
        id: 'item_b',
        source_requirement_id: 'req_b',
        source_req_code: 'REQ-002',
        title: '需求条目B',
        pending_items: ['待确认项'],
        implementation_status: 'pending_confirmation',
    };
    const toc: PrdTocNode[] = [
        {
            id: 'sec_1',
            project_id: 'prj_1',
            parent_id: null,
            position: 0,
            node_kind: 'section',
            preset_key: '',
            title: '第一章 概述',
            item_id: null,
            free_content: docWithText('章节1内容'),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
        {
            id: 'sec_1_child',
            project_id: 'prj_1',
            parent_id: 'sec_1',
            position: 0,
            node_kind: 'section',
            preset_key: '',
            title: '1.1 背景',
            item_id: null,
            free_content: docWithText(''),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
        {
            id: 'sec_2',
            project_id: 'prj_1',
            parent_id: null,
            position: 1,
            node_kind: 'section',
            preset_key: '',
            title: '第二章 架构',
            item_id: null,
            free_content: docWithText(''),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
        {
            id: 'req_node_a',
            project_id: 'prj_1',
            parent_id: null,
            position: 2,
            node_kind: 'requirement',
            preset_key: '',
            title: '需求条目A',
            item_id: 'item_a',
            free_content: docWithText(''),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
        {
            id: 'req_node_b',
            project_id: 'prj_1',
            parent_id: null,
            position: 3,
            node_kind: 'requirement',
            preset_key: '',
            title: '需求条目B',
            item_id: 'item_b',
            free_content: docWithText(''),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
    ];

    return {
        project: {
            id: 'prj_1',
            name: '测试项目',
            customer: '测试客户',
            platform_name: '测试平台',
        },
        workspace: {
            project_id: 'prj_1',
            document_title: '测试 PRD',
            word_template_id: 'tpl_default',
            draft_revision: 5,
            updated_at: '2026-12-15T00:00:00Z',
        },
        can_edit: canEdit,
        items: [itemA, itemB],
        toc,
        latest_review: null,
    };
}

function mockTocRowRects(container: HTMLElement) {
    const listEl = container.querySelector<HTMLElement>('.prd-toc-list');
    if (listEl) {
        vi.spyOn(listEl, 'getBoundingClientRect').mockReturnValue({
            left: 0,
            right: 280,
            top: 0,
            bottom: 400,
            width: 280,
            height: 400,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
    }
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-toc-node-id]'));
    const rectById = new Map<string, { top: number; height: number }>();
    rows.forEach((row, index) => {
        const top = 100 + index * 40;
        const height = 40;
        const id = row.dataset.tocNodeId!;
        rectById.set(id, { top, height });
        vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
            left: 0,
            right: 260,
            top,
            bottom: top + height,
            width: 260,
            height,
            x: 0,
            y: top,
            toJSON: () => ({}),
        });
    });
    return rectById;
}

describe('PrdWorkspace TOC Drag & Drop (Backlog #47)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    async function mountWorkspace(options?: {
        canEdit?: boolean;
        withUnwrapBranch?: boolean;
        onMove?: (payload: { node_id: string; target_parent_id: string | null; target_position: number }) => Promise<{ toc: PrdTocNode[]; draft_revision: number }> | { toc: PrdTocNode[]; draft_revision: number };
    }) {
        const ws = makeWorkspaceData(options?.canEdit ?? true);
        if (options?.withUnwrapBranch) {
            ws.toc = ws.toc.map((node) => {
                if (node.id === 'sec_1') return { ...node, parent_id: 'sec_2' };
                if (node.id === 'sec_2') return { ...node, preset_key: 'architecture' };
                if (node.id === 'req_node_a') return { ...node, parent_id: 'sec_1_child' };
                return node;
            });
        }
        let currentToc = ws.toc;
        let currentRev = ws.workspace.draft_revision;
        const api = new Api();

        vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
            if (path === '/prd/projects/prj_1') {
                return { ...ws, toc: currentToc, workspace: { ...ws.workspace, draft_revision: currentRev } } as never;
            }
            if (path.startsWith('/prd/projects/prj_1/items/')) {
                const itemId = path.split('/').pop();
                const item = ws.items.find((i) => i.id === itemId)!;
                return {
                    item,
                    pinned_standard: null,
                    latest_standard: null,
                    diff_vs_pinned: {},
                    upgrade_diff: null,
                } as never;
            }
            throw new Error(`Unexpected GET ${path}`);
        });

        const sendSpy = vi.spyOn(api, 'send').mockImplementation(async (path: string, method: string, body: unknown) => {
            if (options?.withUnwrapBranch && path === '/prd/projects/prj_1/toc/sec_1/unwrap' && method === 'POST') {
                currentToc = currentToc.filter((node) => node.id !== 'sec_1').map((node) =>
                    node.parent_id === 'sec_1' ? { ...node, parent_id: 'sec_2' } : node,
                );
                currentRev += 1;
                return { unwrapped_id: 'sec_1', promoted_count: 1, toc: currentToc, draft_revision: currentRev } as never;
            }
            if (options?.withUnwrapBranch && path === '/prd/projects/prj_1/toc/sec_1' && method === 'DELETE') {
                currentToc = currentToc.filter((node) => !['sec_1', 'sec_1_child', 'req_node_a'].includes(node.id));
                currentRev += 1;
                return {} as never;
            }
            if (path === '/prd/projects/prj_1/toc/move' && method === 'POST') {
                const payload = body as { node_id: string; target_parent_id: string | null; target_position: number };
                if (options?.onMove) {
                    const res = await options.onMove(payload);
                    currentToc = res.toc;
                    currentRev = res.draft_revision;
                    return res as never;
                }
                currentToc = applyOptimisticTocMove(currentToc, payload);
                currentRev += 1;
                return { toc: currentToc, draft_revision: currentRev } as never;
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        await act(async () => {
            root.render(
                <DialogProvider>
                    <PrdWorkspace api={api} projectId="prj_1" onBack={() => {}} />
                </DialogProvider>,
            );
        });
        await flush();

        return { api, sendSpy, ws };
    }

    async function click(selector: string, scope: ParentNode = container) {
        const button = scope.querySelector<HTMLElement>(selector);
        expect(button).toBeTruthy();
        await act(async () => button!.click());
    }

    async function clickRemovalOption(modal: HTMLElement, label: string) {
        const button = Array.from(modal.querySelectorAll('button')).find((entry) => entry.textContent === label);
        expect(button).toBeTruthy();
        await act(async () => button!.click());
    }

    it('offers unwrap only on non-preset sections with children', async () => {
        await mountWorkspace({ withUnwrapBranch: true });
        for (const [id, canUnwrap] of [['sec_1', true], ['sec_2', false], ['req_node_a', false]] as const) {
            await click(`[data-testid="toc-more-${id}"]`);
            const unwrap = container.querySelector(`[data-testid="toc-unwrap-btn-${id}"]`);
            expect(unwrap?.textContent ?? null).toBe(canUnwrap ? '移除本层（上提下级）' : null);
        }
    });

    it.each([
        ['仅移除本层（保留下级上提）', '/unwrap', 'POST'],
        ['删除本层及全部下级', '', 'DELETE'],
    ])('offers both branch removal choices and runs %s', async (label, suffix, method) => {
        const { sendSpy } = await mountWorkspace({ withUnwrapBranch: true });
        await click('[data-testid="toc-more-sec_1"]');
        await click('.danger', container.querySelector('[data-testid="toc-more-menu-sec_1"]')!);
        const modal = document.querySelector<HTMLElement>('[data-testid="toc-delete-branch-modal"]')!;
        expect(modal.textContent).toContain('1 个直接子节点，包含 1 条下级需求');
        expect(modal.textContent).toContain('本层包含自由正文');
        expect(Array.from(modal.querySelectorAll('button'), (button) => button.textContent)).toEqual([
            '取消', '删除本层及全部下级', '仅移除本层（保留下级上提）',
        ]);
        expect(sendSpy).not.toHaveBeenCalled();
        await clickRemovalOption(modal, label);
        expect(sendSpy).toHaveBeenCalledExactlyOnceWith(`/prd/projects/prj_1/toc/sec_1${suffix}`, method, {});
        expect(container.querySelector('[data-testid="toc-node-sec_1"]')).toBeNull();
        if (method === 'POST') {
            expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')?.classList.contains('active')).toBe(true);
        } else {
            expect(container.querySelector('[data-testid="toc-node-req_node_a"]')).toBeNull();
        }
    });

    it('keeps the active descendant and its unsaved title and body when unwrapping an ancestor', async () => {
        const { api, sendSpy, ws } = await mountWorkspace({ withUnwrapBranch: true });
        const removedTitle = ws.toc.find((node) => node.id === 'sec_1')!.title;
        const promotedTitle = ws.toc.find((node) => node.id === 'sec_1_child')!.title;
        const breadcrumb = () => container.querySelector('.prd-toc-breadcrumb')?.textContent;
        await click('[data-testid="toc-node-req_node_a"]');
        expect(breadcrumb()).toContain(removedTitle);
        const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="子功能名称"]')!;
        await act(async () => setNativeValue(titleInput, '未保存的需求标题'));
        await click('[data-testid="mock-rich-需求说明"] button');
        await click('[data-testid="toc-more-sec_1"]');
        await click('[data-testid="toc-unwrap-btn-sec_1"]');
        const modal = document.querySelector<HTMLElement>('[data-testid="toc-unwrap-modal"]')!;
        expect(modal.textContent).toContain(ws.toc.find((node) => node.id === 'sec_2')!.title);
        vi.mocked(api.get).mockClear();
        await clickRemovalOption(modal, '仅移除本层（保留下级上提）');

        expect(sendSpy).toHaveBeenCalledExactlyOnceWith('/prd/projects/prj_1/toc/sec_1/unwrap', 'POST', {});
        expect(api.get).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="toc-node-req_node_a"]')?.classList.contains('active')).toBe(true);
        expect(container.querySelector<HTMLInputElement>('input[aria-label="子功能名称"]')?.value).toBe('未保存的需求标题');
        expect(container.querySelector('[data-testid="mock-rich-需求说明"]')?.textContent).toContain('未保存的需求正文');
        expect(container.querySelector('[data-testid="prd-save-status"]')?.textContent).toBe('未保存');
        expect(breadcrumb()).not.toContain(removedTitle);
        expect(breadcrumb()).toContain(promotedTitle);
    });

    it('guards subtree deletion when the active descendant has unsaved changes', async () => {
        const { sendSpy } = await mountWorkspace({ withUnwrapBranch: true });
        await click('[data-testid="toc-node-req_node_a"]');
        await click('[data-testid="mock-rich-需求说明"] button');
        await click('[data-testid="toc-more-sec_1"]');
        await click('.danger', container.querySelector('[data-testid="toc-more-menu-sec_1"]')!);
        await clickRemovalOption(document.querySelector('[data-testid="toc-delete-branch-modal"]')!, '删除本层及全部下级');

        const guard = document.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(guard.textContent).toContain('存在未保存修改');
        expect(sendSpy).not.toHaveBeenCalled();
        await clickRemovalOption(guard, '取消');
        expect(sendSpy).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="prd-save-status"]')?.textContent).toBe('未保存');
    });

    it('D01: reorders siblings via pointer drag with drop line and POST /toc/move', async () => {
        const { sendSpy } = await mountWorkspace();
        const rects = mockTocRowRects(container);

        const handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-req_node_a"]')!;
        expect(handle).toBeTruthy();

        const reqARect = rects.get('req_node_a')!;
        const reqBRect = rects.get('req_node_b')!;

        await act(async () => {
            firePointer(handle, 'pointerdown', { clientX: 20, clientY: reqARect.top + 20 });
            // Move past 5px threshold onto lower half of req_node_b (after)
            firePointer(window, 'pointermove', { clientX: 20, clientY: reqBRect.top + 32 });
        });

        // Visual feedback: dragging source opacity class, floating ghost, drop line
        expect(
            container.querySelector('[data-testid="toc-node-req_node_a"]')?.classList.contains('prd-toc-item-dragging'),
        ).toBe(true);
        expect(container.querySelector('[data-testid="toc-drag-ghost"]')?.textContent).toContain('需求条目A');
        expect(container.querySelector('[data-testid="toc-drop-line-req_node_b-after"]')).toBeTruthy();

        await act(async () => {
            firePointer(window, 'pointerup', { clientX: 20, clientY: reqBRect.top + 32 });
        });
        await flush();

        expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_1/toc/move', 'POST', {
            node_id: 'req_node_a',
            target_parent_id: null,
            target_position: 3,
        });

        // Verify updated DOM order: req_node_b now appears before req_node_a
        const ids = Array.from(container.querySelectorAll<HTMLElement>('[data-toc-node-id]')).map(
            (el) => el.dataset.tocNodeId,
        );
        expect(ids.indexOf('req_node_b')).toBeLessThan(ids.indexOf('req_node_a'));
    });

    it('D02: drags requirement inside a collapsed section and auto-expands it on drop', async () => {
        const { sendSpy } = await mountWorkspace();

        // Collapse sec_1 first
        const toggleSec1 = container.querySelector<HTMLButtonElement>('[data-testid="toc-toggle-sec_1"]')!;
        await act(async () => {
            toggleSec1.click();
        });
        expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')).toBeNull();

        const rects = mockTocRowRects(container);
        const sec1Rect = rects.get('sec_1')!;
        const reqARect = rects.get('req_node_a')!;
        const handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-req_node_a"]')!;

        await act(async () => {
            firePointer(handle, 'pointerdown', { clientX: 20, clientY: reqARect.top + 20 });
            // Hover middle of sec_1 (ratio = 0.5 -> inside)
            firePointer(window, 'pointermove', { clientX: 20, clientY: sec1Rect.top + 20 });
        });

        expect(
            container.querySelector('[data-testid="toc-node-sec_1"]')?.classList.contains('prd-toc-item-drop-inside'),
        ).toBe(true);
        expect(container.querySelector('[data-testid="toc-drop-inside-badge-sec_1"]')?.textContent).toBe('移入子级');

        await act(async () => {
            firePointer(window, 'pointerup', { clientX: 20, clientY: sec1Rect.top + 20 });
        });
        await flush();

        expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_1/toc/move', 'POST', {
            node_id: 'req_node_a',
            target_parent_id: 'sec_1',
            target_position: 1,
        });

        // sec_1 should now be expanded so both sec_1_child and req_node_a are visible
        expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')).toBeTruthy();
        expect(container.querySelector('[data-testid="toc-node-req_node_a"]')?.getAttribute('data-depth')).toBe('1');
    });

    it('D03: auto-expands a collapsed section after hovering inside for 500ms', async () => {
        vi.useFakeTimers();
        await mountWorkspace();

        const toggleSec1 = container.querySelector<HTMLButtonElement>('[data-testid="toc-toggle-sec_1"]')!;
        await act(async () => {
            toggleSec1.click();
        });
        expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')).toBeNull();

        const rects = mockTocRowRects(container);
        const sec1Rect = rects.get('sec_1')!;
        const reqARect = rects.get('req_node_a')!;
        const handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-req_node_a"]')!;

        await act(async () => {
            firePointer(handle, 'pointerdown', { clientX: 20, clientY: reqARect.top + 20 });
            firePointer(window, 'pointermove', { clientX: 20, clientY: sec1Rect.top + 20 });
        });

        // Still collapsed before 500ms
        await act(async () => {
            vi.advanceTimersByTime(400);
        });
        expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')).toBeNull();

        // Expanded after 500ms
        await act(async () => {
            vi.advanceTimersByTime(150);
        });
        expect(container.querySelector('[data-testid="toc-node-sec_1_child"]')).toBeTruthy();

        // Cancel drag via Escape so no move request is sent
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        expect(container.querySelector('[data-testid="toc-drag-ghost"]')).toBeNull();
    });

    it('D04: prevents cycle (parent into descendant) and degrades requirement middle hover to before/after', async () => {
        const { sendSpy } = await mountWorkspace();
        const rects = mockTocRowRects(container);

        // 1. Try dragging sec_1 onto its own child sec_1_child
        const sec1Handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-sec_1"]')!;
        const sec1Rect = rects.get('sec_1')!;
        const childRect = rects.get('sec_1_child')!;

        await act(async () => {
            firePointer(sec1Handle, 'pointerdown', { clientX: 20, clientY: sec1Rect.top + 20 });
            firePointer(window, 'pointermove', { clientX: 20, clientY: childRect.top + 20 });
        });

        expect(container.querySelector('[data-testid="toc-drop-inside-badge-sec_1_child"]')).toBeNull();
        expect(container.querySelector('[data-testid="toc-drag-ghost"]')?.classList.contains('is-invalid')).toBe(true);

        await act(async () => {
            firePointer(window, 'pointerup', { clientX: 20, clientY: childRect.top + 20 });
        });
        await flush();
        expect(sendSpy).not.toHaveBeenCalled();

        // 2. Drag sec_2 onto middle of requirement req_node_a -> degrades to before/after, never inside
        const sec2Handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-sec_2"]')!;
        const sec2Rect = rects.get('sec_2')!;
        const reqARect = rects.get('req_node_a')!;

        await act(async () => {
            firePointer(sec2Handle, 'pointerdown', { clientX: 20, clientY: sec2Rect.top + 20 });
            firePointer(window, 'pointermove', { clientX: 20, clientY: reqARect.top + 22 });
        });

        expect(container.querySelector('[data-testid="toc-drop-inside-badge-req_node_a"]')).toBeNull();
        expect(container.querySelector('[data-testid="toc-drop-line-req_node_a-after"]')).toBeTruthy();

        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
    });

    it('D05: preserves unsaved edits and activeTocId when dragging TOC nodes', async () => {
        await mountWorkspace();

        // Select req_node_a and edit its title without saving
        const reqARow = container.querySelector<HTMLElement>('[data-testid="toc-node-req_node_a"]')!;
        await act(async () => {
            reqARow.click();
        });
        await flush();

        const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="子功能名称"]')!;
        expect(titleInput.value).toBe('需求条目A');
        await act(async () => {
            setNativeValue(titleInput, '需求条目A-未保存修改');
        });
        expect(container.querySelector('[data-testid="prd-save-status"]')?.textContent).toBe('未保存');

        // Drag sec_2 after req_node_b
        const rects = mockTocRowRects(container);
        const sec2Handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-sec_2"]')!;
        const sec2Rect = rects.get('sec_2')!;
        const reqBRect = rects.get('req_node_b')!;

        await act(async () => {
            firePointer(sec2Handle, 'pointerdown', { clientX: 20, clientY: sec2Rect.top + 20 });
            firePointer(window, 'pointermove', { clientX: 20, clientY: reqBRect.top + 36 });
            firePointer(window, 'pointerup', { clientX: 20, clientY: reqBRect.top + 36 });
        });
        await flush();

        // Active node and unsaved input must remain intact
        expect(
            container.querySelector('[data-testid="toc-node-req_node_a"]')?.classList.contains('active'),
        ).toBe(true);
        expect(container.querySelector<HTMLInputElement>('input[aria-label="子功能名称"]')?.value).toBe(
            '需求条目A-未保存修改',
        );
        expect(container.querySelector('[data-testid="prd-save-status"]')?.textContent).toBe('未保存');
    });

    it('D06: hides drag handles and shows hint when TOC search or status filter is active', async () => {
        await mountWorkspace();
        expect(container.querySelector('[data-testid="toc-drag-handle-sec_1"]')).toBeTruthy();
        expect(container.querySelector('[data-testid="toc-drag-filter-hint"]')).toBeNull();

        // Search query active
        const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索目录标题"]')!;
        await act(async () => {
            setNativeValue(searchInput, '架构');
        });
        expect(container.querySelector('[data-testid^="toc-drag-handle-"]')).toBeNull();
        expect(container.querySelector('[data-testid="toc-drag-filter-hint"]')?.textContent).toContain(
            '清空搜索与筛选后可拖拽调整目录',
        );

        // Clear search -> handles reappear
        await act(async () => {
            setNativeValue(searchInput, '');
        });
        expect(container.querySelector('[data-testid="toc-drag-handle-sec_1"]')).toBeTruthy();

        // Status filter active
        const pendingPill = Array.from(container.querySelectorAll<HTMLButtonElement>('.prd-toc-filter-pill')).find(
            (b) => b.textContent?.includes('含待确认'),
        )!;
        await act(async () => {
            pendingPill.click();
        });
        expect(container.querySelector('[data-testid^="toc-drag-handle-"]')).toBeNull();
        expect(container.querySelector('[data-testid="toc-drag-filter-hint"]')).toBeTruthy();
    });

    it('D07: rolls back optimistic TOC move and shows error Toast when API fails', async () => {
        await mountWorkspace({
            onMove: async () => {
                throw new Error('无权限调整目录顺序');
            },
        });

        const initialIds = Array.from(container.querySelectorAll<HTMLElement>('[data-toc-node-id]')).map(
            (el) => el.dataset.tocNodeId,
        );

        const rects = mockTocRowRects(container);
        const handle = container.querySelector<HTMLElement>('[data-testid="toc-drag-handle-req_node_a"]')!;
        const reqARect = rects.get('req_node_a')!;
        const reqBRect = rects.get('req_node_b')!;

        await act(async () => {
            firePointer(handle, 'pointerdown', { clientX: 20, clientY: reqARect.top + 20 });
            firePointer(window, 'pointermove', { clientX: 20, clientY: reqBRect.top + 35 });
            firePointer(window, 'pointerup', { clientX: 20, clientY: reqBRect.top + 35 });
        });
        await flush();

        // Rolled back to initial order
        const rolledBackIds = Array.from(container.querySelectorAll<HTMLElement>('[data-toc-node-id]')).map(
            (el) => el.dataset.tocNodeId,
        );
        expect(rolledBackIds).toEqual(initialIds);

        // Error toast visible
        const errorToast = container.querySelector('.toast.toast-error');
        expect(errorToast?.textContent).toContain('无权限调整目录顺序');
    });

    it('supports "移动到…" modal fallback, filtering out self, descendants, and requirements', async () => {
        const { sendSpy } = await mountWorkspace();

        // Open ··· menu on sec_1
        const moreBtn = container.querySelector<HTMLButtonElement>('[data-testid="toc-more-sec_1"]')!;
        await act(async () => {
            moreBtn.click();
        });

        const moveBtn = container.querySelector<HTMLButtonElement>('button[aria-label="移动到 第一章 概述"]')!;
        expect(moveBtn).toBeTruthy();
        await act(async () => {
            moveBtn.click();
        });

        const modal = container.querySelector('[data-testid="toc-move-modal"]')!;
        expect(modal).toBeTruthy();

        const select = modal.querySelector<HTMLSelectElement>('select[aria-label="目标父级章节"]')!;
        const optionValues = Array.from(select.options).map((o) => o.value);
        // Should contain root ('') and sec_2, but NOT sec_1 (self), sec_1_child (descendant), or requirements
        expect(optionValues).toEqual(['', 'sec_2']);

        await act(async () => {
            setNativeValue(select, 'sec_2');
        });

        const submitBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
            b.textContent?.includes('确认移动'),
        )!;
        await act(async () => {
            submitBtn.click();
        });
        await flush();

        expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_1/toc/move', 'POST', {
            node_id: 'sec_1',
            target_parent_id: 'sec_2',
            target_position: 0,
        });
        expect(container.querySelector('[data-testid="toc-move-modal"]')).toBeNull();
    });
});
