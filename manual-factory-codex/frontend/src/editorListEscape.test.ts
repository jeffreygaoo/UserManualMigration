// @vitest-environment jsdom
import {it,expect} from 'vitest';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {EditorListBehavior} from './editorListBehavior';
function setup(){
    const editor=new Editor({extensions:[EditorListBehavior,StarterKit],content:'<ol><li><p>First</p></li><li><p>Second</p></li></ol>'});
    editor.commands.setTextSelection(3);
    const key=(key:string)=>{const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});editor.view.dom.dispatchEvent(event);return event;};
    return {editor,key};
}
it('Escape releases exactly one Tab without changing the list',()=>{
    const {editor,key}=setup(),before=editor.getJSON();
    expect(key('Tab').defaultPrevented).toBe(true);
    key('Escape');expect(key('Tab').defaultPrevented).toBe(false);
    expect(key('Tab').defaultPrevented).toBe(true);
    expect(editor.getJSON()).toEqual(before);editor.destroy();
});
it('mouse interaction, blur and other keys cancel the pending escape',()=>{
    const {editor,key}=setup();
    for(const type of ['mousedown','blur','compositionstart']){
        key('Escape');editor.view.someProp('handleDOMEvents',handlers=>{
            const handle=handlers[type as 'mousedown'|'blur'|'compositionstart'];
            handle?.(editor.view,new Event(type) as never);return false;
        });
        expect(key('Tab').defaultPrevented).toBe(true);
    }
    key('Escape');key('ArrowRight');expect(key('Tab').defaultPrevented).toBe(true);
    editor.destroy();
});
