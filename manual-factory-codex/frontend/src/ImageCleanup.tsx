import {useState} from 'react';
import {Api} from './api';
import {Button,ErrorBox,useDialog} from './ui';
type Report={edit_version:number;candidates:{resource:string;bytes:number}[];protected:{resource:string;reason:string}[]};
export default function ImageCleanup({api,project,version,disabled,apply}:{api:Api;project:string;version:number;disabled:boolean;apply:(payload:object)=>Promise<boolean>}){
    const dialog=useDialog();
    const [report,setReport]=useState<Report|null>(null),[selected,setSelected]=useState<string[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[done,setDone]=useState(false);
    async function preview(){setBusy(true);setError('');setDone(false);try{const r=await api.send<Report>(`/projects/${project}/assets/cleanup/preview`,'POST',{expected_revision:version});setReport(r);setSelected(r.candidates.map(c=>c.resource));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
    async function clean(){if(!report||!(await dialog.confirm({title:'移除未引用图片',message:`从当前项目资源库移除 ${selected.length} 张未引用图片？历史文件保留，不会立即释放磁盘空间。`,tone:'danger'})))return;setBusy(true);try{if(await apply({expected_revision:report.edit_version,resources:selected})){setReport(null);setDone(true);}else setError('清理未完成，请重新预览后重试。');}finally{setBusy(false);}}
    return <details className="image-cleanup"><summary>清理未引用的项目图片</summary><p>只处理项目上传图，标准资源不删除。已移出文章和疑似动态引用仍受保护；历史快照和图片记录保留，清理仅整理当前资源库。</p><Button disabled={busy||disabled} onClick={()=>void preview()}>预览可清理图片</Button><ErrorBox error={error}/>{done&&<p role="status">已从当前资源库移除，历史文件仍保留。</p>}{report&&<><p role="status">可清理 {report.candidates.length} 张，受保护 {report.protected.length} 张。</p>{report.candidates.map(c=><label className="check-line" key={c.resource}><input type="checkbox" disabled={busy||disabled} checked={selected.includes(c.resource)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,c.resource]:ids.filter(id=>id!==c.resource))}/><span>{c.resource}（{Math.round(c.bytes/1024)} KB）</span></label>)}{!!report.protected.length&&<details><summary>查看保护原因</summary>{report.protected.map(c=><p key={c.resource}>{c.resource}：{c.reason}</p>)}</details>}<Button kind="danger-quiet" disabled={busy||disabled||!selected.length||report.edit_version!==version} onClick={()=>void clean()}>移除选中的 {selected.length} 张图片</Button>{report.edit_version!==version&&<p>项目已变化，请重新预览。</p>}</>}</details>;
}

