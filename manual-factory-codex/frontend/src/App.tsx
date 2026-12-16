import Users from './Users';
import Account from './Account';
import { useMemo, useRef, useState, useEffect, lazy, Suspense } from 'react';
import {
    ArrowRight,
    BookOpen,
    Check,
    CircleHelp,
    ClipboardList,
    FolderKanban,
    GitBranch,
    Layers,
    LogOut,
    PanelLeftClose,
    PanelLeftOpen,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    UserCog,
    Users as UsersIcon,
} from 'lucide-react';
import { Api, ApiError } from './api';
import type { Actor, ProjectHubTab } from './types';
import { ROLE_LABELS } from './roles';
import { formatHash, parseHash, type AppPage } from './router';
import Projects from './Projects';
import Sources from './Sources';
import GitServers from './GitServers';
import AIServices from './AIServices';
import TemplateCenter from './TemplateCenter';
import HelpCenter from './help/HelpCenter';
const ProjectHub = lazy(() => import('./ProjectHub'));
const Materials = lazy(() => import('./MaterialLibrary'));
const WritingProjects = lazy(() => import('./MaterialProjects'));
const WritingEditor = lazy(() => import('./MaterialWorkspace'));
const PrdLibrary = lazy(() => import('./prd/PrdLibrary'));
const PrdDictionary = lazy(() => import('./prd/PrdDictionary'));
import { Button, ErrorBox, Field, PasswordInput, useDialog } from './ui';
import { PrdLayoutProvider, usePrdLayoutState } from './prd/PrdLayoutContext';
import { confirmActiveUnsavedGuards, hasActiveUnsavedGuard } from './unsavedGuard';

type Page = AppPage;
type NavPage = Exclude<Page, 'project-hub' | 'material-editor'>;
const SIDEBAR_PREF_KEY = 'mf_sidebar_collapsed';

function readSidebarPreference(): boolean | null {
    try {
        const raw = window.localStorage.getItem(SIDEBAR_PREF_KEY);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        return null;
    } catch {
        return null;
    }
}

const PAGE_LABELS: Record<Page, string> = {
    projects: '项目管理',
    'project-hub': '项目管理',
    sources: '标准手册源',
    'git-settings': 'Git 服务配置',
    'ai-settings': 'AI服务管理',
    users: '用户管理',
    account: '账户设置',
    'word-templates': 'Word 模板',
    materials: '素材库',
    'material-projects': '素材编写项目',
    'material-editor': '素材编写工作台',
    'prd-library': '标准需求库',
    'prd-dictionary': '字典管理',
    help: '使用帮助',
};

export default function App() {
    return (
        <PrdLayoutProvider>
            <AppContent />
        </PrdLayoutProvider>
    );
}

