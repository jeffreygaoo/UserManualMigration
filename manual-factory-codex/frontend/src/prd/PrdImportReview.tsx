import PrdPathEditor, { getPathError, getSubmodulePath, PrdPathPreview, submodulePayload } from './PrdPathEditor';
import { hasSubstantiveRichContent } from './richDoc';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle,
    BookOpen,
    CheckCircle2,
    CheckSquare,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Download,
    EyeOff,
    GitMerge,
    Pencil,
    RefreshCw,
    RotateCcw,
    Save,
    Scissors,
    Search,
    Sparkles,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { Api, ApiError } from '../api';
import { registerUnsavedGuard } from '../unsavedGuard';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdAiSplitModal from './PrdAiSplitModal';
import PrdDocumentEditor, { type PrdDocumentSection } from './PrdDocumentEditor';
import {
    canonicalSerialize,
    normalizeRichDoc,
    useCtrlSaveShortcut,
    usePrdEditorSession,
} from './usePrdEditorSession';
import type {
    ImplementationStatus,
    PrdDeleteImportBatchResult,
    PrdExpectedTargetEntry,
    PrdImportBatch,
    PrdImportCandidate,
    PrdImportReadinessState,
    PrdImportRuleTemplate,
    PrdMissingSection,
    PrdOutlineItem,
    PrdProductLine,
    PrdSimilarMatch,
    RichDoc,
} from './types';
import { BATCH_STATE_LABELS, DIAGNOSTIC_CODE_LABELS, EMPTY_RICH_DOC, IMPL_LABELS } from './types';

const MISSING_SECTION_LABELS: Record<PrdMissingSection, string> = {
    title: '子功能名称',
    preconditions: '前提条件',
    description: '需求说明',
    constraints: '约束及异常管理',
};

function formatCandidatePath(moduleName?: string | null, submoduleName?: string | null): string {
    const parts = [moduleName?.trim(), submoduleName?.trim()].filter(Boolean);
    return parts.length ? parts.join(' / ') : '未指定模块';
}

export function resolveMissingSections(cand: PrdImportCandidate): PrdMissingSection[] {
    if (Array.isArray(cand.missing_sections)) {
        return cand.missing_sections;
    }
    const fallback: PrdMissingSection[] = [];
    if (!cand.title?.trim()) fallback.push('title');
    if (!hasSubstantiveRichContent(cand.description)) fallback.push('description');
    return fallback;
}

function blockLabel(block: Record<string, unknown>): string {
    if (typeof block.text === 'string') return block.text;
    if (block.type === 'image') return '图片';
    if (block.type === 'table') return '表格';
    if (!Array.isArray(block.content)) return '';
    return block.content.map(blockLabel).filter(Boolean).join(' ');
}

export function resolveCandidateReadiness(cand: PrdImportCandidate): {
    readinessState: PrdImportReadinessState;
    defaultSelected: boolean;
    blockingReasons: string[];
} {
    let readinessState: PrdImportReadinessState;
    if (cand.readiness_state) {
        readinessState = cand.readiness_state;
    } else if (cand.status === 'published') {
        readinessState = 'published';
    } else if (!hasSubstantiveRichContent(cand.description)) {
        readinessState = 'blocked';
    } else if (cand.matched_requirement && !cand.target_req_id) {
        readinessState = 'conflict';
    } else if (
        (cand.pending_items && cand.pending_items.length > 0) ||
        cand.implementation_status === 'pending_confirmation'
    ) {
        readinessState = 'ready_with_pending';
    } else {
        readinessState = 'ready';
    }

    const defaultSelected =
        typeof cand.default_selected === 'boolean'
            ? cand.default_selected
            : cand.status !== 'ignored' && (readinessState === 'ready' || readinessState === 'ready_with_pending');

    const blockingReasons = Array.isArray(cand.blocking_reasons)
        ? cand.blocking_reasons
        : readinessState === 'blocked'
          ? ['关键正文（需求说明）缺失，请补齐后再发布']
          : [];

    return { readinessState, defaultSelected, blockingReasons };
}

function generateIdempotencyKey(batchId: string): string {
    const suffix = Math.random().toString(36).slice(2, 10);
    return `imp_${batchId.slice(-8)}_${Date.now().toString(36)}_${suffix}`.slice(0, 64);
}

export function findMatchingOutlineIndex(
    outline: PrdOutlineItem[] | undefined,
    cand: PrdImportCandidate | undefined,
): number | null {
    if (!outline || !outline.length || !cand) return null;
    const rawBodyIdx = cand.source_locator?.body_index;
    const candBodyIdx = typeof rawBodyIdx === 'number' ? rawBodyIdx : null;
    if (candBodyIdx !== null) {
        const exact = outline.find((o) => o.locator?.body_index === candBodyIdx);
        if (exact) return exact.index;
        let nearest: PrdOutlineItem | null = null;
        for (const o of outline) {
            const idx = typeof o.locator?.body_index === 'number' ? o.locator.body_index : null;
            if (idx !== null && idx <= candBodyIdx) {
                nearest = o;
            }
        }
        if (nearest) return nearest.index;
    }
    const path = (cand.source_path || '').trim();
    if (path) {
        const byPath = outline.find((o) => o.path === path || o.raw_title === path);
        if (byPath) return byPath.index;
        const bySuffix = outline.find((o) => path.endsWith(o.title) || o.path.endsWith(path));
        if (bySuffix) return bySuffix.index;
    }
    const byTitle = outline.find((o) => o.title === cand.title);
    return byTitle ? byTitle.index : null;
}

type CandidateFilter = 'all' | 'importable' | 'with_pending' | 'needs_action' | 'published' | 'ignored' | 'duplicate';

function isCandidateDirectlyImportable(cand: PrdImportCandidate): boolean {
    if (cand.status === 'published' || cand.status === 'ignored') return false;
    const { readinessState } = resolveCandidateReadiness(cand);
    return readinessState === 'ready' || readinessState === 'ready_with_pending';
}

function isCandidateWithPending(cand: PrdImportCandidate): boolean {
    if (cand.status === 'published' || cand.status === 'ignored') return false;
    const { readinessState } = resolveCandidateReadiness(cand);
    return (
        readinessState === 'ready_with_pending' ||
        Boolean(cand.pending_items && cand.pending_items.length > 0) ||
        cand.implementation_status === 'pending_confirmation'
    );
}

function isCandidateNeedsAction(cand: PrdImportCandidate): boolean {
    if (cand.status === 'published' || cand.status === 'ignored') return false;
    const { readinessState } = resolveCandidateReadiness(cand);
    return readinessState === 'conflict' || readinessState === 'blocked';
}

function isCandidateImportSelectable(cand: PrdImportCandidate): boolean {
    if (cand.status === 'published') return false;
    const { readinessState } = resolveCandidateReadiness(cand);
    return readinessState !== 'published' && readinessState !== 'blocked' && readinessState !== 'conflict';
}

type CandidateDraft = {
    title: string;
    module_name: string;
    submodule_name: string;
    submodule_path: string[] | null;
    source_path: string;
    implementation_status: ImplementationStatus;
    target_req_id: string;
    pending_text: string;
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
};

const EMPTY_CANDIDATE_DRAFT: CandidateDraft = {
    title: '',
    module_name: '',
    submodule_name: '',
    submodule_path: null,
    source_path: '',
    implementation_status: 'implemented',
    target_req_id: '',
    pending_text: '',
    preconditions: EMPTY_RICH_DOC,
    description: EMPTY_RICH_DOC,
    constraints: EMPTY_RICH_DOC,
};

function draftFromCandidate(cand: PrdImportCandidate): CandidateDraft {
    return {
        title: cand.title,
        module_name: cand.module_name,
        submodule_name: cand.submodule_name,
        submodule_path: cand.submodule_path ?? null,
        source_path: cand.source_path,
        implementation_status: cand.implementation_status,
        target_req_id: cand.target_req_id || '',
        pending_text: (cand.pending_items || []).join('\n'),
        preconditions: normalizeRichDoc(cand.preconditions),
        description: normalizeRichDoc(cand.description),
        constraints: normalizeRichDoc(cand.constraints),
    };
}

