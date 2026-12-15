// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api';
import PrdImportReview from './PrdImportReview';
import type {
    PrdAiServicesResponse,
    PrdImportBatch,
    PrdImportCandidate,
    PrdImportRuleTemplate,
    PrdProductLine,
    RichDoc,
} from './types';
import { DEFAULT_IMPORT_RULE_CONFIG } from './types';

vi.mock('./PrdRichEditor', () => ({
    default: ({ value, label }: { value?: RichDoc; label?: string }) => (
        <div data-testid={`mock-rich-${label || 'editor'}`}>{JSON.stringify(value || {})}</div>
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

function docWithBlocks(count: number, prefix = '正文'): RichDoc {
    return {
        type: 'doc',
        content: Array.from({ length: count }, (_, i) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: `${prefix}第 ${i + 1} 块` }],
        })),
    };
}

const PRODUCT_LINES: PrdProductLine[] = [
    { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 3 },
];

const RULE_TEMPLATES: PrdImportRuleTemplate[] = [
    {
        id: 'pir_default',
        name: '默认规则',
        description: '',
        rules: DEFAULT_IMPORT_RULE_CONFIG,
        is_builtin: true,
        enabled: true,
        batch_count: 1,
        can_delete: false,
        created_by: 'system',
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
    },
];

const AI_SERVICES: PrdAiServicesResponse = {
    configured: true,
    services: [
        {
            id: 'aisvc_1',
            name: '内网模型',
            provider: 'openai_compatible',
            default_model: 'gpt-4o-mini',
            models: ['gpt-4o-mini'],
        },
    ],
};

function makeCandidate(overrides: Partial<PrdImportCandidate> & { id: string; title: string }): PrdImportCandidate {
    return {
        batch_id: 'b1',
        position: 0,
        module_name: '开发环境',
        submodule_name: '镜像管理',
        source_path: `3.1 ${overrides.title}`,
        source_locator: { body_index: 5 },
        mapping_mode: 'heading',
        implementation_status: 'implemented',
        target_req_id: null,
        matched_requirement: null,
        preconditions: docWithBlocks(1, '前提'),
        description: docWithBlocks(2, '说明'),
        constraints: docWithBlocks(1, '约束'),
        pending_items: [],
        diagnostics: [],
        status: 'pending',
        published_req_id: null,
        published_version_id: null,
        updated_at: '2026-12-11T00:00:00Z',
        ...overrides,
    };
}

