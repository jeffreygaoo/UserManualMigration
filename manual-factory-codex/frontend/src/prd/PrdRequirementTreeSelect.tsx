import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { Badge, Button } from '../ui';
import type { PrdProductLine, PrdRequirementSummary } from './types';
import { IMPL_LABELS } from './types';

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
            const subMap = new Map<string, PrdRequirementSummary[]>();
            const directLeaves: PrdRequirementSummary[] = [];
            for (const r of modReqs) {
                const subName = (r.submodule_name || '').trim();
                if (subName) {
                    const list = subMap.get(subName) || [];
                    list.push(r);
                    subMap.set(subName, list);
                } else {
                    directLeaves.push(r);
                }
            }

            const subChildren: TreeBranchNode[] = [];
            for (const [subName, subReqs] of subMap.entries()) {
                subChildren.push({
                    key: `sub:${lid}::${modName}::${subName}`,
                    label: subName,
                    kind: 'submodule',
                    leafIds: subReqs.map((r) => r.id),
                    children: [],
                    leaves: subReqs,
                });
            }

            modChildren.push({
                key: `mod:${lid}::${modName}`,
                label: modName,
                kind: 'module',
                leafIds: modReqs.map((r) => r.id),
                children: subChildren,
                leaves: directLeaves,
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
    disabled = false,
    emptyText = '当前没有可选的标准需求。',
    maxHeight = 280,
}: {
    requirements: PrdRequirementSummary[];
    productLines?: PrdProductLine[];
    selectedIds: string[];
    onChange: (nextIds: string[]) => void;
    disabled?: boolean;
    emptyText?: string;
    maxHeight?: number;
}) {
    const [lineFilter, setLineFilter] = useState('');
    const [query, setQuery] = useState('');
    const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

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
            if (!q) return true;
            const haystack = `${r.req_code} ${r.title} ${r.module_name} ${r.submodule_name} ${r.product_line_name}`.toLowerCase();
            return haystack.includes(q);
        });
    }, [requirements, lineFilter, query]);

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
    const visibleIds = useMemo(() => filteredReqs.map((r) => r.id), [filteredReqs]);

    function toggleIds(ids: string[], checked: boolean) {
        const next = new Set(selectedIds);
        for (const id of ids) {
            if (checked) next.add(id);
            else next.delete(id);
        }
        onChange(Array.from(next));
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
    }

    function expandAll() {
        setExpandedKeys(new Set(allBranchKeys));
    }

    function collapseAll() {
        setExpandedKeys(new Set());
    }

    function renderLeaf(r: PrdRequirementSummary, depth: number) {
        const checked = selectedSet.has(r.id);
        return (
            <label
                key={r.id}
                className={`prd-tree-leaf ${checked ? 'selected' : ''}`}
                style={{ paddingLeft: 10 + depth * 18 }}
            >
                <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    aria-label={`选择 ${r.req_code} ${r.title}`}
                    onChange={(e) => toggleIds([r.id], e.target.checked)}
                />
                <span className="prd-tree-leaf-main">
                    <b>{r.req_code} · {r.title}</b>
                    <span className="prd-tree-leaf-meta">
                        <span>v{r.latest_version_no}</span>
                        <Badge tone={r.implementation_status === 'implemented' ? 'green' : r.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>
                            {IMPL_LABELS[r.implementation_status]}
                        </Badge>
                    </span>
                </span>
            </label>
        );
    }

    function renderBranch(node: TreeBranchNode, depth: number) {
        const total = node.leafIds.length;
        const selectedCount = node.leafIds.reduce((acc, id) => acc + (selectedSet.has(id) ? 1 : 0), 0);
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
                        disabled={disabled}
                        ariaLabel={`勾选 ${node.label}`}
                        onChange={(checked) => toggleIds(node.leafIds, checked)}
                    />
                    <span className="prd-tree-label">{node.label}</span>
                    <span className="prd-tree-count" data-testid={`tree-count-${node.key}`}>
                        {selectedCount}/{total}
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
