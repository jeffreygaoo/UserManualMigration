import { getSubmodulePath } from './PrdPathEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { Badge, Button } from '../ui';
import type { PrdProductLine, PrdRequirementSummary } from './types';
import { IMPL_LABELS } from './types';
import './prd.css';

type TreeBranchNode = {
    key: string;
    label: string;
    kind: 'line' | 'module' | 'submodule';
    leafIds: string[];
    children: TreeBranchNode[];
    leaves: PrdRequirementSummary[];
};

function TriStateCheckbox({
    checked,
    indeterminate,
    disabled,
    ariaLabel,
    onChange,
}: {
    checked: boolean;
    indeterminate: boolean;
    disabled?: boolean;
    ariaLabel: string;
    onChange: (nextChecked: boolean) => void;
}) {
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (ref.current) {
            ref.current.indeterminate = indeterminate;
        }
    }, [indeterminate]);

    return (
        <input
            ref={ref}
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-label={ariaLabel}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onChange(e.target.checked)}
        />
    );
}

function buildSubmodules(requirements: PrdRequirementSummary[], prefix: string[], depth: number): TreeBranchNode[] {
    const groups = new Map<string, PrdRequirementSummary[]>();
    for (const requirement of requirements) {
        const segment = getSubmodulePath(requirement)[depth];
        if (segment === undefined) continue;
        const group = groups.get(segment) ?? [];
        group.push(requirement);
        groups.set(segment, group);
    }

    return Array.from(groups, ([label, group]) => {
        const path = [...prefix, label];
        return {
            key: `sub:${JSON.stringify(path)}`,
            label,
            kind: 'submodule',
            leafIds: group.map((r) => r.id),
            children: buildSubmodules(group, path, depth + 1),
            leaves: group.filter((r) => getSubmodulePath(r).length === depth + 1),
        };
    });
}

export function buildRequirementTree(requirements: PrdRequirementSummary[]): TreeBranchNode[] {
    const lineMap = new Map<string, { name: string; reqs: PrdRequirementSummary[] }>();
    for (const r of requirements) {
        const lid = r.product_line_id || 'default';
        const lname = r.product_line_name || lid;
        const entry = lineMap.get(lid) || { name: lname, reqs: [] };
        entry.reqs.push(r);
        lineMap.set(lid, entry);
    }

    const result: TreeBranchNode[] = [];
    for (const [lid, lineEntry] of lineMap.entries()) {
        const modMap = new Map<string, PrdRequirementSummary[]>();
        for (const r of lineEntry.reqs) {
            const modName = (r.module_name || '').trim() || '未分组模块';
            const list = modMap.get(modName) || [];
            list.push(r);
            modMap.set(modName, list);
        }

        const modChildren: TreeBranchNode[] = [];
        for (const [modName, modReqs] of modMap.entries()) {
            modChildren.push({
                key: `mod:${lid}::${modName}`,
                label: modName,
                kind: 'module',
                leafIds: modReqs.map((r) => r.id),
                children: buildSubmodules(modReqs, [lid, modName], 0),
                leaves: modReqs.filter((r) => getSubmodulePath(r).length === 0),
            });
        }

        result.push({
            key: `line:${lid}`,
            label: lineEntry.name,
            kind: 'line',
            leafIds: lineEntry.reqs.map((r) => r.id),
            children: modChildren,
            leaves: [],
        });
    }

    return result;
}

function collectBranchKeys(nodes: TreeBranchNode[]): string[] {
    const keys: string[] = [];
    const walk = (list: TreeBranchNode[]) => {
        for (const n of list) {
            keys.push(n.key);
            walk(n.children);
        }
    };
    walk(nodes);
    return keys;
}

