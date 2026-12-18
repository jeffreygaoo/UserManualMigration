export type HelpRole = 'admin' | 'editor' | 'viewer';

export type HelpCategory =
    | 'platform'
    | 'getting-started'
    | 'prd'
    | 'sources'
    | 'projects'
    | 'editor'
    | 'tools'
    | 'delivery'
    | 'admin'
    | 'faq';

export type HelpBlock =
    | { type: 'image'; text: string; src: string }
    | { type: 'heading'; text: string }
    | { type: 'paragraph'; text: string }
    | { type: 'steps'; items: string[] }
    | { type: 'list'; items: string[] }
    | { type: 'note'; title?: string; text: string }
    | { type: 'warning'; title?: string; text: string };

export type HelpArticle = {
    id: string;
    title: string;
    summary: string;
    category: HelpCategory;
    roles: HelpRole[];
    keywords: string[];
    related: string[];
    contexts: string[];
    updatedAt: string;
    content: HelpBlock[];
};

export type HelpCapabilities = {
    materialEnabled: boolean;
    compatReadonly: boolean;
    sourceImportMethods: string[];
};

export type HelpContext = {
    articleId?: string;
    sourcePage?: string;
    sourceLabel?: string;
};
