import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Image from '@tiptap/extension-image';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { Bold, Italic, List, ListOrdered, Code, Undo2, Redo2, Table2, Heading2, Heading3, Link2, ImagePlus } from 'lucide-react';
import type { UploadedImage } from './types';
import { resourceFor } from './content';
export default function RichEditor({ value, onChange, identity, editable, file, images, baseUrl, onUploadImage, onPickImage, onOpenImage }: {
    value: string;
    onChange: (text: string) => void;
    identity: string;
    editable: boolean;
    file: string;
    images: Record<string, string>;
    baseUrl: string;
    onUploadImage: (file: File) => Promise<UploadedImage | null>;
    onPickImage: () => Promise<UploadedImage | null>;
    onOpenImage: (resource:string,replace?: (url:string)=>void) => void;
}) {
    const [uploading,setUploading] = useState(false), [imageError,setImageError] = useState('');
    const uploadLock=useRef(false);
    const pasteImagesRef=useRef<(files:File[])=>void>(()=>{});
    const imagesRef=useRef(images), imageViews=useRef(new Set<() => void>());
    imagesRef.current=images;
    const changeRef=useRef(onChange);changeRef.current=onChange;
    const openImageRef=useRef(onOpenImage);openImageRef.current=onOpenImage;
    const SafeImage = Image.extend({
        renderHTML({ HTMLAttributes }) { const key = resourceFor(file, String(HTMLAttributes.src || ''), baseUrl); return ['img', { ...HTMLAttributes, src: key ? imagesRef.current[key] : undefined }]; },
        addNodeView() { return ({node,getPos,editor:nodeEditor}) => {
            let current=node;
            const dom=document.createElement('img');
            const open=()=>{const key=resourceFor(file,String(current.attrs.src||''),baseUrl);if(key)openImageRef.current(key,nodeEditor.isEditable?(url)=>{
                const position=getPos();if(position===undefined||nodeEditor.isDestroyed)throw Error('插图位置已变化，请重新打开图片。');
                const target=nodeEditor.state.doc.nodeAt(position);
                if(target?.type.name!=='image'||target.attrs.src!==current.attrs.src)throw Error('原图片已变化，请重新打开图片。');
                nodeEditor.chain().setNodeSelection(position).updateAttributes('image',{src:url}).run();
                changeRef.current(nodeEditor.getMarkdown());
            }:undefined);};
            dom.addEventListener('dblclick',open);
            const refresh=() => {
                const key=resourceFor(file,String(current.attrs.src || ''),baseUrl), url=key ? imagesRef.current[key] : undefined;
                if (url) dom.setAttribute('src',url);else dom.removeAttribute('src');
                dom.alt=String(current.attrs.alt || '');
                if (current.attrs.title) dom.title=String(current.attrs.title);
            };
            imageViews.current.add(refresh);refresh();
            return {dom,update(next){if(next.type!==current.type)return false;current=next;refresh();return true;},destroy(){imageViews.current.delete(refresh);dom.removeEventListener('dblclick',open);}};
        }; },
    });
    const editor = useEditor({ extensions: [StarterKit, Markdown, SafeImage, Table.configure({ resizable: false }), TableRow, TableHeader, TableCell],
        content: value, contentType: 'markdown', editable,
        editorProps: { handlePaste: (_view,event) => {
            const files=Array.from(event.clipboardData?.files||[]).filter(f=>f.type.startsWith('image/'));
            if(!files.length)return false;
            if(!_view.editable||uploadLock.current)return true;
            if(files.some(f=>!['image/png','image/jpeg','image/gif','image/webp'].includes(f.type)||f.size>10*1024*1024)){
                setImageError('请粘贴 PNG、JPEG、GIF 或 WebP 图片，每张不超过 10 MiB。');return true;
            }
            pasteImagesRef.current(files);return true;
        }, attributes: { class: 'rich-document', 'aria-label': '章节可视化编辑器', 'data-testid': 'rich-editor' } },
        onUpdate: ({ editor }) => { if (editor.isFocused && editor.isEditable)
            onChange(editor.getMarkdown()); },
    }, [identity]);
    useEffect(() => { if (editor)
        editor.setEditable(editable && !uploading); }, [editor, editable, uploading]);
    useEffect(() => { for (const refresh of imageViews.current) refresh(); }, [images]);
    useEffect(() => { if (editor && editor.getMarkdown().trim() !== value.trim()) {
        const {from,to}=editor.state.selection;
        editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
        editor.commands.setTextSelection({from:Math.min(from,editor.state.doc.content.size),to:Math.min(to,editor.state.doc.content.size)});
    } }, [editor, value]);
    pasteImagesRef.current=(files)=>{
        if(uploadLock.current)return;
        uploadLock.current=true;
        void (async()=>{try{for(const file of files){if(!await uploadImage(file))break;}}finally{uploadLock.current=false;}})();
    };
    if (!editor)
        return null;
    async function uploadImage(file: File) {
        if (!editor || uploading) return false;
        const position=editor.state.selection.from;
        setUploading(true);setImageError('');
        try {
            const uploaded=await onUploadImage(file);
            if (!uploaded || editor.isDestroyed) {setImageError('图片未能插入，请检查上传提示后重新粘贴。');return false;}
            const alt=file.name.replace(/\.[^.]+$/,'').slice(0,120) || '项目图片';
            const inserted=editor.chain().focus().setTextSelection(Math.min(position,editor.state.doc.content.size)).setImage({src:uploaded.url,alt}).run();
            if (!inserted) { setImageError('图片已上传，插入未完成，请重新选择插入位置。');return false; }
            // The upload temporarily disables editing; do not depend on a focus-
            // gated onUpdate callback to persist the new Markdown reference.
            onChange(editor.getMarkdown());
            return true;
        } catch { setImageError('图片上传失败，请检查文件后重试。');return false; }
        finally { setUploading(false); }
    }
    async function pickImage() {
        if(!editor||uploading)return;
        const position=editor.state.selection.from;setUploading(true);setImageError('');
        try{const selected=await onPickImage();if(!selected||editor.isDestroyed)return;
            editor.chain().focus().setTextSelection(Math.min(position,editor.state.doc.content.size)).setImage({src:selected.url,alt:'图片说明'}).run();
            onChange(editor.getMarkdown());
        }catch{setImageError('未能插入图片，请重新选择。');}finally{setUploading(false);}
    }
    const tools = [
        { name: '加粗', icon: Bold, active: editor.isActive('bold'), action: () => editor.chain().focus().toggleBold().run() },
        { name: '斜体', icon: Italic, active: editor.isActive('italic'), action: () => editor.chain().focus().toggleItalic().run() },
        { name: '二级标题', icon: Heading2, active: editor.isActive('heading', { level: 2 }), action: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
        { name: '三级标题', icon: Heading3, active: editor.isActive('heading', { level: 3 }), action: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
        { name: '无序列表', icon: List, active: editor.isActive('bulletList'), action: () => editor.chain().focus().toggleBulletList().run() },
        { name: '有序列表', icon: ListOrdered, active: editor.isActive('orderedList'), action: () => editor.chain().focus().toggleOrderedList().run() },
        { name: '代码块', icon: Code, active: editor.isActive('codeBlock'), action: () => editor.chain().focus().toggleCodeBlock().run() },
        { name: '插入表格', icon: Table2, active: false, action: () => editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run() },
        { name: '设置链接', icon: Link2, active: editor.isActive('link'), action: () => { const href = prompt('链接地址（站内路径 /...、#锚点或 https://...）'); if (href && /^(?:https?:\/\/|\/(?!\/)|#)/i.test(href) && !href.includes('\\'))
                editor.chain().focus().setLink({ href }).run(); } },
        { name: '撤销', icon: Undo2, active: false, action: () => editor.chain().focus().undo().run() },
        { name: '重做', icon: Redo2, active: false, action: () => editor.chain().focus().redo().run() },
        { name: '从资源库插入图片', icon: ImagePlus, active: false, action: () => void pickImage() },
    ];
    return <div className="rich-editor"><div className="editor-toolbar" role="toolbar" aria-label="文本格式">{tools.map(t => <button key={t.name} type="button" aria-label={t.name} title={t.name} className={t.active ? 'active' : ''} disabled={!editable || uploading} onClick={t.action}><t.icon size={17}/></button>)}<label className={`image-upload-tool ${!editable || uploading ? 'disabled' : ''}`} title="上传并插入图片"><ImagePlus size={17}/><input aria-label="上传并插入图片" type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={!editable || uploading} onChange={e => { const file=e.target.files?.[0];e.target.value='';if(file)void uploadImage(file); }}/></label></div>{uploading && <p role="status">正在上传图片…</p>}{imageError && <p role="alert">{imageError}</p>}<p className="muted">支持 Ctrl+V 粘贴截图（每张不超过 10 MiB）。删除正文图片后，资源仍保留在项目中。</p><EditorContent editor={editor}/></div>;
}
