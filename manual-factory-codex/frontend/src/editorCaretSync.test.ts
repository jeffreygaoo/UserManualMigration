// @vitest-environment jsdom
import {it,expect} from 'vitest';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {EditorListBehavior} from './editorListBehavior';

it('uses the visible DOM caret when selectionchange has not reached the editor',()=>{
    const element=document.createElement('div');document.body.append(element);
    const editor=new Editor({element,extensions:[EditorListBehavior,StarterKit],content:'<ol><li><p>first</p></li><li><p>second</p></li><li><p>third</p></li></ol>'});
    try{
        editor.commands.setTextSelection(3);
        const text=editor.view.dom.querySelectorAll('li p')[1].firstChild!;
        const selection=document.getSelection()!,range=document.createRange();range.setStart(text,6);range.collapse(true);selection.removeAllRanges();selection.addRange(range);
        expect(editor.state.selection.from).toBe(3);
        editor.view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
        expect(Array.from(editor.view.dom.querySelectorAll('li')).map(li=>li.textContent)).toEqual(['first','second','','third']);
    }finally{editor.destroy();element.remove();document.getSelection()?.removeAllRanges();}
});
