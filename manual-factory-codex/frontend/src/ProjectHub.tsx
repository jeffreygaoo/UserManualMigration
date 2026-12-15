import { useEffect, useRef, useState } from 'react';
import { Archive, ArrowLeft, BookOpen, FileText, Settings, Trash2, UserPlus, Users as UsersIcon } from 'lucide-react';
import { Api } from './api';
import type { Actor, Baseline, ProjectHubTab, UnifiedProjectOverview } from './types';
import { Badge, Button, Busy, ErrorBox, Field, Modal, useDialog } from './ui';
import { ROLE_LABELS } from './roles';
import Editor from './Editor';
import PrdWorkspace from './prd/PrdWorkspace';
import { usePrdLayoutState } from './prd/PrdLayoutContext';
import PrdRequirementTreeSelect from './prd/PrdRequirementTreeSelect';
import type { PrdProductLine, PrdRequirementSummary } from './prd/types';

type MemberRow = {
    actor: string;
    username?: string | null;
    access: 'read' | 'write' | string;
};

type DirectoryUser = {
    id: string;
    username: string;
    role: string;
    active?: boolean;
    protected?: boolean;
};

type DeletePlan = {
    project_id: string;
    name: string;
    counts: Record<string, number>;
    delivery_count: number;
    bytes: number;
    confirmation: string;
    plan_token: string;
};

function pickInitialTab(
    overview: UnifiedProjectOverview,
    prdEnabled: boolean,
    initialTab?: ProjectHubTab,
): ProjectHubTab {
    if (initialTab && (initialTab !== 'prd' || prdEnabled)) {
        return initialTab;
    }
    if (prdEnabled && overview.workspaces.prd.enabled && !overview.workspaces.manual.enabled) {
        return 'prd';
    }
    if (overview.workspaces.manual.enabled) {
        return 'manual';
    }
    if (prdEnabled && overview.workspaces.prd.enabled) {
        return 'prd';
    }
    return 'settings';
}