function AppContent() {
    const dialog = useDialog();
    const { isAuthoringActive, meta: prdLayoutMeta } = usePrdLayoutState();
    const initialRoute = useMemo(() => parseHash(window.location.hash), []);
    const [username, setUsername] = useState(''),
        [password, setPassword] = useState(''),
        [memberProject, setMemberProject] = useState('');
    const [restoring, setRestoring] = useState(true),
        [retry, setRetry] = useState(0),
        [restoreError, setRestoreError] = useState('');
    const [actor, setActor] = useState<Actor | null>(null),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    const [page, setPage] = useState<Page>(initialRoute.page),
        [project, setProject] = useState(initialRoute.projectId || ''),
        [projectTab, setProjectTab] = useState<ProjectHubTab | undefined>(initialRoute.projectTab),
        [docId, setDocId] = useState(initialRoute.docId || '');
    const [helpContext, setHelpContext] = useState<{ articleId?: string; sourcePage: Page; sourceLabel: string } | null>(null);
    const [compatReadonly, setCompatReadonly] = useState(false);
    const [materialEnabled, setMaterialEnabled] = useState(false);
    const [prdEnabled, setPrdEnabled] = useState(true);
    const [importMethods, setImportMethods] = useState<string[]>([]);
    const [sidebarPref, setSidebarPref] = useState<boolean | null>(() => readSidebarPreference());
    const currentHashRef = useRef<string>(formatHash(initialRoute));
    const pageRef = useRef<Page>(page);
    pageRef.current = page;
    const confirmingHashRef = useRef(false);
    const hasSyncedHashRef = useRef(false);
    useEffect(() => {
        if (!actor) return;
        const nextHash = formatHash({
            page,
            projectId: page === 'project-hub' || page === 'material-editor' ? project || undefined : undefined,
            projectTab: page === 'project-hub' ? projectTab : undefined,
            docId: page === 'project-hub' && (projectTab || 'manual') === 'manual' ? docId || undefined : undefined,
        });
        currentHashRef.current = nextHash;
        if (window.location.hash !== nextHash) {
            if (!hasSyncedHashRef.current && (!window.location.hash || window.location.hash === '#')) {
                window.history.replaceState(null, '', nextHash);
            } else {
                window.location.hash = nextHash;
            }
        }
        hasSyncedHashRef.current = true;
    }, [actor, page, project, projectTab, docId]);
    useEffect(() => {
        if (!actor) return;
        const onHashChange = () => {
            const incomingHash = window.location.hash || '#/projects';
            if (incomingHash === currentHashRef.current) return;
            if (confirmingHashRef.current) {
                window.history.replaceState(null, '', currentHashRef.current);
                return;
            }
            const parsed = parseHash(incomingHash);
            const normalizedIncoming = formatHash(parsed);
            if (normalizedIncoming === currentHashRef.current) {
                if (window.location.hash !== normalizedIncoming) {
                    window.history.replaceState(null, '', normalizedIncoming);
                }
                return;
            }
            const applyRoute = () => {
                currentHashRef.current = normalizedIncoming;
                if (window.location.hash !== normalizedIncoming) {
                    window.history.replaceState(null, '', normalizedIncoming);
                }
                setPage(parsed.page);
                if (parsed.projectId !== undefined) setProject(parsed.projectId);
                setProjectTab(parsed.projectTab);
                setDocId(parsed.docId || '');
            };
            const needsLegacyBeforeUnload =
                (pageRef.current === 'project-hub' || pageRef.current === 'material-editor') &&
                Boolean(window.onbeforeunload);
            if (hasActiveUnsavedGuard() || needsLegacyBeforeUnload) {
                confirmingHashRef.current = true;
                const confirmLeave = async (): Promise<boolean> => {
                    if (hasActiveUnsavedGuard()) {
                        const ok = await confirmActiveUnsavedGuards();
                        if (!ok) return false;
                    }
                    if (
                        (pageRef.current === 'project-hub' || pageRef.current === 'material-editor') &&
                        window.onbeforeunload
                    ) {
                        const ok = await dialog.confirm({
                            title: '离开编辑器',
                            message: '当前有未保存修改，确认离开编辑器？',
                        });
                        if (!ok) return false;
                        window.onbeforeunload = null;
                    }
                    return true;
                };
                void confirmLeave().then((confirmed) => {
                    confirmingHashRef.current = false;
                    if (confirmed) {
                        applyRoute();
                    } else {
                        window.history.pushState(null, '', currentHashRef.current);
                    }
                });
                return;
            }
            applyRoute();
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, [actor, dialog]);
    useEffect(() => {
        let valid = true;
        setMaterialEnabled(false);
        setPrdEnabled(true);
        setCompatReadonly(false);
        setImportMethods([]);
        if (actor)
            new Api()
                .get<{
                    material_enabled?: boolean;
                    prd_enabled?: boolean;
                    compat_readonly?: boolean;
                    source_import_methods?: string[];
                }>('/runtime/capabilities')
                .then((c) => {
                    if (valid) {
                        setMaterialEnabled(c.material_enabled === true);
                        setPrdEnabled(c.prd_enabled !== false);
                        setCompatReadonly(c.compat_readonly === true);
                        setImportMethods(Array.isArray(c.source_import_methods) ? c.source_import_methods : []);
                    }
                })
                .catch(() => {});
        return () => {
            valid = false;
        };
    }, [actor?.id]);
    const api = useMemo(() => new Api(), [actor?.id]);
    useEffect(() => {
        let valid = true;
        setRestoring(true);
        setRestoreError('');
        new Api()
            .get<Actor>('/me')
            .then((a) => {
                if (valid) setActor(a);
            })
            .catch((e) => {
                if (valid && !(e instanceof ApiError && e.status === 401)) setRestoreError(e.message);
            })
            .finally(() => {
                if (valid) setRestoring(false);
            });
        return () => {
            valid = false;
        };
    }, [retry]);
    useEffect(() => {
        const expired = () => {
            setActor(null);
            setPage('projects');
            setError('登录已失效，请重新登录。');
        };
        window.addEventListener('session-expired', expired);
        return () => window.removeEventListener('session-expired', expired);
    }, []);
    async function login(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const result = await new Api().send<{ actor: Actor }>('/auth/login', 'POST', { username, password });
            setActor(result.actor);
            setPassword('');
        } catch (e) {
            setError(e instanceof ApiError && e.status === 401 ? '用户名或密码不正确，或账户已停用。' : (e as Error).message);
        } finally {
            setBusy(false);
        }
    }
    if (restoring)
        return (
            <main className="page" role="status">
                正在恢复登录…
            </main>
        );
    if (restoreError)
        return (
            <main className="page">
                <ErrorBox error={restoreError} />
                <Button onClick={() => setRetry((v) => v + 1)}>重试连接</Button>
            </main>
        );
    if (!actor)
        return (
            <div className="login-page">
                <div className="login-story">
                    <div className="brand">
                        <span className="brand-mark">
                            <BookOpen size={21} />
                        </span>
                        一册・手册编辑交付平台
                    </div>
                    <div>
                        <span className="eyebrow">MAKE IT PROJECT SPECIFIC</span>
                        <h1>
                            每个项目，
                            <br />
                            都有自己的说明书。
                        </h1>
                        <p>
                            沿用标准知识，专注项目差异。
                            <br />
                            让在线手册和交付文档，从同一份内容出发。
                        </p>
                        <div className="login-benefits">
                            <span>
                                <Check size={16} /> 标准基线始终保留
                            </span>
                            <span>
                                <Check size={16} /> 项目差异独立维护
                            </span>
                            <span>
                                <Check size={16} /> 源码与 Word 同源交付
                            </span>
                        </div>
                    </div>
                    <small>YICE / MANUAL STUDIO</small>
                </div>
                <main className="login-form">
                    <span className="eyebrow">WELCOME TO YOUR WORKSPACE</span>
                    <h2>连接工作空间</h2>
                    <p>使用管理员创建的账户登录。</p>
                    <form onSubmit={login}>
                        <Field label="用户名">
                            <input
                                autoComplete="username"
                                required
                                maxLength={64}
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                            />
                        </Field>
                        <Field label="登录密码">
                            <PasswordInput
                                autoComplete="current-password"
                                required
                                maxLength={256}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />
                        </Field>
                        <ErrorBox error={error} />
                        <Button kind="primary" disabled={busy}>
                            {busy ? '连接中…' : '进入工作空间'}
                            <ArrowRight size={17} />
                        </Button>
                    </form>
                    <div className="login-footnote">
                        <ShieldCheck size={17} />
                        <span>仅连接当前运行的本地手册服务。</span>
                    </div>
                </main>
            </div>
        );
    const navigate = async (target: NavPage) => {
        if (hasActiveUnsavedGuard() && !(await confirmActiveUnsavedGuards())) {
            return false;
        }
        if (
            (page === 'project-hub' || page === 'material-editor') &&
            window.onbeforeunload &&
            !(await dialog.confirm({
                title: '离开编辑器',
                message: '当前有未保存修改，确认离开编辑器？',
            }))
        )
            return false;
        setProjectTab(undefined);
        setDocId('');
        setPage(target);
        return true;
    };
    const openHelp = async (articleId?: string) => {
        if (page !== 'help') setHelpContext({ articleId, sourcePage: page, sourceLabel: PAGE_LABELS[page] });
        if (page === 'help' && !articleId) {
            setPage('help');
            return true;
        }
        return navigate('help');
    };
    function enterProjectHub(id: string, initialTab?: ProjectHubTab) {
        if (id !== project) setDocId('');
        setProject(id);
        setProjectTab(initialTab);
        setPage('project-hub');
    }
    async function openProject(id: string, initialTab?: ProjectHubTab) {
        try {
            const p = await api.get<{ project_kind?: string }>('/projects/' + id);
            if (p.project_kind === 'material') {
                if (!materialEnabled) {
                    setError('素材功能已暂时停用，已有数据保留。');
                    return;
                }
                setProject(id);
                setPage('material-editor');
                return;
            }
            enterProjectHub(id, initialTab);
        } catch (e) {
            setError((e as Error).message);
        }
    }
    const isWorkbenchPage =
        page === 'material-editor' || (page === 'project-hub' && projectTab !== 'settings');
    const sidebarCollapsed = sidebarPref !== null ? sidebarPref : isWorkbenchPage;
    const toggleSidebar = () => {
        const next = !sidebarCollapsed;
        setSidebarPref(next);
        try {
            window.localStorage.setItem(SIDEBAR_PREF_KEY, next ? '1' : '0');
        } catch {
            // ignore storage errors
        }
    };
    const hideGlobalChrome = isAuthoringActive && prdLayoutMeta?.hideGlobalChrome !== false;
    return (
        <div
            className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${hideGlobalChrome ? 'prd-authoring-immersive' : ''}`.trim()}
            data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
            data-prd-authoring={hideGlobalChrome ? 'true' : 'false'}
        >
            {!hideGlobalChrome && <aside className="app-sidebar">
                <div className="sidebar-brand-row">
                    <div className="brand brand-text-only">
                        <span className="brand-wordmark">一册</span>
                        <small className="brand-subtitle">手册编辑交付平台</small>
                    </div>
                    <button
                        type="button"
                        className="sidebar-toggle-btn"
                        aria-label={sidebarCollapsed ? '展开左侧菜单栏' : '收起左侧菜单栏'}
                        title={sidebarCollapsed ? '展开左侧菜单栏' : '收起左侧菜单栏'}
                        aria-expanded={!sidebarCollapsed}
                        onClick={toggleSidebar}
                    >
                        {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
                    </button>
                </div>
                <div className="workspace-label">
                    <span className="status-dot" />
                    本地工作空间
                </div>
                <nav>
                    <div className="nav-group" role="group" aria-label="内容工作台">
                        <span className="nav-caption">内容工作台</span>
                        <button
                            className={page === 'projects' || page === 'project-hub' ? 'selected' : ''}
                            title="项目管理"
                            aria-label="项目管理"
                            onClick={() => void navigate('projects')}
                        >
                            <FolderKanban size={19} />
                            <span className="nav-label">项目管理</span>
                        </button>
                        {prdEnabled && (
                            <button
                                className={page === 'prd-library' ? 'selected' : ''}
                                title="标准需求库"
                                aria-label="标准需求库"
                                onClick={() => void navigate('prd-library')}
                            >
                                <ClipboardList size={19} />
                                <span className="nav-label">标准需求库</span>
                            </button>
                        )}
                        {materialEnabled && (
                            <button
                                className={page === 'material-projects' || page === 'material-editor' ? 'selected' : ''}
                                title="素材编写项目"
                                aria-label="素材编写项目"
                                onClick={() => void navigate('material-projects')}
                            >
                                <FolderKanban size={19} />
                                <span className="nav-label">素材编写项目</span>
                            </button>
                        )}
                        <button
                            className={page === 'sources' ? 'selected' : ''}
                            title="标准手册源"
                            aria-label="标准手册源"
                            onClick={() => void navigate('sources')}
                        >
                            <Layers size={19} />
                            <span className="nav-label">标准手册源</span>
                        </button>
                        {materialEnabled && (
                            <button
                                className={page === 'materials' ? 'selected' : ''}
                                title="素材库"
                                aria-label="素材库"
                                onClick={() => void navigate('materials')}
                            >
                                <Layers size={19} />
                                <span className="nav-label">素材库</span>
                            </button>
                        )}
                        <button
                            className={page === 'word-templates' ? 'selected' : ''}
                            title="Word 模板"
                            aria-label="Word 模板"
                            onClick={() => void navigate('word-templates')}
                        >
                            <BookOpen size={19} />
                            <span className="nav-label">Word 模板</span>
                        </button>
                    </div>
                    <div className="nav-group" role="group" aria-label="系统与账户">
                        <span className="nav-caption">系统与账户</span>
                        {prdEnabled && actor.role === 'admin' && (
                            <button
                                className={page === 'prd-dictionary' ? 'selected' : ''}
                                title="字典管理"
                                aria-label="字典管理"
                                onClick={() => void navigate('prd-dictionary')}
                            >
                                <SlidersHorizontal size={19} />
                                <span className="nav-label">字典管理</span>
                            </button>
                        )}
                        {actor.role === 'admin' && (
                            <button
                                className={page === 'git-settings' ? 'selected' : ''}
                                title="Git 服务配置"
                                aria-label="Git 服务配置"
                                onClick={() => void navigate('git-settings')}
                            >
                                <GitBranch size={19} />
                                <span className="nav-label">Git 服务配置</span>
                            </button>
                        )}
                        <button
                            className={page === 'ai-settings' ? 'selected' : ''}
                            title="AI服务管理"
                            aria-label="AI服务管理"
                            onClick={() => void navigate('ai-settings')}
                        >
                            <Sparkles size={19} />
                            <span className="nav-label">AI服务管理</span>
                        </button>
                        {actor.role === 'admin' && (
                            <button
                                className={page === 'users' ? 'selected' : ''}
                                title="用户管理"
                                aria-label="用户管理"
                                onClick={() => {
                                    setMemberProject('');
                                    void navigate('users');
                                }}
                            >
                                <UsersIcon size={19} />
                                <span className="nav-label">用户管理</span>
                            </button>
                        )}
                        <button
                            className={page === 'account' ? 'selected' : ''}
                            title="账户设置"
                            aria-label="账户设置"
                            onClick={() => void navigate('account')}
                        >
                            <UserCog size={19} />
                            <span className="nav-label">账户设置</span>
                        </button>
                        <button
                            className={page === 'help' ? 'selected' : ''}
                            title="使用帮助"
                            aria-label="使用帮助"
                            onClick={() => void openHelp()}
                        >
                            <CircleHelp size={19} />
                            <span className="nav-label">使用帮助</span>
                        </button>
                    </div>
                </nav>
                <div className="sidebar-note">
                    <BookOpen size={25} />
                    <p>
                        标准内容，一次维护。
                        <br />
                        项目差异，各自清晰。
                    </p>
                    <small>源码 ZIP + Word DOCX</small>
                </div>
                <footer>
                    <span className="avatar" title={actor.username || actor.id}>
                        {(actor.username || actor.id).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="sidebar-user-meta">
                        <b>{actor.username || actor.id}</b>
                        <small>
                            {actor.protected
                                ? '超级管理员'
                                : (ROLE_LABELS[actor.role] || actor.role)}
                        </small>
                    </span>
                    <button
                        aria-label="退出工作空间"
                        title="退出工作空间"
                        disabled={busy}
                        onClick={async () => {
                            if (hasActiveUnsavedGuard() && !(await confirmActiveUnsavedGuards())) return;
                            if (
                                window.onbeforeunload &&
                                !(await dialog.confirm({
                                    title: '退出工作空间',
                                    message: '有未保存内容，确认退出？',
                                }))
                            )
                                return;
                            setBusy(true);
                            void api
                                .send('/auth/logout', 'POST', {})
                                .then(() => {
                                    setActor(null);
                                    setPage('projects');
                                })
                                .catch((e) => setError(e.message))
                                .finally(() => setBusy(false));
                        }}
                    >
                        <LogOut size={16} />
                    </button>
                </footer>
            </aside>}
            <main className="app-main">
                {!hideGlobalChrome && (
                    <header className="app-topbar">
                        <span>
                            工作空间 <span className="breadcrumb-slash">/</span> {PAGE_LABELS[page] ?? '项目管理'}
                        </span>
                        <span className="topbar-tag">
                            <span className="status-dot" />
                            项目专属 · 同源交付
                        </span>
                    </header>
                )}
                <ErrorBox error={error} onClose={() => setError('')} />
                {compatReadonly && (
                    <div className="notice" role="status">
                        当前为兼容回退只读模式：项目、目录和历史交付可查看，暂不接受修改。
                    </div>
                )}
                {page === 'help' ? (
                    <HelpCenter
                        actor={actor}
                        capabilities={{ materialEnabled, compatReadonly, sourceImportMethods: importMethods }}
                        context={
                            helpContext
                                ? {
                                      articleId: helpContext.articleId,
                                      sourcePage: helpContext.sourcePage,
                                      sourceLabel: helpContext.sourceLabel,
                                  }
                                : undefined
                        }
                        onBack={
                            helpContext
                                ? () => {
                                      setPage(helpContext.sourcePage);
                                  }
                                : undefined
                        }
                    />
                ) : page === 'material-projects' ? (
                    <Suspense fallback={<p role="status">正在读取素材项目…</p>}>
                        <WritingProjects
                            api={api}
                            actor={actor}
                            onOpen={(id) => {
                                setProject(id);
                                setPage('material-editor');
                            }}
                        />
                    </Suspense>
                ) : page === 'material-editor' ? (
                    <Suspense fallback={<p role="status">正在打开素材编写工作台…</p>}>
                        <WritingEditor
                            key={project}
                            api={api}
                            projectId={project}
                            onBack={() => void navigate('material-projects')}
                            onMembers={
                                actor.role === 'admin'
                                    ? () => {
                                          void navigate('users').then((ok) => {
                                              if (ok) setMemberProject(project);
                                          });
                                      }
                                    : undefined
                            }
                        />
                    </Suspense>
                ) : page === 'materials' ? (
                    <Suspense fallback={<p role="status">正在打开素材库…</p>}>
                        <Materials api={api} actor={actor} />
                    </Suspense>
                ) : page === 'word-templates' ? (
                    <TemplateCenter
                        api={api}
                        onProject={(id) => void openProject(id)}
                        onBack={project ? () => void openProject(project) : undefined}
                        onHelp={() => openHelp('word-templates')}
                    />
                ) : page === 'ai-settings' ? (
                    <AIServices
                        api={api}
                        onProject={(id) => void openProject(id)}
                        onBack={project ? () => void openProject(project) : undefined}
                        onHelp={() => openHelp('ai-services')}
                    />
                ) : page === 'users' ? (
                    <Users
                        api={api}
                        materialEnabled={materialEnabled}
                        actorId={actor.id}
                        initialProjectId={memberProject || undefined}
                        onResetSelf={() => {
                            setUsername(actor.username || actor.id);
                            setActor(null);
                            setPage('projects');
                        }}
                        onHelp={() => openHelp('user-management')}
                    />
                ) : page === 'account' ? (
                    <Account
                        api={api}
                        protectedAccount={!!actor.protected}
                        onChanged={() => {
                            setActor(null);
                            setPage('projects');
                        }}
                    />
                ) : page === 'git-settings' ? (
                    <GitServers api={api} onHelp={() => openHelp('git-services')} />
                ) : page === 'sources' ? (
                    <Sources api={api} actor={actor} onHelp={() => openHelp('source-import')} />
                ) : page === 'prd-library' ? (
                    <Suspense fallback={<p role="status">正在打开标准需求库…</p>}>
                        <PrdLibrary api={api} actor={actor} />
                    </Suspense>
                ) : page === 'prd-dictionary' && prdEnabled && actor.role === 'admin' ? (
                    <Suspense fallback={<p role="status">正在打开字典管理…</p>}>
                        <PrdDictionary api={api} />
                    </Suspense>
                ) : page === 'project-hub' ? (
                    <Suspense fallback={<p role="status">正在打开项目工作台…</p>}>
                        <ProjectHub
                            key={project}
                            api={api}
                            actor={actor}
                            projectId={project}
                            prdEnabled={prdEnabled}
                            initialTab={projectTab}
                            initialDocId={docId || undefined}
                            onTabChange={(nextTab) => {
                                setProjectTab(nextTab);
                                if (nextTab !== 'manual') setDocId('');
                            }}
                            onDocChange={(nextDocId) => setDocId(nextDocId)}
                            onBack={() => void navigate('projects')}
                            onManageTemplates={() => void navigate('word-templates')}
                            onManageAI={() => void navigate('ai-settings')}
                            onHelp={(articleId) => void openHelp(articleId)}
                            onDeleted={() => {
                                setProject('');
                                setProjectTab(undefined);
                                setDocId('');
                                setPage('projects');
                            }}
                        />
                    </Suspense>
                ) : (
                    <Projects
                        api={api}
                        actor={actor}
                        prdEnabled={prdEnabled}
                        onOpen={(id, tab) => enterProjectHub(id, tab)}
                        onHelp={() => openHelp('project-create')}
                    />
                )}
            </main>
        </div>
    );
}
