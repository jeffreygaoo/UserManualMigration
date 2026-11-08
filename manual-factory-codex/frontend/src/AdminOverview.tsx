import {useState} from 'react';
import {Api} from './api';
import {stateNames} from './content';
type Overview={storage:Record<string,number>;job_counts:Record<string,number>;recent_jobs:{id:string;project_name:string;state:string;error?:{code:string;message:string}}[];limits:{pending_jobs:number;export_timeout_seconds:number}};
export default function AdminOverview({api}:{api:Api}) {
 const [open,setOpen]=useState(false),[data,setData]=useState<Overview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(){setOpen(true);setBusy(true);setError('');try{setData(await api.get<Overview>('/system/overview'));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 const size=(bytes:number)=>(bytes/1024/1024).toFixed(1)+' MiB';
 return <section className="preview-note"><button disabled={busy} onClick={()=>open?setOpen(false):void load()}>管理员运行概览</button>{open&&<div>
 <button disabled={busy} onClick={()=>void load()}>{busy?'读取中…':'刷新运行数据'}</button>{error&&<p role="alert">{error}</p>}
 {data&&<><h3>存储与任务</h3><p>已用 {size(data.storage.used_bytes)} · 已预留 {size(data.storage.reserved_bytes)} · 应用预算 {size(data.storage.quota_bytes)} · 磁盘空闲 {size(data.storage.free_bytes)}</p>
 <p>队列上限 {data.limits.pending_jobs}，导出总时限 {data.limits.export_timeout_seconds} 秒。</p>
 <p>{Object.entries(data.job_counts).map(([state,count])=>`${stateNames[state]||state} ${count}`).join(' · ')||'暂无导出任务'}</p>
 <h3>最近 50 项任务</h3>{data.recent_jobs.map(job=><p key={job.id}><strong>{job.project_name}</strong> · {stateNames[job.state]||job.state} · {job.id}{job.error&&<span> · {job.error.code}：{job.error.message}</span>}</p>)}
 <h3>历史保留</h3><p>不自动删除。离线工具默认只处理已归档项目，保留最近 3 批成功产物，过期阈值 30 天，孤立目录阈值 7 天；管理员运行命令时可调整。执行前必须停机、排空队列并备份。</p>
 <p>此页面只读，不执行清理。应用预算不是操作系统磁盘硬配额。</p></>}
 </div>}</section>;
}
