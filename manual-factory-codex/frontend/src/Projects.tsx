import { useEffect, useState } from 'react';
import AdminOverview from './AdminOverview';
import { Archive, ArrowRight, BookOpen, FileText, FolderKanban, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Api } from './api';
import type { Actor, Baseline, ProjectHubTab, UnifiedProjectOverview, UnifiedProjectSummary } from './types';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from './ui';
import HelpButton from './help/HelpButton';
import PrdRequirementTreeSelect from './prd/PrdRequirementTreeSelect';
import type { PrdProductLine, PrdRequirementSummary } from './prd/types';

type DeletePlan = {
    project_id: string;
    name: string;
    counts: Record<string, number>;
    delivery_count: number;
    bytes: number;
    confirmation: string;
    plan_token: string;
};

type WorkspaceFilter = 'all' | 'manual' | 'prd';
type StatusFilter = 'all' | 'active' | 'archived';
type ProjectSort = 'updated_desc' | 'updated_asc' | 'name_asc';

export function normalizeUnifiedProject(
    raw: Partial<UnifiedProjectSummary> & { id: string; name: string },
): UnifiedProjectSummary {
    const baselineId = raw.baseline_id ?? null;
    const projectKind = raw.project_kind ?? (baselineId ? 'standard' : 'container');
    const editVersion = raw.edit_version ?? 1;
    const workspaces = raw.workspaces ?? {
        manual: {
            enabled: !!baselineId && projectKind !== 'material',
            baseline_id: baselineId,
            edit_version: baselineId ? editVersion : null,
        },
        prd: {
            enabled: projectKind === 'prd',
            document_title: '',
            draft_revision: null,
            item_count: 0,
            delivery_count: 0,
        },
    };
    return {
        id: raw.id,
        owner: raw.owner ?? '',
        creator_name: raw.creator_name ?? raw.owner ?? '',
        name: raw.name,
        customer: raw.customer ?? '',
        platform_name: raw.platform_name ?? '',
        status: raw.status ?? 'draft',
        project_kind: projectKind,
        baseline_id: baselineId,
        edit_version: editVersion,
        can_write: raw.can_write ?? false,
        created_at: raw.created_at ?? raw.updated_at ?? new Date().toISOString(),
        updated_at: raw.updated_at ?? raw.created_at ?? new Date().toISOString(),
        workspaces,
    };
}

