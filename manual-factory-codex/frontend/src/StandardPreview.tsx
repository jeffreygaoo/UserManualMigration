import {useEffect,useState} from 'react';
import {Api} from './api';
import {resourceFor,safeHtml} from './content';
import type {ImageAsset} from './types';

export default function StandardPreview({api,projectId,text,file,baseUrl,catalog}:{api:Api;projectId:string;text:string;file:string;baseUrl:string;catalog:ImageAsset[]}){
  const [images,setImages]=useState<Record<string,string>>({});
  useEffect(()=>{
    let valid=true;const urls:string[]=[];setImages({});
    const resources=new Set([...text.matchAll(/!\[[^\]]*\]\(<?([^\s)>]+)|<img\b[^>]*src=["']([^"']+)/g)].map(m=>resourceFor(file,m[1]||m[2],baseUrl)));
    Promise.allSettled(catalog.filter(a=>!a.is_project_asset&&resources.has(a.resource)).map(async asset=>{
      const blob=await api.image(projectId,asset.id,true,asset.standard_checksum || ''),url=URL.createObjectURL(blob);urls.push(url);
      if(!valid){URL.revokeObjectURL(url);return null;}return [asset.resource,url] as const;
    })).then(rows=>{if(valid)setImages(Object.fromEntries(rows.flatMap(r=>r.status==='fulfilled'&&r.value!==null?[r.value]:[])));}).catch(()=>{});
    return()=>{valid=false;urls.forEach(URL.revokeObjectURL);};
  },[api,projectId,text,file,baseUrl,catalog]);
  return <div className="preview-document" dangerouslySetInnerHTML={{__html:safeHtml(text,file,images,baseUrl)}}/>;
}
