import {useState} from 'react';
import HistoricalComparison from './HistoricalComparison';
import {Api} from './api';
import {stateNames} from './content';
type Revision={id:string;edit_version:number;created_at:string;content_revision_id:string;delivery:Record<string,string>;jobs:{id:string;state:string}[]};
export default function ReleaseHistory({api,projectId}:{api:Api;projectId:string}){
 const [items,setItems]=useState<Revision[]>([]),[open,setOpen]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function load(){setOpen(true);setBusy(true);setError('');try{setItems(await api.get<Revision[]>(`/projects/${projectId}/revisions`));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <section><button disabled={busy} onClick={()=>open?setOpen(false):void load()}>查看冻结交付版本</button>{open&&<div><button disabled={busy} onClick={()=>void load()}>刷新版本列表</button><p>记录生成任务入队时的内容快照，不代表发布审批；失败或排队任务也可能有快照。</p><HistoricalComparison api={api} projectId={projectId} items={items}/>{error&&<p role="alert">{error}</p>}{!busy&&!items.length&&<p>尚无冻结交付版本。</p>}{items.map(item=><article key={item.id} style={{margin:'12px 0'}}><strong>{item.delivery.manual_version||'未填写手册版本'}</strong><p>发布日期：{item.delivery.release_date||'未填写'} · 适用平台：{item.delivery.platform_version||'未填写'} · 编辑修订 {item.edit_version}</p><small>{new Date(item.created_at).toLocaleString('zh-CN')} · {item.id}</small><p>{item.jobs.map(job=>`${job.id.slice(-8)} ${stateNames[job.state]||job.state}`).join(' · ')}</p></article>)}</div>}</section>;
}
