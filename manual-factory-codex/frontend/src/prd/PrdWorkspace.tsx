import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    ArrowUpCircle,
    CheckSquare,
    FilePlus2,
    FolderPlus,
    GitCompare,
    ListChecks,
    Maximize2,
    Minimize2,
    MoreHorizontal,
    PanelLeftClose,
    PanelLeftOpen,
    Plus,
    Replace,
    Save,
    Search,
    ShieldCheck,
    Sparkles,
    Trash2,
    X,
} from 'lucide-react';
import { Api, ApiError } from '../api';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdDeliveryPanel from './PrdDeliveryPanel';
import PrdRequirementTreeSelect from './PrdRequirementTreeSelect';
import PrdRichEditor from './PrdRichEditor';
import PrdSharedToolbar from './PrdSharedToolbar';
import './prd.css';
import type {
    ImplementationStatus,
    PrdProductLine,
    PrdProjectItem,
    PrdReplacementApplyResponse,
    PrdReplacementPreviewResponse,
    PrdRequirementSummary,
    PrdTocNode,
    PrdValidationIssue,
    PrdWorkspaceData,
    RichDoc,
} from './types';
import { AI_SECTION_LABELS, EMPTY_RICH_DOC } from './types';

const TOC_WIDTH_STORAGE_KEY = 'mf_prd_toc_width';
const TOC_MIN_WIDTH = 240;
const TOC_MAX_WIDTH = 520;
const TOC_DEFAULT_WIDTH = 300;

function readSavedTocWidth(): number {
    try {
        const raw = window.localStorage.getItem(TOC_WIDTH_STORAGE_KEY);
        if (!raw) return TOC_DEFAULT_WIDTH;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return TOC_DEFAULT_WIDTH;
        return Math.min(TOC_MAX_WIDTH, Math.max(TOC_MIN_WIDTH, Math.round(parsed)));
    } catch {
        return TOC_DEFAULT_WIDTH;
    }
}

type TocTriState = 'checked' | 'unchecked' | 'indeterminate';

function TocCheckbox({
    state,
    onChange,
    ariaLabel,
}: {
    state: TocTriState;
    onChange: () => void;
    ariaLabel: string;
}) {
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (ref.current) {
            ref.current.indeterminate = state === 'indeterminate';
        }
    }, [state]);
    return (
        <input
            ref={ref}
            type="checkbox"
            checked={state === 'checked'}
            title="是否纳入 Word 导出"
            aria-label={ariaLabel}
            data-tri-state={state}
            onClick={(e) => e.stopPropagation()}
            onChange={onChange}
        />
    );
}

type ItemDetailResponse = {
    item: PrdProjectItem;
    pinned_standard: { version_no: number; source_filename: string; source_path: string } | null;
    latest_standard: { version_no: number } | null;
    diff_vs_pinned: Record<string, { changed: boolean; standard_text: string; project_text: string }>;
    upgrade_diff: {
        from_version_no: number;
        to_version_no: number;
        fields: Record<string, { customized_in_project: boolean; differs_from_latest: boolean; project_text: string; latest_text: string }>;
    } | null;
};

type AdoptPreview = {
    to_adopt: Array<{ requirement_id: string; req_code: string; product_line_name: string; title: string; version_no: number; implementation_status: ImplementationStatus }>;
    duplicates: Array<{ requirement_id: string; req_code: string; title: string }>;
    suggested_dependencies: Array<{ requirement_id: string; req_code: string; product_line_name: string; title: string; version_no: number }>;
    pending_summary: Array<{ requirement_id: string; title: string; pending_items: string[] }>;
};

