import {useEffect,useState} from 'react';
import {Api} from './api';
import {Modal,Button,ErrorBox,Busy,useDialog} from './ui';
type Candidate={id:string;chapter_id:string;chapter_title:string;expires_at:number;expired:boolean;can_adopt:boolean;content?:string};
export default function MaterialCandidates({api,pid,revision,onClose,onAdopt}:{api:Api;pid:string;revision:number;onClose:()=>void;onAdopt:(id:string)=>Promise<void>}){
 const dialog=useDialog();
 const [items,setItems]=useState<Candidate[]>([]),[current,setCurrent]=useState<Candidate|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 const root=`/material-projects/${pid}/ai/candidates`;
 useEffect(()=>{let live=true;setBusy(true);api.get<{items:Candidate[]}>(root).then(r=>{if(live)setItems(r.items);}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;};},[api,root,refresh]);
 async function run(work:()=>Promise<void>){setBusy(true);setError('');try{await work();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <Modal title="我的候选文章" closeDisabled={busy} onClose={()=>{if(!busy)onClose();}}><p>本项目由你生成且未采用的候选，最多20份，生成后24小时过期。过期记录会自动清理；项目修订变化后不能采用。</p><ErrorBox error={error}/>{busy&&<Busy/>}<p>{items.length}/20份</p>{items.map(item=><div key={item.id}><span>{item.chapter_title} · {item.expired?'已过期':`有效至 ${new Date(item.expires_at*1000).toLocaleString()}`}</span><Button disabled={busy} onClick={()=>void run(async()=>setCurrent(await api.get<Candidate>(root+'/'+item.id)))}>打开候选</Button><Button disabled={busy} onClick={async()=>{if(await dialog.confirm({title:'丢弃候选',message:'确认丢弃该候选？已保存的正文和来源不受影响。',tone:'danger'}))void run(async()=>{await api.send(root+'/'+item.id,'DELETE',{});if(current?.id===item.id)setCurrent(null);setRefresh(n=>n+1);});}}>丢弃</Button></div>)}{!busy&&!items.length&&<p>暂无未采用候选。</p>}{current&&<section><h3>{current.chapter_title}</h3>{!current.can_adopt&&<p>候选已过期、章节不可用或项目修订已变化，仅可查看、复制或丢弃。</p>}<textarea aria-label="候选正文（可选中复制）" readOnly value={current.content||''} style={{width:'100%',minHeight:240}}/><Button disabled={busy||!current.can_adopt} onClick={()=>void run(async()=>{await api.get(root+'/'+current.id);await onAdopt(current.id);})}>确认采用并保存</Button></section>}<small>打开时及采用时均校验状态，当前项目修订{revision}。</small></Modal>;
}
