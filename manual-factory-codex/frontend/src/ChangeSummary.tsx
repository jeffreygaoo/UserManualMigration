import {useState} from 'react';
import {Api} from './api';
import {stateNames} from './content';
type Summary={edit_version:number;counts:Record<string,number>;chapters:{id:string;title:string;file:string;state:string}[];excluded_modules:string[];variable_keys:string[];image_replacements:{resource:string}[];reordered_doc_ids:string[]};
export default function ChangeSummary({api,projectId}:{api:Api;projectId:string}){
 const [data,setData]=useState<Summary|null>(null),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(){setOpen(true);setBusy(true);setError('');try{setData(await api.get<Summary>(`/projects/${projectId}/change-summary`));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 function download(){if(!data)return;const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='project-changes.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <section className="preview-note"><button disabled={busy} onClick={()=>open?setOpen(false):void load()}>项目变更汇总</button>{open&&<div><button disabled={busy} onClick={()=>void load()}>刷新变更汇总</button>{error&&<p role="alert">{error}</p>}{data&&<><p>已保存修订 {data.edit_version}；不含未保存内容。</p><p>{Object.entries(data.counts).map(([state,count])=>`${stateNames[state]||state} ${count}`).join(' · ')}</p><p>排除模块：{data.excluded_modules.join('、')||'无'}；变量：{data.variable_keys.join('、')||'无'}</p><p>重排标记来自已记录操作，不等同于最终顺序相对基线必然不同。</p>{data.chapters.map(d=><p key={d.id}>{stateNames[d.state]||d.state} · {d.title} · {d.file}{data.reordered_doc_ids.includes(d.id)&&' · 曾重排'}</p>)}{data.image_replacements.map(i=><p key={i.resource}>替换图片：{i.resource}</p>)}<button onClick={download}>下载变更汇总 JSON</button></>}</div>}</section>;
}