function makeBatch(overrides: Partial<PrdImportBatch> = {}): PrdImportBatch {
    return {
        id: 'b1',
        product_line_id: 'ai',
        filename: '智算需求规格.docx',
        sha256: 'abc',
        bytes: 2048,
        parser_version: 'v1.2',
        state: 'succeeded',
        attempts: 1,
        error_code: null,
        error_message: null,
        created_by: 'admin',
        created_at: '2026-12-11T00:00:00Z',
        updated_at: '2026-12-11T00:00:00Z',
        rule_template_id: 'pir_default',
        rule_template_name: '默认规则',
        candidate_count: 3,
        published_count: 0,
        diagnostics: [],
        outline: [
            { index: 0, level: 2, title: '创建开发环境', raw_title: '3.1 创建开发环境', path: '3.1 创建开发环境', locator: { body_index: 5 }, block_count: 3, preview: '说明1' },
            { index: 1, level: 2, title: '镜像拉取管理', raw_title: '3.2 镜像拉取管理', path: '3.2 镜像拉取管理', locator: { body_index: 12 }, block_count: 2, preview: '说明2' },
            { index: 2, level: 2, title: '作业监控告警', raw_title: '3.3 作业监控告警', path: '3.3 作业监控告警', locator: { body_index: 20 }, block_count: 1, preview: '说明3' },
        ],
        candidates: [
            makeCandidate({ id: 'c1', position: 0, title: '创建开发环境', source_locator: { body_index: 5 }, description: docWithBlocks(3, '创建') }),
            makeCandidate({ id: 'c2', position: 1, title: '镜像拉取管理', source_locator: { body_index: 12 }, description: docWithBlocks(1, '镜像'), pending_items: ['确认重试次数'] }),
            makeCandidate({ id: 'c3', position: 2, title: '作业监控告警', source_locator: { body_index: 20 }, status: 'ignored', description: docWithBlocks(2, '监控') }),
        ],
        existing_requirements: [],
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

describe('V1.2.2 PrdImportReview UX Upgrade (Backlog #8 & #9)', () => {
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

    it('renders two-row grouped toolbar with upload row and batch row (Backlog #8)', async () => {
        const batch = makeBatch({ state: 'partial' });
        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/prd/imports') return [batch];
                if (path === '/prd/imports/b1') return batch;
                if (path === '/prd/import-rules') return RULE_TEMPLATES;
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
        });
        await flush();
        await flush();

        const uploadRow = container.querySelector('[data-testid="prd-import-toolbar-upload"]') as HTMLElement;
        const batchRow = container.querySelector('[data-testid="prd-import-toolbar-batch"]') as HTMLElement;
        expect(uploadRow).not.toBeNull();
        expect(batchRow).not.toBeNull();

        // Row 1: 产品线 + 导入规则 + 上传本地 DOCX + 下载标准导入模板
        expect(uploadRow.textContent).toContain('产品线');
        expect(uploadRow.textContent).toContain('导入规则');
        expect(uploadRow.textContent).toContain('上传本地 DOCX');
        expect(uploadRow.textContent).toContain('下载标准导入模板');

        // Row 2: 当前批次 + select + 下载原件 + 重试解析 (shown because state=partial)
        expect(batchRow.textContent).toContain('当前批次');
        expect(batchRow.querySelector('select[aria-label="选择导入批次"]')).not.toBeNull();
        expect(batchRow.querySelector('.prd-toolbar-batch-field')).not.toBeNull();
        expect(batchRow.textContent).toContain('下载原件');
        expect(batchRow.textContent).toContain('重试解析');

        // Equal-height two-column grid container
        const grid = container.querySelector('[data-testid="prd-import-grid"]');
        expect(grid?.className).toContain('prd-import-grid');
        expect(grid?.querySelectorAll('.prd-import-pane')).toHaveLength(2);
    });

    it('shows parsing loading state instead of empty message when batch is queued or running (Backlog #8)', async () => {
        const queuedBatch = makeBatch({ state: 'queued', candidates: [], candidate_count: 0, outline: [] });
        const runningBatch = makeBatch({ id: 'b2', state: 'running', candidates: [], candidate_count: 0, outline: [] });

        const { api } = makeMockApi({
            get: (path) => {
                if (path === '/prd/imports') return [queuedBatch, runningBatch];
                if (path === '/prd/imports/b1') return queuedBatch;
                if (path === '/prd/imports/b2') return runningBatch;
                if (path === '/prd/import-rules') return RULE_TEMPLATES;
                throw new Error(`Unexpected GET ${path}`);
            },
        });

        await act(async () => {
            root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
        });
        await flush();
        await flush();

        // Queued state
        const queuedBox = container.querySelector('[data-testid="prd-import-parsing-state"]');
        expect(queuedBox).not.toBeNull();
        expect(queuedBox?.textContent).toContain('正在排队等待后台解析，请稍候…');
        expect(container.textContent).not.toContain('当前筛选条件下没有候选需求');

        // Switch to running batch
        const batchSelect = container.querySelector('select[aria-label="选择导入批次"]') as HTMLSelectElement;
        await act(async () => {
            setNativeValue(batchSelect, 'b2');
        });
        await flush();
        await flush();

        const runningBox = container.querySelector('[data-testid="prd-import-parsing-state"]');
        expect(runningBox).not.toBeNull();
        expect(runningBox?.textContent).toContain('正在解析 Word 文档与提取候选需求，请稍候…');
        expect(container.textContent).not.toContain('当前筛选条件下没有候选需求');
    });

    it('supports full-height compact list inline actions: 编辑, AI 拆分, 忽略/恢复 (Backlog #9)', async () => {
        let currentBatch = makeBatch();
        const { api, sendSpy } = makeMockApi({
            get: (path) => {
                if (path === '/prd/imports') return [currentBatch];
                if (path === '/prd/imports/b1') return currentBatch;
                if (path === '/prd/import-rules') return RULE_TEMPLATES;
                if (path === '/prd/ai/services') return AI_SERVICES;
                throw new Error(`Unexpected GET ${path}`);
            },
            send: (path, method, data) => {
                if (path.startsWith('/prd/imports/b1/candidates/') && method === 'PUT') {
                    const cid = path.split('/').pop()!;
                    const payload = data as Partial<PrdImportCandidate>;
                    currentBatch = {
                        ...currentBatch,
                        candidates: currentBatch.candidates!.map((c) =>
                            c.id === cid ? { ...c, ...payload, updated_at: `${c.updated_at}_u` } : c,
                        ),
                    };
                    return currentBatch.candidates!.find((c) => c.id === cid);
                }
                throw new Error(`Unexpected ${method} ${path}`);
            },
        });

        await act(async () => {
            root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
        });
        await flush();
        await flush();

        // Default view has no permanent bottom edit form and drawer is closed
        expect(container.querySelector('[data-testid="prd-import-edit-drawer"]')).toBeNull();

        // c1 (3 blocks, pending): AI 拆分 enabled; c2 (1 block, pending): AI 拆分 disabled; c3 (ignored): no AI 拆分, has 恢复
        const c1SplitBtn = container.querySelector('button[aria-label="AI 拆分 创建开发环境"]') as HTMLButtonElement;
        const c2SplitBtn = container.querySelector('button[aria-label="AI 拆分 镜像拉取管理"]') as HTMLButtonElement;
        const c3SplitBtn = container.querySelector('button[aria-label="AI 拆分 作业监控告警"]');
        expect(c1SplitBtn.disabled).toBe(false);
        expect(c2SplitBtn.disabled).toBe(true);
        expect(c3SplitBtn).toBeNull();

        // Inline 忽略 on c1 -> PUT status: 'ignored'
        const ignoreC1Btn = container.querySelector('button[aria-label="忽略 创建开发环境"]') as HTMLButtonElement;
        await act(async () => {
            ignoreC1Btn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith(
            '/prd/imports/b1/candidates/c1',
            'PUT',
            expect.objectContaining({ status: 'ignored', title: '创建开发环境' }),
        );
        expect(container.querySelector('button[aria-label="恢复 创建开发环境"]')).not.toBeNull();

        // Inline 恢复 on c1 -> PUT status: 'pending'
        const restoreC1Btn = container.querySelector('button[aria-label="恢复 创建开发环境"]') as HTMLButtonElement;
        await act(async () => {
            restoreC1Btn.click();
        });
        await flush();
        expect(sendSpy).toHaveBeenCalledWith(
            '/prd/imports/b1/candidates/c1',
            'PUT',
            expect.objectContaining({ status: 'pending', title: '创建开发环境' }),
        );

        // Inline AI 拆分 on c1 opens PrdAiSplitModal directly
        const splitC1Btn = container.querySelector('button[aria-label="AI 拆分 创建开发环境"]') as HTMLButtonElement;
        await act(async () => {
            splitC1Btn.click();
        });
        await flush();
        expect(container.textContent).toContain('生成拆分方案');
    });

    it('supports slide-over drawer prev/next, save-and-next continuous review, and unsaved draft guard (Backlog #9)', async () => {
        let currentBatch = makeBatch();
        const { api, sendSpy } = makeMockApi({
            get: (path) => {
                if (path === '/prd/imports') return [currentBatch];
                if (path === '/prd/imports/b1') return currentBatch;
                if (path === '/prd/import-rules') return RULE_TEMPLATES;
                throw new Error(`Unexpected GET ${path}`);
            },
            send: (path, method, data) => {
                if (path.startsWith('/prd/imports/b1/candidates/') && method === 'PUT') {
                    const cid = path.split('/').pop()!;
                    const payload = data as Partial<PrdImportCandidate>;
                    currentBatch = {
                        ...currentBatch,
                        candidates: currentBatch.candidates!.map((c) =>
                            c.id === cid ? { ...c, ...payload, updated_at: '2026-12-11T00:05:00Z' } : c,
                        ),
                    };
                    return currentBatch.candidates!.find((c) => c.id === cid);
                }
                throw new Error(`Unexpected ${method} ${path}`);
            },
        });

        await act(async () => {
            root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
        });
        await flush();
        await flush();

        // Open edit drawer on c1
        const editC1Btn = container.querySelector('button[aria-label="编辑 创建开发环境"]') as HTMLButtonElement;
        await act(async () => {
            editC1Btn.click();
        });
        await flush();

        const drawer = () => container.querySelector('[data-testid="prd-import-edit-drawer"]') as HTMLElement;
        const heading = () => container.querySelector('[data-testid="prd-import-drawer-heading"]')?.textContent || '';
        expect(drawer()).not.toBeNull();
        expect(heading()).toContain('第 1 / 3 条 · 创建开发环境');

        const findDrawerBtn = (exactOrSub: string, exact = false) =>
            Array.from(drawer().querySelectorAll('button')).find((b) =>
                exact ? b.textContent?.trim() === exactOrSub : b.textContent?.includes(exactOrSub),
            ) as HTMLButtonElement;

        expect(findDrawerBtn('上一条').disabled).toBe(true);
        expect(findDrawerBtn('下一条', true).disabled).toBe(false);

        // Edit title without saving -> unsaved guard blocks 下一条 & Escape when confirm dialog is cancelled
        const titleInput = drawer().querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
        await act(async () => {
            setNativeValue(titleInput, '创建开发环境（已修改）');
        });
        expect(drawer().textContent).toContain('未保存');

        await act(async () => {
            findDrawerBtn('下一条', true).click();
        });
        await flush();
        let confirmDialog = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]') as HTMLElement | null;
        expect(confirmDialog).not.toBeNull();
        expect(confirmDialog!.textContent).toContain('未保存修改');
        const cancelSwitchBtn = Array.from(confirmDialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '取消') as HTMLButtonElement;
        await act(async () => {
            cancelSwitchBtn.click();
        });
        await flush();
        expect(heading()).toContain('第 1 / 3 条 · 创建开发环境');
        expect(titleInput.value).toBe('创建开发环境（已修改）');

        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        await flush();
        confirmDialog = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]') as HTMLElement | null;
        expect(confirmDialog).not.toBeNull();
        expect(confirmDialog!.textContent).toContain('关闭编辑抽屉');
        const cancelCloseBtn = Array.from(confirmDialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '取消') as HTMLButtonElement;
        await act(async () => {
            cancelCloseBtn.click();
        });
        await flush();
        expect(drawer()).not.toBeNull();

        // Click 保存并下一条 -> saves c1 via PUT and advances to c2 (and syncs outline)
        await act(async () => {
            findDrawerBtn('保存并下一条').click();
        });
        await flush();
        await flush();

        expect(sendSpy).toHaveBeenCalledWith(
            '/prd/imports/b1/candidates/c1',
            'PUT',
            expect.objectContaining({ title: '创建开发环境（已修改）' }),
        );
        expect(heading()).toContain('第 2 / 3 条 · 镜像拉取管理');
        expect(container.querySelector('[data-testid="outline-item-1"]')?.getAttribute('data-active')).toBe('true');

        // Navigate to c3 (last item) -> 下一条 and 保存并下一条 disabled
        await act(async () => {
            findDrawerBtn('下一条', true).click();
        });
        await flush();
        expect(heading()).toContain('第 3 / 3 条 · 作业监控告警');
        expect(findDrawerBtn('下一条', true).disabled).toBe(true);
        expect(findDrawerBtn('保存并下一条').disabled).toBe(true);

        // Navigate back via 上一条 -> c2
        await act(async () => {
            findDrawerBtn('上一条').click();
        });
        await flush();
        expect(heading()).toContain('第 2 / 3 条 · 镜像拉取管理');

        // Close drawer via Escape when clean (no confirm dialog)
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        await flush();
        expect(document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')).toBeNull();
        expect(container.querySelector('[data-testid="prd-import-edit-drawer"]')).toBeNull();
    });
});