export default function PrdWorkspace({
    api,
    projectId,
    onBack,
    embedded = false,
}: {
    api: Api;
    projectId: string;
    onBack: () => void;
    embedded?: boolean;
}) {
    const dialog = useDialog();
    const [tab, setTab] = useState<'author' | 'delivery'>('author');
    const [data, setData] = useState<PrdWorkspaceData | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const [activeTocId, setActiveTocId] = useState('');
    const [itemDetail, setItemDetail] = useState<ItemDetailResponse | null>(null);

    // Immersive layout states (FE-4)
    const [tocCollapsed, setTocCollapsed] = useState(false);
    const [showSourceDrawer, setShowSourceDrawer] = useState(false);
    const [focusMode, setFocusMode] = useState(false);
    const [showPendingEditor, setShowPendingEditor] = useState(false);
    const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
    const [activeSectionLabel, setActiveSectionLabel] = useState('');

    // Editor state for requirement item
    const [edTitle, setEdTitle] = useState('');
    const [edImpl, setEdImpl] = useState<ImplementationStatus>('implemented');
    const [edPending, setEdPending] = useState('');
    const [edPre, setEdPre] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [edDesc, setEdDesc] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [edCons, setEdCons] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [conflictMsg, setConflictMsg] = useState('');
    const [showAiComplete, setShowAiComplete] = useState(false);

    // Editor state for free section
    const [secTitle, setSecTitle] = useState('');
    const [secContent, setSecContent] = useState<RichDoc>(EMPTY_RICH_DOC);

    // Upgrade field strategies
    const [upgradeChoices, setUpgradeChoices] = useState<Record<string, 'keep_project' | 'take_standard'>>({});

    // Adopt modal state (FE-2)
    const [showAdopt, setShowAdopt] = useState(false);
    const [stdLines, setStdLines] = useState<PrdProductLine[]>([]);
    const [stdReqs, setStdReqs] = useState<PrdRequirementSummary[]>([]);
    const [pickedReqIds, setPickedReqIds] = useState<string[]>([]);
    const [pickedVersionOverrides, setPickedVersionOverrides] = useState<Record<string, string>>({});
    const [adoptPreview, setAdoptPreview] = useState<AdoptPreview | null>(null);
    const [confirmedDeps, setConfirmedDeps] = useState<string[]>([]);

    // Custom item modal
    const [showCustom, setShowCustom] = useState(false);
    const [customTitle, setCustomTitle] = useState('');
    const [customImpl, setCustomImpl] = useState<ImplementationStatus>('implemented');

    // Add TOC section & child node modal (V1.2.5 #11 & #12)
    const [collapsedTocIds, setCollapsedTocIds] = useState<Set<string>>(() => new Set());
    const [newSecTitle, setNewSecTitle] = useState('');
    const [childModalParent, setChildModalParent] = useState<PrdTocNode | null>(null);
    const [childModalKind, setChildModalKind] = useState<'section' | 'requirement'>('section');
    const [childSecTitle, setChildSecTitle] = useState('');
    const [childReqTitle, setChildReqTitle] = useState('');
    const [childReqImpl, setChildReqImpl] = useState<ImplementationStatus>('implemented');

    // V1.2.6 #18: TOC width resizing & more popover menu
    const [tocWidth, setTocWidth] = useState<number>(() => readSavedTocWidth());
    const [resizingToc, setResizingToc] = useState(false);
    const [openTocMenuId, setOpenTocMenuId] = useState<string | null>(null);

    // V1.2.6 #27: TOC search & status filter
    const [tocQuery, setTocQuery] = useState('');
    const [tocStatusFilter, setTocStatusFilter] = useState<'all' | 'pending' | 'upgrade'>('all');

    // V1.2.6 #28: Cross-requirement batch find & replace modal
    const [showBatchReplace, setShowBatchReplace] = useState(false);
    const [replaceFind, setReplaceFind] = useState('');
    const [replaceWith, setReplaceWith] = useState('');
    const [replaceCaseSensitive, setReplaceCaseSensitive] = useState(false);
    const [replacePreview, setReplacePreview] = useState<PrdReplacementPreviewResponse | null>(null);
    const [replaceSelectedIds, setReplaceSelectedIds] = useState<string[]>([]);
    const [replaceError, setReplaceError] = useState('');

    const reload = async () => {
        try {
            const ws = await api.get<PrdWorkspaceData>(`/prd/projects/${projectId}`);
            setData(ws);
            if (!activeTocId && ws.toc.length) setActiveTocId(ws.toc[0].id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api, projectId]);

    // Exit fullscreen focus mode on Escape
    useEffect(() => {
        if (!focusMode) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !showAdopt && !showCustom && !childModalParent && !showAiComplete && !showSourceDrawer && !showBatchReplace) {
                setFocusMode(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [focusMode, showAdopt, showCustom, childModalParent, showAiComplete, showSourceDrawer, showBatchReplace]);

    // Close TOC more menu on outside click or Escape
    useEffect(() => {
        if (!openTocMenuId) return;
        const onDocMouseDown = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target?.closest?.('.prd-toc-more-wrap')) {
                setOpenTocMenuId(null);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpenTocMenuId(null);
        };
        document.addEventListener('mousedown', onDocMouseDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onDocMouseDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [openTocMenuId]);

    const activeToc: PrdTocNode | undefined = data?.toc.find((t) => t.id === activeTocId);

    useEffect(() => {
        setConflictMsg('');
        setActiveEditor(null);
        setActiveSectionLabel('');
        setShowPendingEditor(false);
        if (!activeToc) {
            setItemDetail(null);
            return;
        }
        if (activeToc.node_kind === 'section') {
            setItemDetail(null);
            setSecTitle(activeToc.title);
            setSecContent(activeToc.free_content || EMPTY_RICH_DOC);
            return;
        }
        if (activeToc.item_id) {
            void api
                .get<ItemDetailResponse>(`/prd/projects/${projectId}/items/${activeToc.item_id}`)
                .then((d) => {
                    setItemDetail(d);
                    setEdTitle(d.item.title);
                    setEdImpl(d.item.implementation_status);
                    setEdPending((d.item.pending_items || []).join('\n'));
                    setEdPre(d.item.preconditions);
                    setEdDesc(d.item.description);
                    setEdCons(d.item.constraints);
                    const initChoices: Record<string, 'keep_project' | 'take_standard'> = {};
                    if (d.upgrade_diff) {
                        for (const [k, f] of Object.entries(d.upgrade_diff.fields)) {
                            initChoices[k] = f.customized_in_project ? 'keep_project' : 'take_standard';
                        }
                    }
                    setUpgradeChoices(initChoices);
                })
                .catch((e) => setError((e as Error).message));
        }
    }, [activeToc?.id, activeToc?.item_id, projectId]);

    async function saveRequirementItem() {
        if (!itemDetail) return;
        setBusy(true);
        setError('');
        setConflictMsg('');
        try {
            const res = await api.send<{ item: PrdProjectItem }>(`/prd/projects/${projectId}/items/${itemDetail.item.id}`, 'PUT', {
                expected_revision: itemDetail.item.revision,
                title: edTitle,
                implementation_status: edImpl,
                pending_items: edPending.split('\n').map((s) => s.trim()).filter(Boolean),
                preconditions: edPre,
                description: edDesc,
                constraints: edCons,
            });
            setNotice(`已保存条目修改（修订 #${res.item.revision}）。`);
            await reload();
            const refreshed = await api.get<ItemDetailResponse>(`/prd/projects/${projectId}/items/${itemDetail.item.id}`);
            setItemDetail(refreshed);
        } catch (e) {
            if (e instanceof ApiError && e.status === 409) {
                setConflictMsg(e.message + '（你的未提交内容已保留在编辑区，请核对后重新保存）');
            } else {
                setError((e as Error).message);
            }
        } finally {
            setBusy(false);
        }
    }

    async function applyUpgrade() {
        if (!itemDetail) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/items/${itemDetail.item.id}/upgrade`, 'POST', {
                expected_revision: itemDetail.item.revision,
                field_strategies: upgradeChoices,
            });
            setNotice('已升级至最新标准版本。');
            await reload();
            const refreshed = await api.get<ItemDetailResponse>(`/prd/projects/${projectId}/items/${itemDetail.item.id}`);
            setItemDetail(refreshed);
            setEdTitle(refreshed.item.title);
            setEdPre(refreshed.item.preconditions);
            setEdDesc(refreshed.item.description);
            setEdCons(refreshed.item.constraints);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function saveFreeSection() {
        if (!activeToc) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/toc/${activeToc.id}`, 'PUT', {
                title: secTitle,
                free_content: secContent,
            });
            setNotice('章节正文已保存。');
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function toggleTocEnabled(node: PrdTocNode, triState: TocTriState) {
        const nextEnabled = triState !== 'checked';
        setBusy(true);
        setError('');
        try {
            const res = await api.send<{ toc?: PrdTocNode[]; draft_revision?: number }>(
                `/prd/projects/${projectId}/toc/${node.id}`,
                'PUT',
                { enabled: nextEnabled, cascade: true },
            );
            if (res && Array.isArray(res.toc)) {
                setData((prev) =>
                    prev
                        ? {
                              ...prev,
                              toc: res.toc!,
                              workspace:
                                  typeof res.draft_revision === 'number'
                                      ? { ...prev.workspace, draft_revision: res.draft_revision }
                                      : prev.workspace,
                          }
                        : prev,
                );
            } else {
                await reload();
            }
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function startResizeToc(e: React.MouseEvent) {
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = tocWidth;
        let latest = startWidth;
        setResizingToc(true);
        const onMove = (ev: MouseEvent) => {
            latest = Math.min(TOC_MAX_WIDTH, Math.max(TOC_MIN_WIDTH, Math.round(startWidth + (ev.clientX - startX))));
            setTocWidth(latest);
        };
        const onUp = () => {
            setResizingToc(false);
            try {
                window.localStorage.setItem(TOC_WIDTH_STORAGE_KEY, String(latest));
            } catch {
                // Ignore storage quota / privacy errors
            }
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    }

    function openBatchReplace() {
        setShowBatchReplace(true);
        setReplacePreview(null);
        setReplaceSelectedIds([]);
        setReplaceError('');
    }

    async function previewBatchReplace() {
        if (!replaceFind) return;
        setBusy(true);
        setReplaceError('');
        try {
            const res = await api.send<PrdReplacementPreviewResponse>(
                `/prd/projects/${projectId}/replacements/preview`,
                'POST',
                {
                    find: replaceFind,
                    replace: replaceWith,
                    case_sensitive: replaceCaseSensitive,
                },
            );
            setReplacePreview(res);
            setReplaceSelectedIds((res.matched_items || []).map((m) => m.item_id));
        } catch (e) {
            setReplaceError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const hasUnsavedItemEdits = useMemo(() => {
        if (!itemDetail) return false;
        const item = itemDetail.item;
        return (
            edTitle !== item.title ||
            edImpl !== item.implementation_status ||
            edPending !== (item.pending_items || []).join('\n') ||
            JSON.stringify(edPre) !== JSON.stringify(item.preconditions) ||
            JSON.stringify(edDesc) !== JSON.stringify(item.description) ||
            JSON.stringify(edCons) !== JSON.stringify(item.constraints)
        );
    }, [itemDetail, edTitle, edImpl, edPending, edPre, edDesc, edCons]);

    async function applyBatchReplace() {
        if (!replacePreview || !replaceSelectedIds.length) return;
        const activeItemAffected = !!activeToc?.item_id && replaceSelectedIds.includes(activeToc.item_id);
        if (activeItemAffected && hasUnsavedItemEdits) {
            const confirmed = await dialog.confirm({
                title: '存在未保存修改',
                message: '当前正在编辑的需求条目包含未保存修改，应用批量替换将刷新该条目并放弃未保存内容。确认继续吗？',
                confirmText: '放弃修改并替换',
                tone: 'danger',
            });
            if (!confirmed) return;
        }
        setBusy(true);
        setReplaceError('');
        try {
            const res = await api.send<PrdReplacementApplyResponse>(
                `/prd/projects/${projectId}/replacements/apply`,
                'POST',
                {
                    find: replaceFind,
                    replace: replaceWith,
                    case_sensitive: replaceCaseSensitive,
                    item_ids: replaceSelectedIds,
                    expected_revision: replacePreview.draft_revision,
                },
            );
            setShowBatchReplace(false);
            setReplacePreview(null);
            setReplaceSelectedIds([]);
            setNotice(`已完成批量替换：更新 ${res.replaced_items} 条需求，共替换 ${res.total_replacements} 处。`);
            await reload();
            if (activeItemAffected && activeToc?.item_id) {
                try {
                    const refreshed = await api.get<ItemDetailResponse>(`/prd/projects/${projectId}/items/${activeToc.item_id}`);
                    setItemDetail(refreshed);
                    setEdTitle(refreshed.item.title);
                    setEdImpl(refreshed.item.implementation_status);
                    setEdPending((refreshed.item.pending_items || []).join('\n'));
                    setEdPre(refreshed.item.preconditions);
                    setEdDesc(refreshed.item.description);
                    setEdCons(refreshed.item.constraints);
                } catch {
                    // Reload already refreshed workspace data
                }
            }
        } catch (e) {
            setReplaceError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function toggleTocCollapse(nodeId: string) {
        setCollapsedTocIds((prev) => {
            const next = new Set(prev);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }

    function expandTocNode(nodeId: string) {
        setCollapsedTocIds((prev) => {
            if (!prev.has(nodeId)) return prev;
            const next = new Set(prev);
            next.delete(nodeId);
            return next;
        });
    }

    function openAddChildModal(parent: PrdTocNode) {
        setChildModalParent(parent);
        setChildModalKind('section');
        setChildSecTitle('');
        setChildReqTitle('');
        setChildReqImpl('implemented');
    }

    async function addTocSection(parentId: string | null = null, titleOverride?: string) {
        const title = (titleOverride ?? newSecTitle).trim();
        if (!title) return;
        setBusy(true);
        setError('');
        try {
            const payload = parentId ? { parent_id: parentId, title } : { title };
            const res = await api.send<{ node: PrdTocNode }>(`/prd/projects/${projectId}/toc`, 'POST', payload);
            if (parentId) {
                expandTocNode(parentId);
                setChildModalParent(null);
                setChildSecTitle('');
            } else {
                setNewSecTitle('');
            }
            setNotice(`已新增章节「${title}」。`);
            await reload();
            setActiveTocId(res.node.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function submitAddChildModal(e: React.FormEvent) {
        e.preventDefault();
        if (!childModalParent) return;
        if (childModalKind === 'section') {
            await addTocSection(childModalParent.id, childSecTitle);
            return;
        }
        const title = childReqTitle.trim();
        if (!title) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<{ toc_id: string }>(`/prd/projects/${projectId}/items`, 'POST', {
                title,
                implementation_status: childReqImpl,
                parent_toc_id: childModalParent.id,
            });
            expandTocNode(childModalParent.id);
            setChildModalParent(null);
            setChildReqTitle('');
            setNotice(`已在「${childModalParent.title}」下新增需求条目「${title}」。`);
            await reload();
            setActiveTocId(res.toc_id);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function moveTocNode(node: PrdTocNode, siblings: PrdTocNode[], delta: -1 | 1) {
        const idx = siblings.findIndex((s) => s.id === node.id);
        const targetIdx = idx + delta;
        if (idx < 0 || targetIdx < 0 || targetIdx >= siblings.length) return;
        const ordered = siblings.map((s) => s.id);
        [ordered[idx], ordered[targetIdx]] = [ordered[targetIdx], ordered[idx]];
        setBusy(true);
        setError('');
        try {
            const res = await api.send<{ toc: PrdTocNode[]; draft_revision: number }>(
                `/prd/projects/${projectId}/toc/reorder`,
                'POST',
                {
                    parent_id: node.parent_id,
                    ordered_node_ids: ordered,
                },
            );
            setData((prev) =>
                prev
                    ? {
                          ...prev,
                          toc: res.toc,
                          workspace: { ...prev.workspace, draft_revision: res.draft_revision },
                      }
                    : prev,
            );
            setNotice(`已调整目录「${node.title}」顺序。`);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function removeTocNode(node: PrdTocNode) {
        if (!(await dialog.confirm({ title: '移除目录项', message: `确认从项目目录中移除「${node.title}」？`, tone: 'danger' }))) return;
        setBusy(true);
        try {
            await api.send(`/prd/projects/${projectId}/toc/${node.id}`, 'DELETE', {});
            if (activeTocId === node.id) setActiveTocId('');
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function openAdoptModal() {
        setShowAdopt(true);
        setAdoptPreview(null);
        setPickedReqIds([]);
        setPickedVersionOverrides({});
        setConfirmedDeps([]);
        try {
            const [pl, reqs] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines'),
                api.get<PrdRequirementSummary[]>('/prd/requirements?edit_status=published'),
            ]);
            setStdLines(pl);
            setStdReqs(reqs);
        } catch (e) {
            setError((e as Error).message);
        }
    }

    async function runAdoptPreview() {
        if (!pickedReqIds.length) return;
        setBusy(true);
        try {
            const hasOverrides = Object.keys(pickedVersionOverrides).length > 0;
            const pv = await api.send<AdoptPreview>(`/prd/projects/${projectId}/adopt/preview`, 'POST', {
                requirement_ids: pickedReqIds,
                ...(hasOverrides ? { version_overrides: pickedVersionOverrides } : {}),
            });
            setAdoptPreview(pv);
            setConfirmedDeps(pv.suggested_dependencies.map((d) => d.requirement_id));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function commitAdopt() {
        setBusy(true);
        try {
            const hasOverrides = Object.keys(pickedVersionOverrides).length > 0;
            const res = await api.send<{ adopted: Array<{ toc_id: string }> }>(`/prd/projects/${projectId}/adopt/commit`, 'POST', {
                requirement_ids: pickedReqIds,
                confirmed_dependency_ids: confirmedDeps,
                ...(hasOverrides ? { version_overrides: pickedVersionOverrides } : {}),
            });
            setShowAdopt(false);
            setNotice(`已选配纳入 ${res.adopted.length} 条标准需求。`);
            await reload();
            if (res.adopted.length) setActiveTocId(res.adopted[0].toc_id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function createCustomItem(e: React.FormEvent) {
        e.preventDefault();
        if (!customTitle.trim()) return;
        setBusy(true);
        try {
            const res = await api.send<{ toc_id: string }>(`/prd/projects/${projectId}/items`, 'POST', {
                title: customTitle.trim(),
                implementation_status: customImpl,
            });
            setShowCustom(false);
            setCustomTitle('');
            setNotice('已新增项目专属需求。');
            await reload();
            setActiveTocId(res.toc_id);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function jumpToIssue(issue: PrdValidationIssue) {
        if (issue.toc_node_id) {
            setActiveTocId(issue.toc_node_id);
            setTab('author');
        } else if (issue.item_id && data) {
            const node = data.toc.find((t) => t.item_id === issue.item_id);
            if (node) {
                setActiveTocId(node.id);
                setTab('author');
            }
        }
    }

    const itemById = useMemo(() => {
        const map = new Map<string, PrdProjectItem>();
        if (data?.items) {
            for (const item of data.items) {
                map.set(item.id, item);
            }
        }
        return map;
    }, [data?.items]);

    if (loading) return <Busy />;
    if (!data) return <div className="page prd-full-page"><ErrorBox error={error} />{!embedded && <Button onClick={onBack}>返回项目列表</Button>}</div>;

    // Build TOC tree maps, tri-state export checkboxes (#17), and search/status filter (#27)
    const tocByParent = new Map<string | null, PrdTocNode[]>();
    const tocById = new Map<string, PrdTocNode>();
    for (const node of data.toc) {
        tocById.set(node.id, node);
        const list = tocByParent.get(node.parent_id) || [];
        list.push(node);
        tocByParent.set(node.parent_id, list);
    }
    for (const list of tocByParent.values()) {
        list.sort((a, b) => a.position - b.position);
    }

    const collectDescendants = (nodeId: string): PrdTocNode[] => {
        const out: PrdTocNode[] = [];
        const stack = [...(tocByParent.get(nodeId) || [])];
        while (stack.length) {
            const cur = stack.pop()!;
            out.push(cur);
            const kids = tocByParent.get(cur.id);
            if (kids?.length) stack.push(...kids);
        }
        return out;
    };

    const getTriState = (node: PrdTocNode): TocTriState => {
        const descendants = collectDescendants(node.id);
        if (!descendants.length) {
            return node.enabled ? 'checked' : 'unchecked';
        }
        const allEnabled = node.enabled && descendants.every((d) => d.enabled);
        if (allEnabled) return 'checked';
        const allDisabled = !node.enabled && descendants.every((d) => !d.enabled);
        if (allDisabled) return 'unchecked';
        return 'indeterminate';
    };

    const isItemPending = (item?: PrdProjectItem) =>
        Boolean(item && ((item.pending_items?.length || 0) > 0 || item.implementation_status === 'pending_confirmation'));
    const isItemUpgrade = (item?: PrdProjectItem) => Boolean(item && item.upgrade_available);

    const tocPendingCount = data.toc.filter((n) => n.item_id && isItemPending(itemById.get(n.item_id))).length;
    const tocUpgradeCount = data.toc.filter((n) => n.item_id && isItemUpgrade(itemById.get(n.item_id))).length;

    const normalizedTocQuery = tocQuery.trim().toLowerCase();
    const isFilteringToc = Boolean(normalizedTocQuery) || tocStatusFilter !== 'all';

    const visibleTocIds = new Set<string>();
    const directMatchTocIds = new Set<string>();
    if (isFilteringToc) {
        for (const node of data.toc) {
            const item = node.item_id ? itemById.get(node.item_id) : undefined;
            const statusOk =
                tocStatusFilter === 'all'
                    ? true
                    : tocStatusFilter === 'pending'
                      ? isItemPending(item)
                      : isItemUpgrade(item);
            const queryOk = !normalizedTocQuery
                ? true
                : `${node.title} ${item?.source_req_code || ''}`.toLowerCase().includes(normalizedTocQuery);
            if (statusOk && queryOk) {
                directMatchTocIds.add(node.id);
                let cur: PrdTocNode | undefined = node;
                while (cur) {
                    visibleTocIds.add(cur.id);
                    cur = cur.parent_id ? tocById.get(cur.parent_id) : undefined;
                }
            }
        }
    }

    const flatToc: Array<{
        node: PrdTocNode;
        depth: number;
        siblings: PrdTocNode[];
        siblingIndex: number;
        hasChildren: boolean;
        isCollapsed: boolean;
        triState: TocTriState;
        item?: PrdProjectItem;
    }> = [];
    const walkToc = (pid: string | null, depth: number) => {
        const siblings = tocByParent.get(pid) || [];
        siblings.forEach((n, idx) => {
            if (isFilteringToc && !visibleTocIds.has(n.id)) return;
            const children = tocByParent.get(n.id) || [];
            const visibleChildren = isFilteringToc ? children.filter((c) => visibleTocIds.has(c.id)) : children;
            const hasChildren = visibleChildren.length > 0;
            // While filtering, auto-expand matching ancestor paths without mutating collapsedTocIds
            const isCollapsed = hasChildren && !isFilteringToc && collapsedTocIds.has(n.id);
            flatToc.push({
                node: n,
                depth,
                siblings,
                siblingIndex: idx,
                hasChildren,
                isCollapsed,
                triState: getTriState(n),
                item: n.item_id ? itemById.get(n.item_id) : undefined,
            });
            if (!isCollapsed) {
                walkToc(n.id, depth + 1);
            }
        });
    };
    walkToc(null, 0);

    const pendingCount = edPending
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean).length;

    const sourceBadgeText = itemDetail
        ? itemDetail.item.source_version_no
            ? itemDetail.upgrade_diff
                ? `标准 v${itemDetail.item.source_version_no} · 有新版可升级`
                : `标准 v${itemDetail.item.source_version_no}`
            : '项目专属'
        : '来源与版本';

    return (
        <div
            className={`page prd-full-page prd-workspace-page ${tab === 'author' && !focusMode ? 'prd-viewport-locked' : ''} ${embedded ? 'prd-embedded' : ''} ${focusMode ? 'prd-focus-mode' : ''} ${resizingToc ? 'prd-resizing' : ''}`}
            data-testid="prd-workspace-root"
        >
            {!focusMode && (
                <>
                    <div className="page-heading prd-workspace-heading">
                        <div>
                            {!embedded && (
                                <button className="link-button" onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                                    <ArrowLeft size={14} />返回项目列表
                                </button>
                            )}
                            <h1>{data.workspace.document_title || data.project.name}</h1>
                            <p>
                                客户：{data.project.customer || '未填写'} · 当前修订 <b>R{data.workspace.draft_revision}</b> · 已纳入 {data.items.length} 条需求
                            </p>
                        </div>
                        <div className="prd-inline-actions">
                            {data.can_edit && (
                                <>
                                    <Button type="button" onClick={openBatchReplace}><Replace size={15} />批量替换</Button>
                                    <Button onClick={() => void openAdoptModal()}><CheckSquare size={15} />跨产品线选配需求</Button>
                                    <Button onClick={() => setShowCustom(true)}><FilePlus2 size={15} />新增项目专属需求</Button>
                                </>
                            )}
                        </div>
                    </div>

                    <div className="prd-tabs prd-workspace-tabs">
                        <button className={tab === 'author' ? 'active' : ''} onClick={() => setTab('author')}>项目目录与编写</button>
                        <button className={tab === 'delivery' ? 'active' : ''} onClick={() => setTab('delivery')}><ShieldCheck size={14} /> 评审、校验与交付</button>
                    </div>
                </>
            )}

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <Toast message={notice} tone="success" onClose={() => setNotice('')} />}

            {tab === 'delivery' && !focusMode ? (
                <PrdDeliveryPanel
                    api={api}
                    projectId={projectId}
                    canEdit={data.can_edit}
                    defaultTemplateId={data.workspace.word_template_id}
                    onJumpToIssue={jumpToIssue}
                    onRefreshWorkspace={() => void reload()}
                />
            ) : (
                <div className={`prd-workspace-layout ${tocCollapsed || focusMode ? 'toc-collapsed' : ''}`}>
                    {!focusMode && !tocCollapsed && (
                        <>
                            <aside
                                className="prd-card prd-toc-panel"
                                aria-label="客户 Word 目录"
                                style={{ width: tocWidth }}
                                data-testid="prd-toc-panel"
                            >
                                <div className="prd-toc-panel-head">
                                    <h3 style={{ margin: 0 }}>客户 Word 目录</h3>
                                    <button
                                        type="button"
                                        className="prd-icon-btn"
                                        title="收起目录"
                                        aria-label="收起目录"
                                        onClick={() => setTocCollapsed(true)}
                                    >
                                        <PanelLeftClose size={15} />
                                    </button>
                                </div>

                                <div className="prd-toc-search-wrap">
                                    <label className="prd-toc-search-box">
                                        <Search size={13} />
                                        <input
                                            type="search"
                                            aria-label="搜索目录标题"
                                            placeholder="搜索章节或需求…"
                                            value={tocQuery}
                                            onChange={(e) => setTocQuery(e.target.value)}
                                        />
                                        {tocQuery && (
                                            <button
                                                type="button"
                                                className="prd-toc-search-clear"
                                                aria-label="清空目录搜索"
                                                onClick={() => setTocQuery('')}
                                            >
                                                <X size={12} />
                                            </button>
                                        )}
                                    </label>
                                    <div className="prd-toc-filter-pills" role="group" aria-label="目录状态筛选">
                                        <button
                                            type="button"
                                            className={`prd-toc-filter-pill ${tocStatusFilter === 'all' ? 'active' : ''}`}
                                            onClick={() => setTocStatusFilter('all')}
                                        >
                                            全部
                                        </button>
                                        <button
                                            type="button"
                                            className={`prd-toc-filter-pill ${tocStatusFilter === 'pending' ? 'active' : ''}`}
                                            onClick={() => setTocStatusFilter('pending')}
                                        >
                                            含待确认 ({tocPendingCount})
                                        </button>
                                        <button
                                            type="button"
                                            className={`prd-toc-filter-pill ${tocStatusFilter === 'upgrade' ? 'active' : ''}`}
                                            onClick={() => setTocStatusFilter('upgrade')}
                                        >
                                            有新版可升级 ({tocUpgradeCount})
                                        </button>
                                    </div>
                                </div>

                                <div className="prd-toc-list prd-thin-scroll">
                                    {!flatToc.length ? (
                                        <div className="prd-toc-empty">
                                            <span>{isFilteringToc ? '没有匹配的目录节点' : '暂无目录节点'}</span>
                                            {isFilteringToc && (
                                                <button
                                                    type="button"
                                                    className="link-button"
                                                    onClick={() => {
                                                        setTocQuery('');
                                                        setTocStatusFilter('all');
                                                    }}
                                                >
                                                    重置筛选
                                                </button>
                                            )}
                                        </div>
                                    ) : (
                                        flatToc.map(({ node, depth, siblings, siblingIndex, hasChildren, isCollapsed, triState, item }) => {
                                            const clampedDepth = Math.min(depth, 6);
                                            const isMenuOpen = openTocMenuId === node.id;
                                            const itemHasPending = isItemPending(item);
                                            const itemHasUpgrade = isItemUpgrade(item);
                                            return (
                                                <div key={node.id} className="prd-toc-row-wrap">
                                                    <div
                                                        className={`prd-toc-item ${activeTocId === node.id ? 'active' : ''} ${!node.enabled ? 'disabled' : ''} ${isMenuOpen ? 'menu-open' : ''}`}
                                                        style={{ paddingLeft: 6 + clampedDepth * 12 }}
                                                        onClick={() => setActiveTocId(node.id)}
                                                        data-testid={`toc-node-${node.id}`}
                                                        data-depth={depth}
                                                    >
                                                        {clampedDepth > 0 &&
                                                            Array.from({ length: clampedDepth }).map((_, lvl) => (
                                                                <span
                                                                    key={lvl}
                                                                    className="prd-toc-guide"
                                                                    aria-hidden="true"
                                                                    style={{ left: 10 + lvl * 12 }}
                                                                />
                                                            ))}
                                                        {hasChildren ? (
                                                            <button
                                                                type="button"
                                                                className="prd-toc-caret"
                                                                aria-expanded={!isCollapsed}
                                                                aria-label={isCollapsed ? `展开 ${node.title}` : `收起 ${node.title}`}
                                                                title={isCollapsed ? '展开子节点' : '收起子节点'}
                                                                data-testid={`toc-toggle-${node.id}`}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    toggleTocCollapse(node.id);
                                                                }}
                                                            >
                                                                {isCollapsed ? '▸' : '▾'}
                                                            </button>
                                                        ) : (
                                                            <span className="prd-toc-caret-placeholder" aria-hidden="true" />
                                                        )}
                                                        {data.can_edit && (
                                                            <TocCheckbox
                                                                state={triState}
                                                                ariaLabel={`是否纳入 Word 导出 ${node.title}`}
                                                                onChange={() => void toggleTocEnabled(node, triState)}
                                                            />
                                                        )}
                                                        <span className="prd-toc-title" title={node.title}>
                                                            {node.node_kind === 'requirement' ? '▪ ' : ''}{node.title}
                                                        </span>
                                                        {(itemHasPending || itemHasUpgrade) && (
                                                            <span className="prd-toc-status-dots" aria-hidden="true">
                                                                {itemHasPending && <span className="prd-toc-dot amber" title="含待确认" />}
                                                                {itemHasUpgrade && <span className="prd-toc-dot info" title="有新版可升级" />}
                                                            </span>
                                                        )}
                                                        {data.can_edit && (
                                                            <span className="prd-toc-actions" onClick={(e) => e.stopPropagation()}>
                                                                {node.node_kind === 'section' && (
                                                                    <button
                                                                        type="button"
                                                                        className="prd-toc-action-btn prd-toc-add-child"
                                                                        title="新增子节点（章节或需求）"
                                                                        aria-label={`在 ${node.title} 下新增子章节`}
                                                                        disabled={busy}
                                                                        onClick={() => {
                                                                            setOpenTocMenuId(null);
                                                                            openAddChildModal(node);
                                                                        }}
                                                                    >
                                                                        <Plus size={12} />
                                                                    </button>
                                                                )}
                                                                <span className="prd-toc-more-wrap">
                                                                    <button
                                                                        type="button"
                                                                        className="prd-toc-action-btn"
                                                                        title="更多操作"
                                                                        aria-label={`更多操作 ${node.title}`}
                                                                        aria-expanded={isMenuOpen}
                                                                        data-testid={`toc-more-${node.id}`}
                                                                        onClick={() => setOpenTocMenuId((cur) => (cur === node.id ? null : node.id))}
                                                                    >
                                                                        <MoreHorizontal size={13} />
                                                                    </button>
                                                                    {isMenuOpen && (
                                                                        <div className="prd-toc-more-menu" role="menu" data-testid={`toc-more-menu-${node.id}`}>
                                                                            <button
                                                                                type="button"
                                                                                role="menuitem"
                                                                                aria-label={`上移 ${node.title}`}
                                                                                disabled={busy || siblingIndex === 0}
                                                                                onClick={() => {
                                                                                    setOpenTocMenuId(null);
                                                                                    void moveTocNode(node, siblings, -1);
                                                                                }}
                                                                            >
                                                                                <ArrowUp size={12} />上移
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                role="menuitem"
                                                                                aria-label={`下移 ${node.title}`}
                                                                                disabled={busy || siblingIndex === siblings.length - 1}
                                                                                onClick={() => {
                                                                                    setOpenTocMenuId(null);
                                                                                    void moveTocNode(node, siblings, 1);
                                                                                }}
                                                                            >
                                                                                <ArrowDown size={12} />下移
                                                                            </button>
                                                                            {node.node_kind === 'section' && (
                                                                                <button
                                                                                    type="button"
                                                                                    role="menuitem"
                                                                                    disabled={busy}
                                                                                    onClick={() => {
                                                                                        setOpenTocMenuId(null);
                                                                                        openAddChildModal(node);
                                                                                    }}
                                                                                >
                                                                                    <Plus size={12} />新增子节点
                                                                                </button>
                                                                            )}
                                                                            {!node.preset_key && (
                                                                                <button
                                                                                    type="button"
                                                                                    role="menuitem"
                                                                                    className="danger"
                                                                                    aria-label={`移除 ${node.title}`}
                                                                                    disabled={busy}
                                                                                    onClick={() => {
                                                                                        setOpenTocMenuId(null);
                                                                                        void removeTocNode(node);
                                                                                    }}
                                                                                >
                                                                                    <Trash2 size={12} />删除
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                </span>
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                                {data.can_edit && (
                                    <div className="prd-toc-add-top">
                                        <input
                                            placeholder="新增顶层自由章节…"
                                            value={newSecTitle}
                                            onChange={(e) => setNewSecTitle(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' && newSecTitle.trim()) {
                                                    e.preventDefault();
                                                    void addTocSection(null);
                                                }
                                            }}
                                            style={{ flex: 1, minWidth: 0 }}
                                        />
                                        <Button disabled={busy || !newSecTitle.trim()} title="新增顶层章节" onClick={() => void addTocSection(null)}>
                                            <FolderPlus size={14} />
                                        </Button>
                                    </div>
                                )}
                            </aside>
                            <div
                                className={`prd-toc-splitter ${resizingToc ? 'active' : ''}`}
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="调整目录栏宽度"
                                aria-valuemin={TOC_MIN_WIDTH}
                                aria-valuemax={TOC_MAX_WIDTH}
                                aria-valuenow={tocWidth}
                                title="拖拽调整目录栏宽度"
                                data-testid="prd-toc-splitter"
                                onMouseDown={startResizeToc}
                            />
                        </>
                    )}

                    <div className="prd-card prd-editor-canvas prd-thin-scroll">
                        {!focusMode && tocCollapsed && (
                            <div style={{ marginBottom: 8 }}>
                                <Button type="button" onClick={() => setTocCollapsed(false)}>
                                    <PanelLeftOpen size={14} />展开目录
                                </Button>
                            </div>
                        )}

                        {!activeToc ? (
                            <Empty title="请在左侧选择章节或需求条目">选中预设章节可编写项目概述/架构正文，选中需求条目可编辑三节结构与项目定制内容。</Empty>
                        ) : activeToc.node_kind === 'section' ? (
                            <div className="prd-doc-sheet">
                                <div className="prd-doc-sticky-top">
                                    <div className="prd-doc-header">
                                        <input
                                            className="prd-doc-title-input"
                                            aria-label="章节标题"
                                            value={secTitle}
                                            onChange={(e) => setSecTitle(e.target.value)}
                                            disabled={!data.can_edit}
                                            placeholder="输入章节标题"
                                        />
                                        <div className="prd-compact-bar">
                                            <Badge tone="neutral">自由章节</Badge>
                                            <div className="prd-inline-actions" style={{ marginLeft: 'auto' }}>
                                                <Button
                                                    type="button"
                                                    onClick={() => setFocusMode((v) => !v)}
                                                    title={focusMode ? '退出专注模式 (Esc)' : '进入全屏专注模式'}
                                                >
                                                    {focusMode ? <><Minimize2 size={14} />退出专注</> : <><Maximize2 size={14} />全屏专注</>}
                                                </Button>
                                                {data.can_edit && (
                                                    <Button kind="primary" disabled={busy} onClick={() => void saveFreeSection()}>
                                                        <Save size={14} />保存章节
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {data.can_edit && (
                                        <PrdSharedToolbar
                                            editor={activeEditor}
                                            uploadScope={{ kind: 'project', id: projectId }}
                                            activeSectionLabel={activeSectionLabel || '章节正文'}
                                            disabled={!data.can_edit}
                                        />
                                    )}
                                </div>

                                <div className="prd-doc-flow">
                                    <section className="prd-doc-section">
                                        <h4 className="prd-doc-section-title">章节正文</h4>
                                        <PrdRichEditor
                                            key={`sec-${activeToc.id}`}
                                            identity={`sec-${activeToc.id}`}
                                            value={secContent}
                                            onChange={setSecContent}
                                            editable={data.can_edit}
                                            uploadScope={{ kind: 'project', id: projectId }}
                                            label="章节正文"
                                            hideToolbar
                                            autoGrow
                                            onFocusEditor={(ed) => {
                                                setActiveEditor(ed);
                                                setActiveSectionLabel('章节正文');
                                            }}
                                        />
                                    </section>
                                </div>
                            </div>
                        ) : itemDetail ? (
                            <div className="prd-doc-sheet">
                                <div className="prd-doc-sticky-top">
                                    <div className="prd-doc-header">
                                        <input
                                            className="prd-doc-title-input"
                                            aria-label="子功能名称"
                                            value={edTitle}
                                            onChange={(e) => setEdTitle(e.target.value)}
                                            disabled={!data.can_edit}
                                            placeholder="输入子功能名称"
                                        />
                                        <div className="prd-compact-bar">
                                            <select
                                                aria-label="实现状态"
                                                value={edImpl}
                                                onChange={(e) => setEdImpl(e.target.value as ImplementationStatus)}
                                                disabled={!data.can_edit}
                                            >
                                                <option value="implemented">已实现</option>
                                                <option value="pending_confirmation">待确认</option>
                                                <option value="not_developed">未开发</option>
                                            </select>

                                            <button
                                                type="button"
                                                className={`prd-status-pill ${pendingCount > 0 ? 'amber' : ''}`}
                                                onClick={() => setShowPendingEditor((v) => !v)}
                                            >
                                                <ListChecks size={13} />
                                                待确认事项 ({pendingCount})
                                            </button>

                                            <button
                                                type="button"
                                                className={`prd-status-pill ${itemDetail.upgrade_diff ? 'info' : ''}`}
                                                onClick={() => setShowSourceDrawer(true)}
                                                data-testid="prd-source-drawer-trigger"
                                            >
                                                <GitCompare size={13} />
                                                {sourceBadgeText}
                                            </button>

                                            <span className="muted" style={{ fontSize: 12 }}>修订 #{itemDetail.item.revision}</span>

                                            <div className="prd-inline-actions" style={{ marginLeft: 'auto' }}>
                                                {data.can_edit && (
                                                    <Button type="button" disabled={busy} onClick={() => setShowAiComplete(true)}>
                                                        <Sparkles size={14} />AI 补写
                                                    </Button>
                                                )}
                                                <Button
                                                    type="button"
                                                    onClick={() => setFocusMode((v) => !v)}
                                                    title={focusMode ? '退出专注模式 (Esc)' : '进入全屏专注模式'}
                                                >
                                                    {focusMode ? <><Minimize2 size={14} />退出专注</> : <><Maximize2 size={14} />全屏专注</>}
                                                </Button>
                                                {data.can_edit && (
                                                    <Button kind="primary" disabled={busy} onClick={() => void saveRequirementItem()}>
                                                        <Save size={14} />保存修改
                                                    </Button>
                                                )}
                                            </div>
                                        </div>

                                        {showPendingEditor && (
                                            <div className="prd-pending-expand">
                                                <Field label="待确认事项（每行一条，正式交付前须清空）">
                                                    <textarea
                                                        rows={3}
                                                        value={edPending}
                                                        onChange={(e) => setEdPending(e.target.value)}
                                                        disabled={!data.can_edit}
                                                        placeholder="每行输入一条待确认问题…"
                                                    />
                                                </Field>
                                            </div>
                                        )}
                                    </div>

                                    {conflictMsg && <ErrorBox error={conflictMsg} onClose={() => setConflictMsg('')} />}

                                    {data.can_edit && (
                                        <PrdSharedToolbar
                                            editor={activeEditor}
                                            uploadScope={{ kind: 'project', id: projectId }}
                                            activeSectionLabel={activeSectionLabel}
                                            disabled={!data.can_edit}
                                        />
                                    )}
                                </div>

                                <div className="prd-doc-flow" data-testid="prd-unified-doc-flow">
                                    <section className="prd-doc-section">
                                        <h4 className="prd-doc-section-title">一、前提条件（无请明确填写「无」）</h4>
                                        <PrdRichEditor
                                            identity={`item-${itemDetail.item.id}-pre`}
                                            value={edPre}
                                            onChange={setEdPre}
                                            editable={data.can_edit}
                                            uploadScope={{ kind: 'project', id: projectId }}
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
                                            identity={`item-${itemDetail.item.id}-desc`}
                                            value={edDesc}
                                            onChange={setEdDesc}
                                            editable={data.can_edit}
                                            uploadScope={{ kind: 'project', id: projectId }}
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
                                        <h4 className="prd-doc-section-title">三、约束及异常管理（无请明确填写「无」）</h4>
                                        <PrdRichEditor
                                            key={`item-${itemDetail.item.id}-cons`}
                                            identity={`item-${itemDetail.item.id}-cons`}
                                            value={edCons}
                                            onChange={setEdCons}
                                            editable={data.can_edit}
                                            uploadScope={{ kind: 'project', id: projectId }}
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
                        ) : (
                            <Busy />
                        )}
                    </div>
                </div>
            )}

            {showSourceDrawer && (
                <div
                    className="prd-ai-drawer-backdrop"
                    data-testid="prd-source-drawer"
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) setShowSourceDrawer(false);
                    }}
                >
                    <section className="prd-ai-drawer prd-source-drawer" role="dialog" aria-modal="true" aria-label="来源、版本与差异">
                        <header className="prd-ai-drawer-header">
                            <h2><GitCompare size={16} /> 来源、版本与差异</h2>
                            <button type="button" aria-label="关闭来源抽屉" onClick={() => setShowSourceDrawer(false)}>
                                <X size={18} />
                            </button>
                        </header>
                        <div className="prd-ai-drawer-body">
                            {!itemDetail ? (
                                <p className="muted" style={{ fontSize: 13 }}>选择一条项目需求后，可在此查看标准来源、项目定制差异，并按需升级至标准库新版。</p>
                            ) : (
                                <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 12 }}>
                                    <div>
                                        <b>采用版本：</b>
                                        {itemDetail.item.source_version_no
                                            ? `标准库 ${itemDetail.item.source_req_code} v${itemDetail.item.source_version_no}`
                                            : '项目专属（无标准版本）'}
                                    </div>
                                    {itemDetail.pinned_standard?.source_filename && (
                                        <div className="muted">
                                            原始文档：{itemDetail.pinned_standard.source_filename} ({itemDetail.pinned_standard.source_path})
                                        </div>
                                    )}
                                    <div>
                                        <b>已定制字段：</b>
                                        {itemDetail.item.customized_fields.length ? itemDetail.item.customized_fields.join('、') : '与标准版一致'}
                                    </div>

                                    {itemDetail.upgrade_diff && (
                                        <div style={{ border: '1px solid #93c5fd', background: '#eff6ff', borderRadius: 8, padding: 12 }}>
                                            <b><ArrowUpCircle size={14} /> 发现标准库新版本 v{itemDetail.upgrade_diff.to_version_no}</b>
                                            <p className="muted" style={{ margin: '4px 0 8px 0', fontSize: 12 }}>确认各字段合并策略后升级：</p>
                                            {Object.entries(itemDetail.upgrade_diff.fields).map(([field, info]) => (
                                                <div key={field} style={{ marginBottom: 8 }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                        <span>{field} {info.customized_in_project && <Badge tone="neutral">已定制</Badge>}</span>
                                                        <select
                                                            value={upgradeChoices[field] || 'take_standard'}
                                                            onChange={(e) => setUpgradeChoices((p) => ({ ...p, [field]: e.target.value as 'keep_project' | 'take_standard' }))}
                                                            disabled={!data.can_edit}
                                                        >
                                                            <option value="take_standard">采用标准新版</option>
                                                            <option value="keep_project">保留项目定制</option>
                                                        </select>
                                                    </div>
                                                    {info.differs_from_latest && (
                                                        <div className="prd-diff-box">标准新版：{info.latest_text.slice(0, 140)}</div>
                                                    )}
                                                </div>
                                            ))}
                                            {data.can_edit && (
                                                <Button kind="primary" disabled={busy} onClick={() => void applyUpgrade()}>应用标准版本升级</Button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </section>
                </div>
            )}

            {showAdopt && (
                <Modal title="跨产品线选配标准需求" onClose={() => !busy && setShowAdopt(false)}>
                    <PrdRequirementTreeSelect
                        requirements={stdReqs}
                        productLines={stdLines}
                        selectedIds={pickedReqIds}
                        onChange={(next) => {
                            setPickedReqIds(next);
                            setAdoptPreview(null);
                        }}
                        versionOverrides={pickedVersionOverrides}
                        onVersionOverridesChange={(next) => {
                            setPickedVersionOverrides(next);
                            setAdoptPreview(null);
                        }}
                        disabled={busy}
                    />
                    <div className="prd-inline-actions" style={{ margin: '10px 0' }}>
                        <Button type="button" disabled={busy || !pickedReqIds.length} onClick={() => void runAdoptPreview()}>
                            预览纳入范围 ({pickedReqIds.length})
                        </Button>
                    </div>
                    {adoptPreview && (
                        <div className="prd-diff-box">
                            <div><b>拟纳入 ({adoptPreview.to_adopt.length})：</b>{adoptPreview.to_adopt.map((x) => `${x.title}(v${x.version_no})`).join('、') || '无'}</div>
                            {!!adoptPreview.duplicates.length && <div><b>自动去重 ({adoptPreview.duplicates.length})：</b>{adoptPreview.duplicates.map((x) => x.title).join('、')}</div>}
                            {!!adoptPreview.suggested_dependencies.length && (
                                <div style={{ marginTop: 6 }}>
                                    <b>建议一并纳入的依赖项（请勾选确认）：</b>
                                    {adoptPreview.suggested_dependencies.map((d) => (
                                        <label key={d.requirement_id} style={{ display: 'block' }}>
                                            <input
                                                type="checkbox"
                                                checked={confirmedDeps.includes(d.requirement_id)}
                                                onChange={(e) => setConfirmedDeps((p) => (e.target.checked ? [...p, d.requirement_id] : p.filter((x) => x !== d.requirement_id)))}
                                            />{' '}
                                            {d.req_code} · {d.title} ({d.product_line_name} v{d.version_no})
                                        </label>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    <div className="form-footer" style={{ marginTop: 12 }}>
                        <Button type="button" onClick={() => setShowAdopt(false)}>取消</Button>
                        <Button kind="primary" disabled={busy || !pickedReqIds.length} onClick={() => void commitAdopt()}>确认纳入项目</Button>
                    </div>
                </Modal>
            )}

            {childModalParent && (
                <Modal
                    title={`在「${childModalParent.title}」下新增子节点`}
                    closeDisabled={busy}
                    onClose={() => !busy && setChildModalParent(null)}
                >
                    <div className="segmented" role="tablist" aria-label="子节点类型" style={{ marginBottom: 16 }}>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={childModalKind === 'section'}
                            className={childModalKind === 'section' ? 'active' : ''}
                            onClick={() => setChildModalKind('section')}
                        >
                            <FolderPlus size={14} />自由章节
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={childModalKind === 'requirement'}
                            className={childModalKind === 'requirement' ? 'active' : ''}
                            onClick={() => setChildModalKind('requirement')}
                        >
                            <FilePlus2 size={14} />需求条目
                        </button>
                    </div>
                    <form onSubmit={(e) => void submitAddChildModal(e)}>
                        {childModalKind === 'section' ? (
                            <Field label="子章节标题">
                                <input
                                    autoFocus
                                    required
                                    aria-label="子章节标题"
                                    placeholder="输入子章节标题…"
                                    value={childSecTitle}
                                    onChange={(e) => setChildSecTitle(e.target.value)}
                                    disabled={busy}
                                />
                            </Field>
                        ) : (
                            <>
                                <Field label="子功能名称">
                                    <input
                                        autoFocus
                                        required
                                        aria-label="子功能名称"
                                        placeholder="如：客户专属审批单导出"
                                        value={childReqTitle}
                                        onChange={(e) => setChildReqTitle(e.target.value)}
                                        disabled={busy}
                                    />
                                </Field>
                                <Field label="实现状态">
                                    <select
                                        aria-label="实现状态"
                                        value={childReqImpl}
                                        onChange={(e) => setChildReqImpl(e.target.value as ImplementationStatus)}
                                        disabled={busy}
                                    >
                                        <option value="implemented">已实现</option>
                                        <option value="pending_confirmation">待确认</option>
                                        <option value="not_developed">未开发</option>
                                    </select>
                                </Field>
                            </>
                        )}
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setChildModalParent(null)}>取消</Button>
                            <Button
                                type="submit"
                                kind="primary"
                                disabled={
                                    busy ||
                                    (childModalKind === 'section' ? !childSecTitle.trim() : !childReqTitle.trim())
                                }
                            >
                                确定
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showCustom && (
                <Modal title="新增项目专属需求" onClose={() => !busy && setShowCustom(false)}>
                    <form onSubmit={createCustomItem}>
                        <Field label="子功能名称"><input required value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} placeholder="如：客户专属审批单导出" /></Field>
                        <Field label="实现状态">
                            <select value={customImpl} onChange={(e) => setCustomImpl(e.target.value as ImplementationStatus)}>
                                <option value="implemented">已实现</option>
                                <option value="pending_confirmation">待确认</option>
                                <option value="not_developed">未开发</option>
                            </select>
                        </Field>
                        <div className="form-footer">
                            <Button type="button" onClick={() => setShowCustom(false)}>取消</Button>
                            <Button type="submit" kind="primary" disabled={busy}>创建并编辑</Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showBatchReplace && (
                <Modal
                    title="跨需求批量替换"
                    closeDisabled={busy}
                    onClose={() => !busy && setShowBatchReplace(false)}
                >
                    <div className="prd-batch-replace-modal" data-testid="prd-batch-replace-modal">
                        <p className="muted" style={{ marginTop: 0, marginBottom: 12 }}>
                            仅安全替换各项目需求三节正文（前提条件、需求说明、约束及异常管理）中的纯文本内容，不会改动图片地址或表格结构。
                        </p>
                        <ErrorBox error={replaceError} onClose={() => setReplaceError('')} />
                        <div className="form-columns">
                            <Field label="查找内容">
                                <input
                                    autoFocus
                                    aria-label="查找内容"
                                    placeholder="输入要查找的词句…"
                                    value={replaceFind}
                                    disabled={busy}
                                    onChange={(e) => {
                                        setReplaceFind(e.target.value);
                                        setReplacePreview(null);
                                        setReplaceSelectedIds([]);
                                    }}
                                />
                            </Field>
                            <Field label="替换为">
                                <input
                                    aria-label="替换为"
                                    placeholder="留空则删除匹配内容"
                                    value={replaceWith}
                                    disabled={busy}
                                    onChange={(e) => {
                                        setReplaceWith(e.target.value);
                                        setReplacePreview(null);
                                        setReplaceSelectedIds([]);
                                    }}
                                />
                            </Field>
                        </div>
                        <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                            <label className="check-line">
                                <input
                                    type="checkbox"
                                    checked={replaceCaseSensitive}
                                    disabled={busy}
                                    onChange={(e) => {
                                        setReplaceCaseSensitive(e.target.checked);
                                        setReplacePreview(null);
                                        setReplaceSelectedIds([]);
                                    }}
                                />
                                区分大小写
                            </label>
                            <Button
                                type="button"
                                disabled={busy || !replaceFind}
                                onClick={() => void previewBatchReplace()}
                            >
                                预览替换
                            </Button>
                        </div>

                        {replacePreview && (
                            <div className="prd-replace-preview" data-testid="prd-replace-preview">
                                <div className="prd-replace-summary">
                                    <span>
                                        共命中 <b>{replacePreview.total_matches}</b> 处，涉及 <b>{replacePreview.matched_items.length}</b> 条需求
                                    </span>
                                    {replacePreview.matched_items.length > 0 && (
                                        <label className="check-line">
                                            <input
                                                type="checkbox"
                                                checked={replaceSelectedIds.length === replacePreview.matched_items.length}
                                                onChange={(e) =>
                                                    setReplaceSelectedIds(
                                                        e.target.checked
                                                            ? replacePreview.matched_items.map((m) => m.item_id)
                                                            : [],
                                                    )
                                                }
                                            />
                                            全选 ({replaceSelectedIds.length}/{replacePreview.matched_items.length})
                                        </label>
                                    )}
                                </div>
                                {!replacePreview.matched_items.length ? (
                                    <p className="muted" style={{ margin: '10px 0' }}>未在项目需求正文中找到匹配内容。</p>
                                ) : (
                                    <div className="prd-replace-list prd-thin-scroll">
                                        {replacePreview.matched_items.map((m) => (
                                            <div key={m.item_id} className="prd-replace-item" data-testid={`replace-item-${m.item_id}`}>
                                                <label className="prd-replace-item-head">
                                                    <input
                                                        type="checkbox"
                                                        checked={replaceSelectedIds.includes(m.item_id)}
                                                        aria-label={`选择替换 ${m.title}`}
                                                        onChange={(e) =>
                                                            setReplaceSelectedIds((prev) =>
                                                                e.target.checked
                                                                    ? [...prev, m.item_id]
                                                                    : prev.filter((id) => id !== m.item_id),
                                                            )
                                                        }
                                                    />
                                                    <b>{m.title}</b>
                                                    <Badge tone="neutral">命中 {m.match_count} 处</Badge>
                                                </label>
                                                {!!m.samples?.length && (
                                                    <div className="prd-replace-samples">
                                                        {m.samples.map((s, idx) => (
                                                            <div key={idx} className="prd-replace-sample">
                                                                <span className="prd-replace-section-tag">
                                                                    {AI_SECTION_LABELS[s.section as keyof typeof AI_SECTION_LABELS] || s.section}
                                                                </span>
                                                                <div className="prd-replace-before">前：{s.before}</div>
                                                                <div className="prd-replace-after">后：{s.after}</div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setShowBatchReplace(false)}>取消</Button>
                            <Button
                                type="button"
                                kind="primary"
                                disabled={busy || !replacePreview || !replaceSelectedIds.length}
                                onClick={() => void applyBatchReplace()}
                            >
                                应用替换{replaceSelectedIds.length ? ` (${replaceSelectedIds.length} 条)` : ''}
                            </Button>
                        </div>
                    </div>
                </Modal>
            )}

            {showAiComplete && data.can_edit && itemDetail && (
                <PrdAiCompleteDrawer
                    api={api}
                    scopeKind="project_item"
                    scopeId={itemDetail.item.id}
                    projectId={projectId}
                    targetTitle={edTitle || itemDetail.item.title}
                    draftOverrides={{
                        title: edTitle,
                        preconditions: edPre,
                        description: edDesc,
                        constraints: edCons,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        if (payload.sections.preconditions) setEdPre(payload.sections.preconditions);
                        if (payload.sections.description) setEdDesc(payload.sections.description);
                        if (payload.sections.constraints) setEdCons(payload.sections.constraints);
                        if (payload.pendingItems.length) {
                            setEdPending((prev) => mergePendingLines(prev, payload.pendingItems));
                        }
                        setNotice('已将 AI 补写建议写入编辑区，请核对后点击「保存修改」提交。');
                    }}
                />
            )}
        </div>
    );
}
