import type { HelpArticle } from '../helpTypes';

export const publishingArticles: HelpArticle[] = [
    {
        id: 'publish-project-source', title: '项目保存为标准手册源',
        summary: '将定稿项目保存为独立基线，用于新项目复用或推送仓库。',
        category: 'sources', roles: ['admin', 'editor'],
        keywords: ['发布', '保存', '标准手册源', '项目快照', '固化', '复用'],
        related: ['git-push', 'project-create', 'source-delete'], contexts: ['editor.publish-source'], updatedAt: '2026-12-03',
        content: [
            { type: 'paragraph', text: '管理员或具有当前项目写权限的内容编辑可保存标准源。项目必须未归档，平台处于可写状态。' },
            { type: 'steps', items: [
                '确认正文已保存，并检查当前交付范围、目录顺序、截图和链接。',
                '点击编辑器顶部“保存为标准手册源”，填写能识别用途和版本的名称。',
                '存在阻断问题时先修复；存在章节引用风险时阅读提示并明确确认是否继续。',
                '保存成功后进入“标准手册源”，查看“来自项目”标记及文章数量，可用该基线创建新项目。',
            ] },
            { type: 'warning', text: '保存后的标准源可供平台用户复用，请先确认项目中的客户内容允许共享。该操作不会自动推送GitLab，也不会自动部署网站。' },
            { type: 'note', text: '新标准源包含保存时的正文、资源和目录结构；原项目后续修改不会自动更新这份基线。重复保存相同快照可能复用现有基线。' },
        ],
    },
    {
        id: 'git-push-targets', title: '配置共享推送仓库',
        summary: '管理员维护推送目标与授权令牌，供内容编辑选择使用。',
        category: 'admin', roles: ['admin'], keywords: ['GitLab', '共享推送仓库', '令牌', '仓库配置'],
        related: ['git-services', 'git-push'], contexts: ['git-settings.push-targets'], updatedAt: '2026-12-03',
        content: [
            { type: 'paragraph', text: '在“Git 服务配置”中先维护允许访问的HTTPS主机和CA，再切换到“共享推送仓库”。服务主机配置、导入凭据和推送凭据各有用途。' },
            { type: 'steps', items: [
                '新增共享目标，填写名称、仓库HTTPS地址、用户名和有目标分支写权限的访问令牌。',
                '检查默认分支前缀、默认目标及启用状态，设置需要保留的运维路径，例如 .gitlab-ci.yml、helm、k8s、deploy、charts。',
                '保存后测试连接。连接成功仅证明仓库可读取，实际推送还受令牌权限和GitLab保护分支规则约束。',
                '修改后让用户重新检查远端分支。删除时输入目标名称；有排队或执行中的关联任务时不能删除。',
            ] },
            { type: 'warning', text: '共享目标允许管理员和内容编辑借助共享令牌推送，请使用用途明确、权限合适的仓库和令牌。令牌保存后不回显，不要放入仓库地址、正文或截图。' },
        ],
    },
    {
        id: 'git-push', title: '推送标准手册源到 GitLab',
        summary: '选择目标仓库和分支，检查远端状态后提交后台推送并查看记录。',
        category: 'sources', roles: ['admin', 'editor'], keywords: ['GitLab', '推送', '分支', '提交', 'CI', '部署'],
        related: ['publish-project-source', 'git-push-targets', 'exports'], contexts: ['sources.git-push'], updatedAt: '2026-12-03',
        content: [
            { type: 'paragraph', text: '管理员和内容编辑可在标准源卡片点击“推送到 GitLab”；只读账户没有推送入口。推送前确认标准源适合写入目标仓库。' },
            { type: 'steps', items: [
                '选择已启用的共享推送仓库，或选择自定义仓库并配置当前账户的推送凭据。导入仓库凭据不会自动成为推送凭据。',
                '填写明确的目标分支及提交说明，点击“检查远端分支”。优先使用项目专属新分支。',
                '已有分支需确认追加提交；默认分支、受保护名称或源仓库等高风险目标按页面要求输入完整分支名。',
                '检查保留路径，确认后提交。任务显示排队、执行、成功或失败，最近推送记录提供提交标识和错误信息。',
                '失败时按提示处理并重新检查分支。排队期间分支或目标配置变化可能使任务拒绝执行，不能直接沿用旧确认。',
                '成功后到GitLab核对分支及提交；是否触发CI和部署，由仓库已有流水线规则决定。',
            ] },
            { type: 'warning', text: '推送会同步标准源文件，并可能删除目标分支中不在标准源、也不属于保留路径的旧文件。确认保留路径和分支后再提交；平台不以强推覆盖Git历史。' },
            { type: 'note', text: '已有运维文件按保留路径保留，不代表平台自动补齐缺失的Helm或YAML。推送成功不等于流水线成功或网站已上线；请继续核验CI、页面、图片和链接。' },
        ],
    },
    {
        id: 'mdx-components', title: 'MDX 分栏预览与组件编辑',
        summary: '在源码模式插入组件模板，并通过实时预览编辑支持的组件属性。',
        category: 'editor', roles: ['admin', 'editor'], keywords: ['MDX', '组件', '分栏', '实时预览', '提示块', '徽章'],
        related: ['content-editing', 'autosave'], contexts: ['editor.mdx'], updatedAt: '2026-12-03',
        content: [
            { type: 'paragraph', text: '支持的业务组件可静态预览。包含扩展语法的文章仍使用源码编辑，并非任意React组件都能可视化执行。' },
            { type: 'steps', items: [
                '打开文章，选择“Markdown 源码”；有保护提示时先勾选“启用受限源码编辑”。',
                '点击“分栏实时预览”，左侧修改源码，右侧查看结果。',
                '使用“插入组件”中的提示块、步骤、选项卡、导航卡片或徽章插入模板，再填写实际内容。',
                '点击实时预览中支持编辑的业务组件，在属性弹窗修改文字或链接，确认后检查源码与保存状态。',
            ] },
            { type: 'warning', text: '预览不执行自定义脚本，也不能代替真实Docusaurus构建。改动复杂语法后请核对导出与目标网站效果。' },
        ],
    },
];
