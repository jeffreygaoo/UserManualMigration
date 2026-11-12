import { useEffect, useRef, useState } from 'react';
import { Api, ApiError } from './api';
import { Button, Busy, ErrorBox, Field, Modal } from './ui';
import { safeHtml, labelModule } from './content';
import type { Chapter } from './types';

export type AIStatus={configured:boolean;provider:string;model:string;credential_storage:string;base_url?:string;custom_hosts?:string[]};
export type AIResult={content:string;expected_revision:number;doc_id:string|null;model:string;provider?:string;segments?:number;original_content?:string};
type Shot={id:string;mime:string;width:number;height:number;bytes:number;expires:number};
type Mode='new'|'rewrite'|'batch';
type Draft={draft_id:string;draft_version:number;mode:Mode;title:string;module:string;prompt:string;doc_id:string|null;reference_ids:string[];screenshot_ids?:string[];document_ids:string[];candidates:AIResult[];updated_at?:string};
type Props={api:Api;kind:string;projectId:string;revision:number;docId?:string;title:string;source:string;modules:string[];chapters:Chapter[];status:AIStatus|null;onStatus:(s:AIStatus)=>void;onApply:(r:AIResult,title:string,module:string)=>Promise<boolean>;onApplyMany:(r:AIResult[])=>Promise<boolean>;onClose:()=>void};
const defaults:Record<string,{url:string;model:string;name:string}>={deepseek:{url:'https://api.deepseek.com',model:'deepseek-flash',name:'DeepSeek'},qwen:{url:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus',name:'通义千问'},custom:{url:'',model:'',name:'自定义兼容服务'}};
export default function AIWriting(p:Props){
    const [key,setKey]=useState(''),[model,setModel]=useState(p.status?.model||'deepseek-flash'),[provider,setProvider]=useState(p.status?.provider||'deepseek'),[baseUrl,setBaseUrl]=useState(p.status?.base_url||defaults.deepseek.url);
    const [models,setModels]=useState<string[]|null>(null),[manualModel,setManualModel]=useState(true),[modelQuery,setModelQuery]=useState('');
    const touched=useRef(false),queryVersion=useRef(0);
    function invalidateModels(){touched.current=true;queryVersion.current++;setModels(null);setManualModel(true);setModelQuery('');}
    async function fetchModels(){touched.current=true;const version=queryVersion.current;await run(async()=>{const result=await p.api.send<{models:string[];skipped:number}>('/ai/models','POST',{api_key:key,provider,base_url:baseUrl});if(version!==queryVersion.current)return;setModels(result.models);setModelQuery('');if(result.models.length){setManualModel(false);setNotice(`已获取 ${result.models.length} 个模型，请选择后保存。${result.skipped?'部分不兼容的模型ID已跳过。':''}`);}else{setManualModel(true);setNotice('服务未返回可选模型，请手动填写模型ID。');}});}
    const [shots,setShots]=useState<Shot[]>([]),[shotsLoading,setShotsLoading]=useState(true),[zoomShot,setZoomShot]=useState<Shot|null>(null);
    const shotTouched=useRef(false);
    const shotRoute=`/projects/${p.projectId}/ai/screenshots`;
    useEffect(()=>{let live=true;if(config){setShotsLoading(false);return;}void p.api.get<Shot[]>(shotRoute).then(items=>{if(live&&!shotTouched.current)setShots(items);}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setShotsLoading(false);});return()=>{live=false;};},[p.api,p.projectId]);
    async function uploadShots(files:File[]){if(shots.length+files.length>10){setError('最多上传10张截图。');return;}if(files.some(f=>!f.size||f.size>10*1024**2)){setError('每张截图须大于0且不超过10 MB。');return;}shotTouched.current=true;await run(async()=>{let added=[...shots];for(const file of files){const r=await p.api.raw(shotRoute,{method:'POST',headers:{'Content-Type':file.type||'application/octet-stream'},body:file});added=[...added,await r.json() as Shot];setShots(added);}setNotice('截图已上传，点击生成时才会发送给模型；不会自动插入文章。');});}
    async function removeShot(shot:Shot){shotTouched.current=true;await run(async()=>{await p.api.send(shotRoute+'/'+shot.id,'DELETE',{});setShots(items=>items.filter(s=>s.id!==shot.id));});}
    const [mode,setMode]=useState<Mode>(p.kind==='ai-rewrite'?'rewrite':p.kind==='ai-batch'?'batch':'new');
    const [prompt,setPrompt]=useState(''),[title,setTitle]=useState(p.kind==='ai-rewrite'?p.title:''),[module,setModule]=useState(p.modules[0]||'custom'),[docId,setDocId]=useState(p.docId||'');
    const [refs,setRefs]=useState<string[]>([]),[targets,setTargets]=useState<string[]>([]),[streaming,setStreaming]=useState(true);
    const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[results,setResults]=useState<AIResult[]>([]),[active,setActive]=useState(0),[chosen,setChosen]=useState<Set<string>>(new Set()),[preview,setPreview]=useState(false);
    const [liveText,setLiveText]=useState(''),[progress,setProgress]=useState(''),[failures,setFailures]=useState<string[]>([]),[drafts,setDrafts]=useState<Draft[]>([]),[draftMeta,setDraftMeta]=useState<{draft_id:string;draft_version:number}|null>(null);
    const controller=useRef<AbortController|null>(null),config=p.kind==='ai-config';
    const prefix=`/projects/${p.projectId}/ai`;
    async function listDrafts(){setDrafts(await p.api.get<Draft[]>(prefix+'/drafts'));}
    useEffect(()=>{let live=true;p.api.get<AIStatus>('/ai/config').then(s=>{if(live){p.onStatus(s);if(!touched.current){setModel(s.model);setProvider(s.provider);setBaseUrl(s.base_url||defaults[s.provider]?.url||'');}}}).catch(e=>{if(live)setError(e.message);});if(!config)void listDrafts().catch(e=>setError(e.message));return()=>{live=false;controller.current?.abort();};},[p.api,p.projectId]);
    async function run(task:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await task();}catch(e){if((e as Error).name==='AbortError')setNotice('已停止生成。已完成的候选仍保留，文章未修改。');else setError((e as Error).message);}finally{setBusy(false);controller.current=null;}}
    function changeMode(value:Mode){setMode(value);setResults([]);setActive(0);setDraftMeta(null);setDocId(p.docId||'');setTitle(value==='rewrite'?p.title:'');setLiveText('');}
    async function generate(){await run(async()=>{
        if(shotsLoading)throw new Error('请等待读取截图完成后再生成。');
        const ids=mode==='batch'?targets:[mode==='rewrite'?docId:''];
        if(!ids.length)throw new Error('请先选择要改写的文章。');
        controller.current=new AbortController();const signal=controller.current.signal;const generated:AIResult[]=[],failed:string[]=[];
        setResults([]);setFailures([]);setActive(0);setChosen(new Set());
        for(let i=0;i<ids.length;i++){
            if(signal.aborted)throw new DOMException('Stopped','AbortError');
            setLiveText('');const article=p.chapters.find(c=>c.id===ids[i]);const label=mode==='batch'?`${i+1}/${ids.length} ${article?.title||''}`:title;
            setProgress(label);
            try{
                const body={expected_revision:p.revision,mode:mode==='new'?'new':'rewrite',prompt,title:mode==='batch'?article?.title||'':title,doc_id:ids[i]||null,reference_ids:refs,screenshot_ids:shots.map(s=>s.id)};
                const result=streaming?await p.api.stream<AIResult>(prefix+'/stream',body,event=>{if(event.type==='delta')setLiveText(t=>t+(event.text||''));if(event.type==='progress')setProgress(`${label} · 分段 ${event.segment}/${event.segments}${event.stage==='repair'?' · 正在修正正文外说明':' · 生成并检查正文'}`);},signal):await p.api.send<AIResult>(prefix+'/generate','POST',body);
                generated.push(result);setResults([...generated]);setChosen(new Set(generated.map((r,n)=>r.doc_id||String(n))));
            }catch(e){if(signal.aborted||mode!=='batch'||['AI_AUTH','AI_BALANCE','AI_NOT_CONFIGURED','REVISION_CONFLICT','FORBIDDEN','AI_ENDPOINT_DENIED'].includes((e as ApiError).code))throw e;failed.push(`${article?.title||ids[i]}：${(e as Error).message}`);setFailures([...failed]);}
        }
        setLiveText('');setProgress('');setNotice(`已生成 ${generated.length} 篇候选${failed.length?`，${failed.length} 篇未完成`:''}。文章尚未修改，可保存草稿或核对后采用。`);
    });}
    async function saveDraft(){await run(async()=>{const saved=await p.api.send<{draft_id:string;draft_version:number}>(prefix+'/drafts','PUT',{...draftMeta,mode,title,module,prompt,doc_id:mode==='rewrite'?docId:null,reference_ids:refs,screenshot_ids:shots.map(s=>s.id),document_ids:targets,candidates:results});setDraftMeta(saved);await listDrafts();setNotice('候选草稿已保存，可关闭窗口或刷新后继续。');});}
    async function restoreDraft(id:string){await run(async()=>{const d=await p.api.get<Draft>(prefix+'/drafts/'+id);setMode(d.mode);setTitle(d.title);setModule(d.module);setPrompt(d.prompt);setDocId(d.doc_id||p.docId||'');setRefs(d.reference_ids);shotTouched.current=true;const available=await p.api.get<Shot[]>(shotRoute);const wanted=d.screenshot_ids||[];setShots(available.filter(s=>wanted.includes(s.id)));if(wanted.some(id=>!available.some(s=>s.id===id)))setError('草稿中的部分截图已过期或移除，重新生成前请补充上传。');setTargets(d.document_ids);setResults(d.candidates);setActive(0);setChosen(new Set(d.candidates.map((r,n)=>r.doc_id||String(n))));setDraftMeta({draft_id:d.draft_id,draft_version:d.draft_version});setLiveText('');setNotice('草稿已载入。项目已变化时请重新生成，再采用。');});}
    const result=results[active],stale=results.some(r=>r.expected_revision!==p.revision);
    return <div className="ai-writing">{zoomShot&&<Modal title="参考截图预览" onClose={()=>setZoomShot(null)}><img alt="参考截图原图" src={'/api/v1'+shotRoute+'/'+zoomShot.id+'?thumbnail=false'} style={{maxWidth:'100%',height:'auto'}}/></Modal>}
        {config?<><p>配置当前账户使用的模型服务。密钥保存后不回显，也不进入项目或导出文件。</p><p className="muted">{p.status?.credential_storage==='windows_credential_manager'?'密钥由 Windows 凭据管理器保存，重启后仍可使用。':p.status?.credential_storage==='encrypted_store'?'密钥加密保存，重启后仍可使用；恢复时需要原主密钥。':'当前环境仅在服务内存中保留密钥，重启后需重新填写。'}</p>
            <form onSubmit={e=>{e.preventDefault();void run(async()=>{const s=await p.api.send<AIStatus>('/ai/config','PUT',{api_key:key,model,provider,base_url:baseUrl});setKey('');p.onStatus(s);setNotice('配置已保存，可测试连接。');});}}>
                <Field label="服务商"><select value={provider} disabled={busy} onChange={e=>{const v=e.target.value;invalidateModels();setProvider(v);setModel(defaults[v].model);setBaseUrl(defaults[v].url);setKey('');}}>{Object.entries(defaults).map(([id,d])=><option key={id} value={id}>{d.name}</option>)}</select></Field>
                {provider==='custom'&&<Field label="API Base URL" hint={`填写基础地址，不包含 /chat/completions。当前允许的主机：${p.status?.custom_hosts?.join('、')||'尚未配置，请联系管理员添加。'}`}><input type="url" required disabled={busy} maxLength={2048} value={baseUrl} onChange={e=>{invalidateModels();setBaseUrl(e.target.value);}}/></Field>}
                <Field label="API Key" hint="同一服务修改模型时可留空沿用密钥；切换服务或地址需重新填写。"><input type="password" disabled={busy} autoComplete="off" minLength={16} maxLength={512} value={key} placeholder={p.status?.configured?'已配置，可填写新密钥替换':'请输入 API Key'} onChange={e=>{invalidateModels();setKey(e.target.value);}}/></Field>
                <div className="form-footer"><Button type="button" disabled={busy||(!key&&!p.status?.configured)||(provider==='custom'&&!baseUrl.trim())} onClick={()=>void fetchModels()}>{busy?'处理中…':'获取模型列表'}</Button>{!!models?.length&&<Button type="button" disabled={busy} onClick={()=>setManualModel(v=>!v)}>{manualModel?'从列表选择':'手动填写模型ID'}</Button>}</div>
                {!manualModel&&!!models?.length&&<Field label="筛选模型"><input disabled={busy} value={modelQuery} onChange={e=>setModelQuery(e.target.value)} placeholder="按模型ID筛选"/></Field>}
                <Field label="模型名称" hint="填写模型服务实际要求的模型ID，不是自定义展示名称。获取列表不保存密钥或配置，选择后仍需点击保存。">{manualModel?<input required disabled={busy} maxLength={100} pattern="[A-Za-z0-9_./:-]+" value={model} onChange={e=>{touched.current=true;setModel(e.target.value);}}/>:<select required disabled={busy} value={models?.includes(model)?model:''} onChange={e=>{touched.current=true;setModel(e.target.value);}}><option value="">请选择模型</option>{models?.filter(id=>id.toLowerCase().includes(modelQuery.toLowerCase())||id===model).map(id=><option key={id} value={id}>{id}</option>)}</select>}</Field>
                <div className="form-footer"><Button disabled={busy} kind="primary">保存配置</Button><Button type="button" disabled={busy||!p.status?.configured} onClick={()=>void run(async()=>{await p.api.send('/ai/test','POST',{});setNotice('连接成功。');})}>测试连接</Button><Button type="button" disabled={busy||!p.status?.configured} onClick={()=>void run(async()=>{p.onStatus(await p.api.send<AIStatus>('/ai/config','DELETE',{}));setKey('');invalidateModels();setNotice('密钥已移除，AI 写作已停用。');})}>移除密钥</Button></div>
            </form></>:<>
            <details className="ai-drafts" open={p.kind==='ai-drafts'}><summary>我的候选草稿（{drafts.length}）</summary><p className="muted">仅当前账户可见，不影响正式文章。草稿可手动保存，关闭前请保存需要保留的内容。</p>{drafts.map(d=><div className="ai-draft-row" key={d.draft_id}><span>{d.title||'批量改写草稿'} · {d.mode==='batch'?'批量':d.mode==='new'?'新增':'改写'}</span><Button disabled={busy} onClick={()=>void restoreDraft(d.draft_id)}>载入草稿</Button><Button disabled={busy} onClick={()=>void run(async()=>{await p.api.send(prefix+'/drafts/'+d.draft_id,'DELETE',{draft_version:d.draft_version});if(draftMeta?.draft_id===d.draft_id)setDraftMeta(null);await listDrafts();setNotice('草稿已删除。');})}>删除草稿</Button></div>)}</details>
            <Field label="写作方式"><select value={mode} disabled={busy} onChange={e=>changeMode(e.target.value as Mode)}><option value="new">新增文章</option><option value="rewrite" disabled={!p.docId}>改写当前文章</option><option value="batch">批量改写文章</option></select></Field>
            <p>{mode==='new'?'填写标题、目录和要求，生成后核对内容再创建文章。':'代码、图片引用、链接目标、变量和组件语法由系统保护，长文章自动分段。'}</p>
            <p className="muted">不选参考文章时，按提示词和通用知识撰写；选择参考文章时，平台功能、入口和参数以所提供资料为依据。资料不足的非必要章节会省略，必要确认事项集中列出。</p>
            <p className="muted">生成会将提示词、可改写正文、勾选的参考文章文字及已上传截图发送至{defaults[p.status?.provider||'deepseek']?.name||'配置的模型服务'}。每篇可能分多次调用；停止后不再开始下一篇，已发出的请求仍可能产生费用。</p>
            <p className="muted">生成内容通过正文与结构检查后显示；发现行动说明时自动要求模型修正一次，未通过则不提供采用候选。</p>
            {!p.status?.configured&&<p className="notice">尚未配置 API Key，AI 生成不可用。已保存草稿仍可载入。</p>}
            <form onSubmit={e=>{e.preventDefault();void generate();}}>
                {mode!=='batch'&&<Field label="文章标题"><input required maxLength={200} value={title} readOnly={mode==='rewrite'||!!results.length} onChange={e=>setTitle(e.target.value)}/></Field>}
                {mode==='new'&&<Field label="所属目录"><select value={module} disabled={busy||!!results.length} onChange={e=>setModule(e.target.value)}>{[...new Set([...p.modules,'custom'])].map(m=><option key={m} value={m}>{labelModule(m)}</option>)}</select></Field>}
                {mode==='batch'&&<details open><summary>选择改写文章（{targets.length}/10）</summary><div className="ai-article-choices">{p.chapters.map(c=><label className="check-line" key={c.id}><input type="checkbox" checked={targets.includes(c.id)} disabled={busy||(!targets.includes(c.id)&&targets.length>=10)} onChange={e=>setTargets(v=>e.target.checked?[...v,c.id]:v.filter(id=>id!==c.id))}/>{c.title}</label>)}</div></details>}
                <section className="field"><b>参考截图（选填，{shots.length}/10）</b><small>PNG、JPEG、WebP，每张不超过10 MB。截图会发送至当前模型服务，请选择支持图片输入的模型；截图不自动插入正文。临时保留24小时，批量及长文分段可能重复发送。</small><input aria-label="上传参考截图" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy||shotsLoading||shots.length>=10} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void uploadShots(files);}}/>{shotsLoading&&<p role="status">正在读取截图…</p>}<div style={{display:'flex',flexWrap:'wrap',gap:12}}>{shots.map((shot,i)=><div key={shot.id} style={{width:140}}><button type="button" aria-label={`放大参考截图${i+1}`} onClick={()=>setZoomShot(shot)}><img alt={`参考截图${i+1}`} src={'/api/v1'+shotRoute+'/'+shot.id+'?thumbnail=true'} style={{width:140,height:100,objectFit:'contain'}}/></button><small>{shot.width}×{shot.height} · {(shot.bytes/1024/1024).toFixed(2)} MB</small><Button type="button" disabled={busy} aria-label={`移除参考截图${i+1}`} onClick={()=>void removeShot(shot)}>移除</Button></div>)}</div></section>
                <details><summary>参考文章（{refs.length}/5）</summary><div className="ai-article-choices">{p.chapters.map(c=><label className="check-line" key={c.id}><input type="checkbox" checked={refs.includes(c.id)} disabled={busy||(!refs.includes(c.id)&&refs.length>=5)} onChange={e=>setRefs(v=>e.target.checked?[...v,c.id]:v.filter(id=>id!==c.id))}/>{c.title}</label>)}</div></details>
                <Field label="写作要求" hint="说明目标读者、已有事实、结构和语气；缺少信息应标注待补充。"><textarea required rows={5} maxLength={8000} disabled={busy} value={prompt} onChange={e=>setPrompt(e.target.value)}/></Field>
                <label className="check-line"><input type="checkbox" checked={streaming} disabled={busy} onChange={e=>setStreaming(e.target.checked)}/>流式显示生成过程</label>
                <div className="form-footer"><Button kind="primary" disabled={busy||!p.status?.configured||!prompt.trim()||(mode==='batch'?!targets.length:!title.trim())}>{results.length?'重新生成':'生成候选文章'}</Button><Button type="button" disabled={busy||(!prompt.trim()&&!results.length)} onClick={()=>void saveDraft()}>保存候选草稿</Button>{busy&&controller.current&&<Button type="button" onClick={()=>controller.current?.abort()}>停止生成</Button>}</div>
            </form>
            {busy&&progress&&<p role="status">{progress}</p>}{busy&&liveText&&<pre className="ai-live" aria-label="生成中的文字">{liveText.replace(/MFKEEP[0-9a-f]*(?:X\d*(?:END)?)?/g,'【保留片段】')}</pre>}
            {failures.map((failure,i)=><ErrorBox key={i} error={failure}/>)}
            {result&&<section className="ai-result"><h3>候选文章</h3><p className="muted">候选尚未修改项目。可编辑、保存草稿，核对后采用。</p>{stale&&<p className="notice">项目已变化，候选保留但不可直接采用，请重新生成。</p>}
                {mode==='batch'&&<div className="ai-candidate-list">{results.map((r,i)=><label className="check-line" key={r.doc_id||i}><input type="checkbox" disabled={busy} checked={chosen.has(r.doc_id||String(i))} onChange={e=>setChosen(v=>{const next=new Set(v),id=r.doc_id||String(i);if(e.target.checked)next.add(id);else next.delete(id);return next;})}/><button type="button" onClick={()=>setActive(i)}>{p.chapters.find(c=>c.id===r.doc_id)?.title||`候选 ${i+1}`}</button></label>)}</div>}
                <div className="form-footer"><Button aria-pressed={!preview} onClick={()=>setPreview(false)}>查看源码</Button><Button aria-pressed={preview} onClick={()=>setPreview(true)}>预览候选</Button></div>
                {preview?<div className="preview-document" dangerouslySetInnerHTML={{__html:safeHtml(result.content,'docs/ai.md',{},'/')}}/>:<div className="ai-diff">{mode!=='new'&&<Field label="原文章"><textarea rows={16} readOnly value={result.original_content??p.source}/></Field>}<Field label="候选内容"><textarea rows={16} disabled={busy} value={result.content} onChange={e=>setResults(v=>v.map((r,i)=>i===active?{...r,content:e.target.value}:r))}/></Field></div>}
                <Button kind="primary" disabled={busy||stale||!result.content.trim()||(mode==='batch'&&!chosen.size)} onClick={()=>void run(async()=>{const success=mode==='batch'?await p.onApplyMany(results.filter((r,i)=>chosen.has(r.doc_id||String(i)))):await p.onApply(result,title,module);if(success)p.onClose();})}>{mode==='batch'?`采用选中的 ${chosen.size} 篇改写`:mode==='rewrite'?'采用并保存改写':'采用并创建文章'}</Button>
            </section>}
            </>}
        {busy&&<Busy text="正在处理，请稍候…"/>}<ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
    </div>;
}
