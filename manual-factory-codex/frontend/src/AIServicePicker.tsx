import {useEffect,useRef,useState} from 'react';
import {Api} from './api';
import {Button,Busy,ErrorBox,Field} from './ui';
export type AIService={id:string;name:string;provider:string;base_url:string;models:string[];default_model:string;enabled:boolean;configured:boolean;version:number;allow_private:boolean;allow_http:boolean;tested_at:string|null;test_result:string|null};
export type AIServiceCatalog={services:AIService[];can_manage:boolean;legacy_configured:boolean;credential_storage:string};
type Preference={connection_id:string|null;model:string;version:number;valid:boolean};
export default function AIServicePicker({api,projectId,value,model,onChange,onManage,busy=false,onReady}:{api:Api;projectId:string;value:string;model:string;onChange:(id:string,model:string)=>void;onManage:()=>void;busy?:boolean;onReady?:(ready:boolean)=>void}){
 const current=useRef(value);current.current=value;
 const [catalog,setCatalog]=useState<AIServiceCatalog|null>(null),[pref,setPref]=useState<Preference|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saving,setSaving]=useState(false);
 useEffect(()=>{let live=true;void Promise.all([api.get<AIServiceCatalog>('/ai/connections'),api.get<Preference>(`/projects/${projectId}/ai/preference`)]).then(([c,p])=>{if(!live)return;setCatalog(c);setPref(p);if(!current.current&&p.connection_id)onChange(p.connection_id,p.model);}).catch(e=>{if(live){setError(e.message);onReady?.(false);}});return()=>{live=false;};},[api,projectId]);
 useEffect(()=>{onReady?.(!!catalog?.services.some(s=>s.enabled&&s.configured&&s.id===value&&s.models.includes(model)));},[catalog,value,model]);
 if(!catalog)return <><Busy text="正在读取共享AI服务…"/><ErrorBox error={error}/><Button type="button" onClick={onManage}>前往AI服务管理</Button></>;
 const services=catalog.services.filter(s=>s.enabled&&s.configured),service=services.find(s=>s.id===value),valid=service?.models.includes(model);
 return <section className="ai-service-picker"><Field label="AI服务"><select disabled={busy||saving} value={value} onChange={e=>onChange(e.target.value,'')}><option value="">请选择共享服务</option>{value&&!service&&<option value={value}>原服务已停用或删除，请重新选择</option>}{services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
 <Field label="模型"><select disabled={busy||saving||!service} value={model} onChange={e=>onChange(value,e.target.value)}><option value="">请选择模型</option>{model&&!valid&&<option value={model}>原模型不可用，请重新选择</option>}{service?.models.map(m=><option key={m} value={m}>{m}{m===service.default_model?'（默认）':''}</option>)}</select></Field>
 {!services.length&&<p className="notice">暂无可用共享服务，请联系管理员配置。个人密钥不会自动共享。</p>}{value&&!valid&&<p className="notice">服务或模型选择无效，请重新选择后生成。</p>}
 <div className="form-footer"><Button type="button" disabled={busy||saving||!valid||!pref} onClick={()=>{setSaving(true);setError('');void api.send<Preference>(`/projects/${projectId}/ai/preference`,'PUT',{connection_id:value,model,expected_version:pref!.version}).then(p=>{setPref(p);setNotice('已保存为当前用户在此项目的默认选择，不影响其他成员。');}).catch(e=>{setError(e.code==='REVISION_CONFLICT'?'另一窗口已更新此项目的AI选择，请核对后再次保存。':e.message);if(e.code==='REVISION_CONFLICT')void api.get<Preference>(`/projects/${projectId}/ai/preference`).then(setPref).catch(()=>{});}).finally(()=>setSaving(false));}}>保存为此项目默认选择</Button><Button type="button" disabled={busy||saving} onClick={onManage}>前往AI服务管理</Button></div>
 <p className="muted">临时切换只用于本次生成；共享服务由管理员维护，API Key不在项目中配置。上传截图时请确认模型支持图片输入。</p><ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}</section>;
}
