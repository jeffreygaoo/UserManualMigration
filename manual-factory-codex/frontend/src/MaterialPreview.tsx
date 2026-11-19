import {useEffect,useRef,useState} from 'react';
import {Api,ApiError} from './api';
import {Button,Busy,ErrorBox,Field,Modal} from './ui';
import {bytes,imageUrl,note,states,type MaterialDetail,type ParseReport} from './materials';

function Picture({version,image,caption,onZoom}:{version:string;image:string;caption?:string;onZoom:()=>void}){
 const [failed,setFailed]=useState(false),[loaded,setLoaded]=useState(false),[retry,setRetry]=useState(0);
 return <figure className="material-picture">{!loaded&&!failed&&<small>正在读取图片…</small>}{failed?<><p>图片读取失败。</p><Button onClick={()=>{setFailed(false);setLoaded(false);setRetry(n=>n+1);}}>重试图片</Button></>:<button type="button" aria-label="放大素材图片" onClick={onZoom}><img loading="lazy" src={imageUrl(version,image)+`?retry=${retry}`} alt={caption||'素材插图'} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/></button>}{caption&&<figcaption>{caption}</figcaption>}</figure>;
}

function OriginalImage({version,image,caption}:{version:string;image:string;caption:string}){
 const [loaded,setLoaded]=useState(false),[failed,setFailed]=useState(false),[retry,setRetry]=useState(0);
 return <>{!loaded&&!failed&&<><Busy text="正在读取原图…"/><img className="material-full-image" src={imageUrl(version,image)} alt="原图加载前的预览"/></>}{failed?<><p role="alert">原图读取失败，请重试。</p><Button onClick={()=>{setFailed(false);setLoaded(false);setRetry(n=>n+1);}}>重试原图</Button></>:<img style={{display:loaded?'block':'none'}} className="material-full-image" src={imageUrl(version,image,true)+`&retry=${retry}`} alt={caption||'素材图片原图'} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/>}</>;
}

