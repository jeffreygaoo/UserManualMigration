// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import { Api, ApiError } from '../api';
import App from '../App';
import { DialogProvider, ToastProvider } from '../ui';
import {
    confirmActiveUnsavedGuards,
    hasActiveUnsavedGuard,
    registerUnsavedGuard,
} from '../unsavedGuard';
import PrdSharedToolbar from './PrdSharedToolbar';
import PrdWorkspace from './PrdWorkspace';
import { applyOptimisticTocMove } from './tocDragDrop';
import { isConflictError } from './usePrdEditorSession';
import type { Actor, UnifiedProjectOverview } from '../types';
import type {
    PrdProductLine,
    PrdProjectItem,
    PrdRequirementSummary,
    PrdTocNode,
    PrdWorkspaceData,
    RichDoc,
} from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({
        value,
        onChange,
        editable = true,
        label,
    }: {
        value?: RichDoc;
        onChange?: (doc: RichDoc) => void;
        editable?: boolean;
        label?: string;
    }) => (
        <div data-testid={`mock-rich-${label || 'editor'}`} data-editable={editable ? 'true' : 'false'}>
            <span>{JSON.stringify(value || {})}</span>
            {editable && onChange && (
                <button
                    type="button"
                    data-testid={`mock-rich-edit-${label || 'editor'}`}
                    onClick={() =>
                        onChange({
                            type: 'doc',
                            content: [{ type: 'paragraph', content: [{ type: 'text', text: '本地编辑正文' }] }],
                        })
                    }
                >
                    模拟输入正文
                </button>
            )}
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
        await Promise.resolve();
    });
}

async function waitForCondition(check: () => boolean, timeoutMs = 4000) {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('Timed out waiting for condition');
        }
        await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
        });
    }
}

function docWithText(text: string): RichDoc {
    if (!text) return { type: 'doc', content: [{ type: 'paragraph' }] };
    return {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    };
}

function makeWorkspaceData(overrides?: { sectionUpdatedAt?: string; sectionContent?: string }): PrdWorkspaceData {
    const item: PrdProjectItem = {
        id: 'item_1',
        project_id: 'prj_1',
        source_requirement_id: null,
        source_version_id: null,
        source_version_no: null,
        source_req_code: '',
        source_product_line_id: '',
        module_name: '系统管理',
        submodule_name: '',
        title: '初始需求条目',
        preconditions: docWithText('初始前提'),
        description: docWithText('初始说明'),
        constraints: docWithText('初始约束'),
        pending_items: [],
        implementation_status: 'implemented',
        customized_fields: [],
        revision: 2,
        updated_at: '2026-12-16T08:00:00Z',
    };
    const secNode: PrdTocNode = {
        id: 'sec_1',
        project_id: 'prj_1',
        parent_id: null,
        position: 0,
        node_kind: 'section',
        title: '第一章 概述',
        item_id: null,
        free_content: docWithText(overrides?.sectionContent ?? '初始章节正文'),
        enabled: true,
        preset_key: '',
        updated_at: overrides?.sectionUpdatedAt ?? '2026-12-16T08:00:00Z',
    };
    const reqNode: PrdTocNode = {
        id: 'toc_req_1',
        project_id: 'prj_1',
        parent_id: 'sec_1',
        position: 0,
        node_kind: 'requirement',
        title: '初始需求条目',
        item_id: 'item_1',
        free_content: docWithText(''),
        enabled: true,
        preset_key: '',
        updated_at: '2026-12-16T08:00:00Z',
    };
    return {
        project: { id: 'prj_1', name: 'V1210 测试项目', customer: '星河', platform_name: '智算平台' },
        workspace: {
            project_id: 'prj_1',
            document_title: 'V1210 需求规格说明书',
            word_template_id: 'builtin',
            draft_revision: 5,
            updated_at: '2026-12-16T08:00:00Z',
        },
        can_edit: true,
        items: [item],
        toc: [secNode, reqNode],
        latest_review: null,
    };
}

