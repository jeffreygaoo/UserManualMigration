// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Api } from '../api';
import { DialogProvider } from '../ui';
import PrdWorkspace from './PrdWorkspace';
import { EMPTY_RICH_DOC, type PrdTocNode, type PrdTocNormalizeGroup, type PrdTocNormalizePreview, type PrdWorkspaceData } from './types';

vi.mock('./PrdRichEditor', () => ({ default: () => null }));

const base = '/prd/projects/prj';
const endpoint = `${base}/toc/normalize`;
const originalTitle = '服务 / 日志';
const conflictTitle = '接口 / 输入';

function node(id: string, title: string, parent_id: string | null = null): PrdTocNode {
    return {
        id, title, parent_id, project_id: 'prj', position: 0, node_kind: 'section',
        preset_key: '', item_id: null, enabled: true, free_content: EMPTY_RICH_DOC, updated_at: '',
    };
}

const ready: PrdTocNormalizeGroup = {
    group_id: 'ready', node_id: 'original', parent_id: null, original_title: originalTitle,
    suggested_segments: ['服务', '日志'], source_kind: 'structured', default_selected: true,
    status: 'ready', reason: '结构化来源一致', has_free_content: false, free_content_excerpt: '',
    conflict_node_id: null, conflict_excerpt: '', affected_requirement_count: 3, resulting_depth: 2,
};
const conflict: PrdTocNormalizeGroup = {
    ...ready, group_id: 'conflict', node_id: 'legacy', original_title: conflictTitle,
    suggested_segments: ['接口', '输入'], source_kind: 'legacy_text', default_selected: false,
    status: 'conflict', reason: '目标同名', has_free_content: true, free_content_excerpt: '原始正文',
    conflict_node_id: 'existing', conflict_excerpt: '已有章节正文',
};
const currentToc = [node('original', originalTitle), node('legacy', conflictTitle), node('existing', '输入')];
const suggestedToc = [node('parent', '服务'), node('original', '日志', 'parent'), ...currentToc.slice(1)];

function preview(overrides: Partial<PrdTocNormalizePreview> = {}): PrdTocNormalizePreview {
    return {
        project_revision: 5, plan_digest: 'initial-plan', current_toc: currentToc, suggested_toc: suggestedToc,
        groups: [ready, conflict], latest_undo: null,
        summary: { split_section_count: 1, reused_parent_count: 2, affected_requirement_count: 3, needs_confirmation_count: 1, max_depth: 9 },
        depth_warnings: [{ path: ['深层章节'], title: '深层章节', depth: 9, overflow: 1 }],
        ...overrides,
    };
}

function workspace(can_edit = true, toc = currentToc): PrdWorkspaceData {
    return {
        project: { id: 'prj', name: '测试项目', customer: '', platform_name: '' },
        workspace: { project_id: 'prj', document_title: '测试 PRD', word_template_id: '', draft_revision: 5, updated_at: '' },
        can_edit, items: [], latest_review: null, toc,
    };
}

