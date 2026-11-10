import Users from './Users';
import Account from './Account';
import { useMemo, useState, lazy, Suspense } from 'react';
import { ArrowRight, BookOpen, Check, FolderKanban, Layers, LogOut, ShieldCheck } from 'lucide-react';
import { Api, ApiError } from './api';
import type { Actor } from './types';
import Projects from './Projects';
import Sources from './Sources';
import GitServers from './GitServers';
const Editor=lazy(()=>import('./Editor'));
import { Button, ErrorBox, Field } from './ui';
export default function App() {
    const [passwordLogin,setPasswordLogin]=useState(false),[username,setUsername]=useState(''),[password,setPassword]=useState('');
    const [token, setToken] = useState(''), [actor, setActor] = useState<Actor | null>(null), [entry, setEntry] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [page, setPage] = useState<'projects' | 'sources' | 'git-settings' | 'users' | 'account' | 'editor'>('projects'), [project, setProject] = useState('');
    const api = useMemo(() => new Api(token), [token]);
    async function login(e: React.FormEvent) { e.preventDefault(); setBusy(true); setError(''); try {
        if(passwordLogin){const result=await new Api('').send<{token:string;actor:Actor}>('/auth/login','POST',{username,password});setToken(result.token);setActor(result.actor);setPassword('');}
        else{const current=await new Api(entry.trim()).get<Actor>('/me');setToken(entry.trim());setActor(current);}
        setEntry('');
    }
    catch (e) {
        setError(passwordLogin&&e instanceof ApiError&&e.status===401?'用户名或密码不正确，或账户已停用。':(e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    if (!actor)
        return <div className="login-page"><div className="login-story"><div className="brand"><span className="brand-mark"><BookOpen size={21}/></span>项目手册工厂</div><div><span className="eyebrow">MAKE IT PROJECT SPECIFIC</span><h1>每个项目，<br />都有自己的说明书。</h1><p>沿用标准知识，专注项目差异。<br />让在线手册和交付文档，从同一份内容出发。</p><div className="login-benefits"><span><Check size={16}/> 标准基线始终保留</span><span><Check size={16}/> 项目差异独立维护</span><span><Check size={16}/> 源码与 Word 同源交付</span></div></div><small>MANUAL FACTORY / LOCAL WORKSPACE</small></div><main className="login-form"><span className="eyebrow">WELCOME TO YOUR WORKSPACE</span><h2>连接工作空间</h2><p>使用管理员提供的访问凭证进入。</p><Button type="button" onClick={()=>{setPasswordLogin(v=>!v);setPassword('');setEntry('');setError('');}}>{passwordLogin?'使用访问凭证':'使用账户密码登录'}</Button><form onSubmit={login}>{passwordLogin?<><Field label="用户名"><input autoComplete="username" required maxLength={64} value={username} onChange={e=>setUsername(e.target.value)}/></Field><Field label="登录密码"><input type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/></Field></>:<Field label="访问凭证" hint="凭证仅保存在本次页面内存中，刷新后需要重新连接。"><input aria-label="访问凭证" autoComplete="off" type="password" required value={entry} onChange={e => setEntry(e.target.value)} placeholder="输入你的访问凭证"/></Field>}<ErrorBox error={error}/><Button kind="primary" disabled={busy}>{busy ? '连接中…' : '进入工作空间'}<ArrowRight size={17}/></Button></form><div className="login-footnote"><ShieldCheck size={17}/><span>仅连接当前运行的本地手册服务。</span></div></main></div>;
    const navigate = (target: 'projects' | 'sources' | 'git-settings' | 'users' | 'account') => { if (page === 'editor' && window.onbeforeunload && !confirm('当前有未保存修改，确认离开编辑器？'))
        return; setPage(target); };
    return <div className="app-shell"><aside className="app-sidebar"><div className="brand"><span className="brand-mark"><BookOpen size={20}/></span><span>项目手册工厂<small>MANUAL FACTORY</small></span></div><div className="workspace-label"><span className="status-dot"/>本地工作空间</div><nav><span className="nav-caption">工作台</span><button className={page === 'projects' || page === 'editor' ? 'selected' : ''} onClick={() => navigate('projects')}><FolderKanban size={19}/>项目手册</button><button className={page === 'sources' ? 'selected' : ''} onClick={() => navigate('sources')}><Layers size={19}/>标准手册源</button>{actor.role==='admin'&&<button className={page==='git-settings'?'selected':''} onClick={()=>navigate('git-settings')}><ShieldCheck size={19}/>Git 服务配置</button>}{actor.role==='admin'&&<button className={page==='users'?'selected':''} onClick={()=>navigate('users')}><ShieldCheck size={19}/>用户管理</button>}<button className={page==='account'?'selected':''} onClick={()=>navigate('account')}><ShieldCheck size={19}/>账户设置</button></nav><div className="sidebar-note"><BookOpen size={25}/><p>标准内容，一次维护。<br />项目差异，各自清晰。</p><small>源码 ZIP + Word DOCX</small></div><footer><span className="avatar">{(actor.username||actor.id).slice(0, 1).toUpperCase()}</span><span><b>{actor.username||actor.id}</b><small>{{ admin: '管理员', editor: '内容编辑', viewer: '只读账户' }[actor.role]}</small></span><button aria-label="退出工作空间" onClick={() => { if (window.onbeforeunload && !confirm('有未保存内容，确认退出？'))
        return; void api.send('/auth/logout','POST',{}).catch(()=>{});setToken(''); setActor(null); setPage('projects'); }}><LogOut size={16}/></button></footer></aside><main className="app-main"><header className="app-topbar"><span>工作空间 <span className="breadcrumb-slash">/</span> {page==='users'?'用户管理':page==='account'?'账户设置':page === 'git-settings' ? 'Git 服务配置' : page === 'sources' ? '标准手册源' : page === 'editor' ? '项目编辑器' : '项目手册'}</span><span className="topbar-tag"><span className="status-dot"/>项目专属 · 同源交付</span></header>{page==='users'?<Users api={api} actorId={actor.id} onResetSelf={()=>{setUsername(actor.username||actor.id);setPasswordLogin(true);setToken('');setActor(null);setPage('projects');}}/>:page==='account'?<Account api={api} onChanged={()=>{setToken('');setActor(null);setPage('projects');}}/>:page === 'git-settings' ? <GitServers api={api}/> : page === 'sources' ? <Sources api={api} actor={actor}/> : page === 'editor' ? <Suspense fallback={<p role="status">正在打开项目编辑器…</p>}><Editor key={project} api={api} projectId={project} onBack={() => navigate('projects')}/></Suspense> : <Projects api={api} actor={actor} onOpen={id => { setProject(id); setPage('editor'); }}/>}</main></div>;
}
