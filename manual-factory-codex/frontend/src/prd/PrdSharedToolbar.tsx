import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { Bold, Code, ImagePlus, Italic, List, ListOrdered, Merge, Redo2, Split, Table2, Trash2, Undo2 } from 'lucide-react';
import { uploadPrdImageFile, type PrdUploadScope } from './prdAssets';

type CellSelectionLike = {
    $anchorCell?: { pos: number };
    $headCell?: { pos: number };
    forEachCell?: (
        fn: (node: { attrs?: { rowspan?: number; colspan?: number } }, pos: number) => void,
    ) => void;
};

function getTableMultiCellSelectionLabel(editor: Editor): string | null {
    const sel = editor.state?.selection as unknown as CellSelectionLike | undefined;
    if (!sel) return null;

    if (sel.$anchorCell && sel.$headCell) {
        if (sel.$anchorCell.pos === sel.$headCell.pos) {
            return null;
        }
        if (typeof sel.forEachCell === 'function') {
            let cellCount = 0;
            const rowStarts = new Set<number>();
            let hasMergedSpan = false;
            sel.forEachCell((node, pos) => {
                cellCount += 1;
                const rowspan = Number(node?.attrs?.rowspan) || 1;
                const colspan = Number(node?.attrs?.colspan) || 1;
                if (rowspan > 1 || colspan > 1) {
                    hasMergedSpan = true;
                }
                try {
                    const $pos = editor.state.doc.resolve(pos);
                    rowStarts.add($pos.before($pos.depth));
                } catch {
                    // ignore resolution errors on synthetic docs
                }
            });
            if (cellCount <= 1) return null;
            const rows = rowStarts.size;
            if (!hasMergedSpan && rows > 0 && cellCount % rows === 0) {
                const cols = cellCount / rows;
                return `已选 ${rows}×${cols} 单元格`;
            }
            return `已选 ${cellCount} 个单元格`;
        }
        const domCount = editor.view?.dom?.querySelectorAll('.selectedCell').length ?? 0;
        if (domCount > 1) {
            return `已选 ${domCount} 个单元格`;
        }
        return '已选多个单元格';
    }

    const domCount = editor.view?.dom?.querySelectorAll('.selectedCell').length ?? 0;
    if (domCount > 1) {
        return `已选 ${domCount} 个单元格`;
    }
    return null;
}

