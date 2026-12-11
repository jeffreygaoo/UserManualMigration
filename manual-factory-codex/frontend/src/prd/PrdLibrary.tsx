import { useEffect, useState } from 'react';
import { Archive, CheckCircle2, FilePlus2, FolderPlus, Layers, Search, Sparkles, Upload } from 'lucide-react';
import { Api } from '../api';
import type { Actor } from '../types';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from '../ui';
import PrdAiCompleteDrawer, { mergePendingLines } from './PrdAiCompleteDrawer';
import PrdImportReview from './PrdImportReview';
import PrdRichEditor from './PrdRichEditor';
import './prd.css';
import type {
    ImplementationStatus,
    PrdProductLine,
    PrdRequirementDetail,
    PrdRequirementSummary,
    PrdRequirementVersion,
    RichDoc,
} from './types';
import { EDIT_LABELS, EMPTY_RICH_DOC, IMPL_LABELS } from './types';

export default function PrdLibrary({ api, actor }: { api: Api; actor: Actor }) {
    const canMaintain = actor.role === 'admin' || actor.role === 'editor';
    const [tab, setTab] = useState<'library' | 'import'>('library');
    const [lines, setLines] = useState<PrdProductLine[]>([]);
    const [selectedLine, setSelectedLine] = useState<string>('');
    const [reqs, setReqs] = useState<PrdRequirementSummary[]>([]);
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Active requirement detail
    const [detail, setDetail] = useState<PrdRequirementDetail | null>(null);
    const [activeVerId, setActiveVerId] = useState('');
    const [vTitle, setVTitle] = useState('');
    const [vMod, setVMod] = useState('');
    const [vSub, setVSub] = useState('');
    const [vImpl, setVImpl] = useState<ImplementationStatus>('implemented');
    const [vPending, setVPending] = useState('');
    const [vPre, setVPre] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [vDesc, setVDesc] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [vCons, setVCons] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [showAiComplete, setShowAiComplete] = useState(false);

    // Create modal
    const [showCreate, setShowCreate] = useState(false);
    const [newLine, setNewLine] = useState('ai_compute');
    const [newMod, setNewMod] = useState('');
    const [newSub, setNewSub] = useState('');
    const [newTitle, setNewTitle] = useState('');
    const [newImpl, setNewImpl] = useState<ImplementationStatus>('implemented');
    const [newPre, setNewPre] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [newDesc, setNewDesc] = useState<RichDoc>(EMPTY_RICH_DOC);
    const [newCons, setNewCons] = useState<RichDoc>(EMPTY_RICH_DOC);

    const reload = async () => {
        try {
            const [pl, list] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines'),
                api.get<PrdRequirementSummary[]>(`/prd/requirements${selectedLine ? `?product_line_id=${encodeURIComponent(selectedLine)}` : ''}`),
            ]);
            setLines(pl);
            setReqs(list);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api, selectedLine]);

    async function openDetail(reqId: string) {
        setError('');
        try {
            const d = await api.get<PrdRequirementDetail>(`/prd/requirements/${reqId}`);
            setDetail(d);
            if (d.versions.length) setActiveVerId(d.versions[0].id);
        } catch (e) {
            setError((e as Error).message);
        }
    }

    const activeVer: PrdRequirementVersion | undefined = detail?.versions.find((v) => v.id === activeVerId) || detail?.versions[0];

    useEffect(() => {
        if (!activeVer) return;
        setVTitle(activeVer.title);
        setVMod(activeVer.module_name);
        setVSub(activeVer.submodule_name);
        setVImpl(activeVer.implementation_status);
        setVPending((activeVer.pending_items || []).join('\n'));
        setVPre(activeVer.preconditions);
        setVDesc(activeVer.description);
        setVCons(activeVer.constraints);
    }, [activeVer?.id, activeVer?.updated_at]);

    async function createRequirement(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const created = await api.send<PrdRequirementDetail>('/prd/requirements', 'POST', {
                product_line_id: newLine,
                module_name: newMod,
                submodule_name: newSub,
                title: newTitle,
                implementation_status: newImpl,
                preconditions: newPre,
                description: newDesc,
                constraints: newCons,
                publish: false,
            });
            setShowCreate(false);
            setNewTitle('');
            setNotice(`已新建标准需求草稿 ${created.req_code}「${created.title}」。`);
            await reload();
            await openDetail(created.id);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function startNewDraft() {
        if (!detail) return;
        setBusy(true);
        setError('');
        try {
            const draft = await api.send<PrdRequirementVersion>(`/prd/requirements/${detail.id}/drafts`, 'POST', {});
            setNotice(`已创建草稿版本 v${draft.version_no}。`);
            await openDetail(detail.id);
            setActiveVerId(draft.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function saveDraft() {
        if (!detail || !activeVer || activeVer.status !== 'draft') return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/requirements/${detail.id}/versions/${activeVer.id}`, 'PUT', {
                title: vTitle,
                module_name: vMod,
                submodule_name: vSub,
                implementation_status: vImpl,
                pending_items: vPending.split('\n').map((s) => s.trim()).filter(Boolean),
                preconditions: vPre,
                description: vDesc,
                constraints: vCons,
            });
            setNotice('草稿已保存。');
            await openDetail(detail.id);
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function publishVersion() {
        if (!detail || !activeVer || activeVer.status !== 'draft') return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/requirements/${detail.id}/versions/${activeVer.id}/publish`, 'POST', {});
            setNotice(`版本 v${activeVer.version_no} 已正式发布（已锁定不可直接修改）。`);
            await openDetail(detail.id);
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function archiveReq() {
        if (!detail || !confirm(`确认归档标准需求「${detail.title}」？`)) return;
        setBusy(true);
        try {
            await api.send(`/prd/requirements/${detail.id}/archive`, 'POST', {});
            setNotice('已归档。');
            await openDetail(detail.id);
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const filtered = reqs.filter((r) => {
        if (!query.trim()) return true;
        const q = query.toLowerCase();
        return (r.title + ' ' + r.req_code + ' ' + r.module_name + ' ' + r.submodule_name).toLowerCase().includes(q);
    });

    return (
        <div className="page">
            <div className="page-heading">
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
                            <Button kind="primary" onClick={() => { setNewLine(selectedLine || 'ai_compute'); setShowCreate(true); }}>
                                <FilePlus2 size={15} />新增标准子功能
                            </Button>
                        </>
                    )}
                </div>
            </div>

            <div className="prd-tabs">
                <button className={tab === 'library' ? 'active' : ''} onClick={() => setTab('library')}><Layers size={14} /> 标准需求目录</button>
                {canMaintain && <button className={tab === 'import' ? 'active' : ''} onClick={() => setTab('import')}><Upload size={14} /> Word 导入与审核</button>}
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <p role="status">{notice}</p>}

            {tab === 'import' && canMaintain ? (
                <PrdImportReview api={api} productLines={lines} selectedLine={selectedLine} onPublished={() => void reload()} />
            ) : loading ? (
                <Busy />
            ) : (
                <div className="prd-grid-2">
                    <div className="prd-card">
                        <h3>产品线目录</h3>
                        <div className="prd-line-list">
                            <button className={`prd-line-btn ${!selectedLine ? 'active' : ''}`} onClick={() => setSelectedLine('')}>
                                <span>全部产品线</span>
                                <Badge tone="neutral">{lines.reduce((acc, l) => acc + l.requirement_count, 0)}</Badge>
                            </button>
                            {lines.map((l) => (
                                <button key={l.id} className={`prd-line-btn ${selectedLine === l.id ? 'active' : ''}`} onClick={() => setSelectedLine(l.id)}>
                                    <span>{l.name}</span>
                                    <Badge tone="neutral">{l.requirement_count}</Badge>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="prd-card">
                        <div className="list-toolbar" style={{ marginBottom: 12 }}>
                            <h3>子功能条目 ({filtered.length})</h3>
                            <label className="search">
                                <Search size={15} />
                                <input placeholder="搜索编号、名称或模块" value={query} onChange={(e) => setQuery(e.target.value)} />
                            </label>
                        </div>

                        {!filtered.length ? (
                            <Empty title="暂无标准需求">可点击右上角「新增标准子功能」手工建库，或通过「导入 Word 需规」解析历史文档。</Empty>
                        ) : (
                            <div className="prd-list">
                                {filtered.map((r) => (
                                    <div key={r.id} className={`prd-row ${detail?.id === r.id ? 'selected' : ''}`} onClick={() => void openDetail(r.id)} style={{ cursor: 'pointer' }}>
                                        <div className="prd-row-main">
                                            <b>{r.req_code} · {r.title}</b>
                                            <div className="prd-row-meta">
                                                <span>{r.product_line_name} / {r.module_name}{r.submodule_name ? ` / ${r.submodule_name}` : ''}</span>
                                                <Badge tone={r.edit_status === 'published' ? 'green' : 'neutral'}>{EDIT_LABELS[r.edit_status]}</Badge>
                                                <Badge tone={r.implementation_status === 'implemented' ? 'green' : r.implementation_status === 'pending_confirmation' ? 'amber' : 'neutral'}>{IMPL_LABELS[r.implementation_status]}</Badge>
                                                <span>{r.latest_version_no > 0 ? `v${r.latest_version_no}` : '未发布'}</span>
                                                {!!r.pending_items.length && <Badge tone="amber">待确认 {r.pending_items.length}</Badge>}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {detail && activeVer && (
                            <div style={{ marginTop: 18, borderTop: '2px solid #e2e8f0', paddingTop: 14 }}>
                                <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                                    <div>
                                        <h3 style={{ margin: 0 }}>{detail.req_code} · {detail.title}</h3>
                                        <small className="muted">
                                            来源：{activeVer.source_filename ? `${activeVer.source_filename} (${activeVer.source_path})` : '手工创建'}
                                        </small>
                                    </div>
                                    <div className="prd-inline-actions">
                                        <select value={activeVer.id} onChange={(e) => setActiveVerId(e.target.value)} aria-label="切换版本">
                                            {detail.versions.map((v) => (
                                                <option key={v.id} value={v.id}>v{v.version_no} ({v.status === 'published' ? '已发布·只读' : '草稿'})</option>
                                            ))}
                                        </select>
                                        {canMaintain && activeVer.status === 'published' && (
                                            <Button disabled={busy} onClick={() => void startNewDraft()}><FolderPlus size={14} />新建草稿版本</Button>
                                        )}
                                        {canMaintain && activeVer.status === 'draft' && (
                                            <>
                                                <Button type="button" disabled={busy} onClick={() => setShowAiComplete(true)}><Sparkles size={14} />AI 补写</Button>
                                                <Button disabled={busy} onClick={() => void saveDraft()}>保存草稿</Button>
                                                <Button kind="primary" disabled={busy} onClick={() => void publishVersion()}><CheckCircle2 size={14} />发布版本</Button>
                                            </>
                                        )}
                                        {canMaintain && detail.edit_status !== 'archived' && (
                                            <Button disabled={busy} onClick={() => void archiveReq()}><Archive size={14} />归档</Button>
                                        )}
                                    </div>
                                </div>

                                <div className="form-columns">
                                    <Field label="子功能名称"><input value={vTitle} onChange={(e) => setVTitle(e.target.value)} disabled={!canMaintain || activeVer.status !== 'draft'} /></Field>
                                    <Field label="实现状态">
                                        <select value={vImpl} onChange={(e) => setVImpl(e.target.value as ImplementationStatus)} disabled={!canMaintain || activeVer.status !== 'draft'}>
                                            <option value="implemented">已实现</option>
                                            <option value="pending_confirmation">待确认</option>
                                            <option value="not_developed">未开发</option>
                                        </select>
                                    </Field>
                                </div>
                                <div className="form-columns">
                                    <Field label="模块"><input value={vMod} onChange={(e) => setVMod(e.target.value)} disabled={!canMaintain || activeVer.status !== 'draft'} /></Field>
                                    <Field label="子模块"><input value={vSub} onChange={(e) => setVSub(e.target.value)} disabled={!canMaintain || activeVer.status !== 'draft'} /></Field>
                                </div>
                                <Field label="待确认事项（每行一条）">
                                    <textarea rows={2} value={vPending} onChange={(e) => setVPending(e.target.value)} disabled={!canMaintain || activeVer.status !== 'draft'} />
                                </Field>
                                <Field label="前提条件">
                                    <PrdRichEditor key={`${activeVer.id}-pre`} identity={`${activeVer.id}-pre`} value={vPre} onChange={setVPre} editable={canMaintain && activeVer.status === 'draft'} uploadScope={{ kind: 'standard', id: detail.id }} label="前提条件" />
                                </Field>
                                <Field label="需求说明">
                                    <PrdRichEditor key={`${activeVer.id}-desc`} identity={`${activeVer.id}-desc`} value={vDesc} onChange={setVDesc} editable={canMaintain && activeVer.status === 'draft'} uploadScope={{ kind: 'standard', id: detail.id }} label="需求说明" />
                                </Field>
                                <Field label="约束及异常管理">
                                    <PrdRichEditor key={`${activeVer.id}-cons`} identity={`${activeVer.id}-cons`} value={vCons} onChange={setVCons} editable={canMaintain && activeVer.status === 'draft'} uploadScope={{ kind: 'standard', id: detail.id }} label="约束及异常管理" />
                                </Field>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {showCreate && (
                <Modal title="新增标准子功能" onClose={() => !busy && setShowCreate(false)}>
                    <form onSubmit={createRequirement}>
                        <div className="form-columns">
                            <Field label="产品线">
                                <select value={newLine} onChange={(e) => setNewLine(e.target.value)}>
                                    {lines.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                                </select>
                            </Field>
                            <Field label="实现状态">
                                <select value={newImpl} onChange={(e) => setNewImpl(e.target.value as ImplementationStatus)}>
                                    <option value="implemented">已实现</option>
                                    <option value="pending_confirmation">待确认</option>
                                    <option value="not_developed">未开发</option>
                                </select>
                            </Field>
                        </div>
                        <div className="form-columns">
                            <Field label="模块名称"><input required value={newMod} onChange={(e) => setNewMod(e.target.value)} placeholder="如：开发环境 / 网关管理" /></Field>
                            <Field label="子模块名称"><input value={newSub} onChange={(e) => setNewSub(e.target.value)} placeholder="可选" /></Field>
                        </div>
                        <Field label="子功能名称"><input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="如：创建开发环境" /></Field>
                        <Field label="前提条件"><PrdRichEditor identity="new-pre" value={newPre} onChange={setNewPre} label="前提条件" /></Field>
                        <Field label="需求说明"><PrdRichEditor identity="new-desc" value={newDesc} onChange={setNewDesc} label="需求说明" /></Field>
                        <Field label="约束及异常管理"><PrdRichEditor identity="new-cons" value={newCons} onChange={setNewCons} label="约束及异常管理" /></Field>
                        <div className="form-footer">
                            <Button type="button" onClick={() => setShowCreate(false)}>取消</Button>
                            <Button type="submit" kind="primary" disabled={busy}>{busy ? '保存中…' : '创建草稿'}</Button>
                        </div>
                    </form>
                </Modal>
            )}

            {showAiComplete && canMaintain && detail && activeVer && activeVer.status === 'draft' && (
                <PrdAiCompleteDrawer
                    api={api}
                    scopeKind="standard_draft"
                    scopeId={activeVer.id}
                    requirementId={detail.id}
                    targetTitle={vTitle || activeVer.title}
                    draftOverrides={{
                        title: vTitle,
                        preconditions: vPre,
                        description: vDesc,
                        constraints: vCons,
                    }}
                    onClose={() => setShowAiComplete(false)}
                    onAdopt={(payload) => {
                        if (payload.sections.preconditions) setVPre(payload.sections.preconditions);
                        if (payload.sections.description) setVDesc(payload.sections.description);
                        if (payload.sections.constraints) setVCons(payload.sections.constraints);
                        if (payload.pendingItems.length) {
                            setVPending((prev) => mergePendingLines(prev, payload.pendingItems));
                        }
                        setNotice('已将 AI 补写建议写入草稿编辑器，请核对后点击「保存草稿」。');
                    }}
                />
            )}
        </div>
    );
}
