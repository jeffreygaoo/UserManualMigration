import {useState} from 'react';
import {Api} from './api';
import type {Job} from './types';
export default function FrozenReports({api,jobs}:{api:Api;jobs:Job[]}){
 const [error,setError]=useState('');
 async function download(id:string){setError('');try{const response=await api.raw(`/exports/${id}/quality-report`),url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=`quality-${id}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){setError((e as Error).message);}}
 return <section><h4>历史批次质量报告</h4><p>报告对应生成时的固定内容；旧批次可能没有报告，过期后不可下载。</p>{jobs.filter(j=>!['queued','running','deleted'].includes(j.state)).map(j=><p key={j.id}>{new Date(j.created_at).toLocaleString('zh-CN')} <button onClick={()=>void download(j.id)}>下载批次报告 {j.id.slice(-8)}</button></p>)}{error&&<p role="alert">{error}</p>}</section>;
}
