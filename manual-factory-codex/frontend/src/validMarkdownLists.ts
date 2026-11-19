import {OrderedList,BulletList} from '@tiptap/extension-list';
import type {JSONContent} from '@tiptap/core';

/** Markdown list parsers can return empty listItems without their required paragraph. */
function validItems(value:JSONContent|JSONContent[]):JSONContent|JSONContent[]{
    if(Array.isArray(value))return value.map(node=>validItems(node) as JSONContent);
    const node={...value};
    if(node.content)node.content=node.content.map(child=>validItems(child) as JSONContent);
    if(node.type==='listItem'&&node.content?.[0]?.type!=='paragraph')
        node.content=[{type:'paragraph'},...(node.content||[])];
    return node;
}
export const ValidOrderedList=OrderedList.extend({
    parseMarkdown(token,helpers){return validItems(this.parent!(token,helpers));},
});
export const ValidBulletList=BulletList.extend({
    parseMarkdown(token,helpers){return validItems(this.parent!(token,helpers));},
});
