import {useState} from 'react';
import ReleaseHistory from './ReleaseHistory';
import {Api} from './api';
import type {Project} from './types';
type Delivery={manual_version:string;release_date:string;platform_version:string};
type Issue={scope:string;severity:string;message:string;file?:string;title?:string};
type Report={edit_version:number;summary:Record<string,number>;issues:Issue[];build_validation:string;visual_qa:string};
export default function DeliveryPanel({api,project,onSaved,onNavigate}:{api:Api;project:Project;onSaved:(p:Project)=>void;onNavigate:(file:string)=>void}) {
 const [severity,setSeverity]=useState('all'),[scope,setScope]=useState('all');
 const [open,setOpen]=useState(false),[value,setValue]=useState<Delivery>({manual_version:'',release_date:'',platform_version:''}),[report,setReport]=useState<Report|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function show(){setError('');setBusy(true);try{const p=await api.get<Project&{config:{delivery?:Delivery}}>(`/projects/${project.id}`);if(p.edit_version!==project.edit_version)throw new Error('项目版本已变化，请先保存或重新加载编辑器。');setValue({manual_version:'',release_date:'',platform_version:'',...p.config.delivery});setOpen(true);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function save(){setBusy(true);setError('');try{onSaved(await api.send<Project>(`/projects/${project.id}/delivery`,'PUT',{expected_revision:project.edit_version,...value}));setReport(null);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function check(){setBusy(true);setError('');try{setReport(await api.get<Report>(`/projects/${project.id}/quality-report`));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 function download(){if(!report)return;const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='quality-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <div className="preview-note"><button disabled={busy} onClick={()=>open?setOpen(false):void show()}>交付版本与质量报告</button>{error&&<p role="alert">{error}</p>}{open&&<div>
 {(['manual_version','release_date','platform_version'] as const).map((key,i)=><label key={key} style={{display:'block',margin:'8px 0'}}>{['手册版本','发布日期','适用平台版本'][i]} <input type={key==='release_date'?'date':'text'} maxLength={80} value={value[key]} disabled={busy||!project.can_write||project.status==='archived'} onChange={e=>setValue({...value,[key]:e.target.value})}/></label>)}
 <button disabled={busy||!project.can_write||project.status==='archived'} onClick={()=>void save()}>保存交付信息</button> <button disabled={busy} onClick={()=>void check()}>生成已保存版本质量报告</button>
 <p>质量报告使用服务器已保存内容，未保存章节和上方未保存字段不参与报告。</p>
 {report&&<><p>修订 {report.edit_version} · {JSON.stringify(report.summary)} · 构建 {report.build_validation} · 视觉检查 {report.visual_qa}</p>{report.edit_version!==project.edit_version&&<p role="status">项目已变化，此报告已过时，请重新生成后定位问题。</p>}<button onClick={download}>下载 JSON 报告</button>
 <label>问题级别 <select value={severity} onChange={e=>setSeverity(e.target.value)}><option value="all">全部级别</option><option value="BLOCKER">阻断</option><option value="WARNING">警告</option><option value="INFO">信息</option></select></label>
 <label>问题范围 <select value={scope} onChange={e=>setScope(e.target.value)}><option value="all">全部范围</option><option value="source">源码</option><option value="word">Word</option></select></label>
 {report.issues.filter(issue=>(severity==='all'||issue.severity===severity)&&(scope==='all'||issue.scope===scope)).map((issue,i)=><p key={i}><strong>{issue.severity} · {issue.scope}</strong> {issue.title||issue.file||'项目'}：{issue.message} {issue.file&&<button disabled={report.edit_version!==project.edit_version} onClick={()=>onNavigate(issue.file!)}>定位章节 {issue.title||issue.file}</button>}</p>)}</>}
 <ReleaseHistory key={project.id} api={api} projectId={project.id}/>
 </div>}</div>;
}
