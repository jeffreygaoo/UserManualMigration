// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdAiServicePicker, { PRD_AI_SELECTION_STORAGE_KEY } from './PrdAiServicePicker';
import PrdAiSplitModal, { validateSplitSegments } from './PrdAiSplitModal';
import PrdImportReview from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import PrdWorkspace from './PrdWorkspace';
import type {
    AiCompleteResponse,
    AiSplitApplyResponse,
    AiSplitPreviewResponse,
    PrdAiSelection,
    PrdAiServicesResponse,
    PrdImportBatch,
    PrdImportCandidate,
    PrdRequirementDetail,
    PrdWorkspaceData,
    RichDoc,
} from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({ value, label }: { value?: RichDoc; label?: string }) => (
        <div data-testid={`mock-rich-${label || 'editor'}`}>{JSON.stringify(value || {})}</div>
    ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function docWithText(text: string): RichDoc {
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
    if (setter) {
        setter.call(el, value);
    } else {
        el.value = value;
    }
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

const SAMPLE_SERVICES: PrdAiServicesResponse = {
    configured: true,
    services: [
        {
            id: 'aisvc_11111111111111111111111111111111',
            name: '企业内网模型',
            provider: 'openai_compatible',
            default_model: 'gpt-4o-mini',
            models: ['gpt-4o-mini', 'gpt-4o'],
        },
        {
            id: 'aisvc_22222222222222222222222222222222',
            name: '私有 DeepSeek',
            provider: 'deepseek',
            default_model: 'deepseek-chat',
            models: ['deepseek-chat', 'deepseek-reasoner'],
        },
    ],
};

function makeCandidate(id: string, blocksCount = 4): PrdImportCandidate {
    return {
        id,
        batch_id: 'pimp_00000000000000000000000000000001',
        position: 0,
        title: '图形化桌面管理',
        module_name: '超算门户',
        submodule_name: '桌面服务',
        source_path: '3.1 图形化桌面管理',
        source_locator: {},
        mapping_mode: 'heading',
        implementation_status: 'implemented',
        target_req_id: null,
        preconditions: docWithText('已登录平台'),
        description: {
            type: 'doc',
            content: Array.from({ length: blocksCount }, (_, i) => ({
                type: 'paragraph',
                content: [{ type: 'text', text: `第 ${i} 块正文内容` }],
            })),
        },
        constraints: docWithText(''),
        pending_items: ['已有待确认项'],
        diagnostics: [],
        status: 'pending',
        published_req_id: null,
        published_version_id: null,
        updated_at: '2026-12-11T00:00:00Z',
    };
}

function makeMockApi(handlers: {
    get?: (path: string) => Promise<unknown>;
    send?: (path: string, method: string, data: unknown) => Promise<unknown>;
}) {
    const getSpy = vi.fn(async (path: string) => {
        if (handlers.get) return handlers.get(path);
        if (path === '/prd/ai/services') return SAMPLE_SERVICES;
        throw new Error(`Unexpected GET ${path}`);
    });
    const sendSpy = vi.fn(async (path: string, method: string, data: unknown) => {
        if (handlers.send) return handlers.send(path, method, data);
        throw new Error(`Unexpected ${method} ${path}`);
    });
    const api = { get: getSpy, send: sendSpy } as unknown as Api;
    return { api, getSpy, sendSpy };
}

describe('PRD AI Split & Completion frontend', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        window.localStorage.clear();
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

    describe('PrdAiServicePicker', () => {
        it('loads services, remembers selection in localStorage, and restores saved choice', async () => {
            const { api, getSpy } = makeMockApi({});
            let latest: PrdAiSelection = { connection_id: '', model: '' };
            function PickerHarness() {
                const [sel, setSel] = useState<PrdAiSelection>({ connection_id: '', model: '' });
                return (
                    <PrdAiServicePicker
                        api={api}
                        value={sel}
                        onChange={(next) => {
                            latest = next;
                            setSel(next);
                        }}
                    />
                );
            }

            await act(async () => {
                root.render(<PickerHarness />);
            });
            await flush();

            expect(getSpy).toHaveBeenCalledWith('/prd/ai/services');
            expect(latest).toEqual({
                connection_id: 'aisvc_11111111111111111111111111111111',
                model: 'gpt-4o-mini',
            });
            expect(JSON.parse(window.localStorage.getItem(PRD_AI_SELECTION_STORAGE_KEY) || '{}')).toEqual(latest);

            // Switch service to second option
            const svcSelect = container.querySelector('select[aria-label="共享 AI 服务"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(svcSelect, 'aisvc_22222222222222222222222222222222');
            });

            expect(latest).toEqual({
                connection_id: 'aisvc_22222222222222222222222222222222',
                model: 'deepseek-chat',
            });
            expect(JSON.parse(window.localStorage.getItem(PRD_AI_SELECTION_STORAGE_KEY) || '{}')).toEqual(latest);

            // Re-mount fresh picker and verify it restores saved selection from localStorage
            await act(async () => {
                root.unmount();
            });
            root = createRoot(container);
            let restored: PrdAiSelection = { connection_id: '', model: '' };
            await act(async () => {
                root.render(
                    <PrdAiServicePicker
                        api={api}
                        value={restored}
                        onChange={(sel) => {
                            restored = sel;
                        }}
                    />,
                );
            });
            await flush();

            expect(restored).toEqual({
                connection_id: 'aisvc_22222222222222222222222222222222',
                model: 'deepseek-chat',
            });
        });

        it('shows clear guidance when no shared AI service is configured', async () => {
            const { api } = makeMockApi({
                get: async () => ({ configured: false, services: [] }),
            });
            const onChange = vi.fn();

            await act(async () => {
                root.render(
                    <PrdAiServicePicker api={api} value={{ connection_id: '', model: '' }} onChange={onChange} />,
                );
            });
            await flush();

            expect(container.textContent).toContain('暂无可用的共享 AI 服务');
            expect(container.textContent).toContain('AI 服务设置');
            expect(onChange).toHaveBeenCalledWith({ connection_id: '', model: '' });
        });
    });

    describe('validateSplitSegments & PrdAiSplitModal', () => {
        it('validates contiguous full coverage of [0, totalBlocks - 1]', () => {
            expect(
                validateSplitSegments(
                    [
                        { title: 'A', start_block: 0, end_block: 1 },
                        { title: 'B', start_block: 2, end_block: 3 },
                    ],
                    4,
                ),
            ).toBe('');
            expect(
                validateSplitSegments(
                    [
                        { title: 'A', start_block: 1, end_block: 2 },
                        { title: 'B', start_block: 3, end_block: 3 },
                    ],
                    4,
                ),
            ).toContain('必须从第 0 块开始');
            expect(
                validateSplitSegments(
                    [
                        { title: 'A', start_block: 0, end_block: 0 },
                        { title: 'B', start_block: 2, end_block: 3 },
                    ],
                    4,
                ),
            ).toContain('不连续或存在重叠');
            expect(
                validateSplitSegments(
                    [
                        { title: 'A', start_block: 0, end_block: 1 },
                        { title: 'B', start_block: 2, end_block: 2 },
                    ],
                    4,
                ),
            ).toContain('必须覆盖到最后一块 3');
        });

        it('previews split, validates edited ranges, and applies edited segments', async () => {
            const batchId = 'pimp_00000000000000000000000000000001';
            const cand = makeCandidate('pcnd_00000000000000000000000000000001', 4);
            const previewRes: AiSplitPreviewResponse = {
                generation_id: 'pai_00000000000000000000000000000001',
                candidate_id: cand.id,
                total_blocks: 4,
                blocks_sha256: '0123456789abcdef0123456789abcdef',
                segments: [
                    {
                        title: '创建图形化桌面',
                        module_name: '超算门户',
                        submodule_name: '桌面创建',
                        start_block: 0,
                        end_block: 1,
                        reason: '前两块描述桌面创建流程',
                        block_preview: [
                            { index: 0, type: 'paragraph', summary: '第 0 块正文内容' },
                            { index: 1, type: 'paragraph', summary: '第 1 块正文内容' },
                        ],
                    },
                    {
                        title: '连接与断开桌面',
                        module_name: '超算门户',
                        submodule_name: '会话管理',
                        start_block: 2,
                        end_block: 3,
                        reason: '后两块描述桌面连接管理',
                        block_preview: [
                            { index: 2, type: 'paragraph', summary: '第 2 块正文内容' },
                            { index: 3, type: 'paragraph', summary: '第 3 块正文内容' },
                        ],
                    },
                ],
                usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 420 },
            };
            const applyRes: AiSplitApplyResponse = {
                generation_id: previewRes.generation_id,
                primary_candidate_id: cand.id,
                created_candidate_ids: ['pcnd_00000000000000000000000000000002'],
                candidates: [cand, makeCandidate('pcnd_00000000000000000000000000000002', 2)],
            };
            const { api, sendSpy } = makeMockApi({
                send: async (path) => {
                    if (path.endsWith('/ai-split/preview')) return previewRes;
                    if (path.endsWith('/ai-split/apply')) return applyRes;
                    throw new Error(`Unexpected POST ${path}`);
                },
            });
            const onApplied = vi.fn();

            await act(async () => {
                root.render(
                    <PrdAiSplitModal
                        api={api}
                        batchId={batchId}
                        candidate={cand}
                        onClose={vi.fn()}
                        onApplied={onApplied}
                    />,
                );
            });
            await flush();

            const instr = container.querySelector('textarea') as HTMLTextAreaElement;
            await act(async () => {
                setNativeValue(instr, '按操作按钮拆分');
            });

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成拆分方案'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${cand.id}/ai-split/preview`,
                'POST',
                {
                    connection_id: 'aisvc_11111111111111111111111111111111',
                    model: 'gpt-4o-mini',
                    instruction: '按操作按钮拆分',
                },
            );
            expect(container.textContent).toContain('前两块描述桌面创建流程');
            expect(container.textContent).toContain('第 0 块正文内容');

            // Create a gap by changing segment 1 end_block from 1 -> 0
            const seg1End = container.querySelector('input[aria-label="分段 1 结束块"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(seg1End, '0');
            });
            const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认应用拆分'),
            ) as HTMLButtonElement;
            expect(applyBtn.disabled).toBe(true);
            expect(container.textContent).toContain('不连续或存在重叠');

            // Fix segment 2 start_block from 2 -> 1 and rename segment 1 title
            const seg2Start = container.querySelector('input[aria-label="分段 2 起始块"]') as HTMLInputElement;
            const seg1Title = container.querySelector('input[aria-label="分段 1 标题"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(seg2Start, '1');
                setNativeValue(seg1Title, '新建图形化桌面');
            });
            expect(applyBtn.disabled).toBe(false);

            await act(async () => {
                applyBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${cand.id}/ai-split/apply`,
                'POST',
                {
                    generation_id: previewRes.generation_id,
                    blocks_sha256: previewRes.blocks_sha256,
                    segments: [
                        {
                            title: '新建图形化桌面',
                            module_name: '超算门户',
                            submodule_name: '桌面创建',
                            start_block: 0,
                            end_block: 0,
                        },
                        {
                            title: '连接与断开桌面',
                            module_name: '超算门户',
                            submodule_name: '会话管理',
                            start_block: 1,
                            end_block: 3,
                        },
                    ],
                },
            );
            expect(onApplied).toHaveBeenCalledWith(applyRes);
        });

        it('displays stale split error when backend rejects apply with 409', async () => {
            const batchId = 'pimp_00000000000000000000000000000001';
            const cand = makeCandidate('pcnd_00000000000000000000000000000001', 2);
            const { api } = makeMockApi({
                send: async (path) => {
                    if (path.endsWith('/ai-split/preview')) {
                        return {
                            generation_id: 'pai_00000000000000000000000000000002',
                            candidate_id: cand.id,
                            total_blocks: 2,
                            blocks_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                            segments: [
                                {
                                    title: '段 1',
                                    module_name: '超算门户',
                                    submodule_name: '桌面服务',
                                    start_block: 0,
                                    end_block: 0,
                                    reason: '第一块',
                                    block_preview: [{ index: 0, type: 'paragraph', summary: '第 0 块正文内容' }],
                                },
                                {
                                    title: '段 2',
                                    module_name: '超算门户',
                                    submodule_name: '桌面服务',
                                    start_block: 1,
                                    end_block: 1,
                                    reason: '第二块',
                                    block_preview: [{ index: 1, type: 'paragraph', summary: '第 1 块正文内容' }],
                                },
                            ],
                            usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 100 },
                        } satisfies AiSplitPreviewResponse;
                    }
                    throw new ApiError('PRD_AI_SPLIT_STALE', 409, 'stale');
                },
            });

            await act(async () => {
                root.render(
                    <PrdAiSplitModal api={api} batchId={batchId} candidate={cand} onClose={vi.fn()} onApplied={vi.fn()} />,
                );
            });
            await flush();

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成拆分方案'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认应用拆分'),
            ) as HTMLButtonElement;
            await act(async () => {
                applyBtn.click();
            });
            await flush();

            expect(container.textContent).toContain('预览后候选正文块已发生变化');
        });
    });

    describe('PrdAiCompleteDrawer', () => {
        it('completes multi-section content, allows selective adoption, and sends applied feedback', async () => {
            const completeRes: AiCompleteResponse = {
                generation_id: 'pai_00000000000000000000000000000003',
                scope_kind: 'project_item',
                scope_id: 'pri_001',
                mode: 'expand',
                sections: {
                    preconditions: docWithText('用户具备项目写权限且集群正常'),
                    description: docWithText('详细操作步骤 1-2-3'),
                    constraints: docWithText('配额不足时阻断提交并提示'),
                },
                plain_preview: {
                    preconditions: '用户具备项目写权限且集群正常',
                    description: '详细操作步骤 1-2-3',
                    constraints: '配额不足时阻断提交并提示',
                },
                original_plain: {
                    preconditions: '已登录',
                    description: '简略说明',
                    constraints: '',
                },
                pending_items: ['确认超时阈值默认值'],
                warnings: ['请人工核对配额不足提示文案'],
                usage: {
                    service_name: '企业内网模型',
                    model: 'gpt-4o-mini',
                    duration_ms: 560,
                    input_tokens: 300,
                    output_tokens: 210,
                },
            };
            const { api, sendSpy } = makeMockApi({
                send: async (path) => {
                    if (path === '/prd/ai/complete') return completeRes;
                    if (path.endsWith('/feedback')) {
                        return {
                            id: completeRes.generation_id,
                            kind: 'complete',
                            scope_kind: 'project_item',
                            scope_id: 'pri_001',
                            actor_id: 'u1',
                            service_name: '企业内网模型',
                            model: 'gpt-4o-mini',
                            mode: 'expand',
                            status: 'applied',
                            created_at: '2026-12-11T00:00:00Z',
                            updated_at: '2026-12-11T00:00:01Z',
                        };
                    }
                    throw new Error(`Unexpected POST ${path}`);
                },
            });
            const onAdopt = vi.fn();
            const onClose = vi.fn();

            await act(async () => {
                root.render(
                    <PrdAiCompleteDrawer
                        api={api}
                        scopeKind="project_item"
                        scopeId="pri_001"
                        projectId="proj_001"
                        targetTitle="创建任务"
                        draftOverrides={{ title: '创建任务', preconditions: docWithText('已登录') }}
                        onClose={onClose}
                        onAdopt={onAdopt}
                    />,
                );
            });
            await flush();

            const modeSelect = container.querySelector('select[aria-label="补写模式"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(modeSelect, 'expand');
            });

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成 AI 补写建议'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith('/prd/ai/complete', 'POST', {
                scope_kind: 'project_item',
                scope_id: 'pri_001',
                project_id: 'proj_001',
                connection_id: 'aisvc_11111111111111111111111111111111',
                model: 'gpt-4o-mini',
                mode: 'expand',
                target_sections: ['preconditions', 'description', 'constraints'],
                instruction: '',
                draft_overrides: { title: '创建任务', preconditions: docWithText('已登录') },
            });
            expect(container.textContent).toContain('请人工核对配额不足提示文案');
            expect(container.textContent).toContain('确认超时阈值默认值');

            // Uncheck "需求说明" so only preconditions + constraints are adopted
            const descCheck = container.querySelector('input[aria-label="采纳需求说明"]') as HTMLInputElement;
            await act(async () => {
                descCheck.click();
            });

            const adoptBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('采纳到编辑器'),
            ) as HTMLButtonElement;
            await act(async () => {
                adoptBtn.click();
            });
            await flush();

            expect(onAdopt).toHaveBeenCalledWith({
                generationId: completeRes.generation_id,
                sections: {
                    preconditions: completeRes.sections.preconditions,
                    constraints: completeRes.sections.constraints,
                },
                pendingItems: ['确认超时阈值默认值'],
            });
            expect(sendSpy).toHaveBeenCalledWith(
                `/prd/ai/generations/${completeRes.generation_id}/feedback`,
                'POST',
                { status: 'applied' },
            );
            expect(onClose).toHaveBeenCalled();
        });

        it('sends discarded feedback when user discards generated result', async () => {
            const { api, sendSpy } = makeMockApi({
                send: async (path) => {
                    if (path === '/prd/ai/complete') {
                        return {
                            generation_id: 'pai_00000000000000000000000000000004',
                            scope_kind: 'standard_draft',
                            scope_id: 'rqv_001',
                            mode: 'fill_missing',
                            sections: { preconditions: docWithText('建议前提') },
                            plain_preview: { preconditions: '建议前提' },
                            original_plain: { preconditions: '' },
                            pending_items: [],
                            warnings: [],
                            usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 90 },
                        } satisfies AiCompleteResponse;
                    }
                    if (path.endsWith('/feedback')) return {};
                    throw new Error(`Unexpected POST ${path}`);
                },
            });
            const onClose = vi.fn();

            await act(async () => {
                root.render(
                    <PrdAiCompleteDrawer
                        api={api}
                        scopeKind="standard_draft"
                        scopeId="rqv_001"
                        requirementId="req_001"
                        onClose={onClose}
                        onAdopt={vi.fn()}
                    />,
                );
            });
            await flush();

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成 AI 补写建议'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            const discardBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('丢弃'),
            ) as HTMLButtonElement;
            await act(async () => {
                discardBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/ai/generations/pai_00000000000000000000000000000004/feedback',
                'POST',
                { status: 'discarded' },
            );
            expect(onClose).toHaveBeenCalled();
        });

        it('surfaces API errors cleanly when complete fails', async () => {
            const { api, sendSpy } = makeMockApi({
                send: async (path) => {
                    if (path === '/prd/ai/complete') {
                        throw new ApiError('AI_STRUCTURE_CHANGED', 422, 'structure changed');
                    }
                    return {};
                },
            });

            await act(async () => {
                root.render(
                    <PrdAiCompleteDrawer
                        api={api}
                        scopeKind="standard_draft"
                        scopeId="rqv_001"
                        requirementId="req_001"
                        onClose={vi.fn()}
                        onAdopt={vi.fn()}
                    />,
                );
            });
            await flush();

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成 AI 补写建议'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            expect(container.textContent).toContain('模型改动了受保护语法');
            expect(sendSpy).toHaveBeenCalledTimes(1);
        });

        it('merges pending items without duplicates', () => {
            expect(mergePendingLines('事项A\n事项B', ['事项B', '事项C'])).toBe('事项A\n事项B\n事项C');
        });
    });

    describe('PRD page integrations', () => {
        it('integrates AI split and AI complete into PrdImportReview without auto-saving', async () => {
            const batchId = 'pimp_00000000000000000000000000000001';
            const cand = makeCandidate('pcnd_00000000000000000000000000000001', 3);
            const batch: PrdImportBatch = {
                id: batchId,
                product_line_id: 'hpc',
                filename: 'hpc.docx',
                sha256: 'abc',
                bytes: 1024,
                parser_version: '1.0',
                state: 'succeeded',
                attempts: 1,
                error_code: null,
                error_message: null,
                created_by: 'u1',
                created_at: '2026-12-11T00:00:00Z',
                updated_at: '2026-12-11T00:00:00Z',
                candidate_count: 1,
                published_count: 0,
                candidates: [cand],
                outline: [],
                diagnostics: [],
            };
            const { api, sendSpy } = makeMockApi({
                get: async (path) => {
                    if (path === '/prd/imports') return [batch];
                    if (path === `/prd/imports/${batchId}`) return batch;
                    if (path === '/prd/ai/services') return SAMPLE_SERVICES;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: async (path) => {
                    if (path === '/prd/ai/complete') {
                        return {
                            generation_id: 'pai_00000000000000000000000000000010',
                            scope_kind: 'candidate',
                            scope_id: cand.id,
                            mode: 'fill_missing',
                            sections: { constraints: docWithText('补齐的约束说明') },
                            plain_preview: { constraints: '补齐的约束说明' },
                            original_plain: { constraints: '' },
                            pending_items: ['新增待确认项'],
                            warnings: [],
                            usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 120 },
                        } satisfies AiCompleteResponse;
                    }
                    if (path.endsWith('/feedback')) return {};
                    throw new Error(`Unexpected send ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <PrdImportReview
                        api={api}
                        productLines={[{ id: 'hpc', name: '超算', code_prefix: 'HPC', position: 0, requirement_count: 0 }]}
                        selectedLine="hpc"
                    />,
                );
            });
            await flush();

            // Row-level inline AI 拆分 button is available before opening drawer
            const rowAiSplitBtn = container.querySelector(`button[aria-label="AI 拆分 ${cand.title}"]`) as HTMLButtonElement;
            expect(rowAiSplitBtn).toBeTruthy();
            expect(rowAiSplitBtn.disabled).toBe(false);

            // Click 编辑 to open slide-over edit drawer
            const editBtn = container.querySelector(`button[aria-label="编辑 ${cand.title}"]`) as HTMLButtonElement;
            expect(editBtn).toBeTruthy();
            await act(async () => {
                editBtn.click();
            });
            await flush();

            const aiSplitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('AI 智能拆分'),
            ) as HTMLButtonElement;
            const aiCompleteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('AI 补写'),
            ) as HTMLButtonElement;
            expect(aiSplitBtn).toBeTruthy();
            expect(aiSplitBtn.disabled).toBe(false);
            expect(aiCompleteBtn).toBeTruthy();

            await act(async () => {
                aiCompleteBtn.click();
            });
            await flush();

            const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成 AI 补写建议'),
            ) as HTMLButtonElement;
            await act(async () => {
                genBtn.click();
            });
            await flush();

            const adoptBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('采纳到编辑器'),
            ) as HTMLButtonElement;
            await act(async () => {
                adoptBtn.click();
            });
            await flush();

            // Updated editor draft state, did NOT auto-save candidate via PUT
            expect(container.textContent).toContain('补齐的约束说明');
            expect(sendSpy).not.toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${cand.id}`,
                'PUT',
                expect.anything(),
            );
        });

        it('blocks AI split while candidate has unsaved AI-completed draft, preserves draft, and allows split after saving', async () => {
            const batchId = 'pimp_00000000000000000000000000000001';
            const candId = 'pcnd_00000000000000000000000000000001';
            const splitCandId = 'pcnd_00000000000000000000000000000002';
            let currentBatch: PrdImportBatch = {
                id: batchId,
                product_line_id: 'hpc',
                filename: 'hpc.docx',
                sha256: 'abc',
                bytes: 1024,
                parser_version: '1.0',
                state: 'succeeded',
                attempts: 1,
                error_code: null,
                error_message: null,
                created_by: 'u1',
                created_at: '2026-12-11T00:00:00Z',
                updated_at: '2026-12-11T00:00:00Z',
                candidate_count: 1,
                published_count: 0,
                candidates: [makeCandidate(candId, 3)],
                outline: [],
                diagnostics: [],
            };

            const previewRes: AiSplitPreviewResponse = {
                generation_id: 'pai_00000000000000000000000000000020',
                candidate_id: candId,
                total_blocks: 3,
                blocks_sha256: '0123456789abcdef0123456789abcdef',
                segments: [
                    {
                        title: '图形化桌面创建',
                        module_name: '超算门户',
                        submodule_name: '桌面服务',
                        start_block: 0,
                        end_block: 0,
                        reason: '第一块描述创建',
                        block_preview: [{ index: 0, type: 'paragraph', summary: '第 0 块正文内容' }],
                    },
                    {
                        title: '图形化桌面连接',
                        module_name: '超算门户',
                        submodule_name: '桌面服务',
                        start_block: 1,
                        end_block: 2,
                        reason: '后两块描述连接',
                        block_preview: [
                            { index: 1, type: 'paragraph', summary: '第 1 块正文内容' },
                            { index: 2, type: 'paragraph', summary: '第 2 块正文内容' },
                        ],
                    },
                ],
                usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 210 },
            };

            const { api, sendSpy } = makeMockApi({
                get: async (path) => {
                    if (path === '/prd/imports') return [currentBatch];
                    if (path === `/prd/imports/${batchId}`) return currentBatch;
                    if (path === '/prd/ai/services') return SAMPLE_SERVICES;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: async (path, method, data) => {
                    if (path === '/prd/ai/complete') {
                        return {
                            generation_id: 'pai_00000000000000000000000000000021',
                            scope_kind: 'candidate',
                            scope_id: candId,
                            mode: 'fill_missing',
                            sections: { constraints: docWithText('补齐的约束说明') },
                            plain_preview: { constraints: '补齐的约束说明' },
                            original_plain: { constraints: '' },
                            pending_items: ['新增待确认项'],
                            warnings: [],
                            usage: { service_name: '企业内网模型', model: 'gpt-4o-mini', duration_ms: 120 },
                        } satisfies AiCompleteResponse;
                    }
                    if (path.endsWith('/feedback')) return {};
                    if (path === `/prd/imports/${batchId}/candidates/${candId}` && method === 'PUT') {
                        const body = data as Partial<PrdImportCandidate>;
                        const savedCand: PrdImportCandidate = {
                            ...currentBatch.candidates![0],
                            ...body,
                            updated_at: '2026-12-11T00:01:00Z',
                        };
                        currentBatch = { ...currentBatch, candidates: [savedCand] };
                        return savedCand;
                    }
                    if (path === `/prd/imports/${batchId}/candidates/${candId}/ai-split/preview`) {
                        return previewRes;
                    }
                    if (path === `/prd/imports/${batchId}/candidates/${candId}/ai-split/apply`) {
                        const primaryAfterSplit: PrdImportCandidate = {
                            ...currentBatch.candidates![0],
                            title: '图形化桌面创建',
                            description: {
                                type: 'doc',
                                content: [currentBatch.candidates![0].description.content![0]],
                            },
                            updated_at: '2026-12-11T00:02:00Z',
                        };
                        const createdCand: PrdImportCandidate = {
                            ...makeCandidate(splitCandId, 2),
                            title: '图形化桌面连接',
                            updated_at: '2026-12-11T00:02:00Z',
                        };
                        currentBatch = {
                            ...currentBatch,
                            candidate_count: 2,
                            candidates: [primaryAfterSplit, createdCand],
                        };
                        return {
                            generation_id: previewRes.generation_id,
                            primary_candidate_id: primaryAfterSplit.id,
                            created_candidate_ids: [createdCand.id],
                            candidates: [primaryAfterSplit, createdCand],
                        } satisfies AiSplitApplyResponse;
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(
                    <PrdImportReview
                        api={api}
                        productLines={[{ id: 'hpc', name: '超算', code_prefix: 'HPC', position: 0, requirement_count: 0 }]}
                        selectedLine="hpc"
                    />,
                );
            });
            await flush();

            // 0. Open slide-over edit drawer for candidate
            const editBtn = container.querySelector('button[aria-label="编辑 图形化桌面管理"]') as HTMLButtonElement;
            expect(editBtn).toBeTruthy();
            await act(async () => {
                editBtn.click();
            });
            await flush();

            // 1. Run AI complete and adopt into editor WITHOUT saving
            const aiCompleteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('AI 补写'),
            ) as HTMLButtonElement;
            await act(async () => {
                aiCompleteBtn.click();
            });
            await flush();

            const genCompleteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成 AI 补写建议'),
            ) as HTMLButtonElement;
            await act(async () => {
                genCompleteBtn.click();
            });
            await flush();

            const adoptBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('采纳到编辑器'),
            ) as HTMLButtonElement;
            await act(async () => {
                adoptBtn.click();
            });
            await flush();

            const consEditor = () => container.querySelector('[data-testid="mock-rich-约束及异常管理"]') as HTMLElement;
            const pendingTextarea = () => container.querySelector('textarea') as HTMLTextAreaElement;
            expect(consEditor().textContent).toContain('补齐的约束说明');
            expect(pendingTextarea().value).toContain('新增待确认项');

            // 2. Click AI 智能拆分 -> must be blocked, show error, NOT open modal, and keep unsaved draft intact
            const aiSplitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('AI 智能拆分'),
            ) as HTMLButtonElement;
            await act(async () => {
                aiSplitBtn.click();
            });
            await flush();

            expect(container.textContent).toContain('当前候选存在未保存修改');
            expect(
                Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('生成拆分方案')),
            ).toBeUndefined();
            expect(consEditor().textContent).toContain('补齐的约束说明');
            expect(pendingTextarea().value).toContain('新增待确认项');
            expect(sendSpy).not.toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${candId}/ai-split/preview`,
                'POST',
                expect.anything(),
            );

            // 3. Save candidate changes
            const saveBtn = Array.from(container.querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '保存修改',
            ) as HTMLButtonElement;
            await act(async () => {
                saveBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${candId}`,
                'PUT',
                expect.objectContaining({
                    constraints: docWithText('补齐的约束说明'),
                    pending_items: ['已有待确认项', '新增待确认项'],
                }),
            );
            expect(container.textContent).not.toContain('当前候选存在未保存修改');

            // 4. Click AI 智能拆分 again -> opens modal and completes split successfully
            await act(async () => {
                aiSplitBtn.click();
            });
            await flush();

            const genSplitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成拆分方案'),
            ) as HTMLButtonElement;
            expect(genSplitBtn).toBeTruthy();
            await act(async () => {
                genSplitBtn.click();
            });
            await flush();

            const applySplitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('确认应用拆分'),
            ) as HTMLButtonElement;
            expect(applySplitBtn).toBeTruthy();
            expect(applySplitBtn.disabled).toBe(false);
            await act(async () => {
                applySplitBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                `/prd/imports/${batchId}/candidates/${candId}/ai-split/apply`,
                'POST',
                expect.objectContaining({
                    generation_id: previewRes.generation_id,
                    blocks_sha256: previewRes.blocks_sha256,
                }),
            );
            expect(container.textContent).toContain('已完成 AI 智能拆分，共生成 2 条候选需求。');
            expect(consEditor().textContent).toContain('补齐的约束说明');
            expect(pendingTextarea().value).toContain('新增待确认项');
        });

        it('shows AI complete in PrdLibrary only for draft versions when canMaintain', async () => {
            const detail: PrdRequirementDetail = {
                id: 'req_1',
                req_code: 'HPC-001',
                product_line_id: 'hpc',
                product_line_name: '超算',
                module_name: '作业',
                submodule_name: '',
                title: '提交作业',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'rqv_pub',
                latest_version_no: 1,
                draft_count: 1,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-11T00:00:00Z',
                versions: [
                    {
                        id: 'rqv_draft',
                        requirement_id: 'req_1',
                        version_no: 2,
                        status: 'draft',
                        title: '提交作业',
                        module_name: '作业',
                        submodule_name: '',
                        preconditions: docWithText(''),
                        description: docWithText('描述'),
                        constraints: docWithText(''),
                        applicable_versions: [],
                        dependencies: [],
                        pending_items: [],
                        implementation_status: 'implemented',
                        source_batch_id: null,
                        source_filename: '',
                        source_path: '',
                        source_locator: {},
                        published_by: null,
                        published_at: null,
                        created_by: 'u1',
                        created_at: '2026-12-11T00:00:00Z',
                        updated_at: '2026-12-11T00:00:00Z',
                    },
                    {
                        id: 'rqv_pub',
                        requirement_id: 'req_1',
                        version_no: 1,
                        status: 'published',
                        title: '提交作业',
                        module_name: '作业',
                        submodule_name: '',
                        preconditions: docWithText(''),
                        description: docWithText('描述'),
                        constraints: docWithText(''),
                        applicable_versions: [],
                        dependencies: [],
                        pending_items: [],
                        implementation_status: 'implemented',
                        source_batch_id: null,
                        source_filename: '',
                        source_path: '',
                        source_locator: {},
                        published_by: 'u1',
                        published_at: '2026-12-11T00:00:00Z',
                        created_by: 'u1',
                        created_at: '2026-12-11T00:00:00Z',
                        updated_at: '2026-12-11T00:00:00Z',
                    },
                ],
            };
            const { api } = makeMockApi({
                get: async (path) => {
                    if (path === '/prd/product-lines') {
                        return [{ id: 'hpc', name: '超算', code_prefix: 'HPC', position: 0, requirement_count: 1 }];
                    }
                    if (path.startsWith('/prd/requirements/req_1')) return detail;
                    if (path.startsWith('/prd/requirements')) return [detail];
                    if (path === '/prd/ai/services') return SAMPLE_SERVICES;
                    throw new Error(`Unexpected GET ${path}`);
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

            const row = container.querySelector('.prd-row') as HTMLElement;
            await act(async () => {
                row.click();
            });
            await flush();

            // Published requirement opens read-only first with 有暂存草稿 badge and 编辑 button
            expect(container.textContent).toContain('有暂存草稿');
            const editBtn = Array.from(container.querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '编辑',
            ) as HTMLButtonElement;
            expect(editBtn).toBeDefined();
            await act(async () => {
                editBtn.click();
            });
            await flush();

            // Edit mode (auto-loaded draft) shows AI 补写
            expect(container.textContent).toContain('AI 补写');

            // Switch to published version -> exits edit mode and AI 补写 must disappear
            const verSelect = container.querySelector('select[aria-label="切换版本"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(verSelect, 'rqv_pub');
            });
            await flush();

            const aiBtnAfterPublish = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('AI 补写'),
            );
            expect(aiBtnAfterPublish).toBeUndefined();
        });

        it('shows AI complete in PrdWorkspace only when user has write access', async () => {
            const makeWs = (canEdit: boolean): PrdWorkspaceData => ({
                project: { id: 'proj_1', name: '项目A', customer: '客户A', platform_name: '平台A' },
                workspace: {
                    project_id: 'proj_1',
                    document_title: '项目A需规',
                    word_template_id: 'tpl_1',
                    draft_revision: 3,
                    updated_at: '2026-12-11T00:00:00Z',
                },
                can_edit: canEdit,
                items: [],
                toc: [
                    {
                        id: 'toc_1',
                        project_id: 'proj_1',
                        parent_id: null,
                        position: 0,
                        node_kind: 'requirement',
                        title: '条目1',
                        item_id: 'pri_1',
                        free_content: docWithText(''),
                        enabled: true,
                        preset_key: '',
                        updated_at: '2026-12-11T00:00:00Z',
                    },
                ],
                latest_review: null,
            });
            const itemDetail = {
                item: {
                    id: 'pri_1',
                    project_id: 'proj_1',
                    source_requirement_id: null,
                    source_version_id: null,
                    source_version_no: null,
                    source_product_line_id: 'hpc',
                    source_req_code: '',
                    title: '条目1',
                    module_name: '模块1',
                    submodule_name: '',
                    preconditions: docWithText(''),
                    description: docWithText('原描述'),
                    constraints: docWithText(''),
                    pending_items: [],
                    implementation_status: 'implemented',
                    customized_fields: [],
                    revision: 5,
                    updated_at: '2026-12-11T00:00:00Z',
                },
                pinned_standard: null,
                latest_standard: null,
                diff_vs_pinned: {},
                upgrade_diff: null,
            };

            const { api: writeApi } = makeMockApi({
                get: async (path) => {
                    if (path === '/prd/projects/proj_1') return makeWs(true);
                    if (path === '/prd/projects/proj_1/items/pri_1') return itemDetail;
                    return SAMPLE_SERVICES;
                },
            });

            await act(async () => {
                root.render(<PrdWorkspace api={writeApi} projectId="proj_1" onBack={vi.fn()} />);
            });
            await flush();
            await flush();

            expect(
                Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('AI 补写')),
            ).toBe(true);

            // Read-only workspace must not show AI 补写
            const { api: readApi } = makeMockApi({
                get: async (path) => {
                    if (path === '/prd/projects/proj_1') return makeWs(false);
                    if (path === '/prd/projects/proj_1/items/pri_1') return itemDetail;
                    return SAMPLE_SERVICES;
                },
            });
            await act(async () => {
                root.unmount();
            });
            root = createRoot(container);
            await act(async () => {
                root.render(<PrdWorkspace api={readApi} projectId="proj_1" onBack={vi.fn()} />);
            });
            await flush();
            await flush();

            expect(
                Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('AI 补写')),
            ).toBe(false);
        });
    });
});
