// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import { DialogProvider } from '../ui';
import PrdImportReview from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import PrdWorkspace from './PrdWorkspace';
import type {
    PrdImportBatch,
    PrdImportCandidate,
    PrdProductLine,
    PrdProjectItem,
    PrdRequirementDetail,
    PrdRequirementSummary,
    PrdTocNode,
    PrdWorkspaceData,
    RichDoc,
} from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({
        value,
        label,
        hideToolbar,
        autoGrow,
    }: {
        value?: RichDoc;
        label?: string;
        hideToolbar?: boolean;
        autoGrow?: boolean;
    }) => (
        <div
            data-testid={`mock-rich-${label || 'editor'}`}
            data-hide-toolbar={String(Boolean(hideToolbar))}
            data-autogrow={String(Boolean(autoGrow))}
        >
            {JSON.stringify(value || {})}
        </div>
    ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

async function flush() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

function docWithText(text: string): RichDoc {
    if (!text) return { type: 'doc', content: [{ type: 'paragraph' }] };
    return {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    };
}

function makeMockApi(handlers: {
    get?: (path: string) => Promise<unknown> | unknown;
    send?: (path: string, method: string, data: unknown) => Promise<unknown> | unknown;
}) {
    const api = new Api();
    const getSpy = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
        if (!handlers.get) throw new Error(`Unexpected GET ${path}`);
        return handlers.get(path) as never;
    });
    const sendSpy = vi.spyOn(api, 'send').mockImplementation(async (path: string, method: string, data: unknown) => {
        if (!handlers.send) throw new Error(`Unexpected ${method} ${path}`);
        return handlers.send(path, method, data) as never;
    });
    return { api, getSpy, sendSpy };
}