const PRODUCT_LINES: PrdProductLine[] = [
    { id: 'ai_compute', name: '智算', code_prefix: 'REQ-AI', position: 0, requirement_count: 1 },
];

const STD_REQS: PrdRequirementSummary[] = [
    {
        id: 'std_req_1',
        req_code: 'REQ-AI-0001',
        product_line_id: 'ai_compute',
        product_line_name: '智算',
        module_name: '训练管理',
        submodule_name: '作业调度',
        title: '分布式训练调度',
        implementation_status: 'implemented',
        edit_status: 'published',
        latest_version_id: 'ver_1',
        latest_version_no: 1,
        published_versions: [{ id: 'ver_1', version_no: 1, published_at: '2026-12-15T00:00:00Z' }],
        draft_count: 0,
        pending_items: [],
        applicable_versions: [],
        dependencies: [],
        updated_at: '2026-12-15T00:00:00Z',
    },
];

describe('V1.2.10 Frontend Tasks (#48 ~ #52)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        Object.defineProperty(window, 'innerWidth', { value: 1440, writable: true, configurable: true });
        window.history.replaceState(null, '', '#/projects');
        window.onbeforeunload = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        window.onbeforeunload = null;
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.querySelectorAll('[data-prd-leave-modal-root="true"]').forEach((el) => el.remove());
        vi.restoreAllMocks();
    });

    it('#48: applyOptimisticTocMove enables target parent and ancestor chain without enabling unchecked siblings', () => {
        const toc: PrdTocNode[] = [
            {
                id: 'root_off',
                project_id: 'p1',
                parent_id: null,
                position: 0,
                node_kind: 'section',
                title: '停用总章',
                item_id: null,
                free_content: docWithText(''),
                enabled: false,
                preset_key: '',
                updated_at: '2026-12-16T00:00:00Z',
            },
            {
                id: 'sub_off',
                project_id: 'p1',
                parent_id: 'root_off',
                position: 0,
                node_kind: 'section',
                title: '停用子章',
                item_id: null,
                free_content: docWithText(''),
                enabled: false,
                preset_key: '',
                updated_at: '2026-12-16T00:00:00Z',
            },
            {
                id: 'other_off_leaf',
                project_id: 'p1',
                parent_id: 'sub_off',
                position: 0,
                node_kind: 'requirement',
                title: '原有未勾选需求',
                item_id: 'it_off',
                free_content: docWithText(''),
                enabled: false,
                preset_key: '',
                updated_at: '2026-12-16T00:00:00Z',
            },
            {
                id: 'active_leaf',
                project_id: 'p1',
                parent_id: null,
                position: 1,
                node_kind: 'requirement',
                title: '已勾选需求',
                item_id: 'it_on',
                free_content: docWithText(''),
                enabled: true,
                preset_key: '',
                updated_at: '2026-12-16T00:00:00Z',
            },
        ];

        const next = applyOptimisticTocMove(toc, {
            node_id: 'active_leaf',
            target_parent_id: 'sub_off',
            target_position: 1,
        });
        const byId = new Map(next.map((n) => [n.id, n]));
        expect(byId.get('sub_off')?.enabled).toBe(true);
        expect(byId.get('root_off')?.enabled).toBe(true);
        expect(byId.get('other_off_leaf')?.enabled).toBe(false);
    });

    it('#49: intercepts all 4 create/adopt entry points on dirty state and aborts on cancel or save failure', async () => {
        const ws = makeWorkspaceData();
        const api = new Api();
        vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
            if (path === '/prd/projects/prj_1') return ws as never;
            if (path === '/prd/product-lines') return PRODUCT_LINES as never;
            if (path === '/prd/requirements?edit_status=published') return STD_REQS as never;
            throw new Error(`Unexpected GET ${path}`);
        });
        const sendSpy = vi.spyOn(api, 'send').mockImplementation(async (path: string, method: string) => {
            if (method === 'PUT' && path === '/prd/projects/prj_1/toc/sec_1') {
                throw new ApiError('服务端已有更新', 409, 'REVISION_CONFLICT');
            }
            throw new Error(`Should not call ${method} ${path} when leave is aborted`);
        });

        await act(async () => {
            root.render(
                <ToastProvider>
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_1" onBack={() => {}} />
                    </DialogProvider>
                </ToastProvider>,
            );
        });
        await flush();

        // Make active free section dirty
        const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!;
        expect(titleInput).toBeTruthy();
        await act(async () => {
            setNativeValue(titleInput, '第一章 概述（本地未保存）');
        });
        await flush();

        // 1) addTopSection -> click Cancel -> POST /toc NOT called, stays on sec_1 with unsaved title
        const addTopInput = container.querySelector<HTMLInputElement>('input[placeholder="新增顶层自由章节…"]')!;
        const addTopBtn = container.querySelector<HTMLButtonElement>('button[title="新增顶层章节"]')!;
        await act(async () => {
            setNativeValue(addTopInput, '第二章 新顶层章节');
        });
        await act(async () => {
            addTopBtn.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const cancelBtn1 = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '取消')!;
        await act(async () => {
            cancelBtn1.click();
        });
        await flush();
        expect(sendSpy).not.toHaveBeenCalled();
        expect(titleInput.value).toBe('第一章 概述（本地未保存）');

        // 2) submitAddChildModal (child section) -> click Cancel -> POST /toc NOT called
        const addChildTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="在 第一章 概述 下新增子章节"]')!;
        await act(async () => {
            addChildTrigger.click();
        });
        await flush();
        const childSecInput = document.querySelector<HTMLInputElement>('input[aria-label="子章节标题"]')!;
        await act(async () => {
            setNativeValue(childSecInput, '1.1 新增子章节');
        });
        const confirmChildBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button[type="submit"]'))[0]!;
        await act(async () => {
            confirmChildBtn.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const cancelBtn2 = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '取消')!;
        await act(async () => {
            cancelBtn2.click();
        });
        await flush();
        expect(sendSpy).not.toHaveBeenCalled();

        // 2b) submitAddChildModal (child requirement) -> click "保存后继续" -> PUT fails with 409 -> POST /items NOT called
        const reqTabBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
            b.textContent?.includes('需求条目'),
        )!;
        await act(async () => {
            reqTabBtn.click();
        });
        await flush();
        const childReqInput = document.querySelector<HTMLInputElement>('input[placeholder="如：客户专属审批单导出"]')!;
        await act(async () => {
            setNativeValue(childReqInput, '子级专属需求');
        });
        const confirmChildReqBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button[type="submit"]'))[0]!;
        await act(async () => {
            confirmChildReqBtn.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const saveAndContinueBtn = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '保存后继续')!;
        await act(async () => {
            saveAndContinueBtn.click();
        });
        await flush();
        // Save PUT was attempted, failed 409, and POST /items was NEVER called
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(sendSpy.mock.calls[0][0]).toBe('/prd/projects/prj_1/toc/sec_1');
        expect(titleInput.value).toBe('第一章 概述（本地未保存）');

        // Close add-child modal
        const closeChildModalBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button')).find(
            (b) => b.textContent === '取消',
        )!;
        await act(async () => {
            closeChildModalBtn.click();
        });
        await flush();

        // 3) createCustomItem -> click Cancel -> POST /items NOT called
        const moreBtn = container.querySelector<HTMLButtonElement>('[data-testid="prd-project-more-trigger"]')!;
        await act(async () => {
            moreBtn.click();
        });
        await flush();
        const customMenuItem = Array.from(
            container.querySelectorAll<HTMLButtonElement>('[data-testid="prd-project-more-menu"] button'),
        ).find((b) => b.textContent?.includes('新增项目专属需求'))!;
        await act(async () => {
            customMenuItem.click();
        });
        await flush();
        const customInput = document.querySelector<HTMLInputElement>('input[placeholder="如：客户专属审批单导出"]')!;
        await act(async () => {
            setNativeValue(customInput, '项目专属需求A');
        });
        const createCustomBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button[type="submit"]'))[0]!;
        await act(async () => {
            createCustomBtn.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const cancelBtn3 = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '取消')!;
        await act(async () => {
            cancelBtn3.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledTimes(1); // still only the previous failed PUT

        // Close custom modal
        const closeCustomBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button')).find(
            (b) => b.textContent === '取消',
        )!;
        await act(async () => {
            closeCustomBtn.click();
        });
        await flush();

        // 4) commitAdopt -> click Cancel -> POST /adopt/commit NOT called
        const adoptTrigger = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
            b.textContent?.includes('选配需求'),
        )!;
        await act(async () => {
            adoptTrigger.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('.modal input[type="checkbox"]')));
        const reqCheckbox = Array.from(document.querySelectorAll<HTMLInputElement>('.modal input[type="checkbox"]')).pop()!;
        await act(async () => {
            reqCheckbox.click();
        });
        await flush();
        const commitAdoptBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button')).find((b) =>
            b.textContent?.includes('确认纳入项目'),
        )!;
        await act(async () => {
            commitAdoptBtn.click();
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const cancelBtn4 = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '取消')!;
        await act(async () => {
            cancelBtn4.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(titleInput.value).toBe('第一章 概述（本地未保存）');
    });

    it('#50: free section sends expected_updated_at, handles 409 REVISION_CONFLICT, previews latest, and reloads latest', async () => {
        expect(isConflictError({ code: 'REVISION_CONFLICT' })).toBe(true);

        let serverWs = makeWorkspaceData({
            sectionUpdatedAt: '2026-12-16T08:00:00Z',
            sectionContent: '初始章节正文',
        });
        let putCount = 0;

        const api = new Api();
        vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
            if (path === '/prd/projects/prj_1') return serverWs as never;
            throw new Error(`Unexpected GET ${path}`);
        });
        const sendSpy = vi.spyOn(api, 'send').mockImplementation(async (path: string, method: string, body: unknown) => {
            if (method === 'PUT' && path === '/prd/projects/prj_1/toc/sec_1') {
                putCount += 1;
                const payload = body as { title: string; free_content: RichDoc; expected_updated_at?: string };
                if (putCount === 1) {
                    expect(payload.expected_updated_at).toBe('2026-12-16T08:00:00Z');
                    const updatedNode: PrdTocNode = {
                        ...serverWs.toc[0],
                        title: payload.title,
                        free_content: payload.free_content,
                        updated_at: '2026-12-16T09:00:00Z',
                    };
                    serverWs = { ...serverWs, toc: [updatedNode, serverWs.toc[1]] };
                    return { node: updatedNode } as never;
                }
                // Second save hits 409 REVISION_CONFLICT because another session updated serverWs
                expect(payload.expected_updated_at).toBe('2026-12-16T09:00:00Z');
                serverWs = {
                    ...serverWs,
                    toc: [
                        {
                            ...serverWs.toc[0],
                            title: '服务端同事最新标题',
                            free_content: docWithText('服务端同事最新正文'),
                            updated_at: '2026-12-16T10:00:00Z',
                        },
                        serverWs.toc[1],
                    ],
                };
                throw new ApiError('自由章节已被其他操作修改', 409, 'REVISION_CONFLICT');
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        await act(async () => {
            root.render(
                <ToastProvider>
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_1" onBack={() => {}} />
                    </DialogProvider>
                </ToastProvider>,
            );
        });
        await flush();

        // First save succeeds and updates tracked updated_at to 09:00:00Z
        const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!;
        await act(async () => {
            setNativeValue(titleInput, '第一章 第一次保存');
        });
        const saveSecBtn = () =>
            Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
                b.textContent?.includes('保存章节'),
            )!;
        await act(async () => {
            saveSecBtn().click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledTimes(1);

        // Second edit + save triggers 409 conflict
        await act(async () => {
            setNativeValue(titleInput, '第一章 我的冲突草稿');
        });
        const editBodyBtn = container.querySelector<HTMLButtonElement>('[data-testid="mock-rich-edit-章节正文"]')!;
        await act(async () => {
            editBodyBtn.click();
        });
        await act(async () => {
            saveSecBtn().click();
        });
        await flush();

        // Conflict banner visible, local unsaved title & body preserved
        const banner = container.querySelector('[data-testid="prd-section-conflict-banner"]');
        expect(banner).toBeTruthy();
        expect(titleInput.value).toBe('第一章 我的冲突草稿');
        expect(container.querySelector('[data-testid="mock-rich-章节正文"]')?.textContent).toContain('本地编辑正文');

        // Click "查看最新内容" -> shows modal with latest server title & content, without overwriting local edits
        const viewLatestBtn = Array.from(banner!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
            b.textContent?.includes('查看最新内容'),
        )!;
        await act(async () => {
            viewLatestBtn.click();
        });
        await flush();

        const previewModal = document.querySelector('[data-testid="prd-section-latest-modal"]');
        expect(previewModal).toBeTruthy();
        expect(previewModal?.querySelector<HTMLInputElement>('input')?.value).toBe('服务端同事最新标题');
        expect(previewModal?.textContent).toContain('服务端同事最新正文');
        // Local input is still untouched
        expect(titleInput.value).toBe('第一章 我的冲突草稿');

        // Close preview modal
        const closePreviewBtn = Array.from(previewModal!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
            b.textContent?.includes('关闭并返回继续编辑'),
        )!;
        await act(async () => {
            closePreviewBtn.click();
        });
        await flush();
        expect(document.querySelector('[data-testid="prd-section-latest-modal"]')).toBeNull();

        // Click "重新加载最新内容" -> overwrites local draft and clears conflict banner
        const reloadLatestBtn = Array.from(
            container.querySelectorAll<HTMLButtonElement>('[data-testid="prd-section-conflict-banner"] button'),
        ).find((b) => b.textContent?.includes('重新加载最新内容'))!;
        await act(async () => {
            reloadLatestBtn.click();
        });
        await flush();

        expect(container.querySelector('[data-testid="prd-section-conflict-banner"]')).toBeNull();
        expect(titleInput.value).toBe('服务端同事最新标题');
        expect(container.querySelector('[data-testid="mock-rich-章节正文"]')?.textContent).toContain('服务端同事最新正文');
    });

    it('#51: unsavedGuard registry and App hashchange (browser back/forward) protect dirty PRD edits', async () => {
        // Unit test for unsavedGuard registry
        expect(hasActiveUnsavedGuard()).toBe(false);
        const order: string[] = [];
        const off1 = registerUnsavedGuard('g1', async () => {
            order.push('g1');
            return false;
        });
        const off2 = registerUnsavedGuard('g2', async () => {
            order.push('g2');
            return true;
        });
        expect(hasActiveUnsavedGuard()).toBe(true);
        expect(await confirmActiveUnsavedGuards()).toBe(false);
        expect(order).toEqual(['g1']); // short-circuits on false
        off1();
        off2();
        expect(hasActiveUnsavedGuard()).toBe(false);

        // Integration test: App.tsx hashchange intercepts browser back when PrdWorkspace is dirty
        const admin: Actor = { id: 'u_admin', username: 'admin', role: 'admin' };
        const overview: UnifiedProjectOverview = {
            id: 'prj_1',
            owner: 'u_admin',
            creator_name: 'admin',
            name: 'V1210 测试项目',
            customer: '星河',
            platform_name: '智算平台',
            status: 'draft',
            project_kind: 'standard',
            baseline_id: '',
            edit_version: 1,
            can_write: true,
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-16T00:00:00Z',
            can_manage_members: true,
            can_delete: true,
            member_count: 1,
            workspaces: {
                manual: { enabled: false, baseline_id: '', edit_version: 0 },
                prd: { enabled: true, document_title: 'V1210 需求规格说明书', draft_revision: 5, item_count: 1, delivery_count: 0 },
            },
        };
        const ws = makeWorkspaceData();

        window.history.replaceState(null, '', '#/projects/prj_1/prd');
        vi.spyOn(Api.prototype, 'get').mockImplementation(async (path: string) => {
            if (path === '/me') return admin as never;
            if (path === '/runtime/capabilities')
                return { material_enabled: false, prd_enabled: true, compat_readonly: false } as never;
            if (path === '/projects/prj_1/overview') return overview as never;
            if (path === '/prd/projects/prj_1') return ws as never;
            if (path === '/projects') return [] as never;
            return [] as never;
        });

        await act(async () => {
            root.render(
                <ToastProvider>
                    <DialogProvider>
                        <App />
                    </DialogProvider>
                </ToastProvider>,
            );
        });

        await waitForCondition(() => Boolean(container.querySelector('input[aria-label="章节标题"]')));
        const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!;
        await act(async () => {
            setNativeValue(titleInput, '浏览器回退保护测试标题');
        });
        await flush();
        expect(hasActiveUnsavedGuard()).toBe(true);

        // Simulate browser Back button (hashchange to #/projects)
        await act(async () => {
            window.history.replaceState(null, '', '#/projects');
            window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));

        // Click "取消" -> restores hash to #/projects/prj_1/prd, keeps component mounted & unsaved text intact
        const cancelBtn = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '取消')!;
        await act(async () => {
            cancelBtn.click();
        });
        await flush();

        expect(window.location.hash).toBe('#/projects/prj_1/prd');
        expect(container.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')?.value).toBe(
            '浏览器回退保护测试标题',
        );

        // Simulate browser Back again -> click "放弃修改" -> navigates to #/projects
        await act(async () => {
            window.history.replaceState(null, '', '#/projects');
            window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
        await waitForCondition(() => Boolean(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')));
        const discardBtn = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button'),
        ).find((b) => b.textContent === '放弃修改')!;
        await act(async () => {
            discardBtn.click();
        });
        await flush();

        expect(window.location.hash).toBe('#/projects');
        expect(hasActiveUnsavedGuard()).toBe(false);
    });

    it('#52: PrdSharedToolbar reflects table command availability and multi-cell selection badge', async () => {
        const listeners = new Map<string, Set<() => void>>();
        let canState = {
            mergeCells: false,
            splitCell: false,
            addRowBefore: true,
            addRowAfter: true,
            deleteRow: true,
            addColumnBefore: true,
            addColumnAfter: true,
            deleteColumn: true,
            deleteTable: true,
        };
        let selectionState: Record<string, unknown> = {};
        const mockDoc = {
            resolve: (pos: number) => ({
                depth: 2,
                before: () => Math.floor(pos / 10) * 10,
            }),
        };

        const mockEditor = {
            isDestroyed: false,
            isEditable: true,
            isActive: (name: string) => name === 'table',
            can: () => ({
                mergeCells: () => canState.mergeCells,
                splitCell: () => canState.splitCell,
                addRowBefore: () => canState.addRowBefore,
                addRowAfter: () => canState.addRowAfter,
                deleteRow: () => canState.deleteRow,
                addColumnBefore: () => canState.addColumnBefore,
                addColumnAfter: () => canState.addColumnAfter,
                deleteColumn: () => canState.deleteColumn,
                deleteTable: () => canState.deleteTable,
            }),
            state: {
                get selection() {
                    return selectionState;
                },
                doc: mockDoc,
            },
            on: (event: string, cb: () => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(cb);
            },
            off: (event: string, cb: () => void) => {
                listeners.get(event)?.delete(cb);
            },
            chain: () => ({
                focus: () => ({
                    mergeCells: () => ({ run: vi.fn() }),
                    splitCell: () => ({ run: vi.fn() }),
                    addRowBefore: () => ({ run: vi.fn() }),
                    addRowAfter: () => ({ run: vi.fn() }),
                    deleteRow: () => ({ run: vi.fn() }),
                    addColumnBefore: () => ({ run: vi.fn() }),
                    addColumnAfter: () => ({ run: vi.fn() }),
                    deleteColumn: () => ({ run: vi.fn() }),
                    deleteTable: () => ({ run: vi.fn() }),
                }),
            }),
        } as unknown as Editor;

        const emitSelectionUpdate = async () => {
            await act(async () => {
                listeners.get('selectionUpdate')?.forEach((cb) => cb());
            });
        };

        await act(async () => {
            root.render(<PrdSharedToolbar editor={mockEditor} activeSectionLabel="需求说明" />);
        });

        const getQuickbarBtn = (label: string) =>
            Array.from(
                container.querySelectorAll<HTMLButtonElement>('[data-testid="prd-table-quickbar"] button'),
            ).find((b) => b.textContent?.includes(label))!;

        // 1) Normal single cell cursor: merge & split disabled with helpful titles, no badge
        const mergeBtn = getQuickbarBtn('合并单元格');
        const splitBtn = getQuickbarBtn('拆分单元格');
        expect(mergeBtn.disabled).toBe(true);
        expect(mergeBtn.title).toContain('框选多个相邻单元格后可合并');
        expect(splitBtn.disabled).toBe(true);
        expect(splitBtn.title).toContain('仅已合并的单元格可拆分');
        expect(container.querySelector('[data-testid="prd-table-selection-badge"]')).toBeNull();

        // 2) Multi-cell 2x2 CellSelection: merge enabled, badge shows "已选 2×2 单元格"
        canState = { ...canState, mergeCells: true, splitCell: false };
        selectionState = {
            $anchorCell: { pos: 11 },
            $headCell: { pos: 22 },
            forEachCell: (fn: (node: { attrs?: { rowspan?: number; colspan?: number } }, pos: number) => void) => {
                fn({ attrs: { rowspan: 1, colspan: 1 } }, 11);
                fn({ attrs: { rowspan: 1, colspan: 1 } }, 12);
                fn({ attrs: { rowspan: 1, colspan: 1 } }, 21);
                fn({ attrs: { rowspan: 1, colspan: 1 } }, 22);
            },
        };
        await emitSelectionUpdate();

        expect(getQuickbarBtn('合并单元格').disabled).toBe(false);
        expect(getQuickbarBtn('拆分单元格').disabled).toBe(true);
        const badge = container.querySelector('[data-testid="prd-table-selection-badge"]');
        expect(badge).toBeTruthy();
        expect(badge?.textContent).toBe('已选 2×2 单元格');

        // Verify mousedown prevents default so selection is preserved on click
        const mdEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        getQuickbarBtn('合并单元格').dispatchEvent(mdEvent);
        expect(mdEvent.defaultPrevented).toBe(true);

        // 3) Merged single cell: split enabled, merge disabled, no multi-cell badge
        canState = { ...canState, mergeCells: false, splitCell: true };
        selectionState = {
            $anchorCell: { pos: 11 },
            $headCell: { pos: 11 },
        };
        await emitSelectionUpdate();

        expect(getQuickbarBtn('合并单元格').disabled).toBe(true);
        expect(getQuickbarBtn('拆分单元格').disabled).toBe(false);
        expect(container.querySelector('[data-testid="prd-table-selection-badge"]')).toBeNull();
    });
});
