// 文章编辑器列表交互行为（docs/EDITOR_LIST_DESIGN.md §2/§3）。
// 高优先级快捷键扩展：拦截列表项的 Backspace / Enter / Tab / Shift-Tab，
// 修正 StarterKit ListKeymap 在中间项上"提升出列表导致拆分、重复编号"的问题。
// 仅集中定义上下文判断、缩进／提升、起点删除与显式接续命令；RichEditor 只负责安装。
import { Extension, type CommandProps, type Editor } from '@tiptap/core';
import { joinTextblockBackward, liftEmptyBlock } from '@tiptap/pm/commands';
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';

interface ListContext {
    /** 当前 listItem 节点 */
    item: PMNode;
    /** listItem 的绝对起点 */
    itemPos: number;
    /** 当前项在所属列表中的序号（0 起） */
    itemIndex: number;
    /** 是否有前一个同级项 */
    hasPrev: boolean;
    /** 光标是否位于项目首个文本段落起点（软换行行首不算） */
    atItemStart: boolean;
    /** 项目是否仅含一个空段落 */
    isEmpty: boolean;
    /** 所属列表的绝对起点与终点 */
    listPos: number;
    listEnd: number;
    listType: string;
    /** 列表起始编号（无序列表为 1） */
    startAttr: number;
    /** 列表是否为文档顶层块 */
    isTopList: boolean;
}

const ORDERED_LIST = 'orderedList';
const BULLET_LIST = 'bulletList';
const LIST_ITEM = 'listItem';

function isListNode(node: PMNode | null | undefined): boolean {
    return !!node && (node.type.name === ORDERED_LIST || node.type.name === BULLET_LIST);
}

/** 光标所在列表项上下文；非列表文本上下文返回 null。 */
function resolveListContext(state: EditorState): ListContext | null {
    const { $from } = state.selection;
    if (!$from.parent.isTextblock) return null;
    let itemDepth = 0;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
        if ($from.node(depth).type.name === LIST_ITEM) { itemDepth = depth; break; }
    }
    if (!itemDepth) return null;
    const listDepth = itemDepth - 1;
    const list = $from.node(listDepth);
    if (!isListNode(list)) return null;
    const item = $from.node(itemDepth);
    const itemIndex = $from.index(listDepth);
    const firstChild = item.childCount > 0 ? item.child(0) : null;
    const listPos = $from.before(listDepth);
    return {
        item,
        itemPos: $from.before(itemDepth),
        itemIndex,
        hasPrev: itemIndex > 0,
        atItemStart: $from.parentOffset === 0 && $from.index(itemDepth) === 0 && $from.parent.type.name === 'paragraph',
        isEmpty: item.childCount === 1 && firstChild?.type.name === 'paragraph' && firstChild.content.size === 0,
        listPos,
        listEnd: listPos + list.nodeSize,
        listType: list.type.name,
        startAttr: Number(list.attrs.start ?? 1),
        isTopList: listDepth === 1,
    };
}

/** 选区是否跨越多个列表项（含一端在列表外的情况）。 */
function selectionSpansMultipleItems(state: EditorState): boolean {
    const { from, to, $anchor } = state.selection;
    if (from === to) return false;
    if (!$anchor.parent.isTextblock) return true;
    const ctxA = resolveListContextOf(state, from);
    const ctxB = resolveListContextOf(state, to);
    if (!ctxA || !ctxB) return true;
    return ctxA.itemPos !== ctxB.itemPos;
}

function resolveListContextOf(state: EditorState, pos: number): { itemPos: number } | null {
    try {
        const $pos = state.doc.resolve(pos);
        for (let depth = $pos.depth; depth > 0; depth -= 1) {
            if ($pos.node(depth).type.name === LIST_ITEM) return { itemPos: $pos.before(depth) };
        }
        return null;
    } catch { return null; }
}

/** 光标是否位于表格单元格内（Tab 保留表格导航）。 */
function insideTable(state: EditorState): boolean {
    const { $from } = state.selection;
    for (let depth = 1; depth <= $from.depth; depth += 1) {
        const name = $from.node(depth).type.name;
        if (name === 'tableCell' || name === 'tableHeader' || name === 'table') return true;
    }
    return false;
}

/**
 * 衔接区域内因拆分／删除边界产生的相邻同类型、同起始编号的列表片段（§3）。
 * 只在同一事务内、指定区域中执行，不跨块合并，也不改写导入的独立列表。
 */
