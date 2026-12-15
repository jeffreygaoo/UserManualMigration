import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent as ReactKeyboardEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
} from 'react';
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';

export type PrdShellView = 'normal' | 'focus' | 'compare';

export const PRD_TOC_WIDTH_KEY = 'mf_prd_toc_width';
export const PRD_TOC_DEFAULT_WIDTH = 280;
export const PRD_TOC_MIN_WIDTH = 220;
export const PRD_TOC_MAX_WIDTH = 420;
export const PRD_TOC_COLLAPSED_WIDTH = 40;
export const PRD_TOC_KEYBOARD_STEP = 8;
export const PRD_MIN_EDITOR_WIDTH = 760;
export const PRD_DEFAULT_REF_WIDTH = 360;
export const PRD_COMPACT_BREAKPOINT = 1100;
export const PRD_MOBILE_BREAKPOINT = 768;
export const PRD_SPLITTER_WIDTH = 10;

export function clampTocWidth(raw: number): number {
    if (!Number.isFinite(raw)) return PRD_TOC_DEFAULT_WIDTH;
    return Math.min(PRD_TOC_MAX_WIDTH, Math.max(PRD_TOC_MIN_WIDTH, Math.round(raw)));
}

export function readStoredTocWidth(): number {
    try {
        const raw = window.localStorage.getItem(PRD_TOC_WIDTH_KEY);
        if (!raw) return PRD_TOC_DEFAULT_WIDTH;
        const parsed = Number(raw);
        return clampTocWidth(parsed);
    } catch {
        return PRD_TOC_DEFAULT_WIDTH;
    }
}

export function writeStoredTocWidth(width: number): void {
    try {
        window.localStorage.setItem(PRD_TOC_WIDTH_KEY, String(clampTocWidth(width)));
    } catch {
        // ignore storage failures
    }
}

export type ComputedShellLayout = {
    isMobile: boolean;
    isCompact: boolean;
    showTocInline: boolean;
    showTocCollapsedRail: boolean;
    tocAsOverlay: boolean;
    showRefInline: boolean;
    refAsOverlay: boolean;
    effectiveTocWidth: number;
    effectiveRefWidth: number;
};

export function computeShellLayout(params: {
    containerWidth: number;
    view: PrdShellView;
    userTocCollapsed: boolean;
    tocWidth: number;
    hasToc: boolean;
    hasReference: boolean;
    refWidth?: number;
}): ComputedShellLayout {
    const {
        containerWidth,
        view,
        userTocCollapsed,
        tocWidth,
        hasToc,
        hasReference,
        refWidth = PRD_DEFAULT_REF_WIDTH,
    } = params;

    const width = containerWidth > 0 ? containerWidth : 1440;
    const isMobile = width < PRD_MOBILE_BREAKPOINT;
    const isCompact = width < PRD_COMPACT_BREAKPOINT;
    const clampedToc = clampTocWidth(tocWidth);

    if (view === 'focus') {
        return {
            isMobile,
            isCompact,
            showTocInline: false,
            showTocCollapsedRail: false,
            tocAsOverlay: false,
            showRefInline: false,
            refAsOverlay: false,
            effectiveTocWidth: 0,
            effectiveRefWidth: 0,
        };
    }

    const wantCompare = view === 'compare' && hasReference;

    if (isMobile) {
        return {
            isMobile: true,
            isCompact: true,
            showTocInline: false,
            showTocCollapsedRail: false,
            tocAsOverlay: hasToc,
            showRefInline: false,
            refAsOverlay: wantCompare,
            effectiveTocWidth: 0,
            effectiveRefWidth: 0,
        };
    }

    // Determine TOC visibility while guaranteeing >= 760px for the editor column
    let tocCollapsed = userTocCollapsed || isCompact;
    let showRefInline = false;
    let refAsOverlay = false;

    if (wantCompare) {
        const neededWithTocAndRef = clampedToc + PRD_SPLITTER_WIDTH + PRD_MIN_EDITOR_WIDTH + refWidth;
        const neededCollapsedTocAndRef =
            (hasToc ? PRD_TOC_COLLAPSED_WIDTH : 0) + PRD_MIN_EDITOR_WIDTH + refWidth;

        if (!tocCollapsed && hasToc && width >= neededWithTocAndRef) {
            showRefInline = true;
        } else if (width >= neededCollapsedTocAndRef) {
            // Space tight: collapse TOC first so editor keeps >= 760px
            tocCollapsed = true;
            showRefInline = true;
        } else {
            // Still tight: collapse TOC and turn compare into overlay drawer
            tocCollapsed = true;
            showRefInline = false;
            refAsOverlay = true;
        }
    } else if (hasToc && !tocCollapsed) {
        if (width < clampedToc + PRD_SPLITTER_WIDTH + PRD_MIN_EDITOR_WIDTH) {
            tocCollapsed = true;
        }
    }

    const showTocInline = hasToc && !tocCollapsed;
    const showTocCollapsedRail = hasToc && tocCollapsed;

    return {
        isMobile: false,
        isCompact,
        showTocInline,
        showTocCollapsedRail,
        tocAsOverlay: false,
        showRefInline,
        refAsOverlay,
        effectiveTocWidth: showTocInline ? clampedToc : showTocCollapsedRail ? PRD_TOC_COLLAPSED_WIDTH : 0,
        effectiveRefWidth: showRefInline ? refWidth : 0,
    };
}

