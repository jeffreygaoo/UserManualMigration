// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import HelpCenter from '../HelpCenter';
import {HELP_ARTICLES} from '../content';
import {getHelpArticle} from '../helpIndex';
import type {Actor} from '../../types';

const actor=(role:Actor['role']):Actor=>({id:'u1',username:'tester',role,protected:false});

function mount(props:{role?:Actor['role'];context?:{articleId?:string;sourcePage:string;sourceLabel:string};onBack?:()=>void}){
    (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
    const container=document.createElement('div');document.body.append(container);
    const root=createRoot(container);
    const render=()=>{
        root.render(<HelpCenter actor={actor(props.role??'editor')}
            capabilities={{materialEnabled:false,compatReadonly:false,sourceImportMethods:['local','zip','git']}}
            context={props.context} onBack={props.onBack}/>);
    };
    return {container,render,unmount:async()=>{await act(async()=>root.unmount());container.remove();}};
}

const click=async(container:HTMLElement,text:string)=>{
    const button=Array.from(container.querySelectorAll('button')).find(b=>b.textContent?.includes(text));
    expect(button,`button not found: ${text}`).toBeDefined();
    await act(async()=>{button!.click();await Promise.resolve();});
};

it('renders home with role-based quick start and categories',async()=>{
    const app=mount({role:'viewer'});
    try{
        await act(async()=>app.render());
        expect(app.container.textContent).toContain('只读账户必读');
        expect(app.container.textContent).toContain('认识平台');
        expect(app.container.textContent).toContain('需求规格 PRD');
        expect(app.container.textContent).toContain('常见问题');
        expect(app.container.querySelectorAll('.help-card').length).toBe(10);
    }finally{await app.unmount();}
});

it('opens articles from category list and navigates between related topics',async()=>{
    const app=mount({role:'editor'});
    try{
        await act(async()=>app.render());
        await click(app.container,'快速开始');
        await click(app.container,'编辑者首次使用');
        expect(app.container.querySelector('.help-article-body h1')?.textContent).toBe('编辑者首次使用');
        expect(app.container.textContent).toContain('相关主题');
        await click(app.container,'创建项目（需求规格与用户手册）');
        expect(app.container.querySelector('.help-article-body h1')?.textContent).toContain('创建项目（需求规格与用户手册）');
    }finally{await app.unmount();}
});

it('shows compat-readonly notice on actionable articles',async()=>{
    const container=document.createElement('div');document.body.append(container);
    const root=createRoot(container);
    try{
        (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
        await act(async()=>root.render(<HelpCenter actor={actor('editor')}
            capabilities={{materialEnabled:false,compatReadonly:true,sourceImportMethods:['zip']}}
            context={{articleId:'content-editing',sourcePage:'projects',sourceLabel:'项目手册'}} onBack={()=>{}}/>));
        expect(container.textContent).toContain('兼容回退只读模式');
        expect(container.textContent).toContain('返回项目手册');
    }finally{await act(async()=>root.unmount());container.remove();}
});

it('searches and opens results, honoring the aria-live result count',async()=>{
    const app=mount({role:'admin'});
    try{
        await act(async()=>app.render());
        const input=app.container.querySelector<HTMLInputElement>('#help-search-input');
        expect(input).toBeDefined();
        await act(async()=>{
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'自动保存');
            input!.dispatchEvent(new Event('input',{bubbles:true}));
            await Promise.resolve();
        });
        expect(app.container.textContent).toContain('个相关主题');
        await click(app.container,'自动保存、冲突与恢复');
        expect(app.container.querySelector('.help-article-body h1')?.textContent).toContain('自动保存');
        expect(app.container.querySelector<HTMLInputElement>('#help-search-input')!.value).toBe('');
    }finally{await app.unmount();}
});

it('exports pdf via browser print and cleans up the print root',async()=>{
    const app=mount({role:'admin'});
    const print=vi.fn(()=>{
        const host=document.querySelector('.help-print-host');
        expect(host).not.toBeNull();
        expect(host?.querySelector('.help-print-root')).not.toBeNull();
        expect(host?.textContent).toContain('平台能做什么');
        expect(host?.textContent).toContain('需求规格 PRD');
        expect(host?.textContent).toContain('标准需求库与多级路径管理');
        expect(host?.textContent).toContain('生成任务、快照与下载');
        const tocLinks=Array.from(host!.querySelectorAll<HTMLAnchorElement>('.help-print-toc a'));
        expect(tocLinks.length).toBeGreaterThan(20);
        for(const link of tocLinks){
            expect(link.hash).toMatch(/^#help-print-article-/);
            expect(host?.querySelector(link.hash)).not.toBeNull();
        }
        expect(host?.querySelectorAll('a.help-print-back[href="#help-print-toc"]').length).toBe(tocLinks.length);
        window.dispatchEvent(new Event('afterprint'));
    });
    vi.stubGlobal('print',print);
    try{
        await act(async()=>app.render());
        await click(app.container,'导出 PDF');
        expect(app.container.textContent).toContain('导出帮助 PDF');
        expect(app.container.textContent).toContain('完整帮助手册');
        await click(app.container,'生成打印版');
        document.querySelectorAll('.help-print-host img').forEach(image=>Object.defineProperty(image,'complete',{value:true,configurable:true}));
        for(let i=0;i<50&&!print.mock.calls.length;i++)await new Promise(r=>setTimeout(r,20));
        expect(print).toHaveBeenCalled();
        for(let i=0;i<50&&document.querySelector('.help-print-host');i++)await new Promise(r=>setTimeout(r,20));
        expect(document.querySelector('.help-print-host')).toBeNull();
        expect(document.querySelector('.help-print-root')).toBeNull();
    }finally{await app.unmount();vi.unstubAllGlobals();}
});

it('opens context article on mount',async()=>{
    const app=mount({role:'editor',context:{articleId:'nav-scope',sourcePage:'editor',sourceLabel:'项目编辑器'},onBack:()=>{}});
    try{
        await act(async()=>app.render());
        expect(app.container.querySelector('.help-article-body h1')?.textContent).toBe('目录、模块与交付范围');
        const target=getHelpArticle(HELP_ARTICLES,'nav-scope');
        expect(target?.contexts).toContain('editor.navigation');
    }finally{await app.unmount();}
});
