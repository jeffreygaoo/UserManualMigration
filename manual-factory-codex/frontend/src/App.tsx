import Users from './Users';
import Account from './Account';
import { useMemo, useState, useEffect, lazy, Suspense } from 'react';
import { ArrowRight, BookOpen, Check, FolderKanban, Layers, LogOut, ShieldCheck } from 'lucide-react';
import { Api, ApiError } from './api';
import type { Actor } from './types';
import Projects from './Projects';
import Sources from './Sources';
import GitServers from './GitServers';
import AIServices from './AIServices';
import TemplateCenter from './TemplateCenter';
const Editor=lazy(()=>import('./Editor'));
const Materials=lazy(()=>import('./MaterialLibrary'));
import { Button, ErrorBox, Field } from './ui';
export default function App() {
    const [username,setUsername]=useState(''),[password,setPassword]=useState('');
    const [restoring,setRestoring]=useState(true),[retry,setRetry]=useState(0),[restoreError,setRestoreError]=useState('');
    const [actor, setActor] = useState<Actor | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [page, setPage] = useState<'projects' | 'sources' | 'git-settings' | 'ai-settings' | 'users' | 'account' | 'word-templates' | 'materials' | 'editor'>('projects'), [project, setProject] = useState('');
    const api = useMemo(() => new Api(), [actor?.id]);
    useEffect(()=>{let valid=true;setRestoring(true);setRestoreError('');new Api().get<Actor>('/me').then(a=>{if(valid)setActor(a);}).catch(e=>{if(valid&&!(e instanceof ApiError&&e.status===401))setRestoreError(e.message);}).finally(()=>{if(valid)setRestoring(false);});return()=>{valid=false;};},[retry]);
    useEffect(()=>{const expired=()=>{setActor(null);setPage('projects');setError('登录已失效，请重新登录。');};window.addEventListener('session-expired',expired);return()=>window.removeEventListener('session-expired',expired);},[]);
    async function login(e: React.FormEvent) { e.preventDefault(); setBusy(true); setError(''); try {
        const result=await new Api().send<{actor:Actor}>('/auth/login','POST',{username,password});
        setActor(result.actor);setPassword('');
    }
    catch (e) {
        setError(e instanceof ApiError&&e.status===401?'用户名或密码不正确，或账户已停用。':(e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    if(restoring)return <main className="page" role="status">正在恢复登录…</main>;
    if(restoreError)return <main className="page"><ErrorBox error={restoreError}/><Button onClick={()=>setRetry(v=>v+1)}>重试连接</Button></main>;
    if (!actor)
        return <div className="login-page"><div className="login-story"><div className="brand"><span className="brand-mark"><BookOpen size={21}/></span>项目手册工厂</div><div><span className="eyebrow">MAKE IT PROJECT SPECIFIC</span><h1>每个项目，<br />都有自己的说明书。</h1><p>沿用标准知识，专注项目差异。<br />让在线手册和交付文档，从同一份内容出发。</p><div className="login-benefits"><span><Check size={16}/> 标准基线始终保留</span><span><Check size={16}/> 项目差异独立维护</span><span><Check size={16}/> 源码与 Word 同源交付</span></div></div><small>MANUAL FACTORY / LOCAL WORKSPACE</small></div><main className="login-form"><span className="eyebrow">WELCOME TO YOUR WORKSPACE</span><h2>连接工作空间</h2><p>使用管理员创建的账户登录。</p><form onSubmit={login}><Field label="用户名"><input autoComplete="username" required maxLength={64} value={username} onChange={e=>setUsername(e.target.value)}/></Field><Field label="登录密码"><input type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/></Field><ErrorBox error={error}/><Button kind="primary" disabled={busy}>{busy ? '连接中…' : '进入工作空间'}<ArrowRight size={17}/></Button></form><div className="login-footnote"><ShieldCheck size={17}/><span>仅连接当前运行的本地手册服务。</span></div></main></div>;
    const navigate = (target: 'projects' | 'sources' | 'git-settings' | 'ai-settings' | 'users' | 'account' | 'word-templates' | 'materials') => { if (page === 'editor' && window.onbeforeunload && !confirm('当前有未保存修改，确认离开编辑器？'))
        return; setPage(target); };
    return <div className="app-shell"><aside className="app-sidebar"><div className="brand"><span className="brand-mark"><BookOpen size={20}/></span><span>项目手册工厂<small>MANUAL FACTORY</small></span></div><div className="workspace-label"><span className="status-dot"/>本地工作空间</div><nav><span className="nav-caption">工作台</span><button className={page === 'projects' || page === 'editor' ? 'selected' : ''} onClick={() => navigate('projects')}><FolderKanban size={19}/>项目手册</button><button className={page === 'sources' ? 'selected' : ''} onClick={() => navigate('sources')}><Layers size={19}/>标准手册源</button><button className={page==='materials'?'selected':''} onClick={()=>navigate('materials')}><Layers size={19}/>素材库</button><button className={page==='word-templates'?'selected':''} onClick={()=>navigate('word-templates')}><BookOpen size={19}/>Word 模板</button>{actor.role==='admin'&&<button className={page==='git-settings'?'selected':''} onClick={()=>navigate('git-settings')}><ShieldCheck size={19}/>Git 服务配置</button>}<button className={page==='ai-settings'?'selected':''} onClick={()=>navigate('ai-settings')}><ShieldCheck size={19}/>AI服务管理</button>{actor.role==='admin'&&<button className={page==='users'?'selected':''} onClick={()=>navigate('users')}><ShieldCheck size={19}/>用户管理</button>}<button className={page==='account'?'selected':''} onClick={()=>navigate('account')}><ShieldCheck size={19}/>账户设置</button></nav><div className="sidebar-note"><BookOpen size={25}/><p>标准内容，一次维护。<br />项目差异，各自清晰。</p><small>源码 ZIP + Word DOCX</small></div><footer><span className="avatar">{(actor.username||actor.id).slice(0, 1).toUpperCase()}</span><span><b>{actor.username||actor.id}</b><small>{actor.protected?'超级管理员':{ admin: '管理员', editor: '内容编辑', viewer: '只读账户' }[actor.role]}</small></span><button aria-label="退出工作空间" disabled={busy} onClick={() => { if (window.onbeforeunload && !confirm('有未保存内容，确认退出？'))
        return; setBusy(true);void api.send('/auth/logout','POST',{}).then(()=>{setActor(null);setPage('projects');}).catch(e=>setError(e.message)).finally(()=>setBusy(false)); }}><LogOut size={16}/></button></footer></aside><main className="app-main"><header className="app-topbar"><span>工作空间 <span className="breadcrumb-slash">/</span> {page==='materials'?'素材库':page==='word-templates'?'Word 模板':page==='ai-settings'?'AI服务管理':page==='users'?'用户管理':page==='account'?'账户设置':page === 'git-settings' ? 'Git 服务配置' : page === 'sources' ? '标准手册源' : page === 'editor' ? '项目编辑器' : '项目手册'}</span><span className="topbar-tag"><span className="status-dot"/>项目专属 · 同源交付</span></header><ErrorBox error={error} onClose={()=>setError('')}/>{page==='materials'?<Suspense fallback={<p role="status">正在打开素材库…</p>}><Materials api={api} actor={actor}/></Suspense>:page==='word-templates'?<TemplateCenter api={api} onProject={id=>{setProject(id);setPage('editor');}} onBack={project?()=>setPage('editor'):undefined}/>:page==='ai-settings'?<AIServices api={api} onProject={id=>{setProject(id);setPage('editor');}} onBack={project?()=>setPage('editor'):undefined}/>:page==='users'?<Users api={api} actorId={actor.id} onResetSelf={()=>{setUsername(actor.username||actor.id);setActor(null);setPage('projects');}}/>:page==='account'?<Account api={api} protectedAccount={!!actor.protected} onChanged={()=>{setActor(null);setPage('projects');}}/>:page === 'git-settings' ? <GitServers api={api}/> : page === 'sources' ? <Sources api={api} actor={actor}/> : page === 'editor' ? <Suspense fallback={<p role="status">正在打开项目编辑器…</p>}><Editor key={project} api={api} projectId={project} onManageTemplates={()=>navigate('word-templates')} onManageAI={()=>navigate('ai-settings')} onBack={() => navigate('projects')}/></Suspense> : <Projects api={api} actor={actor} onOpen={id => { setProject(id); setPage('editor'); }}/>}</main></div>;
}
