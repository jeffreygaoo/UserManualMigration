import type { HelpArticle, HelpCategory, HelpRole } from './helpTypes';

export const HELP_CATEGORIES: { id: HelpCategory; label: string; description: string }[] = [
    { id: 'platform', label: '认识平台', description: '平台能做什么、内容如何流转、角色与数据边界' },
    { id: 'getting-started', label: '快速开始', description: '按角色的首次使用路径与完整工作流' },
    { id: 'prd', label: '需求规格 PRD', description: '标准需求库、Word 需规导入、项目 PRD 工作台与冻结 Word 交付' },
    { id: 'sources', label: '标准手册源', description: '导入方式、工程要求、基线与删除' },
    { id: 'projects', label: '项目管理', description: '统一项目管理、双工作区开通、成员与项目配置' },
    { id: 'editor', label: '编辑工作台', description: '目录、内容编辑、自动保存与版本对照' },
    { id: 'tools', label: '内容工具', description: '批量替换、图片、外链与 AI 写作' },
    { id: 'delivery', label: '检查与交付', description: '交付前检查、生成任务与历史下载' },
    { id: 'admin', label: '管理与配置', description: '用户、字典管理、模板、Git 与 AI 服务配置' },
    { id: 'faq', label: '常见问题', description: '常见疑问、PRD 排障与失败处理' },
];

export const HELP_CATEGORY_IDS = HELP_CATEGORIES.map(c => c.id);

export const QUICK_START: Record<HelpRole, string[]> = {
    admin: ['platform-overview', 'admin-quickstart', 'prd-dictionary', 'source-import', 'user-management'],
    editor: ['editor-quickstart', 'project-create', 'prd-workspace', 'content-editing', 'exports'],
    viewer: ['viewer-quickstart', 'data-safety', 'faq-permissions'],
};

export const COMMON_TASKS: { label: string; articleId: string }[] = [
    { label: '创建项目与工作区', articleId: 'project-create' },
    { label: '维护标准需求库', articleId: 'prd-library' },
    { label: 'Word 需规导入入库', articleId: 'prd-import' },
    { label: '编写项目 PRD 与目录', articleId: 'prd-workspace' },
    { label: '编辑手册文章内容', articleId: 'content-editing' },
    { label: '生成交付文件', articleId: 'exports' },
];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function collectHelpArticles(groups: HelpArticle[][]): HelpArticle[] {
    return groups.flat();
}

export function getHelpArticle(articles: HelpArticle[], id: string): HelpArticle | undefined {
    return articles.find(a => a.id === id);
}

export function helpContextTargets(articles: HelpArticle[]): Record<string, string> {
    const targets: Record<string, string> = {};
    for (const article of articles)
        for (const context of article.contexts)
            if (!(context in targets)) targets[context] = article.id;
    return targets;
}

export function articlesByCategory(articles: HelpArticle[], category: HelpCategory): HelpArticle[] {
    return articles.filter(a => a.category === category);
}

export function helpLastUpdated(articles: HelpArticle[]): string {
    return articles.reduce((latest, a) => a.updatedAt > latest ? a.updatedAt : latest, '0000-00-00');
}

export function helpVisibleArticles(articles: HelpArticle[], includeAdminTopics: boolean): HelpArticle[] {
    return articles.filter(a => a.category !== 'admin' || includeAdminTopics);
}

export function validateHelpIndex(articles: HelpArticle[]): string[] {
    const problems: string[] = [];
    const ids = new Set<string>();
    for (const article of articles) {
        if (!article.id || /\s/.test(article.id)) problems.push(`文章 id 非法：${JSON.stringify(article.id)}`);
        if (ids.has(article.id)) problems.push(`文章 id 重复：${article.id}`);
        ids.add(article.id);
        if (!article.title.trim()) problems.push(`${article.id} 标题为空`);
        if (!article.summary.trim()) problems.push(`${article.id} 摘题为空`);
        if (!HELP_CATEGORY_IDS.includes(article.category)) problems.push(`${article.id} 分类非法：${article.category}`);
        if (!article.roles.length) problems.push(`${article.id} 未声明适用角色`);
        for (const role of article.roles)
            if (!['admin', 'editor', 'viewer'].includes(role)) problems.push(`${article.id} 角色非法：${role}`);
        if (!DATE_PATTERN.test(article.updatedAt)) problems.push(`${article.id} 日期格式非法：${article.updatedAt}`);
        if (!article.content.length) problems.push(`${article.id} 没有正文内容`);
        const hasIntro = article.summary.trim() || article.content.some(b => b.type === 'paragraph');
        const hasAction = article.content.some(b => b.type === 'steps' || b.type === 'list');
        const hasOutcome = article.content.some(b => b.type === 'note' || b.type === 'warning' || b.type === 'paragraph');
        if (!hasIntro) problems.push(`${article.id} 缺少用途或摘要说明`);
        if (!hasAction) problems.push(`${article.id} 缺少操作或要点内容`);
        if (!hasOutcome) problems.push(`${article.id} 缺少结果或限制说明`);
        for (const block of article.content) {
            if ((block.type === 'steps' || block.type === 'list') && !block.items.length)
                problems.push(`${article.id} 存在空的列表块`);
            if ((block.type === 'note' || block.type === 'warning') && !block.text.trim())
                problems.push(`${article.id} 存在空的提示块`);
        }
    }
    for (const article of articles) {
        for (const relatedId of article.related) {
            if (relatedId === article.id) problems.push(`${article.id} 的相关主题引用了自身`);
            else if (!ids.has(relatedId)) problems.push(`${article.id} 的相关主题不存在：${relatedId}`);
        }
    }
    const targets = helpContextTargets(articles);
    for (const [context, id] of Object.entries(targets))
        if (!ids.has(id)) problems.push(`上下文 ${context} 指向不存在的文章：${id}`);
    for (const [role, quick] of Object.entries(QUICK_START))
        for (const id of quick)
            if (!ids.has(id)) problems.push(`${role} 快速开始指向不存在的文章：${id}`);
    for (const task of COMMON_TASKS)
        if (!ids.has(task.articleId)) problems.push(`常用任务指向不存在的文章：${task.articleId}`);
    return problems;
}
