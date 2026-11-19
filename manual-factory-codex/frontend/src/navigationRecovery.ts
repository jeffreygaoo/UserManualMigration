import {useState} from 'react';
import {Api} from './api';
import type {NavigationNode} from './types';

export type MoveValues={expected_revision:number;node_id:string;target_parent_id:string|null;placement:string;anchor_id:string|null};
export function moveIsApplied(nodes:NavigationNode[],values:MoveValues){
    const node=nodes.find(n=>n.id===values.node_id);
    if(!node||node.parent_id!==values.target_parent_id)return false;
    const siblings=nodes.filter(n=>n.parent_id===values.target_parent_id).sort((a,b)=>a.position-b.position);
    const index=siblings.findIndex(n=>n.id===node.id),anchor=siblings.findIndex(n=>n.id===values.anchor_id);
    return values.placement==='first'?index===0:values.placement==='last'?index===siblings.length-1:
        anchor>=0&&(values.placement==='before'?index===anchor-1:index===anchor+1);
}

/** Read back an uncertain write; never retry a mutation automatically. */
export function useNavigationRecovery(api:Api,projectId:string,refresh?:()=>Promise<void>){
    const [unresolved,setUnresolved]=useState<MoveValues|null>(null),[checking,setChecking]=useState(false);
    async function reconcile(values:MoveValues){
        setUnresolved(values);setChecking(true);
        try{
            const current=await api.get<{nodes:NavigationNode[]}>(`/projects/${projectId}/navigation`);
            const applied=moveIsApplied(current.nodes,values);
            if(!refresh)throw new Error('Missing structure refresh');
            await refresh();
            setUnresolved(null);
            return applied?'已重新读取服务端，目标位置已保存。':'已重新读取最新结构，当前未处于目标位置；请重新预览后再操作。';
        }catch{return '暂时无法确认保存结果，已暂停位置调整。请重新读取服务端状态。';}
        finally{setChecking(false);}
    }
    return {unresolved,checking,reconcile};
}
