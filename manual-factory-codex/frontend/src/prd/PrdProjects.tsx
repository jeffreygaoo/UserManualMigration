import { useEffect, useState } from 'react';
import { ArrowRight, FileText, Plus, Search } from 'lucide-react';
import { Api } from '../api';
import type { Actor } from '../types';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from '../ui';
import './prd.css';
import PrdBatchSelect from './PrdBatchSelect';
import type { PrdProductLine, PrdRequirementSummary } from './types';
import { IMPL_LABELS } from './types';

type PrdProjectSummary = {
    id: string;
    name: string;
    customer: string;
    platform_name: string;
    project_kind: string;
    document_title: string | null;
    draft_revision: number | null;
    item_count: number;
    delivery_count: number;
    can_edit: boolean;
    updated_at: string;
    prd_updated_at: string | null;
};

export default function PrdProjects({
    api,
    actor,
    onOpen,
}: {
    api: Api;
    actor: Actor;
    onOpen: (projectId: string) => void;
}) {
    const canCreate = actor.role === 'admin' || actor.role === 'editor';
    const [items, setItems] = useState<PrdProjectSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState('');
    const [error, setError] = useState('');

    // Create PRD project modal
    const [showCreate, setShowCreate] = useState(false);
    const [name, setName] = useState('');
    const [customer, setCustomer] = useState('');
    const [platform, setPlatform] = useState('');
    const [docTitle, setDocTitle] = useState('');
    const [lines, setLines] = useState<PrdProductLine[]>([]);
    const [lineFilter, setLineFilter] = useState('');
    const [stdReqs, setStdReqs] = useState<PrdRequirementSummary[]>([]);
    const [pickedIds, setPickedIds] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    const reload = async () => {
        try {
            const list = await api.get<PrdProjectSummary[]>('/prd/projects');
            setItems(list);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api]);

    async function openCreateModal() {
        setShowCreate(true);
        setError('');
        setPickedIds([]);
        setLineFilter('');
        try {
            const [pl, reqs] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines'),
                api.get<PrdRequirementSummary[]>('/prd/requirements?edit_status=published'),
            ]);
            setLines(pl);
            setStdReqs(reqs);
        } catch (e) {
            setError((e as Error).message);
        }
    }

    async function handleCreate(e: React.FormEvent) {
        e.preventDefault();
        if (!name.trim()) return;
        setBusy(true);
        setError('');
        try {
            const ws = await api.send<{ project: { id: string } }>('/prd/projects', 'POST', {
                name: name.trim(),
                customer: customer.trim(),
                platform_name: platform.trim(),
                document_title: docTitle.trim(),
                requirement_ids: pickedIds,
            });
            setShowCreate(false);
            setName('');
            setCustomer('');
            setPlatform('');
            setDocTitle('');
            onOpen(ws.project.id);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    const filtered = items.filter((p) =>
        (p.name + ' ' + p.customer + ' ' + (p.document_title || '')).toLowerCase().includes(query.toLowerCase()),
    );

    const visibleStdReqs = stdReqs.filter((r) => !lineFilter || r.product_line_id === lineFilter);

    return (
        <div className="page">
            <div className="page-heading">
                <div>
                    <span className="eyebrow">PROJECT PRD WORKSPACE</span>
                    <h1>项目需求规格</h1>
                    <p>直接基于标准需求库新建客户 PRD，或从已有项目进入跨产品线选配、定制编辑、评审与 Word 交付。</p>
                </div>
                {canCreate && (
                    <Button kind="primary" onClick={() => void openCreateModal()}>
                        <Plus size={16} />基于标准需求库新建 PRD
                    </Button>
                )}
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />

            <div className="list-toolbar" style={{ marginBottom: 12 }}>
                <h2>全部需规项目 <span>{items.length}</span></h2>
                <label className="search">
                    <Search size={16} />
                    <input placeholder="搜索项目名称、客户或文档标题" value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
            </div>

            {loading ? (
                <Busy />
            ) : !filtered.length ? (
                <Empty
                    title={items.length ? '没有匹配的项目' : '尚未创建需求规格项目'}
                    action={
                        canCreate && !items.length ? (
                            <Button kind="primary" onClick={() => void openCreateModal()}>
                                基于标准需求库新建 PRD<ArrowRight size={15} />
                            </Button>
                        ) : undefined
                    }
                >
                    点击右上角按钮即可直接从智算、超算、API 平台、智能体标准需求库选配创建项目 PRD，无需先建手册基线。
                </Empty>
            ) : (
                <div className="prd-list">
                    {filtered.map((p) => (
                        <div key={p.id} className="prd-row">
                            <div className="prd-row-main" style={{ cursor: 'pointer' }} onClick={() => onOpen(p.id)}>
                                <b style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <FileText size={16} />
                                    {p.document_title || `${p.name}需求规格说明书`}
                                </b>
                                <div className="prd-row-meta">
                                    <span>项目：{p.name}</span>
                                    <span>客户：{p.customer || '未填写'}</span>
                                    <Badge tone={p.project_kind === 'prd' ? 'green' : 'neutral'}>
                                        {p.project_kind === 'prd' ? '独立需规项目' : '关联手册项目'}
                                    </Badge>
                                    <span>已选需求 {p.item_count} 条</span>
                                    <span>交付 {p.delivery_count} 次</span>
                                    {p.draft_revision && <span>修订 R{p.draft_revision}</span>}
                                    {!p.can_edit && <Badge tone="neutral">只读</Badge>}
                                </div>
                            </div>
                            <Button onClick={() => onOpen(p.id)}>
                                进入编写<ArrowRight size={15} />
                            </Button>
                        </div>
                    ))}
                </div>
            )}

            {showCreate && (
                <Modal title="基于标准需求库新建 PRD" onClose={() => !busy && setShowCreate(false)}>
                    <form onSubmit={handleCreate}>
                        <Field label="项目名称">
                            <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：XX 智算中心一期项目" />
                        </Field>
                        <div className="form-columns">
                            <Field label="客户名称">
                                <input maxLength={200} value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="如：XX 科技有限公司" />
                            </Field>
                            <Field label="平台名称">
                                <input maxLength={200} value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="如：智算超算融合平台" />
                            </Field>
                        </div>
                        <Field label="需求规格文档标题（选填）">
                            <input maxLength={200} value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="默认自动生成「项目名称+需求规格说明书」" />
                        </Field>

                        <div className="field">
                            <span>初始选配标准需求（可选，创建后也可随时在工作台增删）</span>
                            <div className="prd-inline-actions" style={{ margin: '6px 0' }}>
                                <select value={lineFilter} onChange={(e) => setLineFilter(e.target.value)}>
                                    <option value="">全部产品线</option>
                                    {lines.map((l) => (
                                        <option key={l.id} value={l.id}>{l.name}</option>
                                    ))}
                                </select>
                                <PrdBatchSelect
                                    requirements={visibleStdReqs}
                                    onAdd={(ids) => setPickedIds((prev) => Array.from(new Set([...prev, ...ids])))}
                                    disabled={busy}
                                />
                                {visibleStdReqs.length > 0 && (
                                    <Button
                                        type="button"
                                        onClick={() => {
                                            const visIds = visibleStdReqs.map((r) => r.id);
                                            const allSelected = visIds.every((id) => pickedIds.includes(id));
                                            setPickedIds((prev) =>
                                                allSelected ? prev.filter((id) => !visIds.includes(id)) : Array.from(new Set([...prev, ...visIds])),
                                            );
                                        }}
                                    >
                                        {visibleStdReqs.every((r) => pickedIds.includes(r.id)) ? '取消全选当前列表' : '全选当前列表'}
                                    </Button>
                                )}
                                <small className="muted">已选 {pickedIds.length} 条</small>
                            </div>
                            {!stdReqs.length ? (
                                <p className="muted" style={{ fontSize: 12 }}>
                                    当前标准需求库尚无已发布条目；你可以先直接创建空白 PRD 项目，稍后再导入标准需求或新增项目专属需求。
                                </p>
                            ) : (
                                <div className="prd-list" style={{ maxHeight: 200, overflowY: 'auto' }}>
                                    {visibleStdReqs.map((r) => (
                                        <label key={r.id} className="prd-row" style={{ cursor: 'pointer', padding: '6px 10px' }}>
                                            <input
                                                type="checkbox"
                                                checked={pickedIds.includes(r.id)}
                                                onChange={(e) =>
                                                    setPickedIds((prev) => (e.target.checked ? [...prev, r.id] : prev.filter((x) => x !== r.id)))
                                                }
                                            />
                                            <div className="prd-row-main">
                                                <b>{r.req_code} · {r.title}</b>
                                                <span className="prd-row-meta">
                                                    {r.product_line_name} / {r.module_name} · v{r.latest_version_no} · {IMPL_LABELS[r.implementation_status]}
                                                </span>
                                            </div>
                                        </label>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="form-footer" style={{ marginTop: 12 }}>
                            <Button type="button" disabled={busy} onClick={() => setShowCreate(false)}>取消</Button>
                            <Button type="submit" kind="primary" disabled={busy}>
                                {busy ? '创建中…' : '创建并进入编写'}<ArrowRight size={15} />
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}
        </div>
    );
}
