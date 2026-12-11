import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Bold, Code, ImagePlus, Italic, List, ListOrdered, Merge, Split, Table2, Trash2, Undo2, Redo2 } from 'lucide-react';
import type { RichDoc } from './types';
import { EMPTY_RICH_DOC } from './types';
import { extractClipboardImageFiles, uploadPrdImageFile, type PrdUploadScope } from './prdAssets';

function resolveAssetUrl(src: unknown, assetId?: unknown): string | undefined {
    const aid = typeof assetId === 'string' && assetId.trim() ? assetId.trim() : '';
    if (aid && aid.startsWith('pas_')) return `/api/v1/prd/assets/${aid}`;
    const raw = typeof src === 'string' ? src.trim() : '';
    if (raw.startsWith('prd-asset://')) {
        const id = raw.slice('prd-asset://'.length);
        return id.startsWith('pas_') ? `/api/v1/prd/assets/${id}` : undefined;
    }
    if (raw.startsWith('/api/v1/prd/assets/')) return raw;
    return undefined;
}

const PrdImage = Image.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            assetId: { default: null },
            caption: { default: '' },
        };
    },
    renderHTML({ HTMLAttributes }) {
        const url = resolveAssetUrl(HTMLAttributes.src, HTMLAttributes.assetId);
        return ['img', { ...HTMLAttributes, src: url || '' }];
    },
});

