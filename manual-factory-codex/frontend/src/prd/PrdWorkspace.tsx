import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Editor } from '@tiptap/react';
import {
    AlertTriangle,
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    ArrowUpCircle,
    BookOpen,
    CheckSquare,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Columns2,
    Eye,
    FilePlus2,
    FolderInput,
    FolderPlus,
    GitCompare,
    GripVertical,
    ListChecks,
    Maximize2,
    Minimize2,
    MoreHorizontal,
    PanelLeftClose,
    Plus,
    RefreshCw,
    Replace,
    Save,
    Search,
    Settings,
    ShieldCheck,
    Sparkles,
    Trash2,
    Wrench,
    X,
} from 'lucide-react';
import { Api, type ApiError } from '../api';
import { registerUnsavedGuard } from '../unsavedGuard';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, Toast, useDialog } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdDeliveryPanel from './PrdDeliveryPanel';
import PrdDocumentEditor, { type PrdDocumentSection } from './PrdDocumentEditor';
import PrdEditorShell, { type PrdShellView } from './PrdEditorShell';
import { usePrdAuthoringLayout } from './PrdLayoutContext';
import PrdRequirementTreeSelect from './PrdRequirementTreeSelect';
import PrdRichEditor from './PrdRichEditor';
import PrdSharedToolbar from './PrdSharedToolbar';
import PrdTocNormalizeModal from './PrdTocNormalizeModal';
import { hasSubstantiveRichContent } from './richDoc';
import {
    normalizeRichDoc,
    useCtrlSaveShortcut,
    usePrdEditorSession,
} from './usePrdEditorSession';
import {
    applyOptimisticTocMove,
    computeDropTarget,
    isTocDescendant,
    listValidParentSections,
    type TocDropTarget,
    type TocMovePayload,
} from './tocDragDrop';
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

type TocTriState = 'checked' | 'unchecked' | 'indeterminate';

type TocDragVisualState = {
    draggedId: string;
    draggedTitle: string;
    pointerX: number;
    pointerY: number;
    dropTarget: TocDropTarget | null;
    invalidHover: boolean;
};

type PendingTocDrag = {
    nodeId: string;
    nodeTitle: string;
    pointerId: number;
    startX: number;
    startY: number;
    activated: boolean;
};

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

function isItemPending(item?: PrdProjectItem): boolean {
    return Boolean(item && ((item.pending_items?.length || 0) > 0 || item.implementation_status === 'pending_confirmation'));
}

function isItemUpgrade(item?: PrdProjectItem): boolean {
    return Boolean(item && item.upgrade_available);
}

type FlatTocEntry = {
    node: PrdTocNode;
    depth: number;
    siblings: PrdTocNode[];
    siblingIndex: number;
    hasChildren: boolean;
    hasAnyChildren: boolean;
    isCollapsed: boolean;
    triState: TocTriState;
    item?: PrdProjectItem;
    fullPath: string;
    parentPath: string;
};

type PrdTocRowProps = {
    node: PrdTocNode;
    depth: number;
    siblings: PrdTocNode[];
    siblingIndex: number;
    hasChildren: boolean;
    hasAnyChildren: boolean;
    isCollapsed: boolean;
    triState: TocTriState;
    fullPath: string;
    parentPath: string;
    isMatch: boolean;
    isActive: boolean;
    isMenuOpen: boolean;
    itemHasPending: boolean;
    itemHasUpgrade: boolean;
    canEdit: boolean;
    canDragRow: boolean;
    isFilteringToc: boolean;
    isDraggingRow: boolean;
    activeDropZone: TocDropTarget['zone'] | null;
    busy: boolean;
    tocMoveInFlight: boolean;
    onSelect: (nodeId: string) => void;
    onDragPointerDown: (e: ReactPointerEvent<HTMLElement>, node: PrdTocNode, filteringActive: boolean) => void;
    onToggleCollapse: (nodeId: string) => void;
    onToggleEnabled: (node: PrdTocNode, triState: TocTriState) => void;
    onOpenAddChild: (node: PrdTocNode) => void;
    onToggleMenu: (nodeId: string) => void;
    onMoveSibling: (node: PrdTocNode, siblings: PrdTocNode[], delta: -1 | 1) => void;
    onOpenMoveTo: (node: PrdTocNode) => void;
    onRequestUnwrap: (nodeId: string) => void;
    onRequestDelete: (node: PrdTocNode, hasAnyChildren: boolean) => void;
};

