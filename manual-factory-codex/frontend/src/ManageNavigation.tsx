import type {NavigationResult} from './navigationResult';
import {useEffect, useState,useMemo} from 'react';
import {ArrowDown,ArrowUp,ChevronRight,FileText,Folder,MoveRight} from 'lucide-react';
import type {NavigationNode} from './types';
import {Api} from './api';
import {Button,ErrorBox,Empty} from './ui';
import {adjacentMove,subtreeCounts} from './navigationOrder';
import {navigationIndex,flatNavigation} from './navigationIndex';
import VirtualNavigationRows from './VirtualNavigationRows';
import MoveArticle from './MoveArticle';
import {useNavigationRecovery} from './navigationRecovery';

/**
 * Directory management dialog: the complete structure view (including removed
 * articles and empty directories). Articles keep their existing workbench
 * entries; pure directories gain up/down and move-to here.
 */
export default function ManageNavigation({api,projectId,revision,nodes,disabled=false,currentDocId,onChanged,onRevisionLost,onBusyChange}:{api:Api;projectId:string;revision:number;nodes:NavigationNode[];disabled?:boolean;currentDocId?:string;onChanged:(result?:NavigationResult)=>Promise<void>;onRevisionLost?:()=>Promise<void>;onBusyChange?:(locked:boolean)=>void}){
    const [selectedId,setSelectedId]=useState(''),[moving,setMoving]=useState(false),[collapsed,setCollapsed]=useState<Set<string>>(()=>new Set()),[error,setError]=useState(''),[busy,setBusy]=useState(false),[childBusy,setChildBusy]=useState(false);
    const recovery=useNavigationRecovery(api,projectId,onRevisionLost||onChanged);
    const locked=busy||childBusy||!!recovery.unresolved;
    const index=useMemo(()=>navigationIndex(nodes),[nodes]);
    const rows=useMemo(()=>flatNavigation(index,collapsed),[index,collapsed]);
    const selected=index.byId.get(selectedId)||null;
    useEffect(()=>{
        if(!selected)return;
        const parents=new Set<string>();let current=selected;
        while(current.parent_id){parents.add(current.parent_id);const next=index.byId.get(current.parent_id);if(!next)break;current=next;}
        setCollapsed(previous=>new Set([...previous].filter(id=>!parents.has(id))));
    },[selectedId,nodes]);
    useEffect(()=>{onBusyChange?.(locked);return()=>onBusyChange?.(false);},[locked,onBusyChange]);
    function toggle(id:string){setCollapsed(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);return next;});}
    async function shift(delta:-1|1){
        if(!selected||locked||disabled)return;
        const target=adjacentMove(nodes,selected,delta);
        if(!target)return;
        setBusy(true);setError('');
        try{const result=await api.send<NavigationResult>(`/projects/${projectId}/navigation/move`,'POST',{expected_revision:revision,node_id:selected.id,target_parent_id:selected.parent_id,placement:target.placement,anchor_id:target.anchor_id});await onChanged(result);}
        catch{setError(await recovery.reconcile({expected_revision:revision,node_id:selected.id,target_parent_id:selected.parent_id,placement:target.placement,anchor_id:target.anchor_id}));}
        finally{setBusy(false);}
    }
    const counts=useMemo(()=>selected?subtreeCounts(nodes,selected.id):null,[nodes,selected]);
    function renderRow(n:NavigationNode):React.ReactNode{
        const hasChildren=!!index.children.get(n.id)?.length,isOpen=!collapsed.has(n.id);
        return <div key={n.id} className="navigation-node"><div className="navigation-row">
            {hasChildren?<button type="button" disabled={locked} className="navigation-toggle" aria-label={(isOpen?'收起':'展开')+n.title} aria-expanded={isOpen} onClick={()=>toggle(n.id)}><ChevronRight size={14} style={{transform:isOpen?'rotate(90deg)':undefined}}/></button>:<span className="navigation-toggle"/>}
            {n.kind==='article'
                ?<button type="button" disabled={locked} className={'tree-document '+(selectedId===n.id?'active ':'')+(n.state==='removed'?'removed':'')} onClick={()=>{if(locked)return;setSelectedId(n.id);setMoving(false);}} title={n.path.join(' / ')}><FileText size={15}/><span>{n.title}</span>{n.state!=='inherited'&&<i className={'state-dot '+n.state}/>}{n.doc_id&&n.doc_id===currentDocId&&<i className="state-dot current" title="当前正在编辑"/>}</button>
                :<button type="button" disabled={locked} className={'tree-document '+(selectedId===n.id?'active ':'')} onClick={()=>{if(locked)return;setSelectedId(n.id);setMoving(false);}} title={n.path.join(' / ')}><Folder size={15}/><span>{n.title}</span></button>}
        </div></div>;}
    return <div className="manage-navigation">
        <p className="muted">调整目录与章节的位置。文章也可在左侧章节信息面板操作；移动目录会连同下级整体移动，访问地址、正文与图片保持不变，已移出交付的文章不会被恢复。</p>
        <div className="manage-layout"><div className="manage-tree" aria-label="完整目录结构">{nodes.length?<VirtualNavigationRows rows={rows} activeId={selectedId} revealKey={selected?`${selected.id}:${selected.parent_id}:${selected.position}`:undefined} renderRow={renderRow}/>:<Empty title="当前手册没有目录结构">先导入手册来源后再调整目录。</Empty>}</div>
        <div className="manage-panel">
            {!selected&&!moving&&<p className="muted">在左侧选择一个目录或章节查看范围与操作。</p>}
            {moving&&selected?<><h4>移动{selected.kind==='group'?'目录':'章节'}：{selected.title}</h4><MoveArticle api={api} projectId={projectId} revision={revision} nodes={nodes} current={selected} onMoved={async result=>{await onChanged(result);setMoving(false);}} onRevisionLost={onRevisionLost} onBusyChange={setChildBusy}/><Button disabled={locked} onClick={()=>setMoving(false)}>取消，返回目录列表</Button></>
            :selected&&<>
                <h4>{selected.kind==='group'?'目录':'章节'}：{selected.title}</h4>
                <p className="muted">{selected.path.join(' / ')}</p>
                <dl className="manage-counts">
                    <div><dt>下级目录</dt><dd>{counts!.directories}</dd></div>
                    <div><dt>下级文章</dt><dd>{counts!.articles}</dd></div>
                    <div><dt>纳入交付</dt><dd>{counts!.included}</dd></div>
                    <div><dt>排除交付</dt><dd>{counts!.excluded}</dd></div>
                </dl>
                {selected.kind==='group'
                    ?<div className="order-actions"><Button disabled={disabled||locked||!adjacentMove(nodes,selected,-1)} onClick={()=>void shift(-1)}><ArrowUp size={14}/>上移</Button><Button disabled={disabled||locked||!adjacentMove(nodes,selected,1)} onClick={()=>void shift(1)}><ArrowDown size={14}/>下移</Button></div>
                    :selected.state==='removed'?<p className="muted">此章节已移出交付范围，先恢复后再移动。</p>:null}
                <Button disabled={disabled||locked||selected.state==='removed'} onClick={()=>setMoving(true)}><MoveRight size={14}/>移动到…</Button>
                <ErrorBox error={error}/>{recovery.unresolved&&<Button disabled={recovery.checking} onClick={()=>void recovery.reconcile(recovery.unresolved!).then(setError)}>重新读取服务端状态</Button>}
            </>}
        </div></div>
    </div>;
}
