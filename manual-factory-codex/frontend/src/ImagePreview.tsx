import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Api } from './api';
import type { ImageAsset } from './types';
import ImageCrop from './ImageCrop';
import { Button, ErrorBox } from './ui';

export default function ImagePreview({api,project,asset:sourceAsset,standard,onClose,catalog=[],onCrop}:{api:Api;project:string;asset:ImageAsset;standard:boolean;onClose:()=>void;catalog?:ImageAsset[];onCrop?:(file:File)=>Promise<void>}){
    const [cropping,setCropping]=useState(false),[saving,setSaving]=useState(false);
    const [showCandidate,setShowCandidate]=useState(false);
    const candidate=catalog.find(a=>a.id===sourceAsset.original_candidate_id),asset=showCandidate&&candidate?candidate:sourceAsset;
    useEffect(()=>setShowCandidate(false),[sourceAsset.id]);
    const [url,setUrl]=useState(''),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[size,setSize]=useState({width:0,height:0}),[zoom,setZoom]=useState<number|null>(null),[viewport,setViewport]=useState({width:innerWidth,height:innerHeight});
    const [pending,setPending]=useState(true);
    const close=useRef<HTMLButtonElement>(null),finalImage=useRef('');
    useEffect(()=>{
        const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
        document.body.style.overflow='hidden';close.current?.focus();
        const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!saving){e.preventDefault();e.stopPropagation();onClose();}};
        const resize=()=>setViewport({width:innerWidth,height:innerHeight});
        addEventListener('keydown',key,true);addEventListener('resize',resize);
        return()=>{removeEventListener('keydown',key,true);removeEventListener('resize',resize);document.body.style.overflow=overflow;previous?.focus();};
    },[onClose,saving]);
    useEffect(()=>{
        let valid=true;const urls:string[]=[];setUrl('');setError('');setSize({width:0,height:0});setPending(true);finalImage.current='';
        const original=standard&&!!asset.override_id,checksum=original?asset.standard_checksum||'':asset.checksum;
        const show=(blob:Blob,complete=false)=>{const object=URL.createObjectURL(blob);if(valid){if(complete)finalImage.current=object;urls.push(object);setUrl(object);}else URL.revokeObjectURL(object);};
        const cached=api.cachedImage(project,asset.id,original,checksum);if(cached)show(cached);
        api.image(project,asset.id,original,checksum,attempt>0,true,false,true).then(blob=>show(blob,true)).catch(e=>{if(valid){setPending(false);setError((e as Error).message);}});
        return()=>{valid=false;urls.forEach(url=>URL.revokeObjectURL(url));};
    },[api,project,asset.id,asset.checksum,asset.standard_checksum,asset.override_id,standard,attempt]);
    const fit=size.width?Math.max(.01,Math.min(1,(viewport.width-56)/size.width,(viewport.height-220)/size.height)):1,scale=zoom??fit;
    return createPortal(<section className="image-lightbox" role="dialog" aria-modal="true" aria-label="图片放大预览">
        <header><div><h2>{standard?'标准图片':'项目图片'}</h2><p>{asset.resource}</p></div><button ref={close} aria-label="关闭图片预览" disabled={saving} onClick={onClose}>关闭 ×</button></header>
        {!cropping&&candidate&&<div className="image-candidate"><Button onClick={()=>{setShowCandidate(v=>!v);setZoom(null);}}>{showCandidate?'返回引用图片':'查看同名原图候选'}</Button><span>同名资源不一定更清晰，请核对；不会自动改写文章。</span></div>}{!cropping&&<div className="image-zoom-toolbar"><Button disabled={!size.width||pending} onClick={()=>setZoom(Math.max(.01,scale/1.25))}>缩小</Button><span aria-live="polite">{Math.round(scale*100)}%</span><Button disabled={!size.width||pending} onClick={()=>setZoom(Math.min(4,scale*1.25))}>放大</Button><Button onClick={()=>setZoom(null)}>适应窗口</Button><Button disabled={!size.width||pending} onClick={()=>setZoom(1)}>原始尺寸</Button>{!!size.width&&!pending&&<span>{size.width} × {size.height} 像素</span>}{onCrop&&!showCandidate&&<Button disabled={pending||!size.width||!!error} onClick={()=>setCropping(true)}>裁切图片</Button>}</div>}
        {pending&&url&&<p role="status">正在加载原尺寸图片，先显示已加载的预览…</p>}
        {cropping&&onCrop?<ImageCrop url={url} onCancel={()=>setCropping(false)} onSave={async file=>{setSaving(true);try{await onCrop(file);}finally{setSaving(false);}}}/>:<div className="image-full-viewport">{error?<div><ErrorBox error={error}/><Button onClick={()=>setAttempt(n=>n+1)}>重试大图</Button></div>:!url?<p role="status">正在加载完整图片…</p>:<img alt={standard?'标准图片大图':'项目图片大图'} src={url} style={{width:size.width?size.width*scale:undefined,height:size.height?size.height*scale:undefined,visibility:size.width?'visible':'hidden'}} onLoad={e=>{setSize({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight});if(e.currentTarget.src===finalImage.current)setPending(false);}} onError={()=>setError('图片显示失败，请重试。')}/>}</div>}
    </section>,document.body);
}