describe('V1.2.6 Frontend Enhancements (Backlog #17 ~ #28)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        window.localStorage.clear();
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        window.localStorage.clear();
        vi.restoreAllMocks();
    });

    describe('API error mapping (#20)', () => {
        it('maps PRD_REQUIREMENT_IN_USE to clear Chinese archive guidance', () => {
            const err = new ApiError('PRD_REQUIREMENT_IN_USE', 409, '');
            expect(err.message).toContain('引用');
            expect(err.message).toContain('归档');
        });
    });

    describe('FE-1 (#17, #18, #21, #25, #27, #28): PrdWorkspace upgrades', () => {
        function buildWorkspaceFixture(): {
            ws: PrdWorkspaceData;
            itemDetails: Record<string, { item: PrdProjectItem }>;
        } {
            const item1: PrdProjectItem = {
                id: 'item_1',
                project_id: 'prj_126',
                source_requirement_id: 'req_1',
                source_version_id: 'ver_1',
                source_version_no: 1,
                source_product_line_id: 'ai',
                source_req_code: 'AI-001',
                title: 'GPU 算力池调度',
                module_name: '调度',
                submodule_name: '池化',
                preconditions: docWithText('已接入旧平台集群'),
                description: docWithText('旧平台支持按卡调度任务'),
                constraints: docWithText('无'),
                pending_items: ['待确认最大并发数'],
                implementation_status: 'pending_confirmation',
                customized_fields: [],
                revision: 2,
                upgrade_available: false,
                latest_standard_version_no: 1,
                updated_at: '2026-12-14T00:00:00Z',
            };
            const item2: PrdProjectItem = {
                id: 'item_2',
                project_id: 'prj_126',
                source_requirement_id: 'req_2',
                source_version_id: 'ver_2',
                source_version_no: 1,
                source_product_line_id: 'ai',
                source_req_code: 'AI-002',
                title: '镜像仓库同步',
                module_name: '镜像',
                submodule_name: '同步',
                preconditions: docWithText('已登录旧平台'),
                description: docWithText('旧平台自动同步私有镜像'),
                constraints: docWithText('无'),
                pending_items: [],
                implementation_status: 'implemented',
                customized_fields: [],
                revision: 3,
                upgrade_available: true,
                latest_standard_version_no: 2,
                updated_at: '2026-12-14T00:00:00Z',
            };
            const toc: PrdTocNode[] = [
                {
                    id: 'toc_root',
                    project_id: 'prj_126',
                    parent_id: null,
                    position: 0,
                    node_kind: 'section',
                    title: '1. 功能需求',
                    item_id: null,
                    free_content: docWithText('概述'),
                    enabled: true,
                    preset_key: '',
                    updated_at: '2026-12-14T00:00:00Z',
                },
                {
                    id: 'toc_req_1',
                    project_id: 'prj_126',
                    parent_id: 'toc_root',
                    position: 0,
                    node_kind: 'requirement',
                    title: 'GPU 算力池调度',
                    item_id: 'item_1',
                    free_content: docWithText(''),
                    enabled: true,
                    preset_key: '',
                    updated_at: '2026-12-14T00:00:00Z',
                },
                {
                    id: 'toc_req_2',
                    project_id: 'prj_126',
                    parent_id: 'toc_root',
                    position: 1,
                    node_kind: 'requirement',
                    title: '镜像仓库同步',
                    item_id: 'item_2',
                    free_content: docWithText(''),
                    enabled: false,
                    preset_key: '',
                    updated_at: '2026-12-14T00:00:00Z',
                },
            ];
            return {
                ws: {
                    project: { id: 'prj_126', name: '智算V126', customer: '客户A', platform_name: '智算平台' },
                    workspace: {
                        project_id: 'prj_126',
                        document_title: '智算V126 客户需规',
                        word_template_id: 'tpl_1',
                        draft_revision: 5,
                        updated_at: '2026-12-14T00:00:00Z',
                    },
                    can_edit: true,
                    items: [item1, item2],
                    toc,
                    latest_review: null,
                },
                itemDetails: {
                    item_1: { item: item1 },
                    item_2: { item: item2 },
                },
            };
        }

        it('renders full-width viewport-locked layout (#21/#25), tri-state cascade TOC checkboxes (#17), and draggable splitter (#18)', async () => {
            const { ws, itemDetails } = buildWorkspaceFixture();
            window.localStorage.setItem('mf_prd_toc_width', '340');
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_126') return ws;
                    if (path === '/prd/projects/prj_126/items/item_1') {
                        return { ...itemDetails.item_1, pinned_standard: null, latest_standard: null, diff_vs_pinned: {}, upgrade_diff: null };
                    }
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/projects/prj_126/toc/toc_root' && method === 'PUT') {
                        const body = data as { enabled: boolean; cascade?: boolean };
                        const updatedToc = ws.toc.map((n) => ({ ...n, enabled: body.enabled }));
                        return { node: updatedToc[0], toc: updatedToc, draft_revision: 6 };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_126" onBack={vi.fn()} />
                    </DialogProvider>,
                );
            });
            await flush();

            // #21 + #25 + Wave 2: PrdEditorShell 4-bar locked layout & independent scroll containers
            const shellEl = container.querySelector('[data-testid="prd-editor-shell"]') as HTMLElement;
            expect(shellEl).not.toBeNull();
            expect(container.querySelector('.prd-toc-list.prd-thin-scroll')).not.toBeNull();
            expect(container.querySelector('[data-testid="prd-doc-scroll"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="prd-author-toolbar-slot"]')).not.toBeNull();

            // #18: Restored TOC width from localStorage + keyboard/pointer resize persists clamped value
            const splitter = container.querySelector('[data-testid="prd-shell-splitter"]') as HTMLElement;
            expect(splitter).not.toBeNull();
            expect(splitter.getAttribute('aria-valuenow')).toBe('340');
            await act(async () => {
                splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            });
            expect(splitter.getAttribute('aria-valuenow')).toBe('348');
            expect(window.localStorage.getItem('mf_prd_toc_width')).toBe('348');

            // #18: Hover overlay only exposes + and ···; clicking ··· reveals menu with 上移/下移/新增子节点/删除
            expect(container.querySelector('[data-testid="toc-more-menu-toc_root"]')).toBeNull();
            const moreBtn = container.querySelector('[data-testid="toc-more-toc_root"]') as HTMLButtonElement;
            await act(async () => {
                moreBtn.click();
            });
            const menu = container.querySelector('[data-testid="toc-more-menu-toc_root"]') as HTMLElement;
            expect(menu).not.toBeNull();
            expect(menu.textContent).toContain('上移');
            expect(menu.textContent).toContain('下移');
            expect(menu.textContent).toContain('新增子节点');
            expect(menu.textContent).toContain('删除');

            // #17: Tri-state checkbox (toc_root has 1 enabled child + 1 disabled child => indeterminate)
            const rootCheckbox = container.querySelector(
                '[data-testid="toc-node-toc_root"] input[type="checkbox"]',
            ) as HTMLInputElement;
            expect(rootCheckbox.title).toBe('是否纳入 Word 导出');
            expect(rootCheckbox.indeterminate).toBe(true);
            expect(rootCheckbox.getAttribute('data-tri-state')).toBe('indeterminate');

            // Clicking indeterminate parent checks all with cascade: true
            await act(async () => {
                rootCheckbox.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_126/toc/toc_root', 'PUT', {
                enabled: true,
                cascade: true,
            });
            expect(rootCheckbox.indeterminate).toBe(false);
            expect(rootCheckbox.checked).toBe(true);
            expect(rootCheckbox.getAttribute('data-tri-state')).toBe('checked');
        });

        it('filters TOC by title search (auto-expanding collapsed ancestors & restoring on clear) and status pills (#27)', async () => {
            const { ws } = buildWorkspaceFixture();
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_126') return ws;
                    throw new Error(`Unexpected GET ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_126" onBack={vi.fn()} />
                    </DialogProvider>,
                );
            });
            await flush();

            // Collapse toc_root first
            const toggleBtn = container.querySelector('[data-testid="toc-toggle-toc_root"]') as HTMLButtonElement;
            await act(async () => {
                toggleBtn.click();
            });
            expect(container.querySelector('[data-testid="toc-node-toc_req_1"]')).toBeNull();

            // Search for '镜像' -> auto-expands toc_root to show matching child toc_req_2
            const searchInput = container.querySelector('input[aria-label="搜索目录标题"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(searchInput, '镜像');
            });
            expect(container.querySelector('[data-testid="toc-node-toc_root"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_req_2"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_req_1"]')).toBeNull();

            // Clearing search restores original collapsed state
            const clearBtn = container.querySelector('button[aria-label="清空目录搜索"]') as HTMLButtonElement;
            await act(async () => {
                clearBtn.click();
            });
            expect(container.querySelector('[data-testid="toc-node-toc_req_2"]')).toBeNull();

            // Filter pill: 含待确认 (1) -> shows toc_req_1 with ancestor toc_root
            const pendingPill = Array.from(container.querySelectorAll('.prd-toc-filter-pill')).find((b) =>
                b.textContent?.includes('含待确认 (1)'),
            ) as HTMLButtonElement;
            expect(pendingPill).toBeDefined();
            await act(async () => {
                pendingPill.click();
            });
            expect(container.querySelector('[data-testid="toc-node-toc_req_1"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_req_2"]')).toBeNull();

            // Filter pill: 有新版可升级 (1) -> shows toc_req_2 with ancestor toc_root
            const upgradePill = Array.from(container.querySelectorAll('.prd-toc-filter-pill')).find((b) =>
                b.textContent?.includes('有新版可升级 (1)'),
            ) as HTMLButtonElement;
            expect(upgradePill).toBeDefined();
            await act(async () => {
                upgradePill.click();
            });
            expect(container.querySelector('[data-testid="toc-node-toc_req_2"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_req_1"]')).toBeNull();
        });

        it('previews and applies cross-requirement batch replacement with selective items and expected_revision (#28)', async () => {
            const { ws, itemDetails } = buildWorkspaceFixture();
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_126') return ws;
                    if (path === '/prd/projects/prj_126/items/item_1') {
                        return { ...itemDetails.item_1, pinned_standard: null, latest_standard: null, diff_vs_pinned: {}, upgrade_diff: null };
                    }
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/prd/projects/prj_126/replacements/preview' && method === 'POST') {
                        return {
                            total_matches: 3,
                            draft_revision: 5,
                            matched_items: [
                                {
                                    item_id: 'item_1',
                                    title: 'GPU 算力池调度',
                                    match_count: 2,
                                    samples: [{ section: 'description', before: '旧平台支持按卡调度', after: '智算新平台支持按卡调度' }],
                                },
                                {
                                    item_id: 'item_2',
                                    title: '镜像仓库同步',
                                    match_count: 1,
                                    samples: [{ section: 'preconditions', before: '已登录旧平台', after: '已登录智算新平台' }],
                                },
                            ],
                        };
                    }
                    if (path === '/prd/projects/prj_126/replacements/apply' && method === 'POST') {
                        return { replaced_items: 1, total_replacements: 2, draft_revision: 6 };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_126" onBack={vi.fn()} />
                    </DialogProvider>,
                );
            });
            await flush();

            // Open batch replace modal via 「更多」 dropdown in project bar
            const moreTrigger = container.querySelector('[data-testid="prd-project-more-trigger"]') as HTMLButtonElement;
            expect(moreTrigger).not.toBeNull();
            await act(async () => {
                moreTrigger.click();
            });
            const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('批量替换'),
            ) as HTMLButtonElement;
            expect(openBtn).toBeDefined();
            await act(async () => {
                openBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-batch-replace-modal"]')).not.toBeNull();

            // Fill find & replace
            setNativeValue(container.querySelector('input[aria-label="查找内容"]') as HTMLInputElement, '旧平台');
            setNativeValue(container.querySelector('input[aria-label="替换为"]') as HTMLInputElement, '智算新平台');

            // Click preview
            const previewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('预览替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                previewBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_126/replacements/preview', 'POST', {
                find: '旧平台',
                replace: '智算新平台',
                case_sensitive: false,
            });
            const previewBox = container.querySelector('[data-testid="prd-replace-preview"]') as HTMLElement;
            expect(previewBox.textContent).toContain('共命中 3 处');
            expect(previewBox.textContent).toContain('GPU 算力池调度');
            expect(previewBox.textContent).toContain('智算新平台支持按卡调度');

            // Uncheck item_2 so only item_1 is applied
            const item2Check = container.querySelector('input[aria-label="选择替换 镜像仓库同步"]') as HTMLInputElement;
            await act(async () => {
                item2Check.click();
            });

            // Click apply
            const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('应用替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                applyBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_126/replacements/apply', 'POST', {
                find: '旧平台',
                replace: '智算新平台',
                case_sensitive: false,
                item_ids: ['item_1'],
                expected_revision: 5,
            });
            expect(container.querySelector('[data-testid="prd-batch-replace-modal"]')).toBeNull();
            expect(container.textContent).toContain('已完成批量替换：更新 1 条需求，共替换 2 处');
        });

        it('guards unsaved active item edits during batch replacement (#28 P1 fix)', async () => {
            const { ws, itemDetails } = buildWorkspaceFixture();
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_126') return ws;
                    if (path === '/prd/projects/prj_126/items/item_1') {
                        return { ...itemDetails.item_1, pinned_standard: null, latest_standard: null, diff_vs_pinned: {}, upgrade_diff: null };
                    }
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/prd/projects/prj_126/replacements/preview' && method === 'POST') {
                        return {
                            total_matches: 3,
                            draft_revision: 5,
                            matched_items: [
                                {
                                    item_id: 'item_1',
                                    title: 'GPU 算力池调度',
                                    match_count: 2,
                                    samples: [{ section: 'description', before: '旧平台支持', after: '新平台支持' }],
                                },
                                {
                                    item_id: 'item_2',
                                    title: '镜像仓库同步',
                                    match_count: 1,
                                    samples: [{ section: 'preconditions', before: '旧平台就绪', after: '新平台就绪' }],
                                },
                            ],
                        };
                    }
                    if (path === '/prd/projects/prj_126/replacements/apply' && method === 'POST') {
                        return { replaced_items: 1, total_replacements: 1, draft_revision: 6 };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_126" onBack={vi.fn()} />
                    </DialogProvider>,
                );
            });
            await flush();

            // Select item_1 and modify its title without saving
            const req1Row = container.querySelector('[data-testid="toc-node-toc_req_1"]') as HTMLElement;
            await act(async () => {
                req1Row.click();
            });
            await flush();
            const titleInput = container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(titleInput, '未保存新标题');
            });
            expect(titleInput.value).toBe('未保存新标题');

            // Open batch replace and preview via 「更多」 dropdown
            const moreTrigger = container.querySelector('[data-testid="prd-project-more-trigger"]') as HTMLButtonElement;
            await act(async () => {
                moreTrigger.click();
            });
            const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('批量替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                openBtn.click();
            });
            const findInput = container.querySelector('input[aria-label="查找内容"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(findInput, '旧平台');
            });
            const previewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('预览替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                previewBtn.click();
            });
            await flush();

            // Attempt apply while active item_1 is checked -> 3-choice leave dialog appears; cancel preserves unsaved title
            const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('应用替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                applyBtn.click();
            });
            await flush();
            const confirmDialog = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]') as HTMLElement;
            expect(confirmDialog).not.toBeNull();
            expect(confirmDialog.textContent).toContain('未保存修改');
            const cancelConfirmBtn = Array.from(confirmDialog.querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '取消',
            ) as HTMLButtonElement;
            await act(async () => {
                cancelConfirmBtn.click();
            });
            await flush();
            expect(sendSpy).not.toHaveBeenCalledWith('/prd/projects/prj_126/replacements/apply', 'POST', expect.anything());
            expect((container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement).value).toBe('未保存新标题');

            // Uncheck active item_1 (apply only to item_2) -> applies without clobbering item_1's unsaved title
            const item1Check = container.querySelector('input[aria-label="选择替换 GPU 算力池调度"]') as HTMLInputElement;
            await act(async () => {
                item1Check.click();
            });
            await act(async () => {
                applyBtn.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_126/replacements/apply', 'POST', {
                find: '旧平台',
                replace: '',
                case_sensitive: false,
                item_ids: ['item_2'],
                expected_revision: 5,
            });
            expect((container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement).value).toBe('未保存新标题');
        });
    });

    describe('FE-2 (#19, #20): PrdLibrary unified wide drawer, fullscreen, prev/next, and admin safe delete', () => {
        const LINES: PrdProductLine[] = [
            { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 2 },
        ];
        const REQS: PrdRequirementSummary[] = [
            {
                id: 'req_1',
                req_code: 'AI-001',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '实例',
                title: '创建开发环境',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_1',
                latest_version_no: 1,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-14T00:00:00Z',
            },
            {
                id: 'req_2',
                req_code: 'AI-002',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '训练管理',
                submodule_name: '任务',
                title: '提交训练任务',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_2',
                latest_version_no: 1,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-14T00:00:00Z',
            },
        ];

        function makeDetail(req: PrdRequirementSummary): PrdRequirementDetail {
            return {
                ...req,
                versions: [
                    {
                        id: req.latest_version_id || 'v_1',
                        requirement_id: req.id,
                        version_no: 1,
                        status: 'published',
                        title: req.title,
                        module_name: req.module_name,
                        submodule_name: req.submodule_name,
                        preconditions: docWithText('前提'),
                        description: docWithText('说明'),
                        constraints: docWithText('约束'),
                        applicable_versions: [],
                        dependencies: [],
                        pending_items: [],
                        implementation_status: 'implemented',
                        source_batch_id: null,
                        source_filename: '',
                        source_path: '',
                        source_locator: {},
                        published_by: 'admin',
                        published_at: '2026-12-14T00:00:00Z',
                        created_by: 'admin',
                        created_at: '2026-12-14T00:00:00Z',
                        updated_at: '2026-12-14T00:00:00Z',
                    },
                ],
            };
        }

        it('opens detail & create in unified wide right drawer with fullscreen toggle, prev/next, and shared toolbar (#19)', async () => {
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return LINES;
                    if (path.startsWith('/prd/requirements?')) return REQS;
                    if (path === '/prd/requirements') return REQS;
                    if (path === '/prd/requirements/req_1') return makeDetail(REQS[0]);
                    if (path === '/prd/requirements/req_2') return makeDetail(REQS[1]);
                    throw new Error(`Unexpected GET ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdLibrary api={api} actor={{ id: 'u1', username: 'editor', role: 'editor' }} />
                    </DialogProvider>,
                );
            });
            await flush();

            expect(container.querySelector('[data-testid="prd-lib-drawer"]')).toBeNull();
            // Editor should NOT see admin delete button
            const row1 = container.querySelector('[data-testid="prd-library-row-req_1"]') as HTMLElement;
            await act(async () => {
                row1.click();
            });
            await flush();

            const drawer = container.querySelector('[data-testid="prd-lib-drawer"]') as HTMLElement;
            expect(drawer).not.toBeNull();
            expect(drawer.textContent).toContain('AI-001 · 创建开发环境');
            expect(drawer.querySelector('[data-testid="prd-lib-delete-btn"]')).toBeNull();
            expect(drawer.getAttribute('data-fullscreen')).toBe('false');

            // Toggle fullscreen on & off
            const fsBtn = drawer.querySelector('button[aria-label="全屏"]') as HTMLButtonElement;
            await act(async () => {
                fsBtn.click();
            });
            expect(drawer.getAttribute('data-fullscreen')).toBe('true');
            expect(drawer.className).toContain('fullscreen');
            const exitFsBtn = drawer.querySelector('button[aria-label="退出全屏"]') as HTMLButtonElement;
            await act(async () => {
                exitFsBtn.click();
            });
            expect(drawer.getAttribute('data-fullscreen')).toBe('false');

            // Navigate to next item in drawer
            const nextBtn = Array.from(drawer.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('下一条'),
            ) as HTMLButtonElement;
            await act(async () => {
                nextBtn.click();
            });
            await flush();
            expect(drawer.textContent).toContain('AI-002 · 提交训练任务');

            // Close via Escape
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            });
            await flush();
            expect(container.querySelector('[data-testid="prd-lib-drawer"]')).toBeNull();

            // Click 新增标准子功能 -> opens same right wide drawer in create mode with shared toolbar & hideToolbar editors
            const createBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('新增标准子功能'),
            ) as HTMLButtonElement;
            await act(async () => {
                createBtn.click();
            });
            await flush();
            const createDrawer = container.querySelector('[data-testid="prd-lib-drawer"]') as HTMLElement;
            expect(createDrawer).not.toBeNull();
            expect(createDrawer.textContent).toContain('新增标准子功能');
            expect(createDrawer.querySelector('[data-testid="prd-lib-create-doc-flow"]')).not.toBeNull();
            const editors = Array.from(createDrawer.querySelectorAll('[data-hide-toolbar]'));
            expect(editors.length).toBe(3);
            expect(editors.every((el) => el.getAttribute('data-hide-toolbar') === 'true')).toBe(true);
        });

        it('allows admin to safely delete unreferenced requirement and surfaces 409 PRD_REQUIREMENT_IN_USE guidance (#20)', async () => {
            let remaining = [...REQS];
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return LINES;
                    if (path === '/prd/requirements') return remaining;
                    if (path === '/prd/requirements/req_1') return makeDetail(REQS[0]);
                    if (path === '/prd/requirements/req_2') return makeDetail(REQS[1]);
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/prd/requirements/req_1' && method === 'DELETE') {
                        throw new ApiError(
                            'PRD_REQUIREMENT_IN_USE',
                            409,
                            '该标准需求已被 2 个项目引用，暂不支持物理删除，请改用归档',
                            { project_count: 2 },
                        );
                    }
                    if (path === '/prd/requirements/req_2' && method === 'DELETE') {
                        remaining = remaining.filter((r) => r.id !== 'req_2');
                        return { deleted: true, id: 'req_2', removed_versions: 1, removed_assets: 0, cleanup_pending: false };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdLibrary api={api} actor={{ id: 'u_admin', username: 'admin', role: 'admin' }} />
                    </DialogProvider>,
                );
            });
            await flush();

            // 1. Referenced req_1 -> 409 PRD_REQUIREMENT_IN_USE shown clearly
            await act(async () => {
                (container.querySelector('[data-testid="prd-library-row-req_1"]') as HTMLElement).click();
            });
            await flush();
            await act(async () => {
                (container.querySelector('[data-testid="prd-lib-delete-btn"]') as HTMLButtonElement).click();
            });
            await flush();
            const confirmBtn1 = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '确认删除') as HTMLButtonElement;
            expect(confirmBtn1).toBeDefined();
            await act(async () => {
                confirmBtn1.click();
            });
            await flush();
            expect(container.textContent).toContain('已被 2 个项目引用');
            expect(container.textContent).toContain('请改用归档');
            expect(container.querySelector('[data-testid="prd-lib-drawer"]')).not.toBeNull();

            // 2. Unreferenced req_2 -> deleted, Toast shown, drawer closed, list refreshed
            await act(async () => {
                (container.querySelector('[data-testid="prd-library-row-req_2"]') as HTMLElement).click();
            });
            await flush();
            await act(async () => {
                (container.querySelector('[data-testid="prd-lib-delete-btn"]') as HTMLButtonElement).click();
            });
            await flush();
            const confirmBtn2 = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '确认删除') as HTMLButtonElement;
            await act(async () => {
                confirmBtn2.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/requirements/req_2', 'DELETE', {});
            expect(container.querySelector('[data-testid="prd-lib-drawer"]')).toBeNull();
            expect(container.textContent).toContain('已永久删除标准需求 AI-002');
            expect(container.querySelector('[data-testid="prd-library-row-req_2"]')).toBeNull();
        });
    });

    describe('FE-3 (#22, #23, #24, #25): PrdImportReview filters, select-all importable, and merge confirmation', () => {
        const LINES: PrdProductLine[] = [
            { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 1 },
        ];

        function makeCand(overrides: Partial<PrdImportCandidate> & { id: string; title: string }): PrdImportCandidate {
            return {
                batch_id: 'b_126',
                position: 0,
                module_name: '开发环境',
                submodule_name: '实例',
                source_path: `3.1 ${overrides.title}`,
                source_locator: { body_index: 1 },
                mapping_mode: 'heading',
                implementation_status: 'implemented',
                target_req_id: null,
                matched_requirement: null,
                preconditions: docWithText('已登录'),
                description: docWithText('详细说明'),
                constraints: docWithText('无'),
                pending_items: [],
                diagnostics: [],
                status: 'pending',
                published_req_id: null,
                published_version_id: null,
                updated_at: '2026-12-14T00:00:00Z',
                ...overrides,
            };
        }

        function makeBatch(): PrdImportBatch {
            return {
                id: 'b_126',
                product_line_id: 'ai',
                filename: 'V126需求.docx',
                sha256: 'sha126',
                bytes: 1024,
                parser_version: 'v1.2.6',
                state: 'succeeded',
                attempts: 1,
                error_code: null,
                error_message: null,
                created_by: 'admin',
                created_at: '2026-12-14T00:00:00Z',
                updated_at: '2026-12-14T00:00:00Z',
                candidate_count: 4,
                published_count: 0,
                outline: [],
                diagnostics: [],
                candidates: [
                    makeCand({ id: 'c_ready', title: '碎片一：创建实例', readiness_state: 'ready', default_selected: true }),
                    makeCand({
                        id: 'c_pend',
                        title: '碎片二：配额校验',
                        readiness_state: 'ready_with_pending',
                        pending_items: ['待确认配额'],
                        default_selected: true,
                    }),
                    makeCand({
                        id: 'c_conflict',
                        title: '重名冲突条目',
                        readiness_state: 'conflict',
                        default_selected: false,
                        matched_requirement: {
                            id: 'req_x',
                            req_code: 'AI-009',
                            title: '重名冲突条目',
                            module_name: '开发环境',
                            submodule_name: '实例',
                            latest_version_no: 1,
                            edit_status: 'published',
                        },
                    }),
                    makeCand({
                        id: 'c_blocked',
                        title: '正文缺失阻断条目',
                        description: docWithText(''),
                        readiness_state: 'blocked',
                        default_selected: false,
                        blocking_reasons: ['缺少需求说明'],
                    }),
                ],
                existing_requirements: [],
            };
        }

        it('filters by 可直接导入 / 需处理, tightens 全选可导入, and confirms merge with custom title & highlight (#23/#24)', async () => {
            let currentBatch = makeBatch();
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [currentBatch];
                    if (path === '/prd/import-rules') return [];
                    if (path === '/prd/imports/b_126') return currentBatch;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/imports/b_126/candidates/merge' && method === 'POST') {
                        const body = data as { candidate_ids: string[]; merged_title?: string };
                        const merged = makeCand({
                            id: 'c_ready',
                            title: body.merged_title || '创建实例与配额校验',
                            readiness_state: 'ready',
                            default_selected: true,
                        });
                        currentBatch = {
                            ...currentBatch,
                            candidates: [merged, currentBatch.candidates![2], currentBatch.candidates![3]],
                        };
                        return merged;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdImportReview api={api} productLines={LINES} selectedLine="ai" />
                    </DialogProvider>,
                );
            });
            await flush();

            // #23: Filter pills 可直接导入 (2) and 需处理 (2)
            const importablePill = Array.from(container.querySelectorAll('.prd-filter-pill')).find((b) =>
                b.textContent?.includes('可直接导入 (2)'),
            ) as HTMLButtonElement;
            const needsActionPill = Array.from(container.querySelectorAll('.prd-filter-pill')).find((b) =>
                b.textContent?.includes('需处理 (2)'),
            ) as HTMLButtonElement;
            expect(importablePill).toBeDefined();
            expect(needsActionPill).toBeDefined();

            await act(async () => {
                needsActionPill.click();
            });
            expect(container.querySelector('[data-testid="candidate-row-c_conflict"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="candidate-row-c_blocked"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="candidate-row-c_ready"]')).toBeNull();

            await act(async () => {
                importablePill.click();
            });
            expect(container.querySelector('[data-testid="candidate-row-c_ready"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="candidate-row-c_pend"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="candidate-row-c_conflict"]')).toBeNull();

            // Switch back to all and verify 全选可导入 never checks conflict/blocked
            const allPill = Array.from(container.querySelectorAll('.prd-filter-pill')).find((b) =>
                b.textContent?.includes('全部 (4)'),
            ) as HTMLButtonElement;
            await act(async () => {
                allPill.click();
            });
            const conflictCb = container.querySelector('input[aria-label="选择候选 重名冲突条目"]') as HTMLInputElement;
            const blockedCb = container.querySelector('input[aria-label="选择候选 正文缺失阻断条目"]') as HTMLInputElement;
            expect(conflictCb.checked).toBe(false);
            expect(blockedCb.checked).toBe(false);

            // #24 & #35: Enter 合并碎片 mode -> select 2 candidates -> click 合并所选 -> opens confirmation modal -> edit merged title -> confirm
            const enterMergeBtn = container.querySelector('[data-testid="prd-import-enter-merge-btn"]') as HTMLButtonElement;
            await act(async () => {
                enterMergeBtn.click();
            });
            await act(async () => {
                (container.querySelector('[data-testid="candidate-row-c_ready"] input[type="checkbox"]') as HTMLInputElement).click();
                (container.querySelector('[data-testid="candidate-row-c_pend"] input[type="checkbox"]') as HTMLInputElement).click();
            });
            const mergeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('合并所选 (2)'),
            ) as HTMLButtonElement;
            await act(async () => {
                mergeBtn.click();
            });
            const mergeModal = container.querySelector('[data-testid="prd-import-merge-modal"]') as HTMLElement;
            expect(mergeModal).not.toBeNull();
            expect(mergeModal.textContent).toContain('物理移除');

            const titleInput = mergeModal.querySelector('input[aria-label="合并后的主标题"]') as HTMLInputElement;
            setNativeValue(titleInput, '创建开发环境与配额校验');

            const confirmMergeBtn = Array.from(mergeModal.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认合并'),
            ) as HTMLButtonElement;
            await act(async () => {
                confirmMergeBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/imports/b_126/candidates/merge', 'POST', {
                candidate_ids: ['c_ready', 'c_pend'],
                merged_title: '创建开发环境与配额校验',
            });
            expect(container.querySelector('[data-testid="prd-import-merge-modal"]')).toBeNull();
            expect(container.textContent).toContain('已合并为「创建开发环境与配额校验」');
            const mergedRow = container.querySelector('[data-testid="candidate-row-c_ready"]') as HTMLElement;
            expect(mergedRow.getAttribute('data-merged')).toBe('true');
            expect(container.querySelector('[data-testid="candidate-row-c_pend"]')).toBeNull();
        });
    });
});