function joinAdjacentFragments(tr: CommandProps['tr'], from: number, to: number) {
    for (let pass = 0; pass < 8; pass += 1) {
        let joined = false;
        const end = Math.min(to, tr.doc.content.size);
        tr.doc.nodesBetween(Math.max(0, from), end, (node, pos) => {
            if (joined) return false;
            if (!isListNode(node)) return true;
            const boundary = pos + node.nodeSize;
            if (boundary >= end) return true;
            const next = tr.doc.nodeAt(boundary);
            if (!next || next.type !== node.type || Number(next.attrs.start ?? 1) !== Number(node.attrs.start ?? 1)) return true;
            tr.join(boundary);
            joined = true;
            return false;
        });
        if (!joined) break;
    }
}

/** 在链式命令中衔接指定列表区域（位置映射到当前事务）。 */
function joinFragmentsAt(listPos: number, listEnd: number) {
    return ({ tr }: CommandProps) => {
        const from = tr.mapping.map(listPos);
        const to = tr.mapping.map(listEnd, -1);
        joinAdjacentFragments(tr, from, to);
        return true;
    };
}

/**
 * 顶层项目退出列表（Enter 空项／Shift-Tab）后，后续片段按顺延重编号（§2 后续项目保留其顺序）：
 * 退出项让出编号，剩余片段起始编号 = 原起始 + 退出项序号，使编辑器与刷新后显示一致。
 * 仅识别同一事务中产生、紧随其后且起始编号与原列表相同的片段。
 */
function continueNumbering(listType: string, startAttr: number, itemIndex: number) {
    return ({ tr }: CommandProps) => {
        if (listType !== ORDERED_LIST) return true;
        const expected = startAttr + itemIndex;
        if (expected <= 1) return true;
        const { $from } = tr.selection;
        if (!$from.parent.isTextblock) return true;
        // 从光标所在块向后扫描：退出项的子列表属于其内容，越过；遇到段落等普通块即止
        let pos = $from.before() + $from.parent.nodeSize;
        while (pos < tr.doc.content.size) {
            const node = tr.doc.nodeAt(pos);
            if (!node) break;
            if (node.type.name === listType) {
                if (Number(node.attrs.start ?? 1) === startAttr && expected !== startAttr)
                    tr.setNodeMarkup(pos, undefined, { ...node.attrs, start: expected });
                break;
            }
            if (!isListNode(node)) break;
            pos += node.nodeSize;
        }
        return true;
    };
}

/**
 * 子项提升一级后，随行提升的余项片段成为提升项的子列表，按 §3 独立从 1 编号。
 */
function normalizeLiftedChildList(listType: string, startAttr: number) {
    return ({ tr }: CommandProps) => {
        if (listType !== ORDERED_LIST || startAttr === 1) return true;
        const { $from } = tr.selection;
        for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name !== LIST_ITEM) continue;
            const contentStart = $from.start(depth);
            $from.node(depth).forEach((child, offset, index) => {
                if (index === 0 || child.type.name !== listType) return;
                if (Number(child.attrs.start ?? 1) !== startAttr) return;
                // 位置基于当前事务文档（tr.selection），不能再经过 tr.mapping
                tr.setNodeMarkup(contentStart + offset, undefined, { ...child.attrs, start: 1 });
            });
            return true;
        }
        return true;
    };
}

/** Backspace：项目首个文本段落起点的层级语义（§2）。 */
function handleBackspace(editor: Editor): boolean {
    if (!editor.isEditable) return false;
    const { state } = editor;
    if (!state.selection.empty) return false;
    const ctx = resolveListContext(state);
    if (!ctx || !ctx.atItemStart) return false;
    const chain = editor.chain().focus();
    if (ctx.isEmpty) {
        // 空项：删除本项并衔接剩余片段；唯一项时列表自然消失
        const cursorAnchor = ctx.itemPos;
        return chain.command(({ tr, dispatch }) => {
            if (dispatch) {
                tr.delete(ctx.itemPos, ctx.itemPos + ctx.item.nodeSize);
                joinAdjacentFragments(tr, tr.mapping.map(ctx.listPos), tr.mapping.map(ctx.listEnd, -1));
                tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(cursorAnchor)), -1));
            }
            return true;
        }).run();
    }
    if (!ctx.isTopList) {
        // 子项起点：提升一级，衔接被拆开的子列表片段；随行余项独立从 1 编号
        return chain.liftListItem(LIST_ITEM)
            .command(joinFragmentsAt(ctx.listPos, ctx.listEnd))
            .command(normalizeLiftedChildList(ctx.listType, ctx.startAttr))
            .run();
    }
    if (ctx.hasPrev) {
        // 顶层非首项：与前项合并，保留当前及下级内容；无法安全拼接文本时按项目级合并
        return chain.command(({ state: inner, dispatch, tr }) => {
            if (dispatch) {
                if (!joinTextblockBackward(inner, dispatch))
                    tr.join(ctx.itemPos);
            }
            return true;
        }).run();
    }
    // 顶层首项：退出列表
    return chain.liftListItem(LIST_ITEM).run();
}

