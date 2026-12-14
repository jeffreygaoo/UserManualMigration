// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ConfirmDialog,
    DialogProvider,
    Field,
    Modal,
    PasswordInput,
    PromptDialog,
    ToastProvider,
    useDialog,
    useToast,
} from './ui';
import { ROLE_LABELS } from './roles';
import Account from './Account';
import Users from './Users';
import Projects from './Projects';
import App from './App';
import { Api } from './api';
import type { Actor, Baseline, UnifiedProjectSummary } from './types';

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
    });
}

describe('V1.2.4 UX Wave 1 (UX-04 ~ UX-10)', () => {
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
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('UX-04: Modal Escape & focus management', () => {
        it('closes only the top-most modal on Escape, respects closeDisabled, and restores focus', async () => {
            const onCloseOuter = vi.fn();
            const onCloseInner = vi.fn();

            function Harness() {
                const [outer, setOuter] = useState(false);
                const [inner, setInner] = useState(false);
                const [locked, setLocked] = useState(false);
                return (
                    <div>
                        <button type="button" data-testid="trigger" onClick={() => setOuter(true)}>
                            打开外层
                        </button>
                        {outer && (
                            <Modal
                                title="外层弹窗"
                                closeDisabled={locked}
                                onClose={() => {
                                    onCloseOuter();
                                    setOuter(false);
                                }}
                            >
                                <button type="button" data-testid="open-inner" onClick={() => setInner(true)}>
                                    打开内层
                                </button>
                                <button type="button" data-testid="toggle-lock" onClick={() => setLocked((v) => !v)}>
                                    切换锁定
                                </button>
                                {inner && (
                                    <Modal
                                        title="内层弹窗"
                                        onClose={() => {
                                            onCloseInner();
                                            setInner(false);
                                        }}
                                    >
                                        <input data-testid="inner-input" />
                                    </Modal>
                                )}
                            </Modal>
                        )}
                    </div>
                );
            }

            await act(async () => {
                root.render(<Harness />);
            });

            const trigger = container.querySelector('[data-testid="trigger"]') as HTMLButtonElement;
            trigger.focus();
            expect(document.activeElement).toBe(trigger);

            // Open outer modal -> focus moves inside outer modal
            await act(async () => {
                trigger.click();
            });
            const outerDialog = container.querySelector('[role="dialog"][aria-label="外层弹窗"]') as HTMLElement;
            expect(outerDialog).not.toBeNull();
            expect(outerDialog.contains(document.activeElement)).toBe(true);

            // Open inner modal -> Escape closes inner only
            await act(async () => {
                (container.querySelector('[data-testid="open-inner"]') as HTMLButtonElement).click();
            });
            expect(container.querySelector('[role="dialog"][aria-label="内层弹窗"]')).not.toBeNull();

            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onCloseInner).toHaveBeenCalledTimes(1);
            expect(onCloseOuter).toHaveBeenCalledTimes(0);
            expect(container.querySelector('[role="dialog"][aria-label="内层弹窗"]')).toBeNull();
            expect(container.querySelector('[role="dialog"][aria-label="外层弹窗"]')).not.toBeNull();

            // Lock outer modal -> Escape is blocked
            await act(async () => {
                (container.querySelector('[data-testid="toggle-lock"]') as HTMLButtonElement).click();
            });
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onCloseOuter).toHaveBeenCalledTimes(0);

            // Unlock outer modal -> Escape closes outer and restores focus to trigger
            await act(async () => {
                (container.querySelector('[data-testid="toggle-lock"]') as HTMLButtonElement).click();
            });
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onCloseOuter).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(trigger);
        });

        it('traps Tab focus when active and does not intercept Tab/Escape when hidden or inactive', async () => {
            function Harness() {
                const [shown, setShown] = useState(false);
                return (
                    <div>
                        <input data-testid="bg-input" />
                        <button type="button" data-testid="show-modal" onClick={() => setShown(true)}>
                            打开隐藏保留弹窗
                        </button>
                        <div hidden={!shown}>
                            <Modal title="外部链接管理" active={shown} onClose={() => setShown(false)}>
                                <button type="button" data-testid="modal-first">
                                    首按钮
                                </button>
                                <button type="button" data-testid="modal-last">
                                    末按钮
                                </button>
                            </Modal>
                        </div>
                    </div>
                );
            }

            await act(async () => {
                root.render(<Harness />);
            });

            const bgInput = container.querySelector('[data-testid="bg-input"]') as HTMLInputElement;
            bgInput.focus();
            const bgTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            await act(async () => {
                bgInput.dispatchEvent(bgTab);
            });
            expect(bgTab.defaultPrevented).toBe(false);

            await act(async () => {
                (container.querySelector('[data-testid="show-modal"]') as HTMLButtonElement).click();
            });
            const closeBtn = container.querySelector('section[role="dialog"] header button') as HTMLButtonElement;
            const lastBtn = container.querySelector('[data-testid="modal-last"]') as HTMLButtonElement;

            lastBtn.focus();
            const wrapForward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            await act(async () => {
                lastBtn.dispatchEvent(wrapForward);
            });
            expect(wrapForward.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(closeBtn);

            const wrapBackward = new KeyboardEvent('keydown', {
                key: 'Tab',
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            });
            await act(async () => {
                closeBtn.dispatchEvent(wrapBackward);
            });
            expect(wrapBackward.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(lastBtn);
        });

        it('keeps Tab and Escape working on a visible modal even if a [hidden] modal mounts after it', async () => {
            const onCloseVisible = vi.fn();
            const onCloseHidden = vi.fn();
            await act(async () => {
                root.render(
                    <div>
                        <Modal title="可见弹窗" onClose={onCloseVisible}>
                            <button type="button" data-testid="vis-last">
                                确认
                            </button>
                        </Modal>
                        <div hidden>
                            <Modal title="仅由hidden隐藏的弹窗" onClose={onCloseHidden}>
                                <button type="button">隐藏按钮</button>
                            </Modal>
                        </div>
                    </div>,
                );
            });

            const visDialog = container.querySelector('section[role="dialog"]') as HTMLElement;
            const visClose = visDialog.querySelector('header button') as HTMLButtonElement;
            const visLast = container.querySelector('[data-testid="vis-last"]') as HTMLButtonElement;
            visLast.focus();

            const tabEvt = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            await act(async () => {
                visLast.dispatchEvent(tabEvt);
            });
            expect(tabEvt.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(visClose);

            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            expect(onCloseVisible).toHaveBeenCalledTimes(1);
            expect(onCloseHidden).not.toHaveBeenCalled();
        });
    });

    describe('UX-10: Field required marker & PasswordInput', () => {
        it('renders required asterisk automatically for required controls including PasswordInput, and toggles visibility', async () => {
            await act(async () => {
                root.render(
                    <div>
                        <Field label="必填文本">
                            <input required />
                        </Field>
                        <Field label="选填文本">
                            <input />
                        </Field>
                        <Field label="登录密码">
                            <PasswordInput required />
                        </Field>
                    </div>,
                );
            });

            const fields = Array.from(container.querySelectorAll('.field'));
            expect(fields[0].querySelector('.required-mark')?.textContent).toBe('*');
            expect(fields[1].querySelector('.required-mark')).toBeNull();
            expect(fields[2].querySelector('.required-mark')?.textContent).toBe('*');

            const pwdInput = fields[2].querySelector('input') as HTMLInputElement;
            const toggleBtn = fields[2].querySelector('button.password-toggle') as HTMLButtonElement;
            expect(pwdInput.type).toBe('password');
            expect(toggleBtn.getAttribute('aria-label')).toBe('显示密码');

            await act(async () => {
                toggleBtn.click();
            });
            expect(pwdInput.type).toBe('text');
            expect(toggleBtn.getAttribute('aria-label')).toBe('隐藏密码');
        });

        it('shows length hint and password toggles on Account password page', async () => {
            const api = new Api();
            await act(async () => {
                root.render(<Account api={api} onChanged={() => {}} />);
            });
            expect(container.textContent).toContain('10～256 个字符');
            expect(container.querySelectorAll('.password-toggle').length).toBe(3);
            expect(container.querySelectorAll('.required-mark').length).toBe(3);
        });
    });

    describe('UX-06: ConfirmDialog, PromptDialog, DialogProvider & ToastProvider', () => {
        it('validates PromptDialog in real time (e.g. / prefix) and resolves via DialogProvider', async () => {
            let promptResult: string | null | undefined;
            let confirmResult: boolean | undefined;

            function Trigger() {
                const dialog = useDialog();
                return (
                    <div>
                        <button
                            type="button"
                            data-testid="open-prompt"
                            onClick={async () => {
                                promptResult = await dialog.prompt({
                                    title: '修改文章地址',
                                    label: '文章地址',
                                    defaultValue: '/guide/start',
                                    validate: (val) =>
                                        val.trim().startsWith('/') ? '' : '文章地址必须以 / 开头',
                                });
                            }}
                        >
                            打开输入
                        </button>
                        <button
                            type="button"
                            data-testid="open-confirm"
                            onClick={async () => {
                                confirmResult = await dialog.confirm({
                                    title: '删除确认',
                                    message: '确认执行删除操作？',
                                    tone: 'danger',
                                });
                            }}
                        >
                            打开确认
                        </button>
                    </div>
                );
            }

            await act(async () => {
                root.render(
                    <DialogProvider>
                        <Trigger />
                    </DialogProvider>,
                );
            });

            // PromptDialog with real-time validation
            await act(async () => {
                (container.querySelector('[data-testid="open-prompt"]') as HTMLButtonElement).click();
            });
            const promptInput = container.querySelector('input[aria-label="文章地址"]') as HTMLInputElement;
            const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
            expect(promptInput.value).toBe('/guide/start');
            expect(submitBtn.disabled).toBe(false);

            await act(async () => {
                setNativeValue(promptInput, 'invalid-path');
            });
            expect(container.querySelector('.field-error')?.textContent).toContain('以 / 开头');
            expect(submitBtn.disabled).toBe(true);

            await act(async () => {
                setNativeValue(promptInput, '/guide/updated');
            });
            expect(container.querySelector('.field-error')).toBeNull();
            expect(submitBtn.disabled).toBe(false);

            await act(async () => {
                submitBtn.click();
            });
            await flush();
            expect(promptResult).toBe('/guide/updated');

            // ConfirmDialog
            await act(async () => {
                (container.querySelector('[data-testid="open-confirm"]') as HTMLButtonElement).click();
            });
            const okBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '确定')!;
            await act(async () => {
                okBtn.click();
            });
            await flush();
            expect(confirmResult).toBe(true);
        });

        it('supports standalone ConfirmDialog and PromptDialog exports and Toast auto-dismiss + manual close', async () => {
            vi.useFakeTimers();
            const onConfirm = vi.fn();
            const onSubmit = vi.fn();

            function ToastHarness() {
                const { toast } = useToast();
                return (
                    <div>
                        <button type="button" data-testid="show-toast" onClick={() => toast('操作成功', 'success', 2000)}>
                            显示通知
                        </button>
                        <ConfirmDialog open title="独立确认" message="确认？" onConfirm={onConfirm} onCancel={() => {}} />
                        <PromptDialog open title="独立输入" defaultValue="/ok" onSubmit={onSubmit} onCancel={() => {}} />
                    </div>
                );
            }

            await act(async () => {
                root.render(
                    <ToastProvider>
                        <ToastHarness />
                    </ToastProvider>,
                );
            });

            await act(async () => {
                (container.querySelector('[data-testid="show-toast"]') as HTMLButtonElement).click();
            });
            const toastEl = container.querySelector('.toast[role="status"]');
            expect(toastEl?.textContent).toContain('操作成功');

            await act(async () => {
                vi.advanceTimersByTime(2100);
            });
            expect(container.querySelector('.toast')).toBeNull();

            // Trigger again and close manually
            await act(async () => {
                (container.querySelector('[data-testid="show-toast"]') as HTMLButtonElement).click();
            });
            const closeBtn = container.querySelector('.toast-close') as HTMLButtonElement;
            await act(async () => {
                closeBtn.click();
            });
            expect(container.querySelector('.toast')).toBeNull();
        });
    });

    describe('UX-07 & UX-09: Sidebar grouping, distinct icons & unified role labels', () => {
        it('unifies ROLE_LABELS across roles.ts, App sidebar footer, and Users page', async () => {
            expect(ROLE_LABELS).toEqual({
                admin: '管理员',
                editor: '内容编辑',
                viewer: '只读用户',
            });

            const api = new Api();
            vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
                if (path === '/users') {
                    return [
                        { id: 'u1', username: 'alice', role: 'admin', active: true, version: 1, created_at: '2026-01-01T00:00:00Z' },
                        { id: 'u2', username: 'bob', role: 'editor', active: true, version: 1, created_at: '2026-01-01T00:00:00Z' },
                        { id: 'u3', username: 'carol', role: 'viewer', active: true, version: 1, created_at: '2026-01-01T00:00:00Z' },
                    ];
                }
                return [];
            });

            await act(async () => {
                root.render(<Users api={api} actorId="u1" onResetSelf={() => {}} />);
            });
            await flush();

            const bobSelect = container.querySelector('select[aria-label="角色 bob"]') as HTMLSelectElement;
            const optionLabels = Array.from(bobSelect.options).map((o) => o.textContent);
            expect(optionLabels).toEqual(['管理员', '内容编辑', '只读用户']);
        });

        it('renders grouped sidebar with distinct icons for settings items and unified viewer role label', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
                const url = String(input);
                if (url.endsWith('/me')) {
                    return new Response(
                        JSON.stringify({ id: 'u_admin', username: 'alice', role: 'admin' }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } },
                    );
                }
                if (url.endsWith('/runtime/capabilities')) {
                    return new Response(
                        JSON.stringify({ prd_enabled: true, material_enabled: true }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } },
                    );
                }
                if (url.includes('/projects?view=unified') || url.endsWith('/baselines')) {
                    return new Response(JSON.stringify([]), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                return new Response(JSON.stringify({}), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            });

            await act(async () => {
                root.render(<App />);
            });
            await flush();
            await flush();

            const groups = Array.from(container.querySelectorAll('.app-sidebar nav .nav-group'));
            expect(groups.length).toBe(2);
            expect(groups[0].querySelector('.nav-caption')?.textContent).toBe('内容工作台');
            expect(groups[1].querySelector('.nav-caption')?.textContent).toBe('系统与账户');

            const getIconClass = (label: string) => {
                const btn = Array.from(container.querySelectorAll('.app-sidebar nav button')).find((b) =>
                    b.textContent?.includes(label),
                );
                return btn?.querySelector('svg')?.getAttribute('class') || '';
            };
            const icons = [
                getIconClass('Git 服务配置'),
                getIconClass('AI服务管理'),
                getIconClass('用户管理'),
                getIconClass('账户设置'),
            ];
            expect(new Set(icons).size).toBe(4);
            expect(icons.some((c) => c.includes('shield-check'))).toBe(false);

            fetchSpy.mockRestore();
        });
    });

    describe('UX-05 & UX-08: Projects create modal & status filter / sort', () => {
        const ADMIN: Actor = { id: 'u_admin', username: 'admin', role: 'admin' };
        const BASELINE_1: Baseline = {
            id: 'base_1',
            source_id: 'src_1',
            display_name: '标准手册基线 v1',
            created_at: '2026-01-01T00:00:00Z',
        };

        const PROJECTS: UnifiedProjectSummary[] = [
            {
                id: 'p1',
                owner: 'u_admin',
                creator_name: 'admin',
                name: 'Beta 项目',
                customer: '客户B',
                platform_name: '平台B',
                status: 'draft',
                project_kind: 'standard',
                baseline_id: 'base_1',
                edit_version: 1,
                can_write: true,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-03-01T00:00:00Z',
                workspaces: {
                    manual: { enabled: true, baseline_id: 'base_1', edit_version: 1 },
                    prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
                },
            },
            {
                id: 'p2',
                owner: 'u_admin',
                creator_name: 'admin',
                name: 'Alpha 归档项目',
                customer: '客户A',
                platform_name: '平台A',
                status: 'archived',
                project_kind: 'standard',
                baseline_id: 'base_1',
                edit_version: 2,
                can_write: true,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-15T00:00:00Z',
                workspaces: {
                    manual: { enabled: true, baseline_id: 'base_1', edit_version: 2 },
                    prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
                },
            },
            {
                id: 'p3',
                owner: 'u_admin',
                creator_name: 'admin',
                name: 'Gamma 最新项目',
                customer: '客户C',
                platform_name: '平台C',
                status: 'draft',
                project_kind: 'standard',
                baseline_id: 'base_1',
                edit_version: 1,
                can_write: true,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-05-01T00:00:00Z',
                workspaces: {
                    manual: { enabled: true, baseline_id: 'base_1', edit_version: 1 },
                    prd: { enabled: false, document_title: '', draft_revision: null, item_count: 0, delivery_count: 0 },
                },
            },
        ];

        it('filters by status (全部 / 进行中 / 已归档) and sorts by updated_at or name', async () => {
            const api = new Api();
            vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
                if (path === '/projects?view=unified') return PROJECTS;
                if (path === '/baselines') return [BASELINE_1];
                return [];
            });

            await act(async () => {
                root.render(<Projects api={api} actor={ADMIN} prdEnabled onOpen={() => {}} />);
            });
            await flush();

            const rowNames = () =>
                Array.from(container.querySelectorAll('.project-row:not(.table-label) .project-name b')).map(
                    (el) => el.textContent,
                );

            // Default sort: updated_desc
            expect(rowNames()).toEqual(['Gamma 最新项目', 'Beta 项目', 'Alpha 归档项目']);

            // Sort: updated_asc
            const sortSelect = container.querySelector('select[aria-label="排序方式"]') as HTMLSelectElement;
            await act(async () => {
                setNativeValue(sortSelect, 'updated_asc');
            });
            expect(rowNames()).toEqual(['Alpha 归档项目', 'Beta 项目', 'Gamma 最新项目']);

            // Sort: name_asc
            await act(async () => {
                setNativeValue(sortSelect, 'name_asc');
            });
            expect(rowNames()).toEqual(['Alpha 归档项目', 'Beta 项目', 'Gamma 最新项目']);

            // Filter: 进行中
            const statusGroup = container.querySelector('[aria-label="按状态筛选"]')!;
            const activeBtn = Array.from(statusGroup.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('进行中'),
            )!;
            await act(async () => {
                activeBtn.click();
            });
            expect(rowNames()).toEqual(['Beta 项目', 'Gamma 最新项目']);

            // Filter: 已归档
            const archivedBtn = Array.from(statusGroup.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('已归档'),
            )!;
            await act(async () => {
                archivedBtn.click();
            });
            expect(rowNames()).toEqual(['Alpha 归档项目']);
        });

        it('shows Busy while loading baselines, auto-selects single baseline, resets form on close, and isolates modalError', async () => {
            let resolveBaselines!: (value: Baseline[]) => void;
            const baselinesPromise = new Promise<Baseline[]>((resolve) => {
                resolveBaselines = resolve;
            });

            const api = new Api();
            vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
                if (path === '/projects?view=unified') return PROJECTS;
                if (path === '/baselines') return baselinesPromise;
                return [];
            });
            vi.spyOn(api, 'send').mockRejectedValueOnce(new Error('创建失败测试错误'));

            await act(async () => {
                root.render(<Projects api={api} actor={ADMIN} prdEnabled onOpen={() => {}} />);
            });
            await flush();

            const openBtn = Array.from(container.querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '新建项目',
            )!;
            await act(async () => {
                openBtn.click();
            });

            // While baselines are loading, Busy indicator appears inside modal
            const modal = () => container.querySelector('[role="dialog"][aria-label="新建项目"]') as HTMLElement;
            expect(modal().textContent).toContain('正在加载标准基线…');

            // Resolve single baseline -> auto-preselected
            await act(async () => {
                resolveBaselines([BASELINE_1]);
            });
            await flush();

            const baselineSelect = modal().querySelector('select[aria-label="标准手册基线"]') as HTMLSelectElement;
            expect(baselineSelect.value).toBe('base_1');

            // Fill form and trigger submit error -> modalError stays inside modal, does not pollute list page
            const nameInput = modal().querySelector('input[aria-label="项目名称"]') as HTMLInputElement;
            await act(async () => {
                setNativeValue(nameInput, '错误测试项目');
            });
            const submitBtn = modal().querySelector('button[type="submit"]') as HTMLButtonElement;
            await act(async () => {
                submitBtn.click();
            });
            await flush();

            expect(modal().querySelector('[role="alert"]')?.textContent).toContain('创建失败测试错误');
            // Only 1 alert on the entire page (inside modal, not on list page)
            expect(container.querySelectorAll('[role="alert"]').length).toBe(1);

            // Close modal and reopen -> form & modalError are completely clean
            const cancelBtn = Array.from(modal().querySelectorAll('button')).find(
                (b) => b.textContent?.trim() === '取消',
            )!;
            await act(async () => {
                cancelBtn.click();
            });
            await act(async () => {
                openBtn.click();
            });
            expect((modal().querySelector('input[aria-label="项目名称"]') as HTMLInputElement).value).toBe('');
            expect(modal().querySelector('[role="alert"]')).toBeNull();
        });
    });
});
