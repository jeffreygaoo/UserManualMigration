// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import { Api, ApiError } from '../api';
import PrdDictionary, { parseRuleTerms } from './PrdDictionary';
import PrdImportReview, { findMatchingOutlineIndex } from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import PrdRequirementTreeSelect from './PrdRequirementTreeSelect';
import PrdSharedToolbar from './PrdSharedToolbar';
import PrdWorkspace from './PrdWorkspace';
import { extractClipboardImageFiles, uploadPrdImageFile } from './prdAssets';
import type {
    PrdImportBatch,
    PrdImportCandidate,
    PrdImportRuleTemplate,
    PrdProductLine,
    PrdRequirementSummary,
    PrdTocNode,
    PrdWorkspaceData,
    RichDoc,
} from './types';
import { BATCH_STATE_LABELS, DEFAULT_IMPORT_RULE_CONFIG, DIAGNOSTIC_CODE_LABELS } from './types';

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

describe('PRD V1.2.0 Frontend Enhancements (FE-1 ~ FE-5)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    describe('Error codes, helpers, and clipboard image upload', () => {
        it('maps all V1.2.0 error codes to Chinese messages', () => {
            expect(new ApiError('PRD_CODE_PREFIX_IMMUTABLE', 400, '').message).toContain('锁定');
            expect(new ApiError('PRD_PRODUCT_LINE_EXISTS', 409, '').message).toContain('已存在');
            expect(new ApiError('PRD_PRODUCT_LINE_IN_USE', 409, '').message).toContain('停用');
            expect(new ApiError('PRD_RULE_BUILTIN', 409, '').message).toContain('内置');
            expect(new ApiError('PRD_RULE_IN_USE', 409, '').message).toContain('停用');
            expect(new ApiError('PRD_RULE_EXISTS', 409, '').message).toContain('已存在');
        });

        it('parses rule terms across newlines, commas, and Chinese separators with deduplication', () => {
            expect(parseRuleTerms('前提条件, 前置条件\n前提条件，使用前提、准备条件')).toEqual([
                '前提条件',
                '前置条件',
                '使用前提',
                '准备条件',
            ]);
        });

        it('extracts clipboard images and uploads them to /api/v1/prd/assets/upload', async () => {
            const imgFile = new File([new Uint8Array([137, 80, 78, 71])], 'screenshot.png', { type: 'image/png' });
            const txtFile = new File(['hello'], 'note.txt', { type: 'text/plain' });
            const extracted = extractClipboardImageFiles({
                files: [txtFile, imgFile] as unknown as FileList,
                items: [] as unknown as DataTransferItemList,
            } as DataTransfer);
            expect(extracted).toHaveLength(1);
            expect(extracted[0].name).toBe('screenshot.png');

            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
                new Response(JSON.stringify({ id: 'pas_123456', src: 'prd-asset://pas_123456', caption: 'screenshot' }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                }),
            );
            const uploaded = await uploadPrdImageFile(imgFile, { kind: 'project', id: 'prj_001' });
            expect(uploaded.id).toBe('pas_123456');
            expect(uploaded.src).toBe('prd-asset://pas_123456');
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/v1/prd/assets/upload?scope_kind=project&scope_id=prj_001&caption=screenshot');
        });
    });

    describe('FE-1: PrdDictionary (product lines & import rule templates)', () => {
        const SAMPLE_LINES: PrdProductLine[] = [
            {
                id: 'ai_compute',
                name: '智算平台',
                code_prefix: 'AI',
                position: 0,
                enabled: true,
                requirement_count: 5,
                batch_count: 2,
                can_delete: false,
            },
            {
                id: 'pl_empty',
                name: '临时产品线',
                code_prefix: 'TMP',
                position: 1,
                enabled: true,
                requirement_count: 0,
                batch_count: 0,
                can_delete: true,
            },
        ];

        const SAMPLE_RULES: PrdImportRuleTemplate[] = [
            {
                id: 'pir_builtin_default',
                name: '默认三节与超算历史规则',
                description: '系统内置默认规则',
                rules: DEFAULT_IMPORT_RULE_CONFIG,
                is_builtin: true,
                enabled: true,
                batch_count: 3,
                can_delete: false,
                created_by: 'system',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'pir_custom_1',
                name: '客户定制解析规则',
                description: '适配历史 Word 样式',
                rules: DEFAULT_IMPORT_RULE_CONFIG,
                is_builtin: false,
                enabled: true,
                batch_count: 0,
                can_delete: true,
                created_by: 'admin',
                created_at: '2026-12-02T00:00:00Z',
                updated_at: '2026-12-02T00:00:00Z',
            },
        ];

        it('manages product lines: locked prefix on edit, delete protection on in-use line, create & delete empty line', async () => {
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path.startsWith('/prd/product-lines')) return SAMPLE_LINES;
                    if (path.startsWith('/prd/import-rules')) return SAMPLE_RULES;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/product-lines' && method === 'POST') {
                        return { ...(data as object), id: 'pl_new', requirement_count: 0, batch_count: 0, can_delete: true };
                    }
                    if (path.startsWith('/prd/product-lines/') && method === 'PUT') {
                        return { ...SAMPLE_LINES[0], ...(data as object) };
                    }
                    if (path.startsWith('/prd/product-lines/') && method === 'DELETE') {
                        return { deleted: true, id: 'pl_empty' };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(<PrdDictionary api={api} />);
            });
            await flush();

            expect(container.textContent).toContain('智算平台');
            expect(container.textContent).toContain('前缀 AI');
            expect(container.textContent).toContain('临时产品线');

            // Delete button for in-use line is disabled, while empty line delete is enabled
            const deleteButtons = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent?.includes('删除'));
            expect(deleteButtons).toHaveLength(2);
            expect(deleteButtons[0].disabled).toBe(true);
            expect(deleteButtons[1].disabled).toBe(false);

            // Edit first product line -> code_prefix input must be readOnly and disabled
            const editButtons = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent?.includes('编辑'));
            await act(async () => {
                editButtons[0].click();
            });
            const prefixInput = container.querySelector('input[aria-label="编号前缀"]') as HTMLInputElement;
            expect(prefixInput.disabled).toBe(true);
            expect(prefixInput.readOnly).toBe(true);

            // Close modal and open create modal
            const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '取消')!;
            await act(async () => {
                cancelBtn.click();
            });
            const addBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('新增产品线'))!;
            await act(async () => {
                addBtn.click();
            });

            setNativeValue(container.querySelector('input[aria-label="产品线名称"]') as HTMLInputElement, '数据治理');
            setNativeValue(container.querySelector('input[aria-label="编号前缀"]') as HTMLInputElement, 'data');
            const submitBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('确认新增'))!;
            await act(async () => {
                submitBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/product-lines',
                'POST',
                expect.objectContaining({ name: '数据治理', code_prefix: 'DATA', enabled: true }),
            );

            // Delete empty line via custom ConfirmDialog
            await act(async () => {
                deleteButtons[1].click();
            });
            await flush();
            const confirmDialog = document.querySelector('[role="dialog"][aria-label="删除产品线"]') as HTMLElement | null;
            expect(confirmDialog).not.toBeNull();
            expect(confirmDialog!.textContent).toContain('临时产品线');
            const confirmDeleteBtn = Array.from(confirmDialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '确定') as HTMLButtonElement;
            await act(async () => {
                confirmDeleteBtn.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/product-lines/pl_empty', 'DELETE', {});
        });

        it('manages import rule templates: copy built-in template and save custom rules', async () => {
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path.startsWith('/prd/product-lines')) return SAMPLE_LINES;
                    if (path.startsWith('/prd/import-rules')) return SAMPLE_RULES;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method, data) => {
                    if (path === '/prd/import-rules' && method === 'POST') {
                        return {
                            ...(data as object),
                            id: 'pir_created',
                            is_builtin: false,
                            batch_count: 0,
                            can_delete: true,
                        };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            await act(async () => {
                root.render(<PrdDictionary api={api} />);
            });
            await flush();

            // Switch to import rules tab
            const rulesTab = Array.from(container.querySelectorAll('button[role="tab"]')).find((b) =>
                b.textContent?.includes('导入规则模板'),
            ) as HTMLButtonElement;
            await act(async () => {
                rulesTab.click();
            });
            expect(container.textContent).toContain('默认三节与超算历史规则');
            expect(container.textContent).toContain('内置模板');

            // Copy built-in template
            const copyBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('复制为自定义'))!;
            await act(async () => {
                copyBtn.click();
            });

            const nameInput = container.querySelector('input[aria-label="模板名称"]') as HTMLInputElement;
            expect(nameInput.value).toContain('副本');

            const createBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('创建规则模板'))!;
            await act(async () => {
                createBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/import-rules',
                'POST',
                expect.objectContaining({
                    name: '默认三节与超算历史规则（副本）',
                    rules: expect.objectContaining({
                        preconditions_headings: DEFAULT_IMPORT_RULE_CONFIG.preconditions_headings,
                    }),
                }),
            );
        });
    });

    describe('FE-2: PrdRequirementTreeSelect tri-state tree selection', () => {
        const REQS: PrdRequirementSummary[] = [
            {
                id: 'r1',
                req_code: 'AI-001',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '镜像管理',
                title: '构建自定义镜像',
                edit_status: 'published',
                implementation_status: 'implemented',
                latest_version_id: 'v1',
                latest_version_no: 1,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'r2',
                req_code: 'AI-002',
                product_line_id: 'ai',
                product_line_name: '智算平台',
                module_name: '开发环境',
                submodule_name: '镜像管理',
                title: '拉取公共镜像',
                edit_status: 'published',
                implementation_status: 'pending_confirmation',
                latest_version_id: 'v2',
                latest_version_no: 2,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'r3',
                req_code: 'HPC-001',
                product_line_id: 'hpc',
                product_line_name: '超算平台',
                module_name: '作业调度',
                submodule_name: '',
                title: '提交批处理作业',
                edit_status: 'published',
                implementation_status: 'not_developed',
                latest_version_id: 'v3',
                latest_version_no: 1,
                draft_count: 0,
                pending_items: [],
                dependencies: [],
                applicable_versions: [],
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        function Harness() {
            const [selected, setSelected] = useState<string[]>([]);
            return <PrdRequirementTreeSelect requirements={REQS} selectedIds={selected} onChange={setSelected} />;
        }

        it('supports tri-state indeterminate checkboxes, search auto-expand, and select-all/clear', async () => {
            await act(async () => {
                root.render(<Harness />);
            });

            // Expand all to access leaves
            const expandAllBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '全部展开')!;
            await act(async () => {
                expandAllBtn.click();
            });

            expect(container.textContent).toContain('镜像管理');
            expect(container.textContent).toContain('构建自定义镜像');
            expect(container.textContent).toContain('提交批处理作业');

            // Select only r1 -> parent line '智算平台' should become indeterminate and show 1/2
            const r1Check = container.querySelector('input[aria-label="选择 AI-001 构建自定义镜像"]') as HTMLInputElement;
            await act(async () => {
                r1Check.click();
            });

            const aiLineCheck = container.querySelector('input[aria-label="勾选 智算平台"]') as HTMLInputElement;
            expect(aiLineCheck.checked).toBe(false);
            expect(aiLineCheck.indeterminate).toBe(true);
            expect(container.querySelector('[data-testid="tree-count-line:ai"]')?.textContent).toBe('1/2');
            expect(container.querySelector('[data-testid="tree-selected-count"]')?.textContent).toBe('已选 1 条');

            // Clicking parent '智算平台' checks all children (2/2)
            await act(async () => {
                aiLineCheck.click();
            });
            expect(aiLineCheck.checked).toBe(true);
            expect(aiLineCheck.indeterminate).toBe(false);
            expect(container.querySelector('[data-testid="tree-count-line:ai"]')?.textContent).toBe('2/2');

            // Collapse all, then search '批处理' -> should auto-expand matching branch
            const collapseAllBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '全部收起')!;
            await act(async () => {
                collapseAllBtn.click();
            });
            const searchInput = container.querySelector('input[placeholder*="搜索编号"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(searchInput, '批处理');
            });
            expect(container.textContent).toContain('提交批处理作业');
            expect(container.textContent).not.toContain('构建自定义镜像');

            // Select all visible adds r3 -> total 3
            const selectAllBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '全选当前结果')!;
            await act(async () => {
                selectAllBtn.click();
            });
            expect(container.querySelector('[data-testid="tree-selected-count"]')?.textContent).toBe('已选 3 条');

            // Clear resets to 0
            const clearBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '清空')!;
            await act(async () => {
                clearBtn.click();
            });
            expect(container.querySelector('[data-testid="tree-selected-count"]')?.textContent).toBe('已选 0 条');
        });
    });

    describe('FE-3 & FE-4: PrdWorkspace TOC reorder, child section, immersive flow & focus mode', () => {
        const TOC_NODES: PrdTocNode[] = [
            {
                id: 'toc_sec_1',
                project_id: 'prj_001',
                parent_id: null,
                position: 0,
                node_kind: 'section',
                title: '1. 项目概述',
                item_id: null,
                free_content: docWithText('概述正文'),
                enabled: true,
                preset_key: 'overview',
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'toc_req_1',
                project_id: 'prj_001',
                parent_id: null,
                position: 1,
                node_kind: 'requirement',
                title: '2. 创建开发环境',
                item_id: 'item_1',
                free_content: docWithText(''),
                enabled: true,
                preset_key: '',
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        const WS_DATA: PrdWorkspaceData = {
            project: { id: 'prj_001', name: '智算一期', customer: '某研究院', platform_name: '智算平台' },
            workspace: {
                project_id: 'prj_001',
                document_title: '智算一期需求规格说明书',
                word_template_id: 'tpl_1',
                draft_revision: 4,
                updated_at: '2026-12-01T00:00:00Z',
            },
            can_edit: true,
            items: [],
            toc: TOC_NODES,
            latest_review: null,
        };

        const ITEM_DETAIL = {
            item: {
                id: 'item_1',
                project_id: 'prj_001',
                source_requirement_id: 'req_1',
                source_version_id: 'ver_1',
                source_version_no: 1,
                source_product_line_id: 'ai',
                source_req_code: 'AI-001',
                title: '创建开发环境',
                module_name: '开发环境',
                submodule_name: '',
                preconditions: docWithText('已登录系统'),
                description: docWithText('支持选择镜像创建开发环境'),
                constraints: docWithText('无'),
                pending_items: ['确认默认 GPU 配额'],
                implementation_status: 'implemented' as const,
                customized_fields: [],
                revision: 2,
                updated_at: '2026-12-01T00:00:00Z',
            },
            pinned_standard: { version_no: 1, source_filename: 'ai.docx', source_path: '2.1 创建开发环境' },
            latest_standard: { version_no: 2 },
            diff_vs_pinned: {},
            upgrade_diff: {
                from_version_no: 1,
                to_version_no: 2,
                fields: {
                    description: {
                        customized_in_project: false,
                        differs_from_latest: true,
                        project_text: '旧说明',
                        latest_text: '新标准说明',
                    },
                },
            },
        };

        it('reorders TOC nodes via /toc/reorder, creates child section under free section, and toggles drawer/TOC/focus mode', async () => {
            const reorderedToc = [
                { ...TOC_NODES[1], position: 0 },
                { ...TOC_NODES[0], position: 1 },
            ];
            const { api, sendSpy } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/projects/prj_001') return WS_DATA;
                    if (path === '/prd/projects/prj_001/items/item_1') return ITEM_DETAIL;
                    throw new Error(`Unexpected GET ${path}`);
                },
                send: (path, method) => {
                    if (path === '/prd/projects/prj_001/toc/reorder' && method === 'POST') {
                        return { toc: reorderedToc, draft_revision: 5 };
                    }
                    if (path === '/prd/projects/prj_001/toc' && method === 'POST') {
                        return {
                            node: {
                                id: 'toc_child_1',
                                project_id: 'prj_001',
                                parent_id: 'toc_sec_1',
                                position: 0,
                                node_kind: 'section',
                                title: '1.1 建设背景',
                                item_id: null,
                                free_content: docWithText(''),
                                enabled: true,
                                preset_key: '',
                                updated_at: '2026-12-01T00:00:00Z',
                            },
                        };
                    }
                    throw new Error(`Unexpected ${method} ${path}`);
                },
            });

            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            await act(async () => {
                root.render(<PrdWorkspace api={api} projectId="prj_001" onBack={vi.fn()} />);
            });
            await flush();

            // 1. Move first TOC node down via 「···」 more menu -> calls POST /toc/reorder
            const moreBtn = container.querySelector('[data-testid="toc-more-toc_sec_1"]') as HTMLButtonElement;
            await act(async () => {
                moreBtn.click();
            });
            const moveDownBtn = container.querySelector('button[aria-label="下移 1. 项目概述"]') as HTMLButtonElement;
            await act(async () => {
                moveDownBtn.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_001/toc/reorder', 'POST', {
                parent_id: null,
                ordered_node_ids: ['toc_req_1', 'toc_sec_1'],
            });

            // 2. Add child section under free section '1. 项目概述'
            const addChildBtn = container.querySelector('button[aria-label="在 1. 项目概述 下新增子章节"]') as HTMLButtonElement;
            await act(async () => {
                addChildBtn.click();
            });
            const childInput = container.querySelector('input[aria-label="子章节标题"]') as HTMLInputElement;
            setNativeValue(childInput, '1.1 建设背景');
            const confirmChildBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '确定')!;
            await act(async () => {
                confirmChildBtn.click();
            });
            await flush();
            expect(sendSpy).toHaveBeenCalledWith('/prd/projects/prj_001/toc', 'POST', {
                parent_id: 'toc_sec_1',
                title: '1.1 建设背景',
            });

            // 3. Switch to requirement item -> unified flow + sticky shared toolbar + collapsed right drawer by default
            const reqTocNode = container.querySelector('[data-testid="toc-node-toc_req_1"]') as HTMLDivElement;
            await act(async () => {
                reqTocNode.click();
            });
            await flush();

            expect(container.querySelector('[data-testid="prd-shared-toolbar"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="prd-unified-doc-flow"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="mock-rich-前提条件"]')?.getAttribute('data-hide-toolbar')).toBe('true');
            expect(container.querySelector('[data-testid="mock-rich-前提条件"]')?.getAttribute('data-autogrow')).toBe('true');

            // Compare panel is collapsed by default, opens when clicking status bar source pill
            expect(container.querySelector('[data-testid="prd-compare-panel"]')).toBeNull();
            const sourceTrigger = container.querySelector('[data-testid="prd-source-drawer-trigger"]') as HTMLButtonElement;
            expect(sourceTrigger.textContent).toContain('标准 v1 · 可升级');
            await act(async () => {
                sourceTrigger.click();
            });
            expect(container.querySelector('[data-testid="prd-compare-panel"]')).not.toBeNull();
            const closeDrawerBtn = container.querySelector('button[aria-label="关闭对照面板"]') as HTMLButtonElement;
            await act(async () => {
                closeDrawerBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-compare-panel"]')).toBeNull();

            // 4. Collapse and expand left TOC
            const collapseTocBtn = container.querySelector('button[aria-label="收起目录"]') as HTMLButtonElement;
            await act(async () => {
                collapseTocBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-toc-panel"]')).toBeNull();
            const expandTocBtn = container.querySelector('button[aria-label="展开目录"]') as HTMLButtonElement;
            await act(async () => {
                expandTocBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-toc-panel"]')).not.toBeNull();

            // 5. Enter focus mode and exit via Escape key
            const focusBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('专注'))!;
            await act(async () => {
                focusBtn.click();
            });
            expect(container.querySelector('[data-testid="prd-editor-shell"]')?.getAttribute('data-view')).toBe('focus');

            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            });
            expect(container.querySelector('[data-testid="prd-editor-shell"]')?.getAttribute('data-view')).toBe('normal');
        });

        it('renders table quickbar in PrdSharedToolbar when cursor is inside a table', async () => {
            const mergeCells = vi.fn().mockReturnValue({ run: vi.fn() });
            const deleteTable = vi.fn().mockReturnValue({ run: vi.fn() });
            const fakeEditor = {
                isActive: (name: string) => name === 'table',
                on: vi.fn(),
                off: vi.fn(),
                chain: () => ({
                    focus: () => ({
                        mergeCells,
                        deleteTable,
                        splitCell: () => ({ run: vi.fn() }),
                        addRowBefore: () => ({ run: vi.fn() }),
                        addRowAfter: () => ({ run: vi.fn() }),
                        deleteRow: () => ({ run: vi.fn() }),
                        addColumnBefore: () => ({ run: vi.fn() }),
                        addColumnAfter: () => ({ run: vi.fn() }),
                        deleteColumn: () => ({ run: vi.fn() }),
                    }),
                }),
            } as unknown as Editor;

            await act(async () => {
                root.render(<PrdSharedToolbar editor={fakeEditor} activeSectionLabel="需求说明" />);
            });

            const quickbar = container.querySelector('[data-testid="prd-table-quickbar"]');
            expect(quickbar).not.toBeNull();
            const mergeBtn = Array.from(quickbar!.querySelectorAll('button')).find((b) => b.textContent?.includes('合并单元格'))!;
            await act(async () => {
                mergeBtn.click();
            });
            expect(mergeCells).toHaveBeenCalledTimes(1);
        });
    });

    describe('FE-5: PrdImportReview & PrdLibrary visual fixes, Chinese states, filters, and outline sync', () => {
        const PRODUCT_LINES: PrdProductLine[] = [
            { id: 'ai', name: '智算平台', code_prefix: 'AI', position: 0, requirement_count: 1 },
        ];

        const RULE_TEMPLATES: PrdImportRuleTemplate[] = [
            {
                id: 'pir_builtin_default',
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
            {
                id: 'pir_custom_99',
                name: '超算历史规则',
                description: '',
                rules: DEFAULT_IMPORT_RULE_CONFIG,
                is_builtin: false,
                enabled: true,
                batch_count: 0,
                can_delete: true,
                created_by: 'admin',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        const CANDIDATES: PrdImportCandidate[] = [
            {
                id: 'c1',
                batch_id: 'b1',
                position: 0,
                title: '创建开发环境',
                module_name: '开发环境',
                submodule_name: '',
                source_path: '3.1 创建开发环境',
                source_locator: { body_index: 5 },
                mapping_mode: 'heading',
                implementation_status: 'implemented',
                target_req_id: null,
                matched_requirement: null,
                preconditions: docWithText('已登录'),
                description: docWithText('说明1'),
                constraints: docWithText('无'),
                pending_items: [],
                diagnostics: [],
                status: 'pending',
                published_req_id: null,
                published_version_id: null,
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'c2',
                batch_id: 'b1',
                position: 1,
                title: '镜像拉取管理',
                module_name: '开发环境',
                submodule_name: '镜像',
                source_path: '3.2 镜像拉取管理',
                source_locator: { body_index: 12 },
                mapping_mode: 'heading',
                implementation_status: 'pending_confirmation',
                target_req_id: null,
                matched_requirement: {
                    id: 'req_dup',
                    req_code: 'AI-009',
                    title: '镜像拉取管理',
                    module_name: '开发环境',
                    submodule_name: '镜像',
                    latest_version_no: 1,
                    edit_status: 'published',
                },
                preconditions: docWithText('已配置仓库'),
                description: docWithText('说明2'),
                constraints: docWithText('无'),
                pending_items: ['确认拉取超时时间'],
                diagnostics: [],
                status: 'pending',
                published_req_id: null,
                published_version_id: null,
                updated_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'c3',
                batch_id: 'b1',
                position: 2,
                title: '已发布条目',
                module_name: '开发环境',
                submodule_name: '',
                source_path: '3.3 已发布条目',
                source_locator: { body_index: 20 },
                mapping_mode: 'heading',
                implementation_status: 'not_developed',
                target_req_id: null,
                matched_requirement: null,
                preconditions: docWithText('无'),
                description: docWithText('说明3'),
                constraints: docWithText('无'),
                pending_items: [],
                diagnostics: [],
                status: 'published',
                published_req_id: 'req_pub',
                published_version_id: 'ver_pub',
                updated_at: '2026-12-01T00:00:00Z',
            },
        ];

        const BATCH_DETAIL: PrdImportBatch = {
            id: 'b1',
            product_line_id: 'ai',
            filename: '智算需规.docx',
            sha256: 'abc',
            bytes: 1024,
            parser_version: 'v1.2',
            state: 'partial',
            attempts: 1,
            error_code: null,
            error_message: null,
            created_by: 'admin',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
            rule_template_id: 'pir_custom_99',
            rule_template_name: '超算历史规则',
            candidate_count: 3,
            published_count: 1,
            diagnostics: [
                {
                    code: 'MISSING_PRECONDITIONS',
                    severity: 'WARNING',
                    message: '未检测到前提条件小节，已填充空模板',
                },
            ],
            outline: [
                { index: 0, level: 2, title: '创建开发环境', raw_title: '3.1 创建开发环境', path: '3.1 创建开发环境', locator: { body_index: 5 }, block_count: 3, preview: '说明1' },
                { index: 1, level: 2, title: '镜像拉取管理', raw_title: '3.2 镜像拉取管理', path: '3.2 镜像拉取管理', locator: { body_index: 12 }, block_count: 4, preview: '说明2' },
                { index: 2, level: 2, title: '已发布条目', raw_title: '3.3 已发布条目', path: '3.3 已发布条目', locator: { body_index: 20 }, block_count: 2, preview: '说明3' },
            ],
            candidates: CANDIDATES,
            existing_requirements: [],
        };

        it('hides duplicate back-to-library button in PrdLibrary when on import tab', async () => {
            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/product-lines') return PRODUCT_LINES;
                    if (path.startsWith('/prd/requirements')) return [];
                    if (path === '/prd/imports') return [];
                    if (path === '/prd/import-rules') return RULE_TEMPLATES;
                    return [];
                },
            });

            await act(async () => {
                root.render(<PrdLibrary api={api} actor={{ id: 'u1', username: 'admin', role: 'admin' }} />);
            });
            await flush();

            const importTab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Word 导入与审核'))!;
            await act(async () => {
                importTab.click();
            });
            await flush();

            expect(container.textContent).not.toContain('返回标准需求库');
        });

        it('localizes batch states and diagnostics, filters candidates, selects all pending, and syncs outline scroll', async () => {
            const scrollSpy = vi.fn();
            Element.prototype.scrollIntoView = scrollSpy;

            const { api } = makeMockApi({
                get: (path) => {
                    if (path === '/prd/imports') return [BATCH_DETAIL];
                    if (path === '/prd/imports/b1' || path === '/prd/imports/b2') return BATCH_DETAIL;
                    if (path === '/prd/import-rules') return RULE_TEMPLATES;
                    throw new Error(`Unexpected GET ${path}`);
                },
            });

            await act(async () => {
                root.render(<PrdImportReview api={api} productLines={PRODUCT_LINES} selectedLine="ai" />);
            });
            await flush();
            await flush();

            // Batch state localized & diagnostic collapsed by default; expands to show Chinese title without raw English code (V1.2.5 #14)
            expect(container.textContent).toContain(BATCH_STATE_LABELS.partial);
            expect(container.textContent).toContain('规则：超算历史规则');
            expect(container.textContent).toContain('1 条解析提示');
            const diagToggle = container.querySelector('[data-testid="prd-diag-bar"] button') as HTMLButtonElement;
            await act(async () => {
                diagToggle.click();
            });
            expect(container.textContent).toContain(DIAGNOSTIC_CODE_LABELS.MISSING_PRECONDITIONS);
            expect(container.textContent).not.toContain('MISSING_PRECONDITIONS');

            // Download links have prd-link-btn class (no underline)
            const templateLink = container.querySelector('a[href="/api/v1/prd/imports/template"]');
            expect(templateLink?.className).toContain('prd-link-btn');

            // Candidate 1 active -> outline 0 highlighted
            expect(container.querySelector('[data-testid="outline-item-0"]')?.getAttribute('data-active')).toBe('true');

            // Select all importable button toggles only directly importable c1 (excludes conflict c2 & published c3)
            const selectAllImportableBtn = () =>
                Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('全选可导入'))!;
            expect(selectAllImportableBtn().textContent).toContain('取消全选可导入');
            await act(async () => {
                selectAllImportableBtn().click();
            });
            expect(container.textContent).toContain('新建 0 · 更新 0 · 跳过 2');
            await act(async () => {
                selectAllImportableBtn().click();
            });
            expect(container.textContent).toContain('确认导入并发布');
            expect(container.textContent).toContain('新建 1 · 更新 0 · 跳过 1');

            // Filter to 疑似重复 -> only c2 remains in candidate list
            const dupFilter = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('疑似重复'))!;
            await act(async () => {
                dupFilter.click();
            });
            const candList = container.querySelector('.prd-list')!;
            expect(candList.textContent).toContain('镜像拉取管理');
            expect(candList.textContent).not.toContain('已发布条目');
            expect(candList.textContent).not.toContain('创建开发环境');

            // Selecting a rule template and uploading a DOCX passes rule_template_id in query params
            const ruleSelect = container.querySelector('select[aria-label="导入规则模板"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(ruleSelect, 'pir_custom_99');
            });
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
                new Response(JSON.stringify({ ...BATCH_DETAIL, id: 'b2', filename: 'new.docx' }), {
                    status: 202,
                    headers: { 'Content-Type': 'application/json' },
                }),
            );
            const fileInput = container.querySelector('input[type="file"][accept=".docx"]') as HTMLInputElement;
            const docxFile = new File([new Uint8Array([80, 75, 3, 4])], 'new.docx', {
                type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            });
            docxFile.arrayBuffer = vi.fn().mockResolvedValue(new Uint8Array([80, 75, 3, 4]).buffer);
            Object.defineProperty(fileInput, 'files', { value: [docxFile], configurable: true });
            await act(async () => {
                fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await flush();
            await flush();
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(String(fetchSpy.mock.calls[0][0])).toContain('rule_template_id=pir_custom_99');

            // Click c2 -> outline 1 highlighted and scrollIntoView called
            const c2Row = Array.from(container.querySelectorAll('.prd-row')).find((r) => r.textContent?.includes('镜像拉取管理')) as HTMLElement;
            await act(async () => {
                c2Row.click();
            });
            expect(findMatchingOutlineIndex(BATCH_DETAIL.outline, CANDIDATES[1])).toBe(1);
            expect(container.querySelector('[data-testid="outline-item-1"]')?.getAttribute('data-active')).toBe('true');
            expect(scrollSpy).toHaveBeenCalled();
        });
    });
});