export default function PrdImportReview({
    api,
    productLines,
    selectedLine,
    canEdit = true,
    onPublished,
}: {
    api: Api;
    productLines: PrdProductLine[];
    selectedLine: string;
    canEdit?: boolean;
    onPublished?: () => void;
}) {
    const dialog = useDialog();
    const [batches, setBatches] = useState<PrdImportBatch[]>([]);
    const [ruleTemplates, setRuleTemplates] = useState<PrdImportRuleTemplate[]>([]);
    const [ruleTemplateId, setRuleTemplateId] = useState('');
    const [activeBatchId, setActiveBatchId] = useState('');
    const [batch, setBatch] = useState<PrdImportBatch | null>(null);
    const [activeCandId, setActiveCandId] = useState('');
    const [candFilter, setCandFilter] = useState<CandidateFilter>('all');
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [mergeMode, setMergeMode] = useState(false);
    const [mergeSelectedIds, setMergeSelectedIds] = useState<string[]>([]);
    const [lineForUpload, setLineForUpload] = useState(selectedLine || productLines[0]?.id || 'ai_compute');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [splitTitle, setSplitTitle] = useState('');
    const [splitAfter, setSplitAfter] = useState('');
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [showAiSplit, setShowAiSplit] = useState(false);
    const [showAiComplete, setShowAiComplete] = useState(false);
    const [issueHighlights, setIssueHighlights] = useState<Record<string, string>>({});
    const [diagExpanded, setDiagExpanded] = useState(false);
    const [outlineQuery, setOutlineQuery] = useState('');
    const [expandedOutlineIndexes, setExpandedOutlineIndexes] = useState<Set<number>>(() => new Set());
    const [showMergeModal, setShowMergeModal] = useState(false);
    const [mergeTitle, setMergeTitle] = useState('');
    const [justMergedId, setJustMergedId] = useState('');

    const outlineRefs = useRef<Map<number, HTMLDivElement>>(new Map());
    const candRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const initializedBatchIdRef = useRef<string>('');
    const detailReqSeqRef = useRef(0);
    const idempotencyKeyRef = useRef<{ sig: string; key: string } | null>(null);

    useEffect(() => { setSplitAfter(''); }, [activeCandId]);

    const reloadBatches = async (): Promise<PrdImportBatch[]> => {
        try {
            const list = await api.get<PrdImportBatch[]>('/prd/imports');
            setBatches(list);
            return list;
        } catch (e) {
            setError((e as Error).message);
            return [];
        } finally {
            setLoading(false);
        }
    };

    const reloadDetail = async (bid: string): Promise<PrdImportBatch | null> => {
        const reqSeq = ++detailReqSeqRef.current;
        if (!bid) {
            setBatch(null);
            return null;
        }
        try {
            const detail = await api.get<PrdImportBatch>(`/prd/imports/${bid}`);
            if (reqSeq !== detailReqSeqRef.current) return null;
            setBatch(detail);
            const cands = detail.candidates || [];
            if (initializedBatchIdRef.current !== detail.id && !['queued', 'running'].includes(detail.state)) {
                const defaultIds = cands
                    .filter((c) => isCandidateImportSelectable(c) && resolveCandidateReadiness(c).defaultSelected)
                    .map((c) => c.id);
                setSelectedIds(defaultIds);
                initializedBatchIdRef.current = detail.id;
            } else if (initializedBatchIdRef.current === detail.id) {
                const validImportIds = new Set(cands.filter((c) => isCandidateImportSelectable(c)).map((c) => c.id));
                setSelectedIds((prev) => prev.filter((id) => validImportIds.has(id)));
                const validMergeIds = new Set(
                    cands
                        .filter((c) => c.status !== 'published' && resolveCandidateReadiness(c).readinessState !== 'published')
                        .map((c) => c.id),
                );
                setMergeSelectedIds((prev) => prev.filter((id) => validMergeIds.has(id)));
            }
            if (cands.length && !cands.some((c) => c.id === activeCandId)) {
                setActiveCandId(cands[0].id);
            } else if (!cands.length) {
                setActiveCandId('');
                setDrawerOpen(false);
            }
            return detail;
        } catch (e) {
            if (reqSeq !== detailReqSeqRef.current) return null;
            setError((e as Error).message);
            return null;
        }
    };

    useEffect(() => {
        void reloadBatches();
        void api
            .get<PrdImportRuleTemplate[]>('/prd/import-rules')
            .then((list) => {
                if (Array.isArray(list)) setRuleTemplates(list);
            })
            .catch(() => {
                // Backward-compatible fallback when import-rules endpoint is absent
            });
    }, [api]);

    useEffect(() => {
        if (selectedLine) setLineForUpload(selectedLine);
    }, [selectedLine]);

    // #13: Filter batches by selected product line and auto-select newest batch (or empty)
    const filteredBatches = useMemo(() => {
        if (!lineForUpload) return batches;
        return batches.filter((b) => b.product_line_id === lineForUpload);
    }, [batches, lineForUpload]);

    useEffect(() => {
        if (loading) return;
        if (!filteredBatches.length) {
            detailReqSeqRef.current += 1;
            if (activeBatchId) setActiveBatchId('');
            setBatch(null);
            setActiveCandId('');
            setDrawerOpen(false);
            setSelectedIds([]);
            setMergeMode(false);
            setMergeSelectedIds([]);
            return;
        }
        if (!activeBatchId || !filteredBatches.some((b) => b.id === activeBatchId)) {
            setActiveBatchId(filteredBatches[0].id);
        }
    }, [filteredBatches, activeBatchId, loading]);

    useEffect(() => {
        if (!activeBatchId) {
            detailReqSeqRef.current += 1;
            setBatch(null);
            setActiveCandId('');
            setDrawerOpen(false);
            setSelectedIds([]);
            setMergeMode(false);
            setMergeSelectedIds([]);
            setDiagExpanded(false);
            setOutlineQuery('');
            setExpandedOutlineIndexes(new Set());
            return;
        }
        initializedBatchIdRef.current = '';
        idempotencyKeyRef.current = null;
        setIssueHighlights({});
        setDrawerOpen(false);
        setSelectedIds([]);
        setMergeMode(false);
        setMergeSelectedIds([]);
        setDiagExpanded(false);
        setOutlineQuery('');
        setExpandedOutlineIndexes(new Set());
        void reloadDetail(activeBatchId);
    }, [activeBatchId]);

    // Poll while batch is queued or running
    useEffect(() => {
        if (!batch || !['queued', 'running'].includes(batch.state)) return;
        const timer = window.setInterval(() => {
            void reloadDetail(batch.id);
            void reloadBatches();
        }, 2500);
        return () => window.clearInterval(timer);
    }, [batch?.id, batch?.state]);

    const allCandidates = batch?.candidates || [];
    const filteredCandidates = useMemo(() => {
        return allCandidates.filter((c) => {
            if (candFilter === 'all') return true;
            if (candFilter === 'importable') return isCandidateDirectlyImportable(c);
            if (candFilter === 'with_pending') return isCandidateWithPending(c);
            if (candFilter === 'needs_action') return isCandidateNeedsAction(c);
            if (candFilter === 'published') return c.status === 'published';
            if (candFilter === 'ignored') return c.status === 'ignored';
            if (candFilter === 'duplicate') {
                return (
                    c.status !== 'published' &&
                    Boolean(c.matched_requirement || c.target_req_id || (c.similar_matches && c.similar_matches.length > 0))
                );
            }
            return true;
        });
    }, [allCandidates, candFilter]);

    useEffect(() => {
        if (!justMergedId) return;
        const el = candRowRefs.current.get(justMergedId);
        if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const timer = window.setTimeout(() => setJustMergedId(''), 3000);
        return () => window.clearTimeout(timer);
    }, [justMergedId, allCandidates]);

    const activeCand: PrdImportCandidate | undefined = allCandidates.find((c) => c.id === activeCandId);

    const navCandidates = useMemo(() => {
        if (activeCand && filteredCandidates.some((c) => c.id === activeCand.id)) {
            return filteredCandidates;
        }
        return allCandidates;
    }, [filteredCandidates, allCandidates, activeCand]);

    const currentNavIndex = activeCand ? navCandidates.findIndex((c) => c.id === activeCand.id) : -1;
    const prevCand = currentNavIndex > 0 ? navCandidates[currentNavIndex - 1] : null;
    const nextCand = currentNavIndex >= 0 && currentNavIndex < navCandidates.length - 1 ? navCandidates[currentNavIndex + 1] : null;

    const matchedOutlineIndex = useMemo(
        () => findMatchingOutlineIndex(batch?.outline, activeCand),
        [batch?.outline, activeCand],
    );

    useEffect(() => {
        if (matchedOutlineIndex === null) return;
        const el = outlineRefs.current.get(matchedOutlineIndex);
        if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }, [matchedOutlineIndex, activeCandId]);

    const candEntityKey = batch && activeCand ? `import:${batch.id}:cand:${activeCand.id}` : 'import:none';
    const candEntityKeyRef = useRef(candEntityKey);
    candEntityKeyRef.current = candEntityKey;

    const candSession = usePrdEditorSession<CandidateDraft>({
        entityKey: candEntityKey,
        initialValue: activeCand ? draftFromCandidate(activeCand) : EMPTY_CANDIDATE_DRAFT,
        enableBeforeUnload: drawerOpen,
    });
    const candChangeSeqRef = useRef(candSession.changeSeq);
    candChangeSeqRef.current = candSession.changeSeq;

    const loadCandidateDraft = (cand: PrdImportCandidate) => {
        candSession.resetBaseline(draftFromCandidate(cand), { clearLastSaved: true });
    };

    const hasUnsavedChanges = Boolean(activeCand && candSession.isDirty);

    async function saveCandidate(options?: { advanceToNext?: boolean }): Promise<boolean> {
        if (!batch || !activeCand || activeCand.status === 'published') return false;
        const pathError = getPathError(candSession.value.submodule_path);
        if (pathError) {
            setError(pathError);
            return false;
        }
        const nextTargetId = options?.advanceToNext ? nextCand?.id || '' : '';
        const targetBatchId = batch.id;
        const targetCandId = activeCand.id;
        const targetCandStatus = activeCand.status;
        setError('');

        const res = await candSession.runSave(async ({ snapshot }) => {
            await api.send(`/prd/imports/${targetBatchId}/candidates/${targetCandId}`, 'PUT', {
                title: snapshot.title,
                module_name: snapshot.module_name,
                ...submodulePayload(snapshot),
                source_path: snapshot.source_path,
                implementation_status: snapshot.implementation_status,
                target_req_id: snapshot.target_req_id || null,
                status: targetCandStatus === 'ignored' ? 'ignored' : 'pending',
                pending_items: snapshot.pending_text
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                preconditions: snapshot.preconditions,
                description: snapshot.description,
                constraints: snapshot.constraints,
            });
            return { baseline: snapshot };
        });

        if (!res.ok) {
            if (!res.skipped && !res.stale && res.error instanceof Error) {
                setError(res.error.message);
            }
            return false;
        }

        setIssueHighlights((prev) => {
            if (!(targetCandId in prev)) return prev;
            const next = { ...prev };
            delete next[targetCandId];
            return next;
        });

        const seqBeforeReload = candChangeSeqRef.current;
        const refreshed = await reloadDetail(targetBatchId);
        const hasNewEdits = res.stillDirty || candChangeSeqRef.current !== seqBeforeReload;
        if (options?.advanceToNext && nextTargetId) {
            if (hasNewEdits) {
                setNotice('候选需求修改已保存，但检测到新输入，已停留在当前条目。');
            } else {
                setActiveCandId(nextTargetId);
                setNotice('候选需求修改已保存，已切换至下一条候选。');
            }
        } else {
            if (refreshed && !hasNewEdits) {
                const updatedCand = refreshed.candidates?.find((c) => c.id === targetCandId);
                if (updatedCand) {
                    candSession.resetBaseline(draftFromCandidate(updatedCand));
                }
            }
            setNotice(hasNewEdits ? '候选需求修改已保存（保留您的后续新输入）。' : '候选需求修改已保存。');
        }
        return true;
    }

    async function confirmLeaveCandidateIfDirty(message: string): Promise<boolean> {
        if (!activeCand || activeCand.status === 'published') return true;
        return candSession.confirmLeaveIfDirty(dialog, () => saveCandidate(), {
            title: '存在未保存修改',
            message,
            saveLabel: '保存后继续',
            discardLabel: '放弃修改',
            cancelLabel: '取消',
        });
    }

    const confirmLeaveCandidateRef = useRef(confirmLeaveCandidateIfDirty);
    confirmLeaveCandidateRef.current = confirmLeaveCandidateIfDirty;

    useEffect(() => {
        if (!hasUnsavedChanges || activeCand?.status === 'published') return;
        return registerUnsavedGuard(`prd-import-review:${batch?.id || 'default'}`, () =>
            confirmLeaveCandidateRef.current('当前候选存在未保存修改，是否保存后再离开？'),
        );
    }, [hasUnsavedChanges, activeCand?.status, batch?.id]);

    async function requestCloseDrawer() {
        if (!(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再关闭编辑抽屉？'))) {
            return;
        }
        if (activeCand) loadCandidateDraft(activeCand);
        setDrawerOpen(false);
    }

    async function requestSwitchCandidate(targetCand: PrdImportCandidate) {
        if (targetCand.id === activeCandId) return;
        if (!(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换条目？'))) {
            return;
        }
        setError('');
        setActiveCandId(targetCand.id);
    }

    async function handleSelectRow(cand: PrdImportCandidate) {
        if (cand.id === activeCandId) return;
        if (drawerOpen && !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换条目？'))) {
            return;
        }
        setActiveCandId(cand.id);
    }

    async function handleOpenEditDrawer(cand: PrdImportCandidate) {
        if (cand.id !== activeCandId) {
            if (drawerOpen && !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换条目？'))) {
                return;
            }
            setActiveCandId(cand.id);
        }
        setError('');
        setDrawerOpen(true);
    }

    async function handleOpenAiSplit(targetCand?: PrdImportCandidate) {
        const cand = targetCand || activeCand;
        if (!cand || cand.status !== 'pending') return;
        if (cand.id === activeCandId && hasUnsavedChanges) {
            setError('当前候选存在未保存修改，请先点击「保存修改」后再执行 AI 拆分，以免未保存草稿丢失。');
            setShowAiSplit(false);
            return;
        }
        if (cand.id !== activeCandId) {
            if (drawerOpen && !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换条目？'))) {
                return;
            }
            setActiveCandId(cand.id);
        }
        setError('');
        setShowAiSplit(true);
    }

    useEffect(() => {
        if (!activeCand || candSession.isSaving) return;
        candSession.resetBaseline(draftFromCandidate(activeCand), { clearLastSaved: true });
    }, [activeCand?.id, activeCand?.updated_at]);

    useCtrlSaveShortcut(
        drawerOpen &&
            Boolean(batch && activeCand && activeCand.status !== 'published' && canEdit) &&
            !showAiSplit &&
            !showAiComplete &&
            !showMergeModal,
        () => {
            void saveCandidate();
        },
    );

    useEffect(() => {
        if (!drawerOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !showAiSplit && !showAiComplete) {
                const openModals = document.querySelectorAll(
                    '[role="dialog"][aria-modal="true"]:not([data-testid="prd-import-edit-drawer"])',
                );
                if (openModals.length > 0) return;
                e.preventDefault();
                void requestCloseDrawer();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [drawerOpen, showAiSplit, showAiComplete, hasUnsavedChanges, activeCand]);

    async function handleUpload(file: File) {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const params = new URLSearchParams({
                product_line_id: lineForUpload,
                filename: file.name,
            });
            if (ruleTemplateId) {
                params.set('rule_template_id', ruleTemplateId);
            }
            const url = `/api/v1/prd/imports/upload?${params.toString()}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'X-Requested-With': 'ManualFactory', 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
                credentials: 'same-origin',
                body: await file.arrayBuffer(),
            });
            if (!resp.ok) {
                const payload = await resp.json().catch(() => null);
                throw new Error(payload?.error?.message || '上传失败');
            }
            const created = (await resp.json()) as PrdImportBatch;
            setNotice(`已提交「${created.filename}」至后台解析队列。`);
            await reloadBatches();
            setActiveBatchId(created.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function toggleIgnoreCandidate(cand: PrdImportCandidate) {
        if (!batch || cand.status === 'published') return;
        const nextStatus: 'pending' | 'ignored' = cand.status === 'ignored' ? 'pending' : 'ignored';
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/imports/${batch.id}/candidates/${cand.id}`, 'PUT', {
                title: cand.title,
                module_name: cand.module_name,
                ...submodulePayload(cand),
                source_path: cand.source_path,
                implementation_status: cand.implementation_status,
                target_req_id: cand.target_req_id || null,
                status: nextStatus,
                pending_items: cand.pending_items || [],
                preconditions: cand.preconditions,
                description: cand.description,
                constraints: cand.constraints,
            });
            if (nextStatus === 'ignored') {
                setSelectedIds((prev) => prev.filter((id) => id !== cand.id));
            }
            setNotice(nextStatus === 'ignored' ? `已忽略候选「${cand.title}」。` : `已恢复候选「${cand.title}」为待审核。`);
            await reloadDetail(batch.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function splitCandidate() {
        if (!batch || !activeCand || !splitTitle.trim() || !splitAfter) return;
        setBusy(true);
        setError('');
        try {
            const created = await api.send<PrdImportCandidate>(`/prd/imports/${batch.id}/candidates/${activeCand.id}/split`, 'POST', { new_title: splitTitle.trim(), split_after: Number(splitAfter) });
            setSplitTitle('');
            setSplitAfter('');
            setNotice(`已拆出新候选「${created.title}」。`);
            await reloadDetail(batch.id);
            setActiveCandId(created.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const selectedCandidatesForMerge = useMemo(() => {
        const idSet = new Set(mergeSelectedIds);
        return allCandidates.filter((c) => idSet.has(c.id));
    }, [allCandidates, mergeSelectedIds]);

    function enterMergeMode() {
        setMergeMode(true);
        setMergeSelectedIds([]);
    }

    function exitMergeMode() {
        setMergeMode(false);
        setMergeSelectedIds([]);
        setShowMergeModal(false);
    }

    function openMergeModal() {
        if (!batch || mergeSelectedIds.length < 2) return;
        const primary = selectedCandidatesForMerge[0] || allCandidates.find((c) => c.id === mergeSelectedIds[0]);
        setMergeTitle(primary?.title || '');
        setShowMergeModal(true);
    }

    async function confirmMergeSelected() {
        if (!batch || mergeSelectedIds.length < 2) return;
        const trimmedTitle = mergeTitle.trim();
        const idsToMerge = [...mergeSelectedIds];
        const removedCount = idsToMerge.length - 1;
        setBusy(true);
        setError('');
        try {
            const payload: { candidate_ids: string[]; merged_title?: string } = { candidate_ids: idsToMerge };
            if (trimmedTitle) payload.merged_title = trimmedTitle;
            const merged = await api.send<PrdImportCandidate>(`/prd/imports/${batch.id}/candidates/merge`, 'POST', payload);
            const removedIdSet = new Set(idsToMerge.filter((id) => id !== merged.id));
            setShowMergeModal(false);
            setMergeMode(false);
            setMergeSelectedIds([]);
            setSelectedIds((prev) => prev.filter((id) => !removedIdSet.has(id)));
            setNotice(`已合并为「${merged.title}」（已移除 ${removedCount} 条碎片候选），请复核合并后的主候选并确认是否纳入导入。`);
            await reloadDetail(batch.id);
            setCandFilter('all');
            setActiveCandId(merged.id);
            setJustMergedId(merged.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function publishSelected(ids: string[]) {
        if (!batch || !ids.length) return;
        setBusy(true);
        setError('');

        const selectionSig = `${batch.id}|${[...ids]
            .sort()
            .map((id) => {
                const cand = allCandidates.find((c) => c.id === id);
                return `${id}:${cand?.target_req_id || ''}`;
            })
            .join(',')}`;
        let idempotencyKey =
            idempotencyKeyRef.current?.sig === selectionSig ? idempotencyKeyRef.current.key : '';
        if (!idempotencyKey) {
            idempotencyKey = generateIdempotencyKey(batch.id);
            idempotencyKeyRef.current = { sig: selectionSig, key: idempotencyKey };
        }

        const existingById = new Map((batch.existing_requirements || []).map((er) => [er.id, er]));
        const expectedTargets: Record<string, PrdExpectedTargetEntry> = {};
        for (const id of ids) {
            const cand = allCandidates.find((c) => c.id === id);
            if (!cand) continue;
            const targetReqId = cand.target_req_id || null;
            let expectedVersionNo: number | null = null;
            if (targetReqId) {
                const matched =
                    existingById.get(targetReqId) ||
                    (cand.matched_requirement && cand.matched_requirement.id === targetReqId
                        ? cand.matched_requirement
                        : undefined) ||
                    (cand.similar_matches || []).find((m) => m.id === targetReqId);
                expectedVersionNo =
                    typeof matched?.latest_version_no === 'number' ? matched.latest_version_no : null;
            }
            expectedTargets[id] = {
                target_req_id: targetReqId,
                expected_version_no: expectedVersionNo,
            };
        }

        try {
            const res = await api.send<{ published: Array<unknown>; idempotent_replay?: boolean }>(
                `/prd/imports/${batch.id}/publish`,
                'POST',
                {
                    candidate_ids: ids,
                    publish_immediately: true,
                    idempotency_key: idempotencyKey,
                    expected_targets: expectedTargets,
                },
            );
            idempotencyKeyRef.current = null;
            setIssueHighlights({});
            setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
            setNotice(
                res.idempotent_replay
                    ? `本次导入已提交成功（共 ${res.published.length} 条，已防重复创建）。`
                    : `已确认导入并发布 ${res.published.length} 条标准需求。`,
            );
            await reloadDetail(batch.id);
            await reloadBatches();
            onPublished?.();
        } catch (e) {
            const err = e as Error & { status?: number; details?: Record<string, unknown> | null };
            const details = e instanceof ApiError ? e.details : err.details;
            const nextHighlights: Record<string, string> = {};
            const issues = Array.isArray(details?.issues)
                ? (details.issues as Array<Record<string, unknown>>)
                : [];
            for (const issue of issues) {
                if (typeof issue?.candidate_id === 'string' && issue.candidate_id) {
                    const reason =
                        (typeof issue.message === 'string' && issue.message) ||
                        (typeof issue.reason === 'string' && issue.reason) ||
                        err.message;
                    nextHighlights[issue.candidate_id] = reason;
                }
            }
            if (!Object.keys(nextHighlights).length && typeof details?.candidate_id === 'string' && details.candidate_id) {
                nextHighlights[details.candidate_id] =
                    (typeof details.message === 'string' && details.message) || err.message;
            }
            const affectedIds = Object.keys(nextHighlights);
            if (affectedIds.length > 0) {
                setIssueHighlights(nextHighlights);
                const firstId = affectedIds[0];
                setCandFilter('all');
                setActiveCandId(firstId);
                const el = candRowRefs.current.get(firstId);
                if (el && typeof el.scrollIntoView === 'function') {
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    async function retryBatch() {
        if (!batch) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/imports/${batch.id}/retry`, 'POST', {});
            setNotice('已重新加入后台解析队列。');
            await reloadDetail(batch.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function deleteBatch() {
        if (!batch || batch.state === 'queued' || batch.state === 'running') return;
        const pendingCount = allCandidates.filter((c) => c.status === 'pending').length;
        const publishedCount = allCandidates.filter((c) => c.status === 'published').length;
        const confirmMessage =
            pendingCount > 0
                ? `确认删除导入批次「${batch.filename}」？\n\n将丢弃 ${pendingCount} 条未入库候选需求；已发布到标准需求库的 ${publishedCount} 条需求及版本不受影响。`
                : `确认删除导入批次「${batch.filename}」？\n\n已发布到标准需求库的 ${publishedCount} 条需求及版本不受影响，该批次原件与临时解析记录将被清理。`;
        if (
            !(await dialog.confirm({
                title: '删除导入批次',
                message: confirmMessage,
                confirmText: '确认删除',
                tone: 'danger',
            }))
        ) {
            return;
        }
        const targetId = batch.id;
        const targetName = batch.filename;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<PrdDeleteImportBatchResult>(`/prd/imports/${targetId}`, 'DELETE', {});
            setDrawerOpen(false);
            setSelectedIds([]);
            setMergeMode(false);
            setMergeSelectedIds([]);
            setActiveCandId('');
            setBatch(null);
            const updatedList = await reloadBatches();
            const remainingForLine = lineForUpload
                ? updatedList.filter((b) => b.product_line_id === lineForUpload && b.id !== targetId)
                : updatedList.filter((b) => b.id !== targetId);
            setActiveBatchId(remainingForLine[0]?.id || '');
            const preserved = res?.preserved_published_count ?? publishedCount;
            setNotice(
                res?.cleanup_pending
                    ? `已删除批次「${targetName}」（保留 ${preserved} 条已入库需求，部分临时文件将在后台继续清理）。`
                    : `已删除批次「${targetName}」（保留 ${preserved} 条已入库需求）。`,
            );
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const outlineIndexToCandidate = useMemo(() => {
        const map = new Map<number, PrdImportCandidate>();
        const outline = batch?.outline;
        if (!outline?.length) return map;
        for (const cand of allCandidates) {
            const idx = findMatchingOutlineIndex(outline, cand);
            if (idx !== null && !map.has(idx)) {
                map.set(idx, cand);
            }
        }
        return map;
    }, [batch?.outline, allCandidates]);

    const filteredOutline = useMemo(() => {
        const items = batch?.outline || [];
        const q = outlineQuery.trim().toLowerCase();
        if (!q) return items;
        return items.filter((o) => {
            const haystack = `${o.title} ${o.raw_title} ${o.path} ${o.preview || ''}`.toLowerCase();
            return haystack.includes(q);
        });
    }, [batch?.outline, outlineQuery]);

    function toggleOutlineExpand(index: number) {
        setExpandedOutlineIndexes((prev) => {
            const next = new Set(prev);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            return next;
        });
    }

    async function handleSelectOutline(o: PrdOutlineItem) {
        const linkedCand = outlineIndexToCandidate.get(o.index);
        if (!linkedCand) return;
        if (linkedCand.id !== activeCandId) {
            if (drawerOpen && !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换条目？'))) {
                return;
            }
            setActiveCandId(linkedCand.id);
        }
        if (!filteredCandidates.some((c) => c.id === linkedCand.id)) {
            setCandFilter('all');
        }
        const rowEl = candRowRefs.current.get(linkedCand.id);
        if (rowEl && typeof rowEl.scrollIntoView === 'function') {
            rowEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    const importableVisibleIds = filteredCandidates
        .filter((c) => isCandidateDirectlyImportable(c))
        .map((c) => c.id);
    const allImportableSelected =
        importableVisibleIds.length > 0 && importableVisibleIds.every((id) => selectedIds.includes(id));

    const publishSummary = useMemo(() => {
        const selectedSet = new Set(selectedIds);
        let createCount = 0;
        let updateCount = 0;
        let skipCount = 0;
        for (const c of allCandidates) {
            if (c.status === 'published' || c.readiness_state === 'published') continue;
            if (selectedSet.has(c.id)) {
                if (c.target_req_id) updateCount += 1;
                else createCount += 1;
            } else {
                skipCount += 1;
            }
        }
        return { createCount, updateCount, skipCount };
    }, [allCandidates, selectedIds]);

    const matchedOutline: PrdOutlineItem | null = useMemo(() => {
        if (matchedOutlineIndex === null || !batch?.outline) return null;
        return batch.outline.find((o) => o.index === matchedOutlineIndex) || null;
    }, [batch?.outline, matchedOutlineIndex]);

    const activeReadiness = useMemo(
        () => (activeCand ? resolveCandidateReadiness(activeCand) : null),
        [activeCand],
    );

    const activeMissingSections = useMemo(
        () => (activeCand ? resolveMissingSections(activeCand) : []),
        [activeCand],
    );

    const activeEditorIssues = useMemo(() => {
        if (!activeCand || activeCand.status === 'published' || !activeMissingSections.length) return undefined;
        const issues: Partial<Record<PrdDocumentSection, string[]>> = {};
        if (activeMissingSections.includes('preconditions')) {
            issues.preconditions = ['缺少：前提条件（可带待确认入库；若无要求可填写「无」）'];
        }
        if (activeMissingSections.includes('description')) {
            issues.description = ['缺少：需求说明（阻断入库，请补齐正文后保存）'];
        }
        if (activeMissingSections.includes('constraints')) {
            issues.constraints = ['缺少：约束及异常管理（可带待确认入库；若无要求可填写「无」）'];
        }
        return Object.keys(issues).length ? issues : undefined;
    }, [activeCand, activeMissingSections]);

    const targetRequirementOptions = useMemo(() => {
        const list: Array<{
            id: string;
            req_code: string;
            title: string;
            module_name: string;
            submodule_name: string;
            latest_version_no: number;
        }> = [...(batch?.existing_requirements || [])];
        const seen = new Set(list.map((item) => item.id));
        if (activeCand?.matched_requirement && !seen.has(activeCand.matched_requirement.id)) {
            list.unshift(activeCand.matched_requirement);
            seen.add(activeCand.matched_requirement.id);
        }
        for (const sim of activeCand?.similar_matches || []) {
            if (!seen.has(sim.id)) {
                list.unshift(sim);
                seen.add(sim.id);
            }
        }
        return list;
    }, [batch?.existing_requirements, activeCand?.matched_requirement, activeCand?.similar_matches]);

    function toggleSelectAllImportable() {
        if (!importableVisibleIds.length) return;
        if (allImportableSelected) {
            setSelectedIds((prev) => prev.filter((id) => !importableVisibleIds.includes(id)));
        } else {
            setSelectedIds((prev) => Array.from(new Set([...prev, ...importableVisibleIds])));
        }
    }

    if (loading) return <Busy />;

    const isBatchParsing = Boolean(batch && (batch.state === 'queued' || batch.state === 'running'));
    const parsingText =
        batch?.state === 'queued'
            ? '正在排队等待后台解析，请稍候…'
            : '正在解析 Word 文档与提取候选需求，请稍候…';

    const filterCounts: Record<CandidateFilter, number> = {
        all: allCandidates.length,
        importable: allCandidates.filter((c) => isCandidateDirectlyImportable(c)).length,
        with_pending: allCandidates.filter((c) => isCandidateWithPending(c)).length,
        needs_action: allCandidates.filter((c) => isCandidateNeedsAction(c)).length,
        published: allCandidates.filter((c) => c.status === 'published').length,
        ignored: allCandidates.filter((c) => c.status === 'ignored').length,
        duplicate: allCandidates.filter(
            (c) =>
                c.status !== 'published' &&
                Boolean(c.matched_requirement || c.target_req_id || (c.similar_matches && c.similar_matches.length > 0)),
        ).length,
    };

    const currentLineName =
        productLines.find((l) => l.id === lineForUpload)?.name || lineForUpload || '当前产品线';

    return (
        <div className="prd-import-root">
            <div className="prd-card prd-import-toolbar-card" style={{ marginBottom: 16 }}>
                <div className="prd-import-toolbar">
                    <div className="prd-import-toolbar-row" data-testid="prd-import-toolbar-upload">
                        <label className="prd-toolbar-field">
                            <span>产品线</span>
                            <select
                                aria-label="目标产品线"
                                value={lineForUpload}
                                onChange={(e) => {
                                    const nextLine = e.target.value;
                                    if (nextLine === lineForUpload) return;
                                    void (async () => {
                                        if (
                                            drawerOpen &&
                                            !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换产品线？'))
                                        ) {
                                            return;
                                        }
                                        setLineForUpload(nextLine);
                                    })();
                                }}
                            >
                                {productLines.map((l) => (
                                    <option key={l.id} value={l.id}>{l.name}</option>
                                ))}
                            </select>
                        </label>
                        <label className="prd-toolbar-field">
                            <span>导入规则</span>
                            <select
                                aria-label="导入规则模板"
                                value={ruleTemplateId}
                                onChange={(e) => setRuleTemplateId(e.target.value)}
                            >
                                <option value="">默认规则模板</option>
                                {ruleTemplates.map((rt) => (
                                    <option key={rt.id} value={rt.id}>
                                        {rt.name}{rt.is_builtin ? '（内置）' : ''}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="button primary prd-link-btn" style={{ cursor: 'pointer' }}>
                            <Upload size={15} />上传本地 DOCX
                            <input
                                type="file"
                                accept=".docx"
                                style={{ display: 'none' }}
                                disabled={busy}
                                onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) void handleUpload(f);
                                }}
                            />
                        </label>
                        <a className="button prd-link-btn" href="/api/v1/prd/imports/template">
                            <Download size={14} />下载标准导入模板
                        </a>
                    </div>

                    <div className="prd-import-toolbar-row prd-import-toolbar-row-batch" data-testid="prd-import-toolbar-batch">
                        <label className="prd-toolbar-field prd-toolbar-batch-field">
                            <span>当前批次</span>
                            <select
                                value={activeBatchId}
                                onChange={(e) => {
                                    const nextId = e.target.value;
                                    if (nextId === activeBatchId) return;
                                    void (async () => {
                                        if (
                                            drawerOpen &&
                                            !(await confirmLeaveCandidateIfDirty('当前候选存在未保存修改，是否保存后再切换导入批次？'))
                                        ) {
                                            return;
                                        }
                                        setActiveBatchId(nextId);
                                    })();
                                }}
                                aria-label="选择导入批次"
                            >
                                <option value="">
                                    {filteredBatches.length ? '选择历史导入批次' : `「${currentLineName}」暂无导入批次`}
                                </option>
                                {filteredBatches.map((b) => (
                                    <option key={b.id} value={b.id}>
                                        {b.filename}（{BATCH_STATE_LABELS[b.state] || b.state} · {b.published_count ?? 0}/{b.candidate_count ?? 0}{b.rule_template_name ? ` · ${b.rule_template_name}` : ''}）
                                    </option>
                                ))}
                            </select>
                        </label>
                        {batch && (
                            <div className="prd-import-toolbar-actions">
                                <a className="button prd-link-btn" href={`/api/v1/prd/imports/${batch.id}/original`} target="_blank" rel="noreferrer">
                                    <Download size={14} />下载原件
                                </a>
                                {(batch.state === 'failed' || batch.state === 'partial') && (
                                    <Button disabled={busy} onClick={() => void retryBatch()}><RefreshCw size={14} />重试解析</Button>
                                )}
                                {canEdit && (
                                    <Button
                                        type="button"
                                        kind="danger-quiet"
                                        disabled={busy || isBatchParsing}
                                        title={isBatchParsing ? '批次正在排队或解析中，暂不可删除' : '删除当前导入批次'}
                                        aria-label="删除批次"
                                        data-testid="prd-import-delete-batch-btn"
                                        onClick={() => void deleteBatch()}
                                    >
                                        <Trash2 size={14} />删除批次
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {!drawerOpen && <ErrorBox error={error} onClose={() => setError('')} />}
            {notice && <Toast message={notice} tone="success" onClose={() => setNotice('')} />}

            {!batch ? (
                <Empty title={`「${currentLineName}」暂无 DOCX 导入批次`}>
                    点击上方「上传本地 DOCX」为「{currentLineName}」上传需求规格说明书（.docx），即可对比原文章节与候选需求并发布入库。
                </Empty>
            ) : (
                <div className="prd-import-grid" data-testid="prd-import-grid">
                    <div className="prd-card prd-import-pane">
                        <h3>Word 原文章节预览 ({batch.outline?.length || 0})</h3>
                        <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                            状态：{BATCH_STATE_LABELS[batch.state] || batch.state} · 规则：{batch.rule_template_name || '默认规则'}
                        </p>
                        {batch.error_message && <p className="warning-text">{batch.error_message}</p>}
                        {!!batch.diagnostics?.length && (
                            <div className="prd-diag-bar" data-testid="prd-diag-bar">
                                <button
                                    type="button"
                                    className="prd-diag-toggle"
                                    aria-expanded={diagExpanded}
                                    onClick={() => setDiagExpanded((v) => !v)}
                                >
                                    <AlertTriangle size={13} />
                                    <span>{batch.diagnostics.length} 条解析提示</span>
                                    <span className="prd-diag-toggle-hint">
                                        {diagExpanded ? '收起' : '展开'}
                                        {diagExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                    </span>
                                </button>
                                {diagExpanded && (
                                    <div className="prd-diag-list">
                                        {batch.diagnostics.map((d, i) => (
                                            <div key={i} className="prd-diag-card">
                                                <div className="prd-diag-head">
                                                    <b>{DIAGNOSTIC_CODE_LABELS[d.code] || '解析诊断提示'}</b>
                                                </div>
                                                <div className="prd-diag-msg">{d.message}</div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                        <label className="prd-outline-search">
                            <Search size={13} />
                            <input
                                type="search"
                                aria-label="搜索原文章节"
                                placeholder="搜索原文章节标题或正文…"
                                value={outlineQuery}
                                onChange={(e) => setOutlineQuery(e.target.value)}
                            />
                        </label>
                        <div className="prd-import-outline-list prd-thin-scroll">
                            {!filteredOutline.length ? (
                                <p className="muted" style={{ fontSize: 12, margin: '8px 0' }}>
                                    {outlineQuery.trim() ? '没有匹配搜索条件的原文章节。' : '暂无原文章节大纲。'}
                                </p>
                            ) : (
                                filteredOutline.map((o) => {
                                    const isActiveOutline = matchedOutlineIndex === o.index;
                                    const linkedCand = outlineIndexToCandidate.get(o.index);
                                    const isExtracted = Boolean(linkedCand);
                                    const isExpanded = expandedOutlineIndexes.has(o.index);
                                    const clampedLevel = Math.min(6, Math.max(1, o.level || 1));
                                    return (
                                        <div
                                            key={o.index}
                                            ref={(el) => {
                                                if (el) outlineRefs.current.set(o.index, el);
                                                else outlineRefs.current.delete(o.index);
                                            }}
                                            className={`prd-outline-item prd-outline-level-${clampedLevel} ${isActiveOutline ? 'active' : ''} ${isExtracted ? 'extracted' : ''}`}
                                            data-active={isActiveOutline ? 'true' : 'false'}
                                            data-extracted={isExtracted ? 'true' : 'false'}
                                            data-testid={`outline-item-${o.index}`}
                                            style={{ paddingLeft: 8 + (clampedLevel - 1) * 12 }}
                                            onClick={() => {
                                                if (isExtracted) void handleSelectOutline(o);
                                            }}
                                            title={isExtracted ? `点击定位候选：${linkedCand!.title}` : o.title}
                                        >
                                            <div className="prd-outline-head">
                                                <span className="prd-outline-title">{o.title}</span>
                                                <span className="prd-outline-badges">
                                                    {isExtracted && (
                                                        <span className="prd-outline-extracted-tag">已提取</span>
                                                    )}
                                                    {o.preview && (
                                                        <button
                                                            type="button"
                                                            className="prd-outline-expand-btn"
                                                            aria-expanded={isExpanded}
                                                            aria-label={isExpanded ? `收起 ${o.title} 原文` : `展开 ${o.title} 原文`}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                toggleOutlineExpand(o.index);
                                                            }}
                                                        >
                                                            {isExpanded ? '收起' : '展开'}
                                                        </button>
                                                    )}
                                                </span>
                                            </div>
                                            {o.preview && (
                                                <div className={`prd-outline-preview ${isExpanded ? 'expanded' : ''}`}>
                                                    {o.preview}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>

                    <div className="prd-card prd-import-pane">
                        <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                            <h3 style={{ margin: 0 }}>候选需求审核 ({filteredCandidates.length}/{allCandidates.length})</h3>
                            <div className="prd-inline-actions">
                                <Button
                                    type="button"
                                    disabled={busy || mergeMode || !importableVisibleIds.length}
                                    onClick={toggleSelectAllImportable}
                                >
                                    <CheckSquare size={14} />{allImportableSelected ? '取消全选可导入' : '全选可导入'}
                                </Button>
                                {canEdit && !mergeMode && (
                                    <Button
                                        type="button"
                                        data-testid="prd-import-enter-merge-btn"
                                        disabled={busy || isBatchParsing}
                                        onClick={enterMergeMode}
                                    >
                                        <GitMerge size={14} />合并碎片
                                    </Button>
                                )}
                                <span className="prd-import-summary-count" data-testid="prd-import-summary-count">
                                    新建 {publishSummary.createCount} · 更新 {publishSummary.updateCount} · 跳过 {publishSummary.skipCount}
                                </span>
                                <Button
                                    kind="primary"
                                    data-testid="prd-import-publish-btn"
                                    disabled={busy || mergeMode || !selectedIds.length}
                                    title={mergeMode ? '合并模式下已暂停导入发布，请先完成合并或退出合并模式' : undefined}
                                    onClick={() => void publishSelected(selectedIds)}
                                >
                                    <CheckCircle2 size={14} />确认导入并发布
                                </Button>
                            </div>
                        </div>

                        {mergeMode && (
                            <div
                                className="prd-merge-mode-bar"
                                data-testid="prd-import-merge-mode-bar"
                                role="region"
                                aria-label="合并碎片模式"
                            >
                                <div className="prd-merge-mode-info">
                                    <GitMerge size={15} />
                                    <span>
                                        <b>合并碎片模式</b>：请勾选 2 条及以上待合并的未发布候选（含正文不完整碎片），原导入勾选（{selectedIds.length} 条）已在后台保留。
                                    </span>
                                </div>
                                <div className="prd-inline-actions">
                                    <Button
                                        type="button"
                                        data-testid="prd-import-exit-merge-btn"
                                        disabled={busy}
                                        onClick={exitMergeMode}
                                    >
                                        退出合并模式
                                    </Button>
                                    <Button
                                        type="button"
                                        kind="primary"
                                        data-testid="prd-import-merge-btn"
                                        disabled={busy || mergeSelectedIds.length < 2}
                                        onClick={openMergeModal}
                                    >
                                        <GitMerge size={14} />合并所选 ({mergeSelectedIds.length})
                                    </Button>
                                </div>
                            </div>
                        )}

                        <div className="prd-filter-bar" role="group" aria-label="候选状态筛选">
                            {(
                                [
                                    ['all', '全部'],
                                    ['importable', '可直接导入'],
                                    ['with_pending', '含待确认'],
                                    ['needs_action', '需处理'],
                                    ['published', '已发布'],
                                    ['ignored', '已忽略'],
                                    ['duplicate', '疑似重复'],
                                ] as Array<[CandidateFilter, string]>
                            ).map(([key, label]) => (
                                <button
                                    key={key}
                                    type="button"
                                    className={`prd-filter-pill ${candFilter === key ? 'active' : ''}`}
                                    onClick={() => setCandFilter(key)}
                                >
                                    {label} ({filterCounts[key]})
                                </button>
                            ))}
                        </div>

                        {isBatchParsing ? (
                            <div className="prd-import-parsing-state" data-testid="prd-import-parsing-state">
                                <Busy text={parsingText} />
                                <p className="prd-import-parsing-hint">页面将自动轮询解析进度，完成后自动展示候选需求列表。</p>
                            </div>
                        ) : (
                            <div className="prd-list prd-import-cand-list prd-thin-scroll">
                                {!filteredCandidates.length ? (
                                    <p className="muted" style={{ fontSize: 12, margin: '8px 0' }}>当前筛选条件下没有候选需求。</p>
                                ) : (
                                    filteredCandidates.map((c) => {
                                        const readiness = resolveCandidateReadiness(c);
                                        const isPublished = c.status === 'published' || readiness.readinessState === 'published';
                                        const isBlocked = readiness.readinessState === 'blocked';
                                        const isConflict = readiness.readinessState === 'conflict';
                                        const issueMsg = issueHighlights[c.id];
                                        const canAiSplit = c.status === 'pending' && (c.description.content?.length ?? 0) >= 2;
                                        const missingSections = !isPublished ? resolveMissingSections(c) : [];
                                        const similarMatches: PrdSimilarMatch[] = c.similar_matches || [];
                                        const rowChecked = mergeMode ? mergeSelectedIds.includes(c.id) : selectedIds.includes(c.id);
                                        const rowCheckboxDisabled = mergeMode
                                            ? isPublished
                                            : isPublished || isBlocked || isConflict;
                                        const rowCheckboxTitle = mergeMode
                                            ? isPublished
                                                ? '已发布条目不可参与合并'
                                                : '勾选参与合并'
                                            : isPublished
                                              ? '已发布到标准需求库，无需重复勾选'
                                              : isBlocked
                                                ? '正文或标题缺失，暂不可勾选导入；请点击「编辑」补齐'
                                                : isConflict
                                                  ? '存在重名冲突，暂不可勾选导入；请点击「编辑」确认更新目标或补全模块路径'
                                                  : '勾选纳入本次导入发布';
                                        return (
                                            <div
                                                key={c.id}
                                                ref={(el) => {
                                                    if (el) candRowRefs.current.set(c.id, el);
                                                    else candRowRefs.current.delete(c.id);
                                                }}
                                                className={`prd-row prd-import-cand-row ${c.id === activeCandId ? 'selected' : ''} ${issueMsg ? 'prd-row-issue' : ''} ${c.id === justMergedId ? 'prd-row-merged' : ''} ${mergeMode && rowChecked ? 'prd-row-merge-picked' : ''}`}
                                                data-testid={`candidate-row-${c.id}`}
                                                data-readiness={readiness.readinessState}
                                                data-issue={issueMsg ? 'true' : 'false'}
                                                data-merged={c.id === justMergedId ? 'true' : 'false'}
                                                onClick={() => handleSelectRow(c)}
                                                style={{ cursor: 'pointer' }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={rowChecked}
                                                    disabled={rowCheckboxDisabled}
                                                    title={rowCheckboxTitle}
                                                    data-selection-mode={mergeMode ? 'merge' : 'import'}
                                                    aria-label={`选择候选 ${c.title}`}
                                                    onClick={(e) => e.stopPropagation()}
                                                    onChange={(e) => {
                                                        if (rowCheckboxDisabled) return;
                                                        if (mergeMode) {
                                                            setMergeSelectedIds((prev) =>
                                                                e.target.checked
                                                                    ? Array.from(new Set([...prev, c.id]))
                                                                    : prev.filter((x) => x !== c.id),
                                                            );
                                                        } else {
                                                            setSelectedIds((prev) =>
                                                                e.target.checked
                                                                    ? Array.from(new Set([...prev, c.id]))
                                                                    : prev.filter((x) => x !== c.id),
                                                            );
                                                        }
                                                    }}
                                                />
                                                <div className="prd-row-main">
                                                    <div className="prd-import-cand-head">
                                                        <b>{c.title}</b>
                                                        <span className="prd-import-cand-path">
                                                            <PrdPathPreview path={[c.module_name, ...getSubmodulePath(c)].filter(Boolean)} />
                                                        </span>
                                                    </div>
                                                    <div className="prd-row-meta">
                                                        {isPublished ? (
                                                            <Badge tone="green">
                                                                {c.published_req_code
                                                                    ? `已发布 · ${c.published_req_code}${c.published_version_no ? ` v${c.published_version_no}` : ''}`
                                                                    : '已发布'}
                                                            </Badge>
                                                        ) : isBlocked ? (
                                                            <Badge tone="red">正文缺失</Badge>
                                                        ) : isConflict ? (
                                                            <Badge tone="amber">重名冲突</Badge>
                                                        ) : readiness.readinessState === 'ready_with_pending' ? (
                                                            <Badge tone="amber">
                                                                {c.pending_items.length
                                                                    ? `可导入 · 待确认 ${c.pending_items.length} 项`
                                                                    : '可导入 · 含待确认'}
                                                            </Badge>
                                                        ) : c.status === 'ignored' ? (
                                                            <Badge tone="neutral">已忽略</Badge>
                                                        ) : (
                                                            <Badge tone="green">可导入</Badge>
                                                        )}
                                                        {!(readiness.readinessState === 'ready_with_pending' && c.implementation_status === 'pending_confirmation') && (
                                                            <Badge tone={c.implementation_status === 'implemented' ? 'green' : c.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>
                                                                {IMPL_LABELS[c.implementation_status]}
                                                            </Badge>
                                                        )}
                                                        {c.target_req_id && !isPublished && (
                                                            <span style={{ color: '#0369a1', fontWeight: 600 }}>将更新已有需求</span>
                                                        )}
                                                        {!c.target_req_id && c.matched_requirement && !isPublished && (
                                                            <span style={{ color: '#b45309', fontWeight: 600 }}>
                                                                疑似已存在：{c.matched_requirement.req_code} · {formatCandidatePath(c.matched_requirement.module_name, c.matched_requirement.submodule_name)} (v{c.matched_requirement.latest_version_no || 0})
                                                            </span>
                                                        )}
                                                        {!!c.pending_items.length && readiness.readinessState !== 'ready_with_pending' && (
                                                            <Badge tone="amber">待确认 {c.pending_items.length} 项</Badge>
                                                        )}
                                                        {missingSections.map((sec) => {
                                                            const blockingSec = sec === 'title' || sec === 'description';
                                                            return (
                                                                <Badge
                                                                    key={sec}
                                                                    tone={blockingSec ? 'red' : 'amber'}
                                                                    data-testid={`candidate-missing-${c.id}-${sec}`}
                                                                    title={
                                                                        blockingSec
                                                                            ? '阻断入库，请点击「编辑」补齐'
                                                                            : '可带待确认标记入库，若无明确要求可填「无」'
                                                                    }
                                                                >
                                                                    缺少：{MISSING_SECTION_LABELS[sec]}
                                                                </Badge>
                                                            );
                                                        })}
                                                    </div>
                                                    {!isPublished && !c.target_req_id && similarMatches.length > 0 && (
                                                        <div
                                                            className={isConflict ? 'prd-row-conflict-similar' : 'prd-row-similar-info'}
                                                            data-testid={`candidate-similar-${c.id}`}
                                                        >
                                                            {isConflict ? (
                                                                <>
                                                                    存在 {similarMatches.length} 条同名需求且模块路径缺失，请点击「编辑」选择更新目标或补全模块路径：
                                                                    {similarMatches
                                                                        .map(
                                                                            (m) =>
                                                                                `${m.req_code}（${formatCandidatePath(m.module_name, m.submodule_name)} · v${m.latest_version_no || 0}）`,
                                                                        )
                                                                        .join('；')}
                                                                </>
                                                            ) : (
                                                                <>
                                                                    跨模块同名（可直接作为新需求入库）：
                                                                    {similarMatches
                                                                        .map(
                                                                            (m) =>
                                                                                `${m.req_code}（${formatCandidatePath(m.module_name, m.submodule_name)} · v${m.latest_version_no || 0}）`,
                                                                        )
                                                                        .join('；')}
                                                                </>
                                                            )}
                                                        </div>
                                                    )}
                                                    {isBlocked && (
                                                        <div className="prd-row-blocked-reason">
                                                            {readiness.blockingReasons.join('；')}
                                                            {c.source_path ? `（原文位置：${c.source_path}）` : ''}
                                                        </div>
                                                    )}
                                                    {issueMsg && (
                                                        <div className="prd-row-blocked-reason" data-testid={`candidate-issue-${c.id}`}>
                                                            需重新确认：{issueMsg}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="prd-import-row-actions" onClick={(e) => e.stopPropagation()}>
                                                    <Button
                                                        type="button"
                                                        aria-label={`编辑 ${c.title}`}
                                                        onClick={() => handleOpenEditDrawer(c)}
                                                    >
                                                        <Pencil size={13} />编辑
                                                    </Button>
                                                    {c.status === 'pending' && (
                                                        <Button
                                                            type="button"
                                                            aria-label={`AI 拆分 ${c.title}`}
                                                            disabled={busy || !canAiSplit}
                                                            title={
                                                                !canAiSplit
                                                                    ? '正文块数需不少于 2 块才可使用 AI 拆分'
                                                                    : c.id === activeCandId && hasUnsavedChanges
                                                                      ? '当前候选存在未保存修改，请先点击「保存修改」后再执行 AI 拆分'
                                                                      : '使用 AI 智能识别并拆分多个子功能'
                                                            }
                                                            onClick={() => handleOpenAiSplit(c)}
                                                        >
                                                            <Sparkles size={13} />AI 拆分
                                                        </Button>
                                                    )}
                                                    {c.status !== 'published' && (
                                                        <Button
                                                            type="button"
                                                            aria-label={`${c.status === 'ignored' ? '恢复' : '忽略'} ${c.title}`}
                                                            disabled={busy}
                                                            onClick={() => void toggleIgnoreCandidate(c)}
                                                        >
                                                            {c.status === 'ignored' ? (
                                                                <><RotateCcw size={13} />恢复</>
                                                            ) : (
                                                                <><EyeOff size={13} />忽略</>
                                                            )}
                                                        </Button>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {drawerOpen && batch && activeCand && (
                <div
                    className="prd-import-drawer-backdrop"
                    data-testid="prd-import-drawer-backdrop"
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) {
                            requestCloseDrawer();
                        }
                    }}
                >
                    <section
                        role="dialog"
                        aria-modal="true"
                        aria-label={`编辑候选需求：${activeCand.title}`}
                        className="prd-import-drawer"
                        data-testid="prd-import-edit-drawer"
                    >
                        <header className="prd-import-drawer-header">
                            <div className="prd-import-drawer-title-row">
                                <div className="prd-import-drawer-title-main">
                                    <h2 data-testid="prd-import-drawer-heading">
                                        {currentNavIndex >= 0
                                            ? `第 ${currentNavIndex + 1} / ${navCandidates.length} 条 · ${activeCand.title}`
                                            : activeCand.title}
                                    </h2>
                                    <Badge tone={activeCand.status === 'published' ? 'green' : activeCand.status === 'pending' ? 'amber' : 'neutral'}>
                                        {activeCand.status === 'published' ? '已发布' : activeCand.status === 'ignored' ? '已忽略' : '待审核'}
                                    </Badge>
                                    <Badge tone={activeCand.implementation_status === 'implemented' ? 'green' : activeCand.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>
                                        {IMPL_LABELS[activeCand.implementation_status]}
                                    </Badge>
                                    {hasUnsavedChanges && <Badge tone="amber">未保存</Badge>}
                                </div>
                                <button
                                    type="button"
                                    className="prd-import-drawer-close"
                                    aria-label="关闭编辑抽屉"
                                    onClick={requestCloseDrawer}
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            <div className="prd-import-drawer-actions">
                                <div className="prd-inline-actions">
                                    <Button
                                        type="button"
                                        disabled={busy || candSession.isSaving || !prevCand}
                                        onClick={() => prevCand && void requestSwitchCandidate(prevCand)}
                                    >
                                        <ChevronLeft size={14} />上一条
                                    </Button>
                                    <Button
                                        type="button"
                                        disabled={busy || candSession.isSaving || !nextCand}
                                        onClick={() => nextCand && void requestSwitchCandidate(nextCand)}
                                    >
                                        下一条<ChevronRight size={14} />
                                    </Button>
                                </div>
                                {activeCand.status !== 'published' && canEdit && (
                                    <div className="prd-inline-actions">
                                        <Button type="button" disabled={busy || candSession.isSaving} onClick={() => setShowAiComplete(true)}>
                                            <Sparkles size={14} />AI 补写
                                        </Button>
                                        {activeCand.status === 'pending' && (
                                            <Button
                                                type="button"
                                                disabled={busy || candSession.isSaving || (activeCand.description.content?.length ?? 0) < 2}
                                                title={
                                                    (activeCand.description.content?.length ?? 0) < 2
                                                        ? '正文块数需不少于 2 块才可使用 AI 拆分'
                                                        : hasUnsavedChanges
                                                          ? '当前候选存在未保存修改，请先点击「保存修改」后再执行 AI 拆分'
                                                          : '使用 AI 智能识别并拆分多个子功能'
                                                }
                                                onClick={() => void handleOpenAiSplit(activeCand)}
                                            >
                                                <Sparkles size={14} />AI 智能拆分
                                            </Button>
                                        )}
                                        <Button type="button" disabled={busy || candSession.isSaving} onClick={() => void saveCandidate()}>
                                            <Save size={14} />{candSession.isSaving ? '保存中…' : '保存修改'}
                                        </Button>
                                        <Button
                                            type="button"
                                            kind="primary"
                                            disabled={busy || candSession.isSaving || !nextCand}
                                            onClick={() => void saveCandidate({ advanceToNext: true })}
                                        >
                                            保存并下一条
                                        </Button>
                                    </div>
                                )}
                            </div>
                        </header>

                        <div className="prd-import-drawer-body prd-thin-scroll">
                            <ErrorBox error={error} onClose={() => setError('')} />

                            {activeCand.status !== 'published' && activeMissingSections.length > 0 && (() => {
                                const blockingMissing = activeMissingSections.filter(
                                    (sec) => sec === 'title' || sec === 'description',
                                );
                                const pendingMissing = activeMissingSections.filter(
                                    (sec) => sec === 'preconditions' || sec === 'constraints',
                                );
                                return (
                                    <div className="prd-drawer-missing-box" data-testid="prd-drawer-missing-sections">
                                        {blockingMissing.length > 0 && (
                                            <div className="prd-missing-blocking">
                                                <strong>
                                                    <AlertTriangle size={14} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                                                    阻断缺失：{blockingMissing.map((s) => `缺少：${MISSING_SECTION_LABELS[s]}`).join('、')}
                                                </strong>
                                                <span>请补齐并保存后再勾选纳入发布。</span>
                                            </div>
                                        )}
                                        {pendingMissing.length > 0 && (
                                            <div className="prd-missing-pending">
                                                <strong>
                                                    三段式缺失提示：{pendingMissing.map((s) => `缺少：${MISSING_SECTION_LABELS[s]}`).join('、')}
                                                </strong>
                                                <span>可带待确认标记入库；若无明确要求，可在对应小节填写「无」后保存以消除提示。</span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            {activeReadiness?.readinessState === 'blocked' && (
                                <div className="prd-drawer-blocked-alert" data-testid="prd-drawer-blocked-alert">
                                    <strong>
                                        <AlertTriangle size={14} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                                        该候选存在阻断项，补齐保存后即可勾选纳入发布
                                    </strong>
                                    <div>原因：{activeReadiness.blockingReasons.join('；')}</div>
                                    <div>原文位置：{activeCand.source_path || '未记录原文路径'}</div>
                                </div>
                            )}

                            <div className="prd-drawer-source-ref" data-testid="prd-drawer-source-ref">
                                <div className="prd-drawer-source-ref-title">
                                    <BookOpen size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                                    原文对照信息
                                </div>
                                <div className="prd-drawer-source-ref-body">
                                    <div>
                                        <b>章节路径：</b>
                                        {activeCand.source_path || '未记录原文路径'}
                                    </div>
                                    {matchedOutline ? (
                                        <>
                                            <div>
                                                <b>对应原文章节：</b>H{matchedOutline.level} {matchedOutline.raw_title || matchedOutline.title}
                                            </div>
                                            {matchedOutline.preview && (
                                                <div>
                                                    <b>原文摘要：</b>
                                                    {matchedOutline.preview}
                                                </div>
                                            )}
                                        </>
                                    ) : (
                                        <div className="muted">暂未匹配到原文章节大纲摘要。</div>
                                    )}
                                </div>
                            </div>

                            {activeCand.status !== 'published' &&
                                Boolean(
                                    activeCand.matched_requirement ||
                                        activeCand.target_req_id ||
                                        candSession.value.target_req_id ||
                                        (activeCand.similar_matches && activeCand.similar_matches.length > 0),
                                ) && (() => {
                                    const activeSimilar = activeCand.similar_matches || [];
                                    const isActiveConflict = activeReadiness?.readinessState === 'conflict';
                                    return (
                                        <div
                                            className="prd-diff-box"
                                            data-testid="prd-drawer-target-box"
                                            style={{
                                                marginBottom: 4,
                                                borderColor:
                                                    activeCand.matched_requirement || isActiveConflict ? '#f59e0b' : '#cbd5e1',
                                                background:
                                                    activeCand.matched_requirement || isActiveConflict ? '#fffbeb' : '#f8fafc',
                                            }}
                                        >
                                            {activeCand.matched_requirement && (
                                                <div style={{ marginBottom: 8 }}>
                                                    <b style={{ color: '#92400e' }}>
                                                        检测到重名冲突：{activeCand.matched_requirement.req_code} · {activeCand.matched_requirement.title}（{formatCandidatePath(activeCand.matched_requirement.module_name, activeCand.matched_requirement.submodule_name)} · 当前 v{activeCand.matched_requirement.latest_version_no || 0}）
                                                    </b>
                                                    <div className="prd-inline-actions" style={{ marginTop: 6 }}>
                                                        <Button
                                                            type="button"
                                                            kind="primary"
                                                            disabled={busy || candSession.isSaving}
                                                            onClick={() => {
                                                                candSession.updateValue((prev) => ({
                                                                    ...prev,
                                                                    target_req_id: activeCand.matched_requirement!.id,
                                                                }));
                                                            }}
                                                        >
                                                            推荐：更新为新版本（{activeCand.matched_requirement.req_code} v{activeCand.matched_requirement.latest_version_no || 0}）
                                                        </Button>
                                                    </div>
                                                    <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
                                                        确认更新目标并保存后可勾选纳入发布；也可直接修改下方「子功能名称」或模块路径并选择「新建标准需求条目」作为新需求入库。
                                                    </p>
                                                </div>
                                            )}
                                            {!activeCand.matched_requirement && isActiveConflict && activeSimilar.length > 0 && (
                                                <div style={{ marginBottom: 8 }} data-testid="prd-drawer-similar-conflict">
                                                    <b style={{ color: '#92400e' }}>
                                                        模块路径缺失且存在 {activeSimilar.length} 条同名标准需求，系统未自动指定更新目标
                                                    </b>
                                                    <p className="muted" style={{ margin: '4px 0 8px', fontSize: 12 }}>
                                                        请从下方明确选择要更新的目标需求，或在下方补全「所属模块」路径后保存以作为新需求入库。
                                                    </p>
                                                    <div className="prd-drawer-similar-list">
                                                        {activeSimilar.map((sim) => (
                                                            <div key={sim.id} className="prd-drawer-similar-item">
                                                                <span>
                                                                    <b>{sim.req_code}</b> · {sim.title} · {formatCandidatePath(sim.module_name, sim.submodule_name)} · v{sim.latest_version_no || 0}
                                                                </span>
                                                                <Button
                                                                    type="button"
                                                                    disabled={busy || candSession.isSaving}
                                                                    onClick={() =>
                                                                        candSession.updateValue((prev) => ({
                                                                            ...prev,
                                                                            target_req_id: sim.id,
                                                                        }))
                                                                    }
                                                                >
                                                                    {candSession.value.target_req_id === sim.id ? '已选为更新目标' : '设为更新目标'}
                                                                </Button>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                            {!isActiveConflict && activeSimilar.length > 0 && (
                                                <div style={{ marginBottom: 8 }} data-testid="prd-drawer-similar-matches">
                                                    <b style={{ color: '#0369a1' }}>
                                                        跨模块同名参考（非冲突，可直接作为新需求入库）：
                                                    </b>
                                                    <div className="prd-drawer-similar-list">
                                                        {activeSimilar.map((sim) => (
                                                            <div key={sim.id} className="prd-drawer-similar-item">
                                                                <span>
                                                                    <b>{sim.req_code}</b> · {sim.title} · {formatCandidatePath(sim.module_name, sim.submodule_name)} · v{sim.latest_version_no || 0}
                                                                </span>
                                                                <Button
                                                                    type="button"
                                                                    disabled={busy || candSession.isSaving}
                                                                    onClick={() =>
                                                                        candSession.updateValue((prev) => ({
                                                                            ...prev,
                                                                            target_req_id: sim.id,
                                                                        }))
                                                                    }
                                                                >
                                                                    {candSession.value.target_req_id === sim.id ? '已选为更新目标' : '改为更新此需求'}
                                                                </Button>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                            <Field label="入库去向（更新已有标准需求）">
                                                <select
                                                    value={candSession.value.target_req_id}
                                                    disabled={!canEdit || candSession.isSaving}
                                                    onChange={(e) =>
                                                        candSession.updateValue((prev) => ({
                                                            ...prev,
                                                            target_req_id: e.target.value,
                                                        }))
                                                    }
                                                >
                                                    <option value="">新建标准需求条目</option>
                                                    {targetRequirementOptions.map((er) => (
                                                        <option key={er.id} value={er.id}>
                                                            更新 {er.req_code} · {er.title} [{formatCandidatePath(er.module_name, er.submodule_name)}] (v{er.latest_version_no || 0})
                                                        </option>
                                                    ))}
                                                </select>
                                            </Field>
                                        </div>
                                    );
                                })()}

                            <div className="prd-import-drawer-meta-card">
                                <div className="form-columns">
                                    <Field label="子功能名称">
                                        <input
                                            value={candSession.value.title}
                                            onChange={(e) =>
                                                candSession.updateValue((prev) => ({ ...prev, title: e.target.value }))
                                            }
                                            disabled={activeCand.status === 'published' || !canEdit}
                                        />
                                    </Field>
                                    <Field label="实现状态">
                                        <select
                                            value={candSession.value.implementation_status}
                                            onChange={(e) =>
                                                candSession.updateValue((prev) => ({
                                                    ...prev,
                                                    implementation_status: e.target.value as ImplementationStatus,
                                                }))
                                            }
                                            disabled={activeCand.status === 'published' || !canEdit}
                                        >
                                            <option value="implemented">已实现</option>
                                            <option value="pending_confirmation">待确认</option>
                                            <option value="not_developed">未开发</option>
                                        </select>
                                    </Field>
                                </div>
                                <Field label="原文标题路径">
                                    <input
                                        value={candSession.value.source_path}
                                        onChange={(e) =>
                                            candSession.updateValue((prev) => ({ ...prev, source_path: e.target.value }))
                                        }
                                        disabled={activeCand.status === 'published' || !canEdit}
                                    />
                                </Field>
                                <div className="prd-import-drawer-secondary-grid">
                                    <Field label="所属模块">
                                        <input
                                            value={candSession.value.module_name}
                                            onChange={(e) =>
                                                candSession.updateValue((prev) => ({ ...prev, module_name: e.target.value }))
                                            }
                                            disabled={activeCand.status === 'published' || !canEdit}
                                        />
                                    </Field>
                                    <div>
                                        <div>子模块路径</div>
                                        {getSubmodulePath(candSession.value).length > 0
                                            ? <PrdPathPreview path={getSubmodulePath(candSession.value)} />
                                            : <span className="muted">无子模块路径</span>}
                                        {activeCand.status !== 'published' && canEdit && (
                                            <details key={activeCand.id} className="prd-import-path-details">
                                                <summary>调整层级</summary>
                                                <PrdPathEditor
                                                    path={getSubmodulePath(candSession.value)}
                                                    existingPaths={[...(batch.existing_requirements ?? []), ...(batch.candidates ?? [])]
                                                        .filter((entry) => entry.module_name === candSession.value.module_name.trim())
                                                        .map(getSubmodulePath)}
                                                    onChange={(path) => candSession.updateValue((prev) => ({ ...prev, submodule_path: path }))}
                                                />
                                            </details>
                                        )}
                                    </div>
                                </div>
                                <Field label="待确认事项（每行一条）">
                                    <textarea
                                        rows={2}
                                        value={candSession.value.pending_text}
                                        onChange={(e) =>
                                            candSession.updateValue((prev) => ({ ...prev, pending_text: e.target.value }))
                                        }
                                        disabled={activeCand.status === 'published' || !canEdit}
                                    />
                                </Field>
                            </div>

                            <PrdDocumentEditor
                                entityKey={candEntityKey}
                                values={{
                                    preconditions: candSession.value.preconditions,
                                    description: candSession.value.description,
                                    constraints: candSession.value.constraints,
                                }}
                                editable={activeCand.status !== 'published' && canEdit}
                                issues={activeEditorIssues}
                                disabled={busy || candSession.isSaving}
                                onSectionChange={(section: PrdDocumentSection, doc: RichDoc) => {
                                    candSession.updateValue((prev) => ({ ...prev, [section]: doc }));
                                }}
                            />

                            {activeCand.status !== 'published' && canEdit && (
                                <div className="prd-import-drawer-split-bar">
                                    <div className="prd-inline-actions">
                                        <input
                                            placeholder="拆分新子功能标题…"
                                            value={splitTitle}
                                            onChange={(e) => setSplitTitle(e.target.value)}
                                            style={{ width: 200 }}
                                        />
                                        <select
                                            key={activeCand.id}
                                            aria-label="已保存正文的拆分位置"
                                            value={splitAfter}
                                            onChange={(e) => setSplitAfter(e.target.value)}
                                        >
                                            <option value="">选择已保存正文的拆分位置</option>
                                            {(activeCand.description.content ?? []).slice(0, -1).map((block, index) => (
                                                <option key={index} value={index + 1}>
                                                    第 {index + 1} 块之后 · {blockLabel(block).slice(0, 45) || '空段落'}
                                                </option>
                                            ))}
                                        </select>
                                        <Button
                                            disabled={
                                                busy ||
                                                candSession.isSaving ||
                                                !splitTitle.trim() ||
                                                !splitAfter ||
                                                canonicalSerialize(candSession.value.description) !==
                                                    canonicalSerialize(activeCand.description)
                                            }
                                            onClick={() => void splitCandidate()}
                                        >
                                            <Scissors size={14} />移动后续正文到新条目
                                        </Button>
                                    </div>
                                    <Button
                                        kind="primary"
                                        disabled={busy || candSession.isSaving}
                                        onClick={() => {
                                            if (hasUnsavedChanges) {
                                                setError('当前候选存在未保存修改，请先点击「保存修改」后再发布，以免发布旧内容。');
                                                return;
                                            }
                                            void publishSelected([activeCand.id]);
                                        }}
                                    >
                                        <CheckCircle2 size={14} />发布此条目
                                    </Button>
                                </div>
                            )}
                        </div>
                    </section>
                </div>
            )}

            {showAiSplit && !hasUnsavedChanges && batch && activeCand && activeCand.status === 'pending' && (
                <PrdAiSplitModal
                    api={api}
                    batchId={batch.id}
                    candidate={activeCand}
                    onClose={() => setShowAiSplit(false)}
                    onApplied={(res) => {
                        setShowAiSplit(false);
                        setNotice(`已完成 AI 智能拆分，共生成 ${res.candidates.length} 条候选需求。`);
                        void reloadDetail(batch.id).then(() => {
                            if (res.primary_candidate_id) setActiveCandId(res.primary_candidate_id);
                        });
                    }}
                />
            )}

            {showMergeModal && batch && (
                <Modal
                    title="确认合并所选候选"
                    closeDisabled={busy}
                    onClose={() => !busy && setShowMergeModal(false)}
                >
                    <form
                        data-testid="prd-import-merge-modal"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void confirmMergeSelected();
                        }}
                    >
                        <p className="muted" style={{ marginTop: 0, marginBottom: 12 }}>
                            将把选中的 <b>{mergeSelectedIds.length}</b> 条候选合并为 1 条主候选；前提条件与约束会自动去重，其余 <b>{Math.max(0, mergeSelectedIds.length - 1)}</b> 条碎片候选将被物理移除。
                        </p>
                        <Field label="合并后的主标题">
                            <input
                                autoFocus
                                required
                                aria-label="合并后的主标题"
                                value={mergeTitle}
                                onChange={(e) => setMergeTitle(e.target.value)}
                                disabled={busy}
                                placeholder="输入合并后的主候选标题…"
                            />
                        </Field>
                        {!!selectedCandidatesForMerge.length && (
                            <div className="prd-merge-preview-list">
                                <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>参与合并的候选条目：</div>
                                <ul>
                                    {selectedCandidatesForMerge.map((c, idx) => (
                                        <li key={c.id}>
                                            <span>{c.title}</span>
                                            {idx === 0 ? <Badge tone="green">主候选</Badge> : <Badge tone="neutral">将被移除</Badge>}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setShowMergeModal(false)}>取消</Button>
                            <Button type="submit" kind="primary" disabled={busy || !mergeTitle.trim()}>
                                <GitMerge size={14} />确认合并
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showAiComplete && batch && activeCand && activeCand.status !== 'published' && (() => {
                const capturedKey = candEntityKey;
                return (
                    <PrdAiCompleteDrawer
                        api={api}
                        scopeKind="candidate"
                        scopeId={activeCand.id}
                        batchId={batch.id}
                        targetTitle={candSession.value.title || activeCand.title}
                        draftOverrides={{
                            title: candSession.value.title,
                            preconditions: candSession.value.preconditions,
                            description: candSession.value.description,
                            constraints: candSession.value.constraints,
                        }}
                        onClose={() => setShowAiComplete(false)}
                        onAdopt={(payload) => {
                            if (candEntityKeyRef.current !== capturedKey) return;
                            candSession.updateValue((prev) => ({
                                ...prev,
                                preconditions: payload.sections.preconditions ?? prev.preconditions,
                                description: payload.sections.description ?? prev.description,
                                constraints: payload.sections.constraints ?? prev.constraints,
                                pending_text: payload.pendingItems.length
                                    ? mergePendingLines(prev.pending_text, payload.pendingItems)
                                    : prev.pending_text,
                            }));
                            setNotice('已将 AI 补写建议写入编辑器草稿，请核对后点击「保存修改」。');
                        }}
                    />
                );
            })()}
        </div>
    );
}
