// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import PrdImportReview from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import type {
    PrdImportBatch,
    PrdImportCandidate,
    PrdProductLine,
    PrdRequirementDetail,
    PrdRequirementVersion,
    RichDoc,
} from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({
        value,
        label,
        editable,
    }: {
        value?: RichDoc;
        label?: string;
        editable?: boolean;
    }) => (
        <div
            data-testid={`mock-rich-${label || 'editor'}`}
            data-editable={editable ? 'true' : 'false'}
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
    });
}

function docWithText(text: string): RichDoc {
    if (!text) return { type: 'doc', content: [{ type: 'paragraph' }] };
    return {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    };
}

const PRODUCT_LINES: PrdProductLine[] = [
    { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 2 },
];

function makeCandidate(overrides: Partial<PrdImportCandidate> & { id: string; title: string }): PrdImportCandidate {
    return {
        batch_id: 'b_v123',
        position: 0,
        module_name: '开发环境',
        submodule_name: '实例管理',
        source_path: `3.1 ${overrides.title}`,
        source_locator: { body_index: 5 },
        mapping_mode: 'heading',
        implementation_status: 'implemented',
        target_req_id: null,
        matched_requirement: null,
        preconditions: docWithText('已登录智算平台'),
        description: docWithText('支持一键创建开发环境'),
        constraints: docWithText('单用户上限 5 个实例'),
        pending_items: [],
        diagnostics: [],
        status: 'pending',
        published_req_id: null,
        published_version_id: null,
        updated_at: '2026-12-11T00:00:00Z',
        ...overrides,
    };
}

function makeFiveStateBatch(): PrdImportBatch {
    return {
        id: 'b_v123',
        product_line_id: 'ai',
        filename: '智算V123规格.docx',
        sha256: 'sha123',
        bytes: 4096,
        parser_version: 'v1.2.3',
        state: 'succeeded',
        attempts: 1,
        error_code: null,
        error_message: null,
        created_by: 'admin',
        created_at: '2026-12-11T00:00:00Z',
        updated_at: '2026-12-11T00:00:00Z',
        rule_template_id: 'pir_default',
        rule_template_name: '默认规则',
        candidate_count: 5,
        published_count: 1,
        diagnostics: [],
        outline: [
            { index: 0, level: 2, title: '创建开发环境', raw_title: '3.1 创建开发环境', path: '3.1 创建开发环境', locator: { body_index: 5 }, block_count: 3, preview: '原文摘要：支持选择 GPU 镜像并创建实例' },
            { index: 1, level: 2, title: '镜像拉取策略', raw_title: '3.2 镜像拉取策略', path: '3.2 镜像拉取策略', locator: { body_index: 12 }, block_count: 2, preview: '原文摘要：配置拉取重试与超时' },
            { index: 2, level: 2, title: 'SSH 远程接入', raw_title: '3.3 SSH 远程接入', path: '3.3 SSH 远程接入', locator: { body_index: 20 }, block_count: 2, preview: '原文摘要：提供 SSH 端口转发' },
            { index: 3, level: 2, title: '空白异常条目', raw_title: '3.4 空白异常条目', path: '3.4 空白异常条目', locator: { body_index: 28 }, block_count: 0, preview: '' },
            { index: 4, level: 2, title: '历史已发布项', raw_title: '3.5 历史已发布项', path: '3.5 历史已发布项', locator: { body_index: 35 }, block_count: 2, preview: '原文摘要：已入库' },
        ],
        candidates: [
            makeCandidate({
                id: 'c_ready',
                position: 0,
                title: '创建开发环境',
                source_path: '3.1 创建开发环境',
                source_locator: { body_index: 5 },
                readiness_state: 'ready',
                default_selected: true,
                blocking_reasons: [],
            }),
            makeCandidate({
                id: 'c_pending',
                position: 1,
                title: '镜像拉取策略',
                source_path: '3.2 镜像拉取策略',
                source_locator: { body_index: 12 },
                implementation_status: 'pending_confirmation',
                pending_items: ['待确认最大重试次数'],
                readiness_state: 'ready_with_pending',
                default_selected: true,
                blocking_reasons: [],
            }),
            makeCandidate({
                id: 'c_conflict',
                position: 2,
                title: 'SSH 远程接入',
                source_path: '3.3 SSH 远程接入',
                source_locator: { body_index: 20 },
                matched_requirement: {
                    id: 'req_ssh',
                    req_code: 'AI-009',
                    title: 'SSH 远程接入',
                    module_name: '开发环境',
                    submodule_name: '实例管理',
                    latest_version_no: 2,
                    edit_status: 'published',
                },
                readiness_state: 'conflict',
                default_selected: false,
                blocking_reasons: [],
            }),
            makeCandidate({
                id: 'c_blocked',
                position: 3,
                title: '空白异常条目',
                source_path: '3.4 空白异常条目',
                source_locator: { body_index: 28 },
                description: docWithText(''),
                readiness_state: 'blocked',
                default_selected: false,
                blocking_reasons: ['关键正文（需求说明）缺失，请补齐后再发布'],
            }),
            makeCandidate({
                id: 'c_published',
                position: 4,
                title: '历史已发布项',
                source_path: '3.5 历史已发布项',
                source_locator: { body_index: 35 },
                status: 'published',
                published_req_id: 'req_001',
                published_version_id: 'ver_001',
                published_req_code: 'AI-001',
                published_version_no: 1,
                readiness_state: 'published',
                default_selected: false,
                blocking_reasons: [],
            }),
        ],
        existing_requirements: [
            {
                id: 'req_ssh',
                req_code: 'AI-009',
                title: 'SSH 远程接入',
                module_name: '开发环境',
                submodule_name: '实例管理',
                latest_version_no: 2,
                edit_status: 'published',
            },
        ],
    };
}

