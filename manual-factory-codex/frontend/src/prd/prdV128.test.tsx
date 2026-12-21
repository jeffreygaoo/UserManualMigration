// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api';
import { DialogProvider } from '../ui';
import PrdLibrary from './PrdLibrary';
import PrdRequirementTreeSelect from './PrdRequirementTreeSelect';
import PrdWorkspace from './PrdWorkspace';
import type {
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
    }: {
        value?: RichDoc;
        label?: string;
    }) => <div data-testid={`mock-rich-${label || 'editor'}`}>{JSON.stringify(value || {})}</div>,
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

const PRODUCT_LINES: PrdProductLine[] = [
    { id: 'ai_compute', name: '智算', code_prefix: 'REQ-AI', position: 0, requirement_count: 2 },
];

function makeRequirement(overrides: Partial<PrdRequirementSummary> = {}): PrdRequirementSummary {
    return {
        id: 'req_1',
        req_code: 'REQ-AI-0060',
        product_line_id: 'ai_compute',
        product_line_name: '智算',
        module_name: '用户功能与业务管理',
        submodule_name: '业务管理子系统 / 运维管理 / 镜像管理 / 平台镜像',
        title: '平台镜像（待确认）',
        implementation_status: 'implemented',
        edit_status: 'published',
        latest_version_id: 'ver_1',
        latest_version_no: 1,
        draft_count: 0,
        published_versions: [{ id: 'ver_1', version_no: 1, published_at: '2026-12-15T00:00:00Z' }],
        pending_items: [],
        applicable_versions: [],
        dependencies: [],
        updated_at: '2026-12-15T00:00:00Z',
        ...overrides,
    };
}

function makeWorkspaceData(): PrdWorkspaceData {
    const item: PrdProjectItem = {
        id: 'item_1',
        project_id: 'prj_1',
        source_requirement_id: 'req_1',
        source_version_id: 'ver_1',
        source_version_no: 1,
        source_req_code: 'REQ-AI-0060',
        source_product_line_id: 'ai_compute',
        module_name: '用户功能与业务管理',
        submodule_name: '分布式训练',
        title: '创建分布式训练任务',
        preconditions: docWithText('已登录平台。你好'),
        description: docWithText('进入分布式训练控制台'),
        constraints: docWithText('无'),
        implementation_status: 'pending_confirmation',
        pending_items: ['待确认资源配额'],
        customized_fields: ['preconditions', 'description', 'implementation_status', 'pending_items'],
        revision: 2,
        upgrade_available: false,
        latest_standard_version_no: 1,
        updated_at: '2026-12-15T00:00:00Z',
    };
    const toc: PrdTocNode[] = [
        {
            id: 'toc_1',
            project_id: 'prj_1',
            parent_id: null,
            position: 0,
            node_kind: 'requirement',
            preset_key: '',
            title: item.title,
            item_id: item.id,
            free_content: docWithText(''),
            enabled: true,
            updated_at: '2026-12-15T00:00:00Z',
        },
    ];
    return {
        project: {
            id: 'prj_1',
            name: '新疆智算中心项目',
            platform_name: '新疆智算平台',
            customer: '新疆客户',
        },
        workspace: {
            project_id: 'prj_1',
            document_title: '新疆智算中心项目',
            word_template_id: 'prd-zh-v1',
            draft_revision: 2,
            updated_at: '2026-12-15T00:00:00Z',
        },
        toc,
        items: [item],
        latest_review: null,
        can_edit: true,
    };
}

