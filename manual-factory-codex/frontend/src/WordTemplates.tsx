import FontPicker from './FontPicker';
import { useEffect, useRef, useState } from 'react';
import { Api } from './api';
import type { Project } from './types';
import { Badge, Button, Busy, ErrorBox, Field } from './ui';

type Style={font:string;latin_font:string;size:number;bold:boolean;color:string;space_after:number;line_spacing:number};
type Settings={page:{width:number;height:number;top:number;bottom:number;left:number;right:number};styles:Record<string,Style>};
type Template={id:string;name:string;family:string;version:number;builtin:boolean;active:boolean;settings:Settings;identity:{id:string;sha256:string;renderer_version:number};parent_id:string|null};
type Catalog={templates:Template[];default_id:string;can_manage:boolean};
const labels:Record<string,string>={Normal:'正文',Title:'封面标题',Subtitle:'封面项目名称',Caption:'图片说明','Factory Table':'表格正文','Factory Code':'代码块','Factory Metadata':'版本与交付信息'};
const styleLabel=(name:string)=>labels[name]||name.replace('Heading ','标题 ');
export default function WordTemplates({api,project,apply}:{api:Api;project:Project;apply:(id:string)=>Promise<boolean>}){
    const uploadInput=useRef<HTMLInputElement>(null);
    const [catalog,setCatalog]=useState<Catalog|null>(null),[selected,setSelected]=useState(''),[settings,setSettings]=useState<Settings|null>(null),[name,setName]=useState(''),[styleName,setStyleName]=useState('Normal'),[upload,setUpload]=useState<File|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
    async function load(id?:string){const c=await api.get<Catalog>('/word-templates');setCatalog(c);choose(c.templates.find(t=>t.id===(id||project.config.word_template?.id||c.default_id))||c.templates[0]);}
    function choose(t:Template){setSelected(t.id);setSettings(structuredClone(t.settings));setName(t.builtin?'项目手册样式':t.name);setUpload(null);if(uploadInput.current)uploadInput.current.value='';setNotice('');}
    useEffect(()=>{void load().catch(e=>setError(e.message));},[api,project.id]);
    async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
    async function download(sample:boolean){await run(async()=>{const blob=await (await api.raw(`/word-templates/${selected}/${sample?'sample':'download'}`,sample?{method:'POST'}:{})).blob();const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=sample?'模板效果样例.docx':'Word样式参考.docx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});}
    async function save(e:React.FormEvent){e.preventDefault();await run(async()=>{let encoded:string|undefined;if(upload){if(upload.size>2*1024*1024)throw new Error('请选择不超过 2 MiB 的 DOCX 文件。');encoded=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(upload);});}const t=await api.send<Template>('/word-templates','POST',{name,parent_id:selected,settings:upload?null:settings,data_base64:encoded||null});await load(t.id);setNotice(`已保存为版本 ${t.version}，点击“用于当前项目”后生效。`);});}
    if(!catalog||!settings)return <><Busy text="正在读取 Word 模板…"/><ErrorBox error={error}/></>;
    const template=catalog.templates.find(t=>t.id===selected)!,currentId=project.config.word_template?.id||catalog.default_id,current=catalog.templates.find(t=>t.id===currentId);
    const retiredBuiltin=currentId.startsWith('manual-zh-')&&!current;
    const style=settings.styles[styleName],writable=project.can_write&&project.status!=='archived';
    function patchStyle(field:keyof Style,value:string|number|boolean){setSettings(s=>s?{...s,styles:{...s.styles,[styleName]:{...s.styles[styleName],[field]:value}}}:s);}
    return <div className="word-templates"><p>当前项目：<b>{retiredBuiltin?'历史内置模板':`${current?.name||currentId} · 版本 ${current?.version||'—'}`} </b>。切换只影响之后生成的交付，已有版本保持原样。</p>
        {retiredBuiltin&&<p className="notice">当前项目仍引用历史内置模板。可选择“内置中文手册 · 版本 1”并点击“用于当前项目”切换，已有交付保持原样。</p>}
        <Field label="模板版本"><select disabled={busy} value={selected} onChange={e=>choose(catalog.templates.find(t=>t.id===e.target.value)!)}>{catalog.templates.map(t=><option key={t.id} value={t.id}>{t.name} · 版本 {t.version}{t.builtin?'（内置）':''}{!t.active?'（已停用）':''}</option>)}</select></Field>
        <div className="template-actions"><Badge>{template.builtin?'内置模板':`自定义版本 ${template.version}`}</Badge><Button disabled={busy} onClick={()=>void download(false)}>下载样式参考</Button><Button disabled={busy} onClick={()=>void download(true)}>下载效果样例</Button><Button kind="primary" disabled={busy||!writable||!template.active||selected===currentId} onClick={()=>void run(async()=>{if(await apply(selected))setNotice('当前项目已切换模板，下一次 Word 导出将使用此版本。');else throw new Error('项目模板未更新，请查看工作台提示后重试。');})}>{selected===currentId?'当前项目正在使用':'用于当前项目'}</Button></div>
        {!template.active&&<p className="notice">此版本已停用，不可供项目新选用；原来使用它的项目和历史交付仍可继续导出。</p>}
        {catalog.can_manage?<form onSubmit={e=>void save(e)}><h3>制作新模板版本</h3><p className="muted">调整下面的页面与样式，或上传 DOCX 提取样式。保存将产生新版本，不覆盖当前版本。</p>
            <Field label="模板名称"><input required maxLength={200} value={name} disabled={busy} onChange={e=>setName(e.target.value)}/></Field>
            <Field label="上传 Word 样式参考" hint="仅支持不超过 2 MiB 的 .docx，导入页面尺寸和已有样式；不沿用上传文件的正文、封面内容、页眉页脚或宏。"><input ref={uploadInput} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={busy} onChange={e=>setUpload(e.target.files?.[0]||null)}/></Field>
            {upload?<p>将从“{upload.name}”提取样式。保存后可查看导入结果并下载效果样例。</p>:<><div className="template-page-grid">{Object.entries({width:'页面宽度',height:'页面高度',top:'上边距',bottom:'下边距',left:'左边距',right:'右边距'}).map(([key,label])=><Field label={label+'（厘米）'} key={key}><input type="number" step="0.01" min={['width','height'].includes(key)?18:.5} max={key==='width'?32:key==='height'?45:5} required disabled={busy} value={settings.page[key as keyof Settings['page']]} onChange={e=>setSettings({...settings,page:{...settings.page,[key]:e.target.valueAsNumber}})}/></Field>)}</div>
            <Field label="编辑样式"><select disabled={busy} value={styleName} onChange={e=>setStyleName(e.target.value)}>{Object.keys(settings.styles).map(n=><option key={n} value={n}>{styleLabel(n)}</option>)}</select></Field>
            <div className="template-page-grid"><FontPicker key={selected+styleName+'zh'} label="中文字体" chineseFont disabled={busy} value={style.font} onChange={value=>patchStyle('font',value)}/><FontPicker key={selected+styleName+'latin'} label="西文字体" disabled={busy} value={style.latin_font} onChange={value=>patchStyle('latin_font',value)}/><Field label="字号（磅）"><input type="number" min={8} max={36} step=".5" required disabled={busy} value={style.size} onChange={e=>patchStyle('size',e.target.valueAsNumber)}/></Field><Field label="文字颜色"><input type="color" disabled={busy} value={'#'+style.color} onChange={e=>patchStyle('color',e.target.value.slice(1))}/></Field><Field label="段后间距（磅）"><input type="number" step="0.1" min={0} max={36} required disabled={busy} value={style.space_after} onChange={e=>patchStyle('space_after',e.target.valueAsNumber)}/></Field><Field label="行距倍数"><input type="number" min={1} max={2.5} step=".05" required disabled={busy} value={style.line_spacing} onChange={e=>patchStyle('line_spacing',e.target.valueAsNumber)}/></Field></div>
            <label className="check-line"><input type="checkbox" checked={style.bold} disabled={busy} onChange={e=>patchStyle('bold',e.target.checked)}/>加粗</label><p className="muted">实际字体显示取决于打开 Word 的电脑是否已安装对应字体，请下载效果样例核对。</p></>}
            <div className="form-footer"><Button kind="primary" disabled={busy||!name.trim()}>保存为新版本</Button>{!template.builtin&&<Button type="button" disabled={busy} onClick={()=>void run(async()=>{await api.send(`/word-templates/${selected}/availability`,'PUT',{active:!template.active});await load(selected);setNotice(template.active?'模板已停用，历史版本仍保留。':'模板已重新启用。');})}>{template.active?'停用此版本':'重新启用此版本'}</Button>}</div>
        </form>:<p className="muted">可选择已发布的模板用于项目，模板新增与样式维护由管理员完成。</p>}
        {busy&&<Busy text="正在处理模板…"/>}<ErrorBox error={error}/>{notice&&<p role="status">{notice}</p>}
    </div>;
}
