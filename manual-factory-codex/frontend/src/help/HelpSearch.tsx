import { Search } from 'lucide-react';
import type { RefObject } from 'react';
import type { HelpCategory, HelpRole } from './helpTypes';
import { HELP_CATEGORIES } from './helpIndex';
import type { HelpSearchResult } from './helpSearchUtils';

const roleLabels: Record<HelpRole, string> = { admin: '管理员', editor: '内容编辑', viewer: '只读账户' };
const categoryLabels = Object.fromEntries(HELP_CATEGORIES.map(c => [c.id, c.label])) as Record<HelpCategory, string>;

export default function HelpSearch({ query, onQueryChange, results, inputRef, onOpen, showList = true }: {
    query: string;
    onQueryChange: (value: string) => void;
    results: HelpSearchResult[];
    inputRef?: RefObject<HTMLInputElement | null>;
    onOpen: (articleId: string) => void;
    showList?: boolean;
}) {
    return <div>
        <div className="help-searchbar">
            <Search size={16}/>
            <input ref={inputRef} id="help-search-input" type="search" aria-label="搜索帮助" role="searchbox"
                placeholder="搜索帮助主题：例如“导入”“自动保存”“权限”"
                value={query} onChange={event => onQueryChange(event.target.value)}/>
            <kbd>Ctrl</kbd><kbd>K</kbd>
        </div>
        {!showList ? null : <>
            <p className="help-search-count" role="status" aria-live="polite">{`共找到 ${results.length} 个相关主题`}</p>
            {results.length
                ? <div className="help-result-list">
                    {results.map(({ article, snippet }) => <button key={article.id} className="help-result" onClick={() => onOpen(article.id)}>
                        <h3>{article.title}</h3>
                        <span className="help-result-meta">
                            <span>{categoryLabels[article.category]}</span>
                            <span>{article.roles.map(role => roleLabels[role]).join(' / ')}</span>
                        </span>
                        <p>{snippet}</p>
                    </button>)}
                </div>
                : <div className="empty"><div className="empty-icon"><Search size={26}/></div><h3>没有找到匹配的帮助主题</h3>
                    <p>可以换一个关键词，清除筛选浏览全部分类，或联系管理员获取支持。</p>
                    <button className="button" onClick={() => onQueryChange('')}>清除搜索</button></div>}
        </>}
    </div>;
}