export default function Projects({
    api,
    actor,
    prdEnabled = true,
    onOpen,
    onHelp,
}: {
    api: Api;
    actor: Actor;
    prdEnabled?: boolean;
    onOpen: (id: string, initialTab?: ProjectHubTab) => void;
    onHelp?: () => void;
}) {
    const dialog = useDialog();
    const [items, setItems] = useState<UnifiedProjectSummary[]>([]);
    const [baselines, setBaselines] = useState<Baseline[]>([]);
    const [baselinesLoading, setBaselinesLoading] = useState(true);
    const [baselineError, setBaselineError] = useState('');
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState('');
    const [workspaceFilter, setWorkspaceFilter] = useState<WorkspaceFilter>('all');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [sortBy, setSortBy] = useState<ProjectSort>('updated_desc');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Unified container creation wizard state
    const [showCreate, setShowCreate] = useState(false);
    const [name, setName] = useState('');
    const [customer, setCustomer] = useState('');
    const [platform, setPlatform] = useState('');
    const [enableManual, setEnableManual] = useState(false);
    const [baseline, setBaseline] = useState('');
    const [enablePrd, setEnablePrd] = useState(false);
    const [docTitle, setDocTitle] = useState('');
    const [prdLines, setPrdLines] = useState<PrdProductLine[]>([]);
    const [prdReqs, setPrdReqs] = useState<PrdRequirementSummary[]>([]);
    const [prdLoaded, setPrdLoaded] = useState(false);
    const [prdLoading, setPrdLoading] = useState(false);
    const [pickedReqIds, setPickedReqIds] = useState<string[]>([]);
    const [pickedVersionOverrides, setPickedVersionOverrides] = useState<Record<string, string>>({});
    const [modalError, setModalError] = useState('');
    const [busy, setBusy] = useState(false);

    // Rename & Delete dialogs
    const [deletion, setDeletion] = useState<DeletePlan | null>(null);
    const [confirmation, setConfirmation] = useState('');
    const [deleteError, setDeleteError] = useState('');
    const [renaming, setRenaming] = useState<UnifiedProjectSummary | null>(null);
    const [newName, setNewName] = useState('');
    const [renameError, setRenameError] = useState('');

    const reload = () => {
        setBaselinesLoading(true);
        const projectsReq = api
            .get<Array<Partial<UnifiedProjectSummary> & { id: string; name: string }>>('/projects?view=unified')
            .then((p) => {
                setItems(p.map(normalizeUnifiedProject));
            })
            .catch((e) => setError((e as Error).message))
            .finally(() => setLoading(false));

        const baselinesReq = api
            .get<Baseline[]>('/baselines')
            .then((b) => {
                setBaselines(b);
                setBaselineError('');
            })
            .catch((e) => setBaselineError((e as Error).message))
            .finally(() => setBaselinesLoading(false));

        return Promise.all([projectsReq, baselinesReq]);
    };

    useEffect(() => {
        void reload();
    }, [api]);

    useEffect(() => {
        if (showCreate && enableManual && !baseline && baselines.length === 1) {
            setBaseline(baselines[0].id);
        }
    }, [showCreate, enableManual, baseline, baselines]);

    useEffect(() => {
        if (!prdEnabled && workspaceFilter === 'prd') {
            setWorkspaceFilter('all');
        }
    }, [prdEnabled, workspaceFilter]);

    useEffect(() => {
        if (!showCreate || !enablePrd || !prdEnabled || prdLoaded) return;
        let valid = true;
        setPrdLoading(true);
        Promise.all([
            api.get<PrdProductLine[]>('/prd/product-lines'),
            api.get<PrdRequirementSummary[]>('/prd/requirements?edit_status=published'),
        ])
            .then(([lines, reqs]) => {
                if (!valid) return;
                setPrdLines(lines);
                setPrdReqs(reqs);
                setPrdLoaded(true);
                setPrdLoading(false);
            })
            .catch((e) => {
                if (!valid) return;
                setModalError((e as Error).message);
                setPrdLoading(false);
            });
        return () => {
            valid = false;
        };
    }, [api, showCreate, enablePrd, prdEnabled, prdLoaded]);

    function resetCreateForm() {
        setModalError('');
        setName('');
        setCustomer('');
        setPlatform('');
        setEnableManual(false);
        setBaseline('');
        setEnablePrd(false);
        setDocTitle('');
        setPickedReqIds([]);
        setPickedVersionOverrides({});
    }

    function openCreateWizard() {
        resetCreateForm();
        const shouldEnableManual = baselinesLoading || baselines.length > 0;
        setEnableManual(shouldEnableManual);
        setBaseline(baselines.length === 1 ? baselines[0].id : '');
        setShowCreate(true);
    }

    function closeCreateWizard() {
        if (busy) return;
        setShowCreate(false);
        resetCreateForm();
    }

    async function create(e: React.FormEvent) {
        e.preventDefault();
        if (!name.trim()) return;
        if (enableManual && !baseline) {
            setModalError('开启用户手册工作区时必须选择标准手册基线。');
            return;
        }
        setBusy(true);
        setModalError('');
        try {
            const hasOverrides = prdEnabled && enablePrd && Object.keys(pickedVersionOverrides).length > 0;
            const created = await api.send<UnifiedProjectOverview>('/projects/container', 'POST', {
                name: name.trim(),
                customer: customer.trim(),
                platform_name: platform.trim(),
                enable_manual: enableManual,
                baseline_id: enableManual ? baseline : null,
                enable_prd: prdEnabled && enablePrd,
                document_title: prdEnabled && enablePrd ? docTitle.trim() : '',
                requirement_ids: prdEnabled && enablePrd ? pickedReqIds : [],
                ...(hasOverrides ? { version_overrides: pickedVersionOverrides } : {}),
            });
            const initialTab: ProjectHubTab | undefined =
                prdEnabled && enablePrd && !enableManual
                    ? 'prd'
                    : enableManual
                      ? 'manual'
                      : 'settings';
            setShowCreate(false);
            resetCreateForm();
            onOpen(created.id, initialTab);
        } catch (err) {
            setModalError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function archive(p: UnifiedProjectSummary) {
        if (
            !(await dialog.confirm({
                title: p.status === 'archived' ? '恢复项目' : '归档项目',
                message:
                    p.status === 'archived'
                        ? '恢复这个项目？'
                        : '归档后将停止内容编辑，历史交付文件仍可下载。确认归档？',
            }))
        ) {
            return;
        }
        try {
            await api.send(`/projects/${p.id}/archive`, 'PUT', {
                expected_revision: p.edit_version,
                archived: p.status !== 'archived',
            });
            await reload();
        } catch (e) {
            setError((e as Error).message);
        }
    }

    async function previewDelete(p: UnifiedProjectSummary) {
        setError('');
        setBusy(true);
        setDeleteError('');
        setConfirmation('');
        try {
            setDeletion(await api.get<DeletePlan>(`/projects/${p.id}/deletion-preview`));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function deleteProject(e: React.FormEvent) {
        e.preventDefault();
        if (!deletion || confirmation !== deletion.confirmation) return;
        setBusy(true);
        setDeleteError('');
        try {
            const result = await api.send<{ cleanup_pending: boolean }>(
                `/projects/${deletion.project_id}/delete`,
                'POST',
                { confirmation, plan_token: deletion.plan_token },
            );
            setDeletion(null);
            setNotice(
                result.cleanup_pending
                    ? '项目已删除，部分文件暂时被占用，后台将继续清理。'
                    : '项目已删除。',
            );
            await reload();
        } catch (err) {
            setDeleteError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function renameProject(e: React.FormEvent) {
        e.preventDefault();
        if (!renaming || !newName.trim()) return;
        setBusy(true);
        setRenameError('');
        try {
            await api.send(`/projects/${renaming.id}/metadata`, 'PUT', {
                name: newName.trim(),
            });
            setRenaming(null);
            setNotice('项目名称已更新。');
            await reload();
        } catch (err) {
            setRenameError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const filtered = items
        .filter((p) => {
            if (workspaceFilter === 'manual' && !p.workspaces.manual.enabled) return false;
            if (workspaceFilter === 'prd' && !p.workspaces.prd.enabled) return false;
            if (statusFilter === 'active' && p.status === 'archived') return false;
            if (statusFilter === 'archived' && p.status !== 'archived') return false;
            const haystack = [
                p.name,
                p.customer,
                p.platform_name,
                p.creator_name,
                p.workspaces.prd.document_title,
            ]
                .join(' ')
                .toLowerCase();
            return haystack.includes(query.trim().toLowerCase());
        })
        .sort((a, b) => {
            if (sortBy === 'name_asc') return a.name.localeCompare(b.name, 'zh-CN');
            const ta = Date.parse(a.updated_at) || 0;
            const tb = Date.parse(b.updated_at) || 0;
            return sortBy === 'updated_asc' ? ta - tb : tb - ta;
        });

    const manualCount = items.filter((p) => p.workspaces.manual.enabled).length;
    const prdCount = items.filter((p) => p.workspaces.prd.enabled).length;
    const activeCount = items.filter((p) => p.status !== 'archived').length;
    const archivedCount = items.filter((p) => p.status === 'archived').length;

    return (
        <div className="page">
            <div className="page-heading">
                <div>
                    <span className="eyebrow">UNIFIED PROJECT WORKSPACE</span>
                    <h1>项目管理</h1>
                    <p>以客户项目为容器，按需开启用户手册与需求规格工作区，共享元数据与成员权限。</p>
                </div>
                <span style={{ display: 'flex', gap: 8 }}>
                    {onHelp && <HelpButton onClick={onHelp} />}
                    {actor.role !== 'viewer' && (
                        <Button kind="primary" onClick={openCreateWizard}>
                            <Plus size={18} />新建项目
                        </Button>
                    )}
                </span>
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <Toast message={notice} tone="success" onClose={() => setNotice('')} />}
            {actor.role === 'admin' && <AdminOverview api={api} />}

            <div className="overview-strip">
                <div>
                    <b>{items.filter((p) => p.status !== 'archived').length.toString().padStart(2, '0')}</b>
                    <span>正在维护的项目</span>
                </div>
                <div>
                    <b>{manualCount.toString().padStart(2, '0')}</b>
                    <span>已开启用户手册</span>
                </div>
                {prdEnabled && (
                    <div>
                        <b>{prdCount.toString().padStart(2, '0')}</b>
                        <span>已开启需求规格</span>
                    </div>
                )}
                <div className="overview-message">
                    <FolderKanban size={24} />
                    <span>
                        一个客户项目
                        <br />
                        <strong>多工作区协同交付</strong>
                    </span>
                </div>
            </div>

            <div className="list-toolbar" style={{ flexWrap: 'wrap', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <h2>
                        所有项目 <span>{filtered.length}</span>
                    </h2>
                    <div className="workspace-filters" role="group" aria-label="按工作区筛选">
                        <button
                            type="button"
                            className={`workspace-filter-btn ${workspaceFilter === 'all' ? 'active' : ''}`}
                            aria-pressed={workspaceFilter === 'all'}
                            onClick={() => setWorkspaceFilter('all')}
                        >
                            全部 ({items.length})
                        </button>
                        <button
                            type="button"
                            className={`workspace-filter-btn ${workspaceFilter === 'manual' ? 'active' : ''}`}
                            aria-pressed={workspaceFilter === 'manual'}
                            onClick={() => setWorkspaceFilter('manual')}
                        >
                            含用户手册 ({manualCount})
                        </button>
                        {prdEnabled && (
                            <button
                                type="button"
                                className={`workspace-filter-btn ${workspaceFilter === 'prd' ? 'active' : ''}`}
                                aria-pressed={workspaceFilter === 'prd'}
                                onClick={() => setWorkspaceFilter('prd')}
                            >
                                含需求规格 ({prdCount})
                            </button>
                        )}
                    </div>
                    <div className="workspace-filters status-filters" role="group" aria-label="按状态筛选">
                        <button
                            type="button"
                            className={`workspace-filter-btn ${statusFilter === 'all' ? 'active' : ''}`}
                            aria-pressed={statusFilter === 'all'}
                            onClick={() => setStatusFilter('all')}
                        >
                            全部 ({items.length})
                        </button>
                        <button
                            type="button"
                            className={`workspace-filter-btn ${statusFilter === 'active' ? 'active' : ''}`}
                            aria-pressed={statusFilter === 'active'}
                            onClick={() => setStatusFilter('active')}
                        >
                            进行中 ({activeCount})
                        </button>
                        <button
                            type="button"
                            className={`workspace-filter-btn ${statusFilter === 'archived' ? 'active' : ''}`}
                            aria-pressed={statusFilter === 'archived'}
                            onClick={() => setStatusFilter('archived')}
                        >
                            已归档 ({archivedCount})
                        </button>
                    </div>
                </div>
                <div className="project-toolbar-controls">
                    <label className="project-sort">
                        <span>排序</span>
                        <select
                            aria-label="排序方式"
                            value={sortBy}
                            onChange={(e) => setSortBy(e.target.value as ProjectSort)}
                        >
                            <option value="updated_desc">最近更新（新→旧）</option>
                            <option value="updated_asc">最近更新（旧→新）</option>
                            <option value="name_asc">项目名称</option>
                        </select>
                    </label>
                    <label className="search">
                        <Search size={16} />
                        <input
                            aria-label="搜索项目"
                            placeholder="搜索项目、客户、平台或创建人"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    </label>
                </div>
            </div>

            {loading ? (
                <Busy />
            ) : !filtered.length ? (
                <Empty
                    title={items.length ? '没有匹配的项目' : '尚未创建项目'}
                    action={
                        !items.length && actor.role !== 'viewer' ? (
                            <Button kind="primary" onClick={openCreateWizard}>
                                新建第一个项目<ArrowRight size={16} />
                            </Button>
                        ) : undefined
                    }
                >
                    {items.length
                        ? '试试调整工作区筛选条件或搜索其他项目名称、客户名称。'
                        : '创建一个客户项目容器，按需开启用户手册或需求规格工作区。'}
                </Empty>
            ) : (
                <div className="project-list">
                    <div className="project-row table-label">
                        <span>项目名称</span>
                        <span>已开启工作区</span>
                        <span>创建人</span>
                        <span>状态</span>
                        <span>最近更新</span>
                        <span />
                    </div>
                    {filtered.map((p) => (
                        <div className="project-row" key={p.id}>
                            <button className="project-name" onClick={() => onOpen(p.id)}>
                                <span className="project-symbol">
                                    {p.workspaces.manual.enabled ? (
                                        <BookOpen size={20} />
                                    ) : p.workspaces.prd.enabled ? (
                                        <FileText size={20} />
                                    ) : (
                                        <FolderKanban size={20} />
                                    )}
                                </span>
                                <span>
                                    <b>{p.name}</b>
                                    <small>
                                        {p.customer || '未填写客户'}
                                        {p.platform_name ? ` · ${p.platform_name}` : ''}
                                    </small>
                                </span>
                            </button>
                            <div className="workspace-badges">
                                {p.workspaces.manual.enabled && (
                                    <button
                                        type="button"
                                        className="badge-btn"
                                        title="进入用户手册工作区"
                                        onClick={() => onOpen(p.id, 'manual')}
                                    >
                                        <Badge tone="manual">用户手册</Badge>
                                    </button>
                                )}
                                {prdEnabled && p.workspaces.prd.enabled && (
                                    <button
                                        type="button"
                                        className="badge-btn"
                                        title="进入需求规格工作区"
                                        onClick={() => onOpen(p.id, 'prd')}
                                    >
                                        <Badge tone="prd">需求规格</Badge>
                                    </button>
                                )}
                                {!p.workspaces.manual.enabled && !(prdEnabled && p.workspaces.prd.enabled) && (
                                    <Badge tone="neutral">未开启工作区</Badge>
                                )}
                            </div>
                            <span className="project-creator" title={p.creator_name}>
                                {p.creator_name}
                            </span>
                            <span>
                                <Badge tone={p.status === 'archived' ? 'neutral' : 'green'}>
                                    {p.status === 'archived' ? '已归档' : '草稿'}
                                </Badge>
                                {!p.can_write && <small className="muted">只读</small>}
                            </span>
                            <time>{new Date(p.updated_at).toLocaleDateString('zh-CN')}</time>
                            <div className="row-actions">
                                {p.can_write && p.status !== 'archived' && (
                                    <button
                                        aria-label={`修改项目名称 ${p.name}`}
                                        title="修改项目名称"
                                        disabled={busy}
                                        onClick={() => {
                                            setRenaming(p);
                                            setNewName(p.name);
                                            setRenameError('');
                                        }}
                                    >
                                        <Pencil size={16} />
                                    </button>
                                )}
                                {p.can_write && (
                                    <button
                                        title={p.status === 'archived' ? '恢复项目' : '归档项目'}
                                        onClick={() => void archive(p)}
                                    >
                                        <Archive size={16} />
                                    </button>
                                )}
                                {(actor.role === 'admin' || (actor.role !== 'viewer' && p.owner === actor.id)) && (
                                    <button
                                        aria-label={`删除项目 ${p.name}`}
                                        title="删除项目"
                                        disabled={busy}
                                        onClick={() => void previewDelete(p)}
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                )}
                                <button aria-label={`打开 ${p.name}`} onClick={() => onOpen(p.id)}>
                                    <ArrowRight size={18} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {renaming && (
                <Modal
                    title="修改项目名称"
                    closeDisabled={busy}
                    onClose={() => {
                        if (!busy) setRenaming(null);
                    }}
                >
                    <form onSubmit={renameProject}>
                        <Field label="项目名称">
                            <input
                                autoFocus
                                required
                                maxLength={200}
                                value={newName}
                                onChange={(e) => setNewName(e.target.value)}
                                disabled={busy}
                            />
                        </Field>
                        <p className="muted">修改后同步应用于本项目的用户手册与需求规格展示，已有交付文件保留原名称。</p>
                        <ErrorBox error={renameError} />
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setRenaming(null)}>
                                取消
                            </Button>
                            <Button type="submit" kind="primary" disabled={busy || !newName.trim()}>
                                {busy ? '保存中…' : '保存名称'}
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {deletion && (
                <Modal
                    title="删除项目"
                    closeDisabled={busy}
                    onClose={() => {
                        if (!busy) setDeletion(null);
                    }}
                >
                    <form onSubmit={deleteProject}>
                        <p>
                            将永久删除项目「{deletion.name}」的编辑内容、上传图片、AI 草稿、需求规格数据、成员授权及全部交付文件。标准基线与标准需求库不受影响。
                        </p>
                        <p className="warning-text">此操作无法在页面撤销。如只需暂停维护，请使用归档。</p>
                        <p>
                            编辑记录 {deletion.counts.overrides ?? 0} 条 · 上传图片 {deletion.counts.assets ?? 0} 张 · AI 草稿{' '}
                            {deletion.counts.ai_drafts ?? 0} 份 · 成员授权 {deletion.counts.memberships ?? 0} 项 · 交付批次{' '}
                            {deletion.delivery_count} 个
                        </p>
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

            {showCreate && (
                <Modal
                    title="新建项目"
                    closeDisabled={busy}
                    onClose={closeCreateWizard}
                >
                    <form onSubmit={create}>
                        <Field label="项目名称">
                            <input
                                required
                                maxLength={200}
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="例如：XX 智算中心一期项目"
                                disabled={busy}
                            />
                        </Field>
                        <div className="form-columns">
                            <Field label="客户名称">
                                <input
                                    maxLength={200}
                                    value={customer}
                                    onChange={(e) => setCustomer(e.target.value)}
                                    placeholder="如：XX 科技有限公司"
                                    disabled={busy}
                                />
                            </Field>
                            <Field
                                label="平台名称"
                                hint="用于项目展示及 Word 模板中的平台信息，可随时在「成员与设置」中修改。"
                            >
                                <input
                                    maxLength={200}
                                    value={platform}
                                    onChange={(e) => setPlatform(e.target.value)}
                                    placeholder="如：智算超算融合平台"
                                    disabled={busy}
                                />
                            </Field>
                        </div>

                        <div className="workspace-option-card">
                            <label className="check-line">
                                <input
                                    type="checkbox"
                                    checked={enableManual}
                                    disabled={busy}
                                    onChange={(e) => {
                                        const checked = e.target.checked;
                                        setEnableManual(checked);
                                        if (checked && !baseline && baselines.length === 1) {
                                            setBaseline(baselines[0].id);
                                        }
                                    }}
                                />
                                <b>开启用户手册工作区</b>
                                <span className="muted">绑定标准手册基线，支持在线编辑、Docusaurus ZIP 与 Word 交付</span>
                            </label>
                            {enableManual && (
                                <div style={{ marginTop: 12 }}>
                                    {baselinesLoading ? (
                                        <Busy text="正在加载标准基线…" />
                                    ) : (
                                        <>
                                            <Field label="标准手册基线">
                                                <select
                                                    required
                                                    value={baseline}
                                                    disabled={busy}
                                                    onChange={(e) => setBaseline(e.target.value)}
                                                >
                                                    <option value="">请选择标准手册基线</option>
                                                    {baselines.map((b) => (
                                                        <option key={b.id} value={b.id}>
                                                            {b.display_name || b.id}
                                                        </option>
                                                    ))}
                                                </select>
                                            </Field>
                                            {!baselines.length && (
                                                <p className="warning-text">
                                                    尚无标准手册基线，请先导入标准手册，或取消勾选以先创建项目容器。
                                                </p>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}
                        </div>

                        {prdEnabled && (
                            <div className="workspace-option-card">
                                <label className="check-line">
                                    <input
                                        type="checkbox"
                                        checked={enablePrd}
                                        disabled={busy}
                                        onChange={(e) => setEnablePrd(e.target.checked)}
                                    />
                                    <b>开启需求规格工作区</b>
                                    <span className="muted">从标准需求库选配需求、定制编辑并导出 Word 需求规格说明书</span>
                                </label>
                                {enablePrd && (
                                    <div style={{ marginTop: 12 }}>
                                        <Field label="需求规格文档标题（选填）">
                                            <input
                                                maxLength={200}
                                                value={docTitle}
                                                disabled={busy}
                                                onChange={(e) => setDocTitle(e.target.value)}
                                                placeholder="默认自动生成「项目名称+需求规格说明书」"
                                            />
                                        </Field>
                                        <div className="field">
                                            <span>预选标准需求（可选，创建后也可在工作台随时增删）</span>
                                            {prdLoading ? (
                                                <Busy text="正在加载标准需求库…" />
                                            ) : (
                                                <PrdRequirementTreeSelect
                                                    requirements={prdReqs}
                                                    productLines={prdLines}
                                                    selectedIds={pickedReqIds}
                                                    onChange={setPickedReqIds}
                                                    versionOverrides={pickedVersionOverrides}
                                                    onVersionOverridesChange={setPickedVersionOverrides}
                                                    disabled={busy}
                                                    emptyText="当前标准需求库尚无已发布条目，可先直接开启空白需求规格工作区。"
                                                />
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {!enableManual && !(prdEnabled && enablePrd) && (
                            <p className="muted">
                                当前未勾选任何工作区，将创建一个空白项目容器，进入后可随时按需开启「用户手册」或「需求规格」。
                            </p>
                        )}

                        <ErrorBox
                            error={modalError || (enableManual ? baselineError : '')}
                            onClose={() => {
                                setModalError('');
                                setBaselineError('');
                            }}
                        />
                        <div className="form-footer">
                            <Button type="button" onClick={closeCreateWizard} disabled={busy}>
                                取消
                            </Button>
                            <Button
                                type="submit"
                                kind="primary"
                                disabled={busy || !name.trim() || (enableManual && (baselinesLoading || !baseline))}
                            >
                                {busy ? '创建中…' : '创建并进入项目'}
                                <ArrowRight size={16} />
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}
        </div>
    );
}