export default function PrdRichEditor({
    value,
    onChange,
    editable = true,
    identity,
    uploadScope,
    label,
    hideToolbar = false,
    autoGrow = false,
    onFocusEditor,
}: {
    value: RichDoc | null | undefined;
    onChange?: (doc: RichDoc) => void;
    editable?: boolean;
    identity: string;
    uploadScope?: PrdUploadScope;
    label?: string;
    hideToolbar?: boolean;
    autoGrow?: boolean;
    onFocusEditor?: (editor: Editor) => void;
}) {
    const [uploading, setUploading] = useState(false);
    const [uploadErr, setUploadErr] = useState('');
    const changeRef = useRef(onChange);
    changeRef.current = onChange;
    const focusRef = useRef(onFocusEditor);
    focusRef.current = onFocusEditor;
    const editableRef = useRef(editable);
    editableRef.current = editable;
    const uploadingRef = useRef(uploading);
    uploadingRef.current = uploading;
    const scopeRef = useRef(uploadScope);
    scopeRef.current = uploadScope;
    const uploadHandlerRef = useRef<(files: File[]) => Promise<void>>(async () => {});

    const syncedRef = useRef<{ identity: string; serialized: string }>({
        identity,
        serialized: JSON.stringify(value || EMPTY_RICH_DOC),
    });

    const editor = useEditor(
        {
            extensions: [
                StarterKit,
                PrdImage,
                Table.configure({ resizable: false }),
                TableRow,
                TableHeader,
                TableCell,
            ],
            content: value && value.type === 'doc' ? value : EMPTY_RICH_DOC,
            editable,
            editorProps: {
                attributes: {
                    'aria-label': label || '需求富文本编辑器',
                    'data-testid': 'prd-rich-editor',
                },
                handlePaste: (_view, event) => {
                    if (!editableRef.current || uploadingRef.current || !scopeRef.current) return false;
                    const imageFiles = extractClipboardImageFiles(event.clipboardData);
                    if (!imageFiles.length) return false;
                    event.preventDefault();
                    void uploadHandlerRef.current(imageFiles);
                    return true;
                },
            },
            onFocus: ({ editor: ed }) => {
                focusRef.current?.(ed);
            },
            onUpdate: ({ editor: ed, transaction }) => {
                if (!ed.isEditable || !transaction.docChanged) return;
                const json = ed.getJSON() as RichDoc;
                syncedRef.current = { identity, serialized: JSON.stringify(json) };
                changeRef.current?.(json);
            },
        },
        [identity],
    );

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        editor.setEditable(editable && !uploading, false);
    }, [editor, editable, uploading]);

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const incoming = value && value.type === 'doc' ? value : EMPTY_RICH_DOC;
        const serialized = JSON.stringify(incoming);
        if (syncedRef.current.identity === identity && syncedRef.current.serialized === serialized) return;
        syncedRef.current = { identity, serialized };
        editor.commands.setContent(incoming, { emitUpdate: false });
    }, [editor, identity, value]);

    async function handleUploadImages(files: File[]) {
        if (!editor || !scopeRef.current || uploadingRef.current || !files.length) return;
        setUploading(true);
        setUploadErr('');
        try {
            for (const file of files) {
                const uploaded = await uploadPrdImageFile(file, scopeRef.current);
                editor
                    .chain()
                    .focus()
                    .insertContent({
                        type: 'image',
                        attrs: {
                            assetId: uploaded.id,
                            src: uploaded.src,
                            alt: uploaded.caption,
                            caption: uploaded.caption,
                        },
                    })
                    .run();
            }
            const json = editor.getJSON() as RichDoc;
            syncedRef.current = { identity, serialized: JSON.stringify(json) };
            changeRef.current?.(json);
        } catch (err) {
            setUploadErr((err as Error).message || '图片上传失败');
        } finally {
            setUploading(false);
        }
    }

    uploadHandlerRef.current = handleUploadImages;

    if (!editor) return null;

    return (
        <div className={`prd-rich-box ${autoGrow ? 'prd-rich-autogrow' : ''}`}>
            {editable && !hideToolbar && (
                <div className="prd-rich-toolbar" role="toolbar" aria-label={label ? `${label}工具栏` : '格式工具栏'}>
                    <button type="button" title="加粗" className={editor.isActive('bold') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={14} /></button>
                    <button type="button" title="斜体" className={editor.isActive('italic') ? 'active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={14} /></button>
                    <button type="button" title="无序列表" className={editor.isActive('bulletList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={14} /></button>
                    <button type="button" title="有序列表" className={editor.isActive('orderedList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={14} /></button>
                    <button type="button" title="代码块" className={editor.isActive('codeBlock') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCodeBlock().run()}><Code size={14} /></button>
                    <button type="button" title="插入表格" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><Table2 size={14} />表格</button>
                    {editor.isActive('table') && (
                        <>
                            <button type="button" title="合并单元格" onClick={() => editor.chain().focus().mergeCells().run()}><Merge size={14} />合并</button>
                            <button type="button" title="拆分单元格" onClick={() => editor.chain().focus().splitCell().run()}><Split size={14} />拆分</button>
                            <button type="button" title="加一行" onClick={() => editor.chain().focus().addRowAfter().run()}>+行</button>
                            <button type="button" title="加一列" onClick={() => editor.chain().focus().addColumnAfter().run()}>+列</button>
                            <button type="button" title="删除表格" onClick={() => editor.chain().focus().deleteTable().run()}><Trash2 size={14} /></button>
                        </>
                    )}
                    {uploadScope && (
                        <label title="上传并插入图片">
                            <ImagePlus size={14} />插图
                            <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                style={{ display: 'none' }}
                                disabled={uploading}
                                onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) void handleUploadImages([f]);
                                }}
                            />
                        </label>
                    )}
                    <button type="button" title="撤销" onClick={() => editor.chain().focus().undo().run()}><Undo2 size={14} /></button>
                    <button type="button" title="重做" onClick={() => editor.chain().focus().redo().run()}><Redo2 size={14} /></button>
                </div>
            )}
            {uploading && <p role="status" style={{ margin: '6px 10px', color: '#0369a1', fontSize: 12 }}>正在上传粘贴的图片…</p>}
            {uploadErr && <p role="alert" style={{ margin: '6px 10px', color: '#b91c1c', fontSize: 12 }}>{uploadErr}</p>}
            <div className={`prd-rich-content ${autoGrow ? 'prd-rich-content-autogrow' : ''}`}>
                <EditorContent editor={editor} />
            </div>
        </div>
    );
}
