import { useEffect, useRef, useState } from 'react';
import { Api, ApiError } from './api';
import AIServicePicker from './AIServicePicker';
import { Button, Busy, ErrorBox, Field, Modal } from './ui';
import { safeHtml, labelModule } from './content';
import type { Chapter } from './types';

export type AIStatus={shared?:boolean;can_manage?:boolean;legacy_configured?:boolean;configured:boolean;provider:string;model:string;credential_storage:string;base_url?:string;custom_hosts?:string[]};
export type AIResult={content:string;expected_revision:number;doc_id:string|null;model:string;provider?:string;segments?:number;original_content?:string;connection_id?:string;service_name?:string;generated_at?:string};
type Shot={id:string;mime:string;width:number;height:number;bytes:number;expires:number};
type Mode='new'|'rewrite'|'batch';
type Draft={connection_id?:string|null;model?:string;draft_id:string;draft_version:number;mode:Mode;title:string;module:string;prompt:string;doc_id:string|null;reference_ids:string[];screenshot_ids?:string[];document_ids:string[];candidates:AIResult[];updated_at?:string};
type Props={onManage:()=>void;api:Api;kind:string;projectId:string;revision:number;docId?:string;title:string;source:string;modules:string[];chapters:Chapter[];status:AIStatus|null;onStatus:(s:AIStatus)=>void;onApply:(r:AIResult,title:string,module:string)=>Promise<boolean>;onApplyMany:(r:AIResult[])=>Promise<boolean>;onClose:()=>void};
export default function AIWriting(p:Props){
    const [model,setModel]=useState(''),[connection,setConnection]=useState(''),[selectionReady,setSelectionReady]=useState(false);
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
    const liveParts=useRef<Record<number,string>>({});
    const livePreviewRef=useRef<HTMLPreElement|null>(null),followLive=useRef(true);
    useEffect(()=>{const element=livePreviewRef.current;if(element&&followLive.current){element.scrollIntoView({block:'nearest'});element.scrollTop=element.scrollHeight;}},[liveText]);
    const [previewState,setPreviewState]=useState('idle');
    const controller=useRef<AbortController|null>(null),config=p.kind==='ai-config';
    const prefix=`/projects/${p.projectId}/ai`;
    async function listDrafts(){setDrafts(await p.api.get<Draft[]>(prefix+'/drafts'));}
    useEffect(()=>{let live=true;p.api.get<AIStatus>('/ai/config').then(s=>{if(live)p.onStatus(s);}).catch(e=>{if(live)setError(e.message);});if(!config)void listDrafts().catch(e=>setError(e.message));return()=>{live=false;controller.current?.abort();};},[p.api,p.projectId]);
    async function run(task:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await task();}catch(e){if((e as Error).name==='AbortError')setNotice('已停止生成。已完成的候选仍保留，文章未修改。');else setError((e as Error).message);}finally{setBusy(false);controller.current=null;}}
    function changeMode(value:Mode){setMode(value);setResults([]);setActive(0);setDraftMeta(null);setDocId(p.docId||'');setTitle(value==='rewrite'?p.title:'');setLiveText('');setPreviewState('idle');liveParts.current={};}
    async function generate(){await run(async()=>{
        if(!selectionReady||!connection||!model)throw new Error('请选择有效的共享AI服务和模型。');
        if(shotsLoading)throw new Error('请等待读取截图完成后再生成。');
        const ids=mode==='batch'?targets:[mode==='rewrite'?docId:''];
        if(!ids.length)throw new Error('请先选择要改写的文章。');
        controller.current=new AbortController();const signal=controller.current.signal;const generated:AIResult[]=[],failed:string[]=[];
        setResults([]);setFailures([]);setActive(0);setChosen(new Set());
        for(let i=0;i<ids.length;i++){
            if(signal.aborted)throw new DOMException('Stopped','AbortError');
            setLiveText('');liveParts.current={};followLive.current=true;setPreviewState('waiting');const article=p.chapters.find(c=>c.id===ids[i]);const label=mode==='batch'?`${i+1}/${ids.length} ${article?.title||''}`:title;
            setProgress(label+' · 正在等待模型响应');
            try{
                const body={connection_id:connection,model,expected_revision:p.revision,mode:mode==='new'?'new':'rewrite',prompt,title:mode==='batch'?article?.title||'':title,doc_id:ids[i]||null,reference_ids:refs,screenshot_ids:shots.map(s=>s.id)};
                const result=streaming?await p.api.stream<AIResult>(prefix+'/stream',body,event=>{
                    const segment=event.segment||1;
                    if(event.type==='preview_reset'){liveParts.current[segment]='';setLiveText(Object.keys(liveParts.current).map(Number).sort((a,b)=>a-b).map(n=>liveParts.current[n]).join('\n\n'));}
                    if(event.type==='delta'){liveParts.current[segment]=(liveParts.current[segment]||'')+(event.text||'');setLiveText(Object.keys(liveParts.current).map(Number).sort((a,b)=>a-b).map(n=>liveParts.current[n]).join('\n\n'));}
                    if(event.type==='progress'){
                        const stage=event.stage||'waiting';setPreviewState(stage);
                        const labels:Record<string,string>={waiting:'正在等待模型响应',generating:'正在生成，正文尚未检查',checking:'正在检查正文',repair:'正在修正正文，临时内容将更新',checked:'本段检查通过，正在确认完整候选'};
                        setProgress(`${label} · 分段 ${segment}/${event.segments||1} · ${labels[stage]||'正在生成'}`);
                    }
                },signal):await p.api.send<AIResult>(prefix+'/generate','POST',body);
                setLiveText('');liveParts.current={};setPreviewState('complete');
                generated.push(result);setResults([...generated]);setChosen(new Set(generated.map((r,n)=>r.doc_id||String(n))));
            }catch(e){setPreviewState(signal.aborted?'stopped':'failed');if(signal.aborted||mode!=='batch'||['AI_AUTH','AI_BALANCE','AI_NOT_CONFIGURED','REVISION_CONFLICT','FORBIDDEN','AI_ENDPOINT_DENIED'].includes((e as ApiError).code))throw e;failed.push(`${article?.title||ids[i]}：${(e as Error).message}`);setFailures([...failed]);}
        }
        setProgress('');setNotice(`已生成 ${generated.length} 篇候选${failed.length?`，${failed.length} 篇未完成`:''}。文章尚未修改，可保存草稿或核对后采用。`);
    });}
    async function saveDraft(){await run(async()=>{const saved=await p.api.send<{draft_id:string;draft_version:number}>(prefix+'/drafts','PUT',{...draftMeta,connection_id:connection||null,model,mode,title,module,prompt,doc_id:mode==='rewrite'?docId:null,reference_ids:refs,screenshot_ids:shots.map(s=>s.id),document_ids:targets,candidates:results});setDraftMeta(saved);await listDrafts();setNotice('候选草稿已保存，可关闭窗口或刷新后继续。');});}
    async function restoreDraft(id:string){await run(async()=>{const d=await p.api.get<Draft>(prefix+'/drafts/'+id);setConnection(d.connection_id||'');setModel(d.model||'');setMode(d.mode);setTitle(d.title);setModule(d.module);setPrompt(d.prompt);setDocId(d.doc_id||p.docId||'');setRefs(d.reference_ids);shotTouched.current=true;const available=await p.api.get<Shot[]>(shotRoute);const wanted=d.screenshot_ids||[];setShots(available.filter(s=>wanted.includes(s.id)));if(wanted.some(id=>!available.some(s=>s.id===id)))setError('草稿中的部分截图已过期或移除，重新生成前请补充上传。');setTargets(d.document_ids);setResults(d.candidates);setActive(0);setChosen(new Set(d.candidates.map((r,n)=>r.doc_id||String(n))));setDraftMeta({draft_id:d.draft_id,draft_version:d.draft_version});setLiveText('');liveParts.current={};setPreviewState('idle');setNotice('草稿已载入。项目已变化时请重新生成，再采用。');});}
    const result=results[active],stale=results.some(r=>r.expected_revision!==p.revision);
    return <div className="ai-writing">{zoomShot&&<Modal title="参考截图预览" onClose={()=>setZoomShot(null)}><img alt="参考截图原图" src={'/api/v1'+shotRoute+'/'+zoomShot.id+'?thumbnail=false'} style={{maxWidth:'100%',height:'auto'}}/></Modal>}
        {config?<><AIServicePicker api={p.api} projectId={p.projectId} value={connection} model={model} onChange={(id,m)=>{setConnection(id);setModel(m);}} onReady={setSelectionReady} onManage={p.onManage} busy={busy}/></>:<>
            <AIServicePicker api={p.api} projectId={p.projectId} value={connection} model={model} onChange={(id,m)=>{setConnection(id);setModel(m);}} onReady={setSelectionReady} onManage={p.onManage} busy={busy}/>
            <details className="ai-drafts" open={p.kind==='ai-drafts'}><summary>我的候选草稿（{drafts.length}）</summary><p className="muted">仅当前账户可见，不影响正式文章。草稿可手动保存，关闭前请保存需要保留的内容。</p>{drafts.map(d=><div className="ai-draft-row" key={d.draft_id}><span>{d.title||'批量改写草稿'} · {d.mode==='batch'?'批量':d.mode==='new'?'新增':'改写'}</span><Button disabled={busy} onClick={()=>void restoreDraft(d.draft_id)}>载入草稿</Button><Button disabled={busy} onClick={()=>void run(async()=>{await p.api.send(prefix+'/drafts/'+d.draft_id,'DELETE',{draft_version:d.draft_version});if(draftMeta?.draft_id===d.draft_id)setDraftMeta(null);await listDrafts();setNotice('草稿已删除。');})}>删除草稿</Button></div>)}</details>
            <Field label="写作方式"><select value={mode} disabled={busy} onChange={e=>changeMode(e.target.value as Mode)}><option value="new">新增文章</option><option value="rewrite" disabled={!p.docId}>改写当前文章</option><option value="batch">批量改写文章</option></select></Field>
            <p>{mode==='new'?'填写标题、目录和要求，生成后核对内容再创建文章。':'代码、图片引用、链接目标、变量和组件语法由系统保护，长文章自动分段。'}</p>
            <p className="muted">不选参考文章时，按提示词和通用知识撰写；选择参考文章时，平台功能、入口和参数以所提供资料为依据。资料不足的非必要章节会省略，必要确认事项集中列出。</p>
            <p className="muted">生成会将提示词、可改写正文、勾选的参考文章文字及已上传截图发送至{ '当前选择的共享模型服务' }。每篇可能分多次调用；停止后不再开始下一篇，已发出的请求仍可能产生费用。</p>
            <p className="muted">生成时实时显示临时正文，结束后检查；只有检查通过才提供可采用候选。发现行动说明会修正一次并替换临时内容，失败或停止的内容不可采用。</p>
            {!p.status?.configured&&<p className="notice">暂无可用共享服务，AI生成不可用。管理员配置后可选择；已保存草稿仍可载入。</p>}
            <form onSubmit={e=>{e.preventDefault();void generate();}}>
                {mode!=='batch'&&<Field label="文章标题"><input required maxLength={200} value={title} readOnly={mode==='rewrite'||!!results.length} onChange={e=>setTitle(e.target.value)}/></Field>}
                {mode==='new'&&<Field label="所属目录"><select value={module} disabled={busy||!!results.length} onChange={e=>setModule(e.target.value)}>{[...new Set([...p.modules,'custom'])].map(m=><option key={m} value={m}>{labelModule(m)}</option>)}</select></Field>}
                {mode==='batch'&&<details open><summary>选择改写文章（{targets.length}/10）</summary><div className="ai-article-choices">{p.chapters.map(c=><label className="check-line" key={c.id}><input type="checkbox" checked={targets.includes(c.id)} disabled={busy||(!targets.includes(c.id)&&targets.length>=10)} onChange={e=>setTargets(v=>e.target.checked?[...v,c.id]:v.filter(id=>id!==c.id))}/>{c.title}</label>)}</div></details>}
                <section className="field"><b>参考截图（选填，{shots.length}/10）</b><small>PNG、JPEG、WebP，每张不超过10 MB。截图会发送至当前模型服务，请选择支持图片输入的模型；截图不自动插入正文。临时保留24小时，批量及长文分段可能重复发送。</small><input aria-label="上传参考截图" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy||shotsLoading||shots.length>=10} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void uploadShots(files);}}/>{shotsLoading&&<p role="status">正在读取截图…</p>}<div style={{display:'flex',flexWrap:'wrap',gap:12}}>{shots.map((shot,i)=><div key={shot.id} style={{width:140}}><button type="button" aria-label={`放大参考截图${i+1}`} onClick={()=>setZoomShot(shot)}><img alt={`参考截图${i+1}`} src={'/api/v1'+shotRoute+'/'+shot.id+'?thumbnail=true'} style={{width:140,height:100,objectFit:'contain'}}/></button><small>{shot.width}×{shot.height} · {(shot.bytes/1024/1024).toFixed(2)} MB</small><Button type="button" disabled={busy} aria-label={`移除参考截图${i+1}`} onClick={()=>void removeShot(shot)}>移除</Button></div>)}</div></section>
                <details><summary>参考文章（{refs.length}/5）</summary><div className="ai-article-choices">{p.chapters.map(c=><label className="check-line" key={c.id}><input type="checkbox" checked={refs.includes(c.id)} disabled={busy||(!refs.includes(c.id)&&refs.length>=5)} onChange={e=>setRefs(v=>e.target.checked?[...v,c.id]:v.filter(id=>id!==c.id))}/>{c.title}</label>)}</div></details>
                <Field label="写作要求" hint="说明目标读者、已有事实、结构和语气；缺少信息应标注待补充。"><textarea required rows={5} maxLength={8000} disabled={busy} value={prompt} onChange={e=>setPrompt(e.target.value)}/></Field>
                <label className="check-line"><input type="checkbox" checked={streaming} disabled={busy} onChange={e=>setStreaming(e.target.checked)}/>实时显示生成正文</label>
                <div className="form-footer"><Button kind="primary" disabled={busy||!selectionReady||!p.status?.configured||!prompt.trim()||(mode==='batch'?!targets.length:!title.trim())}>{results.length?'重新生成':'生成候选文章'}</Button><Button type="button" disabled={busy||(!prompt.trim()&&!results.length)} onClick={()=>void saveDraft()}>保存候选草稿</Button>{busy&&controller.current&&<Button type="button" onClick={()=>controller.current?.abort()}>停止生成</Button>}</div>
            </form>
            {busy&&progress&&<p role="status">{progress}</p>}{liveText&&<section className="ai-live-preview"><p role="status">{previewState==='failed'?'未通过检查或生成失败，仅保留临时内容，不可采用。':previewState==='stopped'?'生成已停止，临时内容不可采用。':'临时正文（尚未完成检查，不可采用）'}</p><pre ref={livePreviewRef} className="ai-live" aria-label="生成中的文字" onScroll={e=>{const el=e.currentTarget;followLive.current=el.scrollHeight-el.scrollTop-el.clientHeight<32;}}>{liveText}</pre></section>}
            {failures.map((failure,i)=><ErrorBox key={i} error={failure}/>)}
            {result&&<section className="ai-result"><h3>候选文章</h3><p className="muted">检查通过，可核对后采用。</p><p className="muted">{result.service_name||'共享服务'} · {result.model}{result.generated_at?' · '+new Date(result.generated_at).toLocaleString():''}</p><p className="muted">候选尚未修改项目。可编辑、保存草稿，核对后采用。</p>{stale&&<p className="notice">项目已变化，候选保留但不可直接采用，请重新生成。</p>}
                {mode==='batch'&&<div className="ai-candidate-list">{results.map((r,i)=><label className="check-line" key={r.doc_id||i}><input type="checkbox" disabled={busy} checked={chosen.has(r.doc_id||String(i))} onChange={e=>setChosen(v=>{const next=new Set(v),id=r.doc_id||String(i);if(e.target.checked)next.add(id);else next.delete(id);return next;})}/><button type="button" onClick={()=>setActive(i)}>{p.chapters.find(c=>c.id===r.doc_id)?.title||`候选 ${i+1}`}</button></label>)}</div>}
                <div className="form-footer"><Button aria-pressed={!preview} onClick={()=>setPreview(false)}>查看源码</Button><Button aria-pressed={preview} onClick={()=>setPreview(true)}>预览候选</Button></div>
                {preview?<div className="preview-document" dangerouslySetInnerHTML={{__html:safeHtml(result.content,'docs/ai.md',{},'/')}}/>:<div className="ai-diff">{mode!=='new'&&<Field label="原文章"><textarea rows={16} readOnly value={result.original_content??p.source}/></Field>}<Field label="候选内容"><textarea rows={16} disabled={busy} value={result.content} onChange={e=>setResults(v=>v.map((r,i)=>i===active?{...r,content:e.target.value}:r))}/></Field></div>}
                <Button kind="primary" disabled={busy||stale||!result.content.trim()||(mode==='batch'&&!chosen.size)} onClick={()=>void run(async()=>{const success=mode==='batch'?await p.onApplyMany(results.filter((r,i)=>chosen.has(r.doc_id||String(i)))):await p.onApply(result,title,module);if(success)p.onClose();})}>{mode==='batch'?`采用选中的 ${chosen.size} 篇改写`:mode==='rewrite'?'采用并保存改写':'采用并创建文章'}</Button>
            </section>}
            </>}
        {busy&&<Busy text="正在处理，请稍候…"/>}<ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
    </div>;
}
