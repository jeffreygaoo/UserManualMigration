import { useEffect, useState } from 'react';
import { Api } from './api';
import { Button, Busy, ErrorBox, Field } from './ui';
import { safeHtml, labelModule } from './content';

export type AIStatus={configured:boolean;provider:string;model:string;credential_storage:string};
export type AIResult={content:string;expected_revision:number;doc_id:string|null;model:string};
type Props={api:Api;kind:string;projectId:string;revision:number;docId?:string;title:string;source:string;modules:string[];status:AIStatus|null;onStatus:(s:AIStatus)=>void;onApply:(r:AIResult,title:string,module:string)=>Promise<boolean>;onClose:()=>void};
export default function AIWriting(p:Props){
    const [key,setKey]=useState(''),[model,setModel]=useState(p.status?.model||'deepseek-flash');
    const [prompt,setPrompt]=useState(''),[title,setTitle]=useState(p.kind==='ai-rewrite'?p.title:''),[module,setModule]=useState(p.modules[0]||'custom');
    const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[result,setResult]=useState<AIResult|null>(null),[preview,setPreview]=useState(false);
    const config=p.kind==='ai-config';
    useEffect(()=>{let live=true;p.api.get<AIStatus>('/ai/config').then(s=>{if(live){p.onStatus(s);setModel(s.model);}}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[p.api]);
    async function run(task:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await task();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
    return <div className="ai-writing">
        {config?<><p>为当前账户配置 DeepSeek。密钥保存后不会回显，也不会进入项目或导出文件。</p><p className="muted">{p.status?.credential_storage==='windows_credential_manager'?'密钥由 Windows 凭据管理器保存，重启后仍可使用。':'当前环境仅在服务内存中保留密钥，服务重启后需重新填写。'}</p>
            <form onSubmit={e=>{e.preventDefault();void run(async()=>{const s=await p.api.send<AIStatus>('/ai/config','PUT',{api_key:key,model});setKey('');p.onStatus(s);setNotice('配置已保存，可测试连接。');});}}>
                <Field label="服务商"><input value="DeepSeek" readOnly/></Field>
                <Field label="模型名称" hint="默认 deepseek-flash，也可填写该账户可用的其他 DeepSeek 模型名称。"><input required maxLength={100} pattern="[A-Za-z0-9_.-]+" value={model} onChange={e=>setModel(e.target.value)}/></Field>
                <Field label="API Key"><input type="password" autoComplete="off" required minLength={16} maxLength={256} value={key} placeholder={p.status?.configured?'已配置；填写新密钥可替换':'请输入 API Key'} onChange={e=>setKey(e.target.value)}/></Field>
                <div className="form-footer"><Button disabled={busy||!key.trim()} kind="primary">保存配置</Button><Button type="button" disabled={busy||!p.status?.configured} onClick={()=>void run(async()=>{await p.api.send('/ai/test','POST',{});setNotice('连接成功。');})}>测试连接</Button><Button type="button" disabled={busy||!p.status?.configured} onClick={()=>void run(async()=>{p.onStatus(await p.api.send<AIStatus>('/ai/config','DELETE',{}));setKey('');setNotice('密钥已移除，AI 写作已停用。');})}>移除密钥</Button></div>
            </form></>:<>
            <p>{p.kind==='ai-rewrite'?'根据提示词改写当前已保存文章。代码、图片引用、链接目标、变量和组件语法由系统保留。':'填写标题、目录和写作要求，生成一篇新文章。'}</p>
            <p className="muted">生成时会将提示词{p.kind==='ai-rewrite'?'和文章中可改写的文字':''}发送给 DeepSeek。候选内容采用后才写入项目。</p>
            {!p.status?.configured&&<p className="notice">尚未配置 API Key，AI 写作不可用。请先打开“AI 配置”。</p>}
            <form onSubmit={e=>{e.preventDefault();void run(async()=>{setResult(null);const r=await p.api.send<AIResult>(`/projects/${p.projectId}/ai/generate`,'POST',{expected_revision:p.revision,mode:p.kind==='ai-rewrite'?'rewrite':'new',prompt,title,doc_id:p.kind==='ai-rewrite'?p.docId:null});setResult(r);});}}>
                <Field label="文章标题"><input required maxLength={200} value={title} readOnly={p.kind==='ai-rewrite'||!!result} onChange={e=>setTitle(e.target.value)}/></Field>
                {p.kind==='ai-new'&&<Field label="所属目录"><select value={module} disabled={busy||!!result} onChange={e=>setModule(e.target.value)}>{[...new Set([...p.modules,'custom'])].map(m=><option key={m} value={m}>{labelModule(m)}</option>)}</select></Field>}
                <Field label="写作要求" hint="写明目标读者、已有事实、文章结构和语气；缺少的信息会标注为待补充。"><textarea required rows={5} maxLength={8000} disabled={busy} value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder={p.kind==='ai-rewrite'?'例如：保留原有步骤，改为简洁易懂的操作说明，解释专业术语。':'例如：为首次使用者编写资源申请指南。已知流程：……；包含前提条件、操作步骤和注意事项。'}/></Field>
                <Button kind="primary" disabled={busy||!p.status?.configured||!prompt.trim()||!title.trim()}>{result?'重新生成':'生成候选文章'}</Button>
            </form>
            {result&&<section className="ai-result"><h3>候选文章</h3><p className="muted">请核对事实和步骤；可修改候选源码后采用。关闭窗口将放弃候选内容。</p><div className="form-footer"><Button aria-pressed={!preview} disabled={busy} onClick={()=>setPreview(false)}>查看源码</Button><Button aria-pressed={preview} disabled={busy} onClick={()=>setPreview(true)}>预览候选</Button></div>
                {preview?<div className="preview-document" dangerouslySetInnerHTML={{__html:safeHtml(result.content,'docs/ai.md',{},'/')}}/>:<div className="ai-diff">{p.kind==='ai-rewrite'&&<Field label="原文章"><textarea rows={16} readOnly value={p.source}/></Field>}<Field label="候选内容"><textarea rows={16} disabled={busy} value={result.content} onChange={e=>setResult({...result,content:e.target.value})}/></Field></div>}
                <Button kind="primary" disabled={busy||!result.content.trim()} onClick={()=>void run(async()=>{if(await p.onApply(result,title,module))p.onClose();})}>{p.kind==='ai-rewrite'?'采用并保存改写':'采用并创建文章'}</Button></section>}
            </>}
        {busy&&<Busy text="正在处理，请稍候…"/>}<ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
    </div>;
}
