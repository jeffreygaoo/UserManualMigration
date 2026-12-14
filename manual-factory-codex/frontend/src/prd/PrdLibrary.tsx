import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
    AlertTriangle,
    Archive,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Eye,
    FilePlus2,
    Layers,
    Maximize2,
    Minimize2,
    Pencil,
    Save,
    Search,
    Sparkles,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { Api, ApiError } from '../api';
import type { Actor } from '../types';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdImportReview from './PrdImportReview';
import PrdRichEditor from './PrdRichEditor';
import PrdSharedToolbar from './PrdSharedToolbar';
import './prd.css';
import type {
    ImplementationStatus,
    PrdDeleteRequirementResult,
    PrdProductLine,
    PrdRequirementDetail,
    PrdRequirementSummary,
    PrdRequirementVersion,
    RichDoc,
} from './types';
import { EDIT_LABELS, EMPTY_RICH_DOC, IMPL_LABELS } from './types';

type VersionConflictInfo = {
    message: string;
    latestVersionNo: number | null;
    latestVersionId: string | null;
    publishedBy: string | null;
    publishedAt: string | null;
};

type DrawerMode = null | 'detail' | 'create';

function pickDefaultViewVersion(d: PrdRequirementDetail): PrdRequirementVersion | undefined {
    if (!d.versions.length) return undefined;
    if (d.latest_version_id) {
        const latestPub = d.versions.find((v) => v.id === d.latest_version_id);
        if (latestPub) return latestPub;
    }
    const anyPub = d.versions.find((v) => v.status === 'published');
    return anyPub || d.versions[0];
}

