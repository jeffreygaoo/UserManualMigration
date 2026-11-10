import { useEffect, useState } from 'react';
import AdminOverview from './AdminOverview';
import { Archive, ArrowRight, BookOpen, Plus, Search } from 'lucide-react';
import { Api } from './api';
import type { Actor, Baseline, Manifest, Project } from './types';
import ScopeTree from './ScopeTree';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from './ui';
export default function Projects({ api, actor, onOpen }: {
    api: Api;
    actor: Actor;
    onOpen: (id: string) => void;
}) {
    const [items, setItems] = useState<Project[]>([]), [baselines, setBaselines] = useState<Baseline[]>([]), [loading, setLoading] = useState(true), [query, setQuery] = useState(''), [error, setError] = useState('');
    const [show, setShow] = useState(false), [name, setName] = useState(''), [customer, setCustomer] = useState(''), [platform, setPlatform] = useState(''), [baseline, setBaseline] = useState(''), [manifest, setManifest] = useState<Manifest | null>(null), [excluded, setExcluded] = useState<string[]>([]), [busy, setBusy] = useState(false);
    const reload = () => Promise.all([api.get<Project[]>('/projects'), api.get<Baseline[]>('/baselines')]).then(([p, b]) => { setItems(p); setBaselines(b); }).catch(e => setError(e.message)).finally(() => setLoading(false));
    useEffect(() => { void reload(); }, [api]);
    useEffect(() => { let valid = true; setManifest(null); setExcluded([]); if (baseline)
        api.get<Manifest>(`/baselines/${baseline}`).then(m => { if (valid)
            setManifest(m); }).catch(e => { if (valid)
            setError(e.message); }); return () => { valid = false; }; }, [baseline, api]);
    async function create(e: React.FormEvent) { e.preventDefault(); setBusy(true); setError(''); try {
        const p = await api.send<Project>('/projects', 'POST', { name, customer, platform_name: platform, baseline_id: baseline, excluded_document_ids: excluded });
        onOpen(p.id);
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    async function archive(p: Project) { if (!confirm(p.status === 'archived' ? '恢复这个项目？' : '归档后将停止内容编辑，历史交付文件仍可下载。确认归档？'))
        return; try {
        await api.send(`/projects/${p.id}/archive`, 'PUT', { expected_revision: p.edit_version, archived: p.status !== 'archived' });
        await reload();
    }
    catch (e) {
        setError((e as Error).message);
    } }
    const filtered = items.filter(p => (p.name + ' ' + p.customer).toLowerCase().includes(query.toLowerCase()));
    return <div className="page"><div className="page-heading"><div><span className="eyebrow">YOUR MANUALS</span><h1>项目手册</h1><p>从标准出发，为每一次交付保留恰好的内容。</p></div>{actor.role !== 'viewer' && <Button kind="primary" onClick={() => { setError(''); setShow(true); }}><Plus size={18}/>新建项目手册</Button>}</div>
    <ErrorBox error={error} onClose={() => setError('')}/>
    {actor.role==='admin'&&<AdminOverview api={api}/>}
    <div className="overview-strip"><div><b>{items.filter(p => p.status !== 'archived').length.toString().padStart(2, '0')}</b><span>正在维护的项目</span></div><div><b>{baselines.length.toString().padStart(2, '0')}</b><span>可用标准基线</span></div><div className="overview-message"><BookOpen size={24}/><span>一份项目内容<br /><strong>两种交付形式</strong></span></div></div>
    <div className="list-toolbar"><h2>所有项目 <span>{items.length}</span></h2><label className="search"><Search size={16}/><input aria-label="搜索项目" placeholder="搜索项目或客户" value={query} onChange={e => setQuery(e.target.value)}/></label></div>
    {loading ? <Busy /> : !filtered.length ? <Empty title={items.length ? '没有匹配的项目' : '你的第一本项目手册，尚待开启'} action={!items.length && actor.role !== 'viewer' ? <Button onClick={() => setShow(true)}>创建项目手册<ArrowRight size={16}/></Button> : undefined}>{items.length ? '试试其他项目名或客户名称。' : '选择标准基线、调整内容范围，再生成项目专属的手册。'}</Empty> : <div className="project-list"><div className="project-row table-label"><span>项目名称</span><span>标准基线</span><span>状态</span><span>最近更新</span><span /></div>{filtered.map(p => <div className="project-row" key={p.id}><button className="project-name" onClick={() => onOpen(p.id)}><span className="project-symbol"><BookOpen size={20}/></span><span><b>{p.name}</b><small>{p.customer || '未填写客户'} · 修订 {p.edit_version}</small></span></button><span className="baseline-label">{baselines.find(b => b.id === p.baseline_id)?.display_name || '标准基线'}<small>{p.baseline_id.slice(-8)}</small></span><span><Badge tone={p.status === 'archived' ? 'neutral' : 'green'}>{p.status === 'archived' ? '已归档' : '草稿'}</Badge>{!p.can_write && <small className="muted">只读</small>}</span><time>{new Date(p.updated_at).toLocaleDateString('zh-CN')}</time><div className="row-actions">{p.can_write && <button title={p.status === 'archived' ? '恢复项目' : '归档项目'} onClick={() => void archive(p)}><Archive size={16}/></button>}<button aria-label={`打开 ${p.name}`} onClick={() => onOpen(p.id)}><ArrowRight size={18}/></button></div></div>)}</div>}
    {show && <Modal title="新建项目手册" onClose={() => { if (!busy)
        setShow(false); }}><form onSubmit={create}><Field label="项目名称"><input required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="例如：产业园算力平台用户手册"/></Field><div className="form-columns"><Field label="客户名称"><input value={customer} onChange={e => setCustomer(e.target.value)}/></Field><Field label="平台显示名称" hint="该字段填写后主要用于 Word 模板中的平台信息展示，不会自动修改手册中的内容。"><input value={platform} onChange={e => setPlatform(e.target.value)}/></Field></div><Field label="标准基线"><select required value={baseline} onChange={e => setBaseline(e.target.value)}><option value="">请选择标准手册</option>{baselines.map(b => <option key={b.id} value={b.id}>{b.display_name || b.id}</option>)}</select></Field>{!baselines.length && <p className="warning-text">尚无基线，请先让管理员导入标准手册。</p>}{manifest && <div className="field"><span>交付范围</span><ScopeTree documents={manifest.documents} excluded={excluded} onChange={setExcluded} disabled={busy}/><small>展开目录可选择子目录或单篇章节；父目录支持批量勾选。</small></div>}<p className="muted">正文占位符可在项目变量中设置；已有文字可进入项目后使用“批量替换”。</p><ErrorBox error={error}/><div className="form-footer"><Button type="button" onClick={() => setShow(false)} disabled={busy}>取消</Button><Button kind="primary" disabled={busy || !manifest}>{busy ? '创建中…' : '创建并开始编辑'}<ArrowRight size={16}/></Button></div></form></Modal>}
  </div>;
}
