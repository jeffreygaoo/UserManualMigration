import {describe,it,expect} from 'vitest';
import {HELP_ARTICLES} from '../content';
import {blockText,normalizeHelpText,searchHelp} from '../helpSearchUtils';
import {getHelpArticle} from '../helpIndex';

describe('normalizeHelpText',()=>{
    it('lowercases and collapses whitespace',()=>{
        expect(normalizeHelpText('  AutoSave  Save ')).toBe('autosave save');
    });
    it('folds full-width characters',()=>{
        expect(normalizeHelpText('ＡＢＣ：１２３')).toBe('abc:123');
    });
});

describe('blockText',()=>{
    it('flattens blocks to searchable text',()=>{
        const text=blockText([
            {type:'heading',text:'操作步骤'},
            {type:'steps',items:['打开页面','点击导入']},
            {type:'note',title:'提示',text:'保存后生效'},
        ]);
        expect(text).toContain('操作步骤');
        expect(text).toContain('点击导入');
        expect(text).toContain('提示 保存后生效');
    });
});

describe('searchHelp',()=>{
    it('matches Chinese substring in title',()=>{
        const results=searchHelp(HELP_ARTICLES,'导入');
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].article.title).toContain('导入标准手册源');
    });
    it('is case-insensitive for English tokens',()=>{
        const results=searchHelp(HELP_ARTICLES,'autosave');
        expect(results.some(r=>r.article.id==='autosave')).toBe(true);
    });
    it('matches multiple keywords with AND semantics',()=>{
        const results=searchHelp(HELP_ARTICLES,'目录 移动');
        expect(results.some(r=>r.article.id==='article-management')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'目录 完全不存在的词组xyz')).toEqual([]);
    });
    it('ranks role-fitting articles within the same score and returns no results for garbage',()=>{
        const results=searchHelp(HELP_ARTICLES,'用户管理','admin');
        expect(results[0].article.id).toBe('user-management');
        expect(searchHelp(HELP_ARTICLES,'量子纠缠超导体')).toEqual([]);
    });
    it('produces a snippet containing the token',()=>{
        const results=searchHelp(HELP_ARTICLES,'冲突');
        expect(results[0].snippet.length).toBeGreaterThan(0);
    });
    it('returns empty for blank query',()=>{
        expect(searchHelp(HELP_ARTICLES,'   ')).toEqual([]);
    });
    it('finds articles by summary keyword even when title differs',()=>{
        const results=searchHelp(HELP_ARTICLES,'灰色按钮');
        expect(results.some(r=>r.article.id==='faq-permissions')).toBe(true);
        expect(getHelpArticle(HELP_ARTICLES,'faq-permissions')).toBeDefined();
    });
    it('finds PRD articles by latest feature keywords',()=>{
        expect(searchHelp(HELP_ARTICLES,'整理章节层级').some(r=>r.article.id==='prd-workspace')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'整理章节层级').some(r=>r.article.id==='faq-prd-toc-organize')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'移除本层').some(r=>r.article.id==='prd-workspace')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'批量删除').some(r=>r.article.id==='prd-library')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'批量删除').some(r=>r.article.id==='faq-prd-delete')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'合并碎片').some(r=>r.article.id==='prd-import')).toBe(true);
        expect(searchHelp(HELP_ARTICLES,'返回评审交付').some(r=>r.article.id==='prd-delivery')).toBe(true);
    });
});
