import {useEffect,useRef,useState} from 'react';
import {Api,ApiError} from './api';
import {Button,ErrorBox,Field,Modal} from './ui';
import {bytes,supported,type Batch,type MaterialDetail} from './materials';

type Entry={file:File;path:string;state:string;percent:number;error?:string};
export default function MaterialUpload({api,projectId,version,onClose,onChange}:{api:Api;projectId:string;version?:MaterialDetail;onClose:()=>void;onChange:(batch?:Batch)=>void}){
 const [mode,setMode]=useState<'files'|'folder'|'zip'>('files'),[entries,setEntries]=useState<Entry[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(false);
 const controller=useRef<AbortController|null>(null),pending=useRef(false);
 useEffect(()=>()=>controller.current?.abort(),[]);
 function choose(files:File[]){setDone(false);setError('');setEntries(files.map(file=>({file,path:file.webkitRelativePath||file.name,percent:0,state:(!file.size||file.size>(mode==='zip'?128:20)*1024**2||!(mode==='zip'?/\.zip$/i.test(file.name):supported(file.name)))?'跳过':'等待上传'})));}
 const total=entries.reduce((n,e)=>n+e.file.size,0),valid=entries.filter(e=>e.state!=='跳过');
 async function upload(){if(pending.current)return;pending.current=true;setBusy(true);setError('');controller.current=new AbortController();let batch:Batch|undefined;
  try{
   if(entries.length>200||total>200*1024**2)throw new Error('单批最多200个文件，总计不超过200 MB。');
   if(mode==='folder')batch=await api.send<Batch>('/materials/batches','POST',{name:entries[0]?.path.split('/')[0]||'文件夹素材',...(projectId?{project_id:projectId}:{})});
   for(let i=0;i<entries.length;i++){
    const entry=entries[i];if(entry.state==='跳过')continue;
    if(controller.current.signal.aborted)break;
    setEntries(list=>list.map((e,n)=>n===i?{...e,state:'正在上传'}:e));
    try{
     const params:Record<string,string>={filename:entry.file.name,...(projectId?{project_id:projectId}:{}),...(version?{material_id:version.id}:{}),...(batch?{batch_id:batch.id,relative_path:entry.path}:{})};
     const result=await api.uploadMaterial<Batch|{version_id:string}>(params,entry.file,percent=>setEntries(list=>list.map((e,n)=>n===i?{...e,percent}:e)),controller.current.signal);
     if(mode==='zip')batch=result as Batch;
     setEntries(list=>list.map((e,n)=>n===i?{...e,state:'已入库，等待解析',percent:100}:e));onChange(mode==='zip'?batch:undefined);
    }catch(e){
     setEntries(list=>list.map((item,n)=>n===i?{...item,state:'未完成',error:(e as Error).message}:item));
     if((e as Error).name==='AbortError'||e instanceof ApiError&&[401,403].includes(e.status))throw e;
    }
   }
   if(batch&&mode==='folder'){batch=await api.send<Batch>('/materials/batches/'+batch.id+'/complete','POST',{});onChange(batch);}
   setDone(true);
  }catch(e){setError((e as Error).name==='AbortError'?'已停止上传，已完成的文件保留。':(e as Error).message);}
  finally{setBusy(false);pending.current=false;onChange(batch);}
 }
 function close(){if(busy){setError('请先停止上传，再关闭。已完成的文件会保留。');return;}onClose();}
 return <Modal title={version?'上传新版本':'上传素材'} onClose={close}>
 <p>{projectId?'上传到项目素材，项目成员可按权限查看。':'上传到个人素材，仅自己可见。'}原件保留，后台解析后可预览。</p>
 {!version&&<Field label="上传方式"><select disabled={busy} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setEntries([]);setDone(false);}}><option value="files">选择文件</option><option value="folder">选择文件夹</option><option value="zip">上传 ZIP 压缩包</option></select></Field>}
 <p className="muted">DOCX、MD、TXT、PNG、JPEG、WebP，每个文件最多20 MB。ZIP最多128 MB，后台解压后单批最多200个文件、200 MB；不支持加密或嵌套解压。</p>
 <input key={mode} aria-label="选择素材文件" type="file" disabled={busy} multiple={!version&&mode!=='zip'} accept={mode==='zip'?'.zip':'.docx,.md,.txt,.png,.jpg,.jpeg,.webp'} ref={node=>{if(node&&mode==='folder')node.setAttribute('webkitdirectory','');}} onChange={e=>choose(Array.from(e.target.files||[]))}/>
 <ErrorBox error={error}/>{entries.length>0&&<><p>已选择{entries.length}个文件 · {bytes(total)}；不支持或超限的文件将跳过。</p><div className="material-upload-list">{entries.map((e,i)=><div key={i}><span title={e.path}>{e.path}</span><small>{e.state==='正在上传'?`上传 ${e.percent}%${e.percent===100?'，正在入库…':''}`:e.state}{e.error&&`：${e.error}`}</small></div>)}</div></>}
 {done&&<p role="status">本批上传已结束。已入库文件由后台继续解析；未完成的文件可重新选择上传。</p>}
 <div className="form-footer"><Button onClick={close} disabled={busy}>关闭</Button>{busy?<Button onClick={()=>controller.current?.abort()}>停止上传</Button>:<Button kind="primary" disabled={!valid.length||done} onClick={()=>void upload()}>开始上传</Button>}</div>
 </Modal>;
}