describe('PRD V1.2.8 enhancements (#42–#46)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        window.innerWidth = 1440;
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('#42: project bar dropdowns (tab switcher & more menu) open cleanly and switch mutually exclusively', async () => {
        const ws = makeWorkspaceData();
        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/prd/projects/prj_1') return ws;
                if (path === '/prd/projects/prj_1/items/item_1') {
                    return {
                        item: ws.items[0],
                        pinned_standard: null,
                        latest_standard: null,
                        diff_vs_pinned: {},
                        upgrade_diff: null,
                    };
                }
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(
                <DialogProvider>
                    <PrdWorkspace
                        api={api}
                        projectId="prj_1"
                        onBack={() => {}}
                        onSwitchProjectTab={() => {}}
                    />
                </DialogProvider>,
            );
        });
        await flush();

        const tabBtn = container.querySelector('[data-testid="prd-project-tab-switcher"]') as HTMLButtonElement;
        const moreBtn = container.querySelector('[data-testid="prd-project-more-trigger"]') as HTMLButtonElement;
        expect(tabBtn).toBeTruthy();
        expect(moreBtn).toBeTruthy();

        await act(async () => {
            tabBtn.click();
        });
        await flush();
        expect(container.querySelector('[data-testid="prd-project-tab-menu"]')?.textContent).toContain('用户手册');
        expect(container.querySelector('[data-testid="prd-project-more-menu"]')).toBeNull();

        await act(async () => {
            moreBtn.click();
        });
        await flush();
        expect(container.querySelector('[data-testid="prd-project-tab-menu"]')).toBeNull();
        expect(container.querySelector('[data-testid="prd-project-add-custom"]')?.textContent).toContain('新增专属需求');
        const moreMenuText = container.querySelector('[data-testid="prd-project-more-menu"]')?.textContent || '';
        expect(moreMenuText).toContain('批量替换');
        expect(moreMenuText).toContain('整理章节层级');
    });

    it('#43: PrdLibrary renders full wrapping module/submodule path in read-only mode and flexible inputs in edit mode', async () => {
        const longSub = '业务管理子系统 / 运维管理 / 镜像管理 / 平台镜像管理长路径测试';
        const req = makeRequirement({ submodule_name: longSub });
        const detail: PrdRequirementDetail = {
            ...req,
            versions: [
                {
                    id: 'ver_1',
                    requirement_id: 'req_1',
                    version_no: 1,
                    status: 'published',
                    title: req.title,
                    module_name: req.module_name,
                    submodule_name: longSub,
                    preconditions: docWithText('前提'),
                    description: docWithText('需求说明'),
                    constraints: docWithText('无'),
                    implementation_status: 'implemented',
                    applicable_versions: [],
                    pending_items: [],
                    dependencies: [],
                    source_batch_id: null,
                    source_filename: '智算需求规格说明书.docx',
                    source_path: `用户功能与业务管理 / ${longSub}`,
                    source_locator: {},
                    created_by: 'admin',
                    published_by: 'admin',
                    published_at: '2026-12-15T00:00:00Z',
                    created_at: '2026-12-15T00:00:00Z',
                    updated_at: '2026-12-15T00:00:00Z',
                },
            ],
        };

        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/prd/product-lines') return PRODUCT_LINES;
                if (path === '/prd/requirements/req_1') return detail;
                if (path.startsWith('/prd/requirements')) return [req];
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(
                <DialogProvider>
                    <PrdLibrary
                        api={api}
                        actor={{
                            id: 'u_admin',
                            username: 'admin',
                            role: 'admin',
                        }}
                    />
                </DialogProvider>,
            );
        });
        await flush();

        const row = Array.from(container.querySelectorAll('.prd-row')).find((el) =>
            el.textContent?.includes('REQ-AI-0060'),
        ) as HTMLElement;
        expect(row).toBeTruthy();

        await act(async () => {
            row.click();
        });
        await flush();

        // Read-only mode renders full wrapping span instead of truncated disabled input
        const subText = container.querySelector('[data-testid="prd-lib-meta-submodule-text"]');
        expect(subText?.textContent).toBe(longSub);
        expect(container.querySelector('input[aria-label="子模块"]')).toBeNull();

        // Enter edit mode: flexible input with full value & title tooltip
        const editBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('编辑'),
        ) as HTMLButtonElement;
        await act(async () => {
            editBtn.click();
        });
        await flush();

        const subInput = container.querySelector('input[aria-label="子模块"]') as HTMLInputElement;
        expect(subInput).toBeTruthy();
        expect(subInput.value).toBe(longSub);
        expect(subInput.title).toBe(longSub);
    });

    it('#44: PrdRequirementTreeSelect disables already-adopted requirements, skips them in select-all, and supports hiding them', async () => {
        const reqAdopted = makeRequirement({ id: 'req_1', req_code: 'REQ-AI-0001', title: '客服会话' });
        const reqNew = makeRequirement({ id: 'req_2', req_code: 'REQ-AI-0002', title: '操作日志' });
        let selected: string[] = [];

        const renderTree = async () => {
            await act(async () => {
                root.render(
                    <PrdRequirementTreeSelect
                        requirements={[reqAdopted, reqNew]}
                        productLines={PRODUCT_LINES}
                        selectedIds={selected}
                        alreadyAdoptedIds={['req_1']}
                        onChange={(next) => {
                            selected = next;
                        }}
                    />,
                );
            });
            await flush();
        };

        await renderTree();

        const expandBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('全部展开'),
        ) as HTMLButtonElement;
        await act(async () => {
            expandBtn.click();
        });
        await flush();

        const adoptedCheckbox = container.querySelector('input[aria-label="选择 REQ-AI-0001 客服会话"]') as HTMLInputElement;
        const newCheckbox = container.querySelector('input[aria-label="选择 REQ-AI-0002 操作日志"]') as HTMLInputElement;
        expect(adoptedCheckbox.disabled).toBe(true);
        expect(adoptedCheckbox.checked).toBe(true);
        expect(container.querySelector('[data-testid="adopted-badge-req_1"]')?.textContent).toBe('已纳入');
        expect(newCheckbox.disabled).toBe(false);

        const selectAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('全选当前结果'),
        ) as HTMLButtonElement;
        await act(async () => {
            selectAllBtn.click();
        });
        expect(selected).toEqual(['req_2']);

        const hideToggle = Array.from(container.querySelectorAll('label.prd-tree-hide-adopted input'))[0] as HTMLInputElement;
        expect(hideToggle).toBeTruthy();
        await act(async () => {
            hideToggle.click();
        });
        await flush();

        expect(container.querySelector('input[aria-label="选择 REQ-AI-0001 客服会话"]')).toBeNull();
        expect(container.querySelector('input[aria-label="选择 REQ-AI-0002 操作日志"]')).toBeTruthy();
    });

    it('#45 & #46: delivery jump shows return banner that re-validates on return, and compare panel shows Chinese customized field labels', async () => {
        const ws = makeWorkspaceData();
        let validationFetchCount = 0;

        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/prd/projects/prj_1') return ws;
                if (path === '/prd/projects/prj_1/items/item_1') {
                    return {
                        item: ws.items[0],
                        pinned_standard: { version_no: 1, source_filename: '智算需求.docx', source_path: '分布式训练' },
                        latest_standard: { version_no: 1 },
                        diff_vs_pinned: {
                            preconditions: { changed: true, standard_text: '已登录平台。', project_text: '已登录平台。你好' },
                            description: { changed: false, standard_text: '', project_text: '' },
                        },
                        upgrade_diff: null,
                    };
                }
                if (path === '/prd/projects/prj_1/validation') {
                    validationFetchCount += 1;
                    return {
                        draft_revision: 2,
                        valid_for_draft: true,
                        valid_for_formal: false,
                        issues: [
                            {
                                code: 'PENDING_IMPLEMENTATION',
                                severity: 'BLOCKER',
                                message: '「创建分布式训练任务」的实现状态待确认',
                                item_id: 'item_1',
                                toc_node_id: 'toc_1',
                            },
                        ],
                    };
                }
                if (path === '/prd/projects/prj_1/reviews') return [];
                if (path === '/prd/projects/prj_1/deliveries') return [];
                if (path === '/prd/templates') return [{ id: 'prd-zh-v1', name: '内置模板' }];
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(
                <DialogProvider>
                    <PrdWorkspace api={api} projectId="prj_1" onBack={() => {}} />
                </DialogProvider>,
            );
        });
        await flush();

        // #46: Open compare panel and verify Chinese labels for customized_fields
        const compareTrigger = container.querySelector('[data-testid="prd-source-drawer-trigger"]') as HTMLButtonElement;
        await act(async () => {
            compareTrigger.click();
        });
        await flush();

        const compareText = container.querySelector('.prd-compare-panel')?.textContent || '';
        expect(compareText).toContain('前提条件、需求说明、实现状态、待确认事项');
        expect(compareText).not.toContain('preconditions');
        expect(compareText).not.toContain('implementation_status');

        // #45: Go to delivery page -> click blocking issue -> verify return banner -> click return -> re-runs validation
        const deliveryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('评审交付'),
        ) as HTMLButtonElement;
        await act(async () => {
            deliveryBtn.click();
        });
        await flush();
        expect(validationFetchCount).toBe(1);

        const issueEl = Array.from(container.querySelectorAll('.prd-issue-btn')).find((el) =>
            el.textContent?.includes('PENDING_IMPLEMENTATION'),
        ) as HTMLElement;
        expect(issueEl).toBeTruthy();

        await act(async () => {
            issueEl.click();
        });
        await flush();

        const banner = container.querySelector('[data-testid="prd-delivery-return-banner"]');
        expect(banner?.textContent).toContain('正在处理交付阻断项');
        expect(banner?.textContent).toContain('PENDING_IMPLEMENTATION');

        // Make an unsaved edit -> click Return -> confirm discard -> returns to delivery and re-fetches validation
        const titleInput = container.querySelector('.prd-req-title-input') as HTMLInputElement;
        await act(async () => {
            setNativeValue(titleInput, '创建分布式训练任务（已修改）');
        });
        await flush();

        const returnBtn = container.querySelector('[data-testid="prd-return-to-delivery-btn"]') as HTMLButtonElement;
        await act(async () => {
            returnBtn.click();
        });
        await flush();

        const discardBtn = Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('放弃修改'),
        ) as HTMLButtonElement;
        expect(discardBtn).toBeTruthy();
        await act(async () => {
            discardBtn.click();
        });
        await flush();

        expect(container.textContent).toContain('评审、校验与交付');
        expect(validationFetchCount).toBe(2);
    });
});