describe('PRD TOC normalization', () => {
    let root: Root;
    let container: HTMLDivElement;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('innerWidth', 1440);
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    async function render(result = preview(), canEdit = true) {
        const get = vi.fn().mockResolvedValue(workspace(canEdit));
        const send = vi.fn().mockResolvedValue(result);
        const api = { get, send } as unknown as Api;
        await act(async () => root.render(<DialogProvider><PrdWorkspace api={api} projectId="prj" onBack={() => {}} /></DialogProvider>));
        return { get, send };
    }

    function button(title: string, parent: ParentNode = document) {
        const match = [...parent.querySelectorAll('button')].find((element) => element.textContent?.trim() === title);
        expect(match, title).toBeDefined();
        return match!;
    }

    async function click(title: string, parent?: ParentNode) {
        await act(async () => button(title, parent).click());
    }

    async function open() {
        await click('工具');
        await click('整理章节层级');
    }

    function modal() {
        const element = document.querySelector('.prd-normalize-modal');
        expect(element).toBeTruthy();
        return element!;
    }

    function checkbox(title: string) {
        return modal().querySelector<HTMLInputElement>(`input[aria-label="选择 ${title}"]`)!;
    }

    it('shows the entry for editors only', async () => {
        await render(preview(), false);
        expect(document.querySelector('[data-testid="prd-project-more-trigger"]')).toBeNull();
        await render();
        await click('工具');
        expect(button('整理章节层级').getAttribute('role')).toBe('menuitem');
    });

    it('protects unsaved edits before requesting a preview', async () => {
        const { send } = await render();
        const title = document.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '尚未保存');
            title.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await open();
        const leave = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')!;
        expect(leave.textContent).toContain('整理章节层级前，当前条目存在未保存修改，是否先保存？');
        for (const choice of ['保存后继续', '放弃修改', '取消']) expect(button(choice, leave)).toBeDefined();
        expect(send).not.toHaveBeenCalled();
        await click('取消', leave);
        expect(title.value).toBe('尚未保存');
        expect(send).not.toHaveBeenCalled();
    });

    it('previews both trees, highlights a group, shows conflict excerpts, and cancels without writing', async () => {
        const { send } = await render();
        await open();
        const dialog = modal();
        const summary = [...dialog.querySelectorAll('.prd-normalize-summary div')].map((element) => element.textContent);
        expect(summary).toEqual(['拟拆分章节数1', '复用父级数2', '受影响需求数3', '需确认项数1', '最大深度9 级（超过 8 级）']);
        const current = dialog.querySelector('[aria-label="当前目录"]')!;
        const suggested = dialog.querySelector('[aria-label="建议目录"]')!;
        expect(current.textContent).toContain(originalTitle);
        expect(suggested.querySelector('li li')?.textContent).toBe('日志');
        await click(originalTitle, dialog);
        expect(current.querySelector('[aria-current="true"]')?.textContent).toBe(originalTitle);
        expect(suggested.querySelector('[aria-current="true"]')?.textContent).toBe('日志');
        expect(dialog.textContent).toContain('原节点正文摘要原始正文');
        expect(dialog.textContent).toContain('冲突节点正文摘要已有章节正文');
        expect(checkbox(originalTitle).checked).toBe(true);
        expect(checkbox(conflictTitle).checked).toBe(false);
        await act(async () => checkbox(conflictTitle).click());
        expect(checkbox(conflictTitle).checked).toBe(true);
        await click('取消', dialog);
        expect(document.querySelector('.prd-normalize-modal')).toBeNull();
        expect(send.mock.calls.map(([path]) => path)).toEqual([`${endpoint}/preview`]);
    });

    it('refreshes a stale preview and applies the selected decisions with a new request ID', async () => {
        const { send, get } = await render();
        send.mockResolvedValueOnce(preview())
            .mockRejectedValueOnce(new ApiError('REVISION_CONFLICT', 409, '目录已变更'))
            .mockResolvedValueOnce(preview({ project_revision: 6, plan_digest: 'next-plan' }))
            .mockResolvedValueOnce({ toc: suggestedToc, draft_revision: 7, history_id: 'history', applied_count: 2 });
        await open();
        await click('应用所选', modal());
        expect(send.mock.calls[1]).toEqual([`${endpoint}/apply`, 'POST', {
            expected_revision: 5, plan_digest: 'initial-plan', selected_group_ids: ['ready'],
            decisions: {}, request_id: expect.any(String),
        }]);
        expect(send.mock.calls[2].slice(0, 3)).toEqual([`${endpoint}/preview`, 'POST', {}]);
        expect(modal().textContent).toContain('目录已发生并发变更');
        await act(async () => checkbox(conflictTitle).click());
        await click('保留为单个标题', modal());
        get.mockResolvedValue(workspace(true, suggestedToc));
        await click('应用所选', modal());
        expect(send.mock.calls[3]).toEqual([`${endpoint}/apply`, 'POST', {
            expected_revision: 6, plan_digest: 'next-plan', selected_group_ids: ['ready', 'conflict'],
            decisions: { conflict: { action: 'keep_single' } }, request_id: expect.any(String),
        }]);
        expect(send.mock.calls[3][2].request_id).not.toBe(send.mock.calls[1][2].request_id);
        expect(get).toHaveBeenCalledTimes(2);
        expect(document.querySelector('input[aria-label="章节标题"]')).toHaveProperty('value', '日志');
        expect(document.body.textContent).toContain('已整理 2 组章节');
    });

    it('confirms undo, sends the revision and history ID, and refreshes the workspace', async () => {
        const { send, get } = await render(preview({
            groups: [], latest_undo: { history_id: 'history', can_undo: true, applied_revision: 5, created_at: '' },
        }));
        send.mockResolvedValueOnce(preview({
            groups: [], latest_undo: { history_id: 'history', can_undo: true, applied_revision: 5, created_at: '' },
        })).mockResolvedValueOnce({ toc: currentToc, draft_revision: 6, undone: true });
        await open();
        expect(modal().textContent).toContain('当前目录层级已规整，无需整理');
        await click('撤销本次整理', modal());
        expect(send).toHaveBeenCalledTimes(1);
        await click('确认撤销');
        expect(send).toHaveBeenLastCalledWith(`${endpoint}/undo`, 'POST', { history_id: 'history', expected_revision: 5 });
        expect(get).toHaveBeenCalledTimes(2);
        expect(document.body.textContent).toContain('已撤销本次章节整理');
    });

    it('explains why an older normalization cannot be undone', async () => {
        const { send } = await render(preview({
            latest_undo: { history_id: 'history', can_undo: false, applied_revision: 4, created_at: '' },
        }));
        await open();
        expect(modal().textContent).toContain('整理后已有新修改，不支持自动撤销');
        expect(modal().textContent).not.toContain('撤销本次整理');
        expect(send).toHaveBeenCalledTimes(1);
    });
});
