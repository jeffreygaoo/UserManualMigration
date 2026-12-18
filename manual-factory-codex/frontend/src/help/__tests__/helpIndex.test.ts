import {describe,it,expect} from 'vitest';
import {HELP_ARTICLES} from '../content';
import {HELP_CATEGORIES,collectHelpArticles,getHelpArticle,helpContextTargets,helpLastUpdated,helpVisibleArticles,validateHelpIndex,QUICK_START,COMMON_TASKS} from '../helpIndex';

describe('help index',()=>{
    it('collects groups in order',()=>{
        const groups=[HELP_ARTICLES.slice(0,2),HELP_ARTICLES.slice(2,4)];
        const collected=collectHelpArticles(groups);
        expect(collected.length).toBe(4);
        expect(collected[0].id).toBe(HELP_ARTICLES[0].id);
    });
    it('passes index validation',()=>{
        const problems=validateHelpIndex(HELP_ARTICLES);
        expect(problems).toEqual([]);
    });
    it('has unique article ids and covers every category',()=>{
        const ids=new Set(HELP_ARTICLES.map(a=>a.id));
        expect(ids.size).toBe(HELP_ARTICLES.length);
        for(const category of HELP_CATEGORIES)
            expect(HELP_ARTICLES.some(a=>a.category===category.id)).toBe(true);
        expect(HELP_ARTICLES.length).toBeGreaterThanOrEqual(25);
    });
    it('resolves articles and context targets',()=>{
        expect(getHelpArticle(HELP_ARTICLES,'project-create')?.title).toContain('项目');
        expect(getHelpArticle(HELP_ARTICLES,'missing')).toBeUndefined();
        const targets=helpContextTargets(HELP_ARTICLES);
        expect(targets['projects']).toBe('project-create');
        expect(targets['sources']).toBe('source-import');
        expect(targets['editor.navigation']).toBe('nav-scope');
        expect(targets['editor.exports']).toBe('exports');
        expect(targets['users']).toBe('user-management');
        expect(targets['prd-library']).toBe('prd-library');
        expect(targets['prd-import']).toBe('prd-import');
        expect(targets['project.prd']).toBe('prd-workspace');
        expect(targets['project.prd.delivery']).toBe('prd-delivery');
        expect(targets['prd-dictionary']).toBe('prd-dictionary');
    });
    it('registers the prd category with all core PRD and FAQ articles',()=>{
        expect(HELP_CATEGORIES.some(c=>c.id==='prd')).toBe(true);
        const prdIds=['prd-library','prd-import','prd-workspace','prd-delivery'];
        for(const id of prdIds){
            const article=getHelpArticle(HELP_ARTICLES,id);
            expect(article).toBeDefined();
            expect(article?.category).toBe('prd');
            expect(article?.updatedAt).toBe('2026-12-18');
        }
        for(const id of ['prd-dictionary','faq-prd-delete','faq-prd-delivery-blocked','faq-prd-toc-organize','faq-prd-conflict','faq-prd-heading-depth']){
            const article=getHelpArticle(HELP_ARTICLES,id);
            expect(article).toBeDefined();
            expect(article?.updatedAt).toBe('2026-12-18');
        }
        for(const id of ['prd-library','prd-import','prd-workspace','prd-delivery','prd-dictionary']){
            const article=getHelpArticle(HELP_ARTICLES,id);
            expect(article).toBeDefined();
            expect(article?.updatedAt).toBe('2026-12-18');
            expect(article?.content.some(block=>block.type==='image'&&block.src===`/help/${id}.png`)).toBe(true);
        }
        expect(helpLastUpdated(HELP_ARTICLES)).toBe('2026-12-18');
    });
    it('filters admin topics by role',()=>{
        const viewer=helpVisibleArticles(HELP_ARTICLES,false);
        const admin=helpVisibleArticles(HELP_ARTICLES,true);
        expect(viewer.every(a=>a.category!=='admin')).toBe(true);
        expect(admin.some(a=>a.category==='admin')).toBe(true);
        expect(admin.length).toBe(HELP_ARTICLES.length);
        expect(viewer.length).toBeLessThan(HELP_ARTICLES.length);
    });
    it('computes latest update date',()=>{
        expect(helpLastUpdated(HELP_ARTICLES)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
    it('quick start and common tasks point to existing articles',()=>{
        for(const role of ['admin','editor','viewer'] as const)
            for(const id of QUICK_START[role])
                expect(getHelpArticle(HELP_ARTICLES,id)).toBeDefined();
        for(const task of COMMON_TASKS)
            expect(getHelpArticle(HELP_ARTICLES,task.articleId)).toBeDefined();
    });
    it('keeps deployment, session and delivery guidance aligned with product rules',()=>{
        const text=(id:string)=>getHelpArticle(HELP_ARTICLES,id)!.content.map(block=>
            'items' in block?block.items.join('\n'):'text' in block?block.text:'').join('\n');
        expect(text('deployments')).toContain('Windows 本机部署：支持“本地目录”');
        expect(text('deployments')).not.toContain('Windows 本机部署：支持“本地目录”导入（读取工具运行机器上的 Docusaurus 目录）、“上传 ZIP”');
        expect(text('account-settings')).toContain('当前会话和该账户的其他密码登录会话都会被撤销');
        expect(text('source-delete')).toContain('平台就会拒绝删除');
        expect(text('git-services')).toContain('导入凭据仍在标准源Git导入表单中配置');
        expect(text('exports')).toContain('只读用户可以查看状态并下载已生成文件');
    });
});
