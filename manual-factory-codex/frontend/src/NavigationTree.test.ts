// @vitest-environment jsdom
import {describe,expect,it} from 'vitest';
import {revealInsideTree} from './NavigationTree';

function rect(top:number,bottom:number):DOMRect{
    return {top,bottom,left:0,right:100,width:100,height:bottom-top,x:0,y:top,toJSON:()=>({})};
}

describe('navigation tree positioning',()=>{
    it('scrolls only the tree container when the selected article is below view',()=>{
        const container=document.createElement('div'),root=document.createElement('div'),item=document.createElement('button');
        container.className='tree-scroll';item.className='tree-document active';container.append(root);root.append(item);
        container.scrollTop=40;container.getBoundingClientRect=()=>rect(100,300);item.getBoundingClientRect=()=>rect(330,360);

        revealInsideTree(root);

        expect(container.scrollTop).toBe(100);
    });

    it('does not move the tree when the selected article is already visible',()=>{
        const container=document.createElement('div'),root=document.createElement('div'),item=document.createElement('button');
        container.className='tree-scroll';item.className='tree-document active';container.append(root);root.append(item);
        container.scrollTop=40;container.getBoundingClientRect=()=>rect(100,300);item.getBoundingClientRect=()=>rect(150,180);

        revealInsideTree(root);

        expect(container.scrollTop).toBe(40);
    });
});
