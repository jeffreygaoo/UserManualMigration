import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, CircleHelp, Download, Home } from 'lucide-react';
import type { HelpCapabilities, HelpContext, HelpCategory } from './helpTypes';
import type { Actor } from '../types';
import { HELP_ARTICLES } from './content';
import { HELP_CATEGORIES, articlesByCategory, getHelpArticle, helpLastUpdated } from './helpIndex';
import { searchHelp } from './helpSearchUtils';
import HelpHome from './HelpHome';
import HelpArticleView from './HelpArticleView';
import HelpSearch from './HelpSearch';
import HelpPdfExport from './HelpPdfExport';
import './help.css';

type Mode = { kind: 'home' } | { kind: 'category'; category: HelpCategory } | { kind: 'article'; id: string };

export default function HelpCenter({ actor, capabilities, context, onBack }: {
    actor: Actor;
    capabilities: HelpCapabilities;
    context?: HelpContext;
    onBack?: () => void;
}) {
    const [mode, setMode] = useState<Mode>(() => context?.articleId ? { kind: 'article', id: context.articleId } : { kind: 'home' });
    const [query, setQuery] = useState('');
    const [exportOpen, setExportOpen] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);

    const article = mode.kind === 'article' ? getHelpArticle(HELP_ARTICLES, mode.id) : undefined;
    const activeCategory = mode.kind === 'category' ? mode.category : article?.category;
    const results = useMemo(() => searchHelp(HELP_ARTICLES, query, actor.role), [query, actor.role]);
    const searching = query.trim().length > 0;

    useEffect(() => {
        if (context?.articleId) setMode({ kind: 'article', id: context.articleId });
    }, [context?.articleId]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                setMode(current => current.kind === 'home' ? current : { kind: 'home' });
                requestAnimationFrame(() => document.getElementById('help-search-input')?.focus());
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const openArticle = (id: string) => { setMode({ kind: 'article', id }); setQuery(''); };
    const related = article ? article.related.map(id => getHelpArticle(HELP_ARTICLES, id)).filter((item): item is NonNullable<typeof item> => !!item) : [];

    return <div className="help-page">
        <div className="help-heading">
            <div>
                <span className="eyebrow">HELP CENTER</span>
                <h1>使用帮助</h1>
                <p>按角色和任务组织的使用说明，与当前平台版本一致。帮助内容仅提供说明，不执行业务操作。</p>
            </div>
            <div className="help-heading-actions">
                {onBack && <Button_ onClick={onBack}><ArrowLeft size={15}/>返回{context?.sourceLabel || '原页面'}</Button_>}
                <Button_ kind="primary" onClick={() => setExportOpen(true)}><Download size={15}/>导出 PDF</Button_>
            </div>
        </div>
        <div className="help-layout">
            <nav className="help-nav" aria-label="帮助分类">
                <div className="help-nav-buttons">
                    <button className={!activeCategory ? 'selected' : ''} onClick={() => { setMode({ kind: 'home' }); setQuery(''); }}><Home size={15}/>帮助首页</button>
                    {HELP_CATEGORIES.map(category => {
                        const count = articlesByCategory(HELP_ARTICLES, category.id).length;
                        return <button key={category.id} className={activeCategory === category.id ? 'selected' : ''}
                            onClick={() => { setMode({ kind: 'category', category: category.id }); setQuery(''); }}>
                            <BookOpen size={15}/>{category.label}<span className="help-nav-count">{count}</span>
                        </button>;
                    })}
                </div>
            </nav>
            <div className="help-main">
                <HelpSearch query={query} onQueryChange={setQuery} results={results} inputRef={searchRef} onOpen={openArticle} showList={searching}/>
                {searching ? null
                    : mode.kind === 'article' && article
                        ? <HelpArticleView article={article} related={related} compatReadonly={capabilities.compatReadonly} onOpen={openArticle}/>
                        : mode.kind === 'category'
                            ? <CategoryList category={mode.category} onOpen={openArticle}/>
                            : <HelpHome role={actor.role} articles={HELP_ARTICLES} capabilities={capabilities} onOpen={openArticle} onCategory={category => setMode({ kind: 'category', category })}/>}
            </div>
        </div>
        <footer className="help-version" style={{ marginTop: 34, display: 'flex', alignItems: 'center', gap: 6 }}>
            <CircleHelp size={13}/>帮助内容更新至 {helpLastUpdated(HELP_ARTICLES)}，随平台版本一同发布。
        </footer>
        {exportOpen && <HelpPdfExport actor={actor} articles={HELP_ARTICLES} currentArticle={article} onClose={() => setExportOpen(false)}/>}
    </div>;
}

function CategoryList({ category, onOpen }: { category: HelpCategory; onOpen: (id: string) => void }) {
    const meta = HELP_CATEGORIES.find(item => item.id === category);
    const list = articlesByCategory(HELP_ARTICLES, category);
    return <div>
        <section className="help-home-section" aria-label={`${meta?.label}分类下的主题`}>
            <h2>{meta?.label}</h2>
            <p>{meta?.description}</p>
            <div className="help-category-list">
                {list.map(item => <button key={item.id} className="help-category-item" onClick={() => onOpen(item.id)}>
                    <h3>{item.title}</h3>
                    <p>{item.summary}</p>
                </button>)}
            </div>
        </section>
    </div>;
}

function Button_({ children, kind = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: string }) {
    return <button className={`button ${kind}`} {...props}>{children}</button>;
}
