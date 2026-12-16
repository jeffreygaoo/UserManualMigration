import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type Api } from '../api';
import { newDocumentId } from '../identifiers';
import { Busy, Button, ErrorBox, Modal, useDialog } from '../ui';
import PrdPathEditor, { getPathError, PrdPathPreview } from './PrdPathEditor';
import type {
    PrdTocNode,
    PrdTocNormalizeApplyResult,
    PrdTocNormalizeGroup,
    PrdTocNormalizePreview,
    PrdTocNormalizeUndoResult,
} from './types';

const statusLabels = {
    ready: '可整理',
    needs_confirmation: '需确认',
    conflict: '有冲突',
    skipped: '已跳过',
};

function TocComparisonTree({ label, nodes, group }: {
    label: string;
    nodes: PrdTocNode[];
    group?: PrdTocNormalizeGroup;
}) {
    const target = useRef<HTMLSpanElement>(null);
    const byParent = new Map<string | null, PrdTocNode[]>();
    for (const node of nodes) {
        const siblings = byParent.get(node.parent_id) ?? [];
        siblings.push(node);
        byParent.set(node.parent_id, siblings);
    }
    for (const siblings of byParent.values()) siblings.sort((a, b) => a.position - b.position);

    const targetId = nodes.some((node) => node.id === group?.node_id) ? group?.node_id : group?.conflict_node_id;
    useEffect(() => {
        const row = target.current;
        const pane = row?.closest('.prd-normalize-tree-body');
        if (!row || !pane) return;
        const rowBounds = row.getBoundingClientRect();
        const paneBounds = pane.getBoundingClientRect();
        if (rowBounds.top < paneBounds.top || rowBounds.bottom > paneBounds.bottom) {
            pane.scrollTop += rowBounds.top - paneBounds.top;
        }
    }, [group, targetId]);

    function renderChildren(parentId: string | null) {
        const children = byParent.get(parentId);
        if (!children?.length) return null;
        return (
            <ul>
                {children.map((node) => (
                    <li key={node.id}>
                        <span
                            ref={node.id === targetId ? target : undefined}
                            className={node.id === targetId ? 'is-highlighted' : undefined}
                            aria-current={node.id === targetId ? 'true' : undefined}
                        >{node.title}</span>
                        {renderChildren(node.id)}
                    </li>
                ))}
            </ul>
        );
    }

    return (
        <section className="prd-normalize-tree" aria-label={label}>
            <h3>{label}</h3>
            <div className="prd-normalize-tree-body" tabIndex={0}>
                {renderChildren(null) ?? <div className="muted">暂无章节</div>}
            </div>
        </section>
    );
}

