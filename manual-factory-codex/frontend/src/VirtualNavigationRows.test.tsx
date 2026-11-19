// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import VirtualNavigationRows from './VirtualNavigationRows';
import type {NavigationNode} from './types';
it('bounds mounted rows, reveals selection and preserves manual scroll on ordinary updates',async()=>{
    (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
    vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
    const container=document.createElement('div');container.className='manage-tree';
    Object.defineProperty(container,'clientHeight',{value:400});document.body.append(container);
    vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){return {top:this===container?0:-container.scrollTop,bottom:400,left:0,right:400,width:400,height:400,x:0,y:0,toJSON:()=>({})} as DOMRect;});
    const mount=document.createElement('div');container.append(mount);const root=createRoot(mount);
    const nodes=Array.from({length:1000},(_,i)=>({id:String(i),title:String(i),depth:1,kind:'group',parent_id:null,position:i})) as NavigationNode[];
    const render=(rows:NavigationNode[])=>root.render(<VirtualNavigationRows rows={rows} activeId="900" renderRow={n=><button>{n.title}</button>}/>);
    try{
        await act(async()=>render(nodes));
        expect(container.querySelectorAll('button').length).toBeLessThan(40);
        expect(container.textContent).toContain('900');expect(container.scrollTop).toBeGreaterThan(0);
        await act(async()=>{container.scrollTop=0;container.dispatchEvent(new Event('scroll'));});
        await act(async()=>render([...nodes]));
        expect(container.scrollTop).toBe(0);expect(container.querySelectorAll('button').length).toBeLessThan(40);
    }finally{await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.restoreAllMocks();}
});
