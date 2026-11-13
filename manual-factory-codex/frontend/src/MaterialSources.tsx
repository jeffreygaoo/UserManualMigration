import MaterialPreview from './MaterialPreview';
import type {MaterialDetail} from './materials';
import {materialLocation} from './materialLocation';
import {useEffect,useState} from 'react';
import {Api} from './api';
import {Modal,Busy,ErrorBox,Button} from './ui';
type Source={batch_id:string|null;material_id:string;job_id:string|null;position:number|null;id:string;version_id:string;version:number;block_id:string;source_name:string;locator:string;created_at:string;excerpt:string|null;deleted_at:string|null};
function readable(raw:string|null){if(!raw)return '解析块已清理，保留来源位置记录。';try{const value=JSON.parse(raw);return typeof value==='string'?value:value.text||JSON.stringify(value.rows||value);}catch{return raw;}}
export default function MaterialSources({api,pid,chapterId,onClose}:{api:Api;pid:string;chapterId:string;onClose:()=>void}){
 const [expanded,setExpanded]=useState<string|null>(null);
 const [preview,setPreview]=useState<{detail:MaterialDetail;source:Source}|null>(null);
 const [items,setItems]=useState<Source[]>([]),[busy,setBusy]=useState(true),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 useEffect(()=>{let live=true;setBusy(true);setError('');api.get<{items:Source[]}>(`/material-projects/${pid}/chapters/${chapterId}/sources`).then(r=>{if(live)setItems(r.items);}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;};},[api,pid,chapterId,refresh]);
 if(preview)return <MaterialPreview api={api} detail={preview.detail} initialVersionId={preview.source.version_id} parseJobId={preview.source.job_id!} initialPosition={preview.source.position!} onClose={()=>setPreview(null)} onVersion={()=>{}}/>;
 const batches=Array.from(new Set(items.map(s=>s.batch_id||'legacy')));
 return <Modal title="章节素材来源" onClose={onClose}><p>以下为历史 AI 采用时选择的素材依据，不代表正文每一句均能由这些资料证明。人工修改正文不会改写历史记录。最多显示最近200条。</p><ErrorBox error={error}/>{busy?<Busy text="正在读取来源…"/>:<>{!items.length&&<p>当前章节暂无已采用的 AI 素材来源记录。</p>}{batches.map((batch,index)=><details key={batch} open={expanded===null?index===0:expanded===batch} onToggle={e=>{if(e.currentTarget.open)setExpanded(batch);}}><summary>{batch==='legacy'?'历史来源（批次未知）':'采用批次 · '+items.find(s=>s.batch_id===batch)?.created_at}</summary>{items.filter(s=>(s.batch_id||'legacy')===batch).map(s=><details key={s.id}><summary>{s.source_name} · 版本{s.version}{s.deleted_at?'（素材已删除）':''} · {s.created_at}</summary><p>来源位置：{materialLocation(s.locator)}</p><p>解析块：{s.block_id}</p><pre style={{whiteSpace:'pre-wrap',maxHeight:300,overflow:'auto'}}>{readable(s.excerpt)}</pre>{!s.deleted_at&&s.job_id&&s.position!==null?<Button onClick={()=>{setError('');api.get<MaterialDetail>('/materials/'+s.material_id).then(detail=>setPreview({detail,source:s})).catch(e=>setError(e.message));}}>查看原文</Button>:<p>素材已删除或解析块不可用，无法定位；来源记录仍保留。</p>}</details>)}</details>)}</>}<Button disabled={busy} onClick={()=>setRefresh(n=>n+1)}>刷新来源</Button></Modal>;
}