export default function MaterialPreview({api,detail,onClose,onVersion,initialVersionId,parseJobId,initialPosition}:{api:Api;detail:MaterialDetail;onClose:()=>void;onVersion:()=>void;initialVersionId?:string;parseJobId?:string;initialPosition?:number}){
 const [vid,setVid]=useState(initialVersionId||detail.versions[0]?.id||''),[offset,setOffset]=useState(Math.floor((initialPosition||0)/100)*100),[report,setReport]=useState<ParseReport|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[refresh,setRefresh]=useState(0),[zoom,setZoom]=useState<{vid:string;id:string;caption:string}|null>(null),[target,setTarget]=useState<number|null>(initialPosition??null),[download,setDownload]=useState(false);
 const epoch=useRef(0),locked=useRef(false),version=detail.versions.find(v=>v.id===vid);
 useEffect(()=>{const current=++epoch.current;let live=true;setBusy(true);setError('');
  const load=()=>api.get<ParseReport>(`/materials/versions/${vid}/parse?offset=${offset}${vid===initialVersionId&&parseJobId?'&job_id='+parseJobId:''}`).then(data=>{if(live&&epoch.current===current)setReport(data);}).catch(e=>{if(live&&epoch.current===current){setError(e.message);if(e instanceof ApiError&&[403,404].includes(e.status))setReport(null);}}).finally(()=>{if(live&&epoch.current===current)setBusy(false);});
  void load();const interval=setInterval(()=>{if(document.visibilityState==='visible')void load();},4000);return()=>{live=false;clearInterval(interval);};
 },[api,vid,offset,refresh,initialVersionId,parseJobId]);
 useEffect(()=>{if(target!==null&&report?.blocks.some(b=>b.position===target))document.getElementById('material-block-'+target)?.scrollIntoView({block:'center',behavior:'smooth'});},[report,target]);
 async function retry(){if(locked.current)return;locked.current=true;try{await api.send('/materials/versions/'+vid+'/parse','POST',{});setNotice('已重新排队，旧解析快照仍保留。');setRefresh(n=>n+1);}catch(e){setError((e as Error).message);}finally{locked.current=false;}}
 async function original(){if(locked.current)return;locked.current=true;setDownload(true);setError('');try{await api.downloadFile('/materials/versions/'+vid+'/original',version?.filename||'素材',()=>{});setNotice('已交给浏览器下载，请查看下载列表。');}catch(e){setError((e as Error).message);}finally{locked.current=false;setDownload(false);}}
 function locate(position:number){setTarget(position);setOffset(Math.floor(position/100)*100);}
 const data=report&&report.filename===version?.filename&&report.offset===offset?report:null;
 return <Modal title={`素材预览：${detail.name}`} onClose={onClose}>
 <div className="material-preview-toolbar"><Field label="素材版本"><select value={vid} onChange={e=>{setVid(e.target.value);setOffset(0);setReport(null);setTarget(null);}}>{detail.versions.map(v=><option key={v.id} value={v.id}>版本{v.version} · {v.filename} · {bytes(v.bytes)}</option>)}</select></Field><Button disabled={download} onClick={()=>void original()}>{download?'正在下载…':'下载原件'}</Button>{detail.can_write&&initialPosition===undefined&&<Button onClick={onVersion}>上传新版本</Button>}</div>
 {parseJobId&&<p className="muted">当前查看项目固定的解析快照。切换文件版本仅用于核对，不会修改项目关联。</p>}<ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}{busy&&!data&&<Busy text="正在读取解析内容…"/>}
 {data&&<><div className="material-status"><b>{states[data.state]||data.state}</b><span>共{data.block_count}个内容块，原件独立保留。</span>{detail.can_write&&!['queued','running'].includes(data.state)&&<Button onClick={()=>void retry()}>重新解析</Button>}</div>
 {['queued','running'].includes(data.state)&&<Busy text={data.state==='queued'?'正在等待后台解析…':'后台正在解析，页面将自动更新…'}/>}
 {data.error_code&&<p role="alert">{note(data.error_code)}</p>}
 {!!data.diagnostics.length&&<details className="material-diagnostics" open><summary>解析提示（{data.diagnostics.length}）</summary>{data.diagnostics.map(code=><p key={code}>{note(code)} {(data.diagnostic_locations||[]).filter(d=>d.code===code&&d.position!==null).slice(0,5).map((d,i)=><Button key={i} onClick={()=>locate(d.position!)}>查看相关位置{i+1}</Button>)}</p>)}</details>}
 <div className="material-preview-grid"><aside><h3>内容导航</h3>{data.outline?.length?data.outline.map(h=><button key={h.id} style={{paddingLeft:8+Math.min(h.level,6)*8}} onClick={()=>locate(h.position)}>{h.title}</button>):<p className="muted">没有识别到标题，可直接查看正文。</p>}{(data.outline?.length||0)>=1000&&<small>标题较多，导航展示前1000项。</small>}</aside>
 <section className="material-parsed-content">{data.blocks.map((block,blockIndex)=><article id={'material-block-'+block.position} key={block.id} className={target===block.position?'material-block focused':'material-block'}>
 <small className="material-locator">{block.locator.line?`第${block.locator.line}行`:typeof block.locator.body_index==='number'?`原文内容位置${block.locator.body_index+1}`:`内容块${block.position+1}`}</small>
 {block.kind==='heading'?<h3>{block.content.text}</h3>:block.kind==='table'?<><div className="material-table-scroll"><table className="data-table"><tbody>{block.content.rows?.slice(0,100).map((row,i)=><tr key={i}>{row.slice(0,20).map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>{((block.content.rows?.length||0)>100||block.content.rows?.some(r=>r.length>20))&&<small>大表格仅预览前100行、20列，完整内容见原件。</small>}</>:block.kind==='image'&&block.content.image_id?<Picture version={vid} image={block.content.image_id} caption={data.blocks[blockIndex+1]?.content.text===block.content.caption?undefined:block.content.caption} onZoom={()=>setZoom({vid,id:block.content.image_id!,caption:block.content.caption||''})}/>:<pre>{block.content.text}</pre>}
 {block.references?.map((reference,i)=><p key={i} className="muted">图片引用：{reference.reference} {reference.state==='resolved'&&reference.version_id&&reference.image_id?<Button onClick={()=>setZoom({vid:reference.version_id!,id:reference.image_id!,caption:reference.reference})}>查看引用图片</Button>:reference.state==='external_not_fetched'?'（外链未下载）':reference.state==='pending'?'（关联图片正在解析）':'（未找到可用图片）'}</p>)}
 </article>)}{!data.blocks.length&&!['queued','running'].includes(data.state)&&<p>没有可预览的内容，请查看解析提示或下载原件。</p>}</section></div>
 <div className="material-pagination"><Button disabled={!offset||busy} onClick={()=>{setOffset(n=>Math.max(0,n-100));setTarget(null);}}>上一页内容</Button><span>{data.block_count?`${offset+1}～${Math.min(offset+100,data.block_count)} / ${data.block_count}`:'0 / 0'}</span><Button disabled={offset+100>=data.block_count||busy} onClick={()=>{setOffset(n=>n+100);setTarget(null);}}>下一页内容</Button></div>
 </>}
 {zoom&&<Modal title="素材图片原图" onClose={()=>setZoom(null)}><p>{zoom.caption}</p><OriginalImage key={zoom.vid+zoom.id} version={zoom.vid} image={zoom.id} caption={zoom.caption}/></Modal>}
 </Modal>;
}
