import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Bold, Code, ImagePlus, Italic, List, ListOrdered, Merge, Split, Table2, Trash2, Undo2, Redo2 } from 'lucide-react';
import type { RichDoc } from './types';
import { EMPTY_RICH_DOC } from './types';
import { extractClipboardImageFiles, uploadPrdImageFile, type PrdUploadScope } from './prdAssets';
import { normalizeRichDoc } from './usePrdEditorSession';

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

function isDocEmpty(doc: RichDoc | null | undefined): boolean {
    return JSON.stringify(normalizeRichDoc(doc)) === JSON.stringify(EMPTY_RICH_DOC);
}

export default function PrdRichEditor({
    value,
    onChange,
    editable = true,
    identity,
    entityKey,
    uploadScope,
    label,
    placeholder,
    hideToolbar = false,
    autoGrow = false,
    onFocusEditor,
    onBlurEditor,
    onDestroyEditor,
    onUploadingChange,
}: {
    value: RichDoc | null | undefined;
    onChange?: (doc: RichDoc) => void;
    editable?: boolean;
    identity: string;
    entityKey?: string;
    uploadScope?: PrdUploadScope;
    label?: string;
    placeholder?: string;
    hideToolbar?: boolean;
    autoGrow?: boolean;
    onFocusEditor?: (editor: Editor) => void;
    onBlurEditor?: () => void;
    onDestroyEditor?: (editor: Editor) => void;
    onUploadingChange?: (uploading: boolean) => void;
}) {
    const effectiveEntityKey = entityKey ?? identity;
    const [uploading, setUploading] = useState(false);
    const [uploadErr, setUploadErr] = useState('');
    const [emptyState, setEmptyState] = useState(() => isDocEmpty(value));

    const mountedRef = useRef(true);
    const composingRef = useRef(false);
    const pendingExternalRef = useRef<{ identity: string; doc: RichDoc; serialized: string } | null>(null);
    const changeRef = useRef(onChange);
    changeRef.current = onChange;
    const focusRef = useRef(onFocusEditor);
    focusRef.current = onFocusEditor;
    const blurRef = useRef(onBlurEditor);
    blurRef.current = onBlurEditor;
    const destroyRef = useRef(onDestroyEditor);
    destroyRef.current = onDestroyEditor;
    const uploadingChangeRef = useRef(onUploadingChange);
    uploadingChangeRef.current = onUploadingChange;
    const editableRef = useRef(editable);
    editableRef.current = editable;
    const uploadingRef = useRef(uploading);
    uploadingRef.current = uploading;
    const scopeRef = useRef(uploadScope);
    scopeRef.current = uploadScope;
    const identityRef = useRef(identity);
    identityRef.current = identity;
    const entityKeyRef = useRef(effectiveEntityKey);
    entityKeyRef.current = effectiveEntityKey;
    const uploadHandlerRef = useRef<(files: File[]) => Promise<void>>(async () => {});

    const syncedRef = useRef<{ identity: string; serialized: string }>({
        identity,
        serialized: JSON.stringify(normalizeRichDoc(value)),
    });

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        setUploadErr('');
    }, [identity, effectiveEntityKey]);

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
                handleDOMEvents: {
                    compositionstart: () => {
                        composingRef.current = true;
                        return false;
                    },
                    compositionend: (view) => {
                        composingRef.current = false;
                        const pending = pendingExternalRef.current;
                        pendingExternalRef.current = null;
                        if (
                            pending &&
                            pending.identity === identityRef.current &&
                            syncedRef.current.serialized !== pending.serialized &&
                            !view.isDestroyed
                        ) {
                            // Only apply if user didn't already mutate during composition
                            const currentSerialized = JSON.stringify(normalizeRichDoc(editor?.getJSON() as RichDoc));
                            if (currentSerialized === syncedRef.current.serialized) {
                                syncedRef.current = { identity: pending.identity, serialized: pending.serialized };
                                editor?.commands.setContent(pending.doc, { emitUpdate: false });
                                setEmptyState(isDocEmpty(pending.doc));
                            }
                        }
                        return false;
                    },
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
                if (!ed.isDestroyed && ed.isEditable) {
                    focusRef.current?.(ed);
                }
            },
            onBlur: () => {
                blurRef.current?.();
            },
            onUpdate: ({ editor: ed, transaction }) => {
                if (!ed.isEditable || !transaction.docChanged) return;
                const json = ed.getJSON() as RichDoc;
                const normalizedSer = JSON.stringify(normalizeRichDoc(json));
                syncedRef.current = { identity: identityRef.current, serialized: normalizedSer };
                setEmptyState(isDocEmpty(json));
                pendingExternalRef.current = null;
                changeRef.current?.(json);
            },
        },
        [identity],
    );

    useEffect(() => {
        if (!editor) return;
        return () => {
            destroyRef.current?.(editor);
        };
    }, [editor]);

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        editor.setEditable(editable && !uploading, false);
    }, [editor, editable, uploading]);

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const incoming = value && value.type === 'doc' ? value : EMPTY_RICH_DOC;
        const serialized = JSON.stringify(normalizeRichDoc(incoming));
        if (syncedRef.current.identity === identity && syncedRef.current.serialized === serialized) {
            setEmptyState(isDocEmpty(incoming));
            return;
        }
        // Do not overwrite editor content while IME composition is active
        if (composingRef.current) {
            pendingExternalRef.current = { identity, doc: incoming, serialized };
            return;
        }
        syncedRef.current = { identity, serialized };
        setEmptyState(isDocEmpty(incoming));
        editor.commands.setContent(incoming, { emitUpdate: false });
    }, [editor, identity, value]);

    async function handleUploadImages(files: File[]) {
        if (!editor || editor.isDestroyed || !editor.isEditable || !scopeRef.current || uploadingRef.current || !files.length) {
            return;
        }
        const startEntityKey = entityKeyRef.current;
        const startIdentity = identityRef.current;
        const startEditor = editor;
        const startScope = scopeRef.current;

        setUploading(true);
        uploadingChangeRef.current?.(true);
        setUploadErr('');
        try {
            let insertedAny = false;
            for (const file of files) {
                const uploaded = await uploadPrdImageFile(file, startScope);
                // Verify entity, identity, and editor are still live and unchanged before inserting
                if (
                    !mountedRef.current ||
                    startEditor.isDestroyed ||
                    !startEditor.isEditable ||
                    entityKeyRef.current !== startEntityKey ||
                    identityRef.current !== startIdentity
                ) {
                    return;
                }
                startEditor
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
                insertedAny = true;
            }
            if (
                insertedAny &&
                mountedRef.current &&
                !startEditor.isDestroyed &&
                entityKeyRef.current === startEntityKey &&
                identityRef.current === startIdentity
            ) {
                const json = startEditor.getJSON() as RichDoc;
                syncedRef.current = {
                    identity: startIdentity,
                    serialized: JSON.stringify(normalizeRichDoc(json)),
                };
                setEmptyState(isDocEmpty(json));
                changeRef.current?.(json);
            }
        } catch (err) {
            if (
                mountedRef.current &&
                entityKeyRef.current === startEntityKey &&
                identityRef.current === startIdentity
            ) {
                setUploadErr((err as Error).message || '图片上传失败');
            }
        } finally {
            if (mountedRef.current) {
                setUploading(false);
                uploadingChangeRef.current?.(false);
            }
        }
    }

    uploadHandlerRef.current = handleUploadImages;

    if (!editor) return null;

    const runIfReady = (fn: () => void) => {
        if (!editor || editor.isDestroyed || !editor.isEditable || uploading) return;
        fn();
    };

    const showPlaceholder = Boolean(editable && placeholder && emptyState);

    return (
        <div
            className={`prd-rich-box ${autoGrow ? 'prd-rich-autogrow' : ''}`}
            data-readonly={!editable ? 'true' : 'false'}
        >
            {editable && !hideToolbar && (
                <div className="prd-rich-toolbar" role="toolbar" aria-label={label ? `${label}工具栏` : '格式工具栏'}>
                    <button type="button" title="加粗" className={editor.isActive('bold') ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().toggleBold().run())}><Bold size={14} /></button>
                    <button type="button" title="斜体" className={editor.isActive('italic') ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().toggleItalic().run())}><Italic size={14} /></button>
                    <button type="button" title="无序列表" className={editor.isActive('bulletList') ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().toggleBulletList().run())}><List size={14} /></button>
                    <button type="button" title="有序列表" className={editor.isActive('orderedList') ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().toggleOrderedList().run())}><ListOrdered size={14} /></button>
                    <button type="button" title="代码块" className={editor.isActive('codeBlock') ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().toggleCodeBlock().run())}><Code size={14} /></button>
                    <button type="button" title="插入表格" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}><Table2 size={14} />表格</button>
                    {editor.isActive('table') && (
                        <>
                            <button type="button" title="合并单元格" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().mergeCells().run())}><Merge size={14} />合并</button>
                            <button type="button" title="拆分单元格" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().splitCell().run())}><Split size={14} />拆分</button>
                            <button type="button" title="加一行" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().addRowAfter().run())}>+行</button>
                            <button type="button" title="加一列" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().addColumnAfter().run())}>+列</button>
                            <button type="button" title="删除表格" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().deleteTable().run())}><Trash2 size={14} /></button>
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
                    <button type="button" title="撤销" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().undo().run())}><Undo2 size={14} /></button>
                    <button type="button" title="重做" onMouseDown={(e) => e.preventDefault()} onClick={() => runIfReady(() => editor.chain().focus().redo().run())}><Redo2 size={14} /></button>
                </div>
            )}
            {uploading && <p role="status" style={{ margin: '6px 10px', color: '#0369a1', fontSize: 12 }}>正在上传粘贴的图片…</p>}
            {uploadErr && <p role="alert" style={{ margin: '6px 10px', color: '#b91c1c', fontSize: 12 }}>{uploadErr}</p>}
            <div
                className={`prd-rich-content ${autoGrow ? 'prd-rich-content-autogrow' : ''}`}
                data-empty={emptyState ? 'true' : 'false'}
                data-placeholder={showPlaceholder ? placeholder : ''}
            >
                <EditorContent editor={editor} />
            </div>
        </div>
    );
}
