import { ArrowUpRight, BookOpen, GitBranch, ShieldCheck, Upload, type LucideIcon } from 'lucide-react';
import type { HelpArticle, HelpCapabilities, HelpCategory, HelpRole } from './helpTypes';
import { COMMON_TASKS, HELP_CATEGORIES, QUICK_START, articlesByCategory } from './helpIndex';

const roleQuickTitles: Record<HelpRole, string> = { admin: '管理员必读', editor: '编辑者必读', viewer: '只读账户必读' };
const importMethodIcons: Record<string, LucideIcon> = { local: BookOpen, zip: Upload, git: GitBranch };

export default function HelpHome({ role, articles, capabilities, onOpen, onCategory }: {
    role: HelpRole;
    articles: HelpArticle[];
    capabilities: HelpCapabilities;
    onOpen: (articleId: string) => void;
    onCategory: (category: HelpCategory) => void;
}) {
    const quickIds = QUICK_START[role];
    return <div>
        <section className="help-home-section" aria-label="快速开始">
            <h2>{roleQuickTitles[role]}</h2>
            <p>按当前角色推荐的主题，帮助你在几分钟内上手。</p>
            <div className="help-links">
                {quickIds.map(id => {
                    const article = articles.find(a => a.id === id);
                    return article && <button key={id} className="help-link-chip" onClick={() => onOpen(id)}>{article.title}<ArrowUpRight size={13}/></button>;
                })}
            </div>
        </section>
        <section className="help-home-section" aria-label="常用任务">
            <h2>常用任务</h2>
            <p>从标准源到交付，最常见的几个操作直达入口。</p>
            <div className="help-links">
                {COMMON_TASKS.map(task => <button key={task.articleId} className="help-link-chip" onClick={() => onOpen(task.articleId)}>{task.label}<ArrowUpRight size={13}/></button>)}
            </div>
        </section>
        <section className="help-home-section" aria-label="当前部署能力">
            <h2>当前部署支持</h2>
            <div className="help-runtime-note">
                <ShieldCheck size={16}/>
                <span>标准手册源导入方式：</span>
                <span className="help-chips">
                    {capabilities.sourceImportMethods.map(method => {
                        const Icon = importMethodIcons[method] ?? BookOpen;
                        const label = method === 'local' ? '本地目录' : method === 'zip' ? '上传 ZIP' : 'Git 仓库';
                        return <span key={method} className="badge green" style={{ gap: 5, display: 'inline-flex', alignItems: 'center' }}><Icon/>{label}</span>;
                    })}
                </span>
                {capabilities.compatReadonly && <span>当前实例处于兼容只读模式，暂不接受修改。</span>}
            </div>
        </section>
        <section className="help-home-section" aria-label="分类导航">
            <h2>浏览全部分类</h2>
            <div className="help-card-grid">
                {HELP_CATEGORIES.map(category => {
                    const list = articlesByCategory(articles, category.id);
                    return <button key={category.id} className="help-card" onClick={() => onCategory(category.id)}>
                        <h3>{category.label}<span className="help-card-count">{list.length}</span></h3>
                        <p>{category.description}</p>
                    </button>;
                })}
            </div>
        </section>
    </div>;
}
