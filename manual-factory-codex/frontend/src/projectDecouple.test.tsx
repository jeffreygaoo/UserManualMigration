// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from './api';
import Projects, { normalizeUnifiedProject } from './Projects';
import ProjectHub from './ProjectHub';
import Users from './Users';
import type { Actor, Baseline, UnifiedProjectOverview, UnifiedProjectSummary } from './types';
import type { PrdProductLine, PrdRequirementSummary } from './prd/types';

vi.mock('./Editor', () => ({
    default: ({ projectId, embedded }: { projectId: string; embedded?: boolean }) => (
        <div data-testid="mock-editor" data-project-id={projectId} data-embedded={String(Boolean(embedded))}>
            Mock Editor {projectId}
        </div>
    ),
}));

vi.mock('./prd/PrdWorkspace', () => ({
    default: ({ projectId, embedded }: { projectId: string; embedded?: boolean }) => (
        <div data-testid="mock-prd-workspace" data-project-id={projectId} data-embedded={String(Boolean(embedded))}>
            Mock PrdWorkspace {projectId}
        </div>
    ),
}));

vi.mock('./AdminOverview', () => ({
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

const ADMIN: Actor = { id: 'u_admin', username: 'admin', role: 'admin' };

const BASELINES: Baseline[] = [
    {
        id: 'base_11111111111111111111111111111111',
        source_id: 'src_1',
        display_name: '标准算力平台手册 v2.0',
        created_at: '2026-01-01T00:00:00Z',
    },
];

const PRD_LINES: PrdProductLine[] = [
    {
        id: 'pl_ai',
        name: '智算平台',
        code_prefix: 'AI',
        position: 1,
        enabled: true,
        requirement_count: 1,
        created_at: '2026-01-01T00:00:00Z',
    },
];

const PRD_REQS: PrdRequirementSummary[] = [
    {
        id: 'req_1',
        req_code: 'AI-001',
        product_line_id: 'pl_ai',
        product_line_name: '智算平台',
        module_name: '资源调度',
        submodule_name: 'GPU 队列',
        title: '多卡训练作业调度',
        implementation_status: 'implemented',
        edit_status: 'published',
        latest_version_id: 'ver_1',
        latest_version_no: 1,
        draft_count: 0,
        pending_items: [],
        dependencies: [],
        applicable_versions: [],
        updated_at: '2026-01-01T00:00:00Z',
    },
];

function makeProjectSummary(overrides: Partial<UnifiedProjectSummary> = {}): UnifiedProjectSummary {
    return {
        id: 'prj_00000000000000000000000000000001',
        owner: 'u_admin',
        creator_name: 'admin',
        name: '智算中心一期',
        customer: '星辰科技',
        platform_name: '星辰智算平台',
        status: 'draft',
        project_kind: 'standard',
        baseline_id: BASELINES[0].id,
        edit_version: 3,
        can_write: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-02-01T00:00:00Z',
        workspaces: {
            manual: { enabled: true, baseline_id: BASELINES[0].id, edit_version: 3 },
            prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
        },
        ...overrides,
    };
}

function makeOverview(overrides: Partial<UnifiedProjectOverview> = {}): UnifiedProjectOverview {
    return {
        ...makeProjectSummary(overrides),
        can_manage_members: true,
        can_delete: true,
        member_count: 1,
        ...overrides,
    };
}

describe('V1.2.1 Project Container Decoupling (FE-1 ~ FE-4)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('FE-1: maps WORKSPACE_ALREADY_ENABLED and PROJECT_KIND_UNSUPPORTED error codes to Chinese messages', () => {
        expect(new ApiError('WORKSPACE_ALREADY_ENABLED', 409, 'raw').message).toContain('已开启');
        expect(new ApiError('PROJECT_KIND_UNSUPPORTED', 400, 'raw').message).toContain('不支持');
    });

    it('FE-2: renders unified project list, degrades legacy items, and filters by workspace and query', async () => {
        const both = makeProjectSummary({
            id: 'prj_both',
            name: '双工作区项目',
            customer: '甲客户',
            workspaces: {
                manual: { enabled: true, baseline_id: BASELINES[0].id, edit_version: 2 },
                prd: { enabled: true, document_title: '双工作区需规', draft_revision: 1, item_count: 4, delivery_count: 1 },
            },
        });
        const prdOnly = makeProjectSummary({
            id: 'prj_prd',
            name: '纯需规项目',
            customer: '乙客户',
            project_kind: 'prd',
            baseline_id: null,
            workspaces: {
                manual: { enabled: false, baseline_id: null, edit_version: null },
                prd: { enabled: true, document_title: '乙客户需规', draft_revision: 2, item_count: 8, delivery_count: 0 },
            },
        });
        // Legacy shape without `workspaces` field
        const legacyManual = {
            id: 'prj_legacy',
            owner: 'u_admin',
            creator_name: 'admin',
            name: '旧版手册项目',
            customer: '丙客户',
            platform_name: '旧平台',
            status: 'draft',
            baseline_id: BASELINES[0].id,
            edit_version: 5,
            can_write: true,
            updated_at: '2026-02-01T00:00:00Z',
        };
        expect(normalizeUnifiedProject(legacyManual).workspaces.manual.enabled).toBe(true);

        const { api, getSpy } = makeMockApi({
            get: (path) => {
                if (path === '/projects?view=unified') return [both, prdOnly, legacyManual];
                if (path === '/baselines') return BASELINES;
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        const onOpen = vi.fn();
        await act(async () => {
            root.render(<Projects api={api} actor={ADMIN} prdEnabled onOpen={onOpen} />);
        });
        await flush();

        expect(getSpy).toHaveBeenCalledWith('/projects?view=unified');
        expect(container.textContent).toContain('双工作区项目');
        expect(container.textContent).toContain('纯需规项目');
        expect(container.textContent).toContain('旧版手册项目');

        // Filter: 含需求规格
        const prdFilterBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('含需求规格'),
        )!;
        await act(async () => {
            prdFilterBtn.click();
        });
        expect(container.textContent).toContain('双工作区项目');
        expect(container.textContent).toContain('纯需规项目');
        expect(container.textContent).not.toContain('旧版手册项目');

        // Filter: 含用户手册
        const manualFilterBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('含用户手册'),
        )!;
        await act(async () => {
            manualFilterBtn.click();
        });
        expect(container.textContent).toContain('双工作区项目');
        expect(container.textContent).toContain('旧版手册项目');
        expect(container.textContent).not.toContain('纯需规项目');

        // Search keyword
        const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索项目"]')!;
        await act(async () => {
            setNativeValue(searchInput, '甲客户');
        });
        expect(container.textContent).toContain('双工作区项目');
        expect(container.textContent).not.toContain('旧版手册项目');

        // Clicking 需求规格 badge opens ProjectHub directly on 'prd' tab
        const prdBadgeBtn = container.querySelector<HTMLButtonElement>('button[title="进入需求规格工作区"]')!;
        await act(async () => {
            prdBadgeBtn.click();
        });
        expect(onOpen).toHaveBeenCalledWith('prj_both', 'prd');
    });

    it('FE-2: unified container wizard supports manual-only, prd-only, dual-workspace, and empty container creation', async () => {
        const createdPayloads: unknown[] = [];
        let seq = 0;
        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/projects?view=unified') return [];
                if (path === '/baselines') return BASELINES;
                if (path === '/prd/product-lines') return PRD_LINES;
                if (path === '/prd/requirements?edit_status=published') return PRD_REQS;
                throw new Error(`Unexpected GET ${path}`);
            },
            send: (path, method, data) => {
                if (path === '/projects/container' && method === 'POST') {
                    createdPayloads.push(data);
                    seq += 1;
                    return makeOverview({ id: `prj_created_${seq}`, name: (data as { name: string }).name });
                }
                throw new Error(`Unexpected ${method} ${path}`);
            },
        });

        const onOpen = vi.fn();
        await act(async () => {
            root.render(<Projects api={api} actor={ADMIN} prdEnabled onOpen={onOpen} />);
        });
        await flush();

        const openModal = async () => {
            const btn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.trim() === '新建项目',
            )!;
            await act(async () => {
                btn.click();
            });
            await flush();
        };

        const submitModal = async () => {
            const submitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')).find((b) =>
                b.textContent?.includes('创建并进入项目'),
            )!;
            await act(async () => {
                submitBtn.click();
            });
            await flush();
        };

        // Case 1: Manual-only (default when baseline exists)
        await openModal();
        await act(async () => {
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="项目名称"]')!, '仅手册项目');
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="客户名称"]')!, '客户A');
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="平台名称"]')!, '平台A');
        });
        await submitModal();
        expect(createdPayloads[0]).toEqual({
            name: '仅手册项目',
            customer: '客户A',
            platform_name: '平台A',
            enable_manual: true,
            baseline_id: BASELINES[0].id,
            enable_prd: false,
            document_title: '',
            requirement_ids: [],
        });
        expect(onOpen).toHaveBeenLastCalledWith('prj_created_1', 'manual');

        // Case 2: PRD-only (uncheck manual, check PRD, pick standard requirement)
        await openModal();
        const modalCheckboxes = () =>
            Array.from(container.querySelectorAll<HTMLInputElement>('.workspace-option-card input[type="checkbox"]'));
        await act(async () => {
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="项目名称"]')!, '仅需规项目');
            modalCheckboxes()[0].click(); // uncheck manual
            modalCheckboxes()[1].click(); // check PRD
        });
        await flush();
        await act(async () => {
            setNativeValue(
                container.querySelector<HTMLInputElement>('input[aria-label="需求规格文档标题（选填）"]')!,
                '定制需规V1',
            );
        });
        // Pick requirement from PrdRequirementTreeSelect (via product line tri-state checkbox)
        const lineCheckbox = container.querySelector<HTMLInputElement>('input[aria-label="勾选 智算平台"]');
        expect(lineCheckbox).toBeTruthy();
        await act(async () => {
            lineCheckbox!.click();
        });
        await submitModal();
        expect(createdPayloads[1]).toEqual({
            name: '仅需规项目',
            customer: '',
            platform_name: '',
            enable_manual: false,
            baseline_id: null,
            enable_prd: true,
            document_title: '定制需规V1',
            requirement_ids: ['req_1'],
        });
        expect(onOpen).toHaveBeenLastCalledWith('prj_created_2', 'prd');

        // Case 3: Dual workspaces (keep manual checked + check PRD)
        await openModal();
        await act(async () => {
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="项目名称"]')!, '双工作区新建');
            modalCheckboxes()[1].click(); // check PRD while manual stays checked
        });
        await flush();
        await submitModal();
        expect(createdPayloads[2]).toEqual({
            name: '双工作区新建',
            customer: '',
            platform_name: '',
            enable_manual: true,
            baseline_id: BASELINES[0].id,
            enable_prd: true,
            document_title: '',
            requirement_ids: [],
        });
        expect(onOpen).toHaveBeenLastCalledWith('prj_created_3', 'manual');

        // Case 4: Empty container (uncheck manual, keep PRD unchecked)
        await openModal();
        await act(async () => {
            setNativeValue(container.querySelector<HTMLInputElement>('input[aria-label="项目名称"]')!, '空白容器项目');
            modalCheckboxes()[0].click(); // uncheck manual
        });
        await submitModal();
        expect(createdPayloads[3]).toEqual({
            name: '空白容器项目',
            customer: '',
            platform_name: '',
            enable_manual: false,
            baseline_id: null,
            enable_prd: false,
            document_title: '',
            requirement_ids: [],
        });
        expect(onOpen).toHaveBeenLastCalledWith('prj_created_4', 'settings');
    });

    it('FE-3: ProjectHub switches tabs, enables PRD and Manual workspaces on demand, edits metadata, and manages members', async () => {
        let currentOverview = makeOverview({
            id: 'prj_container_1',
            name: '空白客户容器',
            customer: '原客户',
            platform_name: '原平台',
            project_kind: 'container',
            baseline_id: null,
            workspaces: {
                manual: { enabled: false, baseline_id: null, edit_version: null },
                prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
            },
            member_count: 0,
        });
        let membersList: Array<{ actor: string; username: string; access: string }> = [];
        const directory = [
            { id: 'u_admin', username: 'admin', role: 'admin', active: true },
            { id: 'u_alice', username: 'alice', role: 'editor', active: true },
        ];

        const { api, sendSpy } = makeMockApi({
            get: (path) => {
                if (path === '/projects/prj_container_1/overview') return currentOverview;
                if (path === '/baselines') return BASELINES;
                if (path === '/prd/product-lines') return PRD_LINES;
                if (path === '/prd/requirements?edit_status=published') return PRD_REQS;
                if (path === '/projects/prj_container_1/members') return membersList;
                if (path === '/users/directory') return directory;
                throw new Error(`Unexpected GET ${path}`);
            },
            send: (path, method, data) => {
                if (path === '/projects/prj_container_1/workspaces/prd' && method === 'POST') {
                    currentOverview = {
                        ...currentOverview,
                        workspaces: {
                            ...currentOverview.workspaces,
                            prd: {
                                enabled: true,
                                document_title: (data as { document_title: string }).document_title || '默认需规',
                                draft_revision: 1,
                                item_count: (data as { requirement_ids: string[] }).requirement_ids.length,
                                delivery_count: 0,
                            },
                        },
                    };
                    return currentOverview;
                }
                if (path === '/projects/prj_container_1/workspaces/manual' && method === 'POST') {
                    const bid = (data as { baseline_id: string }).baseline_id;
                    currentOverview = {
                        ...currentOverview,
                        baseline_id: bid,
                        workspaces: {
                            ...currentOverview.workspaces,
                            manual: { enabled: true, baseline_id: bid, edit_version: 1 },
                        },
                    };
                    return currentOverview;
                }
                if (path === '/projects/prj_container_1/metadata' && method === 'PUT') {
                    const body = data as { name: string; customer: string; platform_name: string };
                    currentOverview = {
                        ...currentOverview,
                        name: body.name,
                        customer: body.customer,
                        platform_name: body.platform_name,
                    };
                    return currentOverview;
                }
                if (path === '/projects/prj_container_1/members' && method === 'POST') {
                    const body = data as { actor_id: string; access: string };
                    const existing = membersList.find((m) => m.actor === body.actor_id);
                    if (existing) existing.access = body.access;
                    else membersList.push({ actor: body.actor_id, username: 'alice', access: body.access });
                    currentOverview = { ...currentOverview, member_count: membersList.length };
                    return { ok: true };
                }
                if (path === '/projects/prj_container_1/members/u_alice' && method === 'DELETE') {
                    membersList = membersList.filter((m) => m.actor !== 'u_alice');
                    currentOverview = { ...currentOverview, member_count: membersList.length };
                    return { removed: true };
                }
                throw new Error(`Unexpected ${method} ${path}`);
            },
        });

        await act(async () => {
            root.render(
                <ProjectHub
                    api={api}
                    actor={ADMIN}
                    projectId="prj_container_1"
                    prdEnabled
                    onBack={vi.fn()}
                    onManageTemplates={vi.fn()}
                    onManageAI={vi.fn()}
                />,
            );
        });
        await flush();

        // Empty container defaults to 'settings' tab; edit shared metadata
        const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="项目名称"]')!;
        const customerInput = container.querySelector<HTMLInputElement>('input[aria-label="客户名称"]')!;
        const platformInput = container.querySelector<HTMLInputElement>('input[aria-label="平台名称"]')!;
        await act(async () => {
            setNativeValue(nameInput, '更新后的客户项目');
            setNativeValue(customerInput, '新客户');
            setNativeValue(platformInput, '新平台');
        });
        const saveMetaBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('保存项目信息'),
        )!;
        await act(async () => {
            saveMetaBtn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith('/projects/prj_container_1/metadata', 'PUT', {
            name: '更新后的客户项目',
            customer: '新客户',
            platform_name: '新平台',
        });
        expect(container.querySelector('h1')?.textContent).toBe('更新后的客户项目');

        // Add & remove member in unified settings
        const userSelect = container.querySelector<HTMLSelectElement>('select[aria-label="选择协作成员"]')!;
        const accessSelect = container.querySelector<HTMLSelectElement>('select[aria-label="授予权限"]')!;
        await act(async () => {
            setNativeValue(userSelect, 'u_alice');
            setNativeValue(accessSelect, 'write');
        });
        const addMemberBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('添加成员'),
        )!;
        await act(async () => {
            addMemberBtn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith('/projects/prj_container_1/members', 'POST', {
            actor_id: 'u_alice',
            access: 'write',
        });
        expect(container.textContent).toContain('alice');

        const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="移除成员 alice"]')!;
        await act(async () => {
            removeBtn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith('/projects/prj_container_1/members/u_alice', 'DELETE', {});

        // Switch to 需求规格 tab -> shows onboarding card -> enable PRD workspace
        const prdTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
            b.textContent?.includes('需求规格'),
        )!;
        await act(async () => {
            prdTab.click();
        });
        await flush();
        expect(container.textContent).toContain('尚未开启需求规格工作区');

        const enablePrdBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('开启需求规格工作区'),
        )!;
        await act(async () => {
            enablePrdBtn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith('/projects/prj_container_1/workspaces/prd', 'POST', {
            document_title: '',
            requirement_ids: [],
        });
        const mountedPrd = container.querySelector('[data-testid="mock-prd-workspace"]');
        expect(mountedPrd).toBeTruthy();
        expect(mountedPrd?.getAttribute('data-embedded')).toBe('true');

        // Switch to 用户手册 tab -> shows onboarding card -> bind baseline & enable Manual workspace
        const manualTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
            b.textContent?.includes('用户手册'),
        )!;
        await act(async () => {
            manualTab.click();
        });
        await flush();
        expect(container.textContent).toContain('尚未开启用户手册工作区');

        const enableManualBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('绑定基线并开启用户手册'),
        )!;
        await act(async () => {
            enableManualBtn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith('/projects/prj_container_1/workspaces/manual', 'POST', {
            baseline_id: BASELINES[0].id,
        });
        const mountedEditor = container.querySelector('[data-testid="mock-editor"]');
        expect(mountedEditor).toBeTruthy();
        expect(mountedEditor?.getAttribute('data-embedded')).toBe('true');
    });

    it('FE-2: Users project member maintenance loads unified projects and displays workspace badges', async () => {
        const unifiedProjects = [
            makeProjectSummary({
                id: 'prj_prd_only',
                name: '纯需规客户项目',
                project_kind: 'prd',
                baseline_id: null,
                workspaces: {
                    manual: { enabled: false, baseline_id: null, edit_version: null },
                    prd: { enabled: true, document_title: '需规', draft_revision: 1, item_count: 2, delivery_count: 0 },
                },
            }),
        ];
        const { api, getSpy } = makeMockApi({
            get: (path) => {
                if (path === '/users') {
                    return [{ id: 'u_admin', username: 'admin', role: 'admin', active: true, version: 1, created_at: '2026-01-01T00:00:00Z' }];
                }
                if (path === '/projects?view=unified') return unifiedProjects;
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(<Users api={api} actorId="u_admin" onResetSelf={vi.fn()} />);
        });
        await flush();

        const membersTab = container.querySelector<HTMLButtonElement>('#members-tab')!;
        await act(async () => {
            membersTab.click();
        });
        await flush();

        expect(getSpy).toHaveBeenCalledWith('/projects?view=unified');
        expect(container.textContent).toContain('纯需规客户项目');
        expect(container.textContent).toContain('需求规格');
    });
});