export default function PrdRequirementTreeSelect({
    requirements,
    productLines,
    selectedIds,
    onChange,
    alreadyAdoptedIds,
    versionOverrides,
    onVersionOverridesChange,
    disabled = false,
    emptyText = '当前没有可选的标准需求。',
    maxHeight = 280,
}: {
    requirements: PrdRequirementSummary[];
    productLines?: PrdProductLine[];
    selectedIds: string[];
    onChange: (nextIds: string[]) => void;
    alreadyAdoptedIds?: string[];
    versionOverrides?: Record<string, string>;
    onVersionOverridesChange?: (next: Record<string, string>) => void;
    disabled?: boolean;
    emptyText?: string;
    maxHeight?: number;
}) {
    const [lineFilter, setLineFilter] = useState('');
    const [query, setQuery] = useState('');
    const [hideAdopted, setHideAdopted] = useState(false);
    const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

    const adoptedSet = useMemo(() => new Set(alreadyAdoptedIds || []), [alreadyAdoptedIds]);

    const lineOptions = useMemo(() => {
        if (productLines && productLines.length) {
            return productLines.map((l) => ({ id: l.id, name: l.name }));
        }
        const seen = new Map<string, string>();
        for (const r of requirements) {
            if (!seen.has(r.product_line_id)) {
                seen.set(r.product_line_id, r.product_line_name || r.product_line_id);
            }
        }
        return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
    }, [productLines, requirements]);

    const filteredReqs = useMemo(() => {
        const q = query.trim().toLowerCase();
        return requirements.filter((r) => {
            if (lineFilter && r.product_line_id !== lineFilter) return false;
            if (hideAdopted && adoptedSet.has(r.id)) return false;
            if (!q) return true;
            const haystack = `${r.req_code} ${r.title} ${r.module_name} ${r.submodule_name} ${r.product_line_name}`.toLowerCase();
            return haystack.includes(q);
        });
    }, [requirements, lineFilter, query, hideAdopted, adoptedSet]);

    const tree = useMemo(() => buildRequirementTree(filteredReqs), [filteredReqs]);
    const allBranchKeys = useMemo(() => collectBranchKeys(tree), [tree]);

    // Default expand top-level product lines on initial load
    useEffect(() => {
        if (!tree.length) return;
        setExpandedKeys((prev) => {
            if (prev.size > 0) return prev;
            return new Set(tree.map((n) => n.key));
        });
    }, [tree]);

    const isSearching = query.trim().length > 0;
    const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
    const visibleIds = useMemo(
        () => filteredReqs.filter((r) => !adoptedSet.has(r.id)).map((r) => r.id),
        [filteredReqs, adoptedSet],
    );

    function toggleIds(ids: string[], checked: boolean) {
        const next = new Set(selectedIds);
        for (const id of ids) {
            if (checked && adoptedSet.has(id)) continue;
            if (checked) next.add(id);
            else next.delete(id);
        }
        onChange(Array.from(next));
        if (!checked && versionOverrides && onVersionOverridesChange) {
            let changed = false;
            const nextOverrides = { ...versionOverrides };
            for (const id of ids) {
                if (id in nextOverrides) {
                    delete nextOverrides[id];
                    changed = true;
                }
            }
            if (changed) onVersionOverridesChange(nextOverrides);
        }
    }

    function toggleExpand(key: string) {
        setExpandedKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }

    function selectAllVisible() {
        toggleIds(visibleIds, true);
    }

    function clearSelection() {
        onChange([]);
        if (versionOverrides && onVersionOverridesChange && Object.keys(versionOverrides).length > 0) {
            onVersionOverridesChange({});
        }
    }

    function expandAll() {
        setExpandedKeys(new Set(allBranchKeys));
    }

    function collapseAll() {
        setExpandedKeys(new Set());
    }

    function handleVersionChange(req: PrdRequirementSummary, nextVersionId: string, latestVersionId: string) {
        if (!onVersionOverridesChange) return;
        const next = { ...(versionOverrides || {}) };
        if (!nextVersionId || nextVersionId === latestVersionId) {
            delete next[req.id];
        } else {
            next[req.id] = nextVersionId;
        }
        onVersionOverridesChange(next);
    }

    function renderLeaf(r: PrdRequirementSummary, depth: number) {
        const isAdopted = adoptedSet.has(r.id);
        const checked = !isAdopted && selectedSet.has(r.id);
        const publishedVersions = (r.published_versions || [])
            .slice()
            .sort((a, b) => b.version_no - a.version_no);
        const latestVersionId = r.latest_version_id || publishedVersions[0]?.id || '';
        const canPickVersion = checked && Boolean(onVersionOverridesChange) && publishedVersions.length > 1;
        const selectedVersionId = versionOverrides?.[r.id] || latestVersionId;
        const isNonLatest = Boolean(
            canPickVersion && selectedVersionId && latestVersionId && selectedVersionId !== latestVersionId,
        );

        return (
            <div
                key={r.id}
                className={`prd-tree-leaf ${checked ? 'selected' : ''} ${isAdopted ? 'prd-tree-leaf-adopted' : ''}`}
                data-adopted={isAdopted ? 'true' : undefined}
                style={{ paddingLeft: 10 + depth * 18 }}
            >
                <label
                    className="prd-tree-leaf-check"
                    title={isAdopted ? '当前项目已纳入此标准需求' : undefined}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, cursor: isAdopted ? 'not-allowed' : 'pointer' }}
                >
                    <input
                        type="checkbox"
                        checked={isAdopted || checked}
                        disabled={disabled || isAdopted}
                        aria-label={`选择 ${r.req_code} ${r.title}`}
                        onChange={(e) => toggleIds([r.id], e.target.checked)}
                    />
                    <span className="prd-tree-leaf-main">
                        <b>{r.req_code} · {r.title}</b>
                    </span>
                </label>
                <span className="prd-tree-leaf-meta">
                    {isAdopted && (
                        <Badge tone="neutral" data-testid={`adopted-badge-${r.id}`}>
                            已纳入
                        </Badge>
                    )}
                    {canPickVersion ? (
                        <span className="prd-tree-version-wrap">
                            <select
                                className="prd-tree-version-select"
                                aria-label={`选择 ${r.req_code} 版本`}
                                data-testid={`version-select-${r.id}`}
                                value={selectedVersionId}
                                disabled={disabled}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => handleVersionChange(r, e.target.value, latestVersionId)}
                            >
                                {publishedVersions.map((v) => (
                                    <option key={v.id} value={v.id}>
                                        v{v.version_no}{v.id === latestVersionId ? ' (最新)' : ''}
                                    </option>
                                ))}
                            </select>
                            {isNonLatest && (
                                <span className="prd-tree-nonlatest-badge" data-testid={`non-latest-${r.id}`}>
                                    非最新
                                </span>
                            )}
                        </span>
                    ) : (
                        <span>v{r.latest_version_no}</span>
                    )}
                    <Badge tone={r.implementation_status === 'implemented' ? 'green' : r.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>
                        {IMPL_LABELS[r.implementation_status]}
                    </Badge>
                </span>
            </div>
        );
    }

    function renderBranch(node: TreeBranchNode, depth: number) {
        const selectableLeafIds = node.leafIds.filter((id) => !adoptedSet.has(id));
        const adoptedCount = node.leafIds.length - selectableLeafIds.length;
        const total = selectableLeafIds.length;
        const selectedCount = selectableLeafIds.reduce((acc, id) => acc + (selectedSet.has(id) ? 1 : 0), 0);
        const allChecked = total > 0 && selectedCount === total;
        const indeterminate = selectedCount > 0 && selectedCount < total;
        const open = isSearching || expandedKeys.has(node.key);

        return (
            <div key={node.key} className="prd-tree-branch">
                <div
                    className={`prd-tree-node prd-tree-node-${node.kind}`}
                    style={{ paddingLeft: 6 + depth * 18 }}
                    onClick={() => toggleExpand(node.key)}
                >
                    <button
                        type="button"
                        className="prd-tree-caret"
                        aria-label={open ? `收起 ${node.label}` : `展开 ${node.label}`}
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(node.key);
                        }}
                    >
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    <TriStateCheckbox
                        checked={allChecked}
                        indeterminate={indeterminate}
                        disabled={disabled || total === 0}
                        ariaLabel={`勾选 ${node.label}`}
                        onChange={(checked) => toggleIds(selectableLeafIds, checked)}
                    />
                    <span className="prd-tree-label">{node.label}</span>
                    <span className="prd-tree-count" data-testid={`tree-count-${node.key}`}>
                        {total > 0 ? `${selectedCount}/${total}` : '已全纳入'}
                        {adoptedCount > 0 && total > 0 && (
                            <span className="prd-tree-adopted-hint">· 已纳{adoptedCount}</span>
                        )}
                    </span>
                </div>
                {open && (
                    <div className="prd-tree-children">
                        {node.children.map((child) => renderBranch(child, depth + 1))}
                        {node.leaves.map((leaf) => renderLeaf(leaf, depth + 1))}
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="prd-tree-select" data-testid="prd-requirement-tree-select">
            <div className="prd-tree-toolbar">
                <select
                    aria-label="按产品线筛选"
                    value={lineFilter}
                    disabled={disabled}
                    onChange={(e) => setLineFilter(e.target.value)}
                >
                    <option value="">全部产品线</option>
                    {lineOptions.map((l) => (
                        <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                </select>
                <label className="prd-tree-search">
                    <Search size={14} />
                    <input
                        placeholder="搜索编号、标题、模块或子模块"
                        value={query}
                        disabled={disabled}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                </label>
                <div className="prd-inline-actions" style={{ gap: 6 }}>
                    {adoptedSet.size > 0 && (
                        <label className="prd-tree-hide-adopted">
                            <input
                                type="checkbox"
                                checked={hideAdopted}
                                disabled={disabled}
                                onChange={(e) => setHideAdopted(e.target.checked)}
                            />
                            <span>隐藏已纳入</span>
                        </label>
                    )}
                    <Button type="button" disabled={disabled || !visibleIds.length} onClick={selectAllVisible}>
                        全选当前结果
                    </Button>
                    <Button type="button" disabled={disabled || !selectedIds.length} onClick={clearSelection}>
                        清空
                    </Button>
                    <Button type="button" disabled={disabled || !allBranchKeys.length} onClick={expandAll}>
                        全部展开
                    </Button>
                    <Button type="button" disabled={disabled || !allBranchKeys.length} onClick={collapseAll}>
                        全部收起
                    </Button>
                    <span className="prd-tree-selected-counter" data-testid="tree-selected-count">
                        已选 {selectedIds.length} 条
                    </span>
                </div>
            </div>

            {!requirements.length ? (
                <p className="muted" style={{ fontSize: 12, margin: '8px 0' }}>{emptyText}</p>
            ) : !tree.length ? (
                <p className="muted" style={{ fontSize: 12, margin: '8px 0' }}>没有匹配筛选条件的标准需求。</p>
            ) : (
                <div className="prd-tree-body" style={{ maxHeight }}>
                    {tree.map((node) => renderBranch(node, 0))}
                </div>
            )}
        </div>
    );
}