const PrdTocRow = memo(function PrdTocRow({
    node,
    depth,
    siblings,
    siblingIndex,
    hasChildren,
    hasAnyChildren,
    isCollapsed,
    triState,
    fullPath,
    parentPath,
    isMatch,
    isActive,
    isMenuOpen,
    itemHasPending,
    itemHasUpgrade,
    canEdit,
    canDragRow,
    isFilteringToc,
    isDraggingRow,
    activeDropZone,
    busy,
    tocMoveInFlight,
    onSelect,
    onDragPointerDown,
    onToggleCollapse,
    onToggleEnabled,
    onOpenAddChild,
    onToggleMenu,
    onMoveSibling,
    onOpenMoveTo,
    onRequestUnwrap,
    onRequestDelete,
}: PrdTocRowProps) {
    const clampedDepth = Math.min(depth, 6);
    const isDropInside = activeDropZone === 'inside';

    return (
        <div className="prd-toc-row-wrap">
            {(activeDropZone === 'before' || activeDropZone === 'after') && (
                <div
                    className={`prd-toc-drop-line is-${activeDropZone}`}
                    style={{ left: 6 + clampedDepth * 12 }}
                    data-testid={`toc-drop-line-${node.id}-${activeDropZone}`}
                    aria-hidden="true"
                />
            )}
            <div
                className={`prd-toc-item ${isActive ? 'active' : ''} ${!node.enabled ? 'disabled' : ''} ${isMenuOpen ? 'menu-open' : ''} ${isDraggingRow ? 'prd-toc-item-dragging' : ''} ${isDropInside ? 'prd-toc-item-drop-inside' : ''}`}
                style={{ paddingLeft: 6 + clampedDepth * 12 }}
                onClick={() => onSelect(node.id)}
                data-testid={`toc-node-${node.id}`}
                data-toc-node-id={node.id}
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
                {canDragRow && (
                    <button
                        type="button"
                        className="prd-toc-drag-handle"
                        data-testid={`toc-drag-handle-${node.id}`}
                        title="拖拽调整顺序或层级"
                        aria-label={`拖拽调整 ${node.title}`}
                        onPointerDown={(e) => onDragPointerDown(e, node, isFilteringToc)}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <GripVertical size={12} />
                    </button>
                )}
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
                            onToggleCollapse(node.id);
                        }}
                    >
                        {isCollapsed ? '▸' : '▾'}
                    </button>
                ) : (
                    <span className="prd-toc-caret-placeholder" aria-hidden="true" />
                )}
                {canEdit && (
                    <TocCheckbox
                        state={triState}
                        ariaLabel={`是否纳入 Word 导出 ${node.title}`}
                        onChange={() => onToggleEnabled(node, triState)}
                    />
                )}
                <div className="prd-toc-label">
                    <button
                        type="button"
                        className="prd-toc-title prd-toc-title-clamp"
                        title={fullPath}
                        aria-label={fullPath}
                        onClick={(event) => {
                            event.stopPropagation();
                            onSelect(node.id);
                        }}
                    >
                        {node.title}
                    </button>
                    {isMatch && parentPath && (
                        <small className="prd-toc-parent-path">{parentPath}</small>
                    )}
                </div>
                {isDropInside && (
                    <span
                        className="prd-toc-drop-inside-badge"
                        data-testid={`toc-drop-inside-badge-${node.id}`}
                    >
                        移入子级
                    </span>
                )}
                {(itemHasPending || itemHasUpgrade) && (
                    <span className="prd-toc-status-dots" aria-hidden="true">
                        {itemHasPending && <span className="prd-toc-dot amber" title="含待确认" />}
                        {itemHasUpgrade && <span className="prd-toc-dot info" title="有新版可升级" />}
                    </span>
                )}
                {canEdit && (
                    <span className="prd-toc-actions" onClick={(e) => e.stopPropagation()}>
                        {node.node_kind === 'section' && (
                            <button
                                type="button"
                                className="prd-toc-action-btn prd-toc-add-child"
                                title="新增子节点（章节或需求）"
                                aria-label={`在 ${node.title} 下新增子章节`}
                                disabled={busy}
                                onClick={() => onOpenAddChild(node)}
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
                                onClick={() => onToggleMenu(node.id)}
                            >
                                <MoreHorizontal size={13} />
                            </button>
                            {isMenuOpen && (
                                <div
                                    className="prd-toc-more-menu"
                                    role="menu"
                                    data-testid={`toc-more-menu-${node.id}`}
                                >
                                    <button
                                        type="button"
                                        role="menuitem"
                                        aria-label={`上移 ${node.title}`}
                                        disabled={busy || siblingIndex === 0}
                                        onClick={() => onMoveSibling(node, siblings, -1)}
                                    >
                                        <ArrowUp size={12} />上移
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        aria-label={`下移 ${node.title}`}
                                        disabled={busy || tocMoveInFlight || siblingIndex === siblings.length - 1}
                                        onClick={() => onMoveSibling(node, siblings, 1)}
                                    >
                                        <ArrowDown size={12} />下移
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        aria-label={`移动到 ${node.title}`}
                                        disabled={busy || tocMoveInFlight}
                                        onClick={() => onOpenMoveTo(node)}
                                    >
                                        <FolderInput size={12} />移动到…
                                    </button>
                                    {node.node_kind === 'section' && (
                                        <button
                                            type="button"
                                            role="menuitem"
                                            disabled={busy}
                                            onClick={() => onOpenAddChild(node)}
                                        >
                                            <Plus size={12} />新增子节点
                                        </button>
                                    )}
                                    {node.node_kind === 'section' && !node.preset_key && hasAnyChildren && (
                                        <button
                                            type="button"
                                            role="menuitem"
                                            data-testid={`toc-unwrap-btn-${node.id}`}
                                            disabled={busy || tocMoveInFlight}
                                            onClick={() => onRequestUnwrap(node.id)}
                                        >
                                            <ArrowUpCircle size={12} />移除本层（上提下级）
                                        </button>
                                    )}
                                    {!node.preset_key && (
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className="danger"
                                            aria-label={`移除 ${node.title}`}
                                            disabled={busy || tocMoveInFlight}
                                            onClick={() => onRequestDelete(node, hasAnyChildren)}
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
});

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
    project_revision?: number;
    plan_digest?: string;
    planned_nodes?: Array<{
        temp_id: string;
        parent_id: string | null;
        title: string;
        node_kind: 'section' | 'requirement';
        depth: number;
        action: 'reuse' | 'create';
        requirement_id?: string | null;
        source_path?: string[];
    }>;
    depth_warnings?: Array<{ path: string[]; depth: number; overflow?: number; excess_levels?: number; title?: string }>;
    scope_expansions?: Array<{ toc_node_id?: string; node_id?: string; title: string }>;
    section_conflicts?: Array<{ choice_id: string; title: string; node_ids: string[] }>;
    max_depth?: number;
};

function getTocPath(nodeId: string | null, nodes: Map<string, PrdTocNode>): PrdTocNode[] {
    const path: PrdTocNode[] = [];
    const seen = new Set<string>();
    let id = nodeId;
    while (id && !seen.has(id)) {
        const node = nodes.get(id);
        if (!node) break;
        path.push(node);
        seen.add(id);
        id = node.parent_id;
    }
    return path.reverse();
}

function TocBreadcrumb({ path, onSelect }: { path: PrdTocNode[]; onSelect: (id: string) => void }) {
    if (!path.length) return null;

    const links = path.map((node) => (
        <li key={node.id}>
            <button type="button" onClick={() => onSelect(node.id)}>{node.title}</button>
        </li>
    ));

    return (
        <nav className="prd-toc-breadcrumb" aria-label="当前条目的父级路径">
            <ol className={path.length > 4 ? 'prd-breadcrumb-inline is-deep' : 'prd-breadcrumb-inline'}>
                {links}
            </ol>
            {path.length > 2 && (
                <div className={path.length > 4 ? 'prd-breadcrumb-compact is-deep' : 'prd-breadcrumb-compact'}>
                    <button type="button" onClick={() => onSelect(path[0].id)}>{path[0].title}</button>
                    <span aria-hidden="true">/</span>
                    <details>
                        <summary aria-label="展开完整父级路径">…</summary>
                        <ol>{links}</ol>
                    </details>
                    <span aria-hidden="true">/</span>
                    <button type="button" onClick={() => onSelect(path[path.length - 1].id)}>{path[path.length - 1].title}</button>
                </div>
            )}
        </nav>
    );
}

function AdoptPlan({ preview, toc }: { preview: AdoptPreview; toc: Map<string, PrdTocNode> }) {
    const planned = new Map(preview.planned_nodes?.map((node) => [node.temp_id, node]));
    function placement(node: NonNullable<AdoptPreview['planned_nodes']>[number]) {
        const path = [node.title];
        const seen = new Set([node.temp_id]);
        let parentId = node.parent_id;
        while (parentId && !seen.has(parentId)) {
            const parent = planned.get(parentId);
            if (!parent) break;
            seen.add(parentId);
            path.unshift(parent.title);
            parentId = parent.parent_id;
        }
        return [...getTocPath(parentId, toc).map((parent) => parent.title), ...path].join(' / ');
    }

    return (
        <>
            {!!preview.planned_nodes?.length && (
                <div>
                    <b>最终目录落点</b>
                    <ul>
                        {preview.planned_nodes.map((node) => (
                            <li key={node.temp_id}>{placement(node)} · {node.action === 'reuse' ? '复用' : '新增'}</li>
                        ))}
                    </ul>
                </div>
            )}
            {!!preview.depth_warnings?.length && (
                <div className="prd-path-error" role="alert">
                    <b>目录超过 8 级</b>
                    <ul>{preview.depth_warnings.map((warning, index) => (
                        <li key={index}>{warning.path.join(' / ') || warning.title} · 第 {warning.depth} 级，超出 {warning.overflow ?? warning.excess_levels ?? warning.depth - 8} 级</li>
                    ))}</ul>
                </div>
            )}
            {!!preview.scope_expansions?.length && (
                <div>
                    <b>确认纳入时将自动启用以下祖先章节</b>
                    <ul>{preview.scope_expansions.map((node) => {
                        const id = node.toc_node_id ?? node.node_id ?? null;
                        return <li key={id ?? node.title}>{getTocPath(id, toc).map((parent) => parent.title).join(' / ') || node.title}</li>;
                    })}</ul>
                </div>
            )}
        </>
    );
}

type ItemDraft = {
    title: string;
    implementation_status: ImplementationStatus;
    pending_text: string;
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
};

type SectionDraft = {
    title: string;
    free_content: RichDoc;
};

const EMPTY_ITEM_DRAFT: ItemDraft = {
    title: '',
    implementation_status: 'implemented',
    pending_text: '',
    preconditions: EMPTY_RICH_DOC,
    description: EMPTY_RICH_DOC,
    constraints: EMPTY_RICH_DOC,
};

const EMPTY_SECTION_DRAFT: SectionDraft = {
    title: '',
    free_content: EMPTY_RICH_DOC,
};

const CUSTOMIZED_FIELD_LABELS: Record<string, string> = {
    title: '子功能名称',
    preconditions: '前提条件',
    description: '需求说明',
    constraints: '约束及异常管理',
    implementation_status: '实现状态',
    pending_items: '待确认事项',
};

function formatFieldLabel(field: string): string {
    return CUSTOMIZED_FIELD_LABELS[field] || AI_SECTION_LABELS[field as keyof typeof AI_SECTION_LABELS] || field;
}

function draftFromItem(item: PrdProjectItem): ItemDraft {
    return {
        title: item.title,
        implementation_status: item.implementation_status,
        pending_text: (item.pending_items || []).join('\n'),
        preconditions: normalizeRichDoc(item.preconditions),
        description: normalizeRichDoc(item.description),
        constraints: normalizeRichDoc(item.constraints),
    };
}

function draftFromSection(node: PrdTocNode): SectionDraft {
    return {
        title: node.title,
        free_content: normalizeRichDoc(node.free_content),
    };
}

export default function PrdWorkspace({
    api,
    projectId,
    onBack,
    embedded = false,
    projectName,
    manualWorkspaceEnabled,
    memberCount,
    onSwitchProjectTab,
}: {
    api: Api;
    projectId: string;
    onBack: () => void;
    embedded?: boolean;
    projectName?: string;
    manualWorkspaceEnabled?: boolean;
    memberCount?: number;
    onSwitchProjectTab?: (tab: 'manual' | 'settings') => void;
}) {
    const dialog = useDialog();
    const [tab, setTab] = useState<'author' | 'delivery'>('author');
    const [data, setData] = useState<PrdWorkspaceData | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const [activeTocId, setActiveTocId] = useState('');
    const [tocRemoval, setTocRemoval] = useState<{ nodeId: string; offerDelete: boolean } | null>(null);
    const [itemDetail, setItemDetail] = useState<ItemDetailResponse | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [returnFromDeliveryIssue, setReturnFromDeliveryIssue] = useState<PrdValidationIssue | null>(null);

    // Shell layout & view states
    const [shellView, setShellView] = useState<PrdShellView>('normal');
    const [wide, setWide] = useState(false);
    const [tocCollapsed, setTocCollapsed] = useState(false);
    const [showPendingModal, setShowPendingModal] = useState(false);
    const [showProjectTabMenu, setShowProjectTabMenu] = useState(false);
    const [showProjectMoreMenu, setShowProjectMoreMenu] = useState(false);
    const [showTocNormalize, setShowTocNormalize] = useState(false);
    const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
    const [activeSectionLabel, setActiveSectionLabel] = useState('');
    const [imageUploading, setImageUploading] = useState(false);
    const [showAiComplete, setShowAiComplete] = useState(false);
    const [latestSectionPreview, setLatestSectionPreview] = useState<PrdTocNode | null>(null);

    // Upgrade field strategies
    const [upgradeChoices, setUpgradeChoices] = useState<Record<string, 'keep_project' | 'take_standard'>>({});

    // Adopt modal state
    const [showAdopt, setShowAdopt] = useState(false);
    const [adoptParentId, setAdoptParentId] = useState('');
    const [adoptMessage, setAdoptMessage] = useState('');
    const [needsAdoptReview, setNeedsAdoptReview] = useState(false);
    const [sectionChoices, setSectionChoices] = useState<Record<string, string>>({});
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

    // Add TOC section & child node modal
    const [collapsedTocIds, setCollapsedTocIds] = useState<Set<string>>(() => new Set());
    const [newSecTitle, setNewSecTitle] = useState('');
    const [childModalParent, setChildModalParent] = useState<PrdTocNode | null>(null);
    const [childModalKind, setChildModalKind] = useState<'section' | 'requirement'>('section');
    const [childSecTitle, setChildSecTitle] = useState('');
    const [childReqTitle, setChildReqTitle] = useState('');
    const [childReqImpl, setChildReqImpl] = useState<ImplementationStatus>('implemented');
    const [openTocMenuId, setOpenTocMenuId] = useState<string | null>(null);

    // TOC search & status filter
    const [tocQuery, setTocQuery] = useState('');
    const [tocStatusFilter, setTocStatusFilter] = useState<'all' | 'pending' | 'upgrade'>('all');

    // TOC drag-and-drop & move-to modal (#47)
    const [tocMoveInFlight, setTocMoveInFlight] = useState(false);
    const [tocMoveError, setTocMoveError] = useState('');
    const [tocDrag, setTocDrag] = useState<TocDragVisualState | null>(null);
    const [moveModalNode, setMoveModalNode] = useState<PrdTocNode | null>(null);
    const [moveTargetParentId, setMoveTargetParentId] = useState('');

    // Cross-requirement batch find & replace modal
    const [showBatchReplace, setShowBatchReplace] = useState(false);
    const [replaceFind, setReplaceFind] = useState('');
    const [replaceWith, setReplaceWith] = useState('');
    const [replaceCaseSensitive, setReplaceCaseSensitive] = useState(false);
    const [replacePreview, setReplacePreview] = useState<PrdReplacementPreviewResponse | null>(null);
    const [replaceSelectedIds, setReplaceSelectedIds] = useState<string[]>([]);
    const [replaceError, setReplaceError] = useState('');

    const detailReqSeqRef = useRef(0);
    const activeTocIdRef = useRef(activeTocId);
    activeTocIdRef.current = activeTocId;
    const sectionUpdatedAtRef = useRef<string>('');
    const dataRef = useRef(data);
    dataRef.current = data;
    const collapsedTocIdsRef = useRef(collapsedTocIds);
    collapsedTocIdsRef.current = collapsedTocIds;
    const tocMoveInFlightRef = useRef(tocMoveInFlight);
    tocMoveInFlightRef.current = tocMoveInFlight;
    const tocListRef = useRef<HTMLDivElement | null>(null);
    const pendingTocDragRef = useRef<PendingTocDrag | null>(null);
    const tocDragRef = useRef<TocDragVisualState | null>(null);
    const tocDragCleanupRef = useRef<(() => void) | null>(null);
    const autoExpandTimerRef = useRef<{ nodeId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
    const edgeScrollRafRef = useRef<number | null>(null);
    const lastPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
    const suppressClickAfterDragRef = useRef(false);

    // Register immersive authoring layout only when workspace is loaded, editable, and in author tab
    const authoringLayoutActive = !loading && Boolean(data?.can_edit) && tab === 'author';
    usePrdAuthoringLayout(authoringLayoutActive, {
        projectId,
        projectName: projectName || data?.project.name,
        hideGlobalChrome: true,
    });

    const activeToc: PrdTocNode | undefined = data?.toc.find((t) => t.id === activeTocId);

    const itemEntityKey =
        activeToc?.node_kind === 'requirement' && activeToc.item_id
            ? `project:${projectId}:item:${activeToc.item_id}`
            : `project:${projectId}:item:none`;

    const sectionEntityKey =
        activeToc?.node_kind === 'section'
            ? `project:${projectId}:section:${activeToc.id}`
            : `project:${projectId}:section:none`;

    const currentEntityKey = activeToc?.node_kind === 'section' ? sectionEntityKey : itemEntityKey;
    const currentEntityKeyRef = useRef(currentEntityKey);
    currentEntityKeyRef.current = currentEntityKey;

    const itemSession = usePrdEditorSession<ItemDraft>({
        entityKey: itemEntityKey,
        initialValue: EMPTY_ITEM_DRAFT,
        initialRevision: 0,
        enableBeforeUnload: tab === 'author' && activeToc?.node_kind === 'requirement',
    });

    const sectionSession = usePrdEditorSession<SectionDraft>({
        entityKey: sectionEntityKey,
        initialValue: EMPTY_SECTION_DRAFT,
        enableBeforeUnload: tab === 'author' && activeToc?.node_kind === 'section',
    });

    const reload = useCallback(async () => {
        try {
            const ws = await api.get<PrdWorkspaceData>(`/prd/projects/${projectId}`);
            setData(ws);
            if (!activeTocIdRef.current && ws.toc.length) {
                setActiveTocId(ws.toc[0].id);
            }
            return ws;
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    }, [api, projectId]);

    const refreshWorkspaceLight = useCallback(async () => {
        try {
            const ws = await api.get<PrdWorkspaceData>(`/prd/projects/${projectId}`);
            setData(ws);
        } catch {
            // Silent light refresh; keep editor state intact
        }
    }, [api, projectId]);

    useEffect(() => {
        setLoading(true);
        setError('');
        void reload();
    }, [reload]);

    // Close popovers on outside click or Escape
    useEffect(() => {
        if (!openTocMenuId && !showProjectTabMenu && !showProjectMoreMenu) return;
        const onDocMouseDown = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (openTocMenuId && !target?.closest?.('.prd-toc-more-wrap')) {
                setOpenTocMenuId(null);
            }
            if (showProjectTabMenu && !target?.closest?.('.prd-bar-dropdown-tabs')) {
                setShowProjectTabMenu(false);
            }
            if (showProjectMoreMenu && !target?.closest?.('.prd-bar-dropdown-more')) {
                setShowProjectMoreMenu(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpenTocMenuId(null);
                setShowProjectTabMenu(false);
                setShowProjectMoreMenu(false);
            }
        };
        document.addEventListener('mousedown', onDocMouseDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onDocMouseDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [openTocMenuId, showProjectTabMenu, showProjectMoreMenu]);

    const loadItemDetail = useCallback(
        async (itemId: string) => {
            const seq = ++detailReqSeqRef.current;
            setDetailLoading(true);
            try {
                const d = await api.get<ItemDetailResponse>(`/prd/projects/${projectId}/items/${itemId}`);
                if (seq !== detailReqSeqRef.current) return;
                setItemDetail(d);
                itemSession.resetBaseline(draftFromItem(d.item), {
                    revision: d.item.revision,
                    clearLastSaved: true,
                });
                const initChoices: Record<string, 'keep_project' | 'take_standard'> = {};
                if (d.upgrade_diff) {
                    for (const [k, f] of Object.entries(d.upgrade_diff.fields)) {
                        initChoices[k] = f.customized_in_project ? 'keep_project' : 'take_standard';
                    }
                }
                setUpgradeChoices(initChoices);
            } catch (e) {
                if (seq !== detailReqSeqRef.current) return;
                setError((e as Error).message);
            } finally {
                if (seq === detailReqSeqRef.current) {
                    setDetailLoading(false);
                }
            }
        },
        [api, projectId, itemSession.resetBaseline],
    );

    useEffect(() => {
        setActiveEditor(null);
        setActiveSectionLabel('');
        setShowPendingModal(false);
        setShowAiComplete(false);
        setLatestSectionPreview(null);
        if (!activeToc) {
            detailReqSeqRef.current += 1;
            sectionUpdatedAtRef.current = '';
            setItemDetail(null);
            setDetailLoading(false);
            return;
        }
        if (activeToc.node_kind === 'section') {
            detailReqSeqRef.current += 1;
            setItemDetail(null);
            setDetailLoading(false);
            sectionUpdatedAtRef.current = activeToc.updated_at || '';
            sectionSession.resetBaseline(draftFromSection(activeToc), { clearLastSaved: true });
            return;
        }
        if (activeToc.item_id) {
            sectionUpdatedAtRef.current = '';
            void loadItemDetail(activeToc.item_id);
        }
    }, [activeToc?.id, activeToc?.item_id, activeToc?.node_kind, projectId]);

    const saveRequirementItem = useCallback(async (): Promise<boolean> => {
        if (!itemDetail || !data?.can_edit) return false;
        setError('');
        const targetItemId = itemDetail.item.id;
        const result = await itemSession.runSave<PrdProjectItem>(async ({ snapshot, revision }) => {
            const res = await api.send<{ item: PrdProjectItem }>(
                `/prd/projects/${projectId}/items/${targetItemId}`,
                'PUT',
                {
                    expected_revision: revision,
                    title: snapshot.title,
                    submodule_path: itemDetail.item.submodule_path ?? null,
                    implementation_status: snapshot.implementation_status,
                    pending_items: snapshot.pending_text
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    preconditions: snapshot.preconditions,
                    description: snapshot.description,
                    constraints: snapshot.constraints,
                },
            );
            return {
                baseline: draftFromItem(res.item),
                revision: res.item.revision,
                result: res.item,
            };
        });

        if (result.ok && result.result) {
            const savedItem = result.result;
            setItemDetail((prev) =>
                prev && prev.item.id === savedItem.id
                    ? { ...prev, item: savedItem }
                    : prev,
            );
            setData((prev) => {
                if (!prev) return prev;
                return {
                    ...prev,
                    items: prev.items.map((it) => (it.id === savedItem.id ? savedItem : it)),
                    toc: prev.toc.map((n) =>
                        n.item_id === savedItem.id ? { ...n, title: savedItem.title } : n,
                    ),
                };
            });
            setNotice('已保存需求修改。');
            // Light background refresh of workspace counts/toc without overwriting form state
            void refreshWorkspaceLight();
            return true;
        }
        return false;
    }, [api, data?.can_edit, itemDetail, itemSession, projectId, refreshWorkspaceLight]);

    const saveFreeSection = useCallback(async (): Promise<boolean> => {
        if (!activeToc || activeToc.node_kind !== 'section' || !data?.can_edit) return false;
        setError('');
        const targetTocId = activeToc.id;
        const expectedUpdatedAt = sectionUpdatedAtRef.current || activeToc.updated_at || '';
        const result = await sectionSession.runSave<{ node?: PrdTocNode; snapshot: SectionDraft }>(
            async ({ snapshot }) => {
                const payload: {
                    title: string;
                    free_content: RichDoc;
                    expected_updated_at?: string;
                } = {
                    title: snapshot.title,
                    free_content: snapshot.free_content,
                };
                if (expectedUpdatedAt) {
                    payload.expected_updated_at = expectedUpdatedAt;
                }
                const res = await api.send<{ node?: PrdTocNode } | undefined>(
                    `/prd/projects/${projectId}/toc/${targetTocId}`,
                    'PUT',
                    payload,
                );
                const savedNode = res?.node;
                if (savedNode?.updated_at) {
                    sectionUpdatedAtRef.current = savedNode.updated_at;
                }
                return {
                    baseline: savedNode ? draftFromSection(savedNode) : snapshot,
                    result: { node: savedNode, snapshot },
                };
            },
        );
        if (result.ok) {
            const savedNode = result.result?.node;
            const snap = result.result?.snapshot ?? sectionSession.baseline;
            const nextTitle = savedNode?.title ?? snap.title;
            const nextContent = savedNode ? normalizeRichDoc(savedNode.free_content) : snap.free_content;
            const nextUpdatedAt = savedNode?.updated_at ?? sectionUpdatedAtRef.current;
            setLatestSectionPreview(null);
            setData((prev) =>
                prev
                    ? {
                          ...prev,
                          toc: prev.toc.map((n) =>
                              n.id === targetTocId
                                  ? {
                                        ...n,
                                        title: nextTitle,
                                        free_content: nextContent,
                                        ...(nextUpdatedAt ? { updated_at: nextUpdatedAt } : {}),
                                    }
                                  : n,
                          ),
                      }
                    : prev,
            );
            setNotice('章节正文已保存。');
            void refreshWorkspaceLight();
            return true;
        }
        return false;
    }, [activeToc, api, data?.can_edit, projectId, refreshWorkspaceLight, sectionSession]);

    const inspectLatestFreeSection = useCallback(async () => {
        if (!activeToc || activeToc.node_kind !== 'section') return;
        setBusy(true);
        setError('');
        try {
            const ws = await api.get<PrdWorkspaceData>(`/prd/projects/${projectId}`);
            const latestNode = ws.toc.find((n) => n.id === activeToc.id);
            if (!latestNode) {
                setError('未找到该自由章节的最新版本，可能已被移除。');
                return;
            }
            setLatestSectionPreview(latestNode);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }, [activeToc, api, projectId]);

    const reloadLatestFreeSection = useCallback(async () => {
        if (!activeToc || activeToc.node_kind !== 'section') return;
        setBusy(true);
        setError('');
        try {
            const ws = await api.get<PrdWorkspaceData>(`/prd/projects/${projectId}`);
            setData(ws);
            const latestNode = ws.toc.find((n) => n.id === activeToc.id);
            setLatestSectionPreview(null);
            if (!latestNode) {
                setError('该自由章节已在服务端被移除。');
                return;
            }
            sectionUpdatedAtRef.current = latestNode.updated_at || '';
            sectionSession.resetBaseline(draftFromSection(latestNode), { clearLastSaved: true });
            setNotice('已重新加载最新章节内容。');
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }, [activeToc, api, projectId, sectionSession.resetBaseline]);

    const saveCurrentEntity = useCallback(async (): Promise<boolean> => {
        if (activeToc?.node_kind === 'section') {
            return saveFreeSection();
        }
        if (activeToc?.node_kind === 'requirement' && itemDetail) {
            return saveRequirementItem();
        }
        return true;
    }, [activeToc?.node_kind, itemDetail, saveFreeSection, saveRequirementItem]);

    const confirmLeaveCurrent = useCallback(
        async (message?: string): Promise<boolean> => {
            if (activeToc?.node_kind === 'section') {
                return sectionSession.confirmLeaveIfDirty(dialog, saveFreeSection, {
                    message: message || '当前自由章节存在未保存修改，是否保存后再继续？',
                });
            }
            if (activeToc?.node_kind === 'requirement' && itemDetail) {
                return itemSession.confirmLeaveIfDirty(dialog, saveRequirementItem, {
                    message: message || '当前需求条目存在未保存修改，是否保存后再继续？',
                });
            }
            return true;
        },
        [activeToc?.node_kind, dialog, itemDetail, itemSession, saveFreeSection, saveRequirementItem, sectionSession],
    );

    const activeSessionDirty =
        activeToc?.node_kind === 'section'
            ? sectionSession.isDirty
            : activeToc?.node_kind === 'requirement' && Boolean(itemDetail)
              ? itemSession.isDirty
              : false;

    const confirmLeaveCurrentRef = useRef(confirmLeaveCurrent);
    confirmLeaveCurrentRef.current = confirmLeaveCurrent;

    useEffect(() => {
        if (tab !== 'author' || !activeSessionDirty) return;
        return registerUnsavedGuard(`prd-workspace:${projectId}`, () =>
            confirmLeaveCurrentRef.current('当前条目存在未保存修改，是否保存后再离开？'),
        );
    }, [tab, activeSessionDirty, projectId]);

    const anyModalOpen =
        showAdopt ||
        showCustom ||
        Boolean(childModalParent) ||
        Boolean(moveModalNode) ||
        showBatchReplace ||
        showPendingModal ||
        Boolean(latestSectionPreview);

    useCtrlSaveShortcut(
        tab === 'author' &&
            Boolean(data?.can_edit) &&
            (Boolean(itemDetail) || activeToc?.node_kind === 'section') &&
            !anyModalOpen,
        () => {
            void saveCurrentEntity();
        },
    );

    const requestSelectToc = useCallback(async (nodeId: string) => {
        if (suppressClickAfterDragRef.current) return;
        if (nodeId === activeTocIdRef.current) return;
        if (!(await confirmLeaveCurrentRef.current('当前条目存在未保存修改，是否保存后再切换目录？'))) {
            return;
        }
        setActiveTocId(nodeId);
    }, []);

    async function requestBack() {
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再返回项目管理？'))) {
            return;
        }
        onBack();
    }

    async function requestSwitchProjectTab(target: 'manual' | 'settings') {
        setShowProjectTabMenu(false);
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再切换项目页签？'))) {
            return;
        }
        onSwitchProjectTab?.(target);
    }

    async function requestSwitchToDelivery() {
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再前往评审交付？'))) {
            return;
        }
        setReturnFromDeliveryIssue(null);
        setTab('delivery');
    }

    async function returnToDeliveryFromIssue() {
        if (!(await confirmLeaveCurrent('当前存在未保存修改，是否保存后再返回评审交付？'))) {
            return;
        }
        setReturnFromDeliveryIssue(null);
        setTab('delivery');
    }

    async function applyUpgrade() {
        if (!itemDetail) return;
        if (!(await confirmLeaveCurrent('升级标准版本前，当前条目存在未保存修改，是否先保存？'))) {
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/items/${itemDetail.item.id}/upgrade`, 'POST', {
                expected_revision: itemSession.revision || itemDetail.item.revision,
                field_strategies: upgradeChoices,
            });
            setNotice('已升级至最新标准版本。');
            await reload();
            await loadItemDetail(itemDetail.item.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const toggleTocEnabled = useCallback(
        async (node: PrdTocNode, triState: TocTriState) => {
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
                    await refreshWorkspaceLight();
                }
            } catch (e) {
                setError((e as Error).message);
            } finally {
                setBusy(false);
            }
        },
        [api, projectId, refreshWorkspaceLight],
    );

    function openBatchReplace() {
        setShowProjectMoreMenu(false);
        setShowBatchReplace(true);
        setReplacePreview(null);
        setReplaceSelectedIds([]);
        setReplaceError('');
    }

    async function openTocNormalize() {
        setShowProjectMoreMenu(false);
        if (await confirmLeaveCurrent('整理章节层级前，当前条目存在未保存修改，是否先保存？')) {
            setShowTocNormalize(true);
        }
    }

    async function finishTocNormalize(message: string, result: { toc: PrdTocNode[]; draft_revision: number }) {
        const refreshed = await reload();
        const nodes = refreshed?.toc ?? result.toc;
        if (!refreshed) {
            setData((previous) => previous && {
                ...previous,
                toc: result.toc,
                workspace: { ...previous.workspace, draft_revision: result.draft_revision },
            });
        }
        const node = nodes.find((entry) => entry.id === activeTocIdRef.current);
        if (!node) {
            setActiveTocId(nodes[0]?.id ?? '');
        } else if (node.node_kind === 'section') {
            sectionUpdatedAtRef.current = node.updated_at;
            setLatestSectionPreview(null);
            sectionSession.resetBaseline(draftFromSection(node), { clearLastSaved: true });
        } else {
            itemSession.resetBaseline(itemSession.baseline);
        }
        setNotice(message);
        setShowTocNormalize(false);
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

    async function applyBatchReplace() {
        if (!replacePreview || !replaceSelectedIds.length) return;
        const activeItemAffected = !!activeToc?.item_id && replaceSelectedIds.includes(activeToc.item_id);
        if (activeItemAffected && itemSession.isDirty) {
            const canProceed = await itemSession.confirmLeaveIfDirty(dialog, saveRequirementItem, {
                title: '存在未保存修改',
                message: '当前正在编辑的需求条目包含未保存修改，应用批量替换将刷新该条目。是否保存后再替换？',
                saveLabel: '保存后继续',
                discardLabel: '放弃修改',
                cancelLabel: '取消',
            });
            if (!canProceed) return;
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
                await loadItemDetail(activeToc.item_id);
            }
        } catch (e) {
            setReplaceError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const toggleTocCollapse = useCallback((nodeId: string) => {
        setCollapsedTocIds((prev) => {
            const next = new Set(prev);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }, []);

    const expandTocNode = useCallback((nodeId: string) => {
        setCollapsedTocIds((prev) => {
            if (!prev.has(nodeId)) return prev;
            const next = new Set(prev);
            next.delete(nodeId);
            return next;
        });
    }, []);

    const clearAutoExpandTimer = useCallback(() => {
        if (autoExpandTimerRef.current) {
            clearTimeout(autoExpandTimerRef.current.timer);
            autoExpandTimerRef.current = null;
        }
    }, []);

    const stopEdgeScroll = useCallback(() => {
        if (edgeScrollRafRef.current !== null) {
            cancelAnimationFrame(edgeScrollRafRef.current);
            edgeScrollRafRef.current = null;
        }
    }, []);

    const cancelTocDrag = useCallback(() => {
        clearAutoExpandTimer();
        stopEdgeScroll();
        if (tocDragCleanupRef.current) {
            const cleanup = tocDragCleanupRef.current;
            tocDragCleanupRef.current = null;
            cleanup();
        }
        pendingTocDragRef.current = null;
        tocDragRef.current = null;
        setTocDrag(null);
        document.body.classList.remove('prd-toc-dragging-body', 'prd-toc-dragging-invalid');
    }, [clearAutoExpandTimer, stopEdgeScroll]);

    useEffect(() => {
        return () => {
            cancelTocDrag();
        };
    }, [cancelTocDrag]);

    const executeTocMove = useCallback(
        async (payload: TocMovePayload): Promise<boolean> => {
            const currentData = dataRef.current;
            if (!currentData || tocMoveInFlightRef.current) return false;
            const prevToc = currentData.toc;
            const optimisticToc = applyOptimisticTocMove(prevToc, payload);
            tocMoveInFlightRef.current = true;
            setTocMoveInFlight(true);
            setTocMoveError('');
            setData((prev) => (prev ? { ...prev, toc: optimisticToc } : prev));
            try {
                const res = await api.send<{ toc: PrdTocNode[]; draft_revision: number }>(
                    `/prd/projects/${projectId}/toc/move`,
                    'POST',
                    payload,
                );
                setData((prev) =>
                    prev
                        ? {
                              ...prev,
                              toc: res.toc,
                              workspace: {
                                  ...prev.workspace,
                                  draft_revision: res.draft_revision,
                              },
                          }
                        : prev,
                );
                if (payload.target_parent_id) {
                    expandTocNode(payload.target_parent_id);
                }
                return true;
            } catch (e) {
                setData((prev) => (prev ? { ...prev, toc: prevToc } : prev));
                setTocMoveError((e as Error).message || '调整目录顺序失败');
                return false;
            } finally {
                tocMoveInFlightRef.current = false;
                setTocMoveInFlight(false);
            }
        },
        [api, expandTocNode, projectId],
    );

    const updateEdgeScroll = useCallback(() => {
        const listEl = tocListRef.current;
        if (!listEl || !pendingTocDragRef.current?.activated) {
            stopEdgeScroll();
            return;
        }
        const rect = listEl.getBoundingClientRect();
        const pointerY = lastPointerRef.current.y;
        if (rect.height <= 0) {
            stopEdgeScroll();
            return;
        }
        const edgeZone = 36;
        let delta = 0;
        if (pointerY >= rect.top - 24 && pointerY < rect.top + edgeZone) {
            const intensity = Math.max(0.2, 1 - Math.max(0, pointerY - rect.top) / edgeZone);
            delta = -Math.ceil(intensity * 10);
        } else if (pointerY <= rect.bottom + 24 && pointerY > rect.bottom - edgeZone) {
            const intensity = Math.max(0.2, 1 - Math.max(0, rect.bottom - pointerY) / edgeZone);
            delta = Math.ceil(intensity * 10);
        }
        if (delta !== 0) {
            listEl.scrollTop += delta;
            edgeScrollRafRef.current = requestAnimationFrame(updateEdgeScroll);
        } else {
            stopEdgeScroll();
        }
    }, [stopEdgeScroll]);

    const handleTocDragPointerDown = useCallback(
        (
            e: ReactPointerEvent<HTMLElement>,
            node: PrdTocNode,
            filteringActive: boolean,
        ) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (!dataRef.current?.can_edit || filteringActive || tocMoveInFlightRef.current) return;
        e.stopPropagation();
        setOpenTocMenuId(null);

        cancelTocDrag();

        const pending: PendingTocDrag = {
            nodeId: node.id,
            nodeTitle: node.title,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            activated: false,
        };
        pendingTocDragRef.current = pending;
        lastPointerRef.current = { x: e.clientX, y: e.clientY };

        const onPointerMove = (ev: PointerEvent) => {
            const curPending = pendingTocDragRef.current;
            if (!curPending) return;
            const dx = ev.clientX - curPending.startX;
            const dy = ev.clientY - curPending.startY;
            if (!curPending.activated) {
                if (Math.hypot(dx, dy) < 5) return;
                curPending.activated = true;
                document.body.classList.add('prd-toc-dragging-body');
            }

            lastPointerRef.current = { x: ev.clientX, y: ev.clientY };

            const listEl = tocListRef.current;
            const toc = dataRef.current?.toc ?? [];
            let dropTarget: TocDropTarget | null = null;
            let invalidHover = false;

            if (listEl) {
                const listRect = listEl.getBoundingClientRect();
                const withinHorizontal =
                    listRect.width <= 0 ||
                    (ev.clientX >= listRect.left - 32 && ev.clientX <= listRect.right + 32);

                if (withinHorizontal) {
                    const rowEls = listEl.querySelectorAll<HTMLElement>('[data-toc-node-id]');
                    for (const rowEl of rowEls) {
                        const rect = rowEl.getBoundingClientRect();
                        if (rect.height <= 0) continue;
                        if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
                            const targetId = rowEl.dataset.tocNodeId;
                            const targetNode = toc.find((n) => n.id === targetId);
                            if (targetNode) {
                                if (
                                    targetNode.id === curPending.nodeId ||
                                    isTocDescendant(toc, curPending.nodeId, targetNode.id)
                                ) {
                                    invalidHover = true;
                                    dropTarget = null;
                                } else {
                                    dropTarget = computeDropTarget({
                                        draggedId: curPending.nodeId,
                                        targetNode,
                                        pointerY: ev.clientY,
                                        targetRect: rect,
                                        toc,
                                    });
                                }
                            }
                            break;
                        }
                    }
                }

                if (
                    listRect.height > 0 &&
                    ((ev.clientY >= listRect.top - 24 && ev.clientY < listRect.top + 36) ||
                        (ev.clientY <= listRect.bottom + 24 && ev.clientY > listRect.bottom - 36))
                ) {
                    if (edgeScrollRafRef.current === null) {
                        edgeScrollRafRef.current = requestAnimationFrame(updateEdgeScroll);
                    }
                } else {
                    stopEdgeScroll();
                }
            }

            if (
                dropTarget &&
                dropTarget.zone === 'inside' &&
                collapsedTocIdsRef.current.has(dropTarget.targetNodeId)
            ) {
                const targetId = dropTarget.targetNodeId;
                if (autoExpandTimerRef.current?.nodeId !== targetId) {
                    clearAutoExpandTimer();
                    const timer = setTimeout(() => {
                        expandTocNode(targetId);
                        autoExpandTimerRef.current = null;
                    }, 500);
                    autoExpandTimerRef.current = { nodeId: targetId, timer };
                }
            } else {
                clearAutoExpandTimer();
            }

            document.body.classList.toggle('prd-toc-dragging-invalid', invalidHover);

            const nextVisual: TocDragVisualState = {
                draggedId: curPending.nodeId,
                draggedTitle: curPending.nodeTitle,
                pointerX: ev.clientX,
                pointerY: ev.clientY,
                dropTarget,
                invalidHover,
            };
            tocDragRef.current = nextVisual;
            setTocDrag(nextVisual);
        };

        const onPointerUp = () => {
            const curPending = pendingTocDragRef.current;
            const finalTarget = tocDragRef.current?.dropTarget ?? null;
            const wasActivated = Boolean(curPending?.activated);
            const draggedId = curPending?.nodeId;
            cancelTocDrag();
            if (wasActivated) {
                suppressClickAfterDragRef.current = true;
                setTimeout(() => {
                    suppressClickAfterDragRef.current = false;
                }, 0);
                if (draggedId && finalTarget) {
                    void executeTocMove({
                        node_id: draggedId,
                        target_parent_id: finalTarget.targetParentId,
                        target_position: finalTarget.targetPosition,
                    });
                }
            }
        };

        const onPointerCancel = () => {
            cancelTocDrag();
        };

        const onKeyDown = (ev: KeyboardEvent) => {
            if (ev.key === 'Escape' && (pendingTocDragRef.current?.activated || tocDragRef.current)) {
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation();
                cancelTocDrag();
            }
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);
        window.addEventListener('keydown', onKeyDown, true);

        tocDragCleanupRef.current = () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerCancel);
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [cancelTocDrag, clearAutoExpandTimer, executeTocMove, expandTocNode, stopEdgeScroll, updateEdgeScroll]);

    const openMoveToModal = useCallback((node: PrdTocNode) => {
        setMoveModalNode(node);
        setMoveTargetParentId(node.parent_id ?? '');
    }, []);

    async function submitMoveToModal(e: React.FormEvent) {
        e.preventDefault();
        if (!moveModalNode || !data) return;
        const targetParentId = moveTargetParentId || null;
        const siblings = data.toc
            .filter((n) => n.parent_id === targetParentId && n.id !== moveModalNode.id)
            .sort((a, b) => a.position - b.position);
        const origSiblings = data.toc
            .filter((n) => n.parent_id === moveModalNode.parent_id)
            .sort((a, b) => a.position - b.position);
        const origIdx = origSiblings.findIndex((n) => n.id === moveModalNode.id);
        const targetPosition = siblings.length;
        const nodeToMove = moveModalNode;
        setMoveModalNode(null);
        if (targetParentId === nodeToMove.parent_id && origIdx === origSiblings.length - 1) {
            return;
        }
        const ok = await executeTocMove({
            node_id: nodeToMove.id,
            target_parent_id: targetParentId,
            target_position: targetPosition,
        });
        if (ok) {
            setNotice(`已移动目录「${nodeToMove.title}」。`);
        }
    }

    const openAddChildModal = useCallback((parent: PrdTocNode) => {
        setChildModalParent(parent);
        setChildModalKind('section');
        setChildSecTitle('');
        setChildReqTitle('');
        setChildReqImpl('implemented');
    }, []);

    async function addTocSection(parentId: string | null = null, titleOverride?: string) {
        const title = (titleOverride ?? newSecTitle).trim();
        if (!title) return;
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再继续？'))) return;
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

    async function addTopSection() {
        await addTocSection(null);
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
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再继续？'))) return;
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

    const moveTocNode = useCallback(
        async (node: PrdTocNode, siblings: PrdTocNode[], delta: -1 | 1) => {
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
        },
        [api, projectId],
    );

    const removeTocNode = useCallback(
        async (node: PrdTocNode, mode: 'unwrap' | 'delete', descendants: PrdTocNode[] = []) => {
            const removedIds = new Set([node.id, ...(mode === 'delete' ? descendants.map((child) => child.id) : [])]);
            setTocRemoval(null);
            if (removedIds.has(activeTocIdRef.current) &&
                !(await confirmLeaveCurrentRef.current('当前条目存在未保存修改，是否保存后再继续？'))) return;
            setBusy(true);
            setError('');
            try {
                const path = `/prd/projects/${projectId}/toc/${node.id}`;
                if (mode === 'unwrap') {
                    const res = await api.send<{
                        unwrapped_id: string;
                        promoted_count: number;
                        toc: PrdTocNode[];
                        draft_revision: number;
                    }>(`${path}/unwrap`, 'POST', {});
                    setData((prev) => prev && {
                        ...prev,
                        toc: res.toc,
                        workspace: { ...prev.workspace, draft_revision: res.draft_revision },
                    });
                    if (activeTocIdRef.current === res.unwrapped_id) {
                        const childIds = new Set(descendants.filter((child) => child.parent_id === node.id).map((child) => child.id));
                        const firstPromoted = res.toc
                            .filter((child) => childIds.has(child.id) && child.parent_id === node.parent_id)
                            .sort((a, b) => a.position - b.position)[0];
                        setActiveTocId(firstPromoted?.id ?? '');
                    }
                    setNotice(`已移除「${node.title}」层级，下级 ${res.promoted_count} 个节点已上提`);
                } else {
                    await api.send(path, 'DELETE', {});
                    const ws = await reload();
                    if (removedIds.has(activeTocIdRef.current)) {
                        setActiveTocId(ws?.toc[0]?.id ?? '');
                    }
                    setNotice(`已删除「${node.title}」`);
                }
                setCollapsedTocIds((prev) => new Set([...prev].filter((id) => !removedIds.has(id))));
            } catch (e) {
                setError((e as Error).message);
            } finally {
                setBusy(false);
            }
        },
        [api, projectId, reload],
    );

    async function openAdoptModal() {
        setShowAdopt(true);
        setAdoptPreview(null);
        setAdoptParentId('');
        setSectionChoices({});
        setAdoptMessage('');
        setNeedsAdoptReview(false);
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

    const adoptSelectionPayload = {
        requirement_ids: pickedReqIds,
        ...(Object.keys(pickedVersionOverrides).length ? { version_overrides: pickedVersionOverrides } : {}),
        ...(adoptParentId ? { parent_toc_id: adoptParentId } : {}),
    };

    async function runAdoptPreview(
        dependencies?: string[],
        message = '',
        choices = sectionChoices,
        selection = adoptSelectionPayload,
    ) {
        if (!selection.requirement_ids.length) return;
        setBusy(true);
        setAdoptPreview(null);
        setAdoptMessage(message);
        try {
            const pv = await api.send<AdoptPreview>(`/prd/projects/${projectId}/adopt/preview`, 'POST', {
                ...selection,
                ...(dependencies !== undefined ? { confirmed_dependency_ids: dependencies } : {}),
                ...(Object.keys(choices).length ? { section_choices: choices } : {}),
            });
            setAdoptPreview(pv);
            setNeedsAdoptReview(false);
            setConfirmedDeps(dependencies ?? (pv.plan_digest ? [] : pv.suggested_dependencies.map((dep) => dep.requirement_id)));
        } catch (e) {
            setAdoptMessage((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function refreshAdoptSelection(selection: typeof adoptSelectionPayload) {
        setAdoptPreview(null);
        setConfirmedDeps([]);
        setSectionChoices({});
        setNeedsAdoptReview(false);
        setAdoptMessage('');
        if (adoptPreview && selection.requirement_ids.length) {
            setNeedsAdoptReview(true);
            void runAdoptPreview(undefined, '', {}, selection);
        }
    }

    async function commitAdopt() {
        if (!pickedReqIds.length) return;
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再继续？'))) return;
        if (!adoptPreview) {
            await runAdoptPreview(undefined, '请核对选配预览后确认纳入。');
            return;
        }
        setBusy(true);
        try {
            const res = await api.send<{ adopted: Array<{ toc_id: string }> }>(`/prd/projects/${projectId}/adopt/commit`, 'POST', {
                ...adoptSelectionPayload,
                confirmed_dependency_ids: confirmedDeps,
                ...(adoptPreview.project_revision !== undefined ? { expected_revision: adoptPreview.project_revision } : {}),
                ...(adoptPreview.plan_digest ? { plan_digest: adoptPreview.plan_digest } : {}),
                ...(Object.keys(sectionChoices).length ? { section_choices: sectionChoices } : {}),
            });
            setShowAdopt(false);
            setNotice(`已选配纳入 ${res.adopted.length} 条标准需求。`);
            await reload();
            if (res.adopted.length) setActiveTocId(res.adopted[0].toc_id);
        } catch (e) {
            if ((e as Partial<ApiError>).status === 409) {
                setNeedsAdoptReview(true);
                await refreshWorkspaceLight();
                await runAdoptPreview(adoptPreview.plan_digest ? confirmedDeps : undefined, '项目或标准需求已更新。请核对最新预览后再次确认。');
            } else {
                setAdoptMessage((e as Error).message);
            }
        } finally {
            setBusy(false);
        }
    }

    async function createCustomItem(e: React.FormEvent) {
        e.preventDefault();
        if (!customTitle.trim()) return;
        if (!(await confirmLeaveCurrent('当前条目存在未保存修改，是否保存后再继续？'))) return;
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
            setReturnFromDeliveryIssue(issue);
            setTab('author');
        } else if (issue.item_id && data) {
            const node = data.toc.find((t) => t.item_id === issue.item_id);
            if (node) {
                setActiveTocId(node.id);
                setReturnFromDeliveryIssue(issue);
                setTab('author');
            }
        }
    }

    const alreadyAdoptedReqIds = useMemo(() => {
        if (!data?.items) return [];
        return data.items
            .map((item) => item.source_requirement_id)
            .filter((id): id is string => Boolean(id));
    }, [data?.items]);

    const itemById = useMemo(() => {
        const map = new Map<string, PrdProjectItem>();
        if (data?.items) {
            for (const item of data.items) {
                map.set(item.id, item);
            }
        }
        return map;
    }, [data?.items]);

    // Single O(N) precomputation of TOC tree indices, bottom-up tri-state, and top-down ancestor titles
    const { tocById, tocByParent, triStateById, ancestorTitlesById } = useMemo(() => {
        const nextTocById = new Map<string, PrdTocNode>();
        const nextTocByParent = new Map<string | null, PrdTocNode[]>();
        const nextTriStateById = new Map<string, TocTriState>();
        const nextAncestorTitlesById = new Map<string, string[]>();

        const toc = data?.toc;
        if (!toc || toc.length === 0) {
            return {
                tocById: nextTocById,
                tocByParent: nextTocByParent,
                triStateById: nextTriStateById,
                ancestorTitlesById: nextAncestorTitlesById,
            };
        }

        for (const node of toc) {
            nextTocById.set(node.id, node);
            const list = nextTocByParent.get(node.parent_id);
            if (list) {
                list.push(node);
            } else {
                nextTocByParent.set(node.parent_id, [node]);
            }
        }
        for (const list of nextTocByParent.values()) {
            list.sort((a, b) => a.position - b.position);
        }

        // Bottom-up single post-order traversal for tri-state checkboxes (O(N))
        const visitingTri = new Set<string>();
        const computeTriState = (node: PrdTocNode): TocTriState => {
            const cached = nextTriStateById.get(node.id);
            if (cached) return cached;
            if (visitingTri.has(node.id)) {
                return node.enabled ? 'checked' : 'unchecked';
            }
            visitingTri.add(node.id);
            const children = nextTocByParent.get(node.id);
            let state: TocTriState;
            if (!children || children.length === 0) {
                state = node.enabled ? 'checked' : 'unchecked';
            } else {
                let hasChecked = node.enabled;
                let hasUnchecked = !node.enabled;
                let hasIndeterminate = false;
                for (const child of children) {
                    const childState = computeTriState(child);
                    if (childState === 'indeterminate') {
                        hasIndeterminate = true;
                    } else if (childState === 'checked') {
                        hasChecked = true;
                    } else {
                        hasUnchecked = true;
                    }
                }
                if (hasIndeterminate || (hasChecked && hasUnchecked)) {
                    state = 'indeterminate';
                } else if (hasChecked) {
                    state = 'checked';
                } else {
                    state = 'unchecked';
                }
            }
            visitingTri.delete(node.id);
            nextTriStateById.set(node.id, state);
            return state;
        };

        for (const node of toc) {
            if (!nextTriStateById.has(node.id)) {
                computeTriState(node);
            }
        }

        // Top-down single pre-order traversal for full ancestor title chains (O(N))
        const visitedAncestors = new Set<string>();
        const walkAncestors = (parentId: string | null, prefix: string[]) => {
            const children = nextTocByParent.get(parentId);
            if (!children) return;
            for (const child of children) {
                if (visitedAncestors.has(child.id)) continue;
                visitedAncestors.add(child.id);
                const path = [...prefix, child.title];
                nextAncestorTitlesById.set(child.id, path);
                walkAncestors(child.id, path);
            }
        };
        walkAncestors(null, []);
        if (visitedAncestors.size < toc.length) {
            for (const node of toc) {
                if (!visitedAncestors.has(node.id)) {
                    nextAncestorTitlesById.set(
                        node.id,
                        getTocPath(node.id, nextTocById).map((part) => part.title),
                    );
                }
            }
        }

        return {
            tocById: nextTocById,
            tocByParent: nextTocByParent,
            triStateById: nextTriStateById,
            ancestorTitlesById: nextAncestorTitlesById,
        };
    }, [data?.toc]);

    const { tocPendingCount, tocUpgradeCount } = useMemo(() => {
        let pending = 0;
        let upgrade = 0;
        if (data?.toc) {
            for (const n of data.toc) {
                if (!n.item_id) continue;
                const item = itemById.get(n.item_id);
                if (isItemPending(item)) pending += 1;
                if (isItemUpgrade(item)) upgrade += 1;
            }
        }
        return { tocPendingCount: pending, tocUpgradeCount: upgrade };
    }, [data?.toc, itemById]);

    const normalizedTocQuery = tocQuery.trim().toLowerCase();
    const isFilteringToc = Boolean(normalizedTocQuery) || tocStatusFilter !== 'all';

    const { visibleTocIds, matchingTocIds } = useMemo(() => {
        const nextVisible = new Set<string>();
        const nextMatching = new Set<string>();
        if (!isFilteringToc || !data?.toc) {
            return { visibleTocIds: nextVisible, matchingTocIds: nextMatching };
        }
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
                nextMatching.add(node.id);
                let curId: string | null = node.id;
                while (curId && !nextVisible.has(curId)) {
                    nextVisible.add(curId);
                    curId = tocById.get(curId)?.parent_id ?? null;
                }
            }
        }
        return { visibleTocIds: nextVisible, matchingTocIds: nextMatching };
    }, [data?.toc, tocById, itemById, normalizedTocQuery, tocStatusFilter, isFilteringToc]);

    const flatToc = useMemo<FlatTocEntry[]>(() => {
        if (!data?.toc?.length) return [];
        const entries: FlatTocEntry[] = [];
        const walkToc = (pid: string | null, depth: number) => {
            const siblings = tocByParent.get(pid) || [];
            siblings.forEach((n, idx) => {
                if (isFilteringToc && !visibleTocIds.has(n.id)) return;
                const children = tocByParent.get(n.id) || [];
                const hasAnyChildren = children.length > 0;
                const visibleChildren = isFilteringToc ? children.filter((c) => visibleTocIds.has(c.id)) : children;
                const hasChildren = visibleChildren.length > 0;
                const isCollapsed = hasChildren && !isFilteringToc && collapsedTocIds.has(n.id);
                const titles = ancestorTitlesById.get(n.id) ?? [n.title];
                const fullPath = titles.join(' / ');
                const parentPath = titles.length > 1 ? titles.slice(0, -1).join(' / ') : '';
                entries.push({
                    node: n,
                    depth,
                    siblings,
                    siblingIndex: idx,
                    hasChildren,
                    hasAnyChildren,
                    isCollapsed,
                    triState: triStateById.get(n.id) ?? (n.enabled ? 'checked' : 'unchecked'),
                    item: n.item_id ? itemById.get(n.item_id) : undefined,
                    fullPath,
                    parentPath,
                });
                if (!isCollapsed) {
                    walkToc(n.id, depth + 1);
                }
            });
        };
        walkToc(null, 0);
        return entries;
    }, [data?.toc, tocByParent, triStateById, ancestorTitlesById, itemById, isFilteringToc, visibleTocIds, collapsedTocIds]);

    const { currentNavIndex, prevTocNode, nextTocNode } = useMemo(() => {
        if (!activeTocId || !flatToc.length) {
            return { currentNavIndex: -1, prevTocNode: null, nextTocNode: null };
        }
        const idx = flatToc.findIndex((entry) => entry.node.id === activeTocId);
        return {
            currentNavIndex: idx,
            prevTocNode: idx > 0 ? flatToc[idx - 1].node : null,
            nextTocNode: idx >= 0 && idx < flatToc.length - 1 ? flatToc[idx + 1].node : null,
        };
    }, [flatToc, activeTocId]);

    const activeTocBreadcrumbPath = useMemo(
        () => getTocPath(activeToc?.parent_id ?? null, tocById),
        [activeToc?.parent_id, tocById],
    );

    // Stable row callbacks so React.memo PrdTocRow skips unaffected rows
    const handleSelectTocRow = useCallback(
        (nodeId: string) => {
            void requestSelectToc(nodeId);
        },
        [requestSelectToc],
    );

    const handleToggleTocEnabledRow = useCallback(
        (node: PrdTocNode, triState: TocTriState) => {
            void toggleTocEnabled(node, triState);
        },
        [toggleTocEnabled],
    );

    const handleToggleTocMenu = useCallback((nodeId: string) => {
        setOpenTocMenuId((cur) => (cur === nodeId ? null : nodeId));
    }, []);

    const handleOpenAddChildRow = useCallback(
        (node: PrdTocNode) => {
            setOpenTocMenuId(null);
            openAddChildModal(node);
        },
        [openAddChildModal],
    );

    const handleMoveSiblingRow = useCallback(
        (node: PrdTocNode, siblings: PrdTocNode[], delta: -1 | 1) => {
            setOpenTocMenuId(null);
            void moveTocNode(node, siblings, delta);
        },
        [moveTocNode],
    );

    const handleOpenMoveToRow = useCallback(
        (node: PrdTocNode) => {
            setOpenTocMenuId(null);
            openMoveToModal(node);
        },
        [openMoveToModal],
    );

    const handleRequestUnwrapRow = useCallback((nodeId: string) => {
        setOpenTocMenuId(null);
        setTocRemoval({ nodeId, offerDelete: false });
    }, []);

    const handleRequestDeleteRow = useCallback(
        (node: PrdTocNode, hasAnyChildren: boolean) => {
            setOpenTocMenuId(null);
            if (node.node_kind === 'section' && hasAnyChildren) {
                setTocRemoval({ nodeId: node.id, offerDelete: true });
                return;
            }
            void (async () => {
                if (await dialog.confirm({ title: '移除目录项', message: `确认从项目目录中移除「${node.title}」？`, tone: 'danger' })) {
                    await removeTocNode(node, 'delete');
                }
            })();
        },
        [dialog, removeTocNode],
    );

    if (loading) return <Busy />;
    if (!data) {
        return (
            <div className="page prd-full-page">
                <ErrorBox error={error} />
                {!embedded && <Button onClick={onBack}>返回项目列表</Button>}
            </div>
        );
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

    const removalNode = tocRemoval ? tocById.get(tocRemoval.nodeId) : undefined;
    const removalChildren = removalNode ? tocByParent.get(removalNode.id) ?? [] : [];
    const removalDescendants = removalNode ? collectDescendants(removalNode.id) : [];
    const removalParentTitle = removalNode?.parent_id ? tocById.get(removalNode.parent_id)?.title : undefined;
    const removalHasContent = removalNode && (
        hasSubstantiveRichContent(removalNode.free_content) ||
        (activeTocId === removalNode.id && hasSubstantiveRichContent(sectionSession.value.free_content))
    );

    const activeSessionStatus =
        activeToc?.node_kind === 'section'
            ? sectionSession.status
            : activeToc?.node_kind === 'requirement' && itemDetail
              ? itemSession.status
              : 'clean';
    const isCurrentSaving =
        activeToc?.node_kind === 'section' ? sectionSession.isSaving : itemSession.isSaving;

    const saveStatusLabel =
        activeSessionStatus === 'saving'
            ? '保存中…'
            : activeSessionStatus === 'conflict'
              ? '服务端已有更新'
              : activeSessionStatus === 'error'
                ? '保存失败'
                : activeSessionDirty
                  ? '未保存'
                  : '已保存';

    const pendingCount = itemSession.value.pending_text
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean).length;

    const sourceStatusLabel = itemDetail
        ? itemDetail.item.source_version_no
            ? itemDetail.upgrade_diff
                ? `标准 v${itemDetail.item.source_version_no} · 可升级`
                : `标准 v${itemDetail.item.source_version_no}`
            : '项目专属'
        : '来源对照';

    const displayProjectName = projectName || data.workspace.document_title || data.project.name;

    const handleSectionChange = (section: PrdDocumentSection, doc: RichDoc) => {
        itemSession.updateValue((prev) => ({ ...prev, [section]: doc }));
    };

    const viewToggleControls = (
        <div className="prd-toolbar-view-controls">
            <button
                type="button"
                className={`prd-view-toggle-btn ${shellView === 'focus' ? 'active' : ''}`}
                aria-pressed={shellView === 'focus'}
                title={shellView === 'focus' ? '退出专注模式 (Esc)' : '进入专注模式'}
                onClick={() => setShellView((v) => (v === 'focus' ? 'normal' : 'focus'))}
            >
                {shellView === 'focus' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                <span>{shellView === 'focus' ? '退出专注' : '专注'}</span>
            </button>
            <button
                type="button"
                className={`prd-view-toggle-btn ${wide ? 'active' : ''}`}
                aria-pressed={wide}
                title={wide ? '切换标准版宽' : '切换宽版正文'}
                onClick={() => setWide((w) => !w)}
            >
                <Columns2 size={13} />
                <span>宽版</span>
            </button>
        </div>
    );

    const projectBarNode = (
        <>
            <div className="prd-project-bar-left">
                <button
                    type="button"
                    className="prd-bar-back-btn"
                    onClick={() => void requestBack()}
                >
                    <ArrowLeft size={14} />
                    <span>返回项目管理</span>
                </button>
                <span className="prd-bar-divider" aria-hidden="true" />
                <span className="prd-project-bar-title" title={`${displayProjectName} · 需求规格`}>
                    {displayProjectName} · 需求规格
                </span>
                {onSwitchProjectTab && (
                    <div className="prd-bar-dropdown prd-bar-dropdown-tabs">
                        <button
                            type="button"
                            className="prd-bar-menu-btn"
                            aria-haspopup="menu"
                            aria-expanded={showProjectTabMenu}
                            data-testid="prd-project-tab-switcher"
                            onClick={() => {
                                setShowProjectMoreMenu(false);
                                setShowProjectTabMenu((v) => !v);
                            }}
                        >
                            <span>切换项目页签</span>
                            <ChevronDown size={13} />
                        </button>
                        {showProjectTabMenu && (
                            <div className="prd-bar-dropdown-menu" role="menu" data-testid="prd-project-tab-menu">
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void requestSwitchProjectTab('manual')}
                                >
                                    <BookOpen size={13} />
                                    <span>用户手册</span>
                                    {manualWorkspaceEnabled === false && (
                                        <small className="prd-bar-menu-hint">未开启</small>
                                    )}
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void requestSwitchProjectTab('settings')}
                                >
                                    <Settings size={13} />
                                    <span>成员与设置</span>
                                    {typeof memberCount === 'number' && (
                                        <small className="prd-bar-menu-hint">{memberCount}</small>
                                    )}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div className="prd-project-bar-right">
                {data.can_edit && (
                    <>
                        <Button type="button" onClick={() => void openAdoptModal()}>
                            <CheckSquare size={14} />
                            选配需求
                        </Button>
                        <Button
                            type="button"
                            data-testid="prd-project-add-custom"
                            onClick={() => {
                                setShowProjectTabMenu(false);
                                setShowProjectMoreMenu(false);
                                setShowCustom(true);
                            }}
                        >
                            <FilePlus2 size={14} />
                            新增专属需求
                        </Button>
                        <div className="prd-bar-dropdown prd-bar-dropdown-more">
                            <Button
                                type="button"
                                aria-haspopup="menu"
                                aria-expanded={showProjectMoreMenu}
                                data-testid="prd-project-more-trigger"
                                onClick={() => {
                                    setShowProjectTabMenu(false);
                                    setShowProjectMoreMenu((v) => !v);
                                }}
                            >
                                <Wrench size={14} />
                                工具
                                <ChevronDown size={13} />
                            </Button>
                            {showProjectMoreMenu && (
                                <div className="prd-bar-dropdown-menu prd-bar-dropdown-menu-right" role="menu" data-testid="prd-project-more-menu">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={openBatchReplace}
                                    >
                                        <Replace size={13} />
                                        批量替换
                                    </button>
                                    <button type="button" role="menuitem" onClick={() => void openTocNormalize()}>
                                        <ListChecks size={13} />
                                        整理章节层级
                                    </button>
                                </div>
                            )}
                        </div>
                    </>
                )}
                <Button type="button" onClick={() => void requestSwitchToDelivery()}>
                    <ShieldCheck size={14} />
                    评审交付
                </Button>
            </div>
        </>
    );

    const requirementBarNode = !activeToc ? (
        <div className="prd-req-bar-inner">
            <span className="muted" style={{ fontSize: 13 }}>未选择条目</span>
            <div className="prd-req-bar-actions">{viewToggleControls}</div>
        </div>
    ) : activeToc.node_kind === 'section' ? (
        <div className="prd-req-bar-inner">
            <input
                className="prd-req-title-input"
                aria-label="章节标题"
                value={sectionSession.value.title}
                onChange={(e) =>
                    sectionSession.updateValue((prev) => ({ ...prev, title: e.target.value }))
                }
                disabled={!data.can_edit}
                placeholder="输入章节标题"
            />
            <Badge tone="neutral">自由章节</Badge>
            <div className="prd-req-bar-actions">
                {!data.can_edit && viewToggleControls}
                {data.can_edit && (
                    <Button
                        type="button"
                        kind="primary"
                        disabled={busy || sectionSession.isSaving || imageUploading || !sectionSession.isDirty}
                        onClick={() => void saveFreeSection()}
                    >
                        <Save size={14} />
                        {sectionSession.isSaving ? '保存中…' : '保存章节'}
                    </Button>
                )}
            </div>
        </div>
    ) : itemDetail ? (
        <div className="prd-req-bar-inner">
            <input
                className="prd-req-title-input"
                aria-label="子功能名称"
                value={itemSession.value.title}
                onChange={(e) =>
                    itemSession.updateValue((prev) => ({ ...prev, title: e.target.value }))
                }
                disabled={!data.can_edit}
                placeholder="输入子功能名称"
            />
            <select
                className="prd-req-impl-select"
                aria-label="实现状态"
                value={itemSession.value.implementation_status}
                onChange={(e) =>
                    itemSession.updateValue((prev) => ({
                        ...prev,
                        implementation_status: e.target.value as ImplementationStatus,
                    }))
                }
                disabled={!data.can_edit}
            >
                <option value="implemented">已实现</option>
                <option value="pending_confirmation">待确认</option>
                <option value="not_developed">未开发</option>
            </select>
            <div className="prd-req-bar-actions">
                {data.can_edit && (
                    <Button
                        type="button"
                        disabled={busy || itemSession.isSaving}
                        onClick={() => setShowAiComplete(true)}
                    >
                        <Sparkles size={14} />
                        AI 补写
                    </Button>
                )}
                <Button
                    type="button"
                    className={shellView === 'compare' ? 'prd-bar-btn-active' : ''}
                    data-testid="prd-compare-toggle"
                    aria-pressed={shellView === 'compare'}
                    onClick={() => setShellView((v) => (v === 'compare' ? 'normal' : 'compare'))}
                >
                    <GitCompare size={14} />
                    对照
                </Button>
                {!data.can_edit && viewToggleControls}
                {data.can_edit && (
                    <Button
                        type="button"
                        kind="primary"
                        disabled={busy || itemSession.isSaving || imageUploading || !itemSession.isDirty}
                        onClick={() => void saveRequirementItem()}
                    >
                        <Save size={14} />
                        {itemSession.isSaving ? '保存中…' : '保存'}
                    </Button>
                )}
            </div>
        </div>
    ) : (
        <div className="prd-req-bar-inner">
            <span className="muted" style={{ fontSize: 13 }}>正在加载条目…</span>
        </div>
    );

    const toolbarNode =
        data.can_edit && (Boolean(itemDetail) || activeToc?.node_kind === 'section') ? (
            <PrdSharedToolbar
                editor={activeEditor}
                entityKey={currentEntityKey}
                uploadScope={{ kind: 'project', id: projectId }}
                activeSectionLabel={
                    activeSectionLabel || (activeToc?.node_kind === 'section' ? '章节正文' : '')
                }
                disabled={!data.can_edit || isCurrentSaving}
                onUploadingChange={setImageUploading}
                rightSlot={viewToggleControls}
            />
        ) : undefined;

    const tocNode = (
        <div className="prd-shell-toc-inner" aria-label="客户 Word 目录" data-testid="prd-toc-panel">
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
                {data.can_edit && isFilteringToc && (
                    <div className="prd-toc-drag-filter-hint" data-testid="toc-drag-filter-hint">
                        清空搜索与筛选后可拖拽调整目录
                    </div>
                )}
            </div>

            <div className="prd-toc-list prd-thin-scroll" ref={tocListRef}>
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
                    flatToc.map((entry) => {
                        const { node, depth, siblings, siblingIndex, hasChildren, hasAnyChildren, isCollapsed, triState, item, fullPath, parentPath } = entry;
                        const activeDropZone =
                            tocDrag?.dropTarget?.targetNodeId === node.id
                                ? tocDrag.dropTarget.zone
                                : null;
                        return (
                            <PrdTocRow
                                key={node.id}
                                node={node}
                                depth={depth}
                                siblings={siblings}
                                siblingIndex={siblingIndex}
                                hasChildren={hasChildren}
                                hasAnyChildren={hasAnyChildren}
                                isCollapsed={isCollapsed}
                                triState={triState}
                                fullPath={fullPath}
                                parentPath={parentPath}
                                isMatch={matchingTocIds.has(node.id)}
                                isActive={activeTocId === node.id}
                                isMenuOpen={openTocMenuId === node.id}
                                itemHasPending={isItemPending(item)}
                                itemHasUpgrade={isItemUpgrade(item)}
                                canEdit={data.can_edit}
                                canDragRow={data.can_edit && !isFilteringToc && !tocMoveInFlight}
                                isFilteringToc={isFilteringToc}
                                isDraggingRow={tocDrag?.draggedId === node.id}
                                activeDropZone={activeDropZone}
                                busy={busy}
                                tocMoveInFlight={tocMoveInFlight}
                                onSelect={handleSelectTocRow}
                                onDragPointerDown={handleTocDragPointerDown}
                                onToggleCollapse={toggleTocCollapse}
                                onToggleEnabled={handleToggleTocEnabledRow}
                                onOpenAddChild={handleOpenAddChildRow}
                                onToggleMenu={handleToggleTocMenu}
                                onMoveSibling={handleMoveSiblingRow}
                                onOpenMoveTo={handleOpenMoveToRow}
                                onRequestUnwrap={handleRequestUnwrapRow}
                                onRequestDelete={handleRequestDeleteRow}
                            />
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
                                void addTopSection();
                            }
                        }}
                        style={{ flex: 1, minWidth: 0 }}
                    />
                    <Button
                        disabled={busy || !newSecTitle.trim()}
                        title="新增顶层章节"
                        onClick={() => void addTopSection()}
                    >
                        <FolderPlus size={14} />
                    </Button>
                </div>
            )}
        </div>
    );

    const adoptDependencyOptions = adoptPreview ? [
        ...adoptPreview.suggested_dependencies,
        ...adoptPreview.to_adopt.filter((entry) => confirmedDeps.includes(entry.requirement_id) &&
            !adoptPreview.suggested_dependencies.some((dep) => dep.requirement_id === entry.requirement_id)),
    ] : [];

    const changedDiffEntries = itemDetail?.diff_vs_pinned
        ? Object.entries(itemDetail.diff_vs_pinned).filter(([, v]) => v.changed)
        : [];

    const referencePanelNode = (
        <div className="prd-compare-panel" data-testid="prd-compare-panel">
            <div className="prd-compare-panel-head">
                <strong>
                    <GitCompare size={14} /> 来源、版本与差异
                </strong>
                <button
                    type="button"
                    className="prd-icon-btn"
                    aria-label="关闭对照面板"
                    onClick={() => setShellView('normal')}
                >
                    <X size={15} />
                </button>
            </div>
            <div className="prd-compare-panel-body prd-thin-scroll">
                {!itemDetail ? (
                    <p className="muted" style={{ fontSize: 13 }}>
                        选择一条项目需求后，可在此查看标准来源、项目定制差异，并按需升级至标准库新版。
                    </p>
                ) : (
                    <div className="prd-compare-stack">
                        <div className="prd-compare-meta-card">
                            <div>
                                <b>采用版本：</b>
                                {itemDetail.item.source_version_no
                                    ? `标准库 ${itemDetail.item.source_req_code} v${itemDetail.item.source_version_no}`
                                    : '项目专属（无标准版本）'}
                            </div>
                            {itemDetail.pinned_standard?.source_filename && (
                                <div className="muted">
                                    原始文档：{itemDetail.pinned_standard.source_filename}
                                    {itemDetail.pinned_standard.source_path
                                        ? ` (${itemDetail.pinned_standard.source_path})`
                                        : ''}
                                </div>
                            )}
                            <div>
                                <b>已定制字段：</b>
                                {itemDetail.item.customized_fields.length
                                    ? itemDetail.item.customized_fields.map(formatFieldLabel).join('、')
                                    : '与标准版一致'}
                            </div>
                        </div>

                        {changedDiffEntries.length > 0 && (
                            <div className="prd-compare-diff-block">
                                <b>与采用标准版本差异</b>
                                {changedDiffEntries.map(([field, diff]) => (
                                    <div key={field} className="prd-diff-box">
                                        <div>
                                            <b>{formatFieldLabel(field)}</b>
                                        </div>
                                        <div className="muted">标准版：{diff.standard_text || '（空）'}</div>
                                        <div>项目版：{diff.project_text || '（空）'}</div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {itemDetail.upgrade_diff && (
                            <div className="prd-compare-upgrade-box">
                                <b>
                                    <ArrowUpCircle size={14} /> 发现标准库新版本 v{itemDetail.upgrade_diff.to_version_no}
                                </b>
                                <p className="muted" style={{ margin: '4px 0 8px 0', fontSize: 12 }}>
                                    确认各字段合并策略后升级：
                                </p>
                                {Object.entries(itemDetail.upgrade_diff.fields).map(([field, info]) => (
                                    <div key={field} style={{ marginBottom: 8 }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                            <span>
                                                {formatFieldLabel(field)}{' '}
                                                {info.customized_in_project && <Badge tone="neutral">已定制</Badge>}
                                            </span>
                                            <select
                                                value={upgradeChoices[field] || 'take_standard'}
                                                onChange={(e) =>
                                                    setUpgradeChoices((p) => ({
                                                        ...p,
                                                        [field]: e.target.value as 'keep_project' | 'take_standard',
                                                    }))
                                                }
                                                disabled={!data.can_edit}
                                            >
                                                <option value="take_standard">采用标准新版</option>
                                                <option value="keep_project">保留项目定制</option>
                                            </select>
                                        </div>
                                        {info.differs_from_latest && (
                                            <div className="prd-diff-box">
                                                标准新版：{info.latest_text.slice(0, 140)}
                                            </div>
                                        )}
                                    </div>
                                ))}
                                {data.can_edit && (
                                    <Button kind="primary" disabled={busy} onClick={() => void applyUpgrade()}>
                                        应用标准版本升级
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    const statusBarNode = (
        <>
            <div className="prd-status-bar-left">
                <span>共 {data.items.length} 条</span>
                {currentNavIndex >= 0 && <span>第 {currentNavIndex + 1} 条</span>}
                <span
                    className={`prd-save-state-tag state-${activeSessionStatus}`}
                    data-testid="prd-save-status"
                >
                    {saveStatusLabel}
                </span>
            </div>
            <div className="prd-status-bar-right">
                {itemDetail && (
                    <>
                        <button
                            type="button"
                            className={`prd-status-pill ${pendingCount > 0 ? 'amber' : ''}`}
                            data-testid="prd-pending-trigger"
                            onClick={() => setShowPendingModal(true)}
                        >
                            <ListChecks size={12} />
                            待确认 {pendingCount}
                        </button>
                        <button
                            type="button"
                            className={`prd-status-pill ${itemDetail.upgrade_diff ? 'info' : ''}`}
                            data-testid="prd-source-drawer-trigger"
                            onClick={() => setShellView((v) => (v === 'compare' ? 'normal' : 'compare'))}
                        >
                            <GitCompare size={12} />
                            {sourceStatusLabel}
                        </button>
                    </>
                )}
                <button
                    type="button"
                    className="prd-status-nav-btn"
                    disabled={busy || isCurrentSaving || !prevTocNode}
                    onClick={() => prevTocNode && void requestSelectToc(prevTocNode.id)}
                >
                    <ChevronLeft size={13} />
                    上一条
                </button>
                <button
                    type="button"
                    className="prd-status-nav-btn"
                    disabled={busy || isCurrentSaving || !nextTocNode}
                    onClick={() => nextTocNode && void requestSelectToc(nextTocNode.id)}
                >
                    下一条
                    <ChevronRight size={13} />
                </button>
            </div>
        </>
    );

    const capturedEntityKeyForAi = currentEntityKey;

    return (
        <div className="prd-workspace-root-wrap" data-testid="prd-workspace-root">
            {showTocNormalize && data.can_edit && (
                <PrdTocNormalizeModal
                    key={projectId}
                    api={api}
                    projectId={projectId}
                    onClose={() => setShowTocNormalize(false)}
                    onComplete={finishTocNormalize}
                />
            )}
            {notice && <Toast message={notice} tone="success" onClose={() => setNotice('')} />}
            {tocMoveError && (
                <Toast message={tocMoveError} tone="error" onClose={() => setTocMoveError('')} />
            )}
            {tocDrag && (
                <div
                    className={`prd-toc-drag-ghost ${tocDrag.invalidHover ? 'is-invalid' : ''}`}
                    data-testid="toc-drag-ghost"
                    style={{
                        left: tocDrag.pointerX + 12,
                        top: tocDrag.pointerY + 12,
                    }}
                    aria-hidden="true"
                >
                    <GripVertical size={12} />
                    <span>{tocDrag.draggedTitle}</span>
                </div>
            )}

            {tab === 'delivery' ? (
                <div className="page prd-full-page prd-delivery-page">
                    <div className="page-heading prd-workspace-heading">
                        <div>
                            <div className="prd-inline-actions" style={{ marginBottom: 6 }}>
                                <Button type="button" onClick={() => setTab('author')}>
                                    <ArrowLeft size={14} />
                                    返回编写
                                </Button>
                                {!embedded && (
                                    <Button type="button" onClick={onBack}>
                                        返回项目管理
                                    </Button>
                                )}
                            </div>
                            <h1>{displayProjectName} · 评审、校验与交付</h1>
                        </div>
                    </div>
                    <ErrorBox error={error} onClose={() => setError('')} />
                    <PrdDeliveryPanel
                        api={api}
                        projectId={projectId}
                        canEdit={data.can_edit}
                        defaultTemplateId={data.workspace.word_template_id}
                        onJumpToIssue={jumpToIssue}
                        onRefreshWorkspace={() => void reload()}
                    />
                </div>
            ) : (
                <PrdEditorShell
                    view={shellView}
                    onViewChange={setShellView}
                    wide={wide}
                    onWideChange={setWide}
                    tocCollapsed={tocCollapsed}
                    onTocCollapsedChange={setTocCollapsed}
                    projectBar={projectBarNode}
                    requirementBar={
                        <div className="prd-req-heading">
                            <TocBreadcrumb
                                key={activeToc?.id}
                                path={activeTocBreadcrumbPath}
                                onSelect={handleSelectTocRow}
                            />
                            {requirementBarNode}
                        </div>
                    }
                    toolbar={toolbarNode}
                    toc={tocNode}
                    referencePanel={referencePanelNode}
                    statusBar={statusBarNode}
                    onEscapeOverlay={() => {
                        if (tocDragRef.current || pendingTocDragRef.current?.activated) {
                            cancelTocDrag();
                            return true;
                        }
                        if (openTocMenuId) {
                            setOpenTocMenuId(null);
                            return true;
                        }
                        if (showProjectTabMenu) {
                            setShowProjectTabMenu(false);
                            return true;
                        }
                        if (showProjectMoreMenu) {
                            setShowProjectMoreMenu(false);
                            return true;
                        }
                        return false;
                    }}
                >
                    <div className="prd-shell-doc-alerts">
                        {returnFromDeliveryIssue && (
                            <div className="prd-delivery-return-banner" data-testid="prd-delivery-return-banner" role="status">
                                <div className="prd-delivery-return-info">
                                    <AlertTriangle size={14} />
                                    <span>
                                        正在处理交付阻断项：<b>[{returnFromDeliveryIssue.code}]</b> {returnFromDeliveryIssue.message}
                                    </span>
                                </div>
                                <div className="prd-inline-actions">
                                    <Button
                                        type="button"
                                        kind="primary"
                                        data-testid="prd-return-to-delivery-btn"
                                        onClick={() => void returnToDeliveryFromIssue()}
                                    >
                                        <ArrowLeft size={13} />
                                        返回评审交付
                                    </Button>
                                    <button
                                        type="button"
                                        className="prd-banner-dismiss-btn"
                                        aria-label="关闭返回提示"
                                        onClick={() => setReturnFromDeliveryIssue(null)}
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            </div>
                        )}
                        <ErrorBox error={error} onClose={() => setError('')} />
                        {itemSession.status === 'conflict' && itemDetail && (
                            <div className="prd-version-conflict-banner" role="alert" data-testid="prd-item-conflict-banner">
                                <div>
                                    <strong>服务端已有更新</strong>
                                    <span style={{ marginLeft: 8 }}>
                                        {itemSession.errorMessage || '该条目已被其他会话修改，你的本地输入已保留。'}
                                    </span>
                                </div>
                                <div className="prd-inline-actions">
                                    <Button
                                        type="button"
                                        onClick={() => setShellView('compare')}
                                    >
                                        <GitCompare size={13} />
                                        对照查看
                                    </Button>
                                    <Button
                                        type="button"
                                        kind="primary"
                                        onClick={() => void loadItemDetail(itemDetail.item.id)}
                                    >
                                        <RefreshCw size={13} />
                                        重新加载最新内容
                                    </Button>
                                </div>
                            </div>
                        )}
                        {sectionSession.status === 'conflict' && activeToc?.node_kind === 'section' && (
                            <div className="prd-version-conflict-banner" role="alert" data-testid="prd-section-conflict-banner">
                                <div>
                                    <strong>服务端已有更新</strong>
                                    <span style={{ marginLeft: 8 }}>
                                        {sectionSession.errorMessage || '该自由章节已被其他会话修改，你的本地输入已保留。'}
                                    </span>
                                </div>
                                <div className="prd-inline-actions">
                                    <Button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void inspectLatestFreeSection()}
                                    >
                                        <Eye size={13} />
                                        查看最新内容
                                    </Button>
                                    <Button
                                        type="button"
                                        kind="primary"
                                        disabled={busy}
                                        onClick={() => void reloadLatestFreeSection()}
                                    >
                                        <RefreshCw size={13} />
                                        重新加载最新内容
                                    </Button>
                                </div>
                            </div>
                        )}
                        {itemSession.status === 'error' && itemSession.errorMessage && (
                            <ErrorBox error={itemSession.errorMessage} onClose={() => itemSession.clearError()} />
                        )}
                        {sectionSession.status === 'error' && sectionSession.errorMessage && (
                            <ErrorBox error={sectionSession.errorMessage} onClose={() => sectionSession.clearError()} />
                        )}
                    </div>

                    {!activeToc ? (
                        <div className="prd-shell-empty-state">
                            <Empty title="请在左侧选择章节或需求条目">
                                选中预设章节可编写项目概述/架构正文，选中需求条目可编辑三节结构与项目定制内容。
                            </Empty>
                            {data.can_edit && (
                                <div className="prd-inline-actions" style={{ justifyContent: 'center', marginTop: 12 }}>
                                    <Button type="button" kind="primary" onClick={() => void openAdoptModal()}>
                                        <CheckSquare size={14} />
                                        选配标准需求
                                    </Button>
                                    <Button type="button" onClick={() => setShowCustom(true)}>
                                        <FilePlus2 size={14} />
                                        新增项目专属需求
                                    </Button>
                                </div>
                            )}
                        </div>
                    ) : activeToc.node_kind === 'section' ? (
                        <div className={`prd-doc-editor-root ${wide ? 'prd-doc-wide' : ''} ${data.can_edit ? 'is-editable' : 'is-readonly'}`}>
                            <div className="prd-doc-flow" data-testid="prd-free-section-flow">
                                <section className="prd-doc-section">
                                    <h4 className="prd-doc-section-title" contentEditable={false}>
                                        章节正文
                                    </h4>
                                    <PrdRichEditor
                                        key={`sec-${activeToc.id}`}
                                        identity={`sec-${activeToc.id}`}
                                        entityKey={currentEntityKey}
                                        value={sectionSession.value.free_content}
                                        onChange={(doc) =>
                                            sectionSession.updateValue((prev) => ({ ...prev, free_content: doc }))
                                        }
                                        editable={data.can_edit && !sectionSession.isSaving}
                                        uploadScope={{ kind: 'project', id: projectId }}
                                        label="章节正文"
                                        placeholder={data.can_edit ? '输入自由章节正文内容……' : undefined}
                                        hideToolbar
                                        autoGrow
                                        onFocusEditor={(ed) => {
                                            setActiveEditor(ed);
                                            setActiveSectionLabel('章节正文');
                                        }}
                                        onDestroyEditor={(ed) => {
                                            setActiveEditor((prev) => (prev === ed ? null : prev));
                                        }}
                                        onUploadingChange={setImageUploading}
                                    />
                                </section>
                            </div>
                        </div>
                    ) : detailLoading && !itemDetail ? (
                        <Busy />
                    ) : itemDetail ? (
                        <PrdDocumentEditor
                            entityKey={currentEntityKey}
                            values={{
                                preconditions: itemSession.value.preconditions,
                                description: itemSession.value.description,
                                constraints: itemSession.value.constraints,
                            }}
                            editable={data.can_edit}
                            uploadScope={{ kind: 'project', id: projectId }}
                            disabled={itemSession.isSaving}
                            wide={wide}
                            showToolbar={false}
                            onSectionChange={handleSectionChange}
                            onActiveEditorChange={(ed, label) => {
                                setActiveEditor(ed);
                                setActiveSectionLabel(label);
                            }}
                            onUploadingChange={setImageUploading}
                            flowTestId="prd-unified-doc-flow"
                        />
                    ) : (
                        <Busy />
                    )}
                </PrdEditorShell>
            )}

            {tocRemoval && removalNode && (
                <Modal title={`移除目录章节「${removalNode.title}」`} onClose={() => setTocRemoval(null)}>
                    <div data-testid={tocRemoval.offerDelete ? 'toc-delete-branch-modal' : 'toc-unwrap-modal'}>
                        <p>
                            本章节有 {removalChildren.length} 个直接子节点，包含 {removalDescendants.filter((child) => child.node_kind === 'requirement').length} 条下级需求。
                        </p>
                        <p>
                            仅移除本层时，直接子节点将按原顺序上提到「{removalParentTitle ?? '顶层目录'}」，
                            占据本章节原来的位置，全部后代需求随所在子节点保留。
                        </p>
                        {removalHasContent && (
                            <p><strong>本层包含自由正文。仅移除本层时，本层正文将被丢弃，下级所有内容完整保留。</strong></p>
                        )}
                        <div className="form-footer">
                            <Button onClick={() => setTocRemoval(null)}>取消</Button>
                            {tocRemoval.offerDelete && (
                                <Button kind="danger-quiet" disabled={busy} onClick={() => void removeTocNode(removalNode, 'delete', removalDescendants)}>
                                    删除本层及全部下级
                                </Button>
                            )}
                            <Button kind="primary" disabled={busy} onClick={() => void removeTocNode(removalNode, 'unwrap', removalChildren)}>
                                仅移除本层（保留下级上提）
                            </Button>
                        </div>
                    </div>
                </Modal>
            )}

            {latestSectionPreview && (
                <Modal
                    title={`自由章节最新内容：${latestSectionPreview.title}`}
                    onClose={() => setLatestSectionPreview(null)}
                >
                    <div data-testid="prd-section-latest-modal">
                        <Field label="章节标题">
                            <input value={latestSectionPreview.title} disabled />
                        </Field>
                        <Field label="章节正文">
                            <PrdRichEditor
                                key={`sec-preview-${latestSectionPreview.id}-${latestSectionPreview.updated_at}`}
                                identity={`sec-preview-${latestSectionPreview.id}-${latestSectionPreview.updated_at}`}
                                entityKey={`sec-preview-${latestSectionPreview.id}`}
                                value={latestSectionPreview.free_content}
                                editable={false}
                                hideToolbar
                                autoGrow
                                label="最新章节正文预览"
                            />
                        </Field>
                        <div className="form-footer">
                            <Button type="button" onClick={() => setLatestSectionPreview(null)}>
                                关闭并返回继续编辑
                            </Button>
                        </div>
                    </div>
                </Modal>
            )}

            {showPendingModal && itemDetail && (
                <Modal title="待确认事项" onClose={() => setShowPendingModal(false)}>
                    <div data-testid="prd-pending-modal">
                        <Field label="待确认事项（每行一条，正式交付前须清空）">
                            <textarea
                                rows={5}
                                aria-label="待确认事项"
                                value={itemSession.value.pending_text}
                                onChange={(e) =>
                                    itemSession.updateValue((prev) => ({ ...prev, pending_text: e.target.value }))
                                }
                                disabled={!data.can_edit}
                                placeholder="每行输入一条待确认问题…"
                            />
                        </Field>
                        <div className="form-footer">
                            <Button type="button" kind="primary" onClick={() => setShowPendingModal(false)}>
                                完成
                            </Button>
                        </div>
                    </div>
                </Modal>
            )}

            {showAdopt && (
                <Modal title="跨产品线选配标准需求" onClose={() => !busy && setShowAdopt(false)}>
                    <PrdRequirementTreeSelect
                        requirements={stdReqs}
                        productLines={stdLines}
                        selectedIds={pickedReqIds}
                        alreadyAdoptedIds={alreadyAdoptedReqIds}
                        onChange={(next) => {
                            setPickedReqIds(next);
                            refreshAdoptSelection({ ...adoptSelectionPayload, requirement_ids: next });
                        }}
                        versionOverrides={pickedVersionOverrides}
                        onVersionOverridesChange={(next) => {
                            setPickedVersionOverrides(next);
                            refreshAdoptSelection({
                                ...adoptSelectionPayload,
                                version_overrides: Object.keys(next).length ? next : undefined,
                            });
                        }}
                        disabled={busy}
                    />
                    <Field label="插入章节">
                        <select aria-label="插入章节" value={adoptParentId} disabled={busy} onChange={(event) => {
                            setAdoptParentId(event.target.value);
                            refreshAdoptSelection({ ...adoptSelectionPayload, parent_toc_id: event.target.value || undefined });
                        }}>
                            <option value="">按标准需求层级生成目录</option>
                            {data.toc.filter((node) => node.node_kind === 'section').map((node) => (
                                <option key={node.id} value={node.id}>{(ancestorTitlesById.get(node.id) ?? [node.title]).join(' / ')}</option>
                            ))}
                        </select>
                    </Field>
                    {adoptMessage && <p role="status">{adoptMessage}</p>}
                    <div className="prd-inline-actions" style={{ margin: '10px 0' }}>
                        <Button type="button" disabled={busy || !pickedReqIds.length} onClick={() => void runAdoptPreview(adoptPreview?.plan_digest || needsAdoptReview ? confirmedDeps : undefined)}>
                            预览纳入范围 ({pickedReqIds.length})
                        </Button>
                    </div>
                    {adoptPreview && (
                        <div className="prd-diff-box">
                            <AdoptPlan preview={adoptPreview} toc={tocById} />
                            <div>
                                <b>拟纳入 ({adoptPreview.to_adopt.length})：</b>
                                {adoptPreview.to_adopt.map((x) => `${x.title}(v${x.version_no})`).join('、') || '无'}
                            </div>
                            {!!adoptPreview.duplicates.length && (
                                <div>
                                    <b>自动去重 ({adoptPreview.duplicates.length})：</b>
                                    {adoptPreview.duplicates.map((x) => x.title).join('、')}
                                </div>
                            )}
                            {adoptPreview.section_conflicts?.map((conflict) => (
                                <Field key={conflict.choice_id} label={`同名章节「${conflict.title}」`}>
                                    <select aria-label={`选择如何处理同名章节 ${conflict.title}`}
                                        value="" disabled={busy}
                                        onChange={(event) => {
                                            const choices = { ...sectionChoices, [conflict.choice_id]: event.target.value };
                                            setSectionChoices(choices);
                                            setNeedsAdoptReview(true);
                                            void runAdoptPreview(confirmedDeps, '', choices);
                                        }}>
                                        <option value="" disabled>选择复用或新建</option>
                                        <option value="create">新建同名章节</option>
                                        {conflict.node_ids.map((id) => (
                                            <option key={id} value={id}>
                                                复用 {ancestorTitlesById.get(id)?.join(' / ') || conflict.title}（{id}）
                                            </option>
                                        ))}
                                    </select>
                                </Field>
                            ))}
                            {!!adoptDependencyOptions.length && (
                                <div style={{ marginTop: 6 }}>
                                    <b>建议一并纳入的依赖项（请勾选确认）：</b>
                                    {adoptDependencyOptions.map((d) => (
                                        <label key={d.requirement_id} style={{ display: 'block' }}>
                                            <input
                                                type="checkbox"
                                                checked={confirmedDeps.includes(d.requirement_id)}
                                                disabled={busy}
                                                onChange={(event) => {
                                                    const next = event.target.checked
                                                        ? [...confirmedDeps, d.requirement_id]
                                                        : confirmedDeps.filter((id) => id !== d.requirement_id);
                                                    setConfirmedDeps(next);
                                                    if (adoptPreview.plan_digest) {
                                                        setNeedsAdoptReview(true);
                                                        void runAdoptPreview(next);
                                                    }
                                                }}
                                            />{' '}
                                            {d.req_code} · {d.title} ({d.product_line_name} v{d.version_no})
                                        </label>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    <div className="form-footer" style={{ marginTop: 12 }}>
                        <Button type="button" onClick={() => setShowAdopt(false)}>
                            取消
                        </Button>
                        <Button kind="primary" disabled={busy || !pickedReqIds.length || needsAdoptReview || Boolean(adoptPreview?.section_conflicts?.length)} onClick={() => void commitAdopt()}>
                            确认纳入项目
                        </Button>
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
                            <Button type="button" disabled={busy} onClick={() => setChildModalParent(null)}>
                                取消
                            </Button>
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

            {moveModalNode && (
                <Modal
                    title={`移动「${moveModalNode.title}」到…`}
                    closeDisabled={tocMoveInFlight}
                    onClose={() => !tocMoveInFlight && setMoveModalNode(null)}
                >
                    <form onSubmit={(e) => void submitMoveToModal(e)} data-testid="toc-move-modal">
                        <Field label="目标父级章节">
                            <select
                                aria-label="目标父级章节"
                                value={moveTargetParentId}
                                onChange={(e) => setMoveTargetParentId(e.target.value)}
                                disabled={tocMoveInFlight}
                            >
                                <option value="">顶层根目录</option>
                                {listValidParentSections(data.toc, moveModalNode.id).map(({ node: sec, depth }) => (
                                    <option key={sec.id} value={sec.id}>
                                        {`${'　'.repeat(depth)}${sec.title}`}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <div className="form-footer">
                            <Button
                                type="button"
                                disabled={tocMoveInFlight}
                                onClick={() => setMoveModalNode(null)}
                            >
                                取消
                            </Button>
                            <Button type="submit" kind="primary" disabled={tocMoveInFlight}>
                                确认移动
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showCustom && (
                <Modal title="新增项目专属需求" onClose={() => !busy && setShowCustom(false)}>
                    <form onSubmit={createCustomItem}>
                        <Field label="子功能名称">
                            <input
                                required
                                value={customTitle}
                                onChange={(e) => setCustomTitle(e.target.value)}
                                placeholder="如：客户专属审批单导出"
                            />
                        </Field>
                        <Field label="实现状态">
                            <select
                                value={customImpl}
                                onChange={(e) => setCustomImpl(e.target.value as ImplementationStatus)}
                            >
                                <option value="implemented">已实现</option>
                                <option value="pending_confirmation">待确认</option>
                                <option value="not_developed">未开发</option>
                            </select>
                        </Field>
                        <div className="form-footer">
                            <Button type="button" onClick={() => setShowCustom(false)}>
                                取消
                            </Button>
                            <Button type="submit" kind="primary" disabled={busy}>
                                创建并编辑
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showBatchReplace && (
                <Modal
                    title="跨需求批量替换"
                    className="prd-replace-modal"
                    closeDisabled={busy}
                    onClose={() => !busy && setShowBatchReplace(false)}
                >
                    <div className="prd-batch-replace-modal" data-testid="prd-batch-replace-modal">
                        <div className="prd-replace-controls">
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
                        </div>

                        {replacePreview && (
                            <div className="prd-replace-preview" data-testid="prd-replace-preview">
                                <div className="prd-replace-summary">
                                    <span>
                                        共命中 <b>{replacePreview.total_matches}</b> 处，涉及{' '}
                                        <b>{replacePreview.matched_items.length}</b> 条需求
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
                                    <p className="muted" style={{ margin: '10px 0' }}>
                                        未在项目需求正文中找到匹配内容。
                                    </p>
                                ) : (
                                    <div className="prd-replace-preview-list prd-replace-list prd-thin-scroll" data-testid="prd-replace-preview-list">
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
                                                                    {AI_SECTION_LABELS[s.section as keyof typeof AI_SECTION_LABELS] ||
                                                                        s.section}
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
                            <Button type="button" disabled={busy} onClick={() => setShowBatchReplace(false)}>
                                取消
                            </Button>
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
                    targetTitle={itemSession.value.title || itemDetail.item.title}
                    draftOverrides={{
                        title: itemSession.value.title,
                        preconditions: itemSession.value.preconditions,
                        description: itemSession.value.description,
                        constraints: itemSession.value.constraints,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        // Guard against stale AI response after switching entity
                        if (currentEntityKeyRef.current !== capturedEntityKeyForAi) return;
                        itemSession.updateValue((prev) => ({
                            ...prev,
                            preconditions: payload.sections.preconditions ?? prev.preconditions,
                            description: payload.sections.description ?? prev.description,
                            constraints: payload.sections.constraints ?? prev.constraints,
                            pending_text: payload.pendingItems.length
                                ? mergePendingLines(prev.pending_text, payload.pendingItems)
                                : prev.pending_text,
                        }));
                        setNotice('已将 AI 补写建议写入编辑区，请核对后点击「保存」提交。');
                    }}
                />
            )}
        </div>
    );
}
