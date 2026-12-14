import {treeFromMove,type NavigationResult} from './navigationResult';
import NavigationTree from './NavigationTree';
import ManageNavigation from './ManageNavigation';
import MoveArticle from './MoveArticle';
import ArticleTitleDialog from './ArticleTitleDialog';
import ExternalLinks, {type LinkHit} from './ExternalLinks';
import PlatformSettings from './PlatformSettings';
import ArticleSearch from './ArticleSearch';
import ImagePreview from './ImagePreview';
import ProjectTemplatePicker from './ProjectTemplatePicker';
import AIWriting, { type AIStatus, type AIResult } from './AIWriting';
import ScopeTree from './ScopeTree';
import BatchReplace from './BatchReplace';
import { useCallback, useEffect, useRef, useState } from 'react';
import ChapterComparison from './ChapterComparison';
import ChangeSummary from './ChangeSummary';
import { ArrowLeft, ArrowDown, ArrowUp, Check, ChevronRight, Code, Copy, Eye, FileText, Image as ImageIcon, Layers, Link2, ListTree, Plus, Replace, RotateCcw, Save, Search, Settings2, SlidersHorizontal, Sparkles, Trash2, Download, GripVertical, Wrench } from 'lucide-react';
import { Api, ApiError } from './api';
import { isComplex, labelModule, resourceFor, safeHtml, splitContent, stateNames } from './content';
import type { Chapter, DocumentData, ImageAsset, Manifest, NavigationNode, Operation, Project, Tree, UploadedImage } from './types';
import { Badge, Button, Busy, DropdownMenu, Empty, ErrorBox, Field, Modal, useDialog } from './ui';
import RichEditor from './RichEditor';
import StandardPreview from './StandardPreview';
import Images from './Images';
import Exports from './Exports';
import {newDocumentId} from './identifiers';
import { useArticleSave } from './useArticleSave';
import { SaveStatusTop, SaveFailureBanner, SaveConflictPanel, formatSaveTime } from './SaveStatus';
import HelpButton from './help/HelpButton';
import { applyMdxComponentEdit, insertMdxSnippet, scanMdxComponents, type MdxComponentMatch, type MdxSnippetKind } from './mdxEdit';
import MdxComponentModal from './MdxComponentModal';
export default function Editor({ api, projectId, initialDocId, onDocChange, onBack, onManageTemplates, onManageAI, onHelp, embedded = false }: {
    api: Api;
    projectId: string;
    initialDocId?: string;
    onDocChange?: (docId: string) => void;
    onBack: () => void;
    onManageTemplates: () => void;
    onManageAI: () => void;
    onHelp?: (articleId?: string) => void;
    embedded?: boolean;
}) {
    const dialogs = useDialog();
    const initialDocIdRef = useRef(initialDocId);
    initialDocIdRef.current = initialDocId;
    const onDocChangeRef = useRef(onDocChange);
    onDocChangeRef.current = onDocChange;
    const [project, setProject] = useState<Project | null>(null), [tree, setTree] = useState<Tree | null>(null), [manifest, setManifest] = useState<Pick<Manifest,'id'|'base_url'|'package'> | null>(null), [catalog, setCatalog] = useState<ImageAsset[]>([]);
    const [selected, setSelected] = useState<Chapter | null>(null), [data, setData] = useState<DocumentData | null>(null), [raw, setRaw] = useState(''), [loading, setLoading] = useState(true), [docLoading, setDocLoading] = useState(false), [error, setError] = useState('');
    const [status, setStatus] = useState('已保存'), [pending, setPending] = useState(false), [mode, setMode] = useState('edit'), [sourceEnabled, setSourceEnabled] = useState(false), [editFormat,setEditFormat] = useState<'visual'|'source'>('visual'), [query, setQuery] = useState(''), [filter, setFilter] = useState('all');
    const [returnLink,setReturnLink]=useState<LinkHit|null>(null);
    const [dialog, setDialog] = useState(''), [excluded, setExcluded] = useState<string[]>([]), [newTitle, setNewTitle] = useState(''), [newModule, setNewModule] = useState(''), [newParent,setNewParent]=useState(''), [images, setImages] = useState<Record<string, string>>({}), [navBusy,setNavBusy]=useState(false);
    const [publishName, setPublishName] = useState(''), [publishAcceptRisks, setPublishAcceptRisks] = useState(false), [publishNeedConfirm, setPublishNeedConfirm] = useState(false), [publishBusy, setPublishBusy] = useState(false), [publishError, setPublishError] = useState(''), [publishResult, setPublishResult] = useState<{ baseline_id: string; display_name: string; documents: number } | null>(null);
    const projectRef = useRef<Project | null>(null), rawRef = useRef(''), selectedRef = useRef<Chapter | null>(null), alive = useRef(true), mutation = useRef(false), loadEpoch = useRef(0), cache = useRef<Record<string, {
        checksum: string;
        url: string;
    }>>({});
    const articleBodyRef=useRef<HTMLDivElement>(null);
    const sourceTextareaRef=useRef<HTMLTextAreaElement>(null);
    const [splitPreview,setSplitPreview]=useState(true);
    const [editingMdx,setEditingMdx]=useState<MdxComponentMatch|null>(null);
    const [highQuality,setHighQuality]=useState(false),[bodyImage,setBodyImage]=useState<{asset:ImageAsset;standard:boolean;replace?:(url:string)=>void}|null>(null);
    const [collapsedModules,setCollapsedModules]=useState<Set<string>>(()=>new Set());
    const selectedModule=tree?.modules.find(m=>m.documents.some(c=>c.id===selected?.id))?.name;
    useEffect(()=>{if(selectedModule!==undefined)setCollapsedModules(previous=>{if(!previous.has(selectedModule))return previous;const next=new Set(previous);next.delete(selectedModule);return next;});},[selected?.id,selectedModule]);
    function toggleModule(name:string){setCollapsedModules(previous=>{const next=new Set(previous);if(next.has(name))next.delete(name);else next.add(name);return next;});}
    function searchChapters(value:string){setQuery(value);if(value.trim())setCollapsedModules(previous=>{const next=new Set(previous);tree?.modules.forEach(m=>{if(m.documents.some(c=>c.title.toLowerCase().includes(value.toLowerCase())))next.delete(m.name);});return next;});}
    const [aiStatus,setAIStatus]=useState<AIStatus|null>(null);
    useEffect(()=>{let live=true;api.get<AIStatus>('/ai/config').then(s=>{if(live)setAIStatus(s);}).catch(()=>{});return()=>{live=false;};},[api]);
    const picker=useRef<((image:UploadedImage|null)=>void)|null>(null);
    const cancelPicker=()=>{picker.current?.(null);picker.current=null;};
    const pickExistingImage=async():Promise<UploadedImage|null>=>{if(!await flush())return null;return new Promise(resolve=>{picker.current=resolve;setDialog('images');});};
    const selectExistingImage=async(asset:ImageAsset)=>{
        try{const result=await api.send<UploadedImage>(`/projects/${projectId}/assets/reference`,'POST',{expected_revision:projectRef.current!.edit_version,doc_id:selectedRef.current!.id,image_id:asset.id});const resolve=picker.current;picker.current=null;setDialog('');resolve?.(result);}catch(e){setError((e as Error).message);cancelPicker();setDialog('');}
    };
    const openBodyImage=(resource:string,standard=false,replace?:(url:string)=>void)=>{const asset=catalog.find(a=>a.resource===resource);if(asset)setBodyImage({asset,standard,replace});else setError('当前项目中找不到这张图片。');};
    const applyProject = (p: Project) => { projectRef.current = p; setProject(p); };
    const writable = !!project?.can_write && project.status !== 'archived';
    const [compare, setCompare] = useState<{ local: string; server: string } | null>(null);
    // Unified save controller: one state machine for autosave, manual save and navigation flushes.
    const saveCtl = useArticleSave({
        api, projectId,
        getRevision: () => projectRef.current?.edit_version ?? 0,
        getWritable: () => !!projectRef.current?.can_write && projectRef.current.status !== 'archived',
        onProjectSaved: applyProject,
        afterSave: afterSaveRefresh,
    });
    const save = saveCtl.save, flush = saveCtl.flush, dirty = saveCtl.dirty;
    useEffect(() => {
        alive.current=true;let valid=true;
        const metadata=api.get<Project>(`/projects/${projectId}`).then(async p=>{
            if(!valid)return;applyProject(p);
            const m=await api.get<Pick<Manifest,'id'|'base_url'|'package'>>(`/baselines/${p.baseline_id}/summary`);
            if(valid)setManifest(m);
        });
        void api.get<ImageAsset[]>(`/projects/${projectId}/assets/catalog`).then(a=>{if(valid)setCatalog(a);}).catch(e=>{if(valid)setError(e.message);});
        const directory=api.get<Tree>(`/projects/${projectId}/tree`).then(t=>{if(valid)setTree(t);return t;});
        void Promise.all([metadata,directory]).then(async ([,t])=>{
            if(!valid)return;setLoading(false);
            const docs=t.modules.flatMap(m=>m.documents);
            const preferred=initialDocIdRef.current?docs.find(d=>d.id===initialDocIdRef.current):undefined;
            const first=preferred||docs.find(d=>d.state!=='removed');
            if(first)await loadChapter(first);
        }).catch(e=>{if(valid)setError(e.message);}).finally(()=>{if(valid)setLoading(false);});
        return()=>{valid=false;alive.current=false;picker.current?.(null);picker.current=null;Object.values(cache.current).forEach(v=>URL.revokeObjectURL(v.url));};
    },[api,projectId]);
    useEffect(() => {
        if (loading || !tree || !initialDocId) return;
        if (selectedRef.current?.id === initialDocId) return;
        const target = tree.modules.flatMap(m => m.documents).find(d => d.id === initialDocId);
        if (target) {
            void loadChapter(target);
        }
    }, [initialDocId, tree, loading]);
    async function afterSaveRefresh(docId: string) {
        const [t, d] = await Promise.all([api.get<Tree>(`/projects/${projectId}/tree`), api.get<DocumentData>(`/projects/${projectId}/docs/${docId}`)]);
        if (!alive.current)
            return;
        setTree(t);
        setData(d);
        const chapter = t.modules.flatMap(m => m.documents).find(x => x.id === docId);
        if (chapter) {
            selectedRef.current = chapter;
            setSelected(chapter);
        }
    }
    async function loadChapter(chapter: Chapter) {
        const epoch = ++loadEpoch.current;
        saveCtl.beginLoad(chapter.id);
        setDocLoading(true);
        setError('');
        try {
            const d = await api.get<DocumentData>(`/projects/${projectId}/docs/${chapter.id}`);
            if (epoch !== loadEpoch.current || !alive.current)
                return;
            selectedRef.current = chapter;
            setSelected(chapter);
            onDocChangeRef.current?.(chapter.id);
            setData(d);
            const text = d.draft_content ?? d.final_content ?? '';
            rawRef.current = text;
            setRaw(text);
            saveCtl.loaded(chapter.id, text, d.last_saved_at ?? null);
            setSourceEnabled(false);setEditFormat('visual');
            setStatus('');
        }
        catch (e) {
            setError((e as Error).message);
        }
        finally {
            if (epoch === loadEpoch.current)
                setDocLoading(false);
        }
    }
    const changeRaw = (value: string) => { rawRef.current = value; setRaw(value); saveCtl.setLocal(value); };
    useEffect(() => {
        if (!selected || !manifest)
            return;
        let valid = true;
        const urls = [...raw.matchAll(/!\[[^\]]*\]\(<?([^\s)>]+)|<img\b[^>]*src=["']([^"']+)/g)].map(m => m[1] || m[2]);
        const resources = new Set(urls.map(u => resourceFor(selected.file, u, manifest.base_url)));
        let changed = false;
        Promise.allSettled(catalog.filter(a => resources.has(a.resource)).map(async (asset) => { const old = cache.current[asset.resource]; if (old?.checksum === asset.checksum+(highQuality?':full':':preview'))
            return; const blob = await api.image(projectId, asset.id, false, asset.checksum, false, highQuality); const url = URL.createObjectURL(blob); if (!valid) {
            URL.revokeObjectURL(url);
            return;
        } if (old)
            URL.revokeObjectURL(old.url); cache.current[asset.resource] = { checksum: asset.checksum+(highQuality?':full':':preview'), url }; changed = true; })).then(() => { if (valid && changed)
            setImages(Object.fromEntries(Object.entries(cache.current).map(([k, v]) => [k, v.url]))); }).catch(() => { });
        return () => { valid = false; };
    }, [api, projectId, selected?.id, catalog, manifest, highQuality, raw.includes('![') ? raw : !!raw]);
    // Navigation flush: on failure the user may explicitly abandon unsaved edits (with confirmation).
    async function guardedFlush(): Promise<boolean> {
        if (await flush())
            return true;
        return dialogs.confirm({
            title: '放弃未保存修改',
            message: '保存失败或存在冲突，修改仍保留在本页。选择“确定”将放弃这些修改并继续，选择“取消”留在当前页面。',
            tone: 'danger',
        });
    }
    async function choose(c: Chapter) { if (mutation.current || c.id === selectedRef.current?.id)
        return; if (!await guardedFlush())
        return; await loadChapter(c); }
    async function locateExternalLink(hit:LinkHit) {
        if(!await guardedFlush())return;
        const chapter=all.find(c=>c.id===hit.doc_id);if(!chapter)return;
        setReturnLink(hit);setDialog('');await loadChapter(chapter);setMode('edit');setEditFormat('source');
        requestAnimationFrame(()=>requestAnimationFrame(()=>{const area=articleBodyRef.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="章节源码"]');if(!area)return;const start=Array.from(area.value).slice(0,hit.offset).join('').length,end=Array.from(area.value).slice(0,hit.end_offset).join('').length;area.focus();area.setSelectionRange(start,end);area.scrollTop=Math.max(0,(area.value.slice(0,start).split('\n').length-4)*(parseFloat(getComputedStyle(area).lineHeight)||20));}));
    }
    async function returnToExternalLinks() {
        if(mutation.current)return;setPending(true);setError('');
        try {if(!await flush())return;await refresh();setDialog('external-links');}
        catch(e){setError((e as Error).message);}finally{setPending(false);}
    }
    async function refresh() { const [p, t, a] = await Promise.all([api.get<Project>(`/projects/${projectId}`), api.get<Tree>(`/projects/${projectId}/tree`), api.get<ImageAsset[]>(`/projects/${projectId}/assets/catalog`)]); applyProject(p); setTree(t); setCatalog(a); return t; }
    async function mutate(operation: (version: number) => Promise<unknown>, reloadDoc = false, chapterStatus = false) {
        if (mutation.current)
            return false;
        mutation.current = true;
        setPending(true);
        setError('');
        try {
            if (!await flush())
                return false;
            if(chapterStatus)setStatus('正在提交章节操作…');
            const updated=await operation(projectRef.current!.edit_version);
            let t:Tree;
            if(chapterStatus){
                setStatus('正在更新目录…');
                t=await api.get<Tree>(`/projects/${projectId}/tree`);
                if(t.edit_version===(updated as Project).edit_version){applyProject(updated as Project);setTree(t);}
                else t=await refresh();
            }else t=await refresh();
            if (reloadDoc && selectedRef.current) {
                const c = t.modules.flatMap(m => m.documents).find(c => c.id === selectedRef.current!.id);
                if (c){
                    if(chapterStatus&&c.state==='removed'){
                        ++loadEpoch.current;setDocLoading(false);selectedRef.current=c;setSelected(c);setData(d=>d?{...d,removed:true,final_content:null,edit_version:t.edit_version}:d);
                    }else{if(chapterStatus)setStatus('正在读取章节…');await loadChapter(c);}
                }
            }
            if(chapterStatus)setStatus('已保存 · 章节操作完成');
            return true;
        }
        catch (e) {
            if(chapterStatus)setStatus('章节操作未完成');
            setError((e as Error).message);
            return false;
        }
        finally {
            mutation.current = false;
            setPending(false);
        }
    }
    const ops = (operations: Operation[], reloadDoc = false) => mutate(version => api.send(`/projects/${projectId}/ops`, 'POST', { expected_revision: version, operations }), reloadDoc, operations.length>0&&operations.every(op=>op.op==='REMOVE'||op.op==='RESTORE'));
    function subtreeCount(){const node=tree?.navigation?.find(n=>n.doc_id===selected?.id);if(!node)return 1;const ids=new Set([node.id]);for(let i=0;i<9;i++)for(const n of tree!.navigation!)if(n.parent_id&&ids.has(n.parent_id))ids.add(n.id);return ids.size;}
    async function restore() {
        if(!selected)return;
        if(selected.state!=='removed'){
            if(!data?.baseline_content||!(await dialogs.confirm({title:'恢复标准内容',message:'恢复标准内容将替换当前文章的项目改写，目录位置保留。确认继续？',tone:'danger'})))return;
            await ops([{op:'RESTORE',doc_id:selected.id}],true);return;
        }
        if(!(await dialogs.confirm({title:'重新纳入交付范围',message:'重新纳入此章节及该次一同移出的下级章节？此前单独排除的文章仍保持排除。'})))return;
        await ops([{op:'RESTORE',doc_id:selected.id}],true);
    }
    async function remove() {if(!selected)return;const count=subtreeCount();if(!(await dialogs.confirm({title:'移出交付范围',message:`将此章节${count>1?'及其 '+(count-1)+' 个下级节点':''}移出交付范围？正文和图片保留。`,tone:'danger'})))return;await ops([{op:'REMOVE',doc_id:selected.id}],true);}
    async function refreshStructure(result?:NavigationResult){
        const [p,t]=await Promise.all([api.get<Project>(`/projects/${projectId}`),result&&tree?Promise.resolve(treeFromMove(tree,result)):api.get<Tree>(`/projects/${projectId}/tree`)]);
        // A concurrent writer may have advanced the project beyond the move reply.
        if(p.edit_version!==t.edit_version){await refreshStructure();return;}
        applyProject(p);setTree(t);
        const current=t.modules.flatMap(m=>m.documents).find(c=>c.id===selectedRef.current?.id);if(current){setSelected(current);selectedRef.current=current;}
    }
    // After a server-side title rename, adopt the new front matter locally so the next
    // autosave cannot resurrect the old title; keep the current mode, cursor and body edits.
    async function syncTitleContent(){
        const c=selectedRef.current;if(!c)return;
        const d=await api.get<DocumentData>(`/projects/${projectId}/docs/${c.id}`);
        if(!alive.current||selectedRef.current?.id!==c.id)return;
        const text=d.draft_content??d.final_content??'';
        rawRef.current=text;setRaw(text);saveCtl.loaded(c.id,text,d.last_saved_at??null);setData(d);
    }
    async function reorder(c: Chapter, delta: number) {
        if(tree?.navigation){const node=tree.navigation.find(n=>n.doc_id===c.id);if(!node)return;const siblings=tree.navigation.filter(n=>n.parent_id===node.parent_id&&n.state!=='removed');const index=siblings.findIndex(n=>n.id===node.id),target=siblings[index+delta];if(!target)return;
            if(mutation.current)return;mutation.current=true;setPending(true);try{if(!await flush())return;const moved=await api.send<NavigationResult>(`/projects/${projectId}/navigation/move`,'POST',{expected_revision:projectRef.current!.edit_version,node_id:node.id,target_parent_id:node.parent_id,placement:delta<0?'before':'after',anchor_id:target.id});await refreshStructure(moved);}catch(e){setError((e as Error).message);}finally{mutation.current=false;setPending(false);}return;
        }
        if (!tree)
        return; const siblings = tree.modules.find(m => m.documents.some(d => d.id === c.id))!.documents.filter(d => d.state !== 'removed'); const index = siblings.findIndex(d => d.id === c.id), target = index + delta; if (target < 0 || target >= siblings.length)
        return; [siblings[index], siblings[target]] = [siblings[target], siblings[index]]; await ops(siblings.map((d, i) => ({ op: 'REORDER', doc_id: d.id, position: i + 1 }))); }
    async function dropNode(payload: string, target: NavigationNode, placement: 'before' | 'after') {
        if (!tree?.navigation)
            return;
        const from = payload.startsWith('group:') ? tree.navigation.find(n => n.id === payload.slice(6)) : tree.navigation.find(n => n.doc_id === payload);
        if (!from || from.id === target.id)
            return;
        if (from.parent_id !== target.parent_id) { setError('跨父级拖动已取消：请打开“管理目录”，使用“移动到…”选择目标位置。'); return; }
        if (mutation.current)
            return; mutation.current = true; setPending(true);
        try { if (!await flush())
            return; const moved=await api.send<NavigationResult>(`/projects/${projectId}/navigation/move`, 'POST', { expected_revision: projectRef.current!.edit_version, node_id: from.id, target_parent_id: target.parent_id, placement, anchor_id: target.id }); await refreshStructure(moved); }
        catch (e) { setError((e as Error).message); } finally { mutation.current = false; setPending(false); }
    }
    async function drop(source: string, target: Chapter) {
        if(tree?.navigation){const from=tree.navigation.find(n=>n.doc_id===source),to=tree.navigation.find(n=>n.doc_id===target.id);if(!from||!to||from.id===to.id)return;if(from.parent_id!==to.parent_id){setError('跨目录移动请使用“移动到…”选择目标。');return;}
            if(mutation.current)return;mutation.current=true;setPending(true);try{if(!await flush())return;const moved=await api.send<NavigationResult>(`/projects/${projectId}/navigation/move`,'POST',{expected_revision:projectRef.current!.edit_version,node_id:from.id,target_parent_id:to.parent_id,placement:'before',anchor_id:to.id});await refreshStructure(moved);}catch(e){setError((e as Error).message);}finally{mutation.current=false;setPending(false);}return;
        }
        if (!tree || source === target.id)
        return; const siblings = tree.modules.find(m => m.documents.some(d => d.id === target.id))!.documents.filter(d => d.state !== 'removed'); const from = siblings.findIndex(d => d.id === source), to = siblings.findIndex(d => d.id === target.id); if (from < 0)
        return; const [moving] = siblings.splice(from, 1); siblings.splice(to, 0, moving); await ops(siblings.map((d, i) => ({ op: 'REORDER', doc_id: d.id, position: i + 1 }))); }
    async function replaceImage(asset: ImageAsset, file: File) { if (file.size > 10 * 1024 * 1024) {
        setError('请选择不超过 10 MiB 的图片。');
        return;
    } try {
        const encoded = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
        await mutate(version => api.send(`/projects/${projectId}/assets`, 'POST', { expected_revision: version, resource: asset.resource, data_base64: encoded }));
    }
    catch {
        setError('无法读取所选图片。');
    } }
    async function uploadImage(file: File): Promise<UploadedImage | null> {
        if (file.size > 10*1024*1024) { setError('请选择不超过 10 MiB 的图片。');return null; }
        let result: UploadedImage | null=null;
        const success=await mutate(async version => {
            const encoded=await new Promise<string>((resolve,reject) => { const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file); });
            result=await api.send<UploadedImage>(`/projects/${projectId}/assets/upload`,'POST',{expected_revision:version,data_base64:encoded});
        });
        return success ? result : null;
    }
    async function add(e: React.FormEvent) { e.preventDefault(); let id:string; try{id=newDocumentId();}catch(e){setError((e as Error).message);return;} const module = newModule || 'custom'; const file = module === '__root__' ? `docs/${id}.md` : `docs/${module}/${id}.md`; const content = `---\ntitle: ${JSON.stringify(newTitle)}\nslug: /custom/${id}\nsidebar_position: 999\n---\n\n## 功能说明\n\n请补充本章节内容。\n`; if (await ops([{ op: 'ADD', doc_id: id, file, content, parent_node_id:newParent||null }])) {
        setDialog('');
        const t = await api.get<Tree>(`/projects/${projectId}/tree`);
        const c = t.modules.flatMap(m => m.documents).find(c => c.id === id);
        if (c)
            await loadChapter(c);
    } }
    async function adoptAI(result:AIResult,title:string,module:string){
        const id=result.doc_id||newDocumentId();
        const success=await mutate(async version=>{
            if(version!==result.expected_revision)throw new Error('项目已变化，候选内容仍保留。请重新生成后再采用。');
            if(result.doc_id){await api.send(`/projects/${projectId}/docs/${id}`,'PUT',{expected_revision:version,content:result.content});}
            else{const file=module==='__root__'?`docs/${id}.md`:`docs/${module}/${id}.md`;const content=`---\ntitle: ${JSON.stringify(title)}\nslug: /custom/${id}\nsidebar_position: 999\n---\n\n${result.content}\n`;await api.send(`/projects/${projectId}/ops`,'POST',{expected_revision:version,operations:[{op:'ADD',doc_id:id,file,content}]});}
        });
        if(success){const t=await api.get<Tree>(`/projects/${projectId}/tree`);const c=t.modules.flatMap(m=>m.documents).find(c=>c.id===id);if(c)await loadChapter(c);}
        if(!success)throw new Error('未能采用候选内容，请查看工作台提示；候选内容仍保留，可复制备份。');
        return success;
    }
    async function adoptAIBatch(candidates:AIResult[]){
        const success=await mutate(version=>{if(candidates.some(c=>c.expected_revision!==version))throw new Error('项目已变化，请重新生成候选。');return api.send(`/projects/${projectId}/ai/batch/apply`,'POST',{expected_revision:version,candidates});},true);
        if(!success)throw new Error('批量采用失败，候选仍保留，请检查项目版本。');return success;
    }
    async function editRoute() {
        if (!selected || !await flush()) return;
        const slug = await dialogs.prompt({
            title: '修改文章地址',
            label: '文章地址',
            message: '文章地址（以 / 开头，例如 /guide/start）',
            defaultValue: selected.slug,
            placeholder: '/guide/start',
            validate: (val) => {
                const trimmed = val.trim();
                if (!trimmed) return '文章地址不能为空';
                if (!trimmed.startsWith('/')) return '文章地址必须以 / 开头（例如 /guide/start）';
                if (/\s/.test(trimmed)) return '文章地址不能包含空格';
                return '';
            },
        });
        if (slug === null) return;
        const normalizedSlug = slug.trim();
        if (normalizedSlug === selected.slug) return;
        if (!(await dialogs.confirm({
            title: '确认修改地址',
            message: '修改地址会同步本项目中可识别的静态内链；外部站点已发布的旧链接不会自动重定向。继续？',
        }))) return;
        await mutate(version=>api.send(`/projects/${projectId}/docs/${selected.id}/route`,'PUT',{expected_revision:version,slug:normalizedSlug}),true);
    }
    async function navigateLink(href:string) {
        if (!selected || !href || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(href)) return;
        const parsed=new URL(href,'https://manual.local'+selected.slug);
        const base=manifest?.base_url?.replace(/\/$/,'')||'';
        let route=parsed.pathname;if(base&&route.startsWith(base+'/'))route=route.slice(base.length);
        route=route.replace(/\/$/,'')||'/';
        const alias=projectRef.current?.config.route_aliases?.[route];
        const target=all.find(c=>(c.slug.replace(/\/$/,'')||'/')===route || c.id===alias || c.file===resourceFor(selected.file,href,manifest?.base_url));
        if (!target || target.state==='removed') {setError('链接目标不在当前交付范围，或暂时无法解析。');return;}
        if (!await flush()) return;
        if (target.id!==selected.id) await loadChapter(target);
        setMode('preview');
        if(parsed.hash)setTimeout(()=>{const fragment=decodeURIComponent(parsed.hash.slice(1));const nodes=[...document.querySelectorAll('.preview-document [id],.preview-document h1,.preview-document h2,.preview-document h3,.preview-document h4')];const node=nodes.find(n=>n.id===fragment||(n.textContent||'').trim().toLowerCase().replace(/\s+/g,'-')===fragment.toLowerCase());node?.scrollIntoView({block:'start'});},100);
    }
    function previewClick(event: React.MouseEvent<HTMLElement>) { const image=(event.target as HTMLElement).closest('img[data-image-resource]');if(image){event.preventDefault();openBodyImage(image.getAttribute('data-image-resource')||'');return;} const link=(event.target as HTMLElement).closest('[data-manual-href]');if(link){event.preventDefault();void navigateLink(link.getAttribute('data-manual-href')||'');} }
    function insertSnippet(kind: MdxSnippetKind) {
        const ta = sourceTextareaRef.current;
        const start = ta ? ta.selectionStart : raw.length;
        const end = ta ? ta.selectionEnd : raw.length;
        const result = insertMdxSnippet(raw, start, end, kind);
        changeRaw(result.text);
        requestAnimationFrame(() => {
            if (!ta) return;
            ta.focus();
            ta.setSelectionRange(result.cursor, result.cursor);
        });
    }
    function splitPreviewClick(event: React.MouseEvent<HTMLElement>) {
        const editable = (event.target as HTMLElement).closest('[data-mdx-edit-id]');
        if (editable) {
            event.preventDefault();
            const id = editable.getAttribute('data-mdx-edit-id') || '';
            const match = scanMdxComponents(raw).find(m => m.id === id);
            if (match) setEditingMdx(match);
            return;
        }
        const image = (event.target as HTMLElement).closest('img[data-image-resource]');
        if (image) {
            event.preventDefault();
            openBodyImage(image.getAttribute('data-image-resource') || '');
        }
    }
    function locateSourceRange(start: number, end: number) {
        setEditingMdx(null);
        requestAnimationFrame(() => {
            const ta = sourceTextareaRef.current;
            if (!ta) return;
            ta.focus();
            ta.setSelectionRange(start, end);
            const linesBefore = raw.slice(0, start).split('\n').length - 1;
            ta.scrollTop = Math.max(0, linesBefore * 19 - ta.clientHeight / 3);
        });
    }
    async function reloadServer() { if (!(await dialogs.confirm({title:'重新载入服务器内容',message:'重新载入会丢弃当前尚未保存的修改。可先复制修改内容。确认继续？',tone:'danger'})))
        return; await refresh(); if (selectedRef.current)
        await loadChapter(selectedRef.current); }
    async function openCompare() {
        const c = selectedRef.current;
        if (!c)
            return;
        try {
            const d = await api.get<DocumentData>(`/projects/${projectId}/docs/${c.id}`);
            setCompare({ local: rawRef.current, server: d.draft_content ?? d.final_content ?? '' });
        }
        catch (e) { setError((e as Error).message); }
    }
    if (loading)
        return <Busy text="正在打开项目工作台…"/>;
    if (!project || !tree)
        return <div className="page"><ErrorBox error={error}/>{!embedded && <Button onClick={onBack}><ArrowLeft size={16}/>返回项目列表</Button>}</div>;
    const all = tree.modules.flatMap(m => m.documents), visible = all.filter(c => c.state !== 'removed'), complex = isComplex(raw), parts = splitContent(raw);
    const openDialog = async (which: string) => { if (!await flush())
        return; if (which === 'modules')
        setExcluded(tree!.modules.flatMap(m => m.documents).filter(c => c.state === 'removed').map(c => c.id)); if (which === 'publish-source') { setPublishName(`${project!.name}（标准基线）`); setPublishAcceptRisks(false); setPublishNeedConfirm(false); setPublishError(''); setPublishResult(null); } setDialog(which); };
    async function submitPublishSource(e: React.FormEvent) {
        e.preventDefault();
        if (!projectRef.current || publishBusy) return;
        setPublishBusy(true);
        setPublishError('');
        try {
            const res = await api.send<{ baseline_id: string; display_name: string; documents: number }>(
                `/projects/${projectId}/publish-source`,
                'POST',
                { display_name: publishName.trim(), expected_revision: projectRef.current.edit_version, accept_reference_risks: publishAcceptRisks },
            );
            setPublishResult(res);
            setStatus(`已发布为标准手册源：${res.display_name}`);
        } catch (err) {
            if (err instanceof ApiError && err.code === 'REFERENCE_CONFIRMATION_REQUIRED') {
                setPublishNeedConfirm(true);
                setPublishError('项目包含章节引用风险，请勾选下方确认后继续发布。');
            } else {
                setPublishError((err as Error).message);
            }
        } finally {
            setPublishBusy(false);
        }
    }
    return <div className={`editor-page ${embedded ? 'editor-embedded' : ''}`}><div className="editor-heading"><div>{!embedded && <button className="back-link" onClick={async () => { if (await flush())
        onBack(); }}><ArrowLeft size={14}/>全部项目</button>}<h1>{project.name}<Badge tone="green">{project.status === 'archived' ? '已归档' : writable ? '项目草稿' : '只读'}</Badge></h1><p>{manifest?.package?.docusaurus && `Docusaurus ${manifest.package.docusaurus} · `}{visible.length} 篇交付章节 · 修订 {project.edit_version}</p></div><div className="heading-actions"><DropdownMenu label="AI 写作" icon={<Sparkles size={15}/>} items={[{ label: 'AI 新增文章', disabled: !writable || pending || !aiStatus?.configured, title: aiStatus?.configured ? '按提示词编写新文章' : '请联系管理员配置共享AI服务', onClick: () => void openDialog('ai-new') }, { label: 'AI 批量改写', disabled: !writable || pending || !aiStatus?.configured, onClick: () => void openDialog('ai-batch') }, { label: 'AI 草稿', disabled: !writable || pending, onClick: () => void openDialog('ai-drafts') }, { label: 'AI 服务设置', disabled: !writable || pending, onClick: () => void openDialog('ai-config') }]}/><DropdownMenu label="内容工具" icon={<Wrench size={15}/>} items={[{ label: '批量替换', icon: <Replace size={14}/>, disabled: !writable || pending, onClick: () => void openDialog('replace') }, { label: '外部链接', icon: <Link2 size={14}/>, disabled: pending, onClick: () => void returnToExternalLinks() }, { label: '图片资源', icon: <ImageIcon size={14}/>, onClick: () => void openDialog('images') }, { label: highQuality ? '高清图片已开启' : '正文高清图片', checked: highQuality, onClick: () => setHighQuality(v => !v) }]}/><DropdownMenu label="项目设置" icon={<SlidersHorizontal size={15}/>} align="right" items={[{ label: '平台配置', onClick: () => void openDialog('platform') }, { label: 'Word 模板', disabled: pending, onClick: () => void openDialog('word-templates') }, { label: '保存为标准手册源', icon: <Layers size={14}/>, disabled: !writable || pending, title: writable ? '将当前项目手册冻结并保存为新的标准手册源' : '仅管理员或项目可写编辑可保存为标准手册源', onClick: () => void openDialog('publish-source') }]}/><Button kind="primary" onClick={() => void openDialog('exports')}><Download size={16}/>检查与导出</Button>{onHelp && <HelpButton label="帮助" onClick={() => onHelp('full-workflow')}/>}</div></div>
    <ErrorBox error={error} onClose={() => setError('')}/><SaveFailureBanner feedback={saveCtl.feedback} disabled={!writable || pending} onRetry={() => void saveCtl.retry()} onCopy={() => void navigator.clipboard.writeText(rawRef.current)}/>{saveCtl.feedback.phase === 'conflict' && <SaveConflictPanel onCompare={() => void openCompare()} onCopy={() => void navigator.clipboard.writeText(rawRef.current)} onLoadLatest={() => void reloadServer()}/>}
    {returnLink&&dialog!=='external-links'&&<div className="link-return-bar" role="region" aria-label="外部链接引用返回"><span>{selected?.id===returnLink.doc_id?`正在查看外部链接引用：${returnLink.title} · 第 ${returnLink.line} 行`:'已保留外部链接列表的位置和操作内容'}</span><Button disabled={pending||docLoading} onClick={()=>void returnToExternalLinks()}><ArrowLeft size={15}/>返回外部链接列表</Button></div>}
    <div className="workbench"><aside className="document-tree"><div className="pane-heading"><h3>手册目录 <span>{all.length}</span></h3><span style={{display:'flex',gap:4}}><button disabled={!writable || pending || !tree.navigation} aria-label="管理目录" title="调整目录与章节顺序" onClick={() => void openDialog('manage-navigation')}><ListTree size={17}/></button><button disabled={!writable || pending} aria-label="新增章节" onClick={() => { setNewTitle('');setNewParent(''); setNewModule(tree.modules.find(m=>m.documents.some(c=>c.id===selected?.id))?.name || tree.modules[0]?.name || 'custom'); void openDialog('add'); }}><Plus size={18}/></button></span></div><label className="search"><Search size={15}/><input aria-label="搜索章节" placeholder="查找章节" value={query} onChange={e => searchChapters(e.target.value)}/></label><div className="tree-filter"><select aria-label="筛选章节状态" value={filter} onChange={e => {setFilter(e.target.value);setCollapsedModules(new Set());}}><option value="all">全部章节</option><option value="custom">已定制与新增</option><option value="removed">已移除</option></select><button disabled={!writable || pending} onClick={() => void openDialog('modules')}>模块范围</button></div><div className="tree-scroll">{tree.navigation?<NavigationTree nodes={tree.navigation} selected={selected?.id} query={query} filter={filter} canDrag={writable&&!pending} onDropNode={(payload,target,placement)=>void dropNode(payload,target,placement)} onChoose={c=>void choose(c)}/>:tree.modules.map(module => { const list = module.documents.filter(c => c.title.toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || filter === 'custom' && ['overridden', 'added'].includes(c.state) || filter === 'removed' && c.state === 'removed')); if (!list.length)
        return null; return <div className="tree-module" key={module.name}><h4><button type="button" className="tree-module-toggle" aria-expanded={!collapsedModules.has(module.name)} aria-label={`${collapsedModules.has(module.name)?'展开':'收起'}${labelModule(module.name)}`} onClick={()=>toggleModule(module.name)}><ChevronRight size={13} aria-hidden="true" style={{transform:collapsedModules.has(module.name)?undefined:'rotate(90deg)'}}/>{labelModule(module.name)}<span>{list.length}</span></button></h4><div hidden={collapsedModules.has(module.name)}>{list.map(c => <button key={c.id} className={`tree-document ${selected?.id === c.id ? 'active' : ''} ${c.state === 'removed' ? 'removed' : ''}`} draggable={writable && !pending && c.state !== 'removed'} onDragStart={e => e.dataTransfer.setData('text/plain', c.id)} onDragOver={e => { if (writable)
        e.preventDefault(); }} onDrop={e => { e.preventDefault(); if (writable)
        void drop(e.dataTransfer.getData('text/plain'), c); }} onClick={() => void choose(c)} title={stateNames[c.state]}><FileText size={15}/><span>{c.sidebar_label || c.title}</span>{c.state !== 'inherited' && <i className={'state-dot ' + c.state}/>}<GripVertical size={12} className="drag-grip"/></button>)}</div></div>; })}</div><footer><span className="status-dot"/>基线内容始终保留</footer></aside>
      <section className="document-center"><div className="document-header"><div className="document-tabs"><button className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>编辑内容</button><button className={mode === 'preview' ? 'active' : ''} onClick={() => setMode('preview')}><Eye size={14}/>项目预览</button><button className={mode === 'baseline' ? 'active' : ''} onClick={() => setMode('baseline')}>标准版本</button></div><SaveStatusTop feedback={saveCtl.feedback} note={status || undefined}/></div>
        {selected&&!docLoading&&<ChapterComparison key={selected.id} api={api} projectId={projectId} docId={selected.id} revision={project.edit_version} dirty={dirty}/>}
        <ChangeSummary key={projectId} api={api} projectId={projectId}/>
        {docLoading ? <Busy text="读取章节…"/> : !selected ? <Empty title="选择一个章节开始编辑"/> : data?.removed ? <Empty title="这篇章节已移出交付范围" action={writable ? <Button onClick={() => void restore()}><RotateCcw size={15}/>{selected.id.startsWith('new_')?'恢复新增章节':'恢复标准章节'}</Button> : undefined}>章节记录仍然保留，可恢复到项目交付范围。</Empty> : <><div className="document-title"><span className="eyebrow">{tree.navigation?.find(n=>n.doc_id===selected.id)?.path.slice(0,-1).join(' / ')||'概览'}</span><h2>{selected.title}</h2></div><ArticleSearch key={selected.id} root={articleBodyRef} mode={mode+':'+editFormat} content={raw}/>{mode === 'edit' && <div className="edit-format-switch" role="group" aria-label="内容编辑形式"><Button aria-pressed={!complex && editFormat === 'visual'} disabled={complex || pending} onClick={()=>setEditFormat('visual')}>可视化</Button><Button aria-pressed={complex || editFormat === 'source'} disabled={pending} onClick={()=>setEditFormat('source')}>Markdown 源码</Button>{complex && <span>此章节包含扩展语法，使用源码模式。</span>}</div>}<div className="article-search-body" ref={articleBodyRef} onCompositionStart={() => saveCtl.setComposing(true)} onCompositionEnd={() => saveCtl.setComposing(false)}>{mode === 'baseline' ? <StandardPreview highQuality={highQuality} onOpenImage={resource=>openBodyImage(resource,true)} api={api} projectId={projectId} text={data?.baseline_content || '该章节为项目新增，没有标准版本。'} file={selected.file} catalog={catalog} baseUrl={manifest?.base_url||'/'}/> : mode === 'preview' ? <><div className="preview-note">{dirty ? '预览包含未保存修改。' : '当前已保存项目内容。'}{complex && ' 自定义组件仅展示静态内容，不执行交互。'}</div><div className="preview-document" onClick={previewClick} onKeyDown={e=>{if(e.key==='Enter'){const link=(e.target as HTMLElement).closest('[data-manual-href]');if(link){e.preventDefault();void navigateLink(link.getAttribute('data-manual-href')||'');}}}} dangerouslySetInnerHTML={{ __html: safeHtml(dirty ? raw : data?.final_content || raw, selected.file, images, manifest?.base_url) }}/></> : complex || editFormat === 'source' ? <div className="source-editor">{complex && <><div className="notice"><Code size={18}/><span>本章包含扩展语法，已保护原始源码。启用源码编辑前请确认熟悉其结构。</span></div><label className="check-line"><input type="checkbox" checked={sourceEnabled} disabled={!writable} onChange={e => setSourceEnabled(e.target.checked)}/>启用受限源码编辑</label></>}<div className="source-toolbar"><div className="source-snippets" role="group" aria-label="插入组件模板"><span>插入组件：</span><Button disabled={!writable || pending || (complex && !sourceEnabled)} onClick={() => insertSnippet('admonition')}>提示块</Button><Button disabled={!writable || pending || (complex && !sourceEnabled)} onClick={() => insertSnippet('steps')}>步骤</Button><Button disabled={!writable || pending || (complex && !sourceEnabled)} onClick={() => insertSnippet('tabs')}>选项卡</Button><Button disabled={!writable || pending || (complex && !sourceEnabled)} onClick={() => insertSnippet('card')}>导航卡片</Button><Button disabled={!writable || pending || (complex && !sourceEnabled)} onClick={() => insertSnippet('badge')}>徽章</Button></div><Button aria-pressed={splitPreview} onClick={() => setSplitPreview(v => !v)}><Eye size={14}/>{splitPreview ? '隐藏分栏预览' : '分栏实时预览'}</Button></div><div className={splitPreview ? 'source-split' : undefined}><div className="source-input-shell"><div className="source-search-highlights" aria-hidden="true" data-testid="source-search-highlights"/><textarea ref={sourceTextareaRef} aria-label="章节源码" spellCheck={false} value={raw} readOnly={!writable || pending || (complex && !sourceEnabled)} onChange={e => changeRaw(e.target.value)}/></div>{splitPreview && <div className="source-live-pane" aria-label="实时分栏预览"><div className="source-live-header"><span>实时预览 · 点击业务组件可弹窗修改属性</span><span>{dirty ? '含未保存修改' : '与源码同步'}</span></div><div className="preview-document source-live-body" onClick={splitPreviewClick} dangerouslySetInnerHTML={{ __html: safeHtml(raw, selected.file, images, manifest?.base_url, { interactiveEdit: true }) }}/></div>}</div></div> : <RichEditor onPickImage={pickExistingImage} onOpenImage={(resource,replace)=>openBodyImage(resource,false,replace)} onUploadImage={uploadImage} identity={selected.id} value={parts.body} onChange={body => changeRaw(parts.header + body)} editable={writable && !pending} file={selected.file} images={images} baseUrl={manifest?.base_url || '/'}/>}</div></>}
        <footer className="document-footer"><span>{parts.body.length.toLocaleString()} 字符</span><span>{complex ? '扩展源码保护' : 'Markdown 可视化编辑'} · {writable ? '1.8 秒自动保存' : '当前只读'}</span>{saveCtl.feedback.lastSavedAt && <span className="save-time">最近保存于 {formatSaveTime(saveCtl.feedback.lastSavedAt)}</span>}<Button disabled={!dirty || pending || !writable} onClick={() => void save()}><Save size={14}/>立即保存</Button></footer>
      </section>
      <aside className="document-properties"><div className="pane-heading"><h3>章节信息</h3><Settings2 size={16}/></div>{selected && <><div className="property-section"><label>内容状态</label><Badge tone={selected.state === 'inherited' ? 'neutral' : 'green'}>{stateNames[selected.state]}</Badge><label>页面地址</label><code>{selected.slug}</code><Button disabled={!writable || pending || selected.state === 'removed'} onClick={()=>void editRoute()}>修改文章地址</Button><Button disabled={!writable || pending || selected.state === 'removed'} onClick={()=>void openDialog('edit-title')}>修改标题</Button><label>所在模块</label><span>{tree.navigation?.find(n=>n.doc_id===selected.id)?.path.slice(0,-1).join(' / ')||'概览'}</span></div><div className="property-section"><h4>章节操作</h4><Button disabled={!writable||pending||selected.state==='removed'} onClick={()=>void openDialog('move')}>移动到…</Button><Button disabled={!writable || pending || !aiStatus?.configured || selected.state==='removed'} title={aiStatus?.configured?'按提示词改写当前文章':'请联系管理员配置共享AI服务'} onClick={()=>void openDialog('ai-rewrite')}>AI 改写文章</Button><div className="order-actions"><Button disabled={!writable || pending || selected.state === 'removed'} onClick={() => void reorder(selected, -1)}><ArrowUp size={14}/>上移</Button><Button disabled={!writable || pending || selected.state === 'removed'} onClick={() => void reorder(selected, 1)}><ArrowDown size={14}/>下移</Button></div><Button disabled={!writable || pending || selected.id.startsWith('new_')} onClick={() => void restore()}><RotateCcw size={14}/>恢复标准内容</Button><Button kind="danger-quiet" disabled={!writable || pending || selected.state === 'removed'} onClick={() => void remove()}><Trash2 size={14}/>移出交付范围</Button></div><div className="property-section"><h4>图片核验</h4><p>调整操作步骤后，请检查对应截图与项目界面是否一致。</p><Button onClick={() => void openDialog('images')}><ImageIcon size={15}/>查看与替换</Button></div><div className="property-note"><Check size={17}/><p>编辑只影响当前项目。标准手册和历史交付保持独立。</p></div></>}</aside>
    </div>
    {editingMdx && <MdxComponentModal match={editingMdx} chapters={visible.map(c => ({ slug: c.slug, title: c.sidebar_label || c.title }))} readOnly={!writable || pending || (complex && !sourceEnabled)} onApply={updated => { changeRaw(applyMdxComponentEdit(raw, editingMdx, updated)); setEditingMdx(null); }} onLocate={() => locateSourceRange(editingMdx.start, editingMdx.end)} onClose={() => setEditingMdx(null)}/>}
    {bodyImage&&<ImagePreview api={api} project={projectId} asset={bodyImage.asset} standard={bodyImage.standard} catalog={catalog} onCrop={writable&&bodyImage.replace?async(file)=>{
        if(pending)throw Error('当前操作尚未完成，请稍后重试。');
        const replace=bodyImage.replace!;
        const result=await uploadImage(file);
        if(!result)throw Error('裁切图片上传失败，请重试。');
        replace(result.url);setBodyImage(null);
    }:undefined} onClose={()=>setBodyImage(null)}/>}
    {compare && <Modal title="比较版本" onClose={() => setCompare(null)}><p className="muted">左侧为本地未保存草稿，右侧为服务器最新版本。内容不会被修改，可对照后选择复制或加载最新版本。</p><div className="compare-grid"><div><h4>本地草稿（未保存）</h4><textarea aria-label="本地草稿" readOnly value={compare.local}/></div><div><h4>服务器最新版本</h4><textarea aria-label="服务器最新版本" readOnly value={compare.server}/></div></div></Modal>}
    {/* Keep the link task mounted while inspecting article context. */}
    <div hidden={dialog!=='external-links'}><Modal title="外部链接管理" active={dialog==='external-links'} onClose={()=>{if(!pending)setDialog('');}}><ExternalLinks api={api} projectId={projectId} version={project.edit_version} disabled={!writable||pending} active={dialog==='external-links'} returnHit={returnLink} onNavigate={hit=>void locateExternalLink(hit)} apply={payload=>mutate(()=>api.send(`/projects/${projectId}/external-links/apply`,'POST',payload),true)}/></Modal></div>
    {dialog && dialog!=='external-links' && <Modal title={{ move:'移动文章', 'manage-navigation':'管理目录', 'external-links':'外部链接管理', platform:'平台配置', 'word-templates':'选择 Word 模板', 'ai-batch':'AI 批量改写', 'ai-drafts':'AI 候选草稿', 'ai-config':'AI 设置', 'ai-new':'AI 新增文章', 'ai-rewrite':'AI 改写文章', replace: '批量替换', modules: '项目交付范围', images: '截图与图片资源', 'publish-source': '保存为标准手册源', exports: '检查与生成交付文件', add: '新增项目章节', 'edit-title':'修改章节标题' }[dialog] || ''} closeDisabled={navBusy || publishBusy} onClose={() => { if (!pending && !publishBusy)
            {cancelPicker();setDialog('');} }}>

      {dialog==='manage-navigation'&&onHelp&&<div className="help-backbar"><span>如何调整目录、移动章节和控制交付范围？</span><Button onClick={()=>onHelp('nav-scope')}>查看帮助</Button></div>}
      {dialog==='exports'&&onHelp&&<div className="help-backbar"><span>如何完成交付前检查并生成交付文件？</span><Button onClick={()=>onHelp('exports')}>查看帮助</Button></div>}
      {dialog==='move'&&selected&&tree.navigation?.find(n=>n.doc_id===selected.id)&&<MoveArticle api={api} projectId={projectId} revision={project.edit_version} nodes={tree.navigation} current={tree.navigation.find(n=>n.doc_id===selected.id)!} onMoved={async result=>{await refreshStructure(result);setDialog('');setStatus('已保存 · 章节位置已更新');}} onRevisionLost={refreshStructure} onBusyChange={setNavBusy}/>}
      {dialog==='edit-title'&&selected&&<ArticleTitleDialog api={api} projectId={projectId} revision={project.edit_version} chapter={selected} onSaved={async()=>{await refreshStructure();await syncTitleContent();setDialog('');setStatus('已保存 · 章节标题已更新');}} onRevisionLost={refreshStructure} onBusyChange={setNavBusy}/>}
      {dialog==='manage-navigation'&&tree.navigation&&<ManageNavigation api={api} projectId={projectId} revision={project.edit_version} nodes={tree.navigation} disabled={!writable||pending} currentDocId={selected?.id} onChanged={async result=>{await refreshStructure(result);setStatus('已保存 · 目录位置已更新');}} onRevisionLost={refreshStructure} onBusyChange={setNavBusy}/>}
      {dialog === 'platform' && <PlatformSettings api={api} project={project} onSaved={applyProject}/>}
      {dialog === 'word-templates' && <ProjectTemplatePicker api={api} project={project} onManage={onManageTemplates} apply={id=>mutate(version=>api.send(`/projects/${projectId}/word-template`,'PUT',{expected_revision:version,template_id:id}),true)}/>}
      {dialog.startsWith('ai-') && <AIWriting onManage={onManageAI} key={dialog} api={api} kind={dialog} projectId={projectId} revision={project.edit_version} docId={selected?.id} title={selected?.title||''} source={raw} modules={tree.modules.map(m=>m.name)} chapters={visible} status={aiStatus} onStatus={setAIStatus} onApply={adoptAI} onApplyMany={adoptAIBatch} onClose={()=>setDialog('')}/>}
      {dialog === 'exports' && <Exports api={api} project={project} onSaved={applyProject} onNavigate={file => { const c = all.find(c => c.file === file); if (c) {
            setDialog('');
            setMode('edit');
            void choose(c);
        } else {
            setDialog('');
            setError('当前目录中找不到此章节，请刷新后重新检查。');
        } }}/>}
      {dialog === 'images' && <Images onSelect={picker.current?selectExistingImage:undefined} onCleanup={payload=>mutate(()=>api.send(`/projects/${projectId}/assets/cleanup/apply`,'POST',payload),true)} version={project.edit_version} currentId={selected?.id} api={api} project={projectId} assets={catalog} disabled={!writable || pending} onReplace={replaceImage} onRestore={async (asset) => { await mutate(version => api.send(`/projects/${projectId}/assets/${asset.override_id}`, 'DELETE', { expected_revision: version })); }}/>}
      {dialog === 'modules' && <><p>展开目录选择子目录或单篇章节。重新纳入章节会保留其项目修改。</p><ScopeTree navigation={tree.navigation} documents={all} excluded={excluded} onChange={setExcluded} disabled={!writable || pending}/><div className="form-footer"><Button kind="primary" disabled={!writable || pending} onClick={async () => { if (await mutate(version => api.send(`/projects/${projectId}/scope`, 'PUT', { expected_revision: version, excluded_document_ids: excluded }), true)) setDialog(''); }}>保存交付范围</Button></div></>}
      {dialog === 'replace' && <BatchReplace api={api} projectId={projectId} version={project.edit_version} chapters={visible} currentId={selected?.state !== 'removed' ? selected?.id : undefined} disabled={!writable || pending} canUndo={project.config.replacement_undo?.after_revision===project.edit_version} undo={()=>mutate(version=>api.send(`/projects/${projectId}/replacements/undo`,'POST',{expected_revision:version}),true)} apply={payload => mutate(() => api.send(`/projects/${projectId}/replacements/apply`, 'POST', payload), true)}/>}
      {dialog === 'publish-source' && (publishResult ? <div><p role="status">已成功保存为新的标准手册源：<strong>{publishResult.display_name}</strong>（共 {publishResult.documents} 篇章节）。</p><p className="muted">基线标识：<code>{publishResult.baseline_id}</code>。现在可以前往左侧「标准手册源」查看、创建新项目，或直接推送到 GitLab。</p><div className="form-footer"><Button kind="primary" onClick={() => setDialog('')}>完成</Button></div></div> : <form onSubmit={e => void submitPublishSource(e)}><p className="muted">将当前项目（修订 {project.edit_version}，共 {visible.length} 篇交付章节）的所有定制内容、目录顺序和图片资源冻结为一份新的不可变标准手册源。不会修改当前项目，也不会覆盖原始基线。</p><Field label="标准手册源名称"><input required maxLength={200} disabled={publishBusy} value={publishName} onChange={e => setPublishName(e.target.value)} placeholder="例如：标准云平台用户手册 v2.0"/></Field>{publishNeedConfirm && <label className="check-line"><input type="checkbox" disabled={publishBusy} checked={publishAcceptRisks} onChange={e => setPublishAcceptRisks(e.target.checked)}/>我已了解存在章节引用风险，仍确认发布为标准手册源</label>}<ErrorBox error={publishError}/><div className="form-footer"><Button type="button" disabled={publishBusy} onClick={() => setDialog('')}>取消</Button><Button kind="primary" disabled={publishBusy || !publishName.trim()}>{publishBusy ? '正在生成基线快照…' : '确认保存为标准手册源'}</Button></div></form>)}
      {dialog === 'add' && <form onSubmit={add}><Field label="章节标题"><input aria-label="新章节标题" required value={newTitle} onChange={e => setNewTitle(e.target.value)}/></Field><Field label="所属模块"><select value={newModule} onChange={e => setNewModule(e.target.value)}>{tree.modules.map(m => <option key={m.name} value={m.name}>{labelModule(m.name)}</option>)}<option value="custom">项目定制</option></select></Field>{tree.navigation&&<Field label="上级章节或目录"><select value={newParent} onChange={e=>setNewParent(e.target.value)}><option value="">按所属模块放置</option>{tree.navigation.filter(n=>n.can_parent).map(n=><option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}</select></Field>}<p className="muted">新章节将保存在当前项目，标准手册保持原样。选择上级只影响目录归属，不改变存储路径。</p><ErrorBox error={error}/><div className="form-footer"><Button kind="primary" disabled={pending}>创建章节并编辑</Button></div></form>}
    </Modal>}
  </div>;
}

