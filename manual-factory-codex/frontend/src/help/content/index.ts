import type { HelpArticle } from '../helpTypes';
import { platformArticles } from './platform';
import { gettingStartedArticles } from './gettingStarted';
import { prdArticles } from './prd';
import { sourcesArticles } from './sources';
import { projectsArticles } from './projects';
import { editorArticles } from './editor';
import { toolsArticles } from './tools';
import { deliveryArticles } from './delivery';
import { administrationArticles } from './administration';
import { troubleshootingArticles } from './troubleshooting';
import { publishingArticles } from './publishing';

export const HELP_ARTICLES: HelpArticle[] = [
    ...platformArticles,
    ...gettingStartedArticles,
    ...prdArticles,
    ...sourcesArticles,
    ...projectsArticles,
    ...editorArticles,
    ...toolsArticles,
    ...deliveryArticles,
    ...administrationArticles,
    ...troubleshootingArticles,
    ...publishingArticles,
];

// Screenshots are captured from isolated demonstration data, never customer projects.
const screenshots: Record<string, [string, string]> = {
    'project-create': ['projects', '项目列表：创建项目后，从列表打开项目工作台。'],
    'source-import': ['sources', '标准手册源：管理员从右上角导入标准手册，导入后查看固定基线。'],
    'word-templates': ['templates', 'Word 模板中心：查看模板与版本；管理员维护自定义模板。'],
    'git-services': ['git-services', 'Git 服务配置：维护主机和 CA；共享推送令牌在另一页签配置，导入凭据在导入表单配置。'],
    'ai-services': ['ai-services', 'AI 服务管理：本图展示未配置服务的初始状态，管理员可新增共享服务。'],
    'user-management': ['users', '用户管理：演示账户列表及用户和项目成员管理入口。'],
    'project-config': ['platform-settings', '平台配置：维护当前项目的展示信息，重新生成交付后生效。'],
    'batch-replace': ['batch-replace', '批量替换：先设置查找条件与范围，预览命中后再应用。'],
    'external-links': ['external-links', '外部链接：扫描结果取决于当前项目正文；演示项目可能没有外链。'],
    'images': ['images', '图片资源：查看当前项目资源和引用，再进行复用、替换或清理。'],
    'exports': ['exports', '检查与导出：检查当前修订、选择格式，提交后查看生成历史。'],
    'publish-project-source': ['publish-source', '保存项目为标准源：填写名称并确认共享范围。'],
    'git-push-targets': ['push-targets', '共享推送仓库：管理员维护目标、保留路径及凭据。'],
    'git-push': ['git-push', '推送弹窗：先填写分支，再检查远端状态。'],
    'mdx-components': ['mdx-editor', 'MDX源码与实时分栏预览示例。'],
    'prd-library': ['prd-library', '标准需求库：左侧按产品线筛选，右侧宽抽屉支持多级路径编辑与全屏编写。'],
    'prd-import': ['prd-import', 'Word 需规导入与审核：左侧原文大纲双向定位，右侧筛选可导入候选并支持独立合并碎片。'],
    'prd-workspace': ['prd-workspace', '项目 PRD 工作台：左侧多级目录支持拖拽与移除本层上提，右侧标题上方显示祖先面包屑。'],
    'prd-delivery': ['prd-delivery', 'PRD 评审、校验与交付：点击阻断项跳转编辑后可一键返回并自动重新校验。'],
    'prd-dictionary': ['prd-dictionary', '字典管理：管理员维护产品线目录与 Word 导入规则模板。'],
};
for (const article of HELP_ARTICLES) {
    const screenshot = screenshots[article.id];
    if (screenshot) article.content.splice(1, 0, {
        type: 'image', src: `/help/${screenshot[0]}.png`,
        text: `${screenshot[1]}（隔离演示环境截图，可点击放大。）`,
    });
    if ((screenshot || article.id === 'editor-tour') && article.updatedAt < '2026-12-03') article.updatedAt = '2026-12-03';
}
