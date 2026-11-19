import {useEffect,useRef,useState} from 'react';
import {Download,LoaderCircle,RefreshCw} from 'lucide-react';
import {Api,type DownloadProgress} from './api';
import {Button} from './ui';
import './downloads.css';

export default function DownloadButton({api,path,fileName,label,method='GET',disabled=false}:{api:Api;path:string;fileName:string;label:string;method?:string;disabled?:boolean}){
 const [state,setState]=useState<'idle'|'busy'|'sent'|'error'>('idle'),[progress,setProgress]=useState<DownloadProgress|null>(null),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;active.current?.abort();};},[]);
 async function start(){
  if(active.current||disabled)return;
  const controller=new AbortController();active.current=controller;setState('busy');setProgress(null);setError('');
  try{await api.downloadFile(path,fileName,p=>{if(mounted.current)setProgress(p);},{method,signal:controller.signal});if(mounted.current)setState('sent');}
  catch(e){if(mounted.current&&!(e instanceof DOMException&&e.name==='AbortError')){setError(e instanceof TypeError?'文件接收中断，请检查网络后重试。':(e as Error).message||'下载中断，请重试。');setState('error');}}
  finally{if(active.current===controller)active.current=null;}
 }
 const receiving=progress!==null,total=progress?.total,percent=total?Math.min(100,Math.floor(progress!.loaded/total*100)):null;
 const text=state==='busy'?(receiving?(percent===null?'正在接收文件…':`正在下载 ${percent}%`):'正在准备下载…'):state==='sent'?'再次下载':state==='error'?'重试下载':label;
 return <span className="download-feedback"><Button type="button" disabled={disabled||state==='busy'} aria-busy={state==='busy'} onClick={()=>void start()}>{state==='busy'?<LoaderCircle className="download-spinner" size={14}/>:state==='error'?<RefreshCw size={14}/>:<Download size={14}/>} {text}</Button>
 {state==='busy'&&<span className="download-status" role="status">{label}：{receiving?`已接收 ${(progress.loaded/1024/1024).toFixed(2)} MB`:'请求已提交，请稍候。'}</span>}
 {state==='sent'&&<span className="download-status" role="status">已发起{label.replace(/^下载/,'')}下载，请查看浏览器下载列表。</span>}
 {state==='error'&&<span className="download-error" role="alert">{error}</span>}</span>;
}