function makeVersion(overrides: Partial<PrdRequirementVersion> & { id: string; version_no: number; status: 'draft' | 'published' }): PrdRequirementVersion {
    return {
        requirement_id: 'req_1',
        title: '提交训练任务',
        module_name: '训练管理',
        submodule_name: '任务提交',
        preconditions: docWithText('已配置数据集'),
        description: docWithText('支持单机多卡与多机分布式训练'),
        constraints: docWithText('单任务最多 64 卡'),
        applicable_versions: ['V1.2'],
        dependencies: [],
        pending_items: [],
        implementation_status: 'implemented',
        source_batch_id: null,
        source_filename: '智算需求.docx',
        source_path: '4.1 提交训练任务',
        source_locator: {},
        published_by: overrides.status === 'published' ? 'admin' : null,
        published_at: overrides.status === 'published' ? '2026-12-10T00:00:00Z' : null,
        created_by: 'admin',
        created_at: '2026-12-10T00:00:00Z',
        updated_at: '2026-12-10T00:00:00Z',
        ...overrides,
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

describe('V1.2.3 PRD Workflow Simplification (FE-1 ~ FE-4)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    describe('FE-1: ApiError details preservation and V1.2.3 Chinese error mappings', () => {
        it('preserves structured details on ApiError and maps V1.2.3 error codes to Chinese messages', async () => {
            const err1 = new ApiError('PRD_IMPORT_VALIDATION_FAILED', 422, 'raw', {
                issues: [{ candidate_id: 'c_blocked', message: '缺少需求说明' }],
            });
            expect(err1.message).toContain('阻断');
            expect(err1.details).toEqual({
                issues: [{ candidate_id: 'c_blocked', message: '缺少需求说明' }],
            });

            expect(new ApiError('PRD_IMPORT_CONFLICT', 409, 'raw').message).toContain('重名冲突');
            expect(new ApiError('PRD_IMPORT_TARGET_CHANGED', 409, 'raw').message).toContain('版本变更');
            expect(new ApiError('PRD_VERSION_CONFLICT', 409, 'raw').message).toContain('完整保留');

            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        error: {
                            code: 'PRD_IMPORT_TARGET_CHANGED',
                            message: 'target version changed',
                            details: {
                                issues: [{ candidate_id: 'c_conflict', expected_version_no: 2, actual_version_no: 3 }],
                            },
                        },
                    }),
                    { status: 409, headers: { 'Content-Type': 'application/json' } },
                ),
            );
            const api = new Api();
            await expect(api.send('/prd/imports/b1/publish', 'POST', {})).rejects.toMatchObject({
                code: 'PRD_IMPORT_TARGET_CHANGED',
                status: 409,
                details: {
                    issues: [{ candidate_id: 'c_conflict', expected_version_no: 2, actual_version_no: 3 }],
                },
            });
            fetchSpy.mockRestore();
        });
    });

    describe('FE-2: PrdImportReview default selection, live counts, drawer simplification & 409/idempotency', () => {
        it('auto-selects ready & ready_with_pending, leaves conflict/blocked/published unchecked, shows live counts, and removes old draft/status controls', async () => {
            const batch = makeFiveStateBatch();
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [batch];
                    if (path === '/prd/imports/b_v123') return batch;
                    if (path === '/prd/import-rules') return [];
                    throw new Error(`Unexpected GET ${path}`);
                },
            });

            await act(async () => {
                root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
            });
            await flush();
            await flush();

            const cb = (title: string) =>
                container.querySelector(`input[aria-label="选择候选 ${title}"]`) as HTMLInputElement;

            // Default selection for 5 states
            expect(cb('创建开发环境').checked).toBe(true);
            expect(cb('镜像拉取策略').checked).toBe(true);
            expect(cb('SSH 远程接入').checked).toBe(false);
            expect(cb('空白异常条目').checked).toBe(false);
            expect(cb('历史已发布项').checked).toBe(false);
            expect(cb('历史已发布项').disabled).toBe(true);

            // Published badge displays standard code & version
            const pubRow = container.querySelector('[data-testid="candidate-row-c_published"]') as HTMLElement;
            expect(pubRow.textContent).toContain('AI-001 v1');

            // Blocked row displays blocking reason & source path
            const blockedRow = container.querySelector('[data-testid="candidate-row-c_blocked"]') as HTMLElement;
            expect(blockedRow.textContent).toContain('关键正文（需求说明）缺失');
            expect(blockedRow.textContent).toContain('3.4 空白异常条目');

            // Primary action unified & old "存为标准草稿" removed
            expect(container.querySelector('[data-testid="prd-import-publish-btn"]')?.textContent).toContain('确认导入并发布');
            expect(container.textContent).not.toContain('存为标准草稿');

            // Live summary count: 2 ready selected (create), 0 update, 2 unpublished unchecked (skip)
            const summaryEl = () => container.querySelector('[data-testid="prd-import-summary-count"]')?.textContent || '';
            expect(summaryEl()).toBe('新建 2 · 更新 0 · 跳过 2');

            // Uncheck c_pending -> 新建 1 · 更新 0 · 跳过 3
            await act(async () => {
                cb('镜像拉取策略').click();
            });
            expect(summaryEl()).toBe('新建 1 · 更新 0 · 跳过 3');

            // Open drawer on non-conflict item (c_ready):
            // 1) shows 原文对照信息
            // 2) hides 入库去向
            // 3) removes 审核状态 select
            const editReadyBtn = container.querySelector('button[aria-label="编辑 创建开发环境"]') as HTMLButtonElement;
            await act(async () => {
                editReadyBtn.click();
            });
            await flush();

            const drawer = () => container.querySelector('[data-testid="prd-import-edit-drawer"]') as HTMLElement;
            expect(drawer().querySelector('[data-testid="prd-drawer-source-ref"]')?.textContent).toContain('3.1 创建开发环境');
            expect(drawer().querySelector('[data-testid="prd-drawer-source-ref"]')?.textContent).toContain('原文摘要：支持选择 GPU 镜像并创建实例');
            expect(drawer().querySelector('[data-testid="prd-drawer-target-box"]')).toBeNull();
            expect(drawer().textContent).not.toContain('审核状态');

            // Close drawer -> preserves manual checkbox selection (c_pending stays unchecked, c_ready stays checked)
            const closeBtn = drawer().querySelector('button[aria-label="关闭编辑抽屉"]') as HTMLButtonElement;
            await act(async () => {
                closeBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-import-edit-drawer"]')).toBeNull();
            expect(cb('创建开发环境').checked).toBe(true);
            expect(cb('镜像拉取策略').checked).toBe(false);

            // Open drawer on conflict item (c_conflict) -> shows 入库去向 with recommended update action
            const editConflictBtn = container.querySelector('button[aria-label="编辑 SSH 远程接入"]') as HTMLButtonElement;
            await act(async () => {
                editConflictBtn.click();
            });
            await flush();
            const targetBox = drawer().querySelector('[data-testid="prd-drawer-target-box"]') as HTMLElement;
            expect(targetBox).not.toBeNull();
            expect(targetBox.textContent).toContain('推荐：更新为新版本（AI-009 v2）');
            expect(targetBox.textContent).toContain('子功能名称');
            expect(drawer().textContent).not.toContain('审核状态');

            // Open drawer on blocked item -> shows blocked alert with reason & source path
            const editBlockedBtn = container.querySelector('button[aria-label="编辑 空白异常条目"]') as HTMLButtonElement;
            await act(async () => {
                editBlockedBtn.click();
            });
            await flush();
            const blockedAlert = drawer().querySelector('[data-testid="prd-drawer-blocked-alert"]') as HTMLElement;
            expect(blockedAlert).not.toBeNull();
            expect(blockedAlert.textContent).toContain('关键正文（需求说明）缺失');
            expect(blockedAlert.textContent).toContain('3.4 空白异常条目');
        });

        it('sends idempotency_key and expected_targets, preserves selection and highlights affected candidate on 409, and reuses idempotency_key on retry', async () => {
            const batch = makeFiveStateBatch();
            // Mark c_conflict as confirmed update target so we test expected_targets with target_req_id & expected_version_no
            batch.candidates![2] = {
                ...batch.candidates![2],
                target_req_id: 'req_ssh',
                readiness_state: 'ready',
                default_selected: true,
            };

            const scrollSpy = vi.fn();
            Element.prototype.scrollIntoView = scrollSpy;

            let attempt = 0;
            const sentPayloads: Array<Record<string, unknown>> = [];
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [batch];
                    if (path === '/prd/imports/b_v123') return batch;
                    if (path === '/prd/import-rules') return [];
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/imports/b_v123/publish' && method === 'POST') {
                        attempt += 1;
                        sentPayloads.push(data as Record<string, unknown>);
                        if (attempt === 1) {
                            throw new ApiError('PRD_IMPORT_TARGET_CHANGED', 409, 'target changed', {
                                issues: [
                                    {
                                        candidate_id: 'c_conflict',
                                        message: '目标标准需求 AI-009 已更新至 v3，请重新确认',
                                    },
                                ],
                            });
                        }
                        return {
                            batch_id: 'b_v123',
                            idempotent_replay: false,
                            published: [{ candidate_id: 'c_ready' }, { candidate_id: 'c_pending' }, { candidate_id: 'c_conflict' }],
                        };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
            });
            await flush();
            await flush();

            // Summary should show 新建 2 · 更新 1 · 跳过 1
            expect(container.querySelector('[data-testid="prd-import-summary-count"]')?.textContent).toBe(
                '新建 2 · 更新 1 · 跳过 1',
            );

            const publishBtn = container.querySelector('[data-testid="prd-import-publish-btn"]') as HTMLButtonElement;
            await act(async () => {
                publishBtn.click();
            });
            await flush();

            // First attempt sent idempotency_key + expected_targets
            expect(sentPayloads).toHaveLength(1);
            const firstKey = sentPayloads[0].idempotency_key as string;
            expect(typeof firstKey).toBe('string');
            expect(firstKey.length).toBeGreaterThan(5);
            expect(firstKey.length).toBeLessThanOrEqual(64);
            expect(sentPayloads[0].expected_targets).toEqual({
                c_ready: { target_req_id: null, expected_version_no: null },
                c_pending: { target_req_id: null, expected_version_no: null },
                c_conflict: { target_req_id: 'req_ssh', expected_version_no: 2 },
            });

            // On 409: selection is preserved & affected row c_conflict is highlighted & scrolled into view
            const cb = (title: string) =>
                container.querySelector(`input[aria-label="选择候选 ${title}"]`) as HTMLInputElement;
            expect(cb('创建开发环境').checked).toBe(true);
            expect(cb('镜像拉取策略').checked).toBe(true);
            expect(cb('SSH 远程接入').checked).toBe(true);
            const conflictRow = container.querySelector('[data-testid="candidate-row-c_conflict"]') as HTMLElement;
            expect(conflictRow.getAttribute('data-issue')).toBe('true');
            expect(conflictRow.textContent).toContain('目标标准需求 AI-009 已更新至 v3');
            expect(scrollSpy).toHaveBeenCalled();

            // Retry without changing selection -> reuses the exact same idempotency_key
            await act(async () => {
                publishBtn.click();
            });
            await flush();
            await flush();
            expect(sentPayloads).toHaveLength(2);
            expect(sentPayloads[1].idempotency_key).toBe(firstKey);
            expect(container.textContent).toContain('已确认导入并发布 3 条标准需求');
        });
    });

    describe('FE-3: PrdLibrary edit convergence, draft auto-restore, save-and-publish & 409 conflict preservation', () => {
        it('auto-restores saved draft on Edit, supports 暂存草稿 and 保存并发布新版（v2）, and keeps historical v1 read-only', async () => {
            const v1 = makeVersion({ id: 'ver_1', version_no: 1, status: 'published', title: '提交训练任务' });
            const draftV2 = makeVersion({
                id: 'ver_draft',
                version_no: 2,
                status: 'draft',
                title: '提交训练任务（暂存草稿）',
            });
            const v2Published = makeVersion({
                id: 'ver_2',
                version_no: 2,
                status: 'published',
                title: '提交训练任务（v2正式版）',
            });

            let currentDetail: PrdRequirementDetail = {
                id: 'req_1',
                req_code: 'AI-001',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '训练管理',
                submodule_name: '任务提交',
                title: '提交训练任务',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_1',
                latest_version_no: 1,
                draft_count: 1,
                pending_items: [],
                dependencies: [],
                applicable_versions: ['V1.2'],
                updated_at: '2026-12-10T00:00:00Z',
                versions: [draftV2, v1],
            };

            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path === '/prd/requirements/req_1') return currentDetail;
                    if (path.startsWith('/prd/requirements')) return [currentDetail];
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/requirements/req_1/draft' && method === 'PUT') {
                        const payload = data as Record<string, unknown>;
                        currentDetail = {
                            ...currentDetail,
                            versions: [
                                { ...draftV2, title: String(payload.title || draftV2.title) },
                                v1,
                            ],
                        };
                        return { draft: currentDetail.versions[0], requirement: currentDetail };
                    }
                    if (path === '/prd/requirements/req_1/save-and-publish' && method === 'POST') {
                        const payload = data as Record<string, unknown>;
                        currentDetail = {
                            ...currentDetail,
                            title: String(payload.title || v2Published.title),
                            latest_version_id: 'ver_2',
                            latest_version_no: 2,
                            draft_count: 0,
                            versions: [
                                { ...v2Published, title: String(payload.title || v2Published.title) },
                                v1,
                            ],
                        };
                        return currentDetail;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <PrdLibrary
                        api={api}
                        actor={{ id: 'u1', username: 'editor', role: 'editor', display_name: 'Editor' } as never}
                    />,
                );
            });
            await flush();

            // Open requirement -> defaults to published v1 in read-only mode, shows 有暂存草稿 + single 编辑 button
            const row = container.querySelector('.prd-row') as HTMLElement;
            await act(async () => {
                row.click();
            });
            await flush();

            const titleInput = () => container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            expect(titleInput().value).toBe('提交训练任务');
            expect(titleInput().disabled).toBe(true);
            expect(container.textContent).toContain('有暂存草稿');
            expect(container.textContent).not.toContain('新建草稿版本');

            // Click 编辑 -> auto-loads draft content, shows 保存并发布新版（v2） and 暂存草稿
            const findBtn = (text: string) =>
                Array.from(container.querySelectorAll('button')).find((b) =>
                    b.textContent?.includes(text),
                ) as HTMLButtonElement;

            await act(async () => {
                findBtn('编辑').click();
            });
            await flush();

            expect(titleInput().disabled).toBe(false);
            expect(titleInput().value).toBe('提交训练任务（暂存草稿）');
            expect(findBtn('保存并发布新版（v2）')).toBeDefined();
            expect(findBtn('暂存草稿')).toBeDefined();
            expect(findBtn('AI 补写')).toBeDefined();

            // Edit title and click 暂存草稿 -> PUT /prd/requirements/req_1/draft
            await act(async () => {
                setNativeValue(titleInput(), '提交训练任务（暂存第2次）');
            });
            await act(async () => {
                findBtn('暂存草稿').click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/requirements/req_1/draft',
                'PUT',
                expect.objectContaining({
                    expected_latest_version_no: 1,
                    draft_version_id: 'ver_draft',
                    title: '提交训练任务（暂存第2次）',
                }),
            );

            // Click 保存并发布新版（v2） -> POST /prd/requirements/req_1/save-and-publish
            await act(async () => {
                setNativeValue(titleInput(), '提交训练任务（v2正式版）');
            });
            await act(async () => {
                findBtn('保存并发布新版（v2）').click();
            });
            await flush();
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/requirements/req_1/save-and-publish',
                'POST',
                expect.objectContaining({
                    expected_latest_version_no: 1,
                    title: '提交训练任务（v2正式版）',
                }),
            );

            // After publish: exits edit mode, shows v2 in read-only mode
            expect(titleInput().disabled).toBe(true);
            expect(titleInput().value).toBe('提交训练任务（v2正式版）');

            // Switch to historical v1 -> strictly read-only
            const verSelect = container.querySelector('select[aria-label="切换版本"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(verSelect, 'ver_1');
            });
            await flush();
            expect(titleInput().disabled).toBe(true);
            expect(titleInput().value).toBe('提交训练任务');
        });

        it.each([
            ['保存并发布新版（v2）', 'save-and-publish', 'POST'],
            ['暂存草稿', 'draft', 'PUT'],
        ])('preserves edits and shows the latest version on conflict when using %s', async (button, endpoint, verb) => {
            const v1 = makeVersion({ id: 'ver_1', version_no: 1, status: 'published', title: '创建推理服务' });
            const v2Remote = makeVersion({
                id: 'ver_2',
                version_no: 2,
                status: 'published',
                title: '创建推理服务（他人已发布v2）',
                published_by: 'alice',
            });

            const initialDetail: PrdRequirementDetail = {
                id: 'req_1',
                req_code: 'AI-002',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '推理服务',
                submodule_name: '',
                title: '创建推理服务',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'ver_1',
                latest_version_no: 1,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-10T00:00:00Z',
                versions: [v1],
            };
            const updatedRemoteDetail: PrdRequirementDetail = {
                ...initialDetail,
                title: v2Remote.title,
                latest_version_id: 'ver_2',
                latest_version_no: 2,
                versions: [v2Remote, v1],
            };

            let detailFetchCount = 0;
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path === '/prd/requirements/req_1') {
                        detailFetchCount += 1;
                        return detailFetchCount === 1 ? initialDetail : updatedRemoteDetail;
                    }
                    if (path.startsWith('/prd/requirements')) return [initialDetail];
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === `/prd/requirements/req_1/${endpoint}` && method === verb) {
                        throw new ApiError('PRD_VERSION_CONFLICT', 409, 'version conflict', {
                            latest_version_no: 2,
                            latest_version_id: 'ver_2',
                            published_by: 'alice',
                            published_at: '2026-12-11T08:00:00Z',
                        });
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <PrdLibrary
                        api={api}
                        actor={{ id: 'u1', username: 'editor', role: 'editor', display_name: 'Editor' } as never}
                    />,
                );
            });
            await flush();

            await act(async () => {
                (container.querySelector('.prd-row') as HTMLElement).click();
            });
            await flush();

            // No saved draft badge
            expect(container.querySelector('[data-testid="prd-has-draft-badge"]')).toBeNull();

            const findBtn = (text: string) =>
                Array.from(container.querySelectorAll('button')).find((b) =>
                    b.textContent?.includes(text),
                ) as HTMLButtonElement;

            await act(async () => {
                findBtn('编辑').click();
            });
            await flush();

            const titleInput = () => container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            const pendingInput = () => container.querySelector('textarea[aria-label="待确认事项（每行一条）"]') as HTMLTextAreaElement;

            // User edits form fields
            await act(async () => {
                setNativeValue(titleInput(), '创建推理服务（我的本地未保存修改）');
                setNativeValue(pendingInput(), '确认自动扩缩容阈值');
            });

            await act(async () => {
                findBtn(button).click();
            });
            await flush();

            // Prominent conflict banner shown & ALL user inputs preserved!
            const banner = container.querySelector('[data-testid="prd-version-conflict-banner"]') as HTMLElement;
            expect(banner).not.toBeNull();
            expect(banner.textContent).toContain('版本冲突');
            expect(banner.textContent).toContain('v2');
            expect(banner.textContent).toContain('alice');
            expect(titleInput().value).toBe('创建推理服务（我的本地未保存修改）');
            expect(pendingInput().value).toBe('确认自动扩缩容阈值');

            // Click 查看最新已发布版本 -> opens read-only preview modal while keeping local form inputs untouched
            await act(async () => {
                findBtn('查看最新已发布版本').click();
            });
            await flush();

            const modal = container.querySelector('[data-testid="prd-latest-version-modal"]') as HTMLElement;
            expect(modal).not.toBeNull();
            expect(modal.textContent).toContain('以下为服务器当前最新已发布版本内容');
            const modalInputs = modal.querySelectorAll('input');
            expect((modalInputs[0] as HTMLInputElement).value).toBe('创建推理服务（他人已发布v2）');

            // Local form inputs remain completely intact
            expect(titleInput().value).toBe('创建推理服务（我的本地未保存修改）');
            expect(pendingInput().value).toBe('确认自动扩缩容阈值');
        });
    });
});
