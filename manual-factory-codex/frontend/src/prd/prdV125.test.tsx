// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import App from '../App';
import Projects from '../Projects';
import { DialogProvider } from '../ui';
import PrdImportReview from './PrdImportReview';
import PrdRequirementTreeSelect from './PrdRequirementTreeSelect';
import PrdWorkspace from './PrdWorkspace';
import type {
    PrdImportBatch,
    PrdImportCandidate,
    PrdProductLine,
    PrdRequirementSummary,
    PrdTocNode,
    PrdWorkspaceData,
    RichDoc,
} from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({ value, label }: { value?: RichDoc; label?: string }) => (
        <div data-testid={`mock-rich-${label || 'editor'}`}>{JSON.stringify(value || {})}</div>
    ),
}));

vi.mock('../AdminOverview', () => ({
    default: () => <div data-testid="mock-admin-overview" />,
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

describe('V1.2.5 Frontend Enhancements (Backlog #10 ~ #16)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        window.localStorage.clear();
        window.location.hash = '#/projects';
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        window.localStorage.clear();
        window.location.hash = '';
        vi.restoreAllMocks();
    });

    describe('FE-1 (Backlog #10): Collapsible global sidebar with auto-collapse & localStorage persistence', () => {
        function mockAppFetch() {
            return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
                const url = String(input);
                if (url.endsWith('/api/v1/me')) {
                    return new Response(JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                if (url.endsWith('/api/v1/runtime/capabilities')) {
                    return new Response(JSON.stringify({ material_enabled: false, prd_enabled: true, compat_readonly: false }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                if (url.includes('/api/v1/projects?view=unified')) {
                    return new Response(
                        JSON.stringify([
                            {
                                id: 'prj_1',
                                owner: 'u1',
                                creator_name: 'admin',
                                name: '智算一期',
                                customer: '某客户',
                                platform_name: '智算平台',
                                status: 'draft',
                                project_kind: 'container',
                                baseline_id: null,
                                edit_version: 1,
                                can_write: true,
                                created_at: '2026-12-01T00:00:00Z',
                                updated_at: '2026-12-10T00:00:00Z',
                                workspaces: {
                                    manual: { enabled: false, baseline_id: null, edit_version: null },
                                    prd: { enabled: true, document_title: '智算一期需规', draft_revision: 1, item_count: 1, delivery_count: 0 },
                                },
                            },
                        ]),
                        { status: 200, headers: { 'Content-Type': 'application/json' } },
                    );
                }
                if (url.endsWith('/api/v1/projects/prj_1/overview')) {
                    return new Response(
                        JSON.stringify({
                            id: 'prj_1',
                            owner: 'u1',
                            creator_name: 'admin',
                            name: '智算一期',
                            customer: '某客户',
                            platform_name: '智算平台',
                            status: 'draft',
                            project_kind: 'container',
                            baseline_id: null,
                            edit_version: 1,
                            can_write: true,
                            can_manage_members: true,
                            created_at: '2026-12-01T00:00:00Z',
                            updated_at: '2026-12-10T00:00:00Z',
                            workspaces: {
                                manual: { enabled: false, baseline_id: null, edit_version: null },
                                prd: { enabled: true, document_title: '智算一期需规', draft_revision: 1, item_count: 1, delivery_count: 0 },
                            },
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } },
                    );
                }
                if (url.endsWith('/api/v1/prd/projects/prj_1')) {
                    return new Response(
                        JSON.stringify({
                            project: { id: 'prj_1', name: '智算一期', customer: '某客户', platform_name: '智算平台' },
                            workspace: { project_id: 'prj_1', document_title: '智算一期需规', word_template_id: 'tpl_1', draft_revision: 1, updated_at: '2026-12-10T00:00:00Z' },
                            can_edit: true,
                            items: [],
                            toc: [],
                            latest_review: null,
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } },
                    );
                }
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            });
        }

        it('toggles collapsed icon rail, persists mf_sidebar_collapsed, and preserves nav tooltips', async () => {
            mockAppFetch();
            await act(async () => {
                root.render(<App />);
            });
            await flush();
            await flush();

            const shell = () => container.querySelector('.app-shell') as HTMLElement;
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('false');
            expect(shell().className).not.toContain('sidebar-collapsed');

            // All nav buttons carry title tooltips
            const navBtns = Array.from(container.querySelectorAll('.app-sidebar nav button')) as HTMLButtonElement[];
            expect(navBtns.length).toBeGreaterThan(3);
            expect(navBtns.every((b) => Boolean(b.title))).toBe(true);

            // Click collapse toggle
            const toggleBtn = container.querySelector('button[aria-label="收起左侧菜单栏"]') as HTMLButtonElement;
            expect(toggleBtn).not.toBeNull();
            await act(async () => {
                toggleBtn.click();
            });
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('true');
            expect(shell().className).toContain('sidebar-collapsed');
            expect(window.localStorage.getItem('mf_sidebar_collapsed')).toBe('1');

            // Expand again
            const expandBtn = container.querySelector('button[aria-label="展开左侧菜单栏"]') as HTMLButtonElement;
            expect(expandBtn).not.toBeNull();
            await act(async () => {
                expandBtn.click();
            });
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('false');
            expect(window.localStorage.getItem('mf_sidebar_collapsed')).toBe('0');
        });

        it('auto-collapses when entering project workbench without explicit override and restores on list return', async () => {
            mockAppFetch();
            await act(async () => {
                root.render(<App />);
            });
            await flush();
            await flush();

            const shell = () => container.querySelector('.app-shell') as HTMLElement;
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('false');

            // Open project -> enters project-hub -> auto-collapses
            const projectBtn = Array.from(container.querySelectorAll('.project-name')).find((b) =>
                b.textContent?.includes('智算一期'),
            ) as HTMLButtonElement;
            expect(projectBtn).not.toBeNull();
            await act(async () => {
                projectBtn.click();
            });
            await flush();
            await flush();
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('true');

            // Return to projects list -> auto-restores (supports both sidebar nav and immersive PRD back button)
            const returnBtn = (
                container.querySelector('.app-sidebar nav button[title="项目管理"]') ||
                container.querySelector('.prd-bar-back-btn')
            ) as HTMLButtonElement;
            expect(returnBtn).not.toBeNull();
            await act(async () => {
                returnBtn.click();
            });
            await flush();
            await flush();
            expect(shell().getAttribute('data-sidebar-collapsed')).toBe('false');
        });

        it('respects explicit localStorage preference over auto-collapse', async () => {
            window.localStorage.setItem('mf_sidebar_collapsed', '0');
            window.location.hash = '#/projects/prj_1?tab=prd';
            mockAppFetch();
            await act(async () => {
                root.render(<App />);
            });
            await flush();
            await flush();

            const shell = container.querySelector('.app-shell') as HTMLElement;
            expect(shell.getAttribute('data-sidebar-collapsed')).toBe('false');
        });
    });

    describe('FE-2 (Backlog #11 & #12): Customer Word TOC node folding & inline add requirement item', () => {
        const TOC_NODES: PrdTocNode[] = [
            {
                id: 'toc_sec_1',
                project_id: 'prj_001',
                parent_id: null,
                position: 0,
                node_kind: 'section',
                title: '1. 项目概述',
                item_id: null,
                free_content: docWithText('概述'),
                enabled: true,
                preset_key: 'overview',
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'toc_sec_1_1',
                project_id: 'prj_001',
                parent_id: 'toc_sec_1',
                position: 0,
                node_kind: 'section',
                title: '1.1 建设目标',
                item_id: null,
                free_content: docWithText('目标'),
                enabled: true,
                preset_key: '',
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'toc_sec_2',
                project_id: 'prj_001',
                parent_id: null,
                position: 1,
                node_kind: 'section',
                title: '2. 功能需求',
                item_id: null,
                free_content: docWithText(''),
                enabled: true,
                preset_key: 'features',
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        const WS_DATA: PrdWorkspaceData = {
            project: { id: 'prj_001', name: '智算一期', customer: '客户A', platform_name: '智算' },
            workspace: {
                project_id: 'prj_001',
                document_title: '智算一期需求规格说明书',
                word_template_id: 'tpl_1',
                draft_revision: 3,
                updated_at: '2026-12-01T00:00:00Z',
            },
            can_edit: true,
            items: [],
            toc: TOC_NODES,
            latest_review: null,
        };

        it('renders fold toggle only on nodes with children, collapses without switching active editor, and adds requirement under section', async () => {
            let currentWs = WS_DATA;
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_001') return currentWs;
                    if (path === '/prd/projects/prj_001/items/item_new') {
                        return {
                            item: {
                                id: 'item_new',
                                project_id: 'prj_001',
                                source_requirement_id: null,
                                source_version_id: null,
                                source_version_no: null,
                                source_product_line_id: '',
                                source_req_code: '',
                                title: '专属审计日志导出',
                                module_name: '',
                                submodule_name: '',
                                preconditions: docWithText('无'),
                                description: docWithText(''),
                                constraints: docWithText('无'),
                                pending_items: [],
                                implementation_status: 'pending_confirmation',
                                customized_fields: [],
                                revision: 1,
                                updated_at: '2026-12-14T00:00:00Z',
                            },
                            pinned_standard: null,
                            latest_standard: null,
                            diff_vs_pinned: {},
                            upgrade_diff: null,
                        };
                    }
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/projects/prj_001/items' && method === 'POST') {
                        const body = data as { title: string; implementation_status: string; parent_toc_id?: string };
                        const newToc: PrdTocNode = {
                            id: 'toc_req_new',
                            project_id: 'prj_001',
                            parent_id: body.parent_toc_id || null,
                            position: 1,
                            node_kind: 'requirement',
                            title: body.title,
                            item_id: 'item_new',
                            free_content: docWithText(''),
                            enabled: true,
                            preset_key: '',
                            updated_at: '2026-12-14T00:00:00Z',
                        };
                        currentWs = { ...currentWs, toc: [...currentWs.toc, newToc] };
                        return { toc_id: 'toc_req_new', item: { id: 'item_new' } };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            await act(async () => {
                root.render(<PrdWorkspace api={api} projectId="prj_001" onBack={vi.fn()} />);
            });
            await flush();

            // toc_sec_1 has child toc_sec_1_1 -> has toggle button; toc_sec_2 has no children -> placeholder only
            const toggle1 = container.querySelector('[data-testid="toc-toggle-toc_sec_1"]') as HTMLButtonElement;
            expect(toggle1).not.toBeNull();
            expect(toggle1.getAttribute('aria-expanded')).toBe('true');
            expect(toggle1.textContent).toBe('▾');
            expect(container.querySelector('[data-testid="toc-toggle-toc_sec_2"]')).toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_sec_2"] .prd-toc-caret-placeholder')).not.toBeNull();

            // Select toc_sec_2 as active node first
            await act(async () => {
                (container.querySelector('[data-testid="toc-node-toc_sec_2"]') as HTMLElement).click();
            });
            expect(container.querySelector('[data-testid="toc-node-toc_sec_2"]')?.className).toContain('active');

            // Collapse toc_sec_1 -> child hides, active node remains toc_sec_2 (stopPropagation works)
            await act(async () => {
                toggle1.click();
            });
            expect(toggle1.getAttribute('aria-expanded')).toBe('false');
            expect(toggle1.textContent).toBe('▸');
            expect(container.querySelector('[data-testid="toc-node-toc_sec_1_1"]')).toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_sec_2"]')?.className).toContain('active');

            // Add requirement child directly under collapsed toc_sec_1 via '+' modal
            const addChildBtn = container.querySelector('button[aria-label="在 1. 项目概述 下新增子章节"]') as HTMLButtonElement;
            expect(addChildBtn.textContent?.trim()).toBe(''); // compact icon-only button
            await act(async () => {
                addChildBtn.click();
            });
            const modal = container.querySelector('[role="dialog"]') as HTMLElement;
            expect(modal).not.toBeNull();
            const reqTab = Array.from(modal.querySelectorAll('button[role="tab"]')).find((b) =>
                b.textContent?.includes('需求条目'),
            ) as HTMLButtonElement;
            await act(async () => {
                reqTab.click();
            });
            const titleInput = modal.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            const statusSelect = modal.querySelector('select[aria-label="实现状态"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(titleInput, '专属审计日志导出');
                setNativeValue(statusSelect, 'pending_confirmation');
            });
            const submitBtn = modal.querySelector('button[type="submit"]') as HTMLButtonElement;
            await act(async () => {
                submitBtn.click();
            });
            await flush();
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_001/items', 'POST', {
                title: '专属审计日志导出',
                implementation_status: 'pending_confirmation',
                parent_toc_id: 'toc_sec_1',
            });
            // Parent auto-expanded and new requirement is visible & active
            expect(container.querySelector('[data-testid="toc-node-toc_sec_1_1"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="toc-node-toc_req_new"]')?.className).toContain('active');
        });
    });

    describe('FE-3 (Backlog #13, #14, #15): Product-line batch sync, outline de-noise & reverse sync, safe batch delete', () => {
        const LINES: PrdProductLine[] = [
            { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 2 },
            { id: 'hpc', name: '超算平台', code_prefix: 'HPC', position: 1, requirement_count: 1 },
            { id: 'empty_line', name: '智能体平台', code_prefix: 'AGT', position: 2, requirement_count: 0 },
        ];

        function makeCand(overrides: Partial<PrdImportCandidate> & { id: string; title: string }): PrdImportCandidate {
            return {
                batch_id: 'b_ai_1',
                position: 0,
                module_name: '开发环境',
                submodule_name: '',
                source_path: `2.1 ${overrides.title}`,
                source_locator: { body_index: 5 },
                mapping_mode: 'heading',
                implementation_status: 'implemented',
                target_req_id: null,
                matched_requirement: null,
                preconditions: docWithText('已登录'),
                description: docWithText('详细说明正文'),
                constraints: docWithText('无'),
                pending_items: [],
                diagnostics: [],
                status: 'pending',
                published_req_id: null,
                published_version_id: null,
                updated_at: '2026-12-11T00:00:00Z',
                ...overrides,
            };
        }

        const BATCH_AI_1: PrdImportBatch = {
            id: 'b_ai_1',
            product_line_id: 'ai',
            filename: '智算需规_v1.docx',
            sha256: 'sha1',
            bytes: 1024,
            parser_version: 'docx-parser-2.9.9',
            state: 'partial',
            attempts: 1,
            error_code: null,
            error_message: null,
            created_by: 'admin',
            created_at: '2026-12-11T00:00:00Z',
            updated_at: '2026-12-11T00:00:00Z',
            rule_template_name: '默认规则',
            candidate_count: 2,
            published_count: 1,
            diagnostics: [
                { code: 'MISSING_PRECONDITIONS', severity: 'WARNING', message: '未检测到前提条件小节' },
            ],
            outline: [
                { index: 0, level: 1, title: '总体说明', raw_title: '1 总体说明', path: '1 总体说明', locator: { body_index: 1 }, block_count: 1, preview: '这是总体背景介绍正文' },
                { index: 1, level: 5, title: '创建开发环境', raw_title: '2.1 创建开发环境', path: '2.1 创建开发环境', locator: { body_index: 5 }, block_count: 2, preview: '支持用户选择镜像并启动开发环境实例' },
                { index: 2, level: 5, title: '镜像拉取管理', raw_title: '2.2 镜像拉取管理', path: '2.2 镜像拉取管理', locator: { body_index: 12 }, block_count: 2, preview: '支持从私有镜像仓库定时拉取镜像' },
            ],
            candidates: [
                makeCand({ id: 'c1', title: '创建开发环境', source_locator: { body_index: 5 }, status: 'pending' }),
                makeCand({ id: 'c2', title: '镜像拉取管理', source_locator: { body_index: 12 }, status: 'published' }),
            ],
            existing_requirements: [],
        };

        const BATCH_AI_OLD: PrdImportBatch = {
            ...BATCH_AI_1,
            id: 'b_ai_0',
            filename: '智算需规_v0.docx',
            state: 'running',
            candidates: [],
            outline: [],
            diagnostics: [],
        };

        const BATCH_HPC: PrdImportBatch = {
            ...BATCH_AI_1,
            id: 'b_hpc_1',
            product_line_id: 'hpc',
            filename: '超算作业调度.docx',
            state: 'succeeded',
            diagnostics: [],
            outline: [
                { index: 0, level: 2, title: '作业提交', raw_title: '1.1 作业提交', path: '1.1 作业提交', locator: { body_index: 3 }, block_count: 1, preview: '超算作业提交说明' },
            ],
            candidates: [
                makeCand({ id: 'c_hpc_1', batch_id: 'b_hpc_1', title: '作业提交', source_locator: { body_index: 3 } }),
            ],
        };

        it('maps PRD_IMPORT_BATCH_BUSY to Chinese message', () => {
            expect(new ApiError('PRD_IMPORT_BATCH_BUSY', 409, '').message).toContain('不可删除');
        });

        it('filters batches by product line (#13), de-noises outline with search & reverse sync (#14), and safely deletes batch (#15)', async () => {
            let batchList: PrdImportBatch[] = [BATCH_AI_1, BATCH_AI_OLD, BATCH_HPC];
            const detailMap: Record<string, PrdImportBatch> = {
                b_ai_1: BATCH_AI_1,
                b_ai_0: BATCH_AI_OLD,
                b_hpc_1: BATCH_HPC,
            };
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return batchList;
                    if (path === '/prd/import-rules') return [];
                    const m = path.match(/^\/prd\/imports\/([^/]+)$/);
                    if (m && detailMap[m[1]]) return detailMap[m[1]];
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/prd/imports/b_ai_1' && method === 'DELETE') {
                        batchList = batchList.filter((b) => b.id !== 'b_ai_1');
                        return {
                            deleted: true,
                            batch_id: 'b_ai_1',
                            discarded_pending_count: 1,
                            preserved_published_count: 1,
                            removed_files: 2,
                            cleanup_pending: false,
                        };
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
            await flush();

            // #13: Only 'ai' batches appear in batch select
            const batchSelect = () => container.querySelector('select[aria-label="选择导入批次"]') as HTMLSelectElement;
            const optionValues = () => Array.from(batchSelect().options).map((o) => o.value).filter(Boolean);
            expect(optionValues()).toEqual(['b_ai_1', 'b_ai_0']);
            expect(batchSelect().value).toBe('b_ai_1');

            // #14: parser_version and raw English diagnostic code are hidden; diagnostics collapsed by default
            expect(container.textContent).not.toContain('docx-parser-2.9.9');
            expect(container.textContent).not.toContain('MISSING_PRECONDITIONS');
            expect(container.textContent).not.toContain('H5 创建开发环境');
            const diagBar = container.querySelector('[data-testid="prd-diag-bar"]') as HTMLElement;
            expect(diagBar.textContent).toContain('1 条解析提示');
            expect(diagBar.textContent).not.toContain('未检测到前提条件小节');
            await act(async () => {
                (diagBar.querySelector('button') as HTMLButtonElement).click();
            });
            expect(diagBar.textContent).toContain('缺少前提条件章节');
            expect(diagBar.textContent).toContain('未检测到前提条件小节');
            expect(diagBar.textContent).not.toContain('MISSING_PRECONDITIONS');

            // #14: Outline extracted tag & reverse sync (clicking outline-item-2 selects candidate c2)
            expect(container.querySelector('[data-testid="outline-item-0"]')?.getAttribute('data-extracted')).toBe('false');
            expect(container.querySelector('[data-testid="outline-item-2"]')?.getAttribute('data-extracted')).toBe('true');
            expect(container.querySelector('[data-testid="outline-item-2"]')?.textContent).toContain('已提取');
            await act(async () => {
                (container.querySelector('[data-testid="outline-item-2"]') as HTMLElement).click();
            });
            expect(container.querySelector('[data-testid="candidate-row-c2"]')?.className).toContain('selected');

            // #14: Per-node expand/collapse preview & outline keyword search
            const expandOutlineBtn = container.querySelector('button[aria-label="展开 镜像拉取管理 原文"]') as HTMLButtonElement;
            await act(async () => {
                expandOutlineBtn.click();
            });
            expect(expandOutlineBtn.getAttribute('aria-expanded')).toBe('true');

            const outlineSearch = container.querySelector('input[aria-label="搜索原文章节"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(outlineSearch, '私有镜像仓库');
            });
            expect(container.querySelector('[data-testid="outline-item-2"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="outline-item-0"]')).toBeNull();
            await act(async () => {
                setNativeValue(outlineSearch, '');
            });

            // #13: Switch product line to 'empty_line' -> clears batch detail & shows upload guidance
            const lineSelect = container.querySelector('select[aria-label="目标产品线"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(lineSelect, 'empty_line');
            });
            await flush();
            expect(container.textContent).toContain('「智能体平台」暂无 DOCX 导入批次');

            // Switch to 'hpc' -> auto-selects b_hpc_1
            await act(async () => {
                setNativeValue(lineSelect, 'hpc');
            });
            await flush();
            await flush();
            expect(batchSelect().value).toBe('b_hpc_1');
            expect(container.textContent).toContain('作业提交');

            // Switch back to 'ai' -> auto-selects b_ai_1 -> test #15 delete batch
            await act(async () => {
                setNativeValue(lineSelect, 'ai');
            });
            await flush();
            await flush();
            const deleteBtn = container.querySelector('[data-testid="prd-import-delete-batch-btn"]') as HTMLButtonElement;
            expect(deleteBtn.disabled).toBe(false);
            await act(async () => {
                deleteBtn.click();
            });
            await flush();

            // Confirm dialog shows pending count and published preservation note
            const confirmDlg = document.querySelector('[role="dialog"][aria-label="删除导入批次"]') as HTMLElement;
            expect(confirmDlg).not.toBeNull();
            expect(confirmDlg.textContent).toContain('将丢弃 1 条未入库候选需求');
            expect(confirmDlg.textContent).toContain('不受影响');
            const confirmDeleteBtn = Array.from(confirmDlg.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认删除'),
            ) as HTMLButtonElement;
            await act(async () => {
                confirmDeleteBtn.click();
            });
            await flush();
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/imports/b_ai_1', 'DELETE', {});
            // Toast notification shown & switched to remaining running batch b_ai_0 where delete button is disabled
            expect(container.querySelector('.toast-success')?.textContent).toContain('已删除批次「智算需规_v1.docx」');
            expect(batchSelect().value).toBe('b_ai_0');
            const deleteBtnRunning = container.querySelector('[data-testid="prd-import-delete-batch-btn"]') as HTMLButtonElement;
            expect(deleteBtnRunning.disabled).toBe(true);
            expect(deleteBtnRunning.title).toContain('暂不可删除');
        });

        it('ignores stale batch detail response when switching to an empty product line (#13 race guard)', async () => {
            let resolveDelayedDetail!: (b: PrdImportBatch) => void;
            const delayedDetail = new Promise<PrdImportBatch>((resolve) => {
                resolveDelayedDetail = resolve;
            });

            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [BATCH_AI_1];
                    if (path === '/prd/import-rules') return [];
                    if (path === '/prd/imports/b_ai_1') return delayedDetail;
                    throw new Error(`Unexpected GET ${path}`);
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

            // Switch to empty product line 'empty_line' BEFORE b_ai_1 detail resolves
            const lineSelect = container.querySelector('select[aria-label="目标产品线"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(lineSelect, 'empty_line');
            });
            await flush();
            expect(container.textContent).toContain('「智能体平台」暂无 DOCX 导入批次');

            // Release delayed response for old 'ai' batch -> must NOT overwrite 'empty_line' empty state
            await act(async () => {
                resolveDelayedDetail(BATCH_AI_1);
            });
            await flush();
            await flush();

            expect(container.textContent).toContain('「智能体平台」暂无 DOCX 导入批次');
            expect(container.querySelector('[data-testid="candidate-row-c1"]')).toBeNull();
        });
    });

    describe('FE-4 (Backlog #16): Requirement published version override selection & API pass-through', () => {
        const LINES: PrdProductLine[] = [
            { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 2 },
        ];
        const REQS: PrdRequirementSummary[] = [
            {
                id: 'req_multi',
                req_code: 'AI-001',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '',
                title: '创建开发环境',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_3',
                latest_version_no: 3,
                published_versions: [
                    { id: 'ver_3', version_no: 3, published_at: '2026-12-10T00:00:00Z' },
                    { id: 'ver_2', version_no: 2, published_at: '2026-12-05T00:00:00Z' },
                    { id: 'ver_1', version_no: 1, published_at: '2026-12-01T00:00:00Z' },
                ],
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-10T00:00:00Z',
            },
            {
                id: 'req_single',
                req_code: 'AI-002',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '',
                title: '镜像拉取',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_s1',
                latest_version_no: 1,
                published_versions: [{ id: 'ver_s1', version_no: 1, published_at: '2026-12-01T00:00:00Z' }],
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        it('shows version dropdown only when checked & multi-version, marks non-latest, and cleans override on uncheck', async () => {
            let latestOverrides: Record<string, string> = {};
            function Harness() {
                const [selected, setSelected] = useState<string[]>([]);
                const [overrides, setOverrides] = useState<Record<string, string>>({});
                latestOverrides = overrides;
                return (
                    <PrdRequirementTreeSelect
                        requirements={REQS}
                        productLines={LINES}
                        selectedIds={selected}
                        onChange={setSelected}
                        versionOverrides={overrides}
                        onVersionOverridesChange={setOverrides}
                    />
                );
            }

            await act(async () => {
                root.render(<Harness />);
            });
            // Expand all to reveal leaves
            const expandAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('全部展开'),
            ) as HTMLButtonElement;
            await act(async () => {
                expandAllBtn.click();
            });

            // Unchecked: no version select dropdown
            expect(container.querySelector('[data-testid="version-select-req_multi"]')).toBeNull();
            expect(container.querySelector('[data-testid="version-select-req_single"]')).toBeNull();

            // Check single-version req -> still no dropdown
            const singleCb = container.querySelector('input[aria-label="选择 AI-002 镜像拉取"]') as HTMLInputElement;
            await act(async () => {
                singleCb.click();
            });
            expect(container.querySelector('[data-testid="version-select-req_single"]')).toBeNull();

            // Check multi-version req -> dropdown appears defaulting to v3 (最新)
            const multiCb = container.querySelector('input[aria-label="选择 AI-001 创建开发环境"]') as HTMLInputElement;
            await act(async () => {
                multiCb.click();
            });
            const verSelect = container.querySelector('[data-testid="version-select-req_multi"]') as HTMLSelectElement;
            expect(verSelect).not.toBeNull();
            expect(verSelect.value).toBe('ver_3');
            expect(verSelect.options[0].textContent).toBe('v3 (最新)');
            expect(container.querySelector('[data-testid="non-latest-req_multi"]')).toBeNull();

            // Select v2 -> non-latest badge appears & override recorded
            await act(async () => {
                setNativeValue(verSelect, 'ver_2');
            });
            expect(container.querySelector('[data-testid="non-latest-req_multi"]')?.textContent).toBe('非最新');
            expect(latestOverrides).toEqual({ req_multi: 'ver_2' });

            // Uncheck -> override cleaned up
            await act(async () => {
                multiCb.click();
            });
            expect(latestOverrides).toEqual({});
        });

        it('passes version_overrides from Projects container wizard and PrdWorkspace adopt preview/commit', async () => {
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/projects?view=unified') return [];
                    if (path === '/baselines') return [];
                    if (path === '/prd/product-lines') return LINES;
                    if (path === '/prd/requirements?edit_status=published') return REQS;
                    if (path === '/prd/projects/prj_001') {
                        return {
                            project: { id: 'prj_001', name: '智算一期', customer: '', platform_name: '' },
                            workspace: { project_id: 'prj_001', document_title: '智算一期需规', word_template_id: 'tpl_1', draft_revision: 1, updated_at: '' },
                            can_edit: true,
                            items: [],
                            toc: [],
                            latest_review: null,
                        };
                    }
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/projects/container' && method === 'POST') return { id: 'prj_new' };
                    if (path === '/prd/projects/prj_001/adopt/preview' && method === 'POST') {
                        return {
                            to_adopt: [{ requirement_id: 'req_multi', req_code: 'AI-001', product_line_name: '智算平台', title: '创建开发环境', version_no: 2, implementation_status: 'implemented' }],
                            duplicates: [],
                            suggested_dependencies: [],
                            pending_summary: [],
                        };
                    }
                    if (path === '/prd/projects/prj_001/adopt/commit' && method === 'POST') {
                        return { adopted: [{ toc_id: 'toc_1' }] };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            // 1. Projects container creation wizard
            await act(async () => {
                root.render(<Projects api={api} actor={{ id: 'u1', username: 'admin', role: 'admin' }} prdEnabled onOpen={vi.fn()} />);
            });
            await flush();
            await act(async () => {
                (Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建项目')) as HTMLButtonElement).click();
            });
            const modal = container.querySelector('[role="dialog"][aria-label="新建项目"]') as HTMLElement;
            await act(async () => {
                setNativeValue(modal.querySelector('input[aria-label="项目名称"]') as HTMLInputElement, '历史版本项目');
            });
            const prdToggle = Array.from(modal.querySelectorAll('label.check-line')).find((l) =>
                l.textContent?.includes('开启需求规格工作区'),
            )?.querySelector('input') as HTMLInputElement;
            await act(async () => {
                prdToggle.click();
            });
            await flush();
            const expandBtn = Array.from(modal.querySelectorAll('button')).find((b) => b.textContent?.includes('全部展开')) as HTMLButtonElement;
            await act(async () => {
                expandBtn.click();
            });
            await act(async () => {
                (modal.querySelector('input[aria-label="选择 AI-001 创建开发环境"]') as HTMLInputElement).click();
            });
            await act(async () => {
                setNativeValue(modal.querySelector('[data-testid="version-select-req_multi"]') as HTMLSelectElement, 'ver_1');
            });
            await act(async () => {
                (modal.querySelector('button[type="submit"]') as HTMLButtonElement).click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith(
                '/projects/container',
                'POST',
                expect.objectContaining({
                    name: '历史版本项目',
                    enable_prd: true,
                    requirement_ids: ['req_multi'],
                    version_overrides: { req_multi: 'ver_1' },
                }),
            );

            // 2. PrdWorkspace adopt preview & commit
            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            await act(async () => {
                root.render(<PrdWorkspace api={api} projectId="prj_001" onBack={vi.fn()} />);
            });
            await flush();
            await act(async () => {
                (Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('选配需求')) as HTMLButtonElement).click();
            });
            await flush();
            const adoptModal = container.querySelector('[role="dialog"][aria-label="跨产品线选配标准需求"]') as HTMLElement;
            await act(async () => {
                (Array.from(adoptModal.querySelectorAll('button')).find((b) => b.textContent?.includes('全部展开')) as HTMLButtonElement).click();
            });
            await act(async () => {
                (adoptModal.querySelector('input[aria-label="选择 AI-001 创建开发环境"]') as HTMLInputElement).click();
            });
            await act(async () => {
                setNativeValue(adoptModal.querySelector('[data-testid="version-select-req_multi"]') as HTMLSelectElement, 'ver_2');
            });
            await act(async () => {
                (Array.from(adoptModal.querySelectorAll('button')).find((b) => b.textContent?.includes('预览纳入范围')) as HTMLButtonElement).click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_001/adopt/preview', 'POST', {
                requirement_ids: ['req_multi'],
                version_overrides: { req_multi: 'ver_2' },
            });
            await act(async () => {
                (Array.from(adoptModal.querySelectorAll('button')).find((b) => b.textContent?.includes('确认纳入项目')) as HTMLButtonElement).click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_001/adopt/commit', 'POST', {
                requirement_ids: ['req_multi'],
                confirmed_dependency_ids: [],
                version_overrides: { req_multi: 'ver_2' },
            });
        });
    });
});
