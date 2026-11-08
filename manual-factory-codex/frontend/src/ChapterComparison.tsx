import { useEffect, useState } from 'react';
import { Api } from './api';

export default function ChapterComparison({api,projectId,docId,revision,dirty}:{api:Api;projectId:string;docId:string;revision:number;dirty:boolean}) {
    const [open,setOpen]=useState(false),[mode,setMode]=useState('draft'),[text,setText]=useState(''),[error,setError]=useState('');
    useEffect(()=>{
        if(!open)return;
        let active=true;setText('正在读取已保存版本…');setError('');
        api.get<{unified:string;changed:boolean}>(`/projects/${projectId}/docs/${docId}/comparison?mode=${mode}`)
            .then(result=>{if(active)setText(result.changed?(result.unified||'章节存在状态发生变化。'):'与标准版本一致。');})
            .catch(e=>{if(active){setText('');setError(e.message);}});
        return ()=>{active=false;};
    },[api,projectId,docId,revision,mode,open]);
    return <div className="preview-note"><button onClick={()=>setOpen(!open)} aria-expanded={open}>标准与项目差异</button>{open&&<div>
        <p>对比已保存内容。{dirty&&'当前存在未保存修改，保存后才会进入对比。'}</p>
        <label>对比范围 <select value={mode} onChange={e=>setMode(e.target.value)}><option value="draft">编辑稿</option><option value="final">变量替换后的交付稿</option></select></label>
        {error&&<p role="alert">{error}</p>}<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'28rem',overflow:'auto'}}>{text}</pre>
    </div>}</div>;
}