export default function PrdLibrary({ api, actor }: { api: Api; actor: Actor }) {
    const dialog = useDialog();
    const canMaintain = actor.role === 'admin' || actor.role === 'editor';
    const isAdmin = actor.role === 'admin';
    const [tab, setTab] = useState<'library' | 'import'>('library');
    const [lines, setLines] = useState<PrdProductLine[]>([]);
    const [selectedLine, setSelectedLine] = useState<string>('');
    const [reqs, setReqs] = useState<PrdRequirementSummary[]>([]);
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Unified right wide drawer state (#19)
    const [drawerMode, setDrawerMode] = useState<DrawerMode>(null);
    const [drawerFullscreen, setDrawerFullscreen] = useState(false);
    const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
    const [activeSectionLabel, setActiveSectionLabel] = useState('');

    // Active requirement detail
    const [detail, setDetail] = useState<PrdRequirementDetail | null>(null);
    const [activeVerId, setActiveVerId] = useState('');
    const [editing, setEditing] = useState(false);
    const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
    const [editingBaseVersionNo, setEditingBaseVersionNo] = useState<number>(0);
    const [editingSourceVer, setEditingSourceVer] = useState<PrdRequirementVersion | null>(null);
    const [editorSessionKey, setEditorSessionKey] = useState(0);
    const [versionConflict, setVersionConflict] = useState<VersionConflictInfo | null>(null);
    const [latestPreviewVer, setLatestPreviewVer] = useState<PrdRequirementVersion | null>(null);
    const [vTitle, setVTitle] = useState('');
    const [vMod, setVMod] = useState('');
    const [vSub, setVSub] = useState('');
    const [vImpl, setVImpl] = useState<ImplementationStatus>('implemented');
    const [vPending, setVPending] = useState('');
    const [vApplicable, setVApplicable] = useState<string[]>([]);
    const [vDeps, setVDeps] = useState<string[]>([]);
    const [vPre, setVPre] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [vDesc, setVDesc] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [vCons, setVCons] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [showAiComplete, setShowAiComplete] = useState(false);

    // Create form state inside drawer
    const [newLine, setNewLine] = useState('ai_compute');
    const [newMod, setNewMod] = useState('');
    const [newSub, setNewSub] = useState('');
    const [newTitle, setNewTitle] = useState('');
    const [newImpl, setNewImpl] = useState<ImplementationStatus>('implemented');
    const [newPre, setNewPre] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [newDesc, setNewDesc] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [newCons, setNewCons] = useState<RichDoc>(EMPTY_RICH_DOC);

    const reload = async () => {
        try {
            const [pl, list] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines'),
                api.get<PrdRequirementSummary[]>(`/prd/requirements${selectedLine ? `?product_line_id=${encodeURIComponent(selectedLine)}` : ''}`),
            ]);
            setLines(pl);
            setReqs(list);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api, selectedLine]);

    function syncFormFromVersion(ver: PrdRequirementVersion) {
        setVTitle(ver.title);
        setVMod(ver.module_name);
        setVSub(ver.submodule_name);
        setVImpl(ver.implementation_status);
        setVPending((ver.pending_items || []).join('\n'));
        setVApplicable(ver.applicable_versions || []);
        setVDeps(ver.dependencies || []);
        setVPre(ver.preconditions);
        setVDesc(ver.description);
        setVCons(ver.constraints);
    }

    function resetCreateForm() {
        setNewLine(selectedLine || lines[0]?.id || 'ai_compute');
        setNewMod('');
        setNewSub('');
        setNewTitle('');
        setNewImpl('implemented');
        setNewPre(EMPTY_RICH_DOC);
        setNewDesc(EMPTY_RICH_DOC);
        setNewCons(EMPTY_RICH_DOC);
    }

    const filtered = reqs.filter((r) => {
        if (!query.trim()) return true;
        const q = query.toLowerCase();
        return (r.title + ' ' + r.req_code + ' ' + r.module_name + ' ' + r.submodule_name).toLowerCase().includes(q);
    });

    const activeVer: PrdRequirementVersion | undefined =
        detail?.versions.find((v) => v.id === activeVerId) || (detail ? pickDefaultViewVersion(detail) : undefined);

    const savedDraftVer: PrdRequirementVersion | undefined = detail?.versions.find((v) => v.status === 'draft');
    const latestPublishedVer: PrdRequirementVersion | undefined = detail
        ? (detail.latest_version_id
              ? detail.versions.find((v) => v.id === detail.latest_version_id)
              : undefined) || detail.versions.find((v) => v.status === 'published')
        : undefined;

    const currentListIndex = detail ? filtered.findIndex((r) => r.id === detail.id) : -1;
    const prevReq = currentListIndex > 0 ? filtered[currentListIndex - 1] : null;
    const nextReq = currentListIndex >= 0 && currentListIndex < filtered.length - 1 ? filtered[currentListIndex + 1] : null;

    const hasUnsavedDraft = (() => {
        if (drawerMode === 'create') {
            return Boolean(
                newTitle.trim() ||
                    newMod.trim() ||
                    newSub.trim() ||
                    JSON.stringify(newPre) !== JSON.stringify(EMPTY_RICH_DOC) ||
                    JSON.stringify(newDesc) !== JSON.stringify(EMPTY_RICH_DOC) ||
                    JSON.stringify(newCons) !== JSON.stringify(EMPTY_RICH_DOC),
            );
        }
        if (drawerMode === 'detail' && editing) {
            const base = editingSourceVer || activeVer;
            if (!base) return false;
            return (
                vTitle !== base.title ||
                vMod !== base.module_name ||
                vSub !== base.submodule_name ||
                vImpl !== base.implementation_status ||
                vPending !== (base.pending_items || []).join('\n') ||
                JSON.stringify(vPre) !== JSON.stringify(base.preconditions) ||
                JSON.stringify(vDesc) !== JSON.stringify(base.description) ||
                JSON.stringify(vCons) !== JSON.stringify(base.constraints)
            );
        }
        return false;
    })();

    async function confirmDiscardIfDirty(message: string): Promise<boolean> {
        if (!hasUnsavedDraft) return true;
        return dialog.confirm({ title: '放弃未保存草稿', message, tone: 'danger' });
    }

    async function requestCloseDrawer() {
        if (busy) return;
        if (!(await confirmDiscardIfDirty('当前抽屉存在未保存草稿，确定放弃修改并关闭抽屉吗？'))) {
            return;
        }
        setEditing(false);
        setEditingDraftId(null);
        setEditingSourceVer(null);
        setVersionConflict(null);
        setLatestPreviewVer(null);
        setShowAiComplete(false);
        setActiveEditor(null);
        setActiveSectionLabel('');
        setDrawerMode(null);
        setDrawerFullscreen(false);
    }

    async function openCreateDrawer() {
        if (drawerMode && !(await confirmDiscardIfDirty('当前抽屉存在未保存草稿，确定放弃并新建标准子功能吗？'))) {
            return;
        }
        setError('');
        setEditing(false);
        setEditingDraftId(null);
        setEditingSourceVer(null);
        setVersionConflict(null);
        setShowAiComplete(false);
        setActiveEditor(null);
        setActiveSectionLabel('');
        resetCreateForm();
        setDrawerMode('create');
    }

    async function openDetail(reqId: string, options?: { keepEditing?: boolean; preferredVerId?: string; skipDirtyCheck?: boolean }) {
        if (
            !options?.skipDirtyCheck &&
            !options?.keepEditing &&
            drawerMode &&
            (drawerMode === 'create' || detail?.id !== reqId) &&
            !(await confirmDiscardIfDirty('当前抽屉存在未保存草稿，确定放弃修改并切换条目吗？'))
        ) {
            return null;
        }
        setError('');
        try {
            const d = await api.get<PrdRequirementDetail>(`/prd/requirements/${reqId}`);
            setDetail(d);
            setDrawerMode('detail');
            if (!options?.keepEditing) {
                setEditing(false);
                setEditingDraftId(null);
                setEditingSourceVer(null);
                setVersionConflict(null);
                setLatestPreviewVer(null);
                setShowAiComplete(false);
                setActiveEditor(null);
                setActiveSectionLabel('');
            }
            const preferred = options?.preferredVerId
                ? d.versions.find((v) => v.id === options.preferredVerId)
                : undefined;
            const defaultVer = preferred || pickDefaultViewVersion(d);
            if (defaultVer) {
                setActiveVerId(defaultVer.id);
                if (!options?.keepEditing) {
                    syncFormFromVersion(defaultVer);
                }
            }
            return d;
        } catch (e) {
            setError((e as Error).message);
            return null;
        }
    }

    useEffect(() => {
        if (!activeVer || editing) return;
        syncFormFromVersion(activeVer);
    }, [activeVer?.id, activeVer?.updated_at, editing]);

    // Close drawer on Escape (unless nested modal/drawer is open)
    useEffect(() => {
        if (!drawerMode) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !showAiComplete && !latestPreviewVer) {
                e.preventDefault();
                void requestCloseDrawer();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [drawerMode, showAiComplete, latestPreviewVer, hasUnsavedDraft, busy]);

    async function createRequirement(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const created = await api.send<PrdRequirementDetail>('/prd/requirements', 'POST', {
                product_line_id: newLine,
                module_name: newMod,
                submodule_name: newSub,
                title: newTitle,
                implementation_status: newImpl,
                preconditions: newPre,
                description: newDesc,
                constraints: newCons,
                publish: false,
            });
            resetCreateForm();
            setNotice(`已新建标准需求草稿 ${created.req_code}「${created.title}」。`);
            await reload();
            await openDetail(created.id, { skipDirtyCheck: true });
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function enterEditMode() {
        if (!detail || !canMaintain) return;
        const sourceVer = savedDraftVer || latestPublishedVer || activeVer;
        if (!sourceVer) return;
        setError('');
        setVersionConflict(null);
        setLatestPreviewVer(null);
        syncFormFromVersion(sourceVer);
        setEditingSourceVer(sourceVer);
        setEditingDraftId(savedDraftVer ? savedDraftVer.id : null);
        setEditingBaseVersionNo(detail.latest_version_no || 0);
        setEditorSessionKey((k) => k + 1);
        setActiveEditor(null);
        setActiveSectionLabel('');
        setEditing(true);
        if (savedDraftVer) {
            setNotice('已自动载入上次暂存草稿，可继续编辑并发布新版。');
        }
    }

    function exitEditMode() {
        setEditing(false);
        setEditingDraftId(null);
        setEditingSourceVer(null);
        setVersionConflict(null);
        setLatestPreviewVer(null);
        setActiveEditor(null);
        setActiveSectionLabel('');
        if (activeVer) {
            syncFormFromVersion(activeVer);
        }
    }

    function buildSavePayload() {
        return {
            expected_latest_version_no: editingBaseVersionNo,
            draft_version_id: editingDraftId,
            title: vTitle,
            module_name: vMod,
            submodule_name: vSub,
            preconditions: vPre,
            description: vDesc,
            constraints: vCons,
            applicable_versions: vApplicable,
            dependencies: vDeps,
            pending_items: vPending.split('\n').map((s) => s.trim()).filter(Boolean),
            implementation_status: vImpl,
        };
    }

    function handleSaveError(e: unknown) {
        const err = e as Error & { code?: string; status?: number; details?: Record<string, unknown> | null };
        const details = e instanceof ApiError ? e.details : err.details;
        if (err.code === 'PRD_VERSION_CONFLICT' || err.status === 409) {
            setVersionConflict({
                message: err.message,
                latestVersionNo:
                    typeof details?.latest_version_no === 'number' ? details.latest_version_no : null,
                latestVersionId:
                    typeof details?.latest_version_id === 'string' ? details.latest_version_id : null,
                publishedBy: typeof details?.published_by === 'string' ? details.published_by : null,
                publishedAt: typeof details?.published_at === 'string' ? details.published_at : null,
            });
        }
        setError(err.message);
    }

    async function saveTempDraft() {
        if (!detail || !editing) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<
                | PrdRequirementDetail
                | { draft?: PrdRequirementVersion; requirement?: PrdRequirementDetail; id?: string }
            >(`/prd/requirements/${detail.id}/draft`, 'PUT', buildSavePayload());
            const returnedDetail =
                res && 'versions' in res && Array.isArray(res.versions)
                    ? (res as PrdRequirementDetail)
                    : res && 'requirement' in res && res.requirement
                      ? res.requirement
                      : null;
            const returnedDraft =
                res && 'draft' in res && res.draft
                    ? res.draft
                    : returnedDetail?.versions.find((v) => v.status === 'draft');
            const returnedDraftId =
                returnedDraft?.id ||
                (res && 'id' in res && typeof res.id === 'string' ? res.id : editingDraftId);
            if (returnedDetail) {
                setDetail(returnedDetail);
            } else {
                await openDetail(detail.id, { keepEditing: true, skipDirtyCheck: true });
            }
            if (returnedDraftId) setEditingDraftId(returnedDraftId);
            if (returnedDraft) setEditingSourceVer(returnedDraft);
            setNotice('草稿已暂存，可随时退出后再次点击「编辑」继续处理。');
            await reload();
        } catch (e) {
            handleSaveError(e);
        } finally {
            setBusy(false);
        }
    }

    async function saveAndPublishVersion() {
        if (!detail || !editing) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<PrdRequirementDetail>(
                `/prd/requirements/${detail.id}/save-and-publish`,
                'POST',
                buildSavePayload(),
            );
            setEditing(false);
            setEditingDraftId(null);
            setEditingSourceVer(null);
            setVersionConflict(null);
            setLatestPreviewVer(null);
            const publishedDetail =
                res && Array.isArray(res.versions) ? res : await openDetail(detail.id, { skipDirtyCheck: true });
            if (publishedDetail) {
                setDetail(publishedDetail);
                const latestPub = pickDefaultViewVersion(publishedDetail);
                if (latestPub) {
                    setActiveVerId(latestPub.id);
                    syncFormFromVersion(latestPub);
                }
                setNotice(
                    `版本 v${publishedDetail.latest_version_no} 已保存并正式发布（已锁定为只读）。`,
                );
            } else {
                setNotice('新版本已保存并正式发布。');
            }
            await reload();
        } catch (e) {
            handleSaveError(e);
        } finally {
            setBusy(false);
        }
    }

    async function inspectLatestPublishedVersion() {
        if (!detail) return;
        setBusy(true);
        try {
            const latest = await api.get<PrdRequirementDetail>(`/prd/requirements/${detail.id}`);
            setDetail(latest);
            const pubVer = pickDefaultViewVersion(latest);
            if (pubVer) {
                setLatestPreviewVer(pubVer);
            }
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function archiveReq() {
        if (!detail || !(await dialog.confirm({ title: '归档标准需求', message: `确认归档标准需求「${detail.title}」？` }))) return;
        setBusy(true);
        try {
            await api.send(`/prd/requirements/${detail.id}/archive`, 'POST', {});
            setNotice('已归档。');
            await openDetail(detail.id, { skipDirtyCheck: true });
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function deleteReq() {
        if (!detail || !isAdmin) return;
        const confirmed = await dialog.confirm({
            title: '永久删除标准需求',
            message: `确认永久删除标准需求 ${detail.req_code}「${detail.title}」及其全部版本？\n\n若该需求已被任何项目引用，系统将拒绝删除并提示改用归档；删除后不可恢复。`,
            confirmText: '确认删除',
            tone: 'danger',
        });
        if (!confirmed) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<PrdDeleteRequirementResult>(`/prd/requirements/${detail.id}`, 'DELETE', {});
            const removedTitle = `${detail.req_code}「${detail.title}」`;
            setEditing(false);
            setEditingDraftId(null);
            setEditingSourceVer(null);
            setVersionConflict(null);
            setShowAiComplete(false);
            setDetail(null);
            setDrawerMode(null);
            setDrawerFullscreen(false);
            setNotice(
                res?.cleanup_pending
                    ? `已永久删除标准需求 ${removedTitle}（部分图片资产将在后台继续清理）。`
                    : `已永久删除标准需求 ${removedTitle}。`,
            );
            await reload();
        } catch (e) {
            if (e instanceof ApiError && e.code === 'PRD_REQUIREMENT_IN_USE') {
                const count =
                    typeof e.details?.project_count === 'number'
                        ? e.details.project_count
                        : typeof e.details?.referenced_project_count === 'number'
                          ? e.details.referenced_project_count
                          : null;
                setError(
                    count !== null
                        ? `该标准需求已被 ${count} 个项目引用，暂不支持物理删除，请改用归档。`
                        : e.message,
                );
            } else {
                setError((e as Error).message);
            }
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="page prd-full-page prd-library-page" data-testid="prd-library-root">
            <div className="page-heading prd-workspace-heading">
                <div>
                    <span className="eyebrow">PRD STANDARD LIBRARY</span>
                    <h1>标准需求库</h1>
                    <p>沉淀智算、超算、API 平台、智能体标准子功能，支持从 Word 导入审核与不可变版本发布。</p>
                </div>
                <div className="prd-inline-actions">
                    {canMaintain && (
                        <>
                            {tab !== 'import' && (
                                <Button onClick={() => setTab('import')}>
                                    <Upload size={15} />导入 Word 需规
                                </Button>
                            )}
                            <Button kind="primary" onClick={() => void openCreateDrawer()}>
                                <FilePlus2 size={15} />新增标准子功能
                            </Button>
                        </>
                    )}
                </div>
            </div>

            <div className="prd-tabs prd-workspace-tabs">
                <button className={tab === 'library' ? 'active' : ''} onClick={() => setTab('library')}><Layers size={14} /> 标准需求目录</button>
                {canMaintain && <button className={tab === 'import' ? 'active' : ''} onClick={() => setTab('import')}><Upload size={14} /> Word 导入与审核</button>}
            </div>

            {!drawerMode && <ErrorBox error={error} onClose={() => setError('')} />}
            {notice && <Toast message={notice} tone="success" onClose={() => setNotice('')} />}

            {tab === 'import' && canMaintain ? (
                <PrdImportReview api={api} productLines={lines} selectedLine={selectedLine} onPublished={() => void reload()} />
            ) : loading ? (
                <Busy />
            ) : (
                <div className="prd-grid-2 prd-library-grid">
                    <div className="prd-card prd-library-rail">
                        <h3>产品线目录</h3>
                        <div className="prd-line-list prd-thin-scroll">
                            <button className={`prd-line-btn ${!selectedLine ? 'active' : ''}`} onClick={() => setSelectedLine('')}>
                                <span>全部产品线</span>
                                <Badge tone="neutral">{lines.reduce((acc, l) => acc + l.requirement_count, 0)}</Badge>
                            </button>
                            {lines.map((l) => (
                                <button key={l.id} className={`prd-line-btn ${selectedLine === l.id ? 'active' : ''}`} onClick={() => setSelectedLine(l.id)}>
                                    <span>{l.name}</span>
                                    <Badge tone="neutral">{l.requirement_count}</Badge>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="prd-card prd-library-main">
                        <div className="list-toolbar" style={{ marginBottom: 12 }}>
                            <h3>子功能条目 ({filtered.length})</h3>
                            <label className="search">
                                <Search size={15} />
                                <input placeholder="搜索编号、名称或模块" value={query} onChange={(e) => setQuery(e.target.value)} />
                            </label>
                        </div>

                        {!filtered.length ? (
                            <Empty title="暂无标准需求">可点击右上角「新增标准子功能」手工建库，或通过「导入 Word 需规」解析历史文档。</Empty>
                        ) : (
                            <div className="prd-list prd-library-list prd-thin-scroll" data-testid="prd-library-list">
                                {filtered.map((r) => (
                                    <div
                                        key={r.id}
                                        className={`prd-row prd-library-row ${drawerMode === 'detail' && detail?.id === r.id ? 'selected' : ''}`}
                                        data-testid={`prd-library-row-${r.id}`}
                                        onClick={() => void openDetail(r.id)}
                                        style={{ cursor: 'pointer' }}
                                    >
                                        <div className="prd-row-main">
                                            <b>{r.req_code} · {r.title}</b>
                                            <div className="prd-row-meta">
                                                <span>{r.product_line_name} / {r.module_name}{r.submodule_name ? ` / ${r.submodule_name}` : ''}</span>
                                                <Badge tone={r.edit_status === 'published' ? 'green' : 'neutral'}>{EDIT_LABELS[r.edit_status]}</Badge>
                                                <Badge tone={r.implementation_status === 'implemented' ? 'green' : r.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>{IMPL_LABELS[r.implementation_status]}</Badge>
                                                <span>{r.latest_version_no > 0 ? `v${r.latest_version_no}` : '未发布'}</span>
                                                {!!r.pending_items.length && <Badge tone="amber">待确认 {r.pending_items.length}</Badge>}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {drawerMode && (
                <div
                    className="prd-lib-drawer-backdrop"
                    data-testid="prd-lib-drawer-backdrop"
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) {
                            void requestCloseDrawer();
                        }
                    }}
                >
                    <section
                        role="dialog"
                        aria-modal="true"
                        aria-label={drawerMode === 'create' ? '新增标准子功能' : detail ? `${detail.req_code} · ${detail.title}` : '标准需求详情'}
                        className={`prd-lib-drawer ${drawerFullscreen ? 'fullscreen' : ''}`}
                        data-testid="prd-lib-drawer"
                        data-fullscreen={drawerFullscreen ? 'true' : 'false'}
                    >
                        {drawerMode === 'create' ? (
                            <form className="prd-lib-drawer-form" onSubmit={createRequirement}>
                                <header className="prd-lib-drawer-header">
                                    <div className="prd-lib-drawer-title-row">
                                        <div className="prd-lib-drawer-title-main">
                                            <h2>新增标准子功能</h2>
                                            {hasUnsavedDraft && <Badge tone="amber">未保存</Badge>}
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button
                                                type="button"
                                                onClick={() => setDrawerFullscreen((v) => !v)}
                                                aria-label={drawerFullscreen ? '退出全屏' : '全屏'}
                                            >
                                                {drawerFullscreen ? <><Minimize2 size={14} />退出全屏</> : <><Maximize2 size={14} />全屏</>}
                                            </Button>
                                            <Button type="button" disabled={busy} onClick={() => void requestCloseDrawer()}>取消</Button>
                                            <Button type="submit" kind="primary" disabled={busy}>
                                                <Save size={14} />{busy ? '保存中…' : '创建草稿'}
                                            </Button>
                                            <button
                                                type="button"
                                                className="prd-import-drawer-close"
                                                aria-label="关闭抽屉"
                                                onClick={() => void requestCloseDrawer()}
                                            >
                                                <X size={18} />
                                            </button>
                                        </div>
                                    </div>
                                </header>

                                <div className="prd-lib-drawer-body prd-thin-scroll">
                                    <ErrorBox error={error} onClose={() => setError('')} />

                                    <div className="form-columns">
                                        <Field label="产品线">
                                            <select value={newLine} onChange={(e) => setNewLine(e.target.value)}>
                                                {lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                                            </select>
                                        </Field>
                                        <Field label="实现状态">
                                            <select value={newImpl} onChange={(e) => setNewImpl(e.target.value as ImplementationStatus)}>
                                                <option value="implemented">已实现</option>
                                                <option value="pending_confirmation">待确认</option>
                                                <option value="not_developed">未开发</option>
                                            </select>
                                        </Field>
                                    </div>
                                    <div className="form-columns">
                                        <Field label="模块名称"><input required value={newMod} onChange={(e) => setNewMod(e.target.value)} placeholder="如：开发环境 / 网关管理" /></Field>
                                        <Field label="子模块名称"><input value={newSub} onChange={(e) => setNewSub(e.target.value)} placeholder="可选" /></Field>
                                    </div>
                                    <Field label="子功能名称"><input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="如：创建开发环境" /></Field>

                                    <PrdSharedToolbar
                                        editor={activeEditor}
                                        activeSectionLabel={activeSectionLabel || '三节正文'}
                                        disabled={busy}
                                    />

                                    <div className="prd-doc-flow" data-testid="prd-lib-create-doc-flow">
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">一、前提条件</h4>
                                            <PrdRichEditor
                                                identity="new-pre"
                                                value={newPre}
                                                onChange={setNewPre}
                                                label="前提条件"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('前提条件');
                                                }}
                                            />
                                        </section>
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">二、需求说明</h4>
                                            <PrdRichEditor
                                                identity="new-desc"
                                                value={newDesc}
                                                onChange={setNewDesc}
                                                label="需求说明"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('需求说明');
                                                }}
                                            />
                                        </section>
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">三、约束及异常管理</h4>
                                            <PrdRichEditor
                                                identity="new-cons"
                                                value={newCons}
                                                onChange={setNewCons}
                                                label="约束及异常管理"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('约束及异常管理');
                                                }}
                                            />
                                        </section>
                                    </div>
                                </div>
                            </form>
                        ) : detail && activeVer ? (
                            <>
                                <header className="prd-lib-drawer-header">
                                    <div className="prd-lib-drawer-title-row">
                                        <div className="prd-lib-drawer-title-main">
                                            <h2>{detail.req_code} · {detail.title}</h2>
                                            <Badge tone={detail.edit_status === 'published' ? 'green' : 'neutral'}>{EDIT_LABELS[detail.edit_status]}</Badge>
                                            {savedDraftVer && !editing && (
                                                <Badge tone="amber" data-testid="prd-has-draft-badge">有暂存草稿</Badge>
                                            )}
                                            {hasUnsavedDraft && <Badge tone="amber">未保存</Badge>}
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button
                                                type="button"
                                                disabled={busy || !prevReq}
                                                onClick={() => prevReq && void openDetail(prevReq.id)}
                                            >
                                                <ChevronLeft size={14} />上一条
                                            </Button>
                                            <Button
                                                type="button"
                                                disabled={busy || !nextReq}
                                                onClick={() => nextReq && void openDetail(nextReq.id)}
                                            >
                                                下一条<ChevronRight size={14} />
                                            </Button>
                                            <Button
                                                type="button"
                                                onClick={() => setDrawerFullscreen((v) => !v)}
                                                aria-label={drawerFullscreen ? '退出全屏' : '全屏'}
                                            >
                                                {drawerFullscreen ? <><Minimize2 size={14} />退出全屏</> : <><Maximize2 size={14} />全屏</>}
                                            </Button>
                                            <button
                                                type="button"
                                                className="prd-import-drawer-close"
                                                aria-label="关闭抽屉"
                                                onClick={() => void requestCloseDrawer()}
                                            >
                                                <X size={18} />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="prd-lib-drawer-actions">
                                        <div className="prd-inline-actions">
                                            <select
                                                value={activeVer.id}
                                                onChange={(e) => {
                                                    const nextId = e.target.value;
                                                    setActiveVerId(nextId);
                                                    setEditing(false);
                                                    setEditingDraftId(null);
                                                    setEditingSourceVer(null);
                                                    setVersionConflict(null);
                                                    setShowAiComplete(false);
                                                }}
                                                aria-label="切换版本"
                                                style={{ width: 'auto', minWidth: 160 }}
                                            >
                                                {detail.versions.map((v) => (
                                                    <option key={v.id} value={v.id}>
                                                        v{v.version_no} ({v.status === 'published' ? '已发布·只读' : '暂存草稿'})
                                                    </option>
                                                ))}
                                            </select>
                                            <small className="muted">
                                                来源：{activeVer.source_filename ? `${activeVer.source_filename} (${activeVer.source_path})` : '手工创建'}
                                            </small>
                                        </div>
                                        <div className="prd-inline-actions">
                                            {canMaintain && !editing && detail.edit_status !== 'archived' && (
                                                <Button
                                                    type="button"
                                                    kind="primary"
                                                    disabled={busy}
                                                    onClick={enterEditMode}
                                                >
                                                    <Pencil size={14} />编辑
                                                </Button>
                                            )}
                                            {canMaintain && editing && (
                                                <>
                                                    <Button type="button" disabled={busy} onClick={() => setShowAiComplete(true)}>
                                                        <Sparkles size={14} />AI 补写
                                                    </Button>
                                                    <Button type="button" disabled={busy} onClick={() => void saveTempDraft()}>
                                                        <Save size={14} />暂存草稿
                                                    </Button>
                                                    <Button
                                                        type="button"
                                                        kind="primary"
                                                        disabled={busy}
                                                        onClick={() => void saveAndPublishVersion()}
                                                    >
                                                        <CheckCircle2 size={14} />保存并发布新版（v{editingBaseVersionNo + 1}）
                                                    </Button>
                                                    <Button type="button" disabled={busy} onClick={exitEditMode}>
                                                        <X size={14} />退出编辑
                                                    </Button>
                                                </>
                                            )}
                                            {canMaintain && detail.edit_status !== 'archived' && (
                                                <Button type="button" disabled={busy} onClick={() => void archiveReq()}>
                                                    <Archive size={14} />归档
                                                </Button>
                                            )}
                                            {isAdmin && (
                                                <Button
                                                    type="button"
                                                    kind="danger-quiet"
                                                    disabled={busy}
                                                    data-testid="prd-lib-delete-btn"
                                                    onClick={() => void deleteReq()}
                                                >
                                                    <Trash2 size={14} />删除
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                </header>

                                <div className="prd-lib-drawer-body prd-thin-scroll">
                                    <ErrorBox error={error} onClose={() => setError('')} />

                                    {versionConflict && (
                                        <div className="prd-version-conflict-banner" data-testid="prd-version-conflict-banner" role="alert">
                                            <div>
                                                <strong>
                                                    <AlertTriangle size={14} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                                                    版本冲突
                                                    {versionConflict.latestVersionNo !== null
                                                        ? `（当前已发布至 v${versionConflict.latestVersionNo}）`
                                                        : ''}
                                                </strong>
                                                <div>
                                                    {versionConflict.message}
                                                    {versionConflict.publishedBy ? `（发布人：${versionConflict.publishedBy}）` : ''}
                                                </div>
                                            </div>
                                            <div className="prd-inline-actions">
                                                <Button
                                                    type="button"
                                                    disabled={busy}
                                                    onClick={() => void inspectLatestPublishedVersion()}
                                                >
                                                    <Eye size={14} />查看最新已发布版本
                                                </Button>
                                                {versionConflict.latestVersionNo !== null && (
                                                    <Button
                                                        type="button"
                                                        kind="primary"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            const latestNo = versionConflict.latestVersionNo;
                                                            if (latestNo === null) return;
                                                            setEditingBaseVersionNo(latestNo);
                                                            setVersionConflict(null);
                                                            setError('');
                                                            setNotice(
                                                                `已将发布基线更新为 v${latestNo}，核对后可点击「保存并发布新版（v${latestNo + 1}）」。`,
                                                            );
                                                        }}
                                                    >
                                                        以 v{versionConflict.latestVersionNo} 为基线继续发布
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    <div className="form-columns">
                                        <Field label="子功能名称"><input value={vTitle} onChange={(e) => setVTitle(e.target.value)} disabled={!canMaintain || !editing} /></Field>
                                        <Field label="实现状态">
                                            <select value={vImpl} onChange={(e) => setVImpl(e.target.value as ImplementationStatus)} disabled={!canMaintain || !editing}>
                                                <option value="implemented">已实现</option>
                                                <option value="pending_confirmation">待确认</option>
                                                <option value="not_developed">未开发</option>
                                            </select>
                                        </Field>
                                    </div>
                                    <div className="form-columns">
                                        <Field label="模块"><input value={vMod} onChange={(e) => setVMod(e.target.value)} disabled={!canMaintain || !editing} /></Field>
                                        <Field label="子模块"><input value={vSub} onChange={(e) => setVSub(e.target.value)} disabled={!canMaintain || !editing} /></Field>
                                    </div>
                                    <Field label="待确认事项（每行一条）">
                                        <textarea rows={2} value={vPending} onChange={(e) => setVPending(e.target.value)} disabled={!canMaintain || !editing} />
                                    </Field>

                                    {canMaintain && editing && (
                                        <PrdSharedToolbar
                                            editor={activeEditor}
                                            uploadScope={{ kind: 'standard', id: detail.id }}
                                            activeSectionLabel={activeSectionLabel}
                                            disabled={busy}
                                        />
                                    )}

                                    <div className="prd-doc-flow" data-testid="prd-lib-detail-doc-flow">
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">一、前提条件</h4>
                                            <PrdRichEditor
                                                key={`${activeVer.id}-${editing ? `edit-${editorSessionKey}` : 'view'}-pre`}
                                                identity={`${activeVer.id}-pre`}
                                                value={vPre}
                                                onChange={setVPre}
                                                editable={canMaintain && editing}
                                                uploadScope={{ kind: 'standard', id: detail.id }}
                                                label="前提条件"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('前提条件');
                                                }}
                                            />
                                        </section>
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">二、需求说明</h4>
                                            <PrdRichEditor
                                                key={`${activeVer.id}-${editing ? `edit-${editorSessionKey}` : 'view'}-desc`}
                                                identity={`${activeVer.id}-desc`}
                                                value={vDesc}
                                                onChange={setVDesc}
                                                editable={canMaintain && editing}
                                                uploadScope={{ kind: 'standard', id: detail.id }}
                                                label="需求说明"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('需求说明');
                                                }}
                                            />
                                        </section>
                                        <section className="prd-doc-section">
                                            <h4 className="prd-doc-section-title">三、约束及异常管理</h4>
                                            <PrdRichEditor
                                                key={`${activeVer.id}-${editing ? `edit-${editorSessionKey}` : 'view'}-cons`}
                                                identity={`${activeVer.id}-cons`}
                                                value={vCons}
                                                onChange={setVCons}
                                                editable={canMaintain && editing}
                                                uploadScope={{ kind: 'standard', id: detail.id }}
                                                label="约束及异常管理"
                                                hideToolbar
                                                autoGrow
                                                onFocusEditor={(ed) => {
                                                    setActiveEditor(ed);
                                                    setActiveSectionLabel('约束及异常管理');
                                                }}
                                            />
                                        </section>
                                    </div>
                                </div>
                            </>
                        ) : (
                            <Busy />
                        )}
                    </section>
                </div>
            )}

            {latestPreviewVer && detail && (
                <Modal
                    title={`最新已发布版本：${detail.req_code} v${latestPreviewVer.version_no}（只读对照）`}
                    onClose={() => setLatestPreviewVer(null)}
                >
                    <div data-testid="prd-latest-version-modal">
                        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
                            以下为服务器当前最新已发布版本内容；关闭此窗口后，你的当前表单输入仍完整保留。
                        </p>
                        <div className="form-columns">
                            <Field label="子功能名称"><input value={latestPreviewVer.title} disabled /></Field>
                            <Field label="实现状态"><input value={IMPL_LABELS[latestPreviewVer.implementation_status]} disabled /></Field>
                        </div>
                        <div className="form-columns">
                            <Field label="模块"><input value={latestPreviewVer.module_name} disabled /></Field>
                            <Field label="子模块"><input value={latestPreviewVer.submodule_name} disabled /></Field>
                        </div>
                        <Field label="待确认事项">
                            <textarea rows={2} value={(latestPreviewVer.pending_items || []).join('\n')} disabled />
                        </Field>
                        <Field label="前提条件">
                            <PrdRichEditor identity={`preview-${latestPreviewVer.id}-pre`} value={latestPreviewVer.preconditions} onChange={() => {}} editable={false} hideToolbar autoGrow label="前提条件" />
                        </Field>
                        <Field label="需求说明">
                            <PrdRichEditor identity={`preview-${latestPreviewVer.id}-desc`} value={latestPreviewVer.description} onChange={() => {}} editable={false} hideToolbar autoGrow label="需求说明" />
                        </Field>
                        <Field label="约束及异常管理">
                            <PrdRichEditor identity={`preview-${latestPreviewVer.id}-cons`} value={latestPreviewVer.constraints} onChange={() => {}} editable={false} hideToolbar autoGrow label="约束及异常管理" />
                        </Field>
                        <div className="form-footer">
                            <Button type="button" onClick={() => setLatestPreviewVer(null)}>关闭并返回继续编辑</Button>
                        </div>
                    </div>
                </Modal>
            )}

            {showAiComplete && canMaintain && detail && activeVer && editing && (
                <PrdAiCompleteDrawer
                    api={api}
                    scopeKind="standard_draft"
                    scopeId={editingDraftId || activeVer.id}
                    requirementId={detail.id}
                    targetTitle={vTitle || activeVer.title}
                    draftOverrides={{
                        title: vTitle,
                        preconditions: vPre,
                        description: vDesc,
                        constraints: vCons,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        if (payload.sections.preconditions) setVPre(payload.sections.preconditions);
                        if (payload.sections.description) setVDesc(payload.sections.description);
                        if (payload.sections.constraints) setVCons(payload.sections.constraints);
                        if (payload.pendingItems.length) {
                            setVPending((prev) => mergePendingLines(prev, payload.pendingItems));
                        }
                        setNotice('已将 AI 补写建议写入编辑器，请核对后点击「保存并发布新版」或「暂存草稿」。');
                    }}
                />
            )}
        </div>
    );
}