export interface PrdEditorShellProps {
    view?: PrdShellView;
    defaultView?: PrdShellView;
    onViewChange?: (view: PrdShellView) => void;
    wide?: boolean;
    defaultWide?: boolean;
    onWideChange?: (wide: boolean) => void;
    tocCollapsed?: boolean;
    onTocCollapsedChange?: (collapsed: boolean) => void;
    projectBar?: ReactNode;
    requirementBar?: ReactNode;
    toolbar?: ReactNode;
    toc?: ReactNode;
    referencePanel?: ReactNode;
    statusBar?: ReactNode;
    children: ReactNode;
    onEscapeOverlay?: () => boolean;
    onEscapeDrawer?: () => void;
    scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
    className?: string;
}

export default function PrdEditorShell({
    view: controlledView,
    defaultView = 'normal',
    onViewChange,
    wide: controlledWide,
    defaultWide = false,
    onWideChange,
    tocCollapsed: controlledTocCollapsed,
    onTocCollapsedChange,
    projectBar,
    requirementBar,
    toolbar,
    toc,
    referencePanel,
    statusBar,
    children,
    onEscapeOverlay,
    onEscapeDrawer,
    scrollContainerRef,
    className = '',
}: PrdEditorShellProps) {
    const [uncontrolledView, setUncontrolledView] = useState<PrdShellView>(defaultView);
    const [uncontrolledWide, setUncontrolledWide] = useState<boolean>(defaultWide);
    const [tocWidth, setTocWidth] = useState<number>(() => readStoredTocWidth());
    const [uncontrolledTocCollapsed, setUncontrolledTocCollapsed] = useState<boolean>(false);
    const userTocCollapsed = controlledTocCollapsed ?? uncontrolledTocCollapsed;
    const setUserTocCollapsed = useCallback(
        (next: boolean) => {
            if (controlledTocCollapsed === undefined) {
                setUncontrolledTocCollapsed(next);
            }
            onTocCollapsedChange?.(next);
        },
        [controlledTocCollapsed, onTocCollapsedChange],
    );
    const [tocOverlayOpen, setTocOverlayOpen] = useState<boolean>(false);
    const [resizing, setResizing] = useState<boolean>(false);
    const [containerWidth, setContainerWidth] = useState<number>(() =>
        typeof window !== 'undefined' ? window.innerWidth : 1440,
    );

    const view = controlledView ?? uncontrolledView;
    const wide = controlledWide ?? uncontrolledWide;

    const previousNonFocusViewRef = useRef<PrdShellView>(view === 'focus' ? 'normal' : view);
    const shellRef = useRef<HTMLDivElement | null>(null);
    const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

    const setView = useCallback(
        (next: PrdShellView) => {
            if (next === 'focus' && view !== 'focus') {
                previousNonFocusViewRef.current = view;
            } else if (next !== 'focus') {
                previousNonFocusViewRef.current = next;
            }
            if (controlledView === undefined) {
                setUncontrolledView(next);
            }
            onViewChange?.(next);
        },
        [controlledView, onViewChange, view],
    );

    const exitFocus = useCallback(() => {
        const restore = previousNonFocusViewRef.current === 'focus' ? 'normal' : previousNonFocusViewRef.current;
        setView(restore);
    }, [setView]);

    const toggleWide = useCallback(() => {
        const next = !wide;
        if (controlledWide === undefined) {
            setUncontrolledWide(next);
        }
        onWideChange?.(next);
    }, [controlledWide, onWideChange, wide]);

    // Observe container width via ResizeObserver (temporary narrowing never overwrites localStorage)
    useEffect(() => {
        const el = shellRef.current;
        if (!el) return;

        const updateWidth = (w: number) => {
            if (w > 0) setContainerWidth(w);
        };

        const rect = el.getBoundingClientRect();
        if (rect.width > 0) {
            updateWidth(rect.width);
        }

        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver((entries) => {
                for (const entry of entries) {
                    updateWidth(entry.contentRect.width);
                }
            });
            ro.observe(el);
            return () => ro.disconnect();
        }

        const onResize = () => updateWidth(window.innerWidth);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    const layout = useMemo(
        () =>
            computeShellLayout({
                containerWidth,
                view,
                userTocCollapsed,
                tocWidth,
                hasToc: Boolean(toc),
                hasReference: Boolean(referencePanel),
            }),
        [containerWidth, view, userTocCollapsed, tocWidth, toc, referencePanel],
    );

    // Close TOC overlay if viewport widens back out of mobile
    useEffect(() => {
        if (!layout.tocAsOverlay && tocOverlayOpen) {
            setTocOverlayOpen(false);
        }
    }, [layout.tocAsOverlay, tocOverlayOpen]);

    // Layered Escape handler:
    // 1. Modal dialog ([role="dialog"][aria-modal="true"]) handles its own Esc
    // 2. External overlay callback (if provided and returns true)
    // 3. Compare overlay drawer
    // 4. TOC overlay drawer
    // 5. Focus view -> restore previous view
    // 6. Drawer close callback
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            // Let modal dialogs handle Escape first
            const openModals = document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-prd-shell-overlay="true"])');
            if (openModals.length > 0) return;

            if (onEscapeOverlay?.()) {
                e.preventDefault();
                return;
            }
            if (layout.refAsOverlay && view === 'compare') {
                e.preventDefault();
                setView('normal');
                return;
            }
            if (tocOverlayOpen) {
                e.preventDefault();
                setTocOverlayOpen(false);
                return;
            }
            if (view === 'focus') {
                e.preventDefault();
                exitFocus();
                return;
            }
            if (onEscapeDrawer) {
                e.preventDefault();
                onEscapeDrawer();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [exitFocus, layout.refAsOverlay, onEscapeDrawer, onEscapeOverlay, setView, tocOverlayOpen, view]);

    const handleSplitterKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
        let next: number | null = null;
        if (e.key === 'ArrowLeft') {
            next = clampTocWidth(tocWidth - PRD_TOC_KEYBOARD_STEP);
        } else if (e.key === 'ArrowRight') {
            next = clampTocWidth(tocWidth + PRD_TOC_KEYBOARD_STEP);
        } else if (e.key === 'Home') {
            next = PRD_TOC_MIN_WIDTH;
        } else if (e.key === 'End') {
            next = PRD_TOC_MAX_WIDTH;
        }
        if (next !== null) {
            e.preventDefault();
            setTocWidth(next);
            writeStoredTocWidth(next);
        }
    };

    const handleSplitterPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        dragStartRef.current = { x: e.clientX, startWidth: tocWidth };
        setResizing(true);

        const onMove = (ev: PointerEvent) => {
            if (!dragStartRef.current) return;
            const delta = ev.clientX - dragStartRef.current.x;
            const next = clampTocWidth(dragStartRef.current.startWidth + delta);
            setTocWidth(next);
        };
        const onUp = (ev: PointerEvent) => {
            if (dragStartRef.current) {
                const delta = ev.clientX - dragStartRef.current.x;
                const next = clampTocWidth(dragStartRef.current.startWidth + delta);
                setTocWidth(next);
                writeStoredTocWidth(next);
            }
            dragStartRef.current = null;
            setResizing(false);
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    };

    const shellStyle = {
        '--toc-width': `${layout.effectiveTocWidth}px`,
        '--ref-width': `${layout.effectiveRefWidth}px`,
    } as CSSProperties;

    return (
        <div
            ref={shellRef}
            className={`prd-author-shell ${wide ? 'prd-shell-wide' : ''} ${resizing ? 'prd-resizing' : ''} ${className}`.trim()}
            style={shellStyle}
            data-testid="prd-editor-shell"
            data-view={view}
            data-wide={wide ? 'true' : 'false'}
            data-compact={layout.isCompact ? 'true' : 'false'}
            data-mobile={layout.isMobile ? 'true' : 'false'}
            data-toc-collapsed={layout.showTocCollapsedRail || layout.tocAsOverlay ? 'true' : 'false'}
            data-ref-overlay={layout.refAsOverlay ? 'true' : 'false'}
        >
            {projectBar && view !== 'focus' && (
                <header className="prd-author-project-bar" data-testid="prd-author-project-bar">
                    {projectBar}
                </header>
            )}

            <div className="prd-author-body">
                {layout.showTocInline && toc && (
                    <aside className="prd-author-toc" data-testid="prd-author-toc">
                        {toc}
                    </aside>
                )}

                {layout.showTocCollapsedRail && toc && (
                    <aside className="prd-author-toc-rail" data-testid="prd-author-toc-rail">
                        <button
                            type="button"
                            className="prd-icon-btn"
                            aria-label="展开目录"
                            title="展开目录"
                            onClick={() => {
                                if (layout.isCompact) {
                                    setTocOverlayOpen(true);
                                } else {
                                    setUserTocCollapsed(false);
                                }
                            }}
                        >
                            <PanelLeftOpen size={16} />
                        </button>
                    </aside>
                )}

                {layout.showTocInline && toc && (
                    <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label="调整目录宽度"
                        aria-valuemin={PRD_TOC_MIN_WIDTH}
                        aria-valuemax={PRD_TOC_MAX_WIDTH}
                        aria-valuenow={tocWidth}
                        tabIndex={0}
                        className={`prd-toc-splitter prd-author-splitter ${resizing ? 'active' : ''}`}
                        data-testid="prd-shell-splitter"
                        onPointerDown={handleSplitterPointerDown}
                        onKeyDown={handleSplitterKeyDown}
                    />
                )}

                <main className="prd-author-main">
                    {requirementBar && (
                        <div className="prd-author-req-bar" data-testid="prd-author-req-bar">
                            {layout.tocAsOverlay && toc && (
                                <button
                                    type="button"
                                    className="prd-icon-btn"
                                    aria-label="打开目录"
                                    onClick={() => setTocOverlayOpen(true)}
                                >
                                    <PanelLeftOpen size={16} />
                                </button>
                            )}
                            {requirementBar}
                        </div>
                    )}

                    {toolbar && (
                        <div className="prd-author-toolbar-slot" data-testid="prd-author-toolbar-slot">
                            {toolbar}
                        </div>
                    )}

                    <div
                        ref={scrollContainerRef}
                        className={`prd-doc-scroll prd-thin-scroll ${wide ? 'prd-doc-wide' : ''}`}
                        data-testid="prd-doc-scroll"
                    >
                        {children}
                    </div>
                </main>

                {layout.showRefInline && referencePanel && (
                    <aside className="prd-author-ref" data-testid="prd-author-ref">
                        {referencePanel}
                    </aside>
                )}
            </div>

            {statusBar && (
                <footer className="prd-author-status-bar" data-testid="prd-author-status-bar">
                    {statusBar}
                </footer>
            )}

            {/* Mobile / compact TOC overlay */}
            {tocOverlayOpen && toc && (
                <div
                    className="prd-shell-overlay-backdrop"
                    data-testid="prd-toc-overlay"
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) setTocOverlayOpen(false);
                    }}
                >
                    <aside
                        className="prd-shell-overlay-panel prd-shell-overlay-left"
                        role="dialog"
                        aria-modal="true"
                        aria-label="文档目录"
                        data-prd-shell-overlay="true"
                    >
                        <div className="prd-shell-overlay-head">
                            <strong>文档目录</strong>
                            <button
                                type="button"
                                className="prd-icon-btn"
                                aria-label="关闭目录"
                                onClick={() => setTocOverlayOpen(false)}
                            >
                                <PanelLeftClose size={16} />
                            </button>
                        </div>
                        <div className="prd-shell-overlay-body prd-thin-scroll">{toc}</div>
                    </aside>
                </div>
            )}

            {/* Narrow viewport compare overlay drawer */}
            {layout.refAsOverlay && view === 'compare' && referencePanel && (
                <div
                    className="prd-shell-overlay-backdrop"
                    data-testid="prd-ref-overlay"
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) setView('normal');
                    }}
                >
                    <aside
                        className="prd-shell-overlay-panel prd-shell-overlay-right"
                        role="dialog"
                        aria-modal="true"
                        aria-label="对照参考面板"
                        data-prd-shell-overlay="true"
                    >
                        <div className="prd-shell-overlay-head">
                            <strong>参考对照</strong>
                            <button
                                type="button"
                                className="prd-icon-btn"
                                aria-label="关闭对照面板"
                                onClick={() => setView('normal')}
                            >
                                <X size={16} />
                            </button>
                        </div>
                        <div className="prd-shell-overlay-body prd-thin-scroll">{referencePanel}</div>
                    </aside>
                </div>
            )}

            {/* Expose wide toggle via hidden data attribute for testing/inspection; callers control wide via props */}
            <span data-prd-toggle-wide-ready={typeof toggleWide === 'function' ? 'true' : 'false'} hidden />
        </div>
    );
}
