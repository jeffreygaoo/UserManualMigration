import { useEffect, useState } from 'react';
import { Download, GitMerge, RefreshCw, Scissors, Sparkles, Upload, CheckCircle2 } from 'lucide-react';
import { Api } from '../api';
import { Badge, Button, Busy, Empty, ErrorBox, Field } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdAiSplitModal from './PrdAiSplitModal';
import PrdRichEditor from './PrdRichEditor';
import type { ImplementationStatus, PrdImportBatch, PrdImportCandidate, PrdProductLine, RichDoc } from './types';
import { IMPL_LABELS } from './types';

function blockLabel(block: Record<string, unknown>): string {
    if (typeof block.text === 'string') return block.text;
    if (block.type === 'image') return '图片';
    if (block.type === 'table') return '表格';
    if (!Array.isArray(block.content)) return '';
    return block.content.map(blockLabel).filter(Boolean).join(' ');
}

export default function PrdImportReview({
    api,
    productLines,
    selectedLine,
    onPublished,
}: {
    api: Api;
    productLines: PrdProductLine[];
    selectedLine: string;
    onPublished?: () => void;
}) {
    const [batches, setBatches] = useState<PrdImportBatch[]>([]);
    const [activeBatchId, setActiveBatchId] = useState('');
    const [batch, setBatch] = useState<PrdImportBatch | null>(null);
    const [activeCandId, setActiveCandId] = useState('');
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [lineForUpload, setLineForUpload] = useState(selectedLine || 'ai_compute');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [splitTitle, setSplitTitle] = useState('');
    const [splitAfter, setSplitAfter] = useState('');
    const [showAiSplit, setShowAiSplit] = useState(false);
    const [showAiComplete, setShowAiComplete] = useState(false);

    // Editable state for active candidate
    const [editTitle, setEditTitle] = useState('');
    const [editMod, setEditMod] = useState('');
    const [editSub, setEditSub] = useState('');
    const [editPath, setEditPath] = useState('');
    const [editImpl, setEditImpl] = useState<ImplementationStatus>('implemented');
    const [editTargetReqId, setEditTargetReqId] = useState('');
    const [editStatus, setEditStatus] = useState<'pending' | 'ignored'>('pending');
    const [editPending, setEditPending] = useState('');
    const [editPre, setEditPre] = useState<RichDoc>({ type: 'doc', content: [{ type: 'paragraph' }] });
    const [editDesc, setEditDesc] = useState<RichDoc>({ type: 'doc', content: [{ type: 'paragraph' }] });
    const [editCons, setEditCons] = useState<RichDoc>({ type: 'doc', content: [{ type: 'paragraph' }] });

    useEffect(() => { setSplitAfter(''); }, [activeCandId]);

    const reloadBatches = async () => {
        try {
            const list = await api.get<PrdImportBatch[]>('/prd/imports');
            setBatches(list);
            if (!activeBatchId && list.length) setActiveBatchId(list[0].id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    const reloadDetail = async (bid: string) => {
        if (!bid) {
            setBatch(null);
            return;
        }
        try {
            const detail = await api.get<PrdImportBatch>(`/prd/imports/${bid}`);
            setBatch(detail);
            const cands = detail.candidates || [];
            if (cands.length && !cands.some((c) => c.id === activeCandId)) {
                setActiveCandId(cands[0].id);
            }
        } catch (e) {
            setError((e as Error).message);
        }
    };

    useEffect(() => {
        void reloadBatches();
    }, [api]);

    useEffect(() => {
        if (selectedLine) setLineForUpload(selectedLine);
    }, [selectedLine]);

    useEffect(() => {
        if (!activeBatchId) return;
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

    const activeCand: PrdImportCandidate | undefined = (batch?.candidates || []).find((c) => c.id === activeCandId);

    const hasUnsavedChanges = Boolean(
        activeCand &&
            (editTitle !== activeCand.title ||
                editMod !== activeCand.module_name ||
                editSub !== activeCand.submodule_name ||
                editPath !== activeCand.source_path ||
                editImpl !== activeCand.implementation_status ||
                editTargetReqId !== (activeCand.target_req_id || '') ||
                editStatus !== (activeCand.status === 'ignored' ? 'ignored' : 'pending') ||
                editPending !== (activeCand.pending_items || []).join('\n') ||
                JSON.stringify(editPre) !== JSON.stringify(activeCand.preconditions) ||
                JSON.stringify(editDesc) !== JSON.stringify(activeCand.description) ||
                JSON.stringify(editCons) !== JSON.stringify(activeCand.constraints)),
    );

    function handleOpenAiSplit() {
        if (!activeCand || activeCand.status !== 'pending') return;
        if (hasUnsavedChanges) {
            setError('当前候选存在未保存修改，请先点击「保存候选修改」后再执行 AI 拆分，以免未保存草稿丢失。');
            setShowAiSplit(false);
            return;
        }
        setError('');
        setShowAiSplit(true);
    }

    useEffect(() => {
        if (!activeCand) return;
        setEditTitle(activeCand.title);
        setEditMod(activeCand.module_name);
        setEditSub(activeCand.submodule_name);
        setEditPath(activeCand.source_path);
        setEditImpl(activeCand.implementation_status);
        setEditTargetReqId(activeCand.target_req_id || '');
        setEditStatus(activeCand.status === 'ignored' ? 'ignored' : 'pending');
        setEditPending((activeCand.pending_items || []).join('\n'));
        setEditPre(activeCand.preconditions);
        setEditDesc(activeCand.description);
        setEditCons(activeCand.constraints);
    }, [activeCand?.id, activeCand?.updated_at]);

    async function handleUpload(file: File) {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const url = `/api/v1/prd/imports/upload?product_line_id=${encodeURIComponent(lineForUpload)}&filename=${encodeURIComponent(file.name)}`;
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

    async function saveCandidate() {
        if (!batch || !activeCand) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/imports/${batch.id}/candidates/${activeCand.id}`, 'PUT', {
                title: editTitle,
                module_name: editMod,
                submodule_name: editSub,
                source_path: editPath,
                implementation_status: editImpl,
                target_req_id: editTargetReqId || null,
                status: editStatus,
                pending_items: editPending.split('\n').map((s) => s.trim()).filter(Boolean),
                preconditions: editPre,
                description: editDesc,
                constraints: editCons,
            });
            setNotice('候选需求修改已保存。');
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

    async function mergeSelected() {
        if (!batch || selectedIds.length < 2) return;
        setBusy(true);
        setError('');
        try {
            const merged = await api.send<PrdImportCandidate>(`/prd/imports/${batch.id}/candidates/merge`, 'POST', { candidate_ids: selectedIds });
            setSelectedIds([]);
            setNotice(`已合并为「${merged.title}」。`);
            await reloadDetail(batch.id);
            setActiveCandId(merged.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function publishSelected(ids: string[], publishImmediately: boolean) {
        if (!batch || !ids.length) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.send<{ published: Array<unknown> }>(`/prd/imports/${batch.id}/publish`, 'POST', {
                candidate_ids: ids,
                publish_immediately: publishImmediately,
            });
            setSelectedIds([]);
            setNotice(`已${publishImmediately ? '发布' : '入库草稿'} ${res.published.length} 条标准需求。`);
            await reloadDetail(batch.id);
            await reloadBatches();
            onPublished?.();
        } catch (e) {
            setError((e as Error).message);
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

    if (loading) return <Busy />;

    return (
        <div>
            <div className="prd-card" style={{ marginBottom: 16 }}>
                <div className="prd-inline-actions" style={{ justifyContent: 'space-between' }}>
                    <div className="prd-inline-actions">
                        <label style={{ fontSize: 13 }}>
                            目标产品线：
                            <select value={lineForUpload} onChange={(e) => setLineForUpload(e.target.value)} style={{ marginLeft: 6 }}>
                                {productLines.map((l) => (
                                    <option key={l.id} value={l.id}>{l.name}</option>
                                ))}
                            </select>
                        </label>
                        <label className="button primary" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 8 }}>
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
                        <a className="button" href="/api/v1/prd/imports/template" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Download size={14} />下载标准导入模板
                        </a>
                    </div>
                    <div className="prd-inline-actions">
                        <select value={activeBatchId} onChange={(e) => setActiveBatchId(e.target.value)} aria-label="选择导入批次">
                            <option value="">选择历史导入批次</option>
                            {batches.map((b) => (
                                <option key={b.id} value={b.id}>
                                    {b.filename} ({b.state} · {b.published_count ?? 0}/{b.candidate_count ?? 0})
                                </option>
                            ))}
                        </select>
                        {batch && (
                            <>
                                <a className="button" href={`/api/v1/prd/imports/${batch.id}/original`} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <Download size={14} />下载原件
                                </a>
                                {(batch.state === 'failed' || batch.state === 'partial') && (
                                    <Button disabled={busy} onClick={() => void retryBatch()}><RefreshCw size={14} />重试解析</Button>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <p role="status">{notice}</p>}

            {!batch ? (
                <Empty title="尚未选择 DOCX 导入批次">上传本地需求规格说明书（.docx）后，可在此对比原文章节与候选需求并发布入库。</Empty>
            ) : (
                <div className="prd-grid-2" style={{ gridTemplateColumns: '320px 1fr' }}>
                    <div className="prd-card">
                        <h3>Word 原文章节预览 ({batch.outline?.length || 0})</h3>
                        <p className="muted" style={{ fontSize: 12 }}>状态：{batch.state} · 解析器：{batch.parser_version || '等待解析'}</p>
                        {batch.error_message && <p className="warning-text">{batch.error_message}</p>}
                        {!!batch.diagnostics?.length && (
                            <div style={{ marginBottom: 10 }}>
                                <h4>转换诊断 ({batch.diagnostics.length})</h4>
                                {batch.diagnostics.map((d, i) => (
                                    <div key={i} className="prd-diff-box" style={{ borderColor: '#fde68a', background: '#fffbeb' }}>
                                        <b>{d.code}</b>: {d.message}
                                    </div>
                                ))}
                            </div>
                        )}
                        <div style={{ maxHeight: 540, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {(batch.outline || []).map((o) => (
                                <div key={o.index} style={{ paddingLeft: Math.min(4, Math.max(0, o.level - 1)) * 10, fontSize: 12, borderLeft: '2px solid #e2e8f0' }}>
                                    <b>H{o.level} {o.title}</b>
                                    {o.preview && <div className="muted">{o.preview.slice(0, 90)}</div>}
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="prd-card">
                        <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                            <h3>候选需求审核 ({batch.candidates?.length || 0})</h3>
                            <div className="prd-inline-actions">
                                <Button disabled={busy || selectedIds.length < 2} onClick={() => void mergeSelected()}>
                                    <GitMerge size={14} />合并所选 ({selectedIds.length})
                                </Button>
                                <Button disabled={busy || !selectedIds.length} onClick={() => void publishSelected(selectedIds, false)}>
                                    存为标准草稿
                                </Button>
                                <Button kind="primary" disabled={busy || !selectedIds.length} onClick={() => void publishSelected(selectedIds, true)}>
                                    <CheckCircle2 size={14} />确认发布所选 ({selectedIds.length})
                                </Button>
                            </div>
                        </div>

                        <div className="prd-list" style={{ maxHeight: 220, overflowY: 'auto', marginBottom: 14 }}>
                            {(batch.candidates || []).map((c) => (
                                <div key={c.id} className={`prd-row ${c.id === activeCandId ? 'selected' : ''}`} onClick={() => setActiveCandId(c.id)} style={{ cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={selectedIds.includes(c.id)}
                                        disabled={c.status === 'published'}
                                        onClick={(e) => e.stopPropagation()}
                                        onChange={(e) => {
                                            setSelectedIds((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)));
                                        }}
                                    />
                                    <div className="prd-row-main">
                                        <b>{c.title}</b>
                                        <div className="prd-row-meta">
                                            <span>{c.module_name}{c.submodule_name ? ` / ${c.submodule_name}` : ''}</span>
                                            <Badge tone={c.status === 'published' ? 'green' : 'neutral'}>{c.status === 'published' ? '已发布' : c.status === 'ignored' ? '已忽略' : '待审核'}</Badge>
                                            <Badge tone={c.implementation_status === 'not_developed' ? 'neutral' : 'green'}>{IMPL_LABELS[c.implementation_status]}</Badge>
                                            {c.target_req_id && <span style={{ color: '#0369a1', fontWeight: 600 }}>将更新已有需求</span>}
                                            {!c.target_req_id && c.matched_requirement && c.status !== 'published' && (
                                                <span style={{ color: '#b45309', fontWeight: 600 }}>
                                                    疑似已存在：{c.matched_requirement.req_code} (v{c.matched_requirement.latest_version_no || 0})
                                                </span>
                                            )}
                                            {!!c.pending_items.length && <span style={{ color: '#b45309' }}>待确认 {c.pending_items.length}</span>}
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {activeCand && (
                            <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
                                <div className="form-columns">
                                    <Field label="子功能名称"><input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} disabled={activeCand.status === 'published'} /></Field>
                                    <Field label="实现状态">
                                        <select value={editImpl} onChange={(e) => setEditImpl(e.target.value as ImplementationStatus)} disabled={activeCand.status === 'published'}>
                                            <option value="implemented">已实现</option>
                                            <option value="pending_confirmation">待确认</option>
                                            <option value="not_developed">未开发</option>
                                        </select>
                                    </Field>
                                </div>
                                <div className="form-columns">
                                    <Field label="所属模块"><input value={editMod} onChange={(e) => setEditMod(e.target.value)} disabled={activeCand.status === 'published'} /></Field>
                                    <Field label="子模块"><input value={editSub} onChange={(e) => setEditSub(e.target.value)} disabled={activeCand.status === 'published'} /></Field>
                                </div>
                                <Field label="原文标题路径"><input value={editPath} onChange={(e) => setEditPath(e.target.value)} disabled={activeCand.status === 'published'} /></Field>
                                {activeCand.status !== 'published' && (
                                    <div className="prd-diff-box" style={{ marginBottom: 10, borderColor: activeCand.matched_requirement ? '#f59e0b' : '#cbd5e1', background: activeCand.matched_requirement ? '#fffbeb' : '#f8fafc' }}>
                                        {activeCand.matched_requirement && (
                                            <div style={{ marginBottom: 8 }}>
                                                <b style={{ color: '#92400e' }}>
                                                    检测到平台已存在同名需求：{activeCand.matched_requirement.req_code} · {activeCand.matched_requirement.title}（v{activeCand.matched_requirement.latest_version_no || 0}）
                                                </b>
                                                <div className="prd-inline-actions" style={{ marginTop: 6 }}>
                                                    <Button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            setEditTargetReqId(activeCand.matched_requirement!.id);
                                                            setEditStatus('pending');
                                                        }}
                                                    >
                                                        更新为已有需求的新版本
                                                    </Button>
                                                    <Button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            setEditTargetReqId('');
                                                            setEditStatus('ignored');
                                                        }}
                                                    >
                                                        忽略跳过
                                                    </Button>
                                                    <Button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            setEditTargetReqId('');
                                                            setEditStatus('pending');
                                                        }}
                                                    >
                                                        仍作为新需求入库
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        <div className="form-columns">
                                            <Field label="入库去向（新建或更新已有标准需求）">
                                                <select value={editTargetReqId} onChange={(e) => setEditTargetReqId(e.target.value)}>
                                                    <option value="">新建标准需求条目</option>
                                                    {(batch.existing_requirements || []).map((er) => (
                                                        <option key={er.id} value={er.id}>
                                                            更新 {er.req_code} · {er.title} (v{er.latest_version_no || 0})
                                                        </option>
                                                    ))}
                                                </select>
                                            </Field>
                                            <Field label="审核状态">
                                                <select value={editStatus} onChange={(e) => setEditStatus(e.target.value as 'pending' | 'ignored')}>
                                                    <option value="pending">待发布</option>
                                                    <option value="ignored">忽略跳过</option>
                                                </select>
                                            </Field>
                                        </div>
                                    </div>
                                )}
                                <Field label="待确认事项（每行一条）"><textarea rows={2} value={editPending} onChange={(e) => setEditPending(e.target.value)} disabled={activeCand.status === 'published'} /></Field>

                                <Field label="前提条件">
                                    <PrdRichEditor identity={`${activeCand.id}-pre`} value={editPre} onChange={setEditPre} editable={activeCand.status !== 'published'} label="前提条件" />
                                </Field>
                                <Field label="需求说明">
                                    <PrdRichEditor identity={`${activeCand.id}-desc`} value={editDesc} onChange={setEditDesc} editable={activeCand.status !== 'published'} label="需求说明" />
                                </Field>
                                <Field label="约束及异常管理">
                                    <PrdRichEditor identity={`${activeCand.id}-cons`} value={editCons} onChange={setEditCons} editable={activeCand.status !== 'published'} label="约束及异常管理" />
                                </Field>

                                {activeCand.status !== 'published' && (
                                    <div className="prd-inline-actions" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                                        <div className="prd-inline-actions">
                                            <input placeholder="拆分新子功能标题…" value={splitTitle} onChange={(e) => setSplitTitle(e.target.value)} style={{ width: 200 }} />
                                            <select key={activeCand.id} aria-label="已保存正文的拆分位置" value={splitAfter} onChange={(e) => setSplitAfter(e.target.value)}>
                                                <option value="">选择已保存正文的拆分位置</option>
                                                {(activeCand.description.content ?? []).slice(0, -1).map((block, index) => (
                                                    <option key={index} value={index + 1}>第 {index + 1} 块之后 · {blockLabel(block).slice(0, 45) || '空段落'}</option>
                                                ))}
                                            </select>
                                            <Button disabled={busy || !splitTitle.trim() || !splitAfter || JSON.stringify(editDesc) !== JSON.stringify(activeCand.description)} onClick={() => void splitCandidate()}><Scissors size={14} />移动后续正文到新条目</Button>
                                            {activeCand.status === 'pending' && (
                                                <Button
                                                    type="button"
                                                    disabled={busy || (activeCand.description.content?.length ?? 0) < 2}
                                                    title={
                                                        (activeCand.description.content?.length ?? 0) < 2
                                                            ? '正文块数需不少于 2 块才可使用 AI 拆分'
                                                            : hasUnsavedChanges
                                                              ? '当前候选存在未保存修改，请先点击「保存候选修改」后再执行 AI 拆分'
                                                              : '使用 AI 智能识别并拆分多个子功能'
                                                    }
                                                    onClick={handleOpenAiSplit}
                                                >
                                                    <Sparkles size={14} />AI 智能拆分
                                                </Button>
                                            )}
                                            <Button type="button" disabled={busy} onClick={() => setShowAiComplete(true)}>
                                                <Sparkles size={14} />AI 补写
                                            </Button>
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button disabled={busy} onClick={() => void saveCandidate()}>保存候选修改</Button>
                                            <Button kind="primary" disabled={busy} onClick={() => void publishSelected([activeCand.id], true)}>发布此条目</Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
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

            {showAiComplete && batch && activeCand && activeCand.status !== 'published' && (
                <PrdAiCompleteDrawer
                    api={api}
                    scopeKind="candidate"
                    scopeId={activeCand.id}
                    batchId={batch.id}
                    targetTitle={editTitle || activeCand.title}
                    draftOverrides={{
                        title: editTitle,
                        preconditions: editPre,
                        description: editDesc,
                        constraints: editCons,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        if (payload.sections.preconditions) setEditPre(payload.sections.preconditions);
                        if (payload.sections.description) setEditDesc(payload.sections.description);
                        if (payload.sections.constraints) setEditCons(payload.sections.constraints);
                        if (payload.pendingItems.length) {
                            setEditPending((prev) => mergePendingLines(prev, payload.pendingItems));
                        }
                        setNotice('已将 AI 补写建议写入编辑器草稿，请核对后点击「保存候选修改」。');
                    }}
                />
            )}
        </div>
    );
}
