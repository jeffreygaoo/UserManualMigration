import {useEffect,useState} from 'react';
import './templates.css';
import {Api} from './api';
import WordTemplates,{type Catalog,type Template} from './WordTemplates';
import {Button,Busy,ErrorBox,Field,Modal} from './ui';
import HelpButton from './help/HelpButton';
type Plan={scope:'version'|'family';version_count:number;projects:{id:string;name:string}[];can_delete:boolean;confirmation:string;plan_token:string};
export default function TemplateCenter({api,onProject,onBack,onHelp}:{api:Api;onProject:(id:string)=>void;onBack?:()=>void;onHelp?:()=>void}){
 const [catalog,setCatalog]=useState<Catalog|null>(null),[edit,setEdit]=useState<string|null>(null),[expanded,setExpanded]=useState<Set<string>>(new Set()),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[deletion,setDeletion]=useState<{id:string;plan:Plan}|null>(null),[confirmation,setConfirmation]=useState('');
 const load=async()=>setCatalog(await api.get<Catalog>('/word-templates'));
 useEffect(()=>{let live=true;api.get<Catalog>('/word-templates').then(c=>{if(live)setCatalog(c);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[api]);
 async function run(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function remove(t:Template,scope:'version'|'family'){await run(async()=>{const plan=await api.get<Plan>(`/word-templates/${t.id}/deletion-preview?scope=${scope}`);setConfirmation('');setDeletion({id:t.id,plan});});}
 if(!catalog)return <main className="page template-center"><Busy text="正在读取 Word 模板…"/><ErrorBox error={error}/></main>;
 const groups=new Map<string,Template[]>();for(const t of catalog.templates){if(!groups.has(t.family))groups.set(t.family,[]);groups.get(t.family)!.push(t);}
 const row=(t:Template,history=false)=><tr key={t.id}><td>{history?'↳ ':''}{t.name}</td><td>版本 {t.version}{t.active?'':'（已停用）'}</td><td>{t.builtin?'内置':'自定义'}</td><td>{t.usage_count}{t.projects.map(p=><Button key={p.id} onClick={()=>onProject(p.id)}>{p.name}</Button>)}</td><td>{t.created_at?new Date(t.created_at).toLocaleDateString():'—'}</td><td><Button disabled={busy} onClick={()=>setEdit(t.id)}>{catalog.can_manage?'查看 / 编辑':'查看模板'}</Button>{!t.builtin&&catalog.can_manage&&<Button disabled={busy} onClick={()=>void remove(t,'version')}>删除版本</Button>}</td></tr>;
 return <main className="page template-center"><div className="page-heading"><div><h1>Word 模板</h1><p>统一维护格式和版本，在项目中选择使用。</p></div><div className="heading-actions">{onHelp&&<HelpButton onClick={onHelp}/>}{onBack&&<Button onClick={onBack}>返回项目</Button>}{catalog.can_manage&&<Button kind="primary" onClick={()=>setEdit(catalog.default_id)}>创建模板</Button>}</div></div><ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
 <div className="template-table-wrap"><table className="data-table"><thead><tr><th>模板名称</th><th>版本</th><th>类型</th><th>使用项目</th><th>创建时间</th><th>操作</th></tr></thead><tbody>{Array.from(groups,([family,versions])=>{const sorted=[...versions].sort((a,b)=>b.version-a.version),latest=sorted[0];return <Rows key={family}>{row(latest)}{!latest.builtin&&<tr><td colSpan={6}><Button onClick={()=>setExpanded(s=>{const n=new Set(s);n.has(family)?n.delete(family):n.add(family);return n;})}>{expanded.has(family)?'收起历史版本':`查看历史版本（${sorted.length}）`}</Button>{catalog.can_manage&&<Button disabled={busy} onClick={()=>void remove(latest,'family')}>删除整套模板</Button>}</td></tr>}{expanded.has(family)&&sorted.slice(1).map(t=>row(t,true))}</Rows>;})}</tbody></table></div>
 {edit&&<Modal title="模板样式与版本" onClose={()=>setEdit(null)}><WordTemplates api={api} initialId={edit} onSaved={()=>void load()}/></Modal>}
 {deletion&&<Modal title={deletion.plan.scope==='family'?'删除整套模板':'删除模板版本'} onClose={()=>{if(!busy)setDeletion(null);}}><p>本次移除{deletion.plan.version_count}个版本。已生成的交付和必要的归档副本继续保留。</p>{deletion.plan.projects.length>0?<><p>以下项目仍在使用，请先切换其模板：</p>{deletion.plan.projects.map(p=><p key={p.id}><Button onClick={()=>onProject(p.id)}>{p.name}</Button></p>)}</>:<><Field label="确认模板名称" hint={`请输入：${deletion.plan.confirmation}`}><input disabled={busy} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></Field><Button kind="primary" disabled={busy||confirmation.trim()!==deletion.plan.confirmation.trim()} onClick={()=>void run(async()=>{await api.send(`/word-templates/${deletion.id}`,'DELETE',{scope:deletion.plan.scope,confirmation,plan_token:deletion.plan.plan_token});setDeletion(null);await load();setNotice('模板已删除，历史交付继续保留。');})}>确认删除</Button></>}<ErrorBox error={error}/></Modal>}
 </main>;
}
import {Fragment,type ReactNode} from 'react';
function Rows({children}:{children:ReactNode}){return <Fragment>{children}</Fragment>;}
