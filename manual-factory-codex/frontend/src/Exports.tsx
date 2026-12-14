import DeleteDeliveries from './DeleteDeliveries';
import './reference-risks.css';
import { useEffect, useState } from 'react';
import FrozenReports from './FrozenReports';
import DownloadButton from './DownloadButton';
import DeliveryPanel from './DeliveryPanel';
import { Check, ClipboardCheck, Download, FileArchive, FileText, RefreshCw } from 'lucide-react';
import { Api } from './api';
import type { Job, Project, Validation } from './types';
import { stateNames } from './content';
import { Badge, Button, Busy, Empty, ErrorBox, Modal } from './ui';
export default function Exports({ api, project, onSaved, onNavigate }: {
    api: Api;
    project: Project;
    onSaved?: (p: Project) => void;
    onNavigate: (file: string) => void;
}) {
    const [activeTab, setActiveTab] = useState<'delivery' | 'export'>('delivery');
    const [jobs, setJobs] = useState<Job[]>([]), [validation, setValidation] = useState<Validation | null>(null), [checking, setChecking] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [outputs, setOutputs] = useState<string[]>(['zip', 'docx']);
    const writable = project.can_write && project.status !== 'archived';
    const [riskPlan,setRiskPlan]=useState<{validation:Validation;outputs:string[]}|null>(null);
    const history = () => api.get<Job[]>(`/projects/${project.id}/exports`).then(setJobs);
    async function check() { setChecking(true); try {
        setValidation(await api.get(`/projects/${project.id}/validation`));
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setChecking(false);
    } }
    useEffect(() => { void check(); void history().catch(e => setError(e.message)); }, [api, project.id, project.edit_version]);
    const running = jobs.some(j => ['queued', 'running'].includes(j.state));
    useEffect(() => { if (!running)
        return; const timer = setInterval(() => { void history().catch(e => setError(e.message)); }, 1600); return () => clearInterval(timer); }, [running, api, project.id]);
    async function generate(confirmed=false) { setBusy(true); setError(''); try {
        const fresh=confirmed&&riskPlan?riskPlan.validation:await api.get<Validation>(`/projects/${project.id}/validation`);
        setValidation(fresh);
        if(fresh.edit_version!==project.edit_version)throw new Error('项目内容已变化，请关闭窗口并刷新项目后再生成。');
        if(!confirmed&&fresh.reference_risks.length){setRiskPlan({validation:fresh,outputs:[...outputs]});return;}
        await api.send(`/projects/${project.id}/exports`, 'POST', { expected_revision: fresh.edit_version, outputs:confirmed&&riskPlan?riskPlan.outputs:outputs, reference_confirmation:confirmed?fresh.reference_confirmation:undefined });
        setRiskPlan(null);
        await history();
    }
    catch (e) {
        setRiskPlan(null);
        setError((e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    async function retry(job: string) { try {
        setBusy(true);
        await api.send(`/exports/${job}/retry`, 'POST', {});
        await history();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    const diagnostics = validation ? [...validation.diagnostics, ...validation.word_diagnostics] : [];
    const blocked = !validation || !outputs.length || outputs.includes('zip') && !validation.can_export_zip || outputs.includes('docx') && !validation.can_export_docx;
    return <div className="exports-panel">
    <div className="exports-tabs" role="tablist" aria-label="检查与导出功能">
        <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'delivery'}
            className={`exports-tab${activeTab === 'delivery' ? ' active' : ''}`}
            onClick={() => setActiveTab('delivery')}
        >
            <ClipboardCheck size={15} />
            交付配置与质量报告
        </button>
        <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'export'}
            className={`exports-tab${activeTab === 'export' ? ' active' : ''}`}
            onClick={() => setActiveTab('export')}
        >
            <Download size={15} />
            生成与下载交付
        </button>
    </div>
    {activeTab === 'delivery' ? (
        <DeliveryPanel api={api} project={project} onSaved={onSaved || (() => {})} onNavigate={onNavigate} />
    ) : (
    <>
    <ErrorBox error={error} onClose={() => setError('')}/><div className="export-intro"><span className="square-icon"><FileArchive size={22}/></span><div><h3>从同一份内容，生成两种交付文件</h3><p>提交时固定当前修订。生成期间可以继续编辑，历史文件不会改变。</p></div></div><div className="export-formats">{[{ kind: 'zip', label: 'Docusaurus 源码 ZIP', hint: '用于项目方构建在线手册', icon: FileArchive }, { kind: 'docx', label: 'Word 用户手册', hint: '用于项目文档交付', icon: FileText }].map(f => <label className={outputs.includes(f.kind) ? 'selected' : ''} key={f.kind}><f.icon size={24}/><span><b>{f.label}</b><small>{f.hint}</small></span><input type="checkbox" checked={outputs.includes(f.kind)} onChange={e => setOutputs(v => e.target.checked ? [...v, f.kind] : v.filter(x => x !== f.kind))}/></label>)}</div>
    <div className="check-heading"><h4>生成前检查</h4><Button onClick={() => void check()} disabled={checking}><RefreshCw size={14}/>重新检查</Button></div>{checking ? <Busy text="正在检查章节、图片与转换兼容性…"/> : <><div className="check-result"><Badge tone={validation?.can_export_zip ? 'green' : 'orange'}>源码 {validation?.can_export_zip ? '可生成' : '有阻断'}</Badge><Badge tone={validation?.can_export_docx ? 'green' : 'orange'}>Word {validation?.can_export_docx ? '可生成' : '有阻断'}</Badge><span>当前修订 {project.edit_version}</span></div><div className="diagnostics-list">{diagnostics.filter(d => d.severity !== 'INFO').map((d, i) => <button key={i} className={'diagnostic ' + d.severity.toLowerCase()} onClick={() => { if (d.file)
        onNavigate(d.file); }}><Badge tone={d.severity === 'BLOCKER' ? 'orange' : 'neutral'}>{d.severity === 'BLOCKER' ? '阻断' : '提示'}</Badge><span><b>{d.message}</b>{d.file && <small>{d.file}</small>}</span></button>)}{!diagnostics.some(d => d.severity !== 'INFO') && <div className="check-clear"><Check size={18}/>没有发现阻断或兼容性提示。</div>}</div></>}
    <div className="export-submit"><p>内容检查不等同于站点构建或 Word 排版验收。</p><Button kind="primary" disabled={!writable || checking || blocked || busy} onClick={() => void generate()}>{busy ? '提交中…' : '生成交付文件'}<Download size={17}/></Button></div>
    <div className="check-heading"><h4>生成历史</h4><span className="muted">每次生成独立保存</span></div>{!jobs.length ? <Empty title="尚未生成交付文件">完成检查后，选择需要的格式开始生成。</Empty> : <div className="job-list">{jobs.map(j => <article className="job" key={j.id}><header><div><b>{new Date(j.created_at).toLocaleString('zh-CN')}</b><small>{j.revision_id.slice(0, 22)}…</small></div><Badge tone={j.state === 'succeeded' ? 'green' : ['failed', 'partial_success'].includes(j.state) ? 'orange' : 'neutral'}>{stateNames[j.state] || j.state}</Badge></header>{j.artifacts.map(a => <div className="artifact" key={a.kind}><span>{a.kind === 'zip' ? <FileArchive size={18}/> : <FileText size={18}/>} {a.kind === 'zip' ? '源码 ZIP' : 'Word DOCX'}</span><span className="muted">{stateNames[a.state] || a.state}</span>{a.state === 'succeeded' && <DownloadButton api={api} path={`/exports/${j.id}/artifacts/${a.kind}`} fileName={`用户手册.${a.kind}`} label={`下载 ${a.kind.toUpperCase()}`}/>}{a.error && <small className="artifact-error">{a.error.message}</small>}</div>)}{j.error && <ErrorBox error={j.error.message}/>} {writable && ['failed', 'partial_success'].includes(j.state) && <Button disabled={busy} onClick={() => void retry(j.id)}><RefreshCw size={14}/>仅重试失败文件</Button>}{j.state === 'queued' && <p className="muted">等待 worker 处理。持续排队时请联系管理员检查 worker。</p>}</article>)}</div>}
    <FrozenReports api={api} jobs={jobs}/>{project.can_write && <DeleteDeliveries api={api} projectId={project.id} jobs={jobs} onDone={history}/>}
    </>
    )}
    {riskPlan&&<Modal title="存在失效章节引用" onClose={()=>{if(!busy)setRiskPlan(null);}}><div className="reference-confirmation"><p>发现 {riskPlan.validation.reference_risks.length} 处链接指向未包含在本次交付中的章节。你可以返回处理，也可以保留这些链接继续生成。</p><p role="alert" className="reference-build-warning">若 Docusaurus 将失效链接设为构建错误，此源码包可能无法构建。继续生成仅表示接受引用风险，不代表构建通过。</p><p>本次格式：{riskPlan.outputs.map(o=>o==='zip'?'源码 ZIP':'Word DOCX').join('、')}。问题及确认记录将保存在本批次质量报告中。</p><div className="reference-risk-list">{riskPlan.validation.reference_risks.map((d,i)=><article key={i}><b>{d.source_title||d.file} · 第 {d.line} 行</b><p>链接文字：{d.link_text} → {d.target_title}</p><p>{d.target}</p><Button disabled={busy} onClick={()=>{setRiskPlan(null);if(d.file)onNavigate(d.file);}}>定位来源文章</Button></article>)}</div><div className="form-footer"><Button kind="primary" autoFocus disabled={busy} onClick={()=>setRiskPlan(null)}>返回处理</Button><Button disabled={busy} onClick={()=>void generate(true)}>{busy?'正在提交…':'仍然生成'}</Button></div></div></Modal>}
  </div>;
}
