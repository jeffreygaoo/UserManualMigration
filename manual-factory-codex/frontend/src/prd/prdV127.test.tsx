// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import App from '../App';
import { DialogProvider } from '../ui';
import PrdImportReview from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import PrdWorkspace from './PrdWorkspace';
import type { PrdUploadScope } from './prdAssets';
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
        uploadScope,
        editable,
    }: {
        value?: RichDoc;
        label?: string;
        uploadScope?: PrdUploadScope;
        editable?: boolean;
    }) => (
        <div
            data-testid={`mock-rich-${label || 'editor'}`}
            data-editable={String(Boolean(editable))}
            data-upload-scope-kind={uploadScope?.kind || ''}
            data-upload-scope-id={uploadScope?.id || ''}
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

const PRODUCT_LINES: PrdProductLine[] = [
    { id: 'ai_compute', name: '智算平台', code_prefix: 'AIC', position: 0, requirement_count: 2 },
];

describe('V1.2.7 Frontend Enhancements (Backlog #32 ~ #39)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        window.localStorage.clear();
        window.location.hash = '#/projects';
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    describe('#32: Batch replace modal single scroll container', () => {
        it('renders prd-replace-modal with fixed controls/footer and dedicated .prd-replace-preview-list scroll area', async () => {
            const item1: PrdProjectItem = {
                id: 'item_1',
                project_id: 'prj_127',
                source_requirement_id: 'req_1',
                source_version_id: 'ver_1',
                source_version_no: 1,
                source_product_line_id: 'ai_compute',
                source_req_code: 'AIC-001',
                title: '算力池管理',
                module_name: '算力调度',
                submodule_name: '',
                preconditions: docWithText('旧平台已登录'),
                description: docWithText('在旧平台中查看算力池'),
                constraints: docWithText('无'),
                pending_items: [],
                implementation_status: 'implemented',
                customized_fields: [],
                revision: 1,
                updated_at: '2026-12-15T10:00:00Z',
            };
            const toc: PrdTocNode[] = [
                {
                    id: 'toc_req_1',
                    project_id: 'prj_127',
                    parent_id: null,
                    position: 0,
                    node_kind: 'requirement',
                    title: '算力池管理',
                    item_id: 'item_1',
                    free_content: docWithText(''),
                    enabled: true,
                    preset_key: '',
                    updated_at: '2026-12-15T10:00:00Z',
                },
            ];
            const ws: PrdWorkspaceData = {
                project: { id: 'prj_127', name: '交付项目', customer: '客户A', platform_name: '智算' },
                workspace: {
                    project_id: 'prj_127',
                    document_title: '交付需求规格书',
                    word_template_id: 'default',
                    draft_revision: 3,
                    updated_at: '2026-12-15T10:00:00Z',
                },
                can_edit: true,
                items: [item1],
                toc,
                latest_review: null,
            };

            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_127') return ws;
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path === '/prd/projects/prj_127/items/item_1') {
                        return {
                            item: item1,
                            pinned_standard: { version_no: 1, source_filename: 'a.docx', source_path: '1.1' },
                            latest_standard: { version_no: 1 },
                            diff_vs_pinned: {},
                            upgrade_diff: null,
                        };
                    }
                    if (path === '/prd/projects/prj_127/validation') {
                        return {
                            project_id: 'prj_127',
                            draft_revision: 3,
                            valid_for_draft: true,
                            valid_for_formal: true,
                            review_matches_revision: false,
                            latest_review: null,
                            issues: [],
                        };
                    }
                    return [];
                },
                send: (path, method) => {
                    if (path === '/prd/projects/prj_127/replacements/preview' && method === 'POST') {
                        return {
                            total_matches: 2,
                            draft_revision: 3,
                            matched_items: [
                                {
                                    item_id: 'item_1',
                                    title: '算力池管理',
                                    match_count: 2,
                                    samples: [{ section: 'description', before: '旧平台中查看', after: '新平台中查看' }],
                                },
                            ],
                        };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdWorkspace api={api} projectId="prj_127" onBack={vi.fn()} embedded />
                    </DialogProvider>,
                );
            });
            await flush();

            const moreBtn = container.querySelector('[data-testid="prd-project-more-trigger"]') as HTMLButtonElement;
            await act(async () => {
                moreBtn.click();
            });
            const replaceMenuItem = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('批量替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                replaceMenuItem.click();
            });

            const modalEl = container.querySelector('section.modal.prd-replace-modal') as HTMLElement;
            expect(modalEl).not.toBeNull();
            expect(modalEl.querySelector('.prd-replace-controls')).not.toBeNull();

            const findInput = modalEl.querySelector('input[aria-label="查找内容"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(findInput, '旧平台');
            });
            const previewBtn = Array.from(modalEl.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('预览替换'),
            ) as HTMLButtonElement;
            await act(async () => {
                previewBtn.click();
            });
            await flush();

            const scrollList = modalEl.querySelector('.prd-replace-preview-list') as HTMLElement;
            expect(scrollList).not.toBeNull();
            expect(scrollList.textContent).toContain('算力池管理');
            expect(modalEl.querySelector('.prd-batch-replace-modal > .form-footer')).not.toBeNull();
        });
    });

    describe('#33: Sidebar icon differentiation', () => {
        it('uses distinct ClipboardList icon for 标准需求库 and Layers icon for 标准手册源 in expanded and collapsed states', async () => {
            vi.spyOn(Api.prototype, 'get').mockImplementation(async (path: string) => {
                if (path === '/me') {
                    return { id: 'u_admin', username: 'admin', role: 'admin', protected: true };
                }
                if (path === '/runtime/capabilities') {
                    return { material_enabled: false, prd_enabled: true, compat_readonly: false, source_import_methods: [] };
                }
                if (path === '/projects') return [];
                return [];
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <App />
                    </DialogProvider>,
                );
            });
            await flush();

            const prdLibBtn = container.querySelector('aside.app-sidebar nav button[aria-label="标准需求库"]') as HTMLButtonElement;
            const sourcesBtn = container.querySelector('aside.app-sidebar nav button[aria-label="标准手册源"]') as HTMLButtonElement;
            expect(prdLibBtn).not.toBeNull();
            expect(sourcesBtn).not.toBeNull();

            const prdSvg = prdLibBtn.querySelector('svg');
            const srcSvg = sourcesBtn.querySelector('svg');
            expect(prdSvg?.getAttribute('class')).toContain('lucide-clipboard-list');
            expect(srcSvg?.getAttribute('class')).toContain('lucide-layers');
            expect(prdSvg?.innerHTML).not.toBe(srcSvg?.innerHTML);

            // Toggle to collapsed narrow rail and verify icons remain distinct
            const toggleBtn = container.querySelector('.sidebar-toggle-btn') as HTMLButtonElement;
            await act(async () => {
                toggleBtn.click();
            });
            expect(container.querySelector('.app-shell')?.getAttribute('data-sidebar-collapsed')).toBe('true');
            expect(prdLibBtn.querySelector('svg')?.getAttribute('class')).toContain('lucide-clipboard-list');
            expect(sourcesBtn.querySelector('svg')?.getAttribute('class')).toContain('lucide-layers');
        });
    });

    describe('#34 & #38: PrdLibrary create drawer staging uploadScope & direct publish v1', () => {
        function buildCreatedDetail(publish: boolean): PrdRequirementDetail {
            return {
                id: 'req_new_1',
                req_code: 'AIC-099',
                product_line_id: 'ai_compute',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '实例管理',
                title: '新建直发子功能',
                edit_status: publish ? 'published' : 'draft',
                implementation_status: 'implemented',
                latest_version_id: publish ? 'ver_new_1' : null,
                latest_version_no: publish ? 1 : 0,
                draft_count: publish ? 0 : 1,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-15T10:30:00Z',
                versions: [
                    {
                        id: 'ver_new_1',
                        requirement_id: 'req_new_1',
                        version_no: 1,
                        status: publish ? 'published' : 'draft',
                        title: '新建直发子功能',
                        module_name: '开发环境',
                        submodule_name: '实例管理',
                        preconditions: docWithText('无'),
                        description: docWithText('详细说明'),
                        constraints: docWithText('无'),
                        applicable_versions: [],
                        dependencies: [],
                        pending_items: [],
                        implementation_status: 'implemented',
                        source_batch_id: null,
                        source_filename: '',
                        source_path: '',
                        source_locator: {},
                        published_by: publish ? 'admin' : null,
                        published_at: publish ? '2026-12-15T10:30:00Z' : null,
                        created_by: 'admin',
                        created_at: '2026-12-15T10:30:00Z',
                        updated_at: '2026-12-15T10:30:00Z',
                    },
                ],
            };
        }

        it('passes staging_ uploadScope in create drawer (#34) and supports 保存并发布 v1 with error retention (#38)', async () => {
            let attempt = 0;
            const listData: PrdRequirementSummary[] = [];
            const detailById: Record<string, PrdRequirementDetail> = {};

            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path.startsWith('/prd/requirements/')) {
                        const id = path.split('/').pop()!;
                        return detailById[id];
                    }
                    if (path.startsWith('/prd/requirements')) return listData;
                    return [];
                },
                send: (path, method, data) => {
                    if (path === '/prd/requirements' && method === 'POST') {
                        attempt += 1;
                        const payload = data as { publish?: boolean };
                        if (attempt === 1 && payload.publish === true) {
                            throw new ApiError('PRD_VALIDATION_FAILED', 422, '需求说明不能为空，请补齐后再发布', null);
                        }
                        const created = buildCreatedDetail(Boolean(payload.publish));
                        detailById[created.id] = created;
                        listData.push(created);
                        return created;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdLibrary api={api} actor={{ id: 'u1', username: 'admin', role: 'admin' }} />
                    </DialogProvider>,
                );
            });
            await flush();

            const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('新增标准子功能'),
            ) as HTMLButtonElement;
            await act(async () => {
                addBtn.click();
            });

            // #34: Verify staging_* uploadScope passed to PrdDocumentEditor -> PrdRichEditor
            const richDesc = container.querySelector('[data-testid="mock-rich-需求说明"]') as HTMLElement;
            expect(richDesc).not.toBeNull();
            expect(richDesc.getAttribute('data-upload-scope-kind')).toBe('standard');
            const firstScopeId = richDesc.getAttribute('data-upload-scope-id') || '';
            expect(firstScopeId.startsWith('staging_')).toBe(true);
            expect(firstScopeId.length).toBeGreaterThan(10);

            // #38: Verify header buttons: primary "保存并发布 v1" + secondary "暂存草稿"
            const publishBtn = container.querySelector('[data-testid="prd-lib-create-publish-btn"]') as HTMLButtonElement;
            const draftBtn = container.querySelector('[data-testid="prd-lib-create-draft-btn"]') as HTMLButtonElement;
            expect(publishBtn.textContent).toContain('保存并发布 v1');
            expect(draftBtn.textContent).toContain('暂存草稿');

            const titleInput = container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            const moduleInput = container.querySelector('input[aria-label="模块名称"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(titleInput, '新建直发子功能');
                setNativeValue(moduleInput, '开发环境');
            });

            // 1st click: backend returns 422 validation error -> inputs must be preserved
            await act(async () => {
                publishBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledTimes(1);
            expect(sendSpy).toHaveBeenLastCalledWith(
                '/prd/requirements',
                'POST',
                expect.objectContaining({
                    title: '新建直发子功能',
                    module_name: '开发环境',
                    publish: true,
                }),
            );
            expect(container.textContent).toContain('需求说明不能为空');
            expect((container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement).value).toBe('新建直发子功能');
            expect((container.querySelector('input[aria-label="模块名称"]') as HTMLInputElement).value).toBe('开发环境');

            // 2nd click: retry succeeds and publishes v1
            await act(async () => {
                publishBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledTimes(2);
            expect(container.textContent).toContain('已新建并发布标准需求 AIC-099「新建直发子功能」（v1）');
        });

        it('supports 暂存草稿 with publish: false (#38)', async () => {
            const detailById: Record<string, PrdRequirementDetail> = {};
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path.startsWith('/prd/requirements/')) return detailById[path.split('/').pop()!];
                    if (path.startsWith('/prd/requirements')) return Object.values(detailById);
                    return [];
                },
                send: (path, method, data) => {
                    if (path === '/prd/requirements' && method === 'POST') {
                        const created = buildCreatedDetail(Boolean((data as { publish?: boolean }).publish));
                        detailById[created.id] = created;
                        return created;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdLibrary api={api} actor={{ id: 'u1', username: 'admin', role: 'admin' }} />
                    </DialogProvider>,
                );
            });
            await flush();

            const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('新增标准子功能'),
            ) as HTMLButtonElement;
            await act(async () => {
                addBtn.click();
            });

            const titleInput = container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            const moduleInput = container.querySelector('input[aria-label="模块名称"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(titleInput, '草稿子功能');
                setNativeValue(moduleInput, '开发环境');
            });

            const draftBtn = container.querySelector('[data-testid="prd-lib-create-draft-btn"]') as HTMLButtonElement;
            await act(async () => {
                draftBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/requirements',
                'POST',
                expect.objectContaining({
                    title: '草稿子功能',
                    module_name: '开发环境',
                    publish: false,
                }),
            );
            expect(container.textContent).toContain('已新建标准需求草稿 AIC-099');
        });
    });

    describe('#35, #36, #37, #39: PrdImportReview enhancements', () => {
        function buildV127Batch(): PrdImportBatch {
            const cands: PrdImportCandidate[] = [
                {
                    id: 'c_ready',
                    batch_id: 'b_127',
                    position: 0,
                    title: '创建开发环境',
                    module_name: '开发环境',
                    submodule_name: '实例管理',
                    source_path: '3.1 创建开发环境',
                    source_locator: { body_index: 1 },
                    mapping_mode: 'standard',
                    implementation_status: 'implemented',
                    target_req_id: null,
                    matched_requirement: null,
                    similar_matches: [],
                    missing_sections: [],
                    preconditions: docWithText('已登录'),
                    description: docWithText('支持创建开发环境实例'),
                    constraints: docWithText('无'),
                    pending_items: [],
                    diagnostics: [],
                    status: 'pending',
                    published_req_id: null,
                    published_version_id: null,
                    readiness_state: 'ready',
                    default_selected: true,
                    blocking_reasons: [],
                    updated_at: '2026-12-15T10:00:00Z',
                },
                {
                    id: 'c_pending_missing',
                    batch_id: 'b_127',
                    position: 1,
                    title: '删除',
                    module_name: '模型管理',
                    submodule_name: '模型仓库',
                    source_path: '3.2 删除',
                    source_locator: { body_index: 2 },
                    mapping_mode: 'standard',
                    implementation_status: 'pending_confirmation',
                    target_req_id: null,
                    matched_requirement: null,
                    similar_matches: [
                        {
                            id: 'req_dev_del',
                            req_code: 'AIC-010',
                            title: '删除',
                            module_name: '开发环境',
                            submodule_name: '实例管理',
                            latest_version_no: 2,
                        },
                    ],
                    missing_sections: ['preconditions', 'constraints'],
                    preconditions: docWithText(''),
                    description: docWithText('删除指定模型版本'),
                    constraints: docWithText(''),
                    pending_items: ['人工待确认：是否支持批量删除'],
                    diagnostics: [],
                    status: 'pending',
                    published_req_id: null,
                    published_version_id: null,
                    readiness_state: 'ready_with_pending',
                    default_selected: true,
                    blocking_reasons: [],
                    updated_at: '2026-12-15T10:00:00Z',
                },
                {
                    id: 'c_blocked',
                    batch_id: 'b_127',
                    position: 2,
                    title: '正文碎片',
                    module_name: '开发环境',
                    submodule_name: '',
                    source_path: '3.3 正文碎片',
                    source_locator: { body_index: 3 },
                    mapping_mode: 'standard',
                    implementation_status: 'implemented',
                    target_req_id: null,
                    matched_requirement: null,
                    similar_matches: [],
                    missing_sections: ['description'],
                    preconditions: docWithText(''),
                    description: docWithText(''),
                    constraints: docWithText(''),
                    pending_items: [],
                    diagnostics: [],
                    status: 'pending',
                    published_req_id: null,
                    published_version_id: null,
                    readiness_state: 'blocked',
                    default_selected: false,
                    blocking_reasons: ['关键正文（需求说明）缺失，请补齐后再发布'],
                    updated_at: '2026-12-15T10:00:00Z',
                },
                {
                    id: 'c_multi_conflict',
                    batch_id: 'b_127',
                    position: 3,
                    title: '删除',
                    module_name: '',
                    submodule_name: '',
                    source_path: '3.4 删除',
                    source_locator: { body_index: 4 },
                    mapping_mode: 'standard',
                    implementation_status: 'implemented',
                    target_req_id: null,
                    matched_requirement: null,
                    similar_matches: [
                        {
                            id: 'req_dev_del',
                            req_code: 'AIC-010',
                            title: '删除',
                            module_name: '开发环境',
                            submodule_name: '实例管理',
                            latest_version_no: 2,
                        },
                        {
                            id: 'req_img_del',
                            req_code: 'AIC-021',
                            title: '删除',
                            module_name: '镜像管理',
                            submodule_name: '私有镜像',
                            latest_version_no: 1,
                        },
                    ],
                    missing_sections: [],
                    preconditions: docWithText('无'),
                    description: docWithText('删除条目'),
                    constraints: docWithText('无'),
                    pending_items: [],
                    diagnostics: [],
                    status: 'pending',
                    published_req_id: null,
                    published_version_id: null,
                    readiness_state: 'conflict',
                    default_selected: false,
                    blocking_reasons: ['模块路径缺失且存在多条同名标准需求'],
                    updated_at: '2026-12-15T10:00:00Z',
                },
                {
                    id: 'c_published',
                    batch_id: 'b_127',
                    position: 4,
                    title: '已入库需求',
                    module_name: '开发环境',
                    submodule_name: '',
                    source_path: '3.5 已入库需求',
                    source_locator: { body_index: 5 },
                    mapping_mode: 'standard',
                    implementation_status: 'implemented',
                    target_req_id: null,
                    matched_requirement: null,
                    similar_matches: [],
                    missing_sections: [],
                    preconditions: docWithText('无'),
                    description: docWithText('已发布'),
                    constraints: docWithText('无'),
                    pending_items: [],
                    diagnostics: [],
                    status: 'published',
                    published_req_id: 'req_pub_1',
                    published_version_id: 'ver_pub_1',
                    published_req_code: 'AIC-001',
                    published_version_no: 1,
                    readiness_state: 'published',
                    default_selected: false,
                    blocking_reasons: [],
                    updated_at: '2026-12-15T10:00:00Z',
                },
            ];
            return {
                id: 'b_127',
                product_line_id: 'ai_compute',
                filename: 'v127-spec.docx',
                sha256: 'abc',
                bytes: 2048,
                parser_version: '2',
                state: 'succeeded',
                attempts: 1,
                error_code: null,
                error_message: null,
                created_by: 'admin',
                created_at: '2026-12-15T10:00:00Z',
                updated_at: '2026-12-15T10:00:00Z',
                candidate_count: cands.length,
                published_count: 1,
                outline: [],
                diagnostics: [],
                candidates: cands,
                existing_requirements: [],
            };
        }

        it('enforces #36 disabled abnormal checkboxes, #37 cross-module similar_matches, and #39 missing_sections with live save update', async () => {
            let batchState = buildV127Batch();
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [batchState];
                    if (path === '/prd/import-rules') return [];
                    if (path === '/prd/imports/b_127') return batchState;
                    return [];
                },
                send: (path, method, data) => {
                    if (path === '/prd/imports/b_127/candidates/c_pending_missing' && method === 'PUT') {
                        const body = data as { pending_items?: string[] };
                        // Simulate server recalculating missing_sections to empty while keeping manual pending_items
                        batchState = {
                            ...batchState,
                            candidates: (batchState.candidates || []).map((c) =>
                                c.id === 'c_pending_missing'
                                    ? {
                                          ...c,
                                          missing_sections: [],
                                          pending_items: body.pending_items || c.pending_items,
                                          updated_at: '2026-12-15T10:05:00Z',
                                      }
                                    : c,
                            ),
                        };
                        return batchState.candidates!.find((c) => c.id === 'c_pending_missing');
                    }
                    if (path === '/prd/imports/b_127/candidates/c_blocked' && method === 'PUT') {
                        // Simulate repairing blocked candidate -> becomes ready
                        batchState = {
                            ...batchState,
                            candidates: (batchState.candidates || []).map((c) =>
                                c.id === 'c_blocked'
                                    ? {
                                          ...c,
                                          description: docWithText('已补齐的正文内容'),
                                          missing_sections: [],
                                          readiness_state: 'ready',
                                          blocking_reasons: [],
                                          updated_at: '2026-12-15T10:06:00Z',
                                      }
                                    : c,
                            ),
                        };
                        return batchState.candidates!.find((c) => c.id === 'c_blocked');
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai_compute" />
                    </DialogProvider>,
                );
            });
            await flush();

            // #36: conflict, blocked, published checkboxes are disabled; ready and ready_with_pending are enabled & checked
            const readyRow = container.querySelector('[data-testid="candidate-row-c_ready"]') as HTMLElement;
            const pendingRow = container.querySelector('[data-testid="candidate-row-c_pending_missing"]') as HTMLElement;
            const blockedRow = container.querySelector('[data-testid="candidate-row-c_blocked"]') as HTMLElement;
            const conflictRow = container.querySelector('[data-testid="candidate-row-c_multi_conflict"]') as HTMLElement;
            const publishedRow = container.querySelector('[data-testid="candidate-row-c_published"]') as HTMLElement;

            const readyCb = readyRow.querySelector('input[type="checkbox"]') as HTMLInputElement;
            const pendingCb = pendingRow.querySelector('input[type="checkbox"]') as HTMLInputElement;
            const blockedCb = blockedRow.querySelector('input[type="checkbox"]') as HTMLInputElement;
            const conflictCb = conflictRow.querySelector('input[type="checkbox"]') as HTMLInputElement;
            const publishedCb = publishedRow.querySelector('input[type="checkbox"]') as HTMLInputElement;

            expect(readyCb.disabled).toBe(false);
            expect(readyCb.checked).toBe(true);
            expect(pendingCb.disabled).toBe(false);
            expect(pendingCb.checked).toBe(true);
            expect(blockedCb.disabled).toBe(true);
            expect(blockedCb.checked).toBe(false);
            expect(conflictCb.disabled).toBe(true);
            expect(conflictCb.checked).toBe(false);
            expect(publishedCb.disabled).toBe(true);
            expect(publishedCb.checked).toBe(false);

            // #37: cross-module same-title row displays path, req_code, version and allows direct creation
            const similarHint = container.querySelector('[data-testid="candidate-similar-c_pending_missing"]') as HTMLElement;
            expect(similarHint.textContent).toContain('跨模块同名（可直接作为新需求入库）');
            expect(similarHint.textContent).toContain('AIC-010');
            expect(similarHint.textContent).toContain('开发环境 / 实例管理');
            expect(similarHint.textContent).toContain('v2');

            // #37: missing-module multi-match conflict row displays both matches and prompt
            const conflictSimilar = container.querySelector('[data-testid="candidate-similar-c_multi_conflict"]') as HTMLElement;
            expect(conflictSimilar.textContent).toContain('模块路径缺失');
            expect(conflictSimilar.textContent).toContain('AIC-010');
            expect(conflictSimilar.textContent).toContain('AIC-021');
            expect(conflictSimilar.textContent).toContain('镜像管理 / 私有镜像');

            // #39: missing_sections badges in rows (amber for preconditions/constraints, red for description)
            expect(container.querySelector('[data-testid="candidate-missing-c_pending_missing-preconditions"]')?.textContent).toContain('缺少：前提条件');
            expect(container.querySelector('[data-testid="candidate-missing-c_pending_missing-constraints"]')?.textContent).toContain('缺少：约束及异常管理');
            expect(container.querySelector('[data-testid="candidate-missing-c_blocked-description"]')?.textContent).toContain('缺少：需求说明');

            // Open drawer for c_pending_missing -> verify drawer shows missing sections & similar_matches -> save -> missing badges clear while pending_items preserved
            const editPendingBtn = pendingRow.querySelector('button[aria-label="编辑 删除"]') as HTMLButtonElement;
            await act(async () => {
                editPendingBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-drawer-missing-sections"]')?.textContent).toContain('缺少：前提条件');
            expect(container.querySelector('[data-testid="prd-drawer-similar-matches"]')?.textContent).toContain('开发环境 / 实例管理');

            const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('保存修改'),
            ) as HTMLButtonElement;
            await act(async () => {
                saveBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/imports/b_127/candidates/c_pending_missing',
                'PUT',
                expect.objectContaining({
                    pending_items: ['人工待确认：是否支持批量删除'],
                }),
            );
            expect(container.querySelector('[data-testid="candidate-missing-c_pending_missing-preconditions"]')).toBeNull();
            expect(pendingRow.textContent).toContain('待确认 1 项');

            // #36: Edit blocked row -> save repair -> checkbox becomes enabled and checkable
            const editBlockedBtn = blockedRow.querySelector('button[aria-label="编辑 正文碎片"]') as HTMLButtonElement;
            await act(async () => {
                editBlockedBtn.click();
            });
            const saveBlockedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('保存修改'),
            ) as HTMLButtonElement;
            await act(async () => {
                saveBlockedBtn.click();
            });
            await flush();

            const repairedCb = container.querySelector('[data-testid="candidate-row-c_blocked"] input[type="checkbox"]') as HTMLInputElement;
            expect(repairedCb.disabled).toBe(false);
            await act(async () => {
                repairedCb.click();
            });
            expect(repairedCb.checked).toBe(true);
        });

        it('isolates merge mode selection from import selection, allows selecting blocked fragments, and preserves unrelated selectedIds (#35)', async () => {
            let batchState = buildV127Batch();
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [batchState];
                    if (path === '/prd/import-rules') return [];
                    if (path === '/prd/imports/b_127') return batchState;
                    return [];
                },
                send: (path, method, data) => {
                    if (path === '/prd/imports/b_127/candidates/merge' && method === 'POST') {
                        const body = data as { candidate_ids: string[]; merged_title?: string };
                        const primary = (batchState.candidates || []).find((c) => c.id === body.candidate_ids[0])!;
                        const merged: PrdImportCandidate = {
                            ...primary,
                            title: body.merged_title || primary.title,
                            updated_at: '2026-12-15T10:10:00Z',
                        };
                        const removed = new Set(body.candidate_ids.slice(1));
                        batchState = {
                            ...batchState,
                            candidates: (batchState.candidates || [])
                                .filter((c) => !removed.has(c.id))
                                .map((c) => (c.id === merged.id ? merged : c)),
                        };
                        return merged;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai_compute" />
                    </DialogProvider>,
                );
            });
            await flush();

            // Initially in import mode: c_ready and c_pending_missing are checked; c_blocked is disabled
            const publishBtn = container.querySelector('[data-testid="prd-import-publish-btn"]') as HTMLButtonElement;
            expect(publishBtn.disabled).toBe(false);

            // Enter merge mode -> starts empty, publish paused, blocked row becomes checkable
            const enterMergeBtn = container.querySelector('[data-testid="prd-import-enter-merge-btn"]') as HTMLButtonElement;
            await act(async () => {
                enterMergeBtn.click();
            });

            expect(container.querySelector('[data-testid="prd-import-merge-mode-bar"]')).not.toBeNull();
            expect(publishBtn.disabled).toBe(true);

            const readyCbInMerge = container.querySelector('[data-testid="candidate-row-c_ready"] input[type="checkbox"]') as HTMLInputElement;
            const pendingCbInMerge = container.querySelector('[data-testid="candidate-row-c_pending_missing"] input[type="checkbox"]') as HTMLInputElement;
            const blockedCbInMerge = container.querySelector('[data-testid="candidate-row-c_blocked"] input[type="checkbox"]') as HTMLInputElement;
            const publishedCbInMerge = container.querySelector('[data-testid="candidate-row-c_published"] input[type="checkbox"]') as HTMLInputElement;

            // Starts completely empty
            expect(readyCbInMerge.checked).toBe(false);
            expect(pendingCbInMerge.checked).toBe(false);
            expect(blockedCbInMerge.checked).toBe(false);
            expect(blockedCbInMerge.disabled).toBe(false);
            expect(publishedCbInMerge.disabled).toBe(true);

            // Exit merge mode without merging -> original import selection (c_ready, c_pending_missing) is restored
            const exitMergeBtn = container.querySelector('[data-testid="prd-import-exit-merge-btn"]') as HTMLButtonElement;
            await act(async () => {
                exitMergeBtn.click();
            });
            expect((container.querySelector('[data-testid="candidate-row-c_ready"] input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
            expect((container.querySelector('[data-testid="candidate-row-c_pending_missing"] input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
            expect((container.querySelector('[data-testid="candidate-row-c_blocked"] input[type="checkbox"]') as HTMLInputElement).disabled).toBe(true);
            expect(publishBtn.disabled).toBe(false);

            // Re-enter merge mode -> select c_ready + c_blocked (2 items, leaving c_pending_missing out of merge)
            await act(async () => {
                (container.querySelector('[data-testid="prd-import-enter-merge-btn"]') as HTMLButtonElement).click();
            });
            await act(async () => {
                (container.querySelector('[data-testid="candidate-row-c_ready"] input[type="checkbox"]') as HTMLInputElement).click();
                (container.querySelector('[data-testid="candidate-row-c_blocked"] input[type="checkbox"]') as HTMLInputElement).click();
            });

            const mergeTriggerBtn = container.querySelector('[data-testid="prd-import-merge-btn"]') as HTMLButtonElement;
            expect(mergeTriggerBtn.textContent).toContain('合并所选 (2)');
            await act(async () => {
                mergeTriggerBtn.click();
            });

            // Confirmation modal lists ONLY the 2 merge-selected candidates (not c_pending_missing)
            const mergeModal = container.querySelector('[data-testid="prd-import-merge-modal"]') as HTMLElement;
            expect(mergeModal).not.toBeNull();
            expect(mergeModal.textContent).toContain('创建开发环境');
            expect(mergeModal.textContent).toContain('正文碎片');
            expect(mergeModal.textContent).not.toContain('删除');

            const confirmMergeBtn = Array.from(mergeModal.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认合并'),
            ) as HTMLButtonElement;
            await act(async () => {
                confirmMergeBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/imports/b_127/candidates/merge', 'POST', {
                candidate_ids: ['c_ready', 'c_blocked'],
                merged_title: '创建开发环境',
            });
            // Exits merge mode, keeps c_pending_missing checked in import selection, removes c_blocked, prompts review
            expect(container.querySelector('[data-testid="prd-import-merge-mode-bar"]')).toBeNull();
            expect(container.querySelector('[data-testid="candidate-row-c_blocked"]')).toBeNull();
            expect((container.querySelector('[data-testid="candidate-row-c_pending_missing"] input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
            expect(container.textContent).toContain('请复核合并后的主候选');
        });
    });
});
