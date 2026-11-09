import {useState} from 'react';
import {Api} from './api';
import type {Job} from './types';
import {Button,ErrorBox,Modal,Field} from './ui';
type Plan={job_ids:string[];confirmation:string;plan_token:string;bytes:number;directories:{relative:string}[];preserved:string[]};
export default function DeleteDeliveries({api,projectId,jobs,onDone}:{api:Api;projectId:string;jobs:Job[];onDone:()=>Promise<unknown>}){
 const [selected,setSelected]=useState<string[]>([]),[plan,setPlan]=useState<Plan|null>(null),[text,setText]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const eligible=jobs.filter(j=>!['queued','running'].includes(j.state)&&(j.state!=='deleted'||j.result?.deletion?.cleanup_pending));
 async function preview(ids:string[]){setBusy(true);setError('');setNotice('');setText('');try{setPlan(await api.send(`/projects/${projectId}/exports/deletion-preview`,'POST',{job_ids:ids}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function remove(){if(!plan||text!==plan.confirmation)return;setBusy(true);setError('');try{const result=await api.send<{cleanup_pending_job_ids:string[]}>(`/projects/${projectId}/exports/delete`,'POST',{job_ids:plan.job_ids,confirmation:text,plan_token:plan.plan_token});setPlan(null);setSelected([]);setNotice(result.cleanup_pending_job_ids.length?'记录已删除，部分文件被占用；解除占用后可重新清理。':'所选历史交付文件已删除。');await onDone();}catch(e){setError((e as Error).message);setPlan(null);}finally{setBusy(false);}}
 return <section><h4>清理历史交付</h4><p>选择批次后查看删除范围。当前文章、图片和项目配置保留；已删除的交付文件无法恢复。</p><ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
 {eligible.map(j=><div key={j.id}><label><input type="checkbox" disabled={busy} checked={selected.includes(j.id)} onChange={e=>setSelected(v=>e.target.checked?[...v,j.id]:v.filter(x=>x!==j.id))}/> {new Date(j.created_at).toLocaleString('zh-CN')} · {j.id.slice(-8)} {j.state==='deleted'?'（已删除，可重试残留清理）':''}</label> <Button disabled={busy} onClick={()=>void preview([j.id])}>{j.state==='deleted'?'清理残留':'删除此批次'}</Button></div>)}
 <Button disabled={busy||!selected.length||selected.length>100} onClick={()=>void preview(selected)}>删除所选批次（{selected.length}）</Button>
 {plan&&<Modal title="确认删除历史交付文件" onClose={()=>{if(!busy)setPlan(null);}}><div className="export-intro"><div><p>将删除 {plan.job_ids.length} 个交付批次，预计释放 {(plan.bytes/1024/1024).toFixed(2)} MB。</p>{plan.job_ids.map(id=><p key={id}>{id}</p>)}<p>范围：交付文件、批次报告及不再使用的冻结快照。保留当前项目内容及其他批次引用的快照（{plan.preserved.length} 处）。</p><details><summary>查看文件目录</summary>{plan.directories.map(d=><p key={d.relative}>{d.relative}</p>)}</details><p>此操作无法撤销。请输入：<strong>{plan.confirmation}</strong></p><Field label="删除确认文字"><input autoComplete="off" value={text} disabled={busy} onChange={e=>setText(e.target.value)}/></Field><Button onClick={()=>setPlan(null)} disabled={busy}>取消</Button><Button disabled={busy||text!==plan.confirmation} onClick={()=>void remove()}>{busy?'正在删除…':'确认永久删除'}</Button></div></div></Modal>}
 </section>;
}