/** Enter：空项的层级语义（§2）。 */
function handleEnter(editor: Editor): boolean {
    if (!editor.isEditable) return false;
    const { state } = editor;
    if (!state.selection.empty) return false;
    const ctx = resolveListContext(state);
    if (!ctx || !ctx.isEmpty) return false;
    const chain = editor.chain().focus();
    if (ctx.isTopList) {
        // 空顶层项：退出列表产生普通段落（同 PM 基础 liftEmptyBlock 语义），
        // 后续片段在同一事务内按顺延重编号，保证编辑器与刷新后显示一致
        return chain.command(({ state, dispatch }) => {
            if (dispatch) liftEmptyBlock(state, dispatch);
            return true;
        })
            .command(joinFragmentsAt(ctx.listPos, ctx.listEnd))
            .command(continueNumbering(ctx.listType, ctx.startAttr, ctx.itemIndex))
            .run();
    }
    // 空子项：提升一级，而不是退出全部列表
    return chain.liftListItem(LIST_ITEM)
        .command(joinFragmentsAt(ctx.listPos, ctx.listEnd))
        .command(normalizeLiftedChildList(ctx.listType, ctx.startAttr))
        .run();
}

/** Tab：无合法前项或跨项选区时消费按键，保持结构（§2）。 */
function handleTab(editor: Editor): boolean {
    if (!editor.isEditable) return false;
    const { state } = editor;
    if (insideTable(state)) return false;
    const ctx = resolveListContext(state);
    if (!ctx) return false;
    if (selectionSpansMultipleItems(state)) return true;
    if (!ctx.hasPrev) return true;
    return false; // 默认 sinkListItem
}

/** Shift-Tab：提升一级；顶层项目转普通段落并衔接片段、保持后续编号。 */
function handleShiftTab(editor: Editor): boolean {
    if (!editor.isEditable) return false;
    const { state } = editor;
    if (insideTable(state)) return false;
    const ctx = resolveListContext(state);
    if (!ctx) return false;
    if (selectionSpansMultipleItems(state)) return true;
    const chain = editor.chain().focus().liftListItem(LIST_ITEM)
        .command(joinFragmentsAt(ctx.listPos, ctx.listEnd));
    if (ctx.isTopList)
        return chain.command(continueNumbering(ctx.listType, ctx.startAttr, ctx.itemIndex)).run();
    // 子项提升一级：随行余项独立从 1 编号
    return chain.command(normalizeLiftedChildList(ctx.listType, ctx.startAttr)).run();
}

export interface ListActionAvailability { can: boolean; reason: string }

/** 工具栏“增加缩进”可用性（与 Tab 同规则）。 */
export function indentAvailability(editor: Editor): ListActionAvailability {
    if (!editor.isEditable) return { can: false, reason: '当前为只读模式' };
    if (insideTable(editor.state)) return { can: false, reason: '表格内通过表格结构调整层级' };
    const ctx = resolveListContext(editor.state);
    if (!ctx) return { can: false, reason: '仅列表内可调整缩进' };
    if (selectionSpansMultipleItems(editor.state)) return { can: false, reason: '选区跨越多个列表项，请先定位到单项' };
    if (!ctx.hasPrev) return { can: false, reason: '没有前一个同级项目，无法下沉' };
    return { can: true, reason: '' };
}

/** 工具栏“减少缩进”可用性（与 Shift-Tab 同规则）。 */
export function outdentAvailability(editor: Editor): ListActionAvailability {
    if (!editor.isEditable) return { can: false, reason: '当前为只读模式' };
    if (insideTable(editor.state)) return { can: false, reason: '表格内通过表格结构调整层级' };
    const ctx = resolveListContext(editor.state);
    if (!ctx) return { can: false, reason: '仅列表内可调整缩进' };
    if (selectionSpansMultipleItems(editor.state)) return { can: false, reason: '选区跨越多个列表项，请先定位到单项' };
    return { can: true, reason: '' };
}

