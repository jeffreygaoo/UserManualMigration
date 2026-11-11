import ImageCleanup from './ImageCleanup';
import { useEffect, useState } from 'react';
import { ImagePlus, RotateCcw, Search } from 'lucide-react';
import { Api } from './api';
import type { ImageAsset } from './types';
import ImagePreview from './ImagePreview';
import { Button, Empty, ErrorBox } from './ui';
function Thumbnail({ api, project, asset, standard = false, onOpen }: {
    api: Api;
    project: string;
    asset: ImageAsset;
    standard?: boolean;
    onOpen: () => void;
}) {
    const [url, setUrl] = useState(''), [error,setError] = useState(''), [attempt,setAttempt] = useState(0);
    const original=standard && !!asset.override_id;
    const checksum=original ? asset.standard_checksum || '' : asset.checksum;
    useEffect(() => { let current = true, object = '';setUrl('');setError('');api.image(project, asset.id, original,checksum,attempt>0,false,true).then(blob => { object = URL.createObjectURL(blob); if (current)
        setUrl(object);
    else
        URL.revokeObjectURL(object); }).catch(e => {if(current)setError((e as Error).message || '图片加载失败。');}); return () => { current = false; if (object)
        URL.revokeObjectURL(object); }; }, [api, project, asset.id, checksum, original, attempt]);
    return <div className="image-thumbnail">{error ? <div className="image-load-error"><span role="status">{error}</span><button type="button" onClick={()=>setAttempt(n=>n+1)}>重试图片</button></div> : url ? <button className="thumbnail-open" type="button" aria-label={`${standard ? '放大标准图片' : '放大项目图片'} ${asset.resource}`} title="点击放大预览" onClick={onOpen}><img alt={standard ? '标准截图' : '项目截图'} src={url} onError={()=>setError('图片预览显示失败，请重试。')}/><span>点击放大</span></button> : <span>正在加载图片…</span>}</div>;
}
export default function Images({ api, project, assets, disabled, onReplace, onRestore, version, currentId, onSelect, onCleanup }: {
    api: Api;
    project: string;
    assets: ImageAsset[];
    disabled: boolean;
    version: number;
    currentId?: string;
    onSelect?: (asset:ImageAsset)=>Promise<void>;
    onCleanup: (payload:object)=>Promise<boolean>;
    onReplace: (asset: ImageAsset, file: File) => Promise<void>;
    onRestore: (asset: ImageAsset) => Promise<void>;
}) {
    type Usage = { edit_version: number; chapters: {id:string;title:string;file:string;included:boolean}[];by_resource:Record<string,string[]> };
    const [query,setQuery]=useState(''),[limit,setLimit]=useState(8),[chapter,setChapter]=useState('all'),[directory,setDirectory]=useState('all');
    const [usage,setUsage]=useState<Usage|null>(null),[usageError,setUsageError]=useState(''),[reload,setReload]=useState(0),[preview,setPreview]=useState<{asset:ImageAsset;standard:boolean}|null>(null);
    useEffect(()=>{let valid=true;setUsage(null);setUsageError('');api.get<Usage>(`/projects/${project}/assets/usage?expected_revision=${version}`).then(result=>{if(valid)setUsage(result);}).catch(e=>{if(valid)setUsageError((e as Error).message);});return()=>{valid=false;};},[api,project,version,reload]);
    const chapters=new Map(usage?.chapters.map(c=>[c.id,c])||[]);
    const directories=[...new Set((usage?.chapters||[]).flatMap(c=>{const parts=c.file.split('/');parts.pop();return parts.slice(1).map((_,i)=>parts.slice(0,i+2).join('/')+'/');}))].sort();
    const filtered=assets.filter(asset=>{
        const refs=usage?.by_resource[asset.resource]||[];
        if(chapter==='unreferenced'&&refs.length)return false;
        if(chapter!=='all'&&chapter!=='unreferenced'&&!refs.includes(chapter))return false;
        if(directory!=='all'&&!refs.some(id=>chapters.get(id)?.file.startsWith(directory)))return false;
        const text=[asset.resource,...refs.map(id=>chapters.get(id)?.title||'')].join(' ').toLowerCase();
        return text.includes(query.toLowerCase());
    });
    return <div className="images-panel"><p>按文章或目录查找图片，点击缩略图可查看完整大图。替换会影响本项目内所有引用该资源的章节。</p><div className="image-resource-filters"><label className="field"><span>所属目录</span><select aria-label="图片所属目录" disabled={!usage} value={directory} onChange={e=>{setDirectory(e.target.value);setChapter('all');setLimit(8);}}><option value="all">全部目录</option>{directories.map(path=><option key={path} value={path}>{path.replace(/^docs\//,'')}</option>)}</select></label><label className="field"><span>所属文章</span><select aria-label="图片所属文章" disabled={!usage} value={chapter} onChange={e=>{setChapter(e.target.value);if(e.target.value==='unreferenced')setDirectory('all');setLimit(8);}}><option value="all">全部文章及未引用资源</option><option value="unreferenced">未被文章引用</option>{usage?.chapters.filter(c=>directory==='all'||c.file.startsWith(directory)).map(c=><option key={c.id} value={c.id}>{c.title}{c.included?'':'（未纳入交付）'}</option>)}</select></label></div>
        <label className="search"><Search size={16}/><input aria-label="搜索图片" value={query} onChange={e=>{setQuery(e.target.value);setLimit(8);}} placeholder="按图片文件名或文章名称搜索"/></label>
        {!!currentId&&<Button disabled={!usage||!chapters.has(currentId)} onClick={()=>{setDirectory('all');setChapter(currentId);setQuery('');setLimit(8);}}>只看当前文章</Button>}
        {!usage&&!usageError&&<p role="status">正在读取文章图片引用…</p>}<ErrorBox error={usageError}/>{usageError&&<Button onClick={()=>setReload(n=>n+1)}>重试文章筛选</Button>}
        {usage&&<p className="muted">共 {filtered.length} 张资源。引用关系来自已保存文章；动态图片表达式可能无法识别。</p>}
        {!onSelect&&<ImageCleanup api={api} project={project} version={version} disabled={disabled} apply={onCleanup}/>}{!filtered.length ? <Empty title="没有匹配的图片">请尝试其他文章、目录或搜索条件。</Empty> : <div className="image-grid">{filtered.slice(0, limit).map(asset => <article className="image-card" key={asset.id}><div className="image-pair">{!asset.is_project_asset && <div><small>标准截图</small><Thumbnail api={api} project={project} asset={asset} standard onOpen={()=>setPreview({asset,standard:true})}/></div>}<div><small>{asset.is_project_asset ? '项目上传图片' : asset.override_id ? '项目替换图' : '沿用标准'}</small><Thumbnail api={api} project={project} asset={asset} onOpen={()=>setPreview({asset,standard:false})}/></div></div><p title={asset.resource}>{asset.resource}</p>{usage&&<div className="image-article-refs"><small>引用文章：</small>{(usage.by_resource[asset.resource]||[]).length?(usage.by_resource[asset.resource]||[]).map(id=><button type="button" key={id} onClick={()=>{setDirectory('all');setChapter(id);setLimit(8);}}>{chapters.get(id)?.title}{chapters.get(id)?.included?'':'（未纳入交付）'}</button>):<small>未被文章引用</small>}</div>}<div className="image-actions">{onSelect&&<Button disabled={disabled} kind="primary" onClick={()=>void onSelect(asset)}>插入这张图片</Button>}{!onSelect&&<label className={`button ${disabled ? 'disabled' : ''}`}><ImagePlus size={15}/>选择替换图片<input aria-label={`替换 ${asset.resource}`} type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={disabled} onChange={e => { const file = e.target.files?.[0]; if (file)
        void onReplace(asset, file); e.target.value = ''; }}/></label>}{!onSelect && asset.override_id && !asset.is_project_asset && <Button disabled={disabled} onClick={() => void onRestore(asset)}><RotateCcw size={14}/>恢复标准</Button>}</div></article>)}</div>}{filtered.length > limit && <Button onClick={() => setLimit(v => v + 8)}>继续加载（还有 {filtered.length - limit} 张）</Button>} {preview&&<ImagePreview catalog={assets} api={api} project={project} asset={preview.asset} standard={preview.standard} onClose={()=>setPreview(null)}/>}</div>;
}
