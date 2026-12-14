import type { ProjectHubTab } from './types';

export type AppPage =
    | 'projects'
    | 'project-hub'
    | 'sources'
    | 'git-settings'
    | 'ai-settings'
    | 'users'
    | 'account'
    | 'word-templates'
    | 'materials'
    | 'material-projects'
    | 'material-editor'
    | 'prd-library'
    | 'prd-dictionary'
    | 'help';

export type AppRoute = {
    page: AppPage;
    projectId?: string;
    projectTab?: ProjectHubTab;
    docId?: string;
};

const STATIC_PAGES = new Set<AppPage>([
    'projects',
    'prd-library',
    'prd-dictionary',
    'sources',
    'word-templates',
    'git-settings',
    'ai-settings',
    'users',
    'account',
    'help',
    'material-projects',
    'materials',
]);

const PROJECT_TABS = new Set<ProjectHubTab>(['prd', 'manual', 'settings']);

function safeDecode(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

export function parseHash(hash: string): AppRoute {
    const raw = (hash || '').trim().replace(/^#/, '');
    if (!raw || raw === '/') {
        return { page: 'projects' };
    }
    const pathOnly = raw.split('?')[0];
    const segments = pathOnly.split('/').filter(Boolean);
    if (!segments.length) {
        return { page: 'projects' };
    }

    const [first, second, third, fourth, ...rest] = segments;

    if (first === 'projects') {
        if (!second) {
            return { page: 'projects' };
        }
        const projectId = safeDecode(second);
        if (!third) {
            return { page: 'project-hub', projectId };
        }
        if (PROJECT_TABS.has(third as ProjectHubTab)) {
            const projectTab = third as ProjectHubTab;
            if (projectTab === 'manual' && fourth === 'docs' && rest.length > 0) {
                const rawDocId = rest.map(safeDecode).join('/');
                return {
                    page: 'project-hub',
                    projectId,
                    projectTab: 'manual',
                    docId: rawDocId || undefined,
                };
            }
            return {
                page: 'project-hub',
                projectId,
                projectTab,
            };
        }
        return { page: 'project-hub', projectId };
    }

    if (first === 'material-projects') {
        if (second) {
            return {
                page: 'material-editor',
                projectId: safeDecode(second),
            };
        }
        return { page: 'material-projects' };
    }

    if (STATIC_PAGES.has(first as AppPage) && segments.length === 1) {
        return { page: first as AppPage };
    }

    return { page: 'projects' };
}

export function formatHash(route: AppRoute): string {
    if (route.page === 'project-hub') {
        if (!route.projectId) {
            return '#/projects';
        }
        const encodedProjectId = encodeURIComponent(route.projectId);
        const tab: ProjectHubTab = route.projectTab || 'manual';
        if (tab === 'manual' && route.docId) {
            return `#/projects/${encodedProjectId}/manual/docs/${encodeURIComponent(route.docId)}`;
        }
        return `#/projects/${encodedProjectId}/${tab}`;
    }

    if (route.page === 'material-editor') {
        if (!route.projectId) {
            return '#/material-projects';
        }
        return `#/material-projects/${encodeURIComponent(route.projectId)}`;
    }

    if (STATIC_PAGES.has(route.page)) {
        return `#/${route.page}`;
    }

    return '#/projects';
}

export function routesEqual(a: AppRoute, b: AppRoute): boolean {
    return (
        a.page === b.page &&
        (a.projectId || '') === (b.projectId || '') &&
        (a.projectTab || '') === (b.projectTab || '') &&
        (a.docId || '') === (b.docId || '')
    );
}
