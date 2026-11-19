import type {NavigationResult} from './navigationResult';
import {useState,useEffect} from 'react';
import type {NavigationNode} from './types';
import {Api,ApiError} from './api';
import {Button,ErrorBox,Field} from './ui';

type SubtreePreview={directories:number;articles:number;included:number;excluded:number};
import {useNavigationRecovery,type MoveValues} from './navigationRecovery';
type Preview={before_path:string[];after_path:string[];affected_count:number;changed:boolean;subtree?:SubtreePreview};
export default function MoveArticle({api,projectId,revision,nodes,current,onMoved,onRevisionLost,onBusyChange}:{api:Api;projectId:string;revision:number;nodes:NavigationNode[];current:NavigationNode;onMoved:(result?:NavigationResult)=>Promise<void>;onRevisionLost?:()=>Promise<void>;onBusyChange?:(busy:boolean)=>void}){
    const [parent,setParent]=useState(current.parent_id||''),[placement,setPlacement]=useState('last'),[anchor,setAnchor]=useState(''),[query,setQuery]=useState(''),[preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
    const recovery=useNavigationRecovery(api,projectId,onRevisionLost);
    const locked=busy||!!recovery.unresolved;
    const forbidden=new Set([current.id]);for(let pass=0;pass<9;pass++)for(const n of nodes)if(n.parent_id&&forbidden.has(n.parent_id))forbidden.add(n.id);
    const targets=nodes.filter(n=>!forbidden.has(n.id)&&n.can_parent&&n.path.join(' / ').toLowerCase().includes(query.toLowerCase()));
    const siblings=nodes.filter(n=>n.parent_id===(parent||null)&&n.id!==current.id);
    const values:MoveValues={expected_revision:revision,node_id:current.id,target_parent_id:parent||null,placement,anchor_id:['before','after'].includes(placement)?anchor||null:null};
    function invalidate(){setPreview(null);setError('');}
    async function check(){setBusy(true);setError('');try{setPreview(await api.send<Preview>(`/projects/${projectId}/navigation/move-preview`,'POST',values));}catch(e){if((e as ApiError).code==='REVISION_CONFLICT'){setPreview(null);try{await onRevisionLost?.();setError('项目已在别处更新，已重新载入最新结构，请重试。');}catch{setError(await recovery.reconcile(values));}}else setError((e as Error).message);}finally{setBusy(false);}}
    useEffect(()=>{onBusyChange?.(locked);return()=>onBusyChange?.(false);},[locked,onBusyChange]);
    async function save(){if(locked)return;setBusy(true);setError('');try{const result=await api.send<NavigationResult>(`/projects/${projectId}/navigation/move`,'POST',values);await onMoved(result);}catch{setPreview(null);setError(await recovery.reconcile(values));}finally{setBusy(false);}}
    return <div><p>当前位置：{current.path.join(' / ')}</p><p className="muted">仅调整目录位置，访问地址、正文和图片保持不变。有下级时整棵子树一起移动，纳入与排除状态保持不变。</p>
        <Field label="搜索目标目录"><input disabled={locked} value={query} onChange={e=>setQuery(e.target.value)} placeholder="输入章节或完整路径"/></Field>
        <Field label="目标父级"><select value={parent} disabled={locked} onChange={e=>{setParent(e.target.value);setAnchor('');invalidate();}}><option value="">手册根目录</option>{nodes.filter(n=>n.id===parent&&!targets.some(t=>t.id===n.id)).map(n=><option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}{targets.map(n=><option key={n.id} value={n.id}>{n.path.join(' / ')}{n.kind==='article'?'（作为该文章下级）':''}</option>)}</select></Field>
        <Field label="插入位置"><select disabled={locked} value={placement} onChange={e=>{setPlacement(e.target.value);invalidate();}}><option value="first">最前</option><option value="last">最后</option><option value="before">指定章节之前</option><option value="after">指定章节之后</option></select></Field>
        {['before','after'].includes(placement)&&<Field label="参照章节"><select disabled={locked} value={anchor} onChange={e=>{setAnchor(e.target.value);invalidate();}}><option value="">请选择</option>{siblings.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}</select></Field>}
        {preview&&<div className="notice"><div>移动前：{preview.before_path.join(' / ')}<br/>移动后：{preview.after_path.join(' / ')}<br/>{preview.subtree&&(preview.subtree.directories>0||preview.subtree.articles>0)?`下级 ${preview.subtree.directories} 个目录、${preview.subtree.articles} 篇文章（纳入 ${preview.subtree.included}、排除 ${preview.subtree.excluded}）一起移动。`:preview.affected_count>1?`同时移动下级 ${preview.affected_count-1} 个节点`:'仅移动当前章节'}{!preview.changed&&'；位置没有变化'}</div></div>}
        <ErrorBox error={error}/>{recovery.unresolved&&<Button disabled={recovery.checking} onClick={()=>void recovery.reconcile(recovery.unresolved!).then(setError)}>重新读取服务端状态</Button>}<div className="form-footer"><Button disabled={locked} onClick={()=>void check()}>{busy?'正在处理…':'预览移动'}</Button><Button kind="primary" disabled={locked||!preview} onClick={()=>void save()}>确认移动</Button></div>
    </div>;
}
