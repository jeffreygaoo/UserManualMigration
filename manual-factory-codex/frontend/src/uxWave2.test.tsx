// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatHash, parseHash, routesEqual } from './router';
import App from './App';
import Editor from './Editor';
import Exports from './Exports';
import { Api } from './api';
import { DialogProvider, ToastProvider } from './ui';
import type { Actor, DocumentData, Project, Tree, UnifiedProjectOverview } from './types';

vi.mock('./RichEditor', () => ({
    default: ({ value }: { value: string }) => <div data-testid="mock-rich-editor">{value}</div>,
}));

vi.mock('./ChapterComparison', () => ({
    default: () => <div data-testid="mock-chapter-comparison" />,
}));

vi.mock('./ChangeSummary', () => ({
    default: () => <div data-testid="mock-change-summary" />,
}));

vi.mock('./AdminOverview', () => ({
    default: () => <div data-testid="mock-admin-overview" />,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setNativeValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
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

const ADMIN: Actor = { id: 'u_admin', username: 'admin', role: 'admin' };

const SAMPLE_PROJECT: Project = {
    id: 'p1',
    owner: 'u_admin',
    creator_name: 'admin',
    name: '示例云平台手册',
    customer: '星河客户',
    platform_name: '智算平台',
    baseline_id: 'b1',
    status: 'draft',
    edit_version: 3,
    updated_at: '2026-12-10T10:00:00Z',
    can_write: true,
    config: {
        name: '示例云平台手册',
        baseline_id: 'b1',
        variables: {},
        remove_modules: [],
        operations: [],
    },
};

const SAMPLE_OVERVIEW: UnifiedProjectOverview = {
    id: 'p1',
    owner: 'u_admin',
    creator_name: 'admin',
    name: '示例云平台手册',
    customer: '星河客户',
    platform_name: '智算平台',
    status: 'draft',
    project_kind: 'standard',
    baseline_id: 'b1',
    edit_version: 3,
    can_write: true,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T10:00:00Z',
    can_manage_members: true,
    can_delete: true,
    member_count: 1,
    workspaces: {
        manual: { enabled: true, baseline_id: 'b1', edit_version: 3 },
        prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
    },
};

const SAMPLE_TREE: Tree = {
    edit_version: 3,
    modules: [
        {
            name: 'guide',
            documents: [
                {
                    id: 'guide/start',
                    title: '快速入门',
                    slug: '/guide/start',
                    file: 'docs/guide/start.md',
                    state: 'inherited',
                },
                {
                    id: 'guide/advanced',
                    title: '高级配置',
                    slug: '/guide/advanced',
                    file: 'docs/guide/advanced.md',
                    state: 'overridden',
                },
            ],
        },
    ],
};

function makeDoc(docId: string, title: string): DocumentData {
    return {
        doc_id: docId,
        baseline_content: `---\ntitle: ${title}\n---\n\n标准内容`,
        final_content: `---\ntitle: ${title}\n---\n\n正文内容 ${title}`,
        draft_content: null,
        removed: false,
        edit_version: 3,
        last_saved_at: '2026-12-10T10:00:00Z',
    };
}

describe('V1.2.4 UX Wave 2 (UX-01 ~ UX-03)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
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
        vi.restoreAllMocks();
    });

    describe('UX-01: Hash URL router (router.ts + App.tsx + ProjectHub + Editor)', () => {
        it('parses and formats all supported routes including slash docId and unknown hash fallback', () => {
            expect(parseHash('')).toEqual({ page: 'projects' });
            expect(parseHash('#/projects')).toEqual({ page: 'projects' });
            expect(parseHash('#/unknown/path')).toEqual({ page: 'projects' });

            expect(parseHash('#/projects/p1/prd')).toEqual({
                page: 'project-hub',
                projectId: 'p1',
                projectTab: 'prd',
            });
            expect(parseHash('#/projects/p1/settings')).toEqual({
                page: 'project-hub',
                projectId: 'p1',
                projectTab: 'settings',
            });
            expect(parseHash('#/projects/p1/manual')).toEqual({
                page: 'project-hub',
                projectId: 'p1',
                projectTab: 'manual',
            });

            const docRoute = {
                page: 'project-hub' as const,
                projectId: 'p1',
                projectTab: 'manual' as const,
                docId: 'guide/getting-started',
            };
            const serialized = formatHash(docRoute);
            expect(serialized).toBe('#/projects/p1/manual/docs/guide%2Fgetting-started');
            expect(parseHash(serialized)).toEqual(docRoute);
            expect(routesEqual(parseHash(serialized), docRoute)).toBe(true);

            // Also parses unencoded slashes gracefully
            expect(parseHash('#/projects/p1/manual/docs/guide/getting-started')).toEqual(docRoute);

            // Static pages & material projects
            for (const staticPage of [
                'prd-library',
                'prd-dictionary',
                'sources',
                'word-templates',
                'git-settings',
                'ai-settings',
                'users',
                'account',
                'help',
                'material-projects',
                'materials',
            ] as const) {
                expect(parseHash(`#/${staticPage}`)).toEqual({ page: staticPage });
                expect(formatHash({ page: staticPage })).toBe(`#/${staticPage}`);
            }

            expect(parseHash('#/material-projects/mp-1')).toEqual({
                page: 'material-editor',
                projectId: 'mp-1',
            });
            expect(formatHash({ page: 'material-editor', projectId: 'mp-1' })).toBe('#/material-projects/mp-1');
        });

        it('restores project, tab and docId from initial hash, supports hashchange navigation and unsaved guard', async () => {
            window.history.replaceState(null, '', '#/projects/p1/manual/docs/guide%2Fadvanced');

            vi.spyOn(Api.prototype, 'get').mockImplementation(async (path: string) => {
                if (path === '/me') return ADMIN as never;
                if (path === '/runtime/capabilities')
                    return { material_enabled: false, prd_enabled: true, compat_readonly: false } as never;
                if (path === '/projects/p1/overview') return SAMPLE_OVERVIEW as never;
                if (path === '/projects/p1') return SAMPLE_PROJECT as never;
                if (path === '/baselines/b1/summary')
                    return { id: 'b1', base_url: '/', package: { docusaurus: '3.0.0' } } as never;
                if (path === '/projects/p1/assets/catalog') return [] as never;
                if (path === '/projects/p1/tree') return SAMPLE_TREE as never;
                if (path === '/projects/p1/docs/guide/advanced') return makeDoc('guide/advanced', '高级配置') as never;
                if (path === '/projects/p1/docs/guide/start') return makeDoc('guide/start', '快速入门') as never;
                if (path === '/ai/config') return { configured: true } as never;
                if (path === '/projects') return [] as never;
                if (path === '/baselines') return [] as never;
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
            await waitForCondition(
                () => container.querySelector('.document-title h2')?.textContent === '高级配置',
            );

            // Restored directly to ProjectHub -> manual tab -> doc "高级配置"
            expect(container.querySelector('[data-testid="project-hub"]')).not.toBeNull();
            expect(container.querySelector('.document-title h2')?.textContent).toBe('高级配置');
            expect(window.location.hash).toBe('#/projects/p1/manual/docs/guide%2Fadvanced');

            // Simulate unsaved changes and browser back via hashchange -> confirm dialog intercepts
            window.onbeforeunload = () => 'unsaved';
            await act(async () => {
                window.history.replaceState(null, '', '#/sources');
                window.dispatchEvent(new Event('hashchange'));
            });
            await flush();

            const confirmDialog = container.querySelector('[role="dialog"][aria-label="离开编辑器"]');
            expect(confirmDialog).not.toBeNull();

            // User cancels -> hash reverts to original doc route and stays on ProjectHub
            const cancelBtn = Array.from(confirmDialog!.querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '取消',
            ) as HTMLButtonElement;
            await act(async () => {
                cancelBtn.click();
            });
            await flush();

            expect(window.location.hash).toBe('#/projects/p1/manual/docs/guide%2Fadvanced');
            expect(container.querySelector('[data-testid="project-hub"]')).not.toBeNull();

            // Now clear unsaved guard and navigate via hashchange to another chapter -> switches chapter
            window.onbeforeunload = null;
            await act(async () => {
                window.history.replaceState(null, '', '#/projects/p1/manual/docs/guide%2Fstart');
                window.dispatchEvent(new Event('hashchange'));
            });
            await waitForCondition(
                () => container.querySelector('.document-title h2')?.textContent === '快速入门',
            );

            expect(container.querySelector('.document-title h2')?.textContent).toBe('快速入门');
            expect(window.location.hash).toBe('#/projects/p1/manual/docs/guide%2Fstart');
        });
    });

    describe('UX-02: Editor top bar 4 structured groups & DropdownMenu', () => {
        it('renders 3 dropdown menus + single primary Check & Export button + Help, with Escape & outside click close, and removes inline DeliveryPanel', async () => {
            const api = new Api();
            vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
                if (path === '/projects/p1') return SAMPLE_PROJECT as never;
                if (path === '/baselines/b1/summary')
                    return { id: 'b1', base_url: '/', package: { docusaurus: '3.0.0' } } as never;
                if (path === '/projects/p1/assets/catalog') return [] as never;
                if (path === '/projects/p1/tree') return SAMPLE_TREE as never;
                if (path === '/projects/p1/docs/guide/start') return makeDoc('guide/start', '快速入门') as never;
                if (path === '/ai/config') return { configured: true } as never;
                return [] as never;
            });

            const onHelp = vi.fn();
            await act(async () => {
                root.render(
                    <ToastProvider>
                        <DialogProvider>
                            <Editor
                                api={api}
                                projectId="p1"
                                onBack={() => {}}
                                onManageTemplates={() => {}}
                                onManageAI={() => {}}
                                onHelp={onHelp}
                            />
                        </DialogProvider>
                    </ToastProvider>,
                );
            });
            await flush();

            const actions = container.querySelector('.heading-actions') as HTMLElement;
            expect(actions).not.toBeNull();

            // Exactly 1 primary button ("检查与导出")
            const primaryBtns = actions.querySelectorAll('button.button.primary');
            expect(primaryBtns.length).toBe(1);
            expect(primaryBtns[0].textContent).toContain('检查与导出');

            // 3 dropdown triggers
            const triggers = Array.from(actions.querySelectorAll('button.dropdown-trigger'));
            expect(triggers.map((b) => b.textContent?.trim())).toEqual(['AI 写作', '内容工具', '项目设置']);

            // No inline DeliveryPanel above document body
            expect(container.querySelector('.delivery-panel')).toBeNull();
            expect(container.textContent).not.toContain('交付版本与质量报告');

            // Open "AI 写作" dropdown -> shows 4 items -> Escape closes it
            const aiTrigger = triggers[0] as HTMLButtonElement;
            await act(async () => {
                aiTrigger.click();
            });
            expect(aiTrigger.getAttribute('aria-expanded')).toBe('true');
            const aiMenu = container.querySelector('[role="menu"][aria-label="AI 写作"]') as HTMLElement;
            expect(aiMenu).not.toBeNull();
            const aiItems = Array.from(aiMenu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent?.trim());
            expect(aiItems).toEqual(['AI 新增文章', 'AI 批量改写', 'AI 草稿', 'AI 服务设置']);

            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(aiTrigger.getAttribute('aria-expanded')).toBe('false');
            expect(container.querySelector('[role="menu"]')).toBeNull();

            // Open "内容工具" dropdown -> toggle highQuality -> outside click closes
            const toolsTrigger = triggers[1] as HTMLButtonElement;
            await act(async () => {
                toolsTrigger.click();
            });
            const toolsMenu = container.querySelector('[role="menu"][aria-label="内容工具"]') as HTMLElement;
            expect(toolsMenu).not.toBeNull();
            const hdToggle = toolsMenu.querySelector('[role="menuitemcheckbox"]') as HTMLButtonElement;
            expect(hdToggle.textContent).toContain('正文高清图片');
            await act(async () => {
                hdToggle.click();
            });
            // Menu closes after clicking an item; reopen to verify checked state
            await act(async () => {
                toolsTrigger.click();
            });
            const hdToggleAfter = container.querySelector('[role="menuitemcheckbox"]') as HTMLButtonElement;
            expect(hdToggleAfter.getAttribute('aria-checked')).toBe('true');
            expect(hdToggleAfter.textContent).toContain('高清图片已开启');

            // Outside mousedown closes menu
            await act(async () => {
                document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            });
            expect(container.querySelector('[role="menu"]')).toBeNull();

            // Open "项目设置" -> click "平台配置" opens modal
            const settingsTrigger = triggers[2] as HTMLButtonElement;
            await act(async () => {
                settingsTrigger.click();
            });
            const platformItem = Array.from(container.querySelectorAll('[role="menuitem"]')).find(
                (el) => el.textContent?.trim() === '平台配置',
            ) as HTMLButtonElement;
            expect(platformItem).not.toBeNull();
            await act(async () => {
                platformItem.click();
            });
            await flush();
            expect(container.querySelector('[role="dialog"][aria-label="平台配置"]')).not.toBeNull();
        });
    });

    describe('UX-03: Unified Exports modal with DeliveryPanel tab & no raw JSON', () => {
        it('defaults to DeliveryPanel tab, shows readable badges instead of JSON.stringify, gives save feedback, and switches to Export tab', async () => {
            const api = new Api();
            vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
                if (path === '/projects/p1') {
                    return {
                        ...SAMPLE_PROJECT,
                        config: {
                            ...SAMPLE_PROJECT.config,
                            delivery: {
                                manual_version: 'v1.0.0',
                                release_date: '2026-12-01',
                                platform_version: 'V3.0',
                            },
                        },
                    } as never;
                }
                if (path === '/projects/p1/quality-report') {
                    return {
                        edit_version: 3,
                        summary: { BLOCKER: 1, WARNING: 2, INFO: 3 },
                        build_validation: 'passed',
                        visual_qa: 'skipped',
                        issues: [
                            {
                                scope: 'source',
                                severity: 'BLOCKER',
                                title: '快速入门',
                                file: 'docs/guide/start.md',
                                message: '存在未闭合标签',
                            },
                        ],
                    } as never;
                }
                if (path === '/projects/p1/validation') {
                    return {
                        edit_version: 3,
                        can_export_zip: true,
                        can_export_docx: true,
                        diagnostics: [],
                        word_diagnostics: [],
                        reference_risks: [],
                        reference_confirmation: '',
                    } as never;
                }
                if (path === '/projects/p1/exports') return [] as never;
                return [] as never;
            });

            const sendSpy = vi.spyOn(api, 'send').mockImplementation(async (path: string) => {
                if (path === '/projects/p1/delivery') {
                    return { ...SAMPLE_PROJECT, edit_version: 3 } as never;
                }
                return {} as never;
            });

            const onSaved = vi.fn();
            const onNavigate = vi.fn();

            await act(async () => {
                root.render(
                    <ToastProvider>
                        <DialogProvider>
                            <Exports api={api} project={SAMPLE_PROJECT} onSaved={onSaved} onNavigate={onNavigate} />
                        </DialogProvider>
                    </ToastProvider>,
                );
            });
            await flush();

            // Tablist with two tabs; Tab 1 active by default
            const tabs = Array.from(container.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
            expect(tabs.map((t) => t.textContent?.trim())).toEqual(['交付配置与质量报告', '生成与下载交付']);
            expect(tabs[0].getAttribute('aria-selected')).toBe('true');
            expect(tabs[1].getAttribute('aria-selected')).toBe('false');

            // Delivery form is immediately visible without clicking an extra collapse button
            const versionInput = container.querySelector('input[aria-label="手册版本"]') as HTMLInputElement;
            expect(versionInput).not.toBeNull();
            expect(versionInput.value).toBe('v1.0.0');

            // Update manual version and save -> triggers PUT + onSaved + Toast/status feedback
            await act(async () => {
                setNativeValue(versionInput, 'v2.0.0');
            });
            const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('保存交付信息'),
            ) as HTMLButtonElement;
            await act(async () => {
                saveBtn.click();
            });
            await flush();

            expect(sendSpy).toHaveBeenCalledWith(
                '/projects/p1/delivery',
                'PUT',
                expect.objectContaining({ manual_version: 'v2.0.0', expected_revision: 3 }),
            );
            expect(onSaved).toHaveBeenCalledTimes(1);
            expect(container.textContent).toContain('交付版本信息已保存');

            // Generate quality report -> shows readable badges, NO raw JSON string
            const checkBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('生成已保存版本质量报告'),
            ) as HTMLButtonElement;
            await act(async () => {
                checkBtn.click();
            });
            await flush();

            const reportText = container.querySelector('.delivery-report')?.textContent || '';
            expect(reportText).toContain('阻断 1');
            expect(reportText).toContain('警告 2');
            expect(reportText).toContain('提示 3');
            expect(reportText).toContain('构建校验：通过');
            expect(reportText).toContain('视觉检查：未执行');
            expect(reportText).not.toContain('{"BLOCKER"');
            expect(reportText).not.toContain('"WARNING"');

            // Locate chapter button invokes onNavigate
            const locateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('定位章节 快速入门'),
            ) as HTMLButtonElement;
            expect(locateBtn).not.toBeNull();
            await act(async () => {
                locateBtn.click();
            });
            expect(onNavigate).toHaveBeenCalledWith('docs/guide/start.md');

            // Switch to Tab 2 -> export formats & generate button visible
            await act(async () => {
                tabs[1].click();
            });
            await flush();

            expect(tabs[1].getAttribute('aria-selected')).toBe('true');
            expect(container.textContent).toContain('Docusaurus 源码 ZIP');
            expect(container.textContent).toContain('Word 用户手册');
            expect(container.textContent).toContain('生成交付文件');
        });
    });
});
