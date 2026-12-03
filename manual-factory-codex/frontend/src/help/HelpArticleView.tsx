import { useEffect, useRef } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { HelpArticle, HelpCategory } from './helpTypes';
import { HELP_CATEGORIES } from './helpIndex';
import { HelpBlocks } from './helpRender';

const categoryLabels = Object.fromEntries(HELP_CATEGORIES.map(c => [c.id, c.label])) as Record<HelpCategory, string>;
const headingsOf = (article: HelpArticle) => article.content.filter((b): b is Extract<HelpArticle['content'][number], { type: 'heading' }> => b.type === 'heading');

export default function HelpArticleView({ article, related, compatReadonly, onOpen }: {
    article: HelpArticle;
    related: HelpArticle[];
    compatReadonly: boolean;
    onOpen: (articleId: string) => void;
}) {
    const titleRef = useRef<HTMLHeadingElement>(null);
    const headings = headingsOf(article);
    useEffect(() => { titleRef.current?.focus(); }, [article.id]);
    return <div className="help-article">
        <article className="help-article-body" aria-label={`帮助主题：${article.title}`}>
            <span className="eyebrow">{categoryLabels[article.category]}</span>
            <h1 ref={titleRef} tabIndex={-1}>{article.title}</h1>
            <p className="help-article-summary">{article.summary}</p>
            {compatReadonly && !['faq', 'platform'].includes(article.category) && <div className="help-warning"><AlertTriangle size={17}/><span>当前实例处于兼容回退只读模式，以下操作步骤在恢复写入前暂不可执行。</span></div>}
            <HelpBlocks blocks={article.content}/>
            <div className="help-article-related">
                <h2>相关主题</h2>
                <div className="help-links">
                    {related.map(item => <button key={item.id} className="help-link-chip" onClick={() => onOpen(item.id)}>{item.title}</button>)}
                </div>
            </div>
            <p className="help-version" style={{ marginTop: 22 }}>最后更新：{article.updatedAt}</p>
        </article>
        <aside className="help-article-aside" aria-label="文章目录和相关主题">
            {headings.length > 0 && <div>
                <h2>本页目录</h2>
                <nav className="help-toc">{headings.map((heading, index) => <a key={index} href="#help-article-top" onClick={event => {
                    event.preventDefault();
                    titleRef.current?.scrollIntoView({ block: 'start' });
                }}>{heading.text}</a>)}</nav>
            </div>}
            <div>
                <h2>适用角色</h2>
                <div className="help-chips">
                    {article.roles.map(role => <span key={role} className="badge">{role === 'admin' ? '管理员' : role === 'editor' ? '内容编辑' : '只读账户'}</span>)}
                </div>
                {article.roles.includes('admin') && <p style={{ fontSize: 11, color: '#93a394', marginTop: 8 }}><Info size={12} style={{ verticalAlign: -2 }}/> 部分步骤需要管理员权限。</p>}
            </div>
        </aside>
    </div>;
}
