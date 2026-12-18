import PrdPathEditor, { getPathError, getSubmodulePath, PrdPathPreview, submodulePayload } from './PrdPathEditor';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle,
    Archive,
    CheckCircle2,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Eye,
    FilePlus2,
    Layers,
    Maximize2,
    Minimize2,
    Pencil,
    Save,
    Search,
    SlidersHorizontal,
    Sparkles,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { Api, ApiError } from '../api';
import type { Actor } from '../types';
import { registerUnsavedGuard } from '../unsavedGuard';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdDocumentEditor, { type PrdDocumentSection } from './PrdDocumentEditor';
import PrdImportReview from './PrdImportReview';
import { useCtrlSaveShortcut, usePrdEditorSession } from './usePrdEditorSession';
import './prd.css';
import type {
    ImplementationStatus,
    PrdDeleteRequirementResult,
    PrdProductLine,
    PrdRequirementBatchDeleteResult,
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

type LibraryFormState = {
    product_line_id: string;
    title: string;
    module_name: string;
    submodule_name: string;
    submodule_path: string[] | null;
    implementation_status: ImplementationStatus;
    pending_text: string;
    applicable_versions: string[];
    dependencies: string[];
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
};

function generateCreateUploadScopeId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `staging_${crypto.randomUUID().replace(/-/g, '')}`;
    }
    return `staging_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function makeEmptyFormState(productLineId: string): LibraryFormState {
    return {
        product_line_id: productLineId,
        title: '',
        module_name: '',
        submodule_name: '',
        submodule_path: [],
        implementation_status: 'implemented',
        pending_text: '',
        applicable_versions: [],
        dependencies: [],
        preconditions: EMPTY_RICH_DOC,
        description: EMPTY_RICH_DOC,
        constraints: EMPTY_RICH_DOC,
    };
}

function formStateFromVersion(ver: PrdRequirementVersion, productLineId: string): LibraryFormState {
    return {
        product_line_id: productLineId,
        title: ver.title,
        module_name: ver.module_name,
        submodule_name: ver.submodule_name,
        submodule_path: ver.submodule_path ?? null,
        implementation_status: ver.implementation_status,
        pending_text: (ver.pending_items || []).join('\n'),
        applicable_versions: ver.applicable_versions || [],
        dependencies: ver.dependencies || [],
        preconditions: ver.preconditions || EMPTY_RICH_DOC,
        description: ver.description || EMPTY_RICH_DOC,
        constraints: ver.constraints || EMPTY_RICH_DOC,
    };
}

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
    const [loadedLine, setLoadedLine] = useState('');
    const listRequest = useRef(0);
    const [batchMode, setBatchMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
    const [batchError, setBatchError] = useState('');
    const [pathSuggestions, setPathSuggestions] = useState<{ lineId: string; requirements: PrdRequirementSummary[] } | null>(null);
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Unified 82vw right drawer state
    const [drawerMode, setDrawerMode] = useState<DrawerMode>(null);
    const [drawerFullscreen, setDrawerFullscreen] = useState(false);
    const [showMoreProps, setShowMoreProps] = useState(false);
    const [titleScrolledOut, setTitleScrolledOut] = useState(false);
    const [createSessionSeq, setCreateSessionSeq] = useState(0);
    const [createUploadScopeId, setCreateUploadScopeId] = useState<string>(() => generateCreateUploadScopeId());

    // Active requirement detail
    const [detail, setDetail] = useState<PrdRequirementDetail | null>(null);
    const [activeVerId, setActiveVerId] = useState('');
    const [editing, setEditing] = useState(false);
    const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
    const [editingBaseVersionNo, setEditingBaseVersionNo] = useState<number>(0);
    const [editorSessionKey, setEditorSessionKey] = useState(0);
    const [versionConflict, setVersionConflict] = useState<VersionConflictInfo | null>(null);
    const [latestPreviewVer, setLatestPreviewVer] = useState<PrdRequirementVersion | null>(null);
    const [showAiComplete, setShowAiComplete] = useState(false);

    // Refs for validation focus & scroll header title
    const drawerBodyRef = useRef<HTMLDivElement | null>(null);
    const titleInputRef = useRef<HTMLInputElement | null>(null);
    const moduleInputRef = useRef<HTMLInputElement | null>(null);
    const productLineSelectRef = useRef<HTMLSelectElement | null>(null);

    const activeVer: PrdRequirementVersion | undefined =
        detail?.versions.find((v) => v.id === activeVerId) || (detail ? pickDefaultViewVersion(detail) : undefined);

    const savedDraftVer: PrdRequirementVersion | undefined = detail?.versions.find((v) => v.status === 'draft');
    const latestPublishedVer: PrdRequirementVersion | undefined = detail
        ? (detail.latest_version_id
              ? detail.versions.find((v) => v.id === detail.latest_version_id)
              : undefined) || detail.versions.find((v) => v.status === 'published')
        : undefined;

    const entityKey = useMemo(() => {
        if (drawerMode === 'create') {
            return `lib-create-${createSessionSeq}`;
        }
        if (drawerMode === 'detail' && detail && activeVer) {
            return editing
                ? `lib-edit-${detail.id}-s${editorSessionKey}`
                : `lib-view-${detail.id}-${activeVer.id}`;
        }
        return 'lib-idle';
    }, [drawerMode, createSessionSeq, detail?.id, activeVer?.id, editing, editorSessionKey]);

    const initialSessionValue = useMemo<LibraryFormState>(() => {
        if (drawerMode === 'create') {
            return makeEmptyFormState(selectedLine || lines[0]?.id || 'ai_compute');
        }
        if (drawerMode === 'detail' && detail) {
            const sourceVer = editing ? savedDraftVer || latestPublishedVer || activeVer : activeVer;
            if (sourceVer) {
                return formStateFromVersion(sourceVer, detail.product_line_id);
            }
        }
        return makeEmptyFormState(selectedLine || lines[0]?.id || 'ai_compute');
    }, [drawerMode, createSessionSeq, detail?.id, activeVer?.id, editing, editorSessionKey]);

    const session = usePrdEditorSession<LibraryFormState>({
        entityKey,
        initialValue: initialSessionValue,
        initialRevision: editingBaseVersionNo,
        enableBeforeUnload: drawerMode === 'create' || (drawerMode === 'detail' && editing),
    });

    const form = session.value;
    const isBusy = busy || session.isSaving;

    const reload = async () => {
        const request = ++listRequest.current;
        try {
            const [pl, list] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines'),
                api.get<PrdRequirementSummary[]>(
                    `/prd/requirements${selectedLine ? `?product_line_id=${encodeURIComponent(selectedLine)}` : ''}`,
                ),
            ]);
            if (request !== listRequest.current) return;
            setLines(pl);
            setReqs(list);
            setLoadedLine(selectedLine);
        } catch (e) {
            if (request === listRequest.current) setError((e as Error).message);
        } finally {
            if (request === listRequest.current) setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api, selectedLine]);

    // Sync view-mode baseline when server version refreshes
    useEffect(() => {
        if (drawerMode !== 'detail' || !detail || !activeVer || editing) return;
        session.resetBaseline(formStateFromVersion(activeVer, detail.product_line_id), {
            revision: detail.latest_version_no || 0,
            clearLastSaved: true,
        });
    }, [drawerMode, detail?.id, activeVer?.id, activeVer?.updated_at, editing]);

    const suggestionLineId = drawerMode === 'create' && selectedLine && form.product_line_id !== selectedLine
        ? form.product_line_id
        : '';
    useEffect(() => {
        if (!suggestionLineId) return;
        let active = true;
        void api.get<PrdRequirementSummary[]>(`/prd/requirements?product_line_id=${encodeURIComponent(suggestionLineId)}`)
            .then((requirements) => {
                if (active) setPathSuggestions({ lineId: suggestionLineId, requirements });
            })
            .catch((e: Error) => {
                if (active) setError(e.message);
            });
        return () => { active = false; };
    }, [api, suggestionLineId]);

    const suggestionRequirements = suggestionLineId && pathSuggestions?.lineId === suggestionLineId
        ? pathSuggestions.requirements
        : reqs;
    const submoduleEditor = (
        <PrdPathEditor
            path={getSubmodulePath(form)}
            existingPaths={suggestionRequirements
                .filter((req) => req.product_line_id === form.product_line_id && req.module_name === form.module_name.trim())
                .map(getSubmodulePath)}
            onChange={(path) => session.updateValue((prev) => ({ ...prev, submodule_path: path }))}
        />
    );
    const filtered = useMemo(() => {
        const q = query.toLowerCase();
        return q.trim()
            ? reqs.filter((r) => [r.title, r.req_code, r.module_name, r.submodule_name].join(' ').toLowerCase().includes(q))
            : reqs;
    }, [query, reqs]);
    const deletableIds = useMemo(() => new Set(
        filtered.filter((r) => (r.referenced_project_count || 0) === 0).map((r) => r.id),
    ), [filtered]);
    const batchActive = isAdmin && batchMode;
    const batchControlsDisabled = isBusy || loadedLine !== selectedLine;
    const selectedCount = loadedLine === selectedLine
        ? [...selectedIds].filter((id) => deletableIds.has(id)).length
        : 0;

    useEffect(() => {
        if (loadedLine !== selectedLine) return;
        setSelectedIds((ids) => {
            const retained = [...ids].filter((id) => deletableIds.has(id));
            return retained.length === ids.size ? ids : new Set(retained);
        });
    }, [deletableIds, loadedLine, selectedLine]);

    function toggleSelection(id: string) {
        if (batchControlsDisabled || !deletableIds.has(id)) return;
        setSelectedIds((ids) => {
            const next = new Set(ids);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    function exitBatchMode() {
        setBatchMode(false);
        setSelectedIds(new Set());
    }

    const currentListIndex = detail ? filtered.findIndex((r) => r.id === detail.id) : -1;
    const prevReq = currentListIndex > 0 ? filtered[currentListIndex - 1] : null;
    const nextReq = currentListIndex >= 0 && currentListIndex < filtered.length - 1 ? filtered[currentListIndex + 1] : null;

    const isEditableSession = drawerMode === 'create' || (drawerMode === 'detail' && canMaintain && editing);
    const hasUnsavedDraft = isEditableSession && session.isDirty;

    const handleSectionChange = useCallback(
        (section: PrdDocumentSection, doc: RichDoc) => {
            session.updateValue((prev) => ({ ...prev, [section]: doc }));
        },
        [session.updateValue],
    );

    const handleDrawerScroll = () => {
        const body = drawerBodyRef.current;
        if (!body) return;
        setTitleScrolledOut(body.scrollTop > 44);
    };

    function validateRequiredFields(): boolean {
        if (drawerMode === 'create' && !form.product_line_id.trim()) {
            setError('请先选择所属产品线。');
            productLineSelectRef.current?.focus();
            return false;
        }
        if (!form.title.trim()) {
            setError('请填写子功能名称。');
            titleInputRef.current?.focus();
            return false;
        }
        if (!form.module_name.trim()) {
            setError('请填写所属模块名称。');
            moduleInputRef.current?.focus();
            return false;
        }
        const pathError = getPathError(form.submodule_path);
        if (pathError) {
            setError(pathError);
            return false;
        }
        return true;
    }

    function buildSavePayload(snapshot: LibraryFormState) {
        return {
            expected_latest_version_no: editingBaseVersionNo,
            draft_version_id: editingDraftId,
            title: snapshot.title,
            module_name: snapshot.module_name,
            ...submodulePayload(snapshot),
            preconditions: snapshot.preconditions,
            description: snapshot.description,
            constraints: snapshot.constraints,
            applicable_versions: snapshot.applicable_versions,
            dependencies: snapshot.dependencies,
            pending_items: snapshot.pending_text
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
            implementation_status: snapshot.implementation_status,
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

    async function saveTempDraft(): Promise<boolean> {
        if (!detail || !editing || !canMaintain) return false;
        if (!validateRequiredFields()) return false;
        setError('');
        const outcome = await session.runSave(async ({ snapshot }) => {
            const res = await api.send<
                | PrdRequirementDetail
                | { draft?: PrdRequirementVersion; requirement?: PrdRequirementDetail; id?: string }
            >(`/prd/requirements/${detail.id}/draft`, 'PUT', buildSavePayload(snapshot));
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
            setVersionConflict(null);
            setNotice('草稿已暂存，可随时退出后再次点击「编辑」继续处理。');
            void reload();
            return {
                baseline: returnedDraft ? formStateFromVersion(returnedDraft, detail.product_line_id) : snapshot,
                revision: returnedDetail?.latest_version_no ?? editingBaseVersionNo,
            };
        });
        if (!outcome.ok && outcome.error) {
            handleSaveError(outcome.error);
        }
        return outcome.ok;
    }

    async function submitCreateRequirement(publish = false): Promise<boolean> {
        if (drawerMode !== 'create' || uploadingImage) return false;
        if (!validateRequiredFields()) {
            drawerBodyRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
            return false;
        }
        setError('');
        const outcome = await session.runSave(async ({ snapshot }) => {
            const created = await api.send<PrdRequirementDetail>('/prd/requirements', 'POST', {
                product_line_id: snapshot.product_line_id,
                module_name: snapshot.module_name,
                ...submodulePayload(snapshot),
                title: snapshot.title,
                implementation_status: snapshot.implementation_status,
                preconditions: snapshot.preconditions,
                description: snapshot.description,
                constraints: snapshot.constraints,
                publish,
            });
            return { baseline: snapshot, result: created };
        });
        if (outcome.ok && outcome.result) {
            const created = outcome.result;
            setNotice(
                publish
                    ? `已新建并发布标准需求 ${created.req_code}「${created.title}」（v${created.latest_version_no || 1}）。`
                    : `已新建标准需求草稿 ${created.req_code}「${created.title}」。`,
            );
            await reload();
            await openDetail(created.id, { skipDirtyCheck: true });
            return true;
        }
        if (!outcome.ok && outcome.error) {
            setError((outcome.error as Error).message);
            drawerBodyRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
        }
        return false;
    }

    async function createRequirement(e: React.FormEvent) {
        e.preventDefault();
        await submitCreateRequirement(true);
    }

    async function confirmLeaveCurrent(message: string): Promise<boolean> {
        if (!isEditableSession || !session.isDirty) return true;
        const saveBeforeLeave =
            drawerMode === 'create'
                ? () => submitCreateRequirement(false)
                : editing && canMaintain
                  ? () => saveTempDraft()
                  : undefined;
        return session.confirmLeaveIfDirty(dialog, saveBeforeLeave, {
            title: '存在未保存修改',
            message,
            saveLabel: drawerMode === 'create' ? '暂存草稿并继续' : '保存后继续',
            discardLabel: '放弃修改',
            cancelLabel: '取消',
        });
    }

    const confirmLeaveCurrentRef = useRef(confirmLeaveCurrent);
    confirmLeaveCurrentRef.current = confirmLeaveCurrent;

    useEffect(() => {
        if (!hasUnsavedDraft) return;
        return registerUnsavedGuard('prd-library', () =>
            confirmLeaveCurrentRef.current('当前标准需求存在未保存修改，是否保存后再离开？'),
        );
    }, [hasUnsavedDraft]);

    async function requestCloseDrawer() {
        if (isBusy) return;
        if (!(await confirmLeaveCurrent('当前抽屉存在未保存修改，是否保存后再关闭抽屉？'))) {
            return;
        }
        closeDrawer();
    }

    function closeDrawer() {
        setEditing(false);
        setEditingDraftId(null);
        setVersionConflict(null);
        setLatestPreviewVer(null);
        setShowAiComplete(false);
        setShowMoreProps(false);
        setTitleScrolledOut(false);
        setDrawerMode(null);
        setDrawerFullscreen(false);
    }

    async function openCreateDrawer() {
        if (
            drawerMode &&
            !(await confirmLeaveCurrent('当前抽屉存在未保存修改，是否保存后再新建标准子功能？'))
        ) {
            return;
        }
        setError('');
        setEditing(false);
        setEditingDraftId(null);
        setVersionConflict(null);
        setLatestPreviewVer(null);
        setShowAiComplete(false);
        setShowMoreProps(false);
        setTitleScrolledOut(false);
        setCreateUploadScopeId(generateCreateUploadScopeId());
        setCreateSessionSeq((s) => s + 1);
        setDrawerMode('create');
    }

    async function openDetail(
        reqId: string,
        options?: { keepEditing?: boolean; preferredVerId?: string; skipDirtyCheck?: boolean },
    ) {
        if (
            !options?.skipDirtyCheck &&
            !options?.keepEditing &&
            drawerMode &&
            (drawerMode === 'create' || detail?.id !== reqId) &&
            !(await confirmLeaveCurrent('当前抽屉存在未保存修改，是否保存后再切换条目？'))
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
                setVersionConflict(null);
                setLatestPreviewVer(null);
                setShowAiComplete(false);
                setShowMoreProps(false);
                setTitleScrolledOut(false);
            }
            const preferred = options?.preferredVerId
                ? d.versions.find((v) => v.id === options.preferredVerId)
                : undefined;
            const defaultVer = preferred || pickDefaultViewVersion(d);
            if (defaultVer) {
                setActiveVerId(defaultVer.id);
                if (!options?.keepEditing) {
                    session.resetBaseline(formStateFromVersion(defaultVer, d.product_line_id), {
                        revision: d.latest_version_no || 0,
                        clearLastSaved: true,
                    });
                }
            }
            return d;
        } catch (e) {
            setError((e as Error).message);
            return null;
        }
    }

    // Ctrl/Cmd + S: ONLY triggers save/draft (never publish!)
    useCtrlSaveShortcut(
        Boolean(drawerMode && isEditableSession && !isBusy && !showAiComplete && !latestPreviewVer),
        () => {
            if (drawerMode === 'create') {
                void submitCreateRequirement(false);
            } else if (drawerMode === 'detail' && editing && canMaintain) {
                void saveTempDraft();
            }
        },
    );

    // Layered Escape: only close drawer when no higher-priority dialog/modal is open
    useEffect(() => {
        if (!drawerMode) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (showAiComplete || latestPreviewVer) return;
            const otherDialogs = document.querySelectorAll(
                '[role="dialog"][aria-modal="true"]:not([data-testid="prd-lib-drawer"])',
            );
            if (otherDialogs.length > 0) return;
            e.preventDefault();
            void requestCloseDrawer();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [drawerMode, showAiComplete, latestPreviewVer, hasUnsavedDraft, isBusy]);

    function enterEditMode() {
        if (!detail || !canMaintain) return;
        const sourceVer = savedDraftVer || latestPublishedVer || activeVer;
        if (!sourceVer) return;
        setError('');
        setVersionConflict(null);
        setLatestPreviewVer(null);
        setEditingDraftId(savedDraftVer ? savedDraftVer.id : null);
        setEditingBaseVersionNo(detail.latest_version_no || 0);
        setEditorSessionKey((k) => k + 1);
        setEditing(true);
        session.resetBaseline(formStateFromVersion(sourceVer, detail.product_line_id), {
            revision: detail.latest_version_no || 0,
            clearLastSaved: true,
        });
        if (savedDraftVer) {
            setNotice('已自动载入上次暂存草稿，可继续编辑并发布新版。');
        }
    }

    async function exitEditMode() {
        if (editing && session.isDirty) {
            if (!(await confirmLeaveCurrent('当前存在未保存修改，是否保存后再退出编辑？'))) {
                return;
            }
        }
        setEditing(false);
        setEditingDraftId(null);
        setVersionConflict(null);
        setLatestPreviewVer(null);
        if (detail && activeVer) {
            session.resetBaseline(formStateFromVersion(activeVer, detail.product_line_id), {
                revision: detail.latest_version_no || 0,
                clearLastSaved: true,
            });
        }
    }

    async function saveAndPublishVersion() {
        if (!detail || !editing || uploadingImage) return;
        if (!validateRequiredFields()) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<PrdRequirementDetail>(
                `/prd/requirements/${detail.id}/save-and-publish`,
                'POST',
                buildSavePayload(form),
            );
            setEditing(false);
            setEditingDraftId(null);
            setVersionConflict(null);
            setLatestPreviewVer(null);
            const publishedDetail =
                res && Array.isArray(res.versions) ? res : await openDetail(detail.id, { skipDirtyCheck: true });
            if (publishedDetail) {
                setDetail(publishedDetail);
                const latestPub = pickDefaultViewVersion(publishedDetail);
                if (latestPub) {
                    setActiveVerId(latestPub.id);
                    session.resetBaseline(formStateFromVersion(latestPub, publishedDetail.product_line_id), {
                        revision: publishedDetail.latest_version_no || 0,
                        clearLastSaved: true,
                    });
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
            closeDrawer();
            setDetail(null);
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

    async function deleteSelectedRequirements() {
        if (!batchActive || batchControlsDisabled) return;
        const requirementIds = [...selectedIds].filter((id) => deletableIds.has(id));
        if (!requirementIds.length) return;
        setBusy(true);
        try {
            const confirmed = await dialog.confirm({
                title: '确认批量永久删除',
                message: `确认永久删除所选的 ${requirementIds.length} 条标准需求及其全部版本？删除后不可恢复。已被项目引用的需求将自动跳过，可改用归档。`,
                confirmText: '确认删除',
                tone: 'danger',
            });
            if (!confirmed) return;

            setError('');
            setBatchError('');
            setNotice('');
            const result = await api.send<PrdRequirementBatchDeleteResult>(
                '/prd/requirements/batch-delete',
                'POST',
                { requirement_ids: requirementIds },
            );
            if (drawerMode === 'detail' && detail && result.deleted_ids.includes(detail.id)) {
                closeDrawer();
                setDetail(null);
            }
            const skipped = result.skipped_in_use.length;
            if (result.deleted_count > 0) {
                setNotice(skipped
                    ? `已永久删除 ${result.deleted_count} 条标准需求，另有 ${skipped} 条因已被项目引用自动跳过。`
                    : `已永久删除 ${result.deleted_count} 条标准需求。`);
            } else if (skipped) {
                setBatchError(`有 ${skipped} 条标准需求已被项目引用，暂不支持物理删除，请改用归档。`);
            } else {
                setBatchError('所选标准需求已不存在。');
            }
            setSelectedIds(new Set());
            await reload();
        } catch (e) {
            setBatchError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const pendingCount = form.pending_text
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean).length;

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
            {batchError && <Toast message={batchError} tone="error" onClose={() => setBatchError('')} />}

            {tab === 'import' && canMaintain ? (
                <PrdImportReview api={api} productLines={lines} selectedLine={selectedLine} onPublished={() => void reload()} />
            ) : loading ? (
                <Busy />
            ) : (
                <div className="prd-grid-2 prd-library-grid">
                    <div className="prd-card prd-library-rail">
                        <h3>产品线目录</h3>
                        <div className="prd-line-list prd-thin-scroll">
                            <button className={`prd-line-btn ${!selectedLine ? 'active' : ''}`} disabled={batchActive && isBusy} onClick={() => setSelectedLine('')}>
                                <span>全部产品线</span>
                                <Badge tone="neutral">{lines.reduce((acc, l) => acc + l.requirement_count, 0)}</Badge>
                            </button>
                            {lines.map((l) => (
                                <button key={l.id} className={`prd-line-btn ${selectedLine === l.id ? 'active' : ''}`} disabled={batchActive && isBusy} onClick={() => setSelectedLine(l.id)}>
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
                                <input placeholder="搜索编号、名称或模块" value={query} disabled={batchActive && isBusy} onChange={(e) => setQuery(e.target.value)} />
                            </label>
                            {isAdmin && (
                                <Button type="button" data-testid="prd-lib-batch-toggle" aria-pressed={batchActive}
                                    disabled={isBusy} onClick={() => batchActive ? exitBatchMode() : setBatchMode(true)}>
                                    <Trash2 size={14} />批量删除
                                </Button>
                            )}
                        </div>

                        {batchActive && (
                            <div className="prd-lib-batch-bar" data-testid="prd-lib-batch-bar">
                                <span aria-live="polite">已选 {selectedCount} 条</span>
                                <Button type="button" disabled={batchControlsDisabled || !deletableIds.size}
                                    onClick={() => setSelectedIds(new Set(deletableIds))}>
                                    全选当前可删 ({loadedLine === selectedLine ? deletableIds.size : 0})
                                </Button>
                                <Button type="button" disabled={isBusy || !selectedIds.size} onClick={() => setSelectedIds(new Set())}>
                                    清空选择
                                </Button>
                                <Button type="button" kind="danger" disabled={batchControlsDisabled || !selectedCount}
                                    data-testid="prd-lib-batch-delete-btn" onClick={() => void deleteSelectedRequirements()}>
                                    永久删除所选 ({selectedCount})
                                </Button>
                                <Button type="button" disabled={isBusy} onClick={exitBatchMode}>退出批量</Button>
                            </div>
                        )}

                        {batchActive && loadedLine !== selectedLine ? (
                            error ? null : <Busy />
                        ) : !filtered.length ? (
                            <Empty title="暂无标准需求">可点击右上角「新增标准子功能」手工建库，或通过「导入 Word 需规」解析历史文档。</Empty>
                        ) : (
                            <div className="prd-list prd-library-list prd-thin-scroll" data-testid="prd-library-list">
                                {filtered.map((r) => (
                                    <div
                                        key={r.id}
                                        className={`prd-row prd-library-row ${drawerMode === 'detail' && detail?.id === r.id ? 'selected' : ''}${batchActive && selectedIds.has(r.id) ? ' batch-selected' : ''}`}
                                        data-testid={`prd-library-row-${r.id}`}
                                        onClick={() => {
                                            if (batchActive && batchControlsDisabled) return;
                                            if (batchActive && deletableIds.has(r.id)) toggleSelection(r.id);
                                            else void openDetail(r.id);
                                        }}
                                        style={{ cursor: 'pointer' }}
                                    >
                                        {batchActive && (
                                            <input type="checkbox" className="prd-lib-row-selection"
                                                aria-label={`选择 ${r.req_code} ${r.title}`}
                                                data-testid={`prd-lib-select-${r.id}`}
                                                checked={selectedIds.has(r.id) && deletableIds.has(r.id)}
                                                disabled={batchControlsDisabled || !deletableIds.has(r.id)}
                                                title={(r.referenced_project_count || 0) > 0
                                                    ? `已被 ${r.referenced_project_count} 个项目引用，暂不支持物理删除，请改用归档`
                                                    : undefined}
                                                onClick={(e) => e.stopPropagation()}
                                                onChange={() => toggleSelection(r.id)}
                                            />
                                        )}
                                        <div className="prd-row-main">
                                            <b>{r.req_code} · {r.title}</b>
                                            <div className="prd-row-meta">
                                                <span>{r.product_line_name} / <PrdPathPreview path={[r.module_name, ...getSubmodulePath(r)]} /></span>
                                                <Badge tone={r.edit_status === 'published' ? 'green' : 'neutral'}>{EDIT_LABELS[r.edit_status]}</Badge>
                                                <Badge tone={r.implementation_status === 'implemented' ? 'green' : r.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>{IMPL_LABELS[r.implementation_status]}</Badge>
                                                <span>{r.latest_version_no > 0 ? `v${r.latest_version_no}` : '未发布'}</span>
                                                {batchActive && (r.referenced_project_count || 0) > 0 && (
                                                    <Badge tone="neutral">已引用 {r.referenced_project_count} 项目</Badge>
                                                )}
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
                            <form className="prd-lib-drawer-form" onSubmit={createRequirement} noValidate>
                                <header className="prd-lib-drawer-header">
                                    <div className="prd-lib-drawer-title-row">
                                        <div className="prd-lib-drawer-title-main">
                                            <h2>新增标准子功能</h2>
                                            {titleScrolledOut && form.title.trim() && (
                                                <span className="prd-lib-drawer-scrolled-title" data-testid="prd-lib-scrolled-title" title={form.title}>
                                                    {form.title}
                                                </span>
                                            )}
                                            {session.status === 'saving' && <Badge tone="neutral">保存中…</Badge>}
                                            {hasUnsavedDraft && session.status !== 'saving' && <Badge tone="amber">未保存</Badge>}
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button
                                                type="button"
                                                onClick={() => setDrawerFullscreen((v) => !v)}
                                                aria-label={drawerFullscreen ? '退出全屏' : '全屏'}
                                            >
                                                {drawerFullscreen ? <><Minimize2 size={14} />退出全屏</> : <><Maximize2 size={14} />全屏</>}
                                            </Button>
                                            <Button type="button" disabled={isBusy} onClick={() => void requestCloseDrawer()}>取消</Button>
                                            <Button
                                                type="button"
                                                disabled={isBusy || uploadingImage}
                                                data-testid="prd-lib-create-draft-btn"
                                                onClick={() => void submitCreateRequirement(false)}
                                            >
                                                <Save size={14} />{isBusy ? '保存中…' : '暂存草稿'}
                                            </Button>
                                            <Button
                                                type="submit"
                                                kind="primary"
                                                disabled={isBusy || uploadingImage}
                                                data-testid="prd-lib-create-publish-btn"
                                            >
                                                <CheckCircle2 size={14} />{isBusy ? '发布中…' : '保存并发布 v1'}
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

                                <div
                                    ref={drawerBodyRef}
                                    className="prd-lib-drawer-body prd-thin-scroll"
                                    onScroll={handleDrawerScroll}
                                >
                                    <div className="prd-lib-doc-head">
                                        <ErrorBox error={error} onClose={() => setError('')} />

                                        <input
                                            ref={titleInputRef}
                                            className="prd-lib-title-input"
                                            aria-label="子功能名称"
                                            required
                                            value={form.title}
                                            onChange={(e) => session.updateValue((prev) => ({ ...prev, title: e.target.value }))}
                                            placeholder="输入子功能名称，如：创建开发环境"
                                        />

                                        <div className="prd-lib-meta-summary" data-testid="prd-lib-meta-summary">
                                            <div className="prd-lib-meta-path-group">
                                                <select
                                                    ref={productLineSelectRef}
                                                    className="prd-lib-meta-select"
                                                    aria-label="产品线"
                                                    value={form.product_line_id}
                                                    onChange={(e) => session.updateValue((prev) => ({ ...prev, product_line_id: e.target.value }))}
                                                >
                                                    {!lines.some((l) => l.id === form.product_line_id) && (
                                                        <option value="">请选择产品线</option>
                                                    )}
                                                    {lines.map((l) => (
                                                        <option key={l.id} value={l.id}>{l.name}</option>
                                                    ))}
                                                </select>
                                                <span className="prd-lib-meta-sep" aria-hidden="true">/</span>
                                                <input
                                                    ref={moduleInputRef}
                                                    className="prd-lib-meta-input"
                                                    aria-label="模块名称"
                                                    required
                                                    value={form.module_name}
                                                    title={form.module_name}
                                                    onChange={(e) => session.updateValue((prev) => ({ ...prev, module_name: e.target.value }))}
                                                    placeholder="模块名称（必填）"
                                                />
                                                {submoduleEditor}
                                            </div>
                                            <div className="prd-lib-meta-controls">
                                                <select
                                                    className="prd-lib-meta-select"
                                                    aria-label="实现状态"
                                                    value={form.implementation_status}
                                                    onChange={(e) =>
                                                        session.updateValue((prev) => ({
                                                            ...prev,
                                                            implementation_status: e.target.value as ImplementationStatus,
                                                        }))
                                                    }
                                                >
                                                    <option value="implemented">已实现</option>
                                                    <option value="pending_confirmation">待确认</option>
                                                    <option value="not_developed">未开发</option>
                                                </select>
                                                <button
                                                    type="button"
                                                    className="prd-lib-more-toggle"
                                                    aria-expanded={showMoreProps}
                                                    onClick={() => setShowMoreProps((v) => !v)}
                                                >
                                                    <SlidersHorizontal size={13} />
                                                    更多属性
                                                    {showMoreProps ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                </button>
                                            </div>
                                        </div>

                                        <div className="prd-lib-more-props" hidden={!showMoreProps} data-testid="prd-lib-more-props">
                                            <small className="muted">
                                                提示：新建时支持在正文中直接点击「插图」或 Ctrl+V 粘贴截图；点击「保存并发布 v1」将直接发布为正式首版，快捷键 Ctrl/Cmd + S 可暂存草稿。
                                            </small>
                                        </div>
                                    </div>

                                    <PrdDocumentEditor
                                        entityKey={entityKey}
                                        values={{
                                            preconditions: form.preconditions,
                                            description: form.description,
                                            constraints: form.constraints,
                                        }}
                                        editable
                                        uploadScope={{ kind: 'standard', id: createUploadScopeId }}
                                        disabled={isBusy}
                                        onSectionChange={handleSectionChange}
                                        onUploadingChange={setUploadingImage}
                                        flowTestId="prd-lib-create-doc-flow"
                                    />
                                </div>
                            </form>
                        ) : detail && activeVer ? (
                            <>
                                <header className="prd-lib-drawer-header">
                                    <div className="prd-lib-drawer-title-row">
                                        <div className="prd-lib-drawer-title-main">
                                            <h2>{detail.req_code} · {detail.title}</h2>
                                            {titleScrolledOut && (
                                                <span className="prd-lib-drawer-scrolled-title" data-testid="prd-lib-scrolled-title" title={form.title || detail.title}>
                                                    {form.title || detail.title}
                                                </span>
                                            )}
                                            <Badge tone={detail.edit_status === 'published' ? 'green' : 'neutral'}>{EDIT_LABELS[detail.edit_status]}</Badge>
                                            {savedDraftVer && !editing && (
                                                <Badge tone="amber" data-testid="prd-has-draft-badge">有暂存草稿</Badge>
                                            )}
                                            {editing && session.status === 'saving' && <Badge tone="neutral">保存中…</Badge>}
                                            {editing && session.status === 'conflict' && <Badge tone="amber">版本冲突</Badge>}
                                            {hasUnsavedDraft && session.status !== 'saving' && session.status !== 'conflict' && (
                                                <Badge tone="amber">未保存</Badge>
                                            )}
                                            {editing && !hasUnsavedDraft && session.lastSavedAt && session.status === 'clean' && (
                                                <Badge tone="green">已保存</Badge>
                                            )}
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button
                                                type="button"
                                                disabled={isBusy || !prevReq}
                                                onClick={() => prevReq && void openDetail(prevReq.id)}
                                            >
                                                <ChevronLeft size={14} />上一条
                                            </Button>
                                            <Button
                                                type="button"
                                                disabled={isBusy || !nextReq}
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
                                                    void (async () => {
                                                        if (editing && session.isDirty) {
                                                            const ok = await confirmLeaveCurrent('当前存在未保存修改，是否保存后再切换查看版本？');
                                                            if (!ok) return;
                                                        }
                                                        setActiveVerId(nextId);
                                                        setEditing(false);
                                                        setEditingDraftId(null);
                                                        setVersionConflict(null);
                                                        setShowAiComplete(false);
                                                    })();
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
                                        </div>
                                        <div className="prd-inline-actions">
                                            {canMaintain && !editing && detail.edit_status !== 'archived' && (
                                                <Button
                                                    type="button"
                                                    kind="primary"
                                                    disabled={isBusy}
                                                    onClick={enterEditMode}
                                                >
                                                    <Pencil size={14} />编辑
                                                </Button>
                                            )}
                                            {canMaintain && editing && (
                                                <>
                                                    <Button type="button" disabled={isBusy} onClick={() => setShowAiComplete(true)}>
                                                        <Sparkles size={14} />AI 补写
                                                    </Button>
                                                    <Button type="button" disabled={isBusy} onClick={() => void saveTempDraft()}>
                                                        <Save size={14} />暂存草稿
                                                    </Button>
                                                    <Button
                                                        type="button"
                                                        kind="primary"
                                                        disabled={isBusy || uploadingImage}
                                                        onClick={() => void saveAndPublishVersion()}
                                                    >
                                                        <CheckCircle2 size={14} />保存并发布新版（v{editingBaseVersionNo + 1}）
                                                    </Button>
                                                    <Button type="button" disabled={isBusy} onClick={() => void exitEditMode()}>
                                                        <X size={14} />退出编辑
                                                    </Button>
                                                </>
                                            )}
                                            {canMaintain && detail.edit_status !== 'archived' && (
                                                <Button type="button" disabled={isBusy} onClick={() => void archiveReq()}>
                                                    <Archive size={14} />归档
                                                </Button>
                                            )}
                                            {isAdmin && (
                                                <Button
                                                    type="button"
                                                    kind="danger-quiet"
                                                    disabled={isBusy}
                                                    data-testid="prd-lib-delete-btn"
                                                    onClick={() => void deleteReq()}
                                                >
                                                    <Trash2 size={14} />删除
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                </header>

                                <div
                                    ref={drawerBodyRef}
                                    className="prd-lib-drawer-body prd-thin-scroll"
                                    onScroll={handleDrawerScroll}
                                >
                                    <div className="prd-lib-doc-head">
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
                                                        disabled={isBusy}
                                                        onClick={() => void inspectLatestPublishedVersion()}
                                                    >
                                                        <Eye size={14} />查看最新已发布版本
                                                    </Button>
                                                    {versionConflict.latestVersionNo !== null && (
                                                        <Button
                                                            type="button"
                                                            kind="primary"
                                                            disabled={isBusy}
                                                            onClick={() => {
                                                                const latestNo = versionConflict.latestVersionNo;
                                                                if (latestNo === null) return;
                                                                setEditingBaseVersionNo(latestNo);
                                                                session.setRevision(latestNo);
                                                                setVersionConflict(null);
                                                                setError('');
                                                                session.clearError();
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

                                        <input
                                            ref={titleInputRef}
                                            className="prd-lib-title-input"
                                            aria-label="子功能名称"
                                            value={form.title}
                                            onChange={(e) => session.updateValue((prev) => ({ ...prev, title: e.target.value }))}
                                            disabled={!canMaintain || !editing}
                                        />

                                        <div className="prd-lib-meta-summary" data-testid="prd-lib-meta-summary">
                                            <div className="prd-lib-meta-path-group">
                                                <span className="prd-lib-meta-line">{detail.product_line_name}</span>
                                                <span className="prd-lib-meta-sep" aria-hidden="true">/</span>
                                                {canMaintain && editing ? (
                                                    <>
                                                        <input
                                                            ref={moduleInputRef}
                                                            className="prd-lib-meta-input"
                                                            aria-label="模块"
                                                            value={form.module_name}
                                                            title={form.module_name}
                                                            onChange={(e) => session.updateValue((prev) => ({ ...prev, module_name: e.target.value }))}
                                                            placeholder="模块"
                                                        />
                                                        {submoduleEditor}
                                                    </>
                                                ) : (
                                                    <>
                                                        <span
                                                            className="prd-lib-meta-path-text"
                                                            data-testid="prd-lib-meta-module-text"
                                                        >
                                                            {form.module_name || '未分组模块'}
                                                        </span>
                                                        {getSubmodulePath(form).length > 0 && (
                                                            <>
                                                                <span className="prd-lib-meta-sep" aria-hidden="true">/</span>
                                                                <span
                                                                    className="prd-lib-meta-path-text"
                                                                    data-testid="prd-lib-meta-submodule-text"
                                                                >
                                                                    <PrdPathPreview path={getSubmodulePath(form)} />
                                                                </span>
                                                            </>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                            <div className="prd-lib-meta-controls">
                                                <select
                                                    className="prd-lib-meta-select"
                                                    aria-label="实现状态"
                                                    value={form.implementation_status}
                                                    onChange={(e) =>
                                                        session.updateValue((prev) => ({
                                                            ...prev,
                                                            implementation_status: e.target.value as ImplementationStatus,
                                                        }))
                                                    }
                                                    disabled={!canMaintain || !editing}
                                                >
                                                    <option value="implemented">已实现</option>
                                                    <option value="pending_confirmation">待确认</option>
                                                    <option value="not_developed">未开发</option>
                                                </select>
                                                <button
                                                    type="button"
                                                    className="prd-lib-more-toggle"
                                                    aria-expanded={showMoreProps}
                                                    onClick={() => setShowMoreProps((v) => !v)}
                                                >
                                                    <SlidersHorizontal size={13} />
                                                    更多属性{pendingCount > 0 ? ` (${pendingCount})` : ''}
                                                    {showMoreProps ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                </button>
                                            </div>
                                        </div>

                                        <div className="prd-lib-more-props" hidden={!showMoreProps} data-testid="prd-lib-more-props">
                                            <div className="prd-lib-source-line">
                                                <small className="muted">
                                                    来源：{activeVer.source_filename ? `${activeVer.source_filename} (${activeVer.source_path})` : '手工创建'}
                                                </small>
                                            </div>
                                            <Field label="待确认事项（每行一条）">
                                                <textarea
                                                    rows={2}
                                                    value={form.pending_text}
                                                    onChange={(e) => session.updateValue((prev) => ({ ...prev, pending_text: e.target.value }))}
                                                    disabled={!canMaintain || !editing}
                                                />
                                            </Field>
                                        </div>
                                    </div>

                                    <PrdDocumentEditor
                                        entityKey={entityKey}
                                        values={{
                                            preconditions: form.preconditions,
                                            description: form.description,
                                            constraints: form.constraints,
                                        }}
                                        editable={canMaintain && editing}
                                        uploadScope={{ kind: 'standard', id: detail.id }}
                                        disabled={isBusy}
                                        onSectionChange={handleSectionChange}
                                        onUploadingChange={setUploadingImage}
                                        flowTestId="prd-lib-detail-doc-flow"
                                    />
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
                            <Field label="子模块"><PrdPathPreview path={getSubmodulePath(latestPreviewVer)} /></Field>
                        </div>
                        <Field label="待确认事项">
                            <textarea rows={2} value={(latestPreviewVer.pending_items || []).join('\n')} disabled />
                        </Field>
                        <PrdDocumentEditor
                            entityKey={`preview-${latestPreviewVer.id}`}
                            values={{
                                preconditions: latestPreviewVer.preconditions,
                                description: latestPreviewVer.description,
                                constraints: latestPreviewVer.constraints,
                            }}
                            editable={false}
                            showToolbar={false}
                            onSectionChange={() => {}}
                            flowTestId="prd-lib-preview-doc-flow"
                        />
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
                    targetTitle={form.title || activeVer.title}
                    draftOverrides={{
                        title: form.title,
                        preconditions: form.preconditions,
                        description: form.description,
                        constraints: form.constraints,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        session.updateValue((prev) => ({
                            ...prev,
                            preconditions: payload.sections.preconditions ?? prev.preconditions,
                            description: payload.sections.description ?? prev.description,
                            constraints: payload.sections.constraints ?? prev.constraints,
                            pending_text: payload.pendingItems.length
                                ? mergePendingLines(prev.pending_text, payload.pendingItems)
                                : prev.pending_text,
                        }));
                        setNotice('已将 AI 补写建议写入编辑器，请核对后点击「保存并发布新版」或「暂存草稿」。');
                    }}
                />
            )}
        </div>
    );
}
