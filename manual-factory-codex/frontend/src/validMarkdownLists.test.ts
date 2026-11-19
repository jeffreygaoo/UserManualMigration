// @vitest-environment jsdom
import {it,expect} from 'vitest';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Table,TableRow,TableCell,TableHeader} from '@tiptap/extension-table';
import {ValidOrderedList,ValidBulletList} from './validMarkdownLists';
import {EditorListBehavior} from './editorListBehavior';
function make(content:string){return new Editor({extensions:[EditorListBehavior,StarterKit.configure({orderedList:false,bulletList:false}),ValidOrderedList,ValidBulletList,Markdown,Table,TableRow,TableCell,TableHeader],content,contentType:'markdown'});}
for(const marker of ['2. ','- '])it(`gives ${marker} a valid editable paragraph before an independent table`,()=>{
    const source=(marker==='- '?'- Before\n':'')+marker+'\n\n| Field | Meaning |\n| --- | --- |\n| Name | Project name |';
    const editor=make(source);
    expect(()=>editor.state.doc.check()).not.toThrow();
    editor.state.doc.descendants(node=>{if(node.type.name==='listItem')expect(node.firstChild?.type.name).toBe('paragraph');});
    expect(editor.view.dom.querySelector('li > p')).not.toBeNull();
    expect(editor.view.dom.querySelector('li table')).toBeNull();
    const reloaded=make(editor.getMarkdown());
    expect(()=>reloaded.state.doc.check()).not.toThrow();
    expect(reloaded.view.dom.querySelector('li > p')).not.toBeNull();
    editor.destroy();reloaded.destroy();
});