export default function PrdTocNormalizeModal({ api, projectId, onClose, onComplete }: {
    api: Api;
    projectId: string;
    onClose: () => void;
    onComplete: (message: string, result: PrdTocNormalizeApplyResult | PrdTocNormalizeUndoResult) => Promise<void>;
}) {
    const dialog = useDialog();
    const endpoint = `/prd/projects/${projectId}/toc/normalize`;
    const [preview, setPreview] = useState<PrdTocNormalizePreview | null>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [editedPaths, setEditedPaths] = useState<Record<string, string[]>>({});
    const [activeId, setActiveId] = useState('');
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [stale, setStale] = useState(false);
    const applyRequest = useRef<{ signature: string; id: string } | null>(null);

    const loadPreview = useCallback(async (signal?: AbortSignal) => {
        setLoading(true);
        setPreview(null);
        setError('');
        applyRequest.current = null;
        try {
            const result = await api.send<PrdTocNormalizePreview>(`${endpoint}/preview`, 'POST', {}, signal);
            if (signal?.aborted) return;
            setPreview(result);
            setSelectedIds(result.groups.filter((group) => group.default_selected).map((group) => group.group_id));
            setEditedPaths({});
            setActiveId('');
        } catch (e) {
            if (!signal?.aborted) setError((e as Error).message);
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [api, endpoint]);

    useEffect(() => {
        const controller = new AbortController();
        void loadPreview(controller.signal);
        return () => controller.abort();
    }, [loadPreview]);

    const groups = preview?.groups ?? [];
    const activeGroup = groups.find((group) => group.group_id === activeId);
    const selectedGroups = groups.filter((group) => selectedIds.includes(group.group_id));
    const invalidSelection = selectedGroups.some((group) => {
        const path = editedPaths[group.group_id] ?? group.suggested_segments;
        return (path.length < 2 && path[0] !== group.original_title) || Boolean(getPathError(path));
    });
    const undo = preview?.latest_undo;
    const locked = loading || submitting;

    async function handleMutationError(e: unknown) {
        if (e instanceof ApiError && e.status === 409) {
            setStale(true);
            await loadPreview();
        } else {
            setError((e as Error).message);
        }
    }

    async function applySelected() {
        if (!preview || locked || !selectedGroups.length || invalidSelection) return;
        setSubmitting(true);
        setError('');
        try {
            const payload = {
                expected_revision: preview.project_revision,
                plan_digest: preview.plan_digest,
                selected_group_ids: selectedGroups.map((group) => group.group_id),
                decisions: Object.fromEntries(selectedGroups
                    .filter((group) => editedPaths[group.group_id])
                    .map((group) => {
                        const segments = editedPaths[group.group_id].map((segment) => segment.trim());
                        return [group.group_id, segments.length === 1 ? { action: 'keep_single' } : { action: 'apply', segments }];
                    })),
            };
            const signature = JSON.stringify(payload);
            if (applyRequest.current?.signature !== signature) {
                applyRequest.current = { signature, id: newDocumentId() };
            }
            const result = await api.send<PrdTocNormalizeApplyResult>(`${endpoint}/apply`, 'POST', {
                ...payload,
                request_id: applyRequest.current.id,
            });
            await onComplete(`已整理 ${result.applied_count} 组章节`, result);
        } catch (e) {
            await handleMutationError(e);
        } finally {
            setSubmitting(false);
        }
    }

    async function undoLatest() {
        if (!preview || !undo?.can_undo || locked) return;
        setSubmitting(true);
        try {
            const confirmed = await dialog.confirm({
                title: '撤销章节整理',
                message: '确定撤销本次整理并恢复整理前的目录吗？',
                confirmText: '确认撤销',
            });
            if (!confirmed) return;
            setError('');
            const result = await api.send<PrdTocNormalizeUndoResult>(`${endpoint}/undo`, 'POST', {
                history_id: undo.history_id,
                expected_revision: preview.project_revision,
            });
            await onComplete('已撤销本次章节整理', result);
        } catch (e) {
            await handleMutationError(e);
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <Modal title="整理章节层级" className="prd-normalize-modal" closeDisabled={submitting} onClose={onClose}>
            <div className="prd-normalize-body">
                {stale && <p role="status">目录已发生并发变更，请根据最新预览重新确认。</p>}
                <ErrorBox error={error} />
                {loading && <Busy text="正在加载目录预览…" />}
                {!loading && !preview && <Button onClick={() => void loadPreview()}>重新加载预览</Button>}
                {preview && (
                    <>
                        <dl className="prd-normalize-summary">
                            <div><dt>拟拆分章节数</dt><dd>{preview.summary.split_section_count}</dd></div>
                            <div><dt>复用父级数</dt><dd>{preview.summary.reused_parent_count}</dd></div>
                            <div><dt>受影响需求数</dt><dd>{preview.summary.affected_requirement_count}</dd></div>
                            <div><dt>需确认项数</dt><dd>{preview.summary.needs_confirmation_count}</dd></div>
                            <div className={preview.summary.max_depth > 8 ? 'prd-normalize-warning' : undefined}>
                                <dt>最大深度</dt><dd>{preview.summary.max_depth} 级{preview.summary.max_depth > 8 && '（超过 8 级）'}</dd>
                            </div>
                        </dl>
                        {preview.depth_warnings.length > 0 && (
                            <ul className="prd-normalize-warning">
                                {preview.depth_warnings.map((warning, index) => (
                                    <li key={index}>{warning.path.join(' › ') || warning.title}为第 {warning.depth} 级，超出 {warning.overflow} 级</li>
                                ))}
                            </ul>
                        )}
                        <div className="prd-normalize-comparison">
                            <TocComparisonTree label="当前目录" nodes={preview.current_toc} group={activeGroup} />
                            <TocComparisonTree label="建议目录" nodes={preview.suggested_toc} group={activeGroup} />
                        </div>
                        {groups.length > 0 && <p className="muted">建议目录展示默认整理方案，勾选和编辑将在应用时生效。</p>}
                        {groups.length === 0 && <p className="muted">当前目录层级已规整，无需整理</p>}
                        {groups.length > 0 && (
                            <fieldset className="prd-normalize-groups" disabled={submitting}>
                                <legend>逐组确认</legend>
                                {groups.map((group) => {
                                    const id = group.group_id;
                                    const path = editedPaths[id] ?? group.suggested_segments;
                                    const canEditPath = group.source_kind === 'legacy_text' || group.status === 'needs_confirmation' || group.status === 'conflict';
                                    const setPath = (segments: string[]) => setEditedPaths((previous) => ({ ...previous, [id]: segments }));
                                    return (
                                        <div key={id} className={activeId === id ? 'is-active' : undefined} onClick={() => setActiveId(id)}>
                                            <div className="prd-normalize-group-heading">
                                                <input
                                                    type="checkbox"
                                                    aria-label={`选择 ${group.original_title}`}
                                                    checked={selectedIds.includes(id)}
                                                    onChange={(event) => {
                                                        const checked = event.target.checked;
                                                        setActiveId(id);
                                                        setSelectedIds((previous) => checked ? [...previous, id] : previous.filter((value) => value !== id));
                                                    }}
                                                />
                                                <button type="button" aria-pressed={activeId === id} onClick={() => setActiveId(id)}>{group.original_title}</button>
                                                <span>{statusLabels[group.status]}</span>
                                            </div>
                                            {group.reason && <p className="muted">{group.reason}</p>}
                                            {group.status === 'conflict' && (
                                                <dl className="prd-normalize-excerpts">
                                                    <div><dt>原节点正文摘要</dt><dd>{group.free_content_excerpt || '无正文'}</dd></div>
                                                    <div><dt>冲突节点正文摘要</dt><dd>{group.conflict_excerpt || '无正文'}</dd></div>
                                                </dl>
                                            )}
                                            {canEditPath && activeId === id ? (
                                                <>
                                                    <PrdPathEditor path={path} onChange={setPath} />
                                                    {path.length < 2 && path[0] !== group.original_title && (
                                                        <p className="prd-normalize-warning">请填写至少两个拆分段，或保留原始标题。</p>
                                                    )}
                                                    <Button type="button" onClick={() => setPath([group.original_title])}>保留为单个标题</Button>
                                                </>
                                            ) : <PrdPathPreview path={path} />}
                                        </div>
                                    );
                                })}
                            </fieldset>
                        )}
                    </>
                )}
            </div>
            <div className="form-footer prd-normalize-footer">
                {undo?.can_undo && <Button disabled={locked} onClick={() => void undoLatest()}>撤销本次整理</Button>}
                {undo && !undo.can_undo && <span className="muted">整理后已有新修改，不支持自动撤销</span>}
                <Button disabled={submitting} onClick={onClose}>取消</Button>
                <Button kind="primary" disabled={locked || !selectedGroups.length || invalidSelection} onClick={() => void applySelected()}>应用所选</Button>
            </div>
        </Modal>
    );
}
