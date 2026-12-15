// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import { Api, ApiError } from '../api';
import { DialogProvider } from '../ui';
import PrdDocumentEditor from './PrdDocumentEditor';
import PrdEditorShell, {
    PRD_TOC_MAX_WIDTH,
    PRD_TOC_MIN_WIDTH,
    PRD_TOC_WIDTH_KEY,
    clampTocWidth,
    computeShellLayout,
    readStoredTocWidth,
    type PrdShellView,
} from './PrdEditorShell';
import { PrdLayoutProvider, usePrdAuthoringLayout, usePrdLayoutState } from './PrdLayoutContext';
import PrdLibrary from './PrdLibrary';
import PrdSharedToolbar from './PrdSharedToolbar';
import {
    canonicalSerialize,
    normalizeRichDoc,
    useCtrlSaveShortcut,
    usePrdEditorSession,
} from './usePrdEditorSession';
import { uploadPrdImageFile } from './prdAssets';
import type { PrdProductLine, PrdRequirementDetail, PrdRequirementSummary, RichDoc } from './types';
import { EMPTY_RICH_DOC } from './types';

vi.mock('./prdAssets', () => ({
    extractClipboardImageFiles: vi.fn(() => []),
    uploadPrdImageFile: vi.fn(),
}));

const docWithText = (text: string): RichDoc => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
});

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
    const proto =
        el instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function flush() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('PRD Document Editor Wave 1 (Session, Shared Editor, Shell & PrdLibrary 82vw Drawer)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        window.localStorage.clear();
        vi.clearAllMocks();
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.querySelectorAll('[data-prd-leave-modal-root="true"]').forEach((n) => n.remove());
    });

    describe('1. usePrdEditorSession & useCtrlSaveShortcut', () => {
        it('normalizes empty RichDoc variants so freshly opened documents are never dirty', () => {
            const nullishVariants = [null, undefined];
            for (const v of nullishVariants) {
                expect(normalizeRichDoc(v)).toEqual(EMPTY_RICH_DOC);
            }
            const docVariants: RichDoc[] = [
                { type: 'doc' },
                { type: 'doc', content: [] },
                { type: 'doc', content: [{ type: 'paragraph' }] },
                { type: 'doc', content: [{ type: 'paragraph', content: [] }] },
            ];
            for (const v of docVariants) {
                expect(normalizeRichDoc(v)).toEqual(EMPTY_RICH_DOC);
                expect(canonicalSerialize({ doc: v })).toBe(canonicalSerialize({ doc: EMPTY_RICH_DOC }));
            }
        });

        it('handles dirty -> saving -> clean, single in-flight save, and keeps edits typed during save (E05)', async () => {
            type FormVal = { title: string; body: RichDoc };
            let latestSession: ReturnType<typeof usePrdEditorSession<FormVal>> | null = null;

            function Harness({ entityKey, initialValue }: { entityKey: string; initialValue: FormVal }) {
                latestSession = usePrdEditorSession<FormVal>({
                    entityKey,
                    initialValue,
                    initialRevision: 1,
                });
                return <div data-status={latestSession.status}>{latestSession.value.title}</div>;
            }

            await act(async () => {
                root.render(<Harness entityKey="item-1" initialValue={{ title: 'A', body: EMPTY_RICH_DOC }} />);
            });
            expect(latestSession!.status).toBe('clean');
            expect(latestSession!.isDirty).toBe(false);

            // Edit to A1 -> dirty
            await act(async () => {
                latestSession!.updateValue((prev) => ({ ...prev, title: 'A1' }));
            });
            expect(latestSession!.status).toBe('dirty');
            expect(latestSession!.isDirty).toBe(true);

            // Start slow save
            let resolveSave!: () => void;
            const savePromise = new Promise<void>((r) => {
                resolveSave = r;
            });

            let p1!: Promise<unknown>;
            let p2!: Promise<unknown>;
            await act(async () => {
                p1 = latestSession!.runSave(async ({ snapshot }) => {
                    await savePromise;
                    return { baseline: snapshot, revision: 2 };
                });
                // Second concurrent save on same entity must be skipped
                p2 = latestSession!.runSave(async () => ({ revision: 3 }));
            });
            expect(await p2).toEqual({ ok: false, skipped: true });
            expect(latestSession!.status).toBe('saving');

            // User continues typing B while save A1 is in flight
            await act(async () => {
                latestSession!.updateValue((prev) => ({ ...prev, title: 'A1+B' }));
            });

            // Save A1 resolves -> baseline & revision updated to 2, local value stays A1+B, status stays dirty!
            await act(async () => {
                resolveSave();
                await p1;
            });
            expect(latestSession!.value.title).toBe('A1+B');
            expect(latestSession!.baseline.title).toBe('A1');
            expect(latestSession!.revision).toBe(2);
            expect(latestSession!.status).toBe('dirty');
            expect(latestSession!.lastSavedAt).not.toBeNull();

            // Next save with no further edits -> transitions to clean
            await act(async () => {
                await latestSession!.runSave(async ({ snapshot }) => ({ baseline: snapshot, revision: 3 }));
            });
            expect(latestSession!.status).toBe('clean');
            expect(latestSession!.revision).toBe(3);
            expect(latestSession!.isDirty).toBe(false);
        });

        it('preserves local edits and enters conflict status on 409 error', async () => {
            let latestSession: ReturnType<typeof usePrdEditorSession<{ title: string }>> | null = null;
            function Harness() {
                latestSession = usePrdEditorSession({ entityKey: 'item-conflict', initialValue: { title: 'V1' } });
                return null;
            }
            await act(async () => {
                root.render(<Harness />);
            });
            await act(async () => {
                latestSession!.updateValue({ title: 'Local Edit' });
            });
            await act(async () => {
                const res = await latestSession!.runSave(async () => {
                    throw new ApiError('PRD_VERSION_CONFLICT', 409, '服务端已更新');
                });
                expect(res.ok).toBe(false);
                if (!res.ok) expect(res.conflict).toBe(true);
            });
            expect(latestSession!.status).toBe('conflict');
            expect(latestSession!.value.title).toBe('Local Edit');
        });

        it('ignores stale save response after switching entityKey', async () => {
            let latestSession: ReturnType<typeof usePrdEditorSession<{ title: string }>> | null = null;
            function Harness({ entityKey, title }: { entityKey: string; title: string }) {
                latestSession = usePrdEditorSession({ entityKey, initialValue: { title } });
                return null;
            }
            await act(async () => {
                root.render(<Harness entityKey="ent-1" title="One" />);
            });
            let resolveSave!: () => void;
            const saveP = new Promise<void>((r) => {
                resolveSave = r;
            });
            let runP!: Promise<unknown>;
            await act(async () => {
                latestSession!.updateValue({ title: 'One-Edited' });
                runP = latestSession!.runSave(async ({ snapshot }) => {
                    await saveP;
                    return { baseline: snapshot, revision: 9 };
                });
            });
            // Switch to ent-2 before ent-1 save resolves
            await act(async () => {
                root.render(<Harness entityKey="ent-2" title="Two" />);
            });
            await act(async () => {
                resolveSave();
                const res = await runP;
                expect(res).toEqual({ ok: false, stale: true });
            });
            expect(latestSession!.value.title).toBe('Two');
            expect(latestSession!.status).toBe('clean');
        });

        it('triggers Ctrl/Cmd+S only when enabled and not composing IME, and never publishes', async () => {
            const onSave = vi.fn();
            function Harness({ enabled }: { enabled: boolean }) {
                useCtrlSaveShortcut(enabled, onSave);
                return null;
            }
            await act(async () => {
                root.render(<Harness enabled />);
            });

            // Normal Ctrl+S triggers save
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
            });
            expect(onSave).toHaveBeenCalledTimes(1);

            // IME composing Ctrl+S is ignored
            await act(async () => {
                const ev = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
                Object.defineProperty(ev, 'isComposing', { value: true });
                window.dispatchEvent(ev);
            });
            expect(onSave).toHaveBeenCalledTimes(1);
        });

        it('supports 3-choice confirmLeaveIfDirty (保存后继续 / 放弃修改 / 取消)', async () => {
            let latestSession: ReturnType<typeof usePrdEditorSession<{ title: string }>> | null = null;
            function Harness() {
                latestSession = usePrdEditorSession({ entityKey: 'leave-1', initialValue: { title: 'Init' } });
                return null;
            }
            await act(async () => {
                root.render(<Harness />);
            });
            await act(async () => {
                latestSession!.updateValue({ title: 'Changed' });
            });

            // 1. Cancel -> returns false
            const cancelDialog = {
                confirm: vi.fn(),
                chooseLeave: vi.fn().mockResolvedValue('cancel'),
            };
            const onSave = vi.fn().mockResolvedValue(true);
            expect(await latestSession!.confirmLeaveIfDirty(cancelDialog, onSave)).toBe(false);
            expect(onSave).not.toHaveBeenCalled();

            // 2. Discard -> returns true without saving
            const discardDialog = {
                confirm: vi.fn(),
                chooseLeave: vi.fn().mockResolvedValue('discard'),
            };
            expect(await latestSession!.confirmLeaveIfDirty(discardDialog, onSave)).toBe(true);
            expect(onSave).not.toHaveBeenCalled();

            // 3. Save & continue -> saves and returns true when clean
            const saveDialog = {
                confirm: vi.fn(),
                chooseLeave: vi.fn().mockResolvedValue('save'),
            };
            const realSave = vi.fn(async () => {
                await latestSession!.runSave(async ({ snapshot }) => ({ baseline: snapshot }));
                return true;
            });
            await act(async () => {
                expect(await latestSession!.confirmLeaveIfDirty(saveDialog, realSave)).toBe(true);
            });
            expect(realSave).toHaveBeenCalledTimes(1);
        });
    });

    describe('2. PrdDocumentEditor & PrdSharedToolbar', () => {
        it('renders 3 fixed non-editable headings in order, hides toolbar & placeholder in readonly, and hides image hint without uploadScope', async () => {
            const onSectionChange = vi.fn();
            await act(async () => {
                root.render(
                    <PrdDocumentEditor
                        entityKey="doc-1"
                        values={{
                            preconditions: EMPTY_RICH_DOC,
                            description: EMPTY_RICH_DOC,
                            constraints: EMPTY_RICH_DOC,
                        }}
                        editable
                        onSectionChange={onSectionChange}
                    />,
                );
            });

            const headings = Array.from(container.querySelectorAll('.prd-doc-section-title')).map((el) =>
                el.textContent?.trim(),
            );
            expect(headings).toEqual(['一、前提条件', '二、需求说明', '三、约束及异常管理']);

            // Single shared toolbar visible, NO image button, NO Ctrl+V screenshot hint when uploadScope is absent
            const toolbars = container.querySelectorAll('[data-testid="prd-shared-toolbar"]');
            expect(toolbars.length).toBe(1);
            expect(toolbars[0].textContent).not.toContain('插图');
            expect(toolbars[0].textContent).not.toContain('Ctrl+V');

            // Placeholder shown via data attribute in editable empty state
            const contents = Array.from(container.querySelectorAll('.prd-rich-content'));
            expect(contents.length).toBe(3);
            expect(contents[0].getAttribute('data-placeholder')).toContain('前提条件');

            // Switch to read-only -> no toolbar, no placeholder
            await act(async () => {
                root.render(
                    <PrdDocumentEditor
                        entityKey="doc-1"
                        values={{
                            preconditions: EMPTY_RICH_DOC,
                            description: EMPTY_RICH_DOC,
                            constraints: EMPTY_RICH_DOC,
                        }}
                        editable={false}
                        onSectionChange={onSectionChange}
                    />,
                );
            });
            expect(container.querySelector('[data-testid="prd-shared-toolbar"]')).toBeNull();
            const roContents = Array.from(container.querySelectorAll('.prd-rich-content'));
            expect(roContents.every((c) => c.getAttribute('data-placeholder') === '')).toBe(true);
        });

        it('prevents async image upload from cross-writing into a switched entity (E08)', async () => {
            let resolveUpload!: (val: { id: string; src: string; caption: string }) => void;
            vi.mocked(uploadPrdImageFile).mockImplementation(
                () =>
                    new Promise((r) => {
                        resolveUpload = r;
                    }) as never,
            );

            const insertContent = vi.fn(() => ({ run: vi.fn() }));
            const mockEditor = {
                isDestroyed: false,
                isEditable: true,
                on: vi.fn(),
                off: vi.fn(),
                isActive: vi.fn(() => false),
                chain: vi.fn(() => ({
                    focus: vi.fn(() => ({ insertContent })),
                })),
            } as unknown as Editor;

            await act(async () => {
                root.render(
                    <PrdSharedToolbar
                        editor={mockEditor}
                        entityKey="entity-A"
                        uploadScope={{ kind: 'standard', id: 'req_1' }}
                        activeSectionLabel="需求说明"
                    />,
                );
            });

            expect(container.textContent).toContain('支持 Ctrl+V 粘贴截图');
            const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
            expect(fileInput).not.toBeNull();

            const file = new File(['png'], 'shot.png', { type: 'image/png' });
            Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
            await act(async () => {
                fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            });

            // Switch to entity-B BEFORE upload finishes
            await act(async () => {
                root.render(
                    <PrdSharedToolbar
                        editor={mockEditor}
                        entityKey="entity-B"
                        uploadScope={{ kind: 'standard', id: 'req_2' }}
                        activeSectionLabel="需求说明"
                    />,
                );
            });

            // Upload from entity-A resolves -> must NOT insert into entity-B!
            await act(async () => {
                resolveUpload({ id: 'pas_1', src: 'prd-asset://pas_1', caption: 'shot.png' });
            });
            await flush();
            expect(insertContent).not.toHaveBeenCalled();
        });
    });

    describe('3. PrdLayoutContext & PrdEditorShell', () => {
        it('registers authoring layout and automatically cleans up on unmount', async () => {
            let activeState = false;
            function Observer() {
                const { isAuthoringActive } = usePrdLayoutState();
                activeState = isAuthoringActive;
                return <div data-active={isAuthoringActive ? 'true' : 'false'} />;
            }
            function Workspace({ active }: { active: boolean }) {
                usePrdAuthoringLayout(active, { projectId: 'p1', projectName: 'Demo' });
                return <div>workspace</div>;
            }

            await act(async () => {
                root.render(
                    <PrdLayoutProvider>
                        <Observer />
                        <Workspace active />
                    </PrdLayoutProvider>,
                );
            });
            expect(activeState).toBe(true);

            // Unmount workspace -> layout state automatically resets to false
            await act(async () => {
                root.render(
                    <PrdLayoutProvider>
                        <Observer />
                    </PrdLayoutProvider>,
                );
            });
            expect(activeState).toBe(false);
        });

        it('computes responsive breakpoints correctly and clamps stored TOC width', () => {
            window.localStorage.setItem(PRD_TOC_WIDTH_KEY, '999');
            expect(readStoredTocWidth()).toBe(PRD_TOC_MAX_WIDTH);
            window.localStorage.setItem(PRD_TOC_WIDTH_KEY, '50');
            expect(readStoredTocWidth()).toBe(PRD_TOC_MIN_WIDTH);
            expect(clampTocWidth(NaN)).toBe(280);

            // 1440px compare mode: 280 + 10 + 760 + 360 = 1410 <= 1440 -> both TOC & Ref inline
            const wideCompare = computeShellLayout({
                containerWidth: 1440,
                view: 'compare',
                userTocCollapsed: false,
                tocWidth: 280,
                hasToc: true,
                hasReference: true,
            });
            expect(wideCompare.showTocInline).toBe(true);
            expect(wideCompare.showRefInline).toBe(true);
            expect(wideCompare.refAsOverlay).toBe(false);

            // 1200px compare mode: collapses TOC first so editor keeps >= 760px with inline ref (40 + 760 + 360 = 1160 <= 1200)
            const medCompare = computeShellLayout({
                containerWidth: 1200,
                view: 'compare',
                userTocCollapsed: false,
                tocWidth: 280,
                hasToc: true,
                hasReference: true,
            });
            expect(medCompare.showTocInline).toBe(false);
            expect(medCompare.showTocCollapsedRail).toBe(true);
            expect(medCompare.showRefInline).toBe(true);

            // 1024px compare mode (< 1100): TOC collapsed AND ref becomes overlay
            const narrowCompare = computeShellLayout({
                containerWidth: 1024,
                view: 'compare',
                userTocCollapsed: false,
                tocWidth: 280,
                hasToc: true,
                hasReference: true,
            });
            expect(narrowCompare.isCompact).toBe(true);
            expect(narrowCompare.showTocInline).toBe(false);
            expect(narrowCompare.refAsOverlay).toBe(true);

            // 640px (< 768): mobile mode -> TOC as overlay
            const mobileLayout = computeShellLayout({
                containerWidth: 640,
                view: 'normal',
                userTocCollapsed: false,
                tocWidth: 280,
                hasToc: true,
                hasReference: true,
            });
            expect(mobileLayout.isMobile).toBe(true);
            expect(mobileLayout.tocAsOverlay).toBe(true);
        });

        it('supports keyboard-adjustable splitter and layered Escape (overlay -> focus -> drawer)', async () => {
            Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
            const onViewChange = vi.fn();
            const onEscapeDrawer = vi.fn();

            function ShellHarness({ view }: { view: PrdShellView }) {
                return (
                    <PrdEditorShell
                        view={view}
                        onViewChange={onViewChange}
                        onEscapeDrawer={onEscapeDrawer}
                        projectBar={<div>Project</div>}
                        requirementBar={<div>Req</div>}
                        toc={<div>TOC</div>}
                        referencePanel={<div>Ref</div>}
                        statusBar={<div>Status</div>}
                    >
                        <div>Body</div>
                    </PrdEditorShell>
                );
            }

            await act(async () => {
                root.render(<ShellHarness view="normal" />);
            });

            const splitter = container.querySelector('[data-testid="prd-shell-splitter"]') as HTMLElement;
            expect(splitter).not.toBeNull();
            expect(splitter.getAttribute('aria-valuenow')).toBe('280');

            // ArrowRight +8px
            await act(async () => {
                splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            });
            expect(splitter.getAttribute('aria-valuenow')).toBe('288');
            expect(window.localStorage.getItem(PRD_TOC_WIDTH_KEY)).toBe('288');

            // Home -> 220px, End -> 420px
            await act(async () => {
                splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
            });
            expect(splitter.getAttribute('aria-valuenow')).toBe('220');
            await act(async () => {
                splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
            });
            expect(splitter.getAttribute('aria-valuenow')).toBe('420');

            // Focus mode -> Escape exits focus without calling onEscapeDrawer
            await act(async () => {
                root.render(<ShellHarness view="focus" />);
            });
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onViewChange).toHaveBeenCalledWith('normal');
            expect(onEscapeDrawer).not.toHaveBeenCalled();

            // Normal mode -> Escape invokes onEscapeDrawer
            await act(async () => {
                root.render(<ShellHarness view="normal" />);
            });
            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onEscapeDrawer).toHaveBeenCalledTimes(1);
        });
    });

    describe('4. PrdLibrary 82vw drawer refactor', () => {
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
                title: '创建及查看 Notebook',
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
                        preconditions: docWithText('已登录工作空间'),
                        description: docWithText('支持选择镜像创建 Notebook'),
                        constraints: docWithText('单用户最多 5 个实例'),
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

        it('supports compact meta summary, collapsible more-props, Ctrl+S draft-only save, and dirty leave guard on next item', async () => {
            const sendSpy = vi.fn(async (path: string, method: string, body?: unknown) => {
                if (path === '/prd/requirements/req_1/draft' && method === 'PUT') {
                    const p = body as Record<string, unknown>;
                    const base = makeDetail(REQS[0]);
                    const draftVer = {
                        ...base.versions[0],
                        id: 'ver_draft_1',
                        version_no: 2,
                        status: 'draft' as const,
                        title: String(p.title || base.title),
                    };
                    return { draft: draftVer, requirement: { ...base, versions: [draftVer, base.versions[0]] } };
                }
                throw new Error(`Unexpected ${method} ${path}`);
            });

            const api = {
                get: vi.fn(async (path: string) => {
                    if (path === '/prd/product-lines') return LINES;
                    if (path.startsWith('/prd/requirements/req_1')) return makeDetail(REQS[0]);
                    if (path.startsWith('/prd/requirements/req_2')) return makeDetail(REQS[1]);
                    if (path.startsWith('/prd/requirements')) return REQS;
                    throw new Error(`Unexpected GET ${path}`);
                }),
                send: sendSpy,
            } as unknown as Api;

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <PrdLibrary api={api} actor={{ id: 'u1', username: 'editor', role: 'editor' }} />
                    </DialogProvider>,
                );
            });
            await flush();

            // Open req_1
            await act(async () => {
                (container.querySelector('[data-testid="prd-library-row-req_1"]') as HTMLElement).click();
            });
            await flush();

            // Read-only view: compact meta summary present, more-props collapsed by default, NO toolbar
            expect(container.querySelector('[data-testid="prd-lib-meta-summary"]')).not.toBeNull();
            const moreProps = container.querySelector('[data-testid="prd-lib-more-props"]') as HTMLElement;
            expect(moreProps.hidden).toBe(true);
            expect(container.querySelector('[data-testid="prd-shared-toolbar"]')).toBeNull();

            // Expand 更多属性
            const moreBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('更多属性'),
            ) as HTMLButtonElement;
            await act(async () => {
                moreBtn.click();
            });
            expect(moreProps.hidden).toBe(false);

            // Enter edit mode -> single shared toolbar appears
            const editBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.trim() === '编辑',
            ) as HTMLButtonElement;
            await act(async () => {
                editBtn.click();
            });
            await flush();
            expect(container.querySelectorAll('[data-testid="prd-shared-toolbar"]').length).toBe(1);

            // Modify title -> shows 未保存 badge -> Ctrl+S triggers ONLY draft PUT (never save-and-publish!)
            const titleInput = container.querySelector('input[aria-label="子功能名称"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(titleInput, '创建及查看 Notebook（草稿更新）');
            });
            expect(container.textContent).toContain('未保存');

            await act(async () => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/prd/requirements/req_1/draft',
                'PUT',
                expect.objectContaining({ title: '创建及查看 Notebook（草稿更新）' }),
            );
            expect(sendSpy).not.toHaveBeenCalledWith(
                '/prd/requirements/req_1/save-and-publish',
                'POST',
                expect.anything(),
            );

            // Edit again -> click 下一条 -> 3-choice leave dialog appears; click 取消 stays on req_1
            await act(async () => {
                setNativeValue(titleInput, '创建及查看 Notebook（未保存2）');
            });
            const nextBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('下一条'),
            ) as HTMLButtonElement;
            await act(async () => {
                nextBtn.click();
            });
            await flush();

            const leaveDialog = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]') as HTMLElement;
            expect(leaveDialog).not.toBeNull();
            expect(leaveDialog.textContent).toContain('保存后继续');
            expect(leaveDialog.textContent).toContain('放弃修改');
            expect(leaveDialog.textContent).toContain('取消');

            // Click 取消 -> remains on req_1
            const cancelBtn = Array.from(leaveDialog.querySelectorAll('button')).find((b) =>
                b.textContent?.trim() === '取消',
            ) as HTMLButtonElement;
            await act(async () => {
                cancelBtn.click();
            });
            await flush();
            expect(container.textContent).toContain('AI-001 · 创建及查看 Notebook');
        });
    });
});
