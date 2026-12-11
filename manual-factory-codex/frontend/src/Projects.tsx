import { useEffect, useState } from 'react';
import AdminOverview from './AdminOverview';
import { Archive, ArrowRight, BookOpen, Plus, Search, Trash2, Pencil } from 'lucide-react';
import { Api } from './api';
import type { Actor, Baseline, Manifest, Project } from './types';
import ScopeTree from './ScopeTree';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from './ui';
import HelpButton from './help/HelpButton';
type DeletePlan={project_id:string;name:string;counts:Record<string,number>;delivery_count:number;bytes:number;confirmation:string;plan_token:string};
export default function Projects({ api, actor, onOpen, onOpenPrd, onHelp }: {
    api: Api;
    actor: Actor;
    onOpen: (id: string) => void;
    onOpenPrd?: (id: string) => void;
    onHelp?: () => void;
}) {
    const [items, setItems] = useState<Project[]>([]), [baselines, setBaselines] = useState<Baseline[]>([]), [loading, setLoading] = useState(true), [query, setQuery] = useState(''), [error, setError] = useState('');
    const [show, setShow] = useState(false), [name, setName] = useState(''), [customer, setCustomer] = useState(''), [platform, setPlatform] = useState(''), [baseline, setBaseline] = useState(''), [manifest, setManifest] = useState<Manifest | null>(null), [excluded, setExcluded] = useState<string[]>([]), [busy, setBusy] = useState(false);
    const [deletion,setDeletion]=useState<DeletePlan|null>(null),[confirmation,setConfirmation]=useState(''),[deleteError,setDeleteError]=useState(''),[notice,setNotice]=useState('');
    const [renaming,setRenaming]=useState<Project|null>(null),[newName,setNewName]=useState(''),[renameError,setRenameError]=useState('');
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
    async function previewDelete(p:Project) {
        setError('');setBusy(true);setDeleteError('');setConfirmation('');
        try {setDeletion(await api.get<DeletePlan>(`/projects/${p.id}/deletion-preview`));}
        catch(e){setError((e as Error).message);}finally{setBusy(false);}
    }
    async function deleteProject(e:React.FormEvent) {
        e.preventDefault();if(!deletion||confirmation!==deletion.confirmation)return;
        setBusy(true);setDeleteError('');
        try {
            const result=await api.send<{cleanup_pending:boolean}>(`/projects/${deletion.project_id}/delete`,'POST',{confirmation,plan_token:deletion.plan_token});
            setDeletion(null);setNotice(result.cleanup_pending?'项目已删除，部分文件暂时被占用，后台将继续清理。':'项目已删除。');await reload();
        } catch(e){setDeleteError((e as Error).message);}finally{setBusy(false);}
    }
    async function renameProject(e:React.FormEvent) {
        e.preventDefault();if(!renaming||!newName.trim())return;
        setBusy(true);setRenameError('');
        try {await api.send(`/projects/${renaming.id}/name`,'PUT',{name:newName,expected_revision:renaming.edit_version});setRenaming(null);setNotice('项目名称已更新。');await reload();}
        catch(e){setRenameError((e as Error).message);}finally{setBusy(false);}
    }
    const filtered = items.filter(p => (p.name + ' ' + p.customer + ' ' + p.creator_name).toLowerCase().includes(query.toLowerCase()));
    return <div className="page"><div className="page-heading"><div><span className="eyebrow">YOUR MANUALS</span><h1>项目手册</h1><p>从标准出发，为每一次交付保留恰好的内容。</p></div><span style={{display:'flex',gap:8}}>{onHelp&&<HelpButton onClick={onHelp}/>}
    {actor.role !== 'viewer' && <Button kind="primary" onClick={() => { setError(''); setShow(true); }}><Plus size={18}/>新建项目手册</Button>}</span></div>
    <ErrorBox error={error} onClose={() => setError('')}/>
    {notice&&<p role="status">{notice}</p>}
    {actor.role==='admin'&&<AdminOverview api={api}/>}
    <div className="overview-strip"><div><b>{items.filter(p => p.status !== 'archived').length.toString().padStart(2, '0')}</b><span>正在维护的项目</span></div><div><b>{baselines.length.toString().padStart(2, '0')}</b><span>可用标准基线</span></div><div className="overview-message"><BookOpen size={24}/><span>一份项目内容<br /><strong>两种交付形式</strong></span></div></div>
    <div className="list-toolbar"><h2>所有项目 <span>{items.length}</span></h2><label className="search"><Search size={16}/><input aria-label="搜索项目" placeholder="搜索项目、客户或创建人" value={query} onChange={e => setQuery(e.target.value)}/></label></div>
    {loading ? <Busy /> : !filtered.length ? <Empty title={items.length ? '没有匹配的项目' : '你的第一本项目手册，尚待开启'} action={!items.length && actor.role !== 'viewer' ? <Button onClick={() => setShow(true)}>创建项目手册<ArrowRight size={16}/></Button> : undefined}>{items.length ? '试试其他项目名或客户名称。' : '选择标准基线、调整内容范围，再生成项目专属的手册。'}</Empty> : <div className="project-list"><div className="project-row table-label"><span>项目名称</span><span>标准基线</span><span>创建人</span><span>状态</span><span>最近更新</span><span /></div>{filtered.map(p => <div className="project-row" key={p.id}><button className="project-name" onClick={() => onOpen(p.id)}><span className="project-symbol"><BookOpen size={20}/></span><span><b>{p.name}</b><small>{p.customer || '未填写客户'} · 修订 {p.edit_version}</small></span></button><span className="baseline-label">{baselines.find(b => b.id === p.baseline_id)?.display_name || '标准基线'}<small>{p.baseline_id.slice(-8)}</small></span><span className="project-creator" title={p.creator_name}>{p.creator_name}</span><span><Badge tone={p.status === 'archived' ? 'neutral' : 'green'}>{p.status === 'archived' ? '已归档' : '草稿'}</Badge>{!p.can_write && <small className="muted">只读</small>}</span><time>{new Date(p.updated_at).toLocaleDateString('zh-CN')}</time><div className="row-actions">{onOpenPrd&&<button aria-label={`需求规格 ${p.name}`} title="打开项目需求规格说明书" onClick={()=>onOpenPrd(p.id)} style={{fontSize:12,padding:'4px 8px'}}>需规</button>}{p.can_write&&p.status!=='archived'&&<button aria-label={`修改项目名称 ${p.name}`} title="修改项目名称" disabled={busy} onClick={()=>{setRenaming(p);setNewName(p.name);setRenameError('');}}><Pencil size={16}/></button>}{p.can_write && <button title={p.status === 'archived' ? '恢复项目' : '归档项目'} onClick={() => void archive(p)}><Archive size={16}/></button>}{(actor.role==='admin'||(actor.role!=='viewer'&&p.owner===actor.id))&&<button aria-label={`删除项目 ${p.name}`} title="删除项目" disabled={busy} onClick={()=>void previewDelete(p)}><Trash2 size={16}/></button>}<button aria-label={`打开 ${p.name}`} onClick={() => onOpen(p.id)}><ArrowRight size={18}/></button></div></div>)}</div>}
    {renaming&&<Modal title="修改项目名称" onClose={()=>{if(!busy)setRenaming(null);}}><form onSubmit={renameProject}><Field label="项目名称"><input autoFocus required maxLength={200} value={newName} onChange={e=>setNewName(e.target.value)} disabled={busy}/></Field><p className="muted">修改后用于项目展示及后续交付，已有交付文件保留原名称。</p><ErrorBox error={renameError}/><div className="form-footer"><Button type="button" disabled={busy} onClick={()=>setRenaming(null)}>取消</Button><Button type="submit" kind="primary" disabled={busy||!newName.trim()}>{busy?'保存中…':'保存名称'}</Button></div></form></Modal>}
    {deletion&&<Modal title="删除项目" onClose={()=>{if(!busy)setDeletion(null);}}><form onSubmit={deleteProject}><p>将永久删除项目「{deletion.name}」的编辑内容、上传图片、AI 草稿、成员授权及全部交付文件。标准基线和其他项目不受影响。</p><p className="warning-text">此操作无法在页面撤销。如只需暂停维护，请使用归档。</p><p>编辑记录 {deletion.counts.overrides} 条 · 上传图片 {deletion.counts.assets} 张 · AI 草稿 {deletion.counts.ai_drafts} 份 · 成员授权 {deletion.counts.memberships} 项 · 交付批次 {deletion.delivery_count} 个</p><Field label="删除项目确认文字" hint={`请输入：${deletion.confirmation}`}><input autoFocus value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off" disabled={busy}/></Field><ErrorBox error={deleteError}/><div className="form-footer"><Button type="button" disabled={busy} onClick={()=>setDeletion(null)}>取消</Button><Button type="submit" kind="danger-quiet" disabled={busy||confirmation!==deletion.confirmation}>{busy?'删除中…':'确认删除项目'}</Button></div></form></Modal>}
    {show && <Modal title="新建项目手册" onClose={() => { if (!busy)
        setShow(false); }}><form onSubmit={create}><Field label="项目名称"><input required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="例如：产业园算力平台用户手册"/></Field><div className="form-columns"><Field label="客户名称"><input value={customer} onChange={e => setCustomer(e.target.value)}/></Field><Field label="平台显示名称" hint="该字段填写后主要用于 Word 模板中的平台信息展示，不会自动修改手册中的内容。"><input value={platform} onChange={e => setPlatform(e.target.value)}/></Field></div><Field label="标准基线"><select required value={baseline} onChange={e => setBaseline(e.target.value)}><option value="">请选择标准手册</option>{baselines.map(b => <option key={b.id} value={b.id}>{b.display_name || b.id}</option>)}</select></Field>{!baselines.length && <p className="warning-text">尚无基线，请先让管理员导入标准手册。</p>}{manifest && <div className="field"><span>交付范围</span><ScopeTree documents={manifest.documents} excluded={excluded} onChange={setExcluded} disabled={busy}/><small>展开目录可选择子目录或单篇章节；父目录支持批量勾选。</small></div>}<p className="muted">已有文字可进入项目后使用“批量替换”，预览命中内容后再应用。</p><ErrorBox error={error}/><div className="form-footer"><Button type="button" onClick={() => setShow(false)} disabled={busy}>取消</Button><Button kind="primary" disabled={busy || !manifest}>{busy ? '创建中…' : '创建并开始编辑'}<ArrowRight size={16}/></Button></div></form></Modal>}
  </div>;
}
