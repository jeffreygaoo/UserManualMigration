// @vitest-environment jsdom
import {describe,expect,it} from 'vitest';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Table,TableCell,TableHeader,TableRow} from '@tiptap/extension-table';
import {currentTableInfo,ensureHeaderRow,setColumnAlignment,changeTableRows} from './TableToolbar';

const source='| 名称 | 说明 |\n| :--- | ---: |\n| 页面上传 | 使用便捷 |\n| 工具上传 | 稳定高效 |';

function makeEditor(markdown=source){
    return new Editor({extensions:[StarterKit,Markdown,Table.configure({resizable:false}),TableRow,TableHeader,TableCell],content:markdown,contentType:'markdown' as never});
}

function selectText(editor:Editor,text:string){
    let position=-1;
    editor.state.doc.descendants((node,pos)=>{if(position<0&&node.isText&&node.text?.includes(text))position=pos+node.text.indexOf(text);});
    if(position<0)throw Error('未找到表格文字：'+text);
    editor.commands.setTextSelection(position);
}

function tableShape(editor:Editor){
    const table=editor.state.doc.firstChild!;
    return {rows:table.childCount,columns:table.firstChild?.childCount||0};
}

describe('visual table editing',()=>{
    it('transfers the header atomically when inserting above it and preserves the shape on reload',()=>{
        const editor=makeEditor();selectText(editor,'名称');
        expect(changeTableRows(editor,'addRowBefore')).toBe(true);
        const table=editor.state.doc.firstChild!;
        expect(table.childCount).toBe(4);
        expect(table.child(0).child(0).type.name).toBe('tableHeader');
        expect(table.child(1).child(0).type.name).toBe('tableCell');
        const restored=makeEditor(editor.getMarkdown());expect(tableShape(restored)).toEqual({rows:4,columns:2});
        expect(restored.state.doc.firstChild?.textContent).toBe(table.textContent);
        editor.commands.undo();expect(tableShape(editor)).toEqual({rows:3,columns:2});
        expect(editor.state.doc.firstChild?.firstChild?.textContent).toBe('名称说明');
        restored.destroy();editor.destroy();
    });
    it('promotes the next row when deleting the header without adding a phantom row',()=>{
        const editor=makeEditor();selectText(editor,'名称');
        expect(changeTableRows(editor,'deleteRow')).toBe(true);
        expect(editor.state.doc.firstChild?.firstChild?.firstChild?.type.name).toBe('tableHeader');
        const restored=makeEditor(editor.getMarkdown());expect(tableShape(restored)).toEqual({rows:2,columns:2});
        expect(restored.state.doc.firstChild?.textContent).toContain('页面上传');
        restored.destroy();editor.destroy();
    });
    it('adds and removes rows and columns without leaving Markdown table syntax',()=>{
        const editor=makeEditor();selectText(editor,'使用便捷');
        expect(currentTableInfo(editor)).toMatchObject({rows:3,columns:2,rowIndex:1,columnIndex:1,header:true});
        expect(editor.commands.addRowAfter()).toBe(true);
        selectText(editor,'使用便捷');expect(editor.commands.addColumnAfter()).toBe(true);
        expect(tableShape(editor)).toEqual({rows:4,columns:3});
        selectText(editor,'使用便捷');expect(editor.commands.deleteRow()).toBe(true);
        selectText(editor,'稳定高效');expect(editor.commands.deleteColumn()).toBe(true);
        expect(tableShape(editor)).toEqual({rows:3,columns:2});
        const markdown=editor.getMarkdown();
        expect(markdown).toMatch(/\|[^\n]+\|[^\n]+\|/);
        const restored=makeEditor(markdown);expect(tableShape(restored)).toEqual({rows:3,columns:2});
        expect(restored.getMarkdown()).toBe(markdown);
        restored.destroy();editor.destroy();
    });

    it('persists cell alignment and escaped pipes through a Markdown round trip',()=>{
        const editor=makeEditor();selectText(editor,'页面上传');
        expect(setColumnAlignment(editor,'center')).toBe(true);
        editor.commands.insertContent(' A|B');
        const markdown=editor.getMarkdown();
        expect(markdown).toContain('A\\|B');
        const restored=makeEditor(markdown);
        expect(restored.getMarkdown()).toBe(markdown);
        selectText(restored,'A|B');expect(currentTableInfo(restored)?.columnIndex).toBe(0);
        const firstCell=restored.state.doc.firstChild?.firstChild?.firstChild;
        expect(firstCell?.attrs.align).toBe('center');
        restored.destroy();editor.destroy();
    });

    it('repairs a missing first-row header without allowing a standard header to be removed',()=>{
        const editor=makeEditor();selectText(editor,'名称');
        expect(currentTableInfo(editor)?.rowIndex).toBe(0);
        expect(editor.commands.toggleHeaderRow()).toBe(true);
        expect(currentTableInfo(editor)?.header).toBe(false);
        expect(ensureHeaderRow(editor)).toBe(true);
        expect(currentTableInfo(editor)?.header).toBe(true);
        expect(ensureHeaderRow(editor)).toBe(false);
        editor.destroy();
    });

    it('uses Tab to append a row from the last cell and supports undo and redo',()=>{
        const editor=makeEditor();selectText(editor,'稳定高效');
        const event=new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});
        editor.view.dom.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(tableShape(editor).rows).toBe(4);
        expect(editor.commands.undo()).toBe(true);expect(tableShape(editor).rows).toBe(3);
        expect(editor.commands.redo()).toBe(true);expect(tableShape(editor).rows).toBe(4);
        editor.destroy();
    });

    it('deletes the complete table and restores it with undo',()=>{
        const editor=makeEditor();selectText(editor,'页面上传');
        expect(editor.commands.deleteTable()).toBe(true);
        expect(editor.getJSON().content?.some(node=>node.type==='table')).toBe(false);
        expect(editor.commands.undo()).toBe(true);
        expect(editor.getJSON().content?.some(node=>node.type==='table')).toBe(true);
        editor.destroy();
    });
});
