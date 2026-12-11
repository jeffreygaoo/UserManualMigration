import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpCircle, CheckSquare, FilePlus2, FolderPlus, Save, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { Api, ApiError } from '../api';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdDeliveryPanel from './PrdDeliveryPanel';
import PrdRichEditor from './PrdRichEditor';
import './prd.css';
import PrdBatchSelect from './PrdBatchSelect';
import type {
    ImplementationStatus,
    PrdProductLine,
    PrdProjectItem,
    PrdRequirementSummary,
    PrdTocNode,
    PrdValidationIssue,
    PrdWorkspaceData,
    RichDoc,
} from './types';
import { EMPTY_RICH_DOC, IMPL_LABELS } from './types';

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
}: {
    api: Api;
    projectId: string;
    onBack: () => void;
}) {
    const [tab, setTab] = useState<'author' | 'delivery'>('author');
    const [data, setData] = useState<PrdWorkspaceData | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const [activeTocId, setActiveTocId] = useState('');
    const [itemDetail, setItemDetail] = useState<ItemDetailResponse | null>(null);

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

    // Adopt modal state
    const [showAdopt, setShowAdopt] = useState(false);
    const [stdLines, setStdLines] = useState<PrdProductLine[]>([]);
    const [stdLineFilter, setStdLineFilter] = useState('');
    const [stdReqs, setStdReqs] = useState<PrdRequirementSummary[]>([]);
    const [pickedReqIds, setPickedReqIds] = useState<string[]>([]);
    const [adoptPreview, setAdoptPreview] = useState<AdoptPreview | null>(null);
    const [confirmedDeps, setConfirmedDeps] = useState<string[]>([]);

    // Custom item modal
    const [showCustom, setShowCustom] = useState(false);
    const [customTitle, setCustomTitle] = useState('');
    const [customImpl, setCustomImpl] = useState<ImplementationStatus>('implemented');

    // Add TOC section
    const [newSecTitle, setNewSecTitle] = useState('');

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

    const activeToc: PrdTocNode | undefined = data?.toc.find((t) => t.id === activeTocId);

    useEffect(() => {
        setConflictMsg('');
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

    async function toggleTocEnabled(node: PrdTocNode) {
        setBusy(true);
        try {
            await api.send(`/prd/projects/${projectId}/toc/${node.id}`, 'PUT', { enabled: !node.enabled });
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function addTocSection() {
        if (!newSecTitle.trim()) return;
        setBusy(true);
        try {
            const res = await api.send<{ node: PrdTocNode }>(`/prd/projects/${projectId}/toc`, 'POST', { title: newSecTitle.trim() });
            setNewSecTitle('');
            await reload();
            setActiveTocId(res.node.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function removeTocNode(node: PrdTocNode) {
        if (!confirm(`确认从项目目录中移除「${node.title}」？`)) return;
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
            const pv = await api.send<AdoptPreview>(`/prd/projects/${projectId}/adopt/preview`, 'POST', { requirement_ids: pickedReqIds });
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
            const res = await api.send<{ adopted: Array<{ toc_id: string }> }>(`/prd/projects/${projectId}/adopt/commit`, 'POST', {
                requirement_ids: pickedReqIds,
                confirmed_dependency_ids: confirmedDeps,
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

    if (loading) return <Busy />;
    if (!data) return <div className="page"><ErrorBox error={error} /><Button onClick={onBack}>返回项目列表</Button></div>;

    // Build flattened TOC display with indentation
    const tocByParent = new Map<string | null, PrdTocNode[]>();
    for (const node of data.toc) {
        const list = tocByParent.get(node.parent_id) || [];
        list.push(node);
        tocByParent.set(node.parent_id, list);
    }
    const flatToc: Array<{ node: PrdTocNode; depth: number }> = [];
    const walkToc = (pid: string | null, depth: number) => {
        for (const n of tocByParent.get(pid) || []) {
            flatToc.push({ node: n, depth });
            walkToc(n.id, depth + 1);
        }
    };
    walkToc(null, 0);

    return (
        <div className="page">
            <div className="page-heading">
                <div>
                    <button className="link-button" onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                        <ArrowLeft size={14} />返回项目列表
                    </button>
                    <h1>{data.workspace.document_title || data.project.name}</h1>
                    <p>
                        客户：{data.project.customer || '未填写'} · 当前修订 <b>R{data.workspace.draft_revision}</b> · 已纳入 {data.items.length} 条需求
                    </p>
                </div>
                <div className="prd-inline-actions">
                    {data.can_edit && (
                        <>
                            <Button onClick={() => void openAdoptModal()}><CheckSquare size={15} />跨产品线选配需求</Button>
                            <Button onClick={() => setShowCustom(true)}><FilePlus2 size={15} />新增项目专属需求</Button>
                        </>
                    )}
                </div>
            </div>

            <div className="prd-tabs">
                <button className={tab === 'author' ? 'active' : ''} onClick={() => setTab('author')}>项目目录与编写</button>
                <button className={tab === 'delivery' ? 'active' : ''} onClick={() => setTab('delivery')}><ShieldCheck size={14} /> 评审、校验与交付</button>
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <p role="status">{notice}</p>}

            {tab === 'delivery' ? (
                <PrdDeliveryPanel
                    api={api}
                    projectId={projectId}
                    canEdit={data.can_edit}
                    defaultTemplateId={data.workspace.word_template_id}
                    onJumpToIssue={jumpToIssue}
                    onRefreshWorkspace={() => void reload()}
                />
            ) : (
                <div className="prd-grid-3">
                    <div className="prd-card">
                        <h3>客户 Word 目录</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {flatToc.map(({ node, depth }) => (
                                <div
                                    key={node.id}
                                    className={`prd-toc-item ${activeTocId === node.id ? 'active' : ''} ${!node.enabled ? 'disabled' : ''}`}
                                    style={{ paddingLeft: 8 + depth * 14 }}
                                    onClick={() => setActiveTocId(node.id)}
                                >
                                    {data.can_edit && (
                                        <input
                                            type="checkbox"
                                            checked={node.enabled}
                                            title="启用/停用该目录节点"
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={() => void toggleTocEnabled(node)}
                                        />
                                    )}
                                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {node.node_kind === 'requirement' ? '▪ ' : '▸ '}{node.title}
                                    </span>
                                    {data.can_edit && !node.preset_key && (
                                        <button type="button" title="移除" onClick={(e) => { e.stopPropagation(); void removeTocNode(node); }} style={{ border: 0, background: 'transparent', cursor: 'pointer' }}>
                                            <Trash2 size={13} />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                        {data.can_edit && (
                            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                                <input placeholder="新增自由章节…" value={newSecTitle} onChange={(e) => setNewSecTitle(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                                <Button disabled={busy || !newSecTitle.trim()} onClick={() => void addTocSection()}><FolderPlus size={14} /></Button>
                            </div>
                        )}
                    </div>

                    <div className="prd-card">
                        {!activeToc ? (
                            <Empty title="请在左侧选择章节或需求条目">选中预设章节可编写项目概述/架构正文，选中需求条目可编辑三节结构与项目定制内容。</Empty>
                        ) : activeToc.node_kind === 'section' ? (
                            <div>
                                <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                                    <h3>自由章节：{activeToc.title}</h3>
                                    {data.can_edit && <Button kind="primary" disabled={busy} onClick={() => void saveFreeSection()}><Save size={14} />保存章节</Button>}
                                </div>
                                <Field label="章节标题"><input value={secTitle} onChange={(e) => setSecTitle(e.target.value)} disabled={!data.can_edit} /></Field>
                                <Field label="章节正文">
                                    <PrdRichEditor identity={`sec-${activeToc.id}`} value={secContent} onChange={setSecContent} editable={data.can_edit} uploadScope={{ kind: 'project', id: projectId }} label="章节正文" />
                                </Field>
                            </div>
                        ) : itemDetail ? (
                            <div>
                                <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                                    <div>
                                        <h3 style={{ margin: 0 }}>{itemDetail.item.title}</h3>
                                        <small className="muted">
                                            {itemDetail.item.source_req_code ? `标准来源：${itemDetail.item.source_req_code} v${itemDetail.item.source_version_no}` : '项目专属需求'} · 条目修订 #{itemDetail.item.revision}
                                        </small>
                                    </div>
                                    {data.can_edit && (
                                        <div className="prd-inline-actions">
                                            <Button type="button" disabled={busy} onClick={() => setShowAiComplete(true)}><Sparkles size={14} />AI 补写</Button>
                                            <Button kind="primary" disabled={busy} onClick={() => void saveRequirementItem()}><Save size={14} />保存修改</Button>
                                        </div>
                                    )}
                                </div>
                                {conflictMsg && <ErrorBox error={conflictMsg} onClose={() => setConflictMsg('')} />}
                                <div className="form-columns">
                                    <Field label="子功能名称"><input value={edTitle} onChange={(e) => setEdTitle(e.target.value)} disabled={!data.can_edit} /></Field>
                                    <Field label="实现状态">
                                        <select value={edImpl} onChange={(e) => setEdImpl(e.target.value as ImplementationStatus)} disabled={!data.can_edit}>
                                            <option value="implemented">已实现</option>
                                            <option value="pending_confirmation">待确认</option>
                                            <option value="not_developed">未开发</option>
                                        </select>
                                    </Field>
                                </div>
                                <Field label="待确认事项（每行一条，正式交付前须清空）">
                                    <textarea rows={2} value={edPending} onChange={(e) => setEdPending(e.target.value)} disabled={!data.can_edit} />
                                </Field>
                                <Field label="前提条件（无请明确填写「无」）">
                                    <PrdRichEditor identity={`item-${itemDetail.item.id}-pre`} value={edPre} onChange={setEdPre} editable={data.can_edit} uploadScope={{ kind: 'project', id: projectId }} label="前提条件" />
                                </Field>
                                <Field label="需求说明">
                                    <PrdRichEditor identity={`item-${itemDetail.item.id}-desc`} value={edDesc} onChange={setEdDesc} editable={data.can_edit} uploadScope={{ kind: 'project', id: projectId }} label="需求说明" />
                                </Field>
                                <Field label="约束及异常管理（无请明确填写「无」）">
                                    <PrdRichEditor identity={`item-${itemDetail.item.id}-cons`} value={edCons} onChange={setEdCons} editable={data.can_edit} uploadScope={{ kind: 'project', id: projectId }} label="约束及异常管理" />
                                </Field>
                            </div>
                        ) : (
                            <Busy />
                        )}
                    </div>

                    <div className="prd-card">
                        <h3>来源、版本与差异</h3>
                        {!itemDetail ? (
                            <p className="muted" style={{ fontSize: 13 }}>选择一条项目需求后，可在此查看标准来源、项目定制差异，并按需升级至标准库新版。</p>
                        ) : (
                            <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <div>
                                    <b>采用版本：</b>{itemDetail.item.source_version_no ? `标准库 v${itemDetail.item.source_version_no}` : '项目专属（无标准版本）'}
                                </div>
                                {itemDetail.pinned_standard?.source_filename && (
                                    <div className="muted">
                                        原始文档：{itemDetail.pinned_standard.source_filename} ({itemDetail.pinned_standard.source_path})
                                    </div>
                                )}
                                <div>
                                    <b>已定制字段：</b>{itemDetail.item.customized_fields.length ? itemDetail.item.customized_fields.join('、') : '与标准版一致'}
                                </div>

                                {itemDetail.upgrade_diff && (
                                    <div style={{ border: '1px solid #93c5fd', background: '#eff6ff', borderRadius: 8, padding: 10 }}>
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
                </div>
            )}

            {showAdopt && (
                <Modal title="跨产品线选配标准需求" onClose={() => !busy && setShowAdopt(false)}>
                    <div className="prd-inline-actions" style={{ marginBottom: 10 }}>
                        <select value={stdLineFilter} onChange={(e) => setStdLineFilter(e.target.value)}>
                            <option value="">全部产品线</option>
                            {stdLines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                        </select>
                        <Button disabled={busy || !pickedReqIds.length} onClick={() => void runAdoptPreview()}>预览纳入范围 ({pickedReqIds.length})</Button>
                    </div>
                    <PrdBatchSelect
                        requirements={stdReqs.filter((r) => !stdLineFilter || r.product_line_id === stdLineFilter)}
                        onAdd={(ids) => {
                            setPickedReqIds((prev) => Array.from(new Set([...prev, ...ids])));
                            setAdoptPreview(null);
                        }}
                        disabled={busy}
                    />
                    <div className="prd-list" style={{ maxHeight: 220, overflowY: 'auto', marginBottom: 12 }}>
                        {stdReqs
                            .filter((r) => !stdLineFilter || r.product_line_id === stdLineFilter)
                            .map((r) => (
                                <label key={r.id} className="prd-row" style={{ cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={pickedReqIds.includes(r.id)}
                                        onChange={(e) => setPickedReqIds((prev) => (e.target.checked ? [...prev, r.id] : prev.filter((x) => x !== r.id)))}
                                    />
                                    <div className="prd-row-main">
                                        <b>{r.req_code} · {r.title}</b>
                                        <span className="prd-row-meta">{r.product_line_name} / {r.module_name} · v{r.latest_version_no} · {IMPL_LABELS[r.implementation_status]}</span>
                                    </div>
                                </label>
                            ))}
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
