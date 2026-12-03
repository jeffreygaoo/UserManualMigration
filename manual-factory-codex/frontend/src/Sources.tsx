import { useEffect, useState } from 'react';
import GitAccess from './GitAccess';
import GitPushModal from './GitPushModal';
import { ArrowUpRight, Check, Copy, FolderOpen, GitBranch, Layers, Plus, Send, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { Api } from './api';
import { copyTextToClipboard } from './clipboard';
import type { Actor, Baseline, Manifest } from './types';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal } from './ui';
import HelpButton from './help/HelpButton';
type Deletion={baseline_id:string;name:string;can_delete:boolean;projects:{id:string;name:string;status:string}[];confirmation:string;plan_token:string};
type Method='local'|'zip'|'git';
type Capabilities={deployment_mode:'windows'|'server'|'development';source_import_methods:Method[]};
const methodInfo={local:{label:'本地目录',icon:FolderOpen},zip:{label:'上传 ZIP',icon:Upload},git:{label:'Git 仓库',icon:GitBranch}};
function shortRepo(url:string){return url.replace(/^https?:\/\/[^/]+\//,'').replace(/\.git$/,'')||url;}
export default function Sources({ api, actor, onHelp }: {
    api: Api;
    actor: Actor;
    onHelp?: () => void;
}) {
    const [items, setItems] = useState<Baseline[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
    const [show, setShow] = useState(false), [mode, setMode] = useState<Method>('local'), [busy, setBusy] = useState(false), [detail, setDetail] = useState<Manifest | null>(null);
    const [name, setName] = useState(''), [directory, setDirectory] = useState(''), [url, setUrl] = useState(''), [ref, setRef] = useState('HEAD');
    const [file,setFile]=useState<File|null>(null),[progress,setProgress]=useState(0);
    const [capabilities,setCapabilities]=useState<Capabilities|null>(null);
    const [deletion,setDeletion]=useState<Deletion|null>(null),[confirmation,setConfirmation]=useState(''),[deleteError,setDeleteError]=useState(''),[notice,setNotice]=useState('');
    const [pushTarget,setPushTarget]=useState<Baseline|null>(null);
    const [copiedId,setCopiedId]=useState('');
    function copyRepoUrl(id:string,repoUrl:string){void copyTextToClipboard(repoUrl).then(()=>{setCopiedId(id);window.setTimeout(()=>setCopiedId(cur=>cur===id?'':cur),1800);}).catch(()=>setError('复制失败，请从提示中手动复制仓库地址。'));}
    async function previewDelete(b:Baseline){
        setBusy(true);setError('');setDeleteError('');setConfirmation('');
        try{setDeletion(await api.get<Deletion>(`/baselines/${b.id}/deletion-preview`));}catch(e){setError((e as Error).message);}finally{setBusy(false);}
    }
    async function remove(e:React.FormEvent){
        e.preventDefault();if(!deletion||busy)return;setBusy(true);setDeleteError('');
        try{const result=await api.send<{deleted:boolean;cleanup_pending:boolean}>(`/baselines/${deletion.baseline_id}`,'DELETE',{confirmation,plan_token:deletion.plan_token});setDeletion(null);setDetail(null);setNotice(result.cleanup_pending?'标准手册源已删除，快照文件将在后台继续清理。':'标准手册源已删除，工具内的快照文件已清理。');await reload();}
        catch(e){setDeleteError((e as Error).message);}finally{setBusy(false);}
    }
    const reload = () => {setLoading(true);setError('');return Promise.all([api.get<Baseline[]>('/baselines'),api.get<Capabilities>('/runtime/capabilities')]).then(([baselines,cap])=>{
        if(!cap.source_import_methods.length||cap.source_import_methods.some(m=>!methodInfo[m]))throw new Error('无法识别当前部署的导入方式，请更新页面后重试。');
        setItems(baselines);setCapabilities(cap);setMode(current=>cap.source_import_methods.includes(current)?current:cap.source_import_methods[0]);
    }).catch(e=>{setCapabilities(null);setError(e.message);}).finally(()=>setLoading(false));};
    useEffect(() => { void reload(); }, [api]);
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        if(!capabilities?.source_import_methods.includes(mode)){setError('当前部署不支持该导入方式，请重新加载页面。');return;}
        if(mode==='zip'&&(!file||!file.name.toLowerCase().endsWith('.zip')||file.size>128*1024**2)){setError('请选择不超过 128 MiB 的 ZIP 文件。');return;}
        setProgress(0);setBusy(true);
        setError('');
        try {
            const input = mode === 'local' ? { display_name: name, directory } : { display_name: name, repository_url: url, ref };
            if(mode==='zip')await api.uploadZip(name,file!,setProgress);
            else await api.send(`/sources/import/${mode}`, 'POST', input);
            setFile(null);
            setShow(false);
            await reload();
        }
        catch (e) {
            setError((e as Error).message);
        }
        finally {
            setBusy(false);
        }
    }
    return <div className="page"><div className="page-heading"><div><span className="eyebrow">CONTENT FOUNDATION</span><h1>标准手册源</h1><p>固定一份标准基线，让每个项目的差异都有出处。</p></div><span style={{display:'flex',gap:8}}>{onHelp&&<HelpButton onClick={onHelp}/>}
    {actor.role === 'admin' && <Button kind="primary" disabled={loading||!capabilities} onClick={() => { setError(''); setShow(true); }}><Plus size={17}/>导入标准手册</Button>}</span></div>
    {notice&&<p role="status">{notice}</p>}
    <ErrorBox error={error} onClose={() => setError('')}/>
    {!loading&&!capabilities&&<Button onClick={()=>void reload()}>重试加载导入方式</Button>}
    <div className="notice"><ShieldCheck size={19}/><span>导入后保留独立快照。项目编辑不会写回标准目录或仓库。</span></div>
    {loading ? <Busy /> : !items.length ? <Empty title="从一份标准手册开始" action={actor.role === 'admin' && capabilities ? <Button onClick={() => setShow(true)}>导入手册源</Button> : undefined}>{capabilities?.deployment_mode==='server'?'支持上传当前电脑上的 ZIP 或从 Git 仓库导入，无需填写服务器目录。':capabilities?.deployment_mode==='windows'?'支持从本机目录或 Git 仓库导入标准手册。':'请选择当前部署支持的方式导入标准手册。'}{actor.role !== 'admin' && '请联系管理员导入。'}</Empty> : <div className="source-grid">{items.map((b, i) => <article className="source-card" key={b.id}><button className="source-detail" disabled={busy} onClick={() => { setError(''); api.get<Manifest>(`/baselines/${b.id}`).then(setDetail).catch(e => setError(e.message)); }}><div className="card-top"><span className="square-icon"><Layers size={23}/></span><div style={{display:'flex',gap:6,flexWrap:'wrap'}}><Badge tone="green">固定基线</Badge>{b.source_kind==='project_snapshot'&&<Badge tone="neutral">来自项目：{b.origin?.project_name||'项目快照'}</Badge>}</div></div><h3>{b.display_name || `标准基线 ${i + 1}`}</h3><p>{b.documents ?? '—'} 篇章节 · {new Date(b.created_at).toLocaleDateString('zh-CN')}</p><footer><code>{b.id.slice(0, 17)}…</code><ArrowUpRight size={17}/></footer></button>{b.last_push&&<div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,padding:'6px 16px 0',fontSize:12}}><span className="muted" style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={`已推送仓库：${b.last_push.repository_url}\n分支：${b.last_push.branch}${b.last_push.commit_sha?`\n提交：${b.last_push.commit_sha}`:''}`}>已推送：{b.last_push.target_name||shortRepo(b.last_push.repository_url)} · <code>{b.last_push.branch}</code></span><Button type="button" aria-label={`复制仓库地址 ${b.last_push.repository_url}`} title={`复制完整仓库地址：${b.last_push.repository_url}`} onClick={()=>copyRepoUrl(b.id,b.last_push!.repository_url)}>{copiedId===b.id?<><Check size={12}/>已复制</>:<><Copy size={12}/>复制仓库</>}</Button></div>}<div className="source-actions"><span className="muted">{b.project_count ? `${b.project_count} 个项目使用中（含归档）` : '未被项目使用'}</span><span style={{display:'flex',gap:6}}>{(actor.role==='admin'||actor.role==='editor')&&<Button aria-label={`推送到 GitLab ${b.display_name||b.id}`} disabled={busy} onClick={()=>setPushTarget(b)}><Send size={15}/>推送到 GitLab</Button>}{actor.role==='admin'&&<Button aria-label={`删除标准源 ${b.display_name||b.id}`} disabled={busy} title={b.project_count?'点击查看引用该标准源的项目清单':'删除未使用的标准源'} onClick={()=>void previewDelete(b)}><Trash2 size={16}/>删除</Button>}</span></div></article>)}</div>}
    {pushTarget&&<GitPushModal api={api} baseline={pushTarget} onPushed={()=>void reload()} onClose={()=>setPushTarget(null)}/>}
    {deletion&&<Modal title="删除标准手册源" onClose={()=>{if(!busy)setDeletion(null);}}>{deletion.can_delete?<form onSubmit={remove}><p>将删除“{deletion.name}”及工具内导入的快照和图片文件，删除后无法在工具中恢复。原始目录、上传前的 ZIP 和 Git 仓库不会被修改；需要时可重新导入。</p><Field label="删除确认" hint={`请输入：${deletion.confirmation}`}><input autoFocus autoComplete="off" disabled={busy} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></Field><ErrorBox error={deleteError}/><div className="form-footer"><Button type="button" disabled={busy} onClick={()=>setDeletion(null)}>取消</Button><Button kind="danger" disabled={busy||confirmation!==deletion.confirmation}>{busy?'正在删除…':'确认删除'}</Button></div></form>:<><p>标准手册源「<strong>{deletion.name}</strong>」正被以下 <strong>{deletion.projects.length}</strong> 个项目使用，暂不能删除。请先在「项目手册」中彻底删除这些项目（归档项目仍依赖标准源）后再试：</p><ul style={{margin:'12px 0 18px',paddingLeft:20,display:'flex',flexDirection:'column',gap:6}}>{deletion.projects.map(p=><li key={p.id}><span>{p.name}</span> <Badge tone={p.status==='archived'?'neutral':'green'}>{p.status==='archived'?'已归档':'草稿'}</Badge></li>)}</ul><div className="form-footer"><Button kind="primary" onClick={()=>setDeletion(null)}>我知道了</Button></div></>}</Modal>}
    {show && <Modal title="导入标准手册" onClose={() => { if (!busy)
        setShow(false); }}><form onSubmit={submit}><div className="segmented">{capabilities?.source_import_methods.map(method=>{const Icon=methodInfo[method].icon;return <button key={method} disabled={busy} type="button" className={mode===method?'active':''} onClick={()=>{setMode(method);setError('');}}><Icon size={16}/>{methodInfo[method].label}</button>;})}</div><Field label="手册名称"><input disabled={busy} required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="例如：标准云平台用户手册"/></Field>{mode === 'zip' ? <><Field label="手册工程 ZIP" hint="从当前电脑上传完整 Docusaurus 工程，包含 package.json、docusaurus.config、docs 和图片资源。支持根目录或一层外目录；请勿包含 node_modules、build 或密钥文件。"><input disabled={busy} required type="file" accept=".zip,application/zip" onChange={e=>{setFile(e.target.files?.[0]||null);setError('');}}/></Field><p className="muted">压缩包不超过 128 MiB，解压后不超过 256 MiB、最多 20000 项。上传后静态校验，不执行工程脚本。</p>{busy&&<div role="status"><progress aria-label="ZIP 上传进度" max={100} value={progress}/><p>{progress<100?`正在上传 ${progress}%`:'上传完成，正在校验工程并建立基线…'}</p></div>}</> : mode === 'local' ? <Field label="目录路径" hint="目录位于运行后端的电脑，并需在管理员授权范围内。"><input disabled={busy} required value={directory} onChange={e => setDirectory(e.target.value)} placeholder="D:/authorized/manual-source"/></Field> : <><Field label="Git 仓库地址" hint="支持已授权主机上的公开或私有 HTTPS 仓库；请勿在地址中填写令牌。"><input disabled={busy} required type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://git.example.com/team/manual.git"/></Field><Field label="分支、Tag 或 Commit"><input disabled={busy} required value={ref} onChange={e => setRef(e.target.value)}/></Field><GitAccess api={api} url={url} gitRef={ref} busy={busy} onBusy={setBusy}/></>}<ErrorBox error={error}/><div className="form-footer"><Button type="button" onClick={() => setShow(false)} disabled={busy}>取消</Button><Button kind="primary" disabled={busy}>{busy ? '正在校验并导入…' : '校验并导入'}</Button></div></form></Modal>}
    {detail && <Modal title="基线信息与导入报告" onClose={() => setDetail(null)}><div className="report-summary"><b>{detail.documents.length} 篇文档</b><span>Docusaurus {detail.package.docusaurus}</span><span>{detail.package.package_manager}</span></div><Field label="固定版本"><code className="break-code">{detail.provenance.resolved_revision}</code></Field><h4>识别到的组件</h4><div className="chips">{Object.entries(detail.components).map(([k, v]) => <Badge key={k}>{k} × {v}</Badge>)}{!Object.keys(detail.components).length && <p>普通 Markdown，无自定义组件。</p>}</div><h4>导入诊断</h4>{detail.diagnostics.map((d, i) => <p className="diagnostic-line" key={i}>{d.message}</p>)}<p className="muted">静态导入未执行站点构建。Word 转换限制会在项目内容检查中单独列出。</p></Modal>}
  </div>;
}