/** 光标所在列表是否与前一个紧邻同类型列表可显式接续（§3）。 */
export function continuePreviousListAvailability(editor: Editor): ListActionAvailability {
    if (!editor.isEditable) return { can: false, reason: '当前为只读模式' };
    const { state } = editor;
    const ctx = resolveListContext(state);
    if (!ctx) return { can: false, reason: '仅列表内可接续前一列表' };
    const $listPos = state.doc.resolve(ctx.listPos);
    const prev = $listPos.nodeBefore;
    if (!prev || prev.type.name !== ctx.listType) return { can: false, reason: '前面没有紧邻的同类型列表' };
    return { can: true, reason: '' };
}

/** 工具栏“增加缩进”：与 Tab 相同命令。 */
export function indentSelection(editor: Editor): boolean {
    if (!indentAvailability(editor).can) return false;
    return editor.chain().focus().sinkListItem(LIST_ITEM).run();
}

/** 工具栏“减少缩进”：与 Shift-Tab 相同命令。 */
export function outdentSelection(editor: Editor): boolean {
    if (!outdentAvailability(editor).can) return false;
    return handleShiftTab(editor);
}

/** “接续前一列表”：仅紧邻且结构兼容时可用，可撤销。 */
export function continuePreviousList(editor: Editor): boolean {
    if (!continuePreviousListAvailability(editor).can) return false;
    const ctx = resolveListContext(editor.state);
    if (!ctx) return false;
    return editor.chain().focus().command(({ tr }) => {
        tr.join(tr.mapping.map(ctx.listPos));
        return true;
    }).run();
}

/** 供测试与诊断使用的上下文判断。 */
export function listContextOf(state: EditorState): ListContext | null {
    return resolveListContext(state);
}

export const EditorListBehavior = Extension.create({
    name: 'editorListBehavior',
    priority: 1000,
    addProseMirrorPlugins() {
        // Let the browser perform normal focus navigation for exactly one Tab.
        // Returning true here bypasses the list keymap without preventing Tab's default.
        let leaveOnTab=false;
        return [new Plugin({
            props:{handleDOMEvents:{
                keydown:(view,event)=>{
                    if(event.isComposing||view.composing||!view.editable){leaveOnTab=false;return false;}
                    // Native clicks/Home/End can update the DOM selection before
                    // selectionchange reaches ProseMirror. Commands must use the
                    // visible caret, rather than the previous list item's position.
                    if(['Enter','Backspace','Tab'].includes(event.key)&&view.state.selection instanceof TextSelection){
                        const selection=view.dom.ownerDocument.getSelection();
                        if(selection?.anchorNode&&selection.focusNode&&view.dom.contains(selection.anchorNode)&&view.dom.contains(selection.focusNode)){
                            try{
                                const anchor=view.posAtDOM(selection.anchorNode,selection.anchorOffset),head=view.posAtDOM(selection.focusNode,selection.focusOffset);
                                if(anchor!==view.state.selection.anchor||head!==view.state.selection.head){
                                    const next=TextSelection.between(view.state.doc.resolve(anchor),view.state.doc.resolve(head));
                                    view.dispatch(view.state.tr.setSelection(next));
                                }
                            }catch{ /* Ignore detached DOM nodes while the view is updating. */ }
                        }
                    }
                    if(event.key==='Escape'&&resolveListContext(view.state)){
                        leaveOnTab=true;event.preventDefault();return true;
                    }
                    if(event.key==='Tab'&&leaveOnTab&&!event.ctrlKey&&!event.altKey&&!event.metaKey){
                        leaveOnTab=false;return true;
                    }
                    if(!['Shift','Control','Alt','Meta'].includes(event.key))leaveOnTab=false;
                    return false;
                },
                mousedown:()=>{leaveOnTab=false;return false;},
                blur:()=>{leaveOnTab=false;return false;},
                compositionstart:()=>{leaveOnTab=false;return false;},
            }},
            view:()=>({update:(view,previous)=>{
                if(!view.state.selection.eq(previous.selection)||!view.state.doc.eq(previous.doc))leaveOnTab=false;
            }}),
        })];
    },
    addKeyboardShortcuts() {
        return {
            Backspace: ({ editor }) => handleBackspace(editor),
            'Mod-Backspace': ({ editor }) => handleBackspace(editor),
            Enter: ({ editor }) => handleEnter(editor),
            Tab: ({ editor }) => handleTab(editor),
            'Shift-Tab': ({ editor }) => handleShiftTab(editor),
        };
    },
});
