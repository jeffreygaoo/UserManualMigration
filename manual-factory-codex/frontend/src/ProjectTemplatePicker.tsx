import {useEffect,useState} from 'react';
import {Api} from './api';
import type {Project} from './types';
import type {Catalog,Template} from './WordTemplates';
import {Button,Busy,ErrorBox,Field} from './ui';
export default function ProjectTemplatePicker({api,project,apply,onManage}:{api:Api;project:Project;apply:(id:string)=>Promise<boolean>;onManage:()=>void}){
 const [catalog,setCatalog]=useState<Catalog|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{let live=true;api.get<Catalog>('/word-templates').then(c=>{if(!live)return;setCatalog(c);setSelected(c.templates.some(t=>t.id===project.config.word_template?.id)?project.config.word_template!.id:c.default_id);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[api,project.id]);
 async function run(fn:()=>Promise<void>){setBusy(true);setError('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(!catalog)return <><Busy text="正在读取模板…"/><ErrorBox error={error}/></>;
 const currentId=project.config.word_template?.id||catalog.default_id,current=catalog.templates.find(t=>t.id===currentId),template=catalog.templates.find(t=>t.id===selected)!;
 const groups=new Map<string,Template[]>();for(const t of catalog.templates){if(!groups.has(t.family))groups.set(t.family,[]);groups.get(t.family)!.push(t);}
 return <><p>当前模板：<b>{current?`${current.name} · 版本${current.version}`:'历史模板'}</b>。切换只影响之后生成的交付。</p>{!current&&<p className="notice">该历史模板已从可选列表移除，原项目仍可导出。请选择新模板后主动切换。</p>}
 <Field label="模板"><select disabled={busy} value={template.family} onChange={e=>{const versions=groups.get(e.target.value)!;setSelected([...versions].sort((a,b)=>b.version-a.version)[0].id);}}>{Array.from(groups,([family,versions])=><option value={family} key={family}>{versions[versions.length-1].name}{versions[0].builtin?'（内置）':''}</option>)}</select></Field>
 <Field label="模板版本"><select disabled={busy} value={selected} onChange={e=>setSelected(e.target.value)}>{groups.get(template.family)!.map(t=><option key={t.id} value={t.id}>版本 {t.version}{t.active?'':'（已停用）'}</option>)}</select></Field>
 <div className="form-footer"><Button disabled={busy} onClick={()=>void run(async()=>{const blob=await(await api.raw(`/word-templates/${selected}/sample`,{method:'POST'})).blob();const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='模板效果样例.docx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);})}>下载效果样例</Button><Button kind="primary" disabled={busy||!template.active||selected===currentId||!project.can_write||project.status==='archived'} onClick={()=>void run(async()=>{if(await apply(selected))setNotice('当前项目已切换模板。');})}>{selected===currentId?'当前项目正在使用':'用于当前项目'}</Button><Button disabled={busy} onClick={onManage}>前往模板管理</Button></div><ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}</>;
}