export default function PrdSharedToolbar({
    editor,
    entityKey,
    uploadScope,
    activeSectionLabel,
    disabled = false,
    onUploadingChange,
    rightSlot,
}: {
    editor: Editor | null;
    entityKey?: string;
    uploadScope?: PrdUploadScope;
    activeSectionLabel?: string;
    disabled?: boolean;
    onUploadingChange?: (uploading: boolean) => void;
    rightSlot?: ReactNode;
}) {
    const [, setTick] = useState(0);
    const [uploading, setUploading] = useState(false);
    const [uploadErr, setUploadErr] = useState('');

    const mountedRef = useRef(true);
    const entityKeyRef = useRef(entityKey);
    entityKeyRef.current = entityKey;
    const uploadingChangeRef = useRef(onUploadingChange);
    uploadingChangeRef.current = onUploadingChange;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        setUploadErr('');
    }, [entityKey, editor]);

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const rerender = () => setTick((t) => t + 1);
        editor.on('transaction', rerender);
        editor.on('selectionUpdate', rerender);
        return () => {
            editor.off('transaction', rerender);
            editor.off('selectionUpdate', rerender);
        };
    }, [editor]);

    const liveEditor = editor && !editor.isDestroyed && editor.isEditable !== false ? editor : null;
    const ready = Boolean(liveEditor && !disabled && !uploading);
    const inTable = Boolean(liveEditor && liveEditor.isActive('table'));
    const canApi =
        inTable && ready && liveEditor && typeof liveEditor.can === 'function'
            ? liveEditor.can()
            : null;
    const canMergeCells = canApi ? Boolean(canApi.mergeCells?.()) : ready;
    const canSplitCell = canApi ? Boolean(canApi.splitCell?.()) : ready;
    const canAddRowBefore = canApi ? Boolean(canApi.addRowBefore?.()) : ready;
    const canAddRowAfter = canApi ? Boolean(canApi.addRowAfter?.()) : ready;
    const canDeleteRow = canApi ? Boolean(canApi.deleteRow?.()) : ready;
    const canAddColumnBefore = canApi ? Boolean(canApi.addColumnBefore?.()) : ready;
    const canAddColumnAfter = canApi ? Boolean(canApi.addColumnAfter?.()) : ready;
    const canDeleteColumn = canApi ? Boolean(canApi.deleteColumn?.()) : ready;
    const canDeleteTable = canApi ? Boolean(canApi.deleteTable?.()) : ready;
    const tableSelectionLabel = inTable && liveEditor ? getTableMultiCellSelectionLabel(liveEditor) : null;

    const runCommand = (fn: (ed: Editor) => void) => {
        if (!liveEditor || disabled || uploading) return;
        fn(liveEditor);
    };

    async function handleUploadImage(file: File) {
        if (!liveEditor || !uploadScope || uploading) return;
        const startEntityKey = entityKeyRef.current;
        const startEditor = liveEditor;
        const startScope = uploadScope;

        setUploading(true);
        uploadingChangeRef.current?.(true);
        setUploadErr('');
        try {
            const uploaded = await uploadPrdImageFile(file, startScope);
            // Guard against cross-entity write if user switched entity while uploading
            if (
                !mountedRef.current ||
                startEditor.isDestroyed ||
                !startEditor.isEditable ||
                entityKeyRef.current !== startEntityKey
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
        } catch (err) {
            if (mountedRef.current && entityKeyRef.current === startEntityKey) {
                setUploadErr((err as Error).message || '图片上传失败');
            }
        } finally {
            if (mountedRef.current) {
                setUploading(false);
                uploadingChangeRef.current?.(false);
            }
        }
    }

    const pasteSuffix = uploadScope ? '（支持 Ctrl+V 粘贴截图）' : '';
    const hintText = activeSectionLabel
        ? `当前焦点：${activeSectionLabel}${pasteSuffix}`
        : `点击下方任意章节开始编辑${pasteSuffix}`;

    return (
        <div className="prd-shared-toolbar" role="toolbar" aria-label="共享格式工具栏" data-testid="prd-shared-toolbar">
            <div className="prd-shared-toolbar-main">
                <div className="prd-rich-toolbar prd-shared-toolbar-controls">
                    <button
                        type="button"
                        title="加粗"
                        disabled={!ready}
                        className={liveEditor?.isActive('bold') ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().toggleBold().run())}
                    >
                        <Bold size={14} />
                    </button>
                    <button
                        type="button"
                        title="斜体"
                        disabled={!ready}
                        className={liveEditor?.isActive('italic') ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().toggleItalic().run())}
                    >
                        <Italic size={14} />
                    </button>
                    <button
                        type="button"
                        title="无序列表"
                        disabled={!ready}
                        className={liveEditor?.isActive('bulletList') ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().toggleBulletList().run())}
                    >
                        <List size={14} />
                    </button>
                    <button
                        type="button"
                        title="有序列表"
                        disabled={!ready}
                        className={liveEditor?.isActive('orderedList') ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().toggleOrderedList().run())}
                    >
                        <ListOrdered size={14} />
                    </button>
                    <button
                        type="button"
                        title="代码块"
                        disabled={!ready}
                        className={liveEditor?.isActive('codeBlock') ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().toggleCodeBlock().run())}
                    >
                        <Code size={14} />
                    </button>
                    <button
                        type="button"
                        title="插入表格"
                        disabled={!ready}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                            runCommand((ed) =>
                                ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
                            )
                        }
                    >
                        <Table2 size={14} />表格
                    </button>
                    {uploadScope && (
                        <label
                            title={ready ? '上传并插入图片（也支持在正文直接 Ctrl+V 粘贴截图）' : '请先点击下方编辑区'}
                            style={{ opacity: ready ? 1 : 0.5, pointerEvents: ready ? 'auto' : 'none' }}
                        >
                            <ImagePlus size={14} />插图
                            <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                style={{ display: 'none' }}
                                disabled={!ready}
                                onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) void handleUploadImage(f);
                                }}
                            />
                        </label>
                    )}
                    <button
                        type="button"
                        title="撤销"
                        disabled={!ready}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().undo().run())}
                    >
                        <Undo2 size={14} />
                    </button>
                    <button
                        type="button"
                        title="重做"
                        disabled={!ready}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().redo().run())}
                    >
                        <Redo2 size={14} />
                    </button>
                </div>
                <div className="prd-shared-toolbar-right">
                    <span className="prd-shared-toolbar-hint">{hintText}</span>
                    {rightSlot}
                </div>
            </div>

            {inTable && liveEditor && !disabled && (
                <div className="prd-table-quickbar" data-testid="prd-table-quickbar">
                    <span className="prd-table-quickbar-label">表格快捷操作：</span>
                    {tableSelectionLabel && (
                        <span
                            className="prd-table-selection-badge"
                            data-testid="prd-table-selection-badge"
                        >
                            {tableSelectionLabel}
                        </span>
                    )}
                    <button
                        type="button"
                        disabled={!canMergeCells}
                        title={canMergeCells ? '合并选中的单元格' : '框选多个相邻单元格后可合并'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().mergeCells().run())}
                    >
                        <Merge size={13} />合并单元格
                    </button>
                    <button
                        type="button"
                        disabled={!canSplitCell}
                        title={canSplitCell ? '拆分当前合并单元格' : '仅已合并的单元格可拆分'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().splitCell().run())}
                    >
                        <Split size={13} />拆分单元格
                    </button>
                    <button
                        type="button"
                        disabled={!canAddRowBefore}
                        title={canAddRowBefore ? '上方插行' : '当前位置不可在上方插行'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().addRowBefore().run())}
                    >
                        上方插行
                    </button>
                    <button
                        type="button"
                        disabled={!canAddRowAfter}
                        title={canAddRowAfter ? '下方插行' : '当前位置不可在下方插行'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().addRowAfter().run())}
                    >
                        下方插行
                    </button>
                    <button
                        type="button"
                        disabled={!canDeleteRow}
                        title={canDeleteRow ? '删除当前行' : '当前选区不可删除行'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().deleteRow().run())}
                    >
                        删行
                    </button>
                    <button
                        type="button"
                        disabled={!canAddColumnBefore}
                        title={canAddColumnBefore ? '左侧插列' : '当前位置不可在左侧插列'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().addColumnBefore().run())}
                    >
                        左侧插列
                    </button>
                    <button
                        type="button"
                        disabled={!canAddColumnAfter}
                        title={canAddColumnAfter ? '右侧插列' : '当前位置不可在右侧插列'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().addColumnAfter().run())}
                    >
                        右侧插列
                    </button>
                    <button
                        type="button"
                        disabled={!canDeleteColumn}
                        title={canDeleteColumn ? '删除当前列' : '当前选区不可删除列'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().deleteColumn().run())}
                    >
                        删列
                    </button>
                    <button
                        type="button"
                        className="danger"
                        disabled={!canDeleteTable}
                        title={canDeleteTable ? '删除整个表格' : '当前不可删除表格'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => runCommand((ed) => ed.chain().focus().deleteTable().run())}
                    >
                        <Trash2 size={13} />删表
                    </button>
                </div>
            )}

            {uploadErr && <p role="alert" style={{ margin: '4px 10px 6px', color: '#b91c1c', fontSize: 12 }}>{uploadErr}</p>}
        </div>
    );
}
