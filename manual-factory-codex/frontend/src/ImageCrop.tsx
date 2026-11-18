import {useRef,useState} from 'react';
import {Button,ErrorBox} from './ui';

export default function ImageCrop({url,onSave,onCancel}:{url:string;onSave:(file:File)=>Promise<void>;onCancel:()=>void}){
    const image=useRef<HTMLImageElement>(null),start=useRef<{x:number;y:number}|null>(null);
    const [size,setSize]=useState({width:0,height:0}),[rect,setRect]=useState({x:0,y:0,width:0,height:0});
    const [busy,setBusy]=useState(false),[error,setError]=useState('');
    async function save(){
        if(busy||!image.current||!rect.width||!rect.height)return;
        setBusy(true);setError('');
        try{
            const canvas=document.createElement('canvas');canvas.width=rect.width;canvas.height=rect.height;
            const context=canvas.getContext('2d');if(!context)throw Error('当前浏览器无法裁切图片。');
            context.drawImage(image.current,rect.x,rect.y,rect.width,rect.height,0,0,rect.width,rect.height);
            const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('无法生成裁切图片。')),'image/png'));
            if(blob.size>10*1024*1024)throw Error('裁切结果超过 10 MiB，请缩小裁切范围。');
            await onSave(new File([blob],'cropped.png',{type:'image/png'}));
        }catch(e){setError((e as Error).message);}finally{setBusy(false);}
    }
    function point(e:React.PointerEvent<HTMLDivElement>){const bounds=e.currentTarget.getBoundingClientRect();return {x:Math.max(0,Math.min(size.width,Math.round((e.clientX-bounds.left)*size.width/bounds.width))),y:Math.max(0,Math.min(size.height,Math.round((e.clientY-bounds.top)*size.height/bounds.height)))};}
    return <div className="image-crop-panel" aria-busy={busy}>
        <p>拖动框选需要保留的部分。保存后仅替换当前文章中这一次插图，原图和其他引用保留。动图裁切后保存为静态 PNG。</p>
        <div className="image-crop-stage" data-testid="image-crop-stage" onPointerDown={e=>{if(busy||!size.width)return;e.preventDefault();start.current=point(e);e.currentTarget.setPointerCapture(e.pointerId);setRect({...start.current,width:0,height:0});}}
            onPointerMove={e=>{if(!start.current||busy)return;const p=point(e),s=start.current;setRect({x:Math.min(s.x,p.x),y:Math.min(s.y,p.y),width:Math.abs(p.x-s.x),height:Math.abs(p.y-s.y)});}}
            onPointerUp={()=>{start.current=null;}} onPointerCancel={()=>{start.current=null;}}>
            <img ref={image} src={url} alt="待裁切原图" draggable={false} onLoad={e=>{const width=e.currentTarget.naturalWidth,height=e.currentTarget.naturalHeight;setSize({width,height});setRect({x:0,y:0,width,height});}}/>
            {size.width>0&&<div className="image-crop-selection" style={{left:rect.x/size.width*100+'%',top:rect.y/size.height*100+'%',width:rect.width/size.width*100+'%',height:rect.height/size.height*100+'%'}}/>}
        </div>
        <div className="image-zoom-toolbar"><span>裁切尺寸：{rect.width} × {rect.height} 像素</span><Button disabled={busy} onClick={()=>setRect({x:0,y:0,...size})}>重置选区</Button><Button disabled={busy} onClick={onCancel}>取消裁切</Button><Button disabled={busy||!rect.width||!rect.height} onClick={()=>void save()}>{busy?'正在保存裁切图片…':'保存裁切并替换'}</Button></div><ErrorBox error={error}/>
    </div>;
}
