import {useEditorState} from '@tiptap/react';
import type {Editor} from '@tiptap/core';
import {useDialog} from './ui';

type TableInfo={rows:number;columns:number;rowIndex:number;columnIndex:number;header:boolean};

export function currentTableInfo(editor:Editor):TableInfo|null{
    const {$from}=editor.state.selection;
    let tableDepth=-1;
    for(let depth=$from.depth;depth>=0;depth--)if($from.node(depth).type.name==='table'){tableDepth=depth;break;}
    if(tableDepth<0)return null;
    const table=$from.node(tableDepth),firstRow=table.firstChild;
    return {rows:table.childCount,columns:firstRow?.childCount||0,rowIndex:$from.index(tableDepth),columnIndex:$from.index(tableDepth+1),header:firstRow?.firstChild?.type.name==='tableHeader'};
}

export function setColumnAlignment(editor:Editor,align:'left'|'center'|'right'){
    const info=currentTableInfo(editor);if(!info)return false;
    const {$from}=editor.state.selection;
    let tableDepth=-1;for(let depth=$from.depth;depth>=0;depth--)if($from.node(depth).type.name==='table'){tableDepth=depth;break;}
    if(tableDepth<0)return false;
    const table=$from.node(tableDepth),tableStart=$from.before(tableDepth);let transaction=editor.state.tr,changed=false;
    table.forEach((row,rowOffset)=>row.forEach((cell,cellOffset,column)=>{
        if(column!==info.columnIndex||cell.attrs.align===align)return;
        transaction=transaction.setNodeMarkup(tableStart+rowOffset+cellOffset+2,undefined,{...cell.attrs,align});changed=true;
    }));
    if(changed)editor.view.dispatch(transaction);
    return changed;
}

export function ensureHeaderRow(editor:Editor){
    const info=currentTableInfo(editor);
    if(!info||info.rowIndex!==0||info.header)return false;
    return editor.commands.toggleHeaderRow();
}

/** GFM has exactly one header row. Keep row edits and header transfer atomic. */
export function changeTableRows(editor:Editor,action:'addRowBefore'|'addRowAfter'|'deleteRow'){
    return editor.chain().focus()[action]().command(({tr})=>{
        const {$from}=tr.selection;
        let depth=$from.depth;
        while(depth>0&&$from.node(depth).type.name!=='table')depth--;
        if(!depth)return true; // deleting the final row removes the table
        const table=$from.node(depth),start=$from.before(depth);
        table.forEach((row,rowOffset,index)=>row.forEach((cell,cellOffset)=>{
            const type=editor.schema.nodes[index===0?'tableHeader':'tableCell'];
            if(cell.type!==type)tr.setNodeMarkup(start+rowOffset+cellOffset+2,type,cell.attrs);
        }));
        return true;
    }).run();
}

export default function TableToolbar({editor,disabled,onChange}:{editor:Editor;disabled:boolean;onChange:(markdown:string)=>void}){
    const dialog=useDialog();
    const state=useEditorState({editor,selector:({editor})=>{
        const info=currentTableInfo(editor);
        return {info,canAddRow:editor.can().addRowAfter(),canDeleteRow:editor.can().deleteRow(),canAddColumn:editor.can().addColumnAfter(),canDeleteColumn:editor.can().deleteColumn()};
    }});
    if(!state.info)return null;
    const run=async(command:()=>boolean,confirmation?:string)=>{
        if(disabled)return;
        if(confirmation&&!(await dialog.confirm({title:'确认表格操作',message:confirmation,tone:'danger'})))return;
        const before=editor.getMarkdown(),changed=command(),after=editor.getMarkdown();
        if(changed&&after!==before)onChange(after);
    };
    const deletionWarning=state.info.rows===1?'删除最后一行将移除整个表格，是否继续？':undefined;
    const columnWarning=state.info.columns===1?'删除最后一列将移除整个表格，是否继续？':undefined;
    const button=(label:string,command:()=>boolean,enabled=true,confirmation?:string,danger=false)=><button type="button" aria-label={label} title={label} className={danger?'danger':''} disabled={disabled||!enabled} onMouseDown={event=>event.preventDefault()} onClick={()=>void run(command,confirmation)}>{label}</button>;
    return <div className="table-toolbar" role="toolbar" aria-label="表格操作">
        <span className="table-toolbar-label">表格</span>
        <span className="table-toolbar-group" title="首行始终为表头；在表头上方插行时，新行成为表头，原表头转为正文。"><b>行</b>{button('上方插入行',()=>changeTableRows(editor,'addRowBefore'),state.canAddRow)}{button('下方插入行',()=>changeTableRows(editor,'addRowAfter'),state.canAddRow)}{button('删除当前行',()=>changeTableRows(editor,'deleteRow'),state.canDeleteRow,deletionWarning,true)}</span>
        <span className="table-toolbar-group"><b>列</b>{button('左侧插入列',()=>editor.chain().focus().addColumnBefore().run(),state.canAddColumn)}{button('右侧插入列',()=>editor.chain().focus().addColumnAfter().run(),state.canAddColumn)}{button('删除当前列',()=>editor.chain().focus().deleteColumn().run(),state.canDeleteColumn,columnWarning,true)}</span>
        <span className="table-toolbar-group"><b>当前列</b>{button('左对齐',()=>{editor.commands.focus();return setColumnAlignment(editor,'left');})}{button('居中对齐',()=>{editor.commands.focus();return setColumnAlignment(editor,'center');})}{button('右对齐',()=>{editor.commands.focus();return setColumnAlignment(editor,'right');})}</span>
        <span className="table-toolbar-group">{button(state.info.header?'首行为表头':'设为表头行',()=>{editor.commands.focus();return ensureHeaderRow(editor);},state.info.rowIndex===0&&!state.info.header)}{button('删除整个表格',()=>editor.chain().focus().deleteTable().run(),true,'删除整个表格后可使用撤销恢复，是否继续？',true)}</span>
    </div>;
}