export default function ProjectHub({
    api,
    actor: _actor,
    projectId,
    prdEnabled = true,
    initialTab,
    initialDocId,
    onTabChange,
    onDocChange,
    onBack,
    onManageTemplates,
    onManageAI,
    onHelp,
    onDeleted,
}: {
    api: Api;
    actor: Actor;
    projectId: string;
    prdEnabled?: boolean;
    initialTab?: ProjectHubTab;
    initialDocId?: string;
    onTabChange?: (tab: ProjectHubTab) => void;
    onDocChange?: (docId: string) => void;
    onBack: () => void;
    onManageTemplates: () => void;
    onManageAI: () => void;
    onHelp?: (articleId?: string) => void;
    onDeleted?: () => void;
}) {
    const dialog = useDialog();
    const { isAuthoringActive } = usePrdLayoutState();
    const [overview, setOverview] = useState<UnifiedProjectOverview | null>(null);
    const [tab, setTab] = useState<ProjectHubTab>(initialTab && (initialTab !== 'prd' || prdEnabled) ? initialTab : 'manual');
    const tabInitialized = useRef(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Enable manual workspace state
    const [baselines, setBaselines] = useState<Baseline[]>([]);
    const [baselinesLoaded, setBaselinesLoaded] = useState(false);
    const [selectedBaseline, setSelectedBaseline] = useState('');

    // Enable PRD workspace state
    const [prdLines, setPrdLines] = useState<PrdProductLine[]>([]);
    const [prdReqs, setPrdReqs] = useState<PrdRequirementSummary[]>([]);
    const [prdCatalogLoaded, setPrdCatalogLoaded] = useState(false);
    const [prdDocTitle, setPrdDocTitle] = useState('');
    const [prdPickedIds, setPrdPickedIds] = useState<string[]>([]);
    const [prdVersionOverrides, setPrdVersionOverrides] = useState<Record<string, string>>({});

    // Metadata form state
    const [metaName, setMetaName] = useState('');
    const [metaCustomer, setMetaCustomer] = useState('');
    const [metaPlatform, setMetaPlatform] = useState('');

    // Members state
    const [members, setMembers] = useState<MemberRow[]>([]);
    const [directory, setDirectory] = useState<DirectoryUser[]>([]);
    const [membersLoading, setMembersLoading] = useState(false);
    const [newMemberId, setNewMemberId] = useState('');
    const [newMemberAccess, setNewMemberAccess] = useState<'read' | 'write'>('read');

    // Deletion modal state
    const [deletion, setDeletion] = useState<DeletePlan | null>(null);
    const [confirmation, setConfirmation] = useState('');
    const [deleteError, setDeleteError] = useState('');

    const applyOverview = (ov: UnifiedProjectOverview, initTab = false) => {
        setOverview(ov);
        setMetaName(ov.name);
        setMetaCustomer(ov.customer || '');
        setMetaPlatform(ov.platform_name || '');
        if (initTab && !tabInitialized.current) {
            tabInitialized.current = true;
            const picked = pickInitialTab(ov, prdEnabled, initialTab);
            setTab(picked);
            onTabChange?.(picked);
        }
    };

    const reloadOverview = async (initTab = false) => {
        try {
            const ov = await api.get<UnifiedProjectOverview>(`/projects/${projectId}/overview`);
            applyOverview(ov, initTab);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        tabInitialized.current = false;
        setLoading(true);
        setError('');
        setNotice('');
        setBaselinesLoaded(false);
        setPrdCatalogLoaded(false);
        void reloadOverview(true);
    }, [api, projectId]);

    useEffect(() => {
        if (!prdEnabled && tab === 'prd') {
            setTab('manual');
            onTabChange?.('manual');
        }
    }, [prdEnabled, tab]);

    useEffect(() => {
        if (initialTab && (initialTab !== 'prd' || prdEnabled) && initialTab !== tab) {
            setTab(initialTab);
        }
    }, [initialTab, prdEnabled]);

    // Load baselines when viewing unenabled manual workspace
    useEffect(() => {
        if (!overview || tab !== 'manual' || overview.workspaces.manual.enabled || !overview.can_write || baselinesLoaded) {
            return;
        }
        let valid = true;
        api.get<Baseline[]>('/baselines')
            .then((rows) => {
                if (!valid) return;
                setBaselines(rows);
                setBaselinesLoaded(true);
                if (!selectedBaseline && rows.length) {
                    setSelectedBaseline(rows[0].id);
                }
            })
            .catch((e) => {
                if (valid) setError((e as Error).message);
            });
        return () => {
            valid = false;
        };
    }, [api, overview, tab, baselinesLoaded, selectedBaseline]);

    // Load standard PRD catalog when viewing unenabled PRD workspace
    useEffect(() => {
        if (
            !overview ||
            !prdEnabled ||
            tab !== 'prd' ||
            overview.workspaces.prd.enabled ||
            !overview.can_write ||
            prdCatalogLoaded
        ) {
            return;
        }
        let valid = true;
        Promise.all([
            api.get<PrdProductLine[]>('/prd/product-lines'),
            api.get<PrdRequirementSummary[]>('/prd/requirements?edit_status=published'),
        ])
            .then(([lines, reqs]) => {
                if (!valid) return;
                setPrdLines(lines);
                setPrdReqs(reqs);
                setPrdCatalogLoaded(true);
            })
            .catch((e) => {
                if (valid) setError((e as Error).message);
            });
        return () => {
            valid = false;
        };
    }, [api, overview, prdEnabled, tab, prdCatalogLoaded]);

    // Load members & user directory when viewing settings tab
    const loadMembersAndDirectory = async () => {
        setMembersLoading(true);
        try {
            const rows = await api.get<MemberRow[]>(`/projects/${projectId}/members`);
            setMembers(rows);
            try {
                const dir = await api.get<DirectoryUser[]>('/users/directory');
                setDirectory(dir);
            } catch {
                try {
                    const users = await api.get<DirectoryUser[]>('/users');
                    setDirectory(users);
                } catch {
                    setDirectory([]);
                }
            }
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setMembersLoading(false);
        }
    };

    useEffect(() => {
        if (!overview || tab !== 'settings' || !overview.can_manage_members) return;
        void loadMembersAndDirectory();
    }, [api, projectId, tab, overview?.can_manage_members]);

    async function switchTab(next: ProjectHubTab) {
        if (next === tab) return;
        if (
            tab === 'manual' &&
            window.onbeforeunload &&
            !(await dialog.confirm({
                title: '切换页签',
                message: '当前有未保存修改，确认切换页签？',
            }))
        ) {
            return;
        }
        setError('');
        setNotice('');
        setTab(next);
        onTabChange?.(next);
    }

    async function handleBack() {
        if (
            tab === 'manual' &&
            window.onbeforeunload &&
            !(await dialog.confirm({
                title: '返回项目列表',
                message: '当前有未保存修改，确认返回项目列表？',
            }))
        ) {
            return;
        }
        onBack();
    }

    async function handleEnableManual(e: React.FormEvent) {
        e.preventDefault();
        if (!selectedBaseline) {
            setError('请选择标准手册基线。');
            return;
        }
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const updated = await api.send<UnifiedProjectOverview>(
                `/projects/${projectId}/workspaces/manual`,
                'POST',
                { baseline_id: selectedBaseline },
            );
            applyOverview(updated);
            setNotice('用户手册工作区已开启。');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleEnablePrd(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const hasOverrides = Object.keys(prdVersionOverrides).length > 0;
            const updated = await api.send<UnifiedProjectOverview>(
                `/projects/${projectId}/workspaces/prd`,
                'POST',
                {
                    document_title: prdDocTitle.trim(),
                    requirement_ids: prdPickedIds,
                    ...(hasOverrides ? { version_overrides: prdVersionOverrides } : {}),
                },
            );
            applyOverview(updated);
            setNotice('需求规格工作区已开启。');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleSaveMetadata(e: React.FormEvent) {
        e.preventDefault();
        if (!metaName.trim()) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const updated = await api.send<UnifiedProjectOverview>(`/projects/${projectId}/metadata`, 'PUT', {
                name: metaName.trim(),
                customer: metaCustomer.trim(),
                platform_name: metaPlatform.trim(),
            });
            applyOverview(updated);
            setNotice('项目元数据已保存。');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleAddMember(e: React.FormEvent) {
        e.preventDefault();
        if (!newMemberId) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/projects/${projectId}/members`, 'POST', {
                actor_id: newMemberId,
                access: newMemberAccess,
            });
            setNewMemberId('');
            setNotice('成员已添加，权限同步应用于本项目所有工作区。');
            await Promise.all([loadMembersAndDirectory(), reloadOverview(false)]);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleUpdateMemberAccess(actorId: string, access: string) {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/projects/${projectId}/members`, 'POST', {
                actor_id: actorId,
                access,
            });
            setNotice('成员权限已更新。');
            await loadMembersAndDirectory();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleRemoveMember(actorId: string) {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/projects/${projectId}/members/${encodeURIComponent(actorId)}`, 'DELETE', {});
            setNotice('成员已移除。');
            await Promise.all([loadMembersAndDirectory(), reloadOverview(false)]);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleArchiveToggle() {
        if (!overview) return;
        const nextArchived = overview.status !== 'archived';
        if (
            !(await dialog.confirm({
                title: nextArchived ? '归档项目' : '恢复项目',
                message: nextArchived
                    ? '归档后将停止本项目所有工作区的内容编辑，历史交付文件仍可下载。确认归档？'
                    : '恢复这个项目？',
            }))
        ) {
            return;
        }
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/projects/${projectId}/archive`, 'PUT', {
                expected_revision: overview.edit_version,
                archived: nextArchived,
            });
            setNotice(nextArchived ? '项目已归档。' : '项目已恢复。');
            await reloadOverview(false);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function openDeletePreview() {
        setBusy(true);
        setError('');
        setDeleteError('');
        setConfirmation('');
        try {
            setDeletion(await api.get<DeletePlan>(`/projects/${projectId}/deletion-preview`));
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function handleDeleteProject(e: React.FormEvent) {
        e.preventDefault();
        if (!deletion || confirmation !== deletion.confirmation) return;
        setBusy(true);
        setDeleteError('');
        try {
            await api.send(`/projects/${projectId}/delete`, 'POST', {
                confirmation,
                plan_token: deletion.plan_token,
            });
            setDeletion(null);
            if (onDeleted) onDeleted();
            else onBack();
        } catch (err) {
            setDeleteError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    if (loading) {
        return <Busy text="正在打开项目工作台…" />;
    }

    if (!overview) {
        return (
            <div className="page">
                <ErrorBox error={error || '无法加载项目概览。'} />
                <Button onClick={onBack}>
                    <ArrowLeft size={16} />返回项目管理
                </Button>
            </div>
        );
    }

    const writable = overview.can_write && overview.status !== 'archived';
    const prdImmersiveActive = tab === 'prd' && prdEnabled && overview.workspaces.prd.enabled && isAuthoringActive;
    const nonOwnerMembers = members.filter((m) => m.actor !== overview.owner);
    const candidateUsers = directory.filter(
        (u) =>
            u.active !== false &&
            !u.protected &&
            u.id !== overview.owner &&
            !members.some((m) => m.actor === u.id),
    );

    return (
        <div
            className={`project-hub ${prdImmersiveActive ? 'prd-authoring-immersive' : ''}`.trim()}
            data-testid="project-hub"
            data-prd-authoring={prdImmersiveActive ? 'true' : 'false'}
        >
            {!prdImmersiveActive && (
                <header className="hub-header">
                <div className="hub-header-main">
                    <button type="button" className="back-link" onClick={handleBack}>
                        <ArrowLeft size={14} />返回项目管理
                    </button>
                    <div className="hub-title-row">
                        <h1>{overview.name}</h1>
                        <Badge tone={overview.status === 'archived' ? 'neutral' : 'green'}>
                            {overview.status === 'archived' ? '已归档' : '草稿'}
                        </Badge>
                        {!overview.can_write && <Badge tone="neutral">只读</Badge>}
                    </div>
                    <p className="muted">
                        客户：{overview.customer || '未填写'} · 平台：{overview.platform_name || '未填写'} · 创建人：
                        {overview.creator_name || overview.owner}
                    </p>
                </div>

                <div className="hub-tabs" role="tablist" aria-label="项目工作区">
                    {prdEnabled && (
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === 'prd'}
                            className={`hub-tab ${tab === 'prd' ? 'active' : ''}`}
                            onClick={() => switchTab('prd')}
                        >
                            <FileText size={15} />
                            <span>需求规格</span>
                            {!overview.workspaces.prd.enabled && <small className="hub-tab-hint">未开启</small>}
                        </button>
                    )}
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === 'manual'}
                        className={`hub-tab ${tab === 'manual' ? 'active' : ''}`}
                        onClick={() => switchTab('manual')}
                    >
                        <BookOpen size={15} />
                        <span>用户手册</span>
                        {!overview.workspaces.manual.enabled && <small className="hub-tab-hint">未开启</small>}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === 'settings'}
                        className={`hub-tab ${tab === 'settings' ? 'active' : ''}`}
                        onClick={() => switchTab('settings')}
                    >
                        <Settings size={15} />
                        <span>成员与设置</span>
                        <small className="hub-tab-hint">{overview.member_count}</small>
                    </button>
                </div>
            </header>
            )}

            {(!prdImmersiveActive || Boolean(error) || Boolean(notice)) && (
                <div className="hub-feedback">
                    <ErrorBox error={error} onClose={() => setError('')} />
                    {notice && (
                        <p className="notice" role="status" style={{ marginBottom: 12 }}>
                            {notice}
                        </p>
                    )}
                </div>
            )}

            {tab === 'prd' && prdEnabled && (
                overview.workspaces.prd.enabled ? (
                    <PrdWorkspace
                        api={api}
                        projectId={projectId}
                        onBack={handleBack}
                        embedded
                        projectName={overview.name}
                        manualWorkspaceEnabled={overview.workspaces.manual.enabled}
                        memberCount={overview.member_count}
                        onSwitchProjectTab={(next) => void switchTab(next)}
                    />
                ) : (
                    <section className="page hub-onboarding" aria-label="开启需求规格工作区">
                        <div className="hub-card">
                            <div className="hub-onboarding-head">
                                <span className="square-icon">
                                    <FileText size={22} />
                                </span>
                                <div>
                                    <h2>尚未开启需求规格工作区</h2>
                                    <p className="muted">
                                        开启后可直接从标准需求库跨产品线选配需求、定制编写并交付 Word 需求规格说明书，与本项目共享元数据与成员权限。
                                    </p>
                                </div>
                            </div>
                            {writable ? (
                                <form onSubmit={handleEnablePrd}>
                                    <Field label="需求规格文档标题（选填）">
                                        <input
                                            maxLength={200}
                                            value={prdDocTitle}
                                            disabled={busy}
                                            onChange={(e) => setPrdDocTitle(e.target.value)}
                                            placeholder={`默认：${overview.name}需求规格说明书`}
                                        />
                                    </Field>
                                    <div className="field">
                                        <span>预选标准需求（可选，开启后也可随时增删）</span>
                                        <PrdRequirementTreeSelect
                                            requirements={prdReqs}
                                            productLines={prdLines}
                                            selectedIds={prdPickedIds}
                                            onChange={setPrdPickedIds}
                                            versionOverrides={prdVersionOverrides}
                                            onVersionOverridesChange={setPrdVersionOverrides}
                                            disabled={busy}
                                            emptyText="当前标准需求库尚无已发布条目，可直接开启空白需求规格工作区。"
                                        />
                                    </div>
                                    <div className="form-footer">
                                        <Button type="submit" kind="primary" disabled={busy}>
                                            {busy ? '开启中…' : '开启需求规格工作区'}
                                        </Button>
                                    </div>
                                </form>
                            ) : (
                                <p className="muted">当前账户无编辑权限或项目已归档，暂不能开启需求规格工作区。</p>
                            )}
                        </div>
                    </section>
                )
            )}

            {tab === 'manual' && (
                overview.workspaces.manual.enabled ? (
                    <Editor
                        api={api}
                        projectId={projectId}
                        initialDocId={initialDocId}
                        onDocChange={onDocChange}
                        onBack={handleBack}
                        onManageTemplates={onManageTemplates}
                        onManageAI={onManageAI}
                        onHelp={onHelp}
                        embedded
                    />
                ) : (
                    <section className="page hub-onboarding" aria-label="开启用户手册工作区">
                        <div className="hub-card">
                            <div className="hub-onboarding-head">
                                <span className="square-icon">
                                    <BookOpen size={22} />
                                </span>
                                <div>
                                    <h2>尚未开启用户手册工作区</h2>
                                    <p className="muted">
                                        绑定标准手册基线后即可在线定制章节、管理图片并同源导出 Docusaurus ZIP 与 Word 手册，与本项目共享元数据与成员权限。
                                    </p>
                                </div>
                            </div>
                            {writable ? (
                                <form onSubmit={handleEnableManual}>
                                    <Field label="选择标准手册基线">
                                        <select
                                            required
                                            value={selectedBaseline}
                                            disabled={busy}
                                            onChange={(e) => setSelectedBaseline(e.target.value)}
                                        >
                                            <option value="">请选择标准手册基线</option>
                                            {baselines.map((b) => (
                                                <option key={b.id} value={b.id}>
                                                    {b.display_name || b.id}
                                                </option>
                                            ))}
                                        </select>
                                    </Field>
                                    {baselinesLoaded && !baselines.length && (
                                        <p className="warning-text">尚无可用标准手册基线，请先在「标准手册源」中导入。</p>
                                    )}
                                    <div className="form-footer">
                                        <Button type="submit" kind="primary" disabled={busy || !selectedBaseline}>
                                            {busy ? '开启中…' : '绑定基线并开启用户手册'}
                                        </Button>
                                    </div>
                                </form>
                            ) : (
                                <p className="muted">当前账户无编辑权限或项目已归档，暂不能开启用户手册工作区。</p>
                            )}
                        </div>
                    </section>
                )
            )}

            {tab === 'settings' && (
                <section className="page hub-settings-grid" aria-label="项目成员与设置">
                    <div className="hub-card">
                        <h3>项目共享元数据</h3>
                        <p className="muted" style={{ marginBottom: 16 }}>
                            以下信息在「用户手册」与「需求规格」两个工作区之间实时共享。
                        </p>
                        <form onSubmit={handleSaveMetadata}>
                            <Field label="项目名称">
                                <input
                                    required
                                    maxLength={200}
                                    value={metaName}
                                    disabled={!writable || busy}
                                    onChange={(e) => setMetaName(e.target.value)}
                                />
                            </Field>
                            <div className="form-columns">
                                <Field label="客户名称">
                                    <input
                                        maxLength={200}
                                        value={metaCustomer}
                                        disabled={!writable || busy}
                                        onChange={(e) => setMetaCustomer(e.target.value)}
                                    />
                                </Field>
                                <Field label="平台名称">
                                    <input
                                        maxLength={200}
                                        value={metaPlatform}
                                        disabled={!writable || busy}
                                        onChange={(e) => setMetaPlatform(e.target.value)}
                                    />
                                </Field>
                            </div>
                            {writable && (
                                <div className="form-footer">
                                    <Button type="submit" kind="primary" disabled={busy || !metaName.trim()}>
                                        {busy ? '保存中…' : '保存项目信息'}
                                    </Button>
                                </div>
                            )}
                        </form>
                    </div>

                    <div className="hub-card">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                            <UsersIcon size={17} />
                            <h3>项目成员与权限</h3>
                        </div>
                        <p className="muted" style={{ marginBottom: 14 }}>
                            创建者：{overview.creator_name || overview.owner}（始终保留完整访问权限）。协作成员权限统一作用于本项目的用户手册与需求规格。
                        </p>

                        {overview.can_manage_members ? (
                            <>
                                <form className="hub-member-add" onSubmit={handleAddMember}>
                                    <Field label="选择协作成员">
                                        <select
                                            value={newMemberId}
                                            disabled={busy || membersLoading}
                                            onChange={(e) => setNewMemberId(e.target.value)}
                                        >
                                            <option value="">请选择用户</option>
                                            {candidateUsers.map((u) => (
                                                <option key={u.id} value={u.id}>
                                                    {u.username}（{ROLE_LABELS[u.role] || u.role}）
                                                </option>
                                            ))}
                                        </select>
                                    </Field>
                                    <Field label="授予权限">
                                        <select
                                            value={newMemberAccess}
                                            disabled={busy}
                                            onChange={(e) => setNewMemberAccess(e.target.value as 'read' | 'write')}
                                        >
                                            <option value="read">只读</option>
                                            <option value="write">可编辑</option>
                                        </select>
                                    </Field>
                                    <Button type="submit" kind="primary" disabled={busy || !newMemberId}>
                                        <UserPlus size={15} />添加成员
                                    </Button>
                                </form>

                                {membersLoading ? (
                                    <Busy text="正在加载成员列表…" />
                                ) : !nonOwnerMembers.length ? (
                                    <p className="muted">尚未添加协作成员。</p>
                                ) : (
                                    <div className="users-table-wrap">
                                        <table className="users-table">
                                            <thead>
                                                <tr>
                                                    <th>成员</th>
                                                    <th>项目权限</th>
                                                    <th>操作</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {nonOwnerMembers.map((m) => (
                                                    <tr key={m.actor}>
                                                        <td>{m.username || m.actor}</td>
                                                        <td>
                                                            <select
                                                                aria-label={`项目权限 ${m.username || m.actor}`}
                                                                value={m.access}
                                                                disabled={busy}
                                                                onChange={(e) =>
                                                                    void handleUpdateMemberAccess(m.actor, e.target.value)
                                                                }
                                                            >
                                                                <option value="read">只读</option>
                                                                <option value="write">可编辑</option>
                                                            </select>
                                                        </td>
                                                        <td>
                                                            <Button
                                                                type="button"
                                                                kind="danger-quiet"
                                                                aria-label={`移除成员 ${m.username || m.actor}`}
                                                                disabled={busy}
                                                                onClick={() => void handleRemoveMember(m.actor)}
                                                            >
                                                                移除
                                                            </Button>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </>
                        ) : (
                            <p className="muted">
                                当前项目共 {overview.member_count} 位协作成员；仅管理员或项目负责人可维护成员权限。
                            </p>
                        )}
                    </div>

                    {(overview.can_write || overview.can_delete) && (
                        <div className="hub-card">
                            <h3>项目生命周期</h3>
                            <p className="muted" style={{ marginBottom: 14 }}>
                                归档后将停止所有工作区的内容修改，历史交付物仍可下载；删除将永久移除项目及其全部工作区内容。
                            </p>
                            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                {overview.can_write && (
                                    <Button type="button" disabled={busy} onClick={() => void handleArchiveToggle()}>
                                        <Archive size={15} />
                                        {overview.status === 'archived' ? '恢复项目' : '归档项目'}
                                    </Button>
                                )}
                                {overview.can_delete && (
                                    <Button
                                        type="button"
                                        kind="danger-quiet"
                                        disabled={busy}
                                        onClick={() => void openDeletePreview()}
                                    >
                                        <Trash2 size={15} />
                                        删除项目
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}
                </section>
            )}

            {deletion && (
                <Modal
                    title="删除项目"
                    onClose={() => {
                        if (!busy) setDeletion(null);
                    }}
                >
                    <form onSubmit={handleDeleteProject}>
                        <p>
                            将永久删除项目「{deletion.name}」的编辑内容、上传图片、AI 草稿、需求规格数据、成员授权及全部交付文件。标准基线与标准需求库不受影响。
                        </p>
                        <p className="warning-text">此操作无法在页面撤销。如只需暂停维护，请使用归档。</p>
                        <Field label="删除项目确认文字" hint={`请输入：${deletion.confirmation}`}>
                            <input
                                autoFocus
                                value={confirmation}
                                onChange={(e) => setConfirmation(e.target.value)}
                                autoComplete="off"
                                disabled={busy}
                            />
                        </Field>
                        <ErrorBox error={deleteError} />
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setDeletion(null)}>
                                取消
                            </Button>
                            <Button
                                type="submit"
                                kind="danger-quiet"
                                disabled={busy || confirmation !== deletion.confirmation}
                            >
                                {busy ? '删除中…' : '确认删除项目'}
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}
        </div>
    );
}
